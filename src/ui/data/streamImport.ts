import { tr } from '../../shared/i18n'
import type { Params } from '../../shared/model'
import { importBatches, type FilePreview } from '../../shared/data/streamFile'
import { call } from '../api'
export interface StreamingFile {
  file: File
  preview: FilePreview
}
export async function streamImport(
  source: StreamingFile,
  settings: Params<'beginImport'>,
  indices: number[],
  emptyNull: boolean,
  signal: AbortSignal,
) {
  const { file, preview } = source
  signal.throwIfAborted()
  const { token } = await call('beginImport', settings)
  const id = settings.id
  let offset = 0
  try {
    for await (const rows of importBatches(file, preview, indices, emptyNull, { signal })) {
      signal.throwIfAborted()
      const done = await call('importBatch', { id, token, offset, rows })
      if (done !== offset + rows.length) throw new Error(tr('数据库写入数与文件行数不一致。'))
      offset = done
    }
    signal.throwIfAborted()
    if (offset !== settings.expected) throw new Error(tr('发送总行数与预览不符，请重新选择文件。'))
    return await call('finishImport', { id, token, offset })
  } catch (err) {
    await call('abortImport', { id, token }).catch(() => {})
    if (signal.aborted) throw new Error(tr('已停止导入，请核对目标表。'))
    throw err
  }
}
