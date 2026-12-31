import { tr } from '../shared/i18n'
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeTheme,
  safeStorage,
  session,
  shell,
  utilityProcess,
} from 'electron'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { inLanguage } from '../server/locale'
import { asLanguage, asTheme, type Language } from '../shared/i18n'
import { Service } from '../server/service'
import type { Spawn } from '../server/bridge'
import { LocalWeb } from './localWeb'
import { sourceVersions } from '../server/web/webTransactions'
import type { Method, NativeAction } from '../shared/model'

app.setName('DBSail')
const dev = !app.isPackaged && process.env.DBSAIL_DEV === '1'
if (!app.isPackaged && process.env.DBSAIL_HOME) app.setPath('userData', resolve(process.env.DBSAIL_HOME))
const mac = process.platform === 'darwin'
if (process.platform === 'win32') app.setAppUserModelId('com.dbsail.workbench')
const automated = !app.isPackaged && process.env.DBSAIL_UI_TEST === '1' && !!process.env.DBSAIL_HOME
const root = app.getPath('userData')
const ui = dev ? 'http://127.0.0.1:5173/' : pathToFileURL(join(__dirname, 'ui', 'index.html')).href
const spawn: Spawn = () => {
  const child = utilityProcess.fork(join(__dirname, 'child.cjs'), [], {
    serviceName: 'DBSail Connection',
    stdio: 'ignore',
  })
  return {
    post: (msg) => child.postMessage(msg),
    kill: () => {
      child.kill()
    },
    onMessage: (fn) => child.on('message', fn),
    onExit: (fn) => {
      child.once('exit', fn)
    },
  }
}
let service: Service
let web: LocalWeb | undefined
let win: BrowserWindow | null
let closing = false
let locale: Language = 'zh-CN'
function installMenu() {
  if (!mac) return Menu.setApplicationMenu(null)
  const command = (name: 'settings' | 'help') => win?.webContents.send('dbsail:command', name)
  inLanguage(locale, () =>
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        {
          label: app.name,
          submenu: [
            { role: 'about' },
            { type: 'separator' },
            { label: tr('偏好设置…'), accelerator: 'Command+,', click: () => command('settings') },
            { type: 'separator' },
            { role: 'services' },
            { type: 'separator' },
            { role: 'hide' },
            { role: 'hideOthers' },
            { role: 'unhide' },
            { type: 'separator' },
            { role: 'quit' },
          ],
        },
        { role: 'editMenu' },
        {
          label: tr('视图'),
          submenu: [
            { role: 'resetZoom' },
            { role: 'zoomIn' },
            { role: 'zoomOut' },
            { type: 'separator' },
            { role: 'togglefullscreen' },
          ],
        },
        {
          label: tr('窗口'),
          submenu: [{ role: 'minimize' }, { role: 'zoom' }, { type: 'separator' }, { role: 'front' }],
        },
        { role: 'help', submenu: [{ label: tr('使用帮助'), click: () => command('help') }] },
      ]),
    ),
  )
}
async function ready() {
  installMenu()
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false))
  session.defaultSession.setPermissionCheckHandler(() => false)
  const hasVault = await safeStorage.isAsyncEncryptionAvailable().catch(() => false)
  service = new Service({
    mode: 'desktop',
    user: tr('本机'),
    root: join(root, 'workspace'),
    shared: join(root, 'shared'),
    spawn,
    chooseDump: async (filename) => {
      if (!win) return
      const choice = await dialog.showOpenDialog(win, {
        title: tr('请从可信的数据库客户端安装目录选择 ') + filename,
        properties: ['openFile'],
        buttonLabel: tr('使用此工具备份'),
        filters: process.platform === 'win32' ? [{ name: filename, extensions: ['exe'] }] : undefined,
      })
      return choice.canceled ? undefined : choice.filePaths[0]
    },
    saveFile: async (suggested) => {
      if (!win) return
      const ext = suggested.split('.').pop()!
      const choice = await dialog.showSaveDialog(win, {
        title:
          ext === 'db'
            ? tr('另存 SQLite 备份')
            : ext === 'duckdb'
              ? tr('另存 DuckDB 备份')
              : tr('保存到新文件'),
        defaultPath: suggested,
        filters: [{ name: ext === 'db' ? 'SQLite' : ext.toUpperCase(), extensions: [ext] }],
        buttonLabel: tr('保存为新文件'),
      })
      return choice.canceled ? undefined : choice.filePath
    },
    vault: {
      available: () =>
        hasVault &&
        (process.platform !== 'linux' || safeStorage.getSelectedStorageBackend() !== 'basic_text'),
      encrypt: async (value) => (await safeStorage.encryptStringAsync(value)).toString('base64'),
      decrypt: async (value) => (await safeStorage.decryptStringAsync(Buffer.from(value, 'base64'))).result,
    },
  })
  const ensure = (e: Electron.IpcMainInvokeEvent) => {
    if (
      !win ||
      e.sender !== win.webContents ||
      e.senderFrame !== win.webContents.mainFrame ||
      e.senderFrame.url.split('#')[0] !== ui
    )
      throw new Error(tr('非法来源'))
  }
  web = new LocalWeb(root, service, spawn, (url) => shell.openExternal(url))
  ipcMain.handle('dbsail:web', (e, action: unknown) => {
    ensure(e)
    return inLanguage(locale, () => web!.command(action))
  })
  ipcMain.handle('dbsail:request', (e, m: Method, payload, language: unknown, versions: unknown) => {
    ensure(e)
    return inLanguage(language, () => service.request(m, payload, undefined, sourceVersions.parse(versions)))
  })
  ipcMain.handle('dbsail:appearance', (e, language: unknown, theme: unknown) => {
    ensure(e)
    const source = asTheme(theme)
    if (nativeTheme.themeSource !== source) nativeTheme.themeSource = source
    if (locale !== asLanguage(language)) {
      locale = asLanguage(language)
      installMenu()
    }
  })
  ipcMain.handle('dbsail:window', (e, a: NativeAction) => {
    ensure(e)
    return inLanguage(locale, async () => {
      if (!win) return
      switch (a) {
        case 'minimize':
          win.minimize()
          break
        case 'maximize':
          if (win.isMaximized()) win.unmaximize()
          else win.maximize()
          break
        case 'close':
          win.close()
          break
        case 'quit':
          if (closing) return
          closing = true
          await web?.close()
          await service.close()
          app.quit()
          break
        case 'open-data-directory': {
          // The renderer can only ask for this application's own data directory.
          const error = await shell.openPath(root)
          if (error) throw Error(tr('无法打开应用数据目录，请检查系统权限。'))
          break
        }
        case 'open-web': {
          await web!.command('open')
          break
        }
        case 'choose-key':
          return (await dialog.showOpenDialog(win, { title: tr('选择 SSH 私钥'), properties: ['openFile'] }))
            .filePaths[0]
        case 'choose-file':
        case 'choose-duckdb':
        case 'create-duckdb':
        case 'create-file': {
          const duck = a === 'choose-duckdb' || a === 'create-duckdb'
          const name = duck ? 'DuckDB' : 'SQLite'
          const filters = [
            { name, extensions: duck ? ['duckdb', 'ddb'] : ['db', 'sqlite', 'sqlite3', 'db3'] },
            { name: tr('所有文件'), extensions: ['*'] },
          ]
          if (a === 'choose-file' || a === 'choose-duckdb')
            return (
              await dialog.showOpenDialog(win, {
                title: tr('打开 ') + name + tr(' 数据库'),
                filters,
                properties: ['openFile'],
              })
            ).filePaths[0]
          return (
            await dialog.showSaveDialog(win, {
              title: tr('新建 ') + name + tr(' 数据库'),
              defaultPath: duck ? 'project.duckdb' : 'project.db',
              filters,
            })
          ).filePath
        }
      }
    })
  })
  win = new BrowserWindow({
    width: automated ? 1440 : 1510,
    height: automated ? 900 : 940,
    ...(automated ? { opacity: 0, skipTaskbar: true, focusable: false } : {}),
    minWidth: 980,
    minHeight: 650,
    show: false,
    ...(mac
      ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 14, y: 13 } }
      : { frame: false }),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#182130' : '#f6f8fb',
    icon: join(__dirname, process.platform === 'win32' ? 'sail.ico' : 'sail.png'),
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
    },
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event, url) => {
    if (url !== ui) event.preventDefault()
  })
  win.webContents.on('will-attach-webview', (e) => e.preventDefault())
  if (automated) {
    win.setIgnoreMouseEvents(true)
    win.webContents.setBackgroundThrottling(false)
    win.once('ready-to-show', () => win?.showInactive())
  } else win.once('ready-to-show', () => win?.show())
  win.on('close', (e) => {
    if (!closing && win && !win.webContents.isCrashed() && !win.webContents.isLoadingMainFrame()) {
      e.preventDefault()
      win.webContents.send('dbsail:prepare-close')
    }
  })
  win.on('closed', () => {
    win = null
  })
  await win.loadURL(ui)
}
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('activate', () => {
    if (win?.isMinimized()) win.restore()
    win?.show()
  })
  app.on('second-instance', () => {
    if (win?.isMinimized()) win.restore()
    win?.focus()
  })
  app
    .whenReady()
    .then(ready)
    .catch((e) => {
      dialog.showErrorBox(tr('DBSail 无法启动'), String(e))
      closing = true
      app.quit()
    })
  app.on('window-all-closed', () => app.quit())
  app.on('will-quit', () => {
    service?.close()
    void web?.close()
  })
}
