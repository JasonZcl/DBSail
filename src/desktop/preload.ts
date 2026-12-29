import { contextBridge, ipcRenderer } from 'electron'
import type { Native } from '../shared/model'

const native: Native = {
  request: (method, payload, language) => ipcRenderer.invoke('dbsail:request', method, payload, language),
  appearance: (language, theme) => ipcRenderer.invoke('dbsail:appearance', language, theme),
  onCommand(fn) {
    const listener = (_: unknown, command: 'settings' | 'help') => fn(command)
    ipcRenderer.on('dbsail:command', listener)
    return () => {
      ipcRenderer.removeListener('dbsail:command', listener)
    }
  },
  action: (name) => ipcRenderer.invoke('dbsail:window', name),
  onClose(fn) {
    const listener = () => fn()
    ipcRenderer.on('dbsail:prepare-close', listener)
    return () => {
      ipcRenderer.removeListener('dbsail:prepare-close', listener)
    }
  },
}
contextBridge.exposeInMainWorld('dbsail', native)
