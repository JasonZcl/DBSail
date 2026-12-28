import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  safeStorage,
  session,
  shell,
  utilityProcess,
} from 'electron'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Service } from '../server/service'
import type { Spawn } from '../server/bridge'
import { startWeb } from '../server/http'
import type { Method, NativeAction } from '../shared/model'

app.setName('DBSail')
const dev = !app.isPackaged && process.env.DBSAIL_DEV === '1'
if (!app.isPackaged && process.env.DBSAIL_HOME) app.setPath('userData', resolve(process.env.DBSAIL_HOME))
app.setAppUserModelId('com.dbsail.workbench')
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
let web: Promise<Awaited<ReturnType<typeof startWeb>>> | undefined
let win: BrowserWindow | null
let closing = false
async function ready() {
  Menu.setApplicationMenu(null)
  session.defaultSession.setPermissionRequestHandler((_webContents, _permission, callback) => callback(false))
  session.defaultSession.setPermissionCheckHandler(() => false)
  const hasVault = await safeStorage.isAsyncEncryptionAvailable().catch(() => false)
  service = new Service({
    mode: 'desktop',
    user: '本机',
    root: join(root, 'workspace'),
    shared: join(root, 'shared'),
    spawn,
    chooseDump: async (filename) => {
      if (!win) return
      const choice = await dialog.showOpenDialog(win, {
        title: '请从可信的数据库客户端安装目录选择 ' + filename,
        properties: ['openFile'],
        buttonLabel: '使用此工具备份',
        filters: process.platform === 'win32' ? [{ name: filename, extensions: ['exe'] }] : undefined,
      })
      return choice.canceled ? undefined : choice.filePaths[0]
    },
    saveFile: async (suggested) => {
      if (!win) return
      const ext = suggested.split('.').pop()!
      const choice = await dialog.showSaveDialog(win, {
        title: ext === 'db' ? '另存 SQLite 备份' : ext === 'duckdb' ? '另存 DuckDB 备份' : '保存到新文件',
        defaultPath: suggested,
        filters: [{ name: ext === 'db' ? 'SQLite' : ext.toUpperCase(), extensions: [ext] }],
        buttonLabel: '保存为新文件',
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
      throw new Error('非法来源')
  }
  ipcMain.handle('dbsail:request', (e, m: Method, payload) => {
    ensure(e)
    return service.request(m, payload)
  })
  ipcMain.handle('dbsail:window', async (e, a: NativeAction) => {
    ensure(e)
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
        await service.close()
        app.quit()
        break
      case 'open-web': {
        web ??= startWeb({ root: join(root, 'browser'), spawn })
        try {
          await shell.openExternal((await web).url)
        } catch (err) {
          web = undefined
          throw err
        }
        break
      }
      case 'choose-key':
        return (await dialog.showOpenDialog(win, { title: '选择 SSH 私钥', properties: ['openFile'] }))
          .filePaths[0]
      case 'choose-file':
      case 'choose-duckdb':
      case 'create-duckdb':
      case 'create-file': {
        const duck = a === 'choose-duckdb' || a === 'create-duckdb'
        const name = duck ? 'DuckDB' : 'SQLite'
        const filters = [
          { name, extensions: duck ? ['duckdb', 'ddb'] : ['db', 'sqlite', 'sqlite3', 'db3'] },
          { name: '所有文件', extensions: ['*'] },
        ]
        if (a === 'choose-file' || a === 'choose-duckdb')
          return (
            await dialog.showOpenDialog(win, {
              title: '打开 ' + name + ' 数据库',
              filters,
              properties: ['openFile'],
            })
          ).filePaths[0]
        return (
          await dialog.showSaveDialog(win, {
            title: '新建 ' + name + ' 数据库',
            defaultPath: duck ? 'project.duckdb' : 'project.db',
            filters,
          })
        ).filePath
      }
    }
  })
  win = new BrowserWindow({
    width: automated ? 1440 : 1510,
    height: automated ? 900 : 940,
    ...(automated ? { opacity: 0, skipTaskbar: true, focusable: false } : {}),
    minWidth: 980,
    minHeight: 650,
    show: false,
    frame: false,
    backgroundColor: '#f6f8fb',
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
  app.on('second-instance', () => {
    if (win?.isMinimized()) win.restore()
    win?.focus()
  })
  app
    .whenReady()
    .then(ready)
    .catch((e) => {
      dialog.showErrorBox('DBSail 无法启动', String(e))
      closing = true
      app.quit()
    })
  app.on('window-all-closed', () => app.quit())
  app.on('will-quit', () => {
    service?.close()
    void web?.then((s) => s.close())
  })
}
