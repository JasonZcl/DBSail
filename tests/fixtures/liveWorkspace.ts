import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnNode } from '../../src/server/bridge'
import { Service } from '../../src/server/service'
import type { Method, Output, Params } from '../../src/shared/model'

export function workspace() {
  const root = mkdtempSync(join(tmpdir(), 'dbsail-engines-'))
  const svc = new Service({ root, user: 'test', mode: 'local', shared: join(root, 'team'), spawn: spawnNode })
  async function run<M extends Method>(method: M, args: Params<M>): Promise<Output<M>> {
    const reply = await svc.request(method, args)
    if (!reply.ok) throw new Error(reply.error)
    return reply.data as Output<M>
  }
  async function close() {
    await svc.close()
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
  return { run, svc, close }
}
