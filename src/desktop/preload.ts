import { contextBridge, ipcRenderer } from 'electron'
import type { Native } from '../shared/model'

const native: Native = {
  request: (method, payload) => ipcRenderer.invoke('dbsail:request', method, payload),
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
