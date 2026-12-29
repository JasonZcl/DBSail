import type { ResponsePacket } from '../shared/model'
import type { Channel, Spawn } from './bridge'

interface Port {
  retiring: boolean
  message?: (packet: ResponsePacket) => void
  exited?: () => void
}

// DuckDB permits only one process to own a writable file. Keep that process
// isolated from the application, but give each schema its own native connection,
// transaction, cancellation and bulk stream. Only the service creates slots.
export class DuckChannels {
  private sources = new Map<string, ReturnType<typeof createHost>>()
  constructor(private readonly spawn: Spawn) {}
  open(id: string): Channel {
    let host = this.sources.get(id)
    if (!host) {
      const next = createHost(this.spawn(), () => {
        if (this.sources.get(id) === next) this.sources.delete(id)
      })
      this.sources.set(id, next)
      host = next
    }
    return host.open()
  }
}

function createHost(child: Channel, forget: () => void) {
  const ports = new Map<number, Port>()
  let serial = 0
  let timer: NodeJS.Timeout | undefined
  child.onExit(() => {
    clearTimeout(timer)
    forget()
    for (const port of ports.values()) port.exited?.()
    ports.clear()
  })
  child.onMessage((packet: ResponsePacket & { slot?: number; released?: boolean }) => {
    if (!packet.slot) return
    const port = ports.get(packet.slot)
    if (!port) return
    if (packet.released) {
      ports.delete(packet.slot)
      if (!ports.size) {
        forget()
        child.post({ method: 'close' })
        timer = setTimeout(() => child.kill(), 1500)
        timer.unref()
      }
      port.exited?.()
    } else if (!port.retiring) port.message?.(packet)
  })
  return {
    open(): Channel {
      const slot = ++serial
      const port: Port = { retiring: false }
      ports.set(slot, port)
      const retire = (force: boolean) => {
        if (!ports.has(slot)) return
        if (!port.retiring) {
          port.retiring = true
          child.post({ slot, method: 'close' })
        }
        // Never take down another query or transaction on forced cancellation.
        if (force && Array.from(ports.values()).every((p) => p.retiring)) {
          forget()
          child.kill()
        }
      }
      return {
        post(msg) {
          if ((msg as { method: string }).method === 'close') retire(false)
          else if (!port.retiring) child.post({ ...(msg as object), slot })
        },
        onExit(fn) {
          port.exited = fn
        },
        onMessage(fn) {
          port.message = fn
        },
        kill() {
          retire(true)
        },
      }
    },
  }
}
