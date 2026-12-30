import { tr } from '../../shared/i18n'
import { randomUUID } from 'node:crypto'
import type { Browse, Cell, TaskProgress } from '../../shared/model'
import type { Bridge } from '../bridge'

/**
 * Keep both sides of a transfer reserved between cursor reads. The same user
 * can have multiple Web tabs, so a UI-only lock is not enough here.
 */
export class BulkJobs {
  private active = new Map<string, TaskProgress>()
  busy(id: string) {
    return this.active.has(id)
  }
  status(id: string) {
    const task = this.active.get(id)
    return task ? { ...task } : null
  }
  cancel(id: string, taskId?: string) {
    const task = this.active.get(id)
    if (taskId && task?.taskId !== taskId) return true
    if (task && task.phase !== 'finishing') task.phase = 'cancelling'
    return !!task
  }
  async run<T>(
    ids: string[],
    kind: TaskProgress['kind'],
    total: number | undefined,
    work: (task: TaskProgress) => Promise<T>,
  ) {
    if (ids.some((id) => this.busy(id))) throw new Error(tr('所选连接有正在运行的数据任务'))
    const progress: TaskProgress = {
      taskId: randomUUID(),
      done: 0,
      total,
      started: Date.now(),
      kind,
      phase: 'reading',
    }
    for (const id of ids) this.active.set(id, progress)
    try {
      return await work(progress)
    } finally {
      for (const id of ids) this.active.delete(id)
    }
  }
}
export function ensureRunning(task: TaskProgress) {
  if (task.phase === 'cancelling') throw new Error(tr('已取消数据任务'))
}
export function readBatches(
  db: Bridge,
  task: TaskProgress,
  table: string,
  columns: string[],
  view?: Browse,
): AsyncGenerator<Cell[][]> {
  return cursorBatches(db, task, () => db.request('startRead', { table, columns, view }))
}
export async function* cursorBatches(
  db: Bridge,
  task: TaskProgress,
  start: () => Promise<unknown>,
): AsyncGenerator<Cell[][]> {
  ensureRunning(task)
  await start()
  try {
    while (true) {
      ensureRunning(task)
      task.phase = 'reading'
      const rows = await db.request<Cell[][]>('readNext', {}, undefined, 180_000)
      ensureRunning(task)
      if (!rows.length) return
      task.phase = 'writing'
      yield rows
    }
  } finally {
    // The source must be released before the target commits. This is also
    // important for two different connections to the same SQLite file.
    await db.request('stopRead', {})
  }
}
