import { tr } from '../i18n'
import { exactNumericToken } from '../decimal'
import { Unzip, UnzipInflate } from 'fflate'
import { SaxesParser } from 'saxes'
import { MAX_BATCH, type Cell } from '../model'
import type { Loaded } from './exchange'

const limit = 32 * 1024 * 1024
const large = () => new Error(tr('Excel 数据过大，请分成较小的工作簿再导入'))
function unpack(bytes: Uint8Array) {
  if (bytes.length > 16 * 1024 * 1024) throw large()
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw new Error(tr('请使用未加密的 .xlsx 工作簿'))
  const parts = new Map<string, string>()
  let length = 0,
    files = 0,
    open = 0
  const archive = new Unzip((file) => {
    if (++files > 2000) throw large()
    if (
      !/^xl\/(?:workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|styles\.xml|worksheets\/[^/]+\.xml)$/.test(
        file.name,
      )
    )
      return
    if ((file.originalSize ?? 0) > limit) throw large()
    const utf8 = new TextDecoder('utf-8', { fatal: true })
    let value = ''
    open++
    file.ondata = (err, chunk, last) => {
      if (err) throw err
      length += chunk.length
      if (length > limit) throw large()
      value += utf8.decode(chunk, { stream: !last })
      if (last) {
        if (parts.has(file.name)) throw new Error(tr('Excel 文件存在重复内容'))
        parts.set(file.name, value)
        open--
      }
    }
    file.start()
  })
  archive.register(UnzipInflate)
  // Bound both compressed and actual inflated bytes, including ZIPs with
  // missing or inconsistent size fields. No entries are written to disk.
  for (let i = 0; i < bytes.length; i += 4096)
    archive.push(bytes.subarray(i, i + 4096), i + 4096 >= bytes.length)
  if (open || !parts.has('xl/workbook.xml')) throw new Error(tr('工作簿内容不完整'))
  return parts
}

type Attributes = Record<string, string>
function scan(
  xml: string,
  open: (name: string, a: Attributes) => void,
  close?: (name: string) => void,
  chars?: (value: string) => void,
) {
  const parser = new SaxesParser({ xmlns: false })
  let depth = 0
  const tag = (s: string) => s.slice(s.indexOf(':') + 1)
  parser.on('doctype', () => {
    throw new Error(tr('不支持带 DTD 的工作簿'))
  })
  parser.on('opentag', (node) => {
    if (++depth > 80) throw large()
    open(tag(node.name), node.attributes)
  })
  parser.on('closetag', (node) => {
    depth--
    close?.(tag(node.name))
  })
  if (chars) {
    parser.on('text', chars)
    parser.on('cdata', chars)
  }
  parser.write(xml).close()
}
type Style = 'date' | 'time' | 'datetime' | undefined
function styles(xml?: string) {
  const result: Style[] = []
  if (!xml) return result
  const custom = new Map<number, Style>()
  let formats = false
  scan(
    xml,
    (n, a) => {
      const id = Number(a.numFmtId)
      if (n === 'numFmt') {
        const f = (a.formatCode ?? '').replace(/"[^"]*"|\\.|\[[^\]]*\]/g, '')
        const date = /[yd]/i.test(f),
          time = /[hs]/i.test(f)
        custom.set(id, date ? (time ? 'datetime' : 'date') : time ? 'time' : undefined)
      } else if (n === 'cellXfs') formats = true
      else if (n === 'xf' && formats) {
        const style =
          custom.get(id) ??
          (id === 22
            ? 'datetime'
            : (id >= 14 && id <= 17) || (id >= 27 && id <= 36) || (id >= 50 && id <= 58)
              ? 'date'
              : (id >= 18 && id <= 21) || (id >= 45 && id <= 47)
                ? 'time'
                : undefined)
        result.push(style)
      }
    },
    (n) => {
      if (n === 'cellXfs') formats = false
    },
  )
  return result
}
function serial(n: number, style: Style, epoch1904: boolean) {
  if (style === 'time' && (n >= 1 || n < 0)) throw new Error(tr('Excel 时长超过一天，请先转成文本'))
  if (!epoch1904 && Math.floor(n) === 60) throw new Error(tr('Excel 中存在无效日期 1900-02-29'))
  const offset = epoch1904 ? 24107 : n < 60 ? 25568 : 25569
  const iso = new Date(Math.round((n - offset) * 86400000)).toISOString()
  const date = iso.slice(0, 10),
    time = iso.slice(11, -1).replace(/\.000$/, '')
  if (style === 'time') return time
  if (style === 'date' && time === '00:00:00') return date
  return date + ' ' + time
}
function strings(xml?: string) {
  const list: string[] = []
  let value = '',
    text = false,
    phonetic = false
  if (xml)
    scan(
      xml,
      (n) => {
        if (n === 'si') value = ''
        if (n === 'rPh') phonetic = true
        if (n === 't' && !phonetic) text = true
      },
      (n) => {
        if (n === 't') text = false
        if (n === 'rPh') phonetic = false
        if (n === 'si') list.push(value)
      },
      (s) => {
        if (text) value += s
      },
    )
  return list
}

function index(ref: string) {
  const name = /^([A-Z]{1,3})\d+$/i.exec(ref)?.[1].toUpperCase()
  if (!name) throw new Error(tr('Excel 单元格位置无效'))
  let n = 0
  for (const c of name) n = n * 26 + c.charCodeAt(0) - 64
  return n - 1
}
export interface ExcelBook {
  names: string[]
  read: (i: number) => Loaded
}
export function readWorkbook(bytes: Uint8Array): ExcelBook {
  const files = unpack(bytes)
  const shared = strings(files.get('xl/sharedStrings.xml'))
  const formats = styles(files.get('xl/styles.xml'))
  const rels = new Map<string, string>()
  const sheets: { name: string; path: string }[] = []
  let epoch1904 = false
  scan(files.get('xl/_rels/workbook.xml.rels') ?? '<empty/>', (n, a) => {
    if (n === 'Relationship' && a.TargetMode !== 'External' && a.Type?.endsWith('/worksheet')) {
      rels.set(a.Id, a.Target.startsWith('/') ? a.Target.slice(1) : 'xl/' + a.Target)
    }
  })
  scan(files.get('xl/workbook.xml')!, (n, a) => {
    if (n === 'workbookPr') epoch1904 = /^(1|true)$/.test(a.date1904)
    if (n === 'sheet' && (!a.state || a.state === 'visible')) {
      const path = rels.get(a['r:id'])
      if (path && files.has(path)) sheets.push({ name: a.name, path })
    }
  })
  if (!sheets.length) throw new Error(tr('未找到可读取的可见工作表'))
  const read = (i: number): Loaded => {
    const sheet = sheets[i]
    if (!sheet) throw new Error(tr('请选择工作表'))
    let row: Cell[] | undefined, attrs: Attributes | undefined
    let col = 0,
      text = '',
      on = false,
      formula = false,
      cached = false,
      cells = 0
    let columns: string[] = []
    const rows: Cell[][] = []
    function value(a: Attributes): Cell {
      if (formula && (!cached || (!text && a.t !== 'str')))
        throw new Error(tr('公式 ') + a.r + tr(' 缺少缓存结果，请先在 Excel 中重新计算并保存，或粘贴为值'))
      if (a.t === 'e') throw new Error(tr('Excel 的 ') + a.r + tr(' 包含错误值 ') + text)
      if (a.t === 'inlineStr' || a.t === 'str' || a.t === 'd') return text
      if (!text.length) return null
      if (a.t === 's') {
        const s = shared[Number(text)]
        if (s === undefined) throw new Error(tr('无效的共享字符串编号'))
        return s
      }
      if (a.t === 'b') return text === '1' || text === 'true'
      const n = Number(text)
      if (!Number.isFinite(n)) throw new Error(tr('无效的 Excel 数字 ') + a.r)
      const style = formats[Number(a.s ?? 0)]
      if (style) return serial(n, style, epoch1904)
      return exactNumericToken(text, n)
    }
    scan(
      files.get(sheet.path)!,
      (n, a) => {
        if (n === 'row') {
          row = []
          col = 0
        }
        if (n === 'c' && row) {
          if (++cells > 1_500_000) throw large()
          attrs = a
          text = ''
          formula = cached = false
          if (a.r) col = index(a.r)
          if (col >= 1000) throw large()
        }
        if (attrs && n === 'f') formula = true
        if (attrs && (n === 'v' || n === 't')) {
          on = true
          cached = true
        }
      },
      (n) => {
        if (n === 't' || n === 'v') on = false
        if (n === 'c' && row && attrs) {
          const v = value(attrs)
          if (v !== null) row[col] = v
          col++
          attrs = undefined
        }
        if (n === 'row' && row) {
          if (row.length) {
            if (!columns.length) {
              columns = Array.from(row, (v) => String(v ?? '').trim())
              if (columns.some((c) => !c) || new Set(columns).size !== columns.length)
                throw new Error(tr('Excel 首行应为非空且不重复的列名'))
            } else {
              if (row.length > columns.length) throw new Error(tr('Excel 的数据列超出表头范围'))
              if (rows.length >= MAX_BATCH || (rows.length + 1) * columns.length > 1_500_000) throw large()
              const current = row
              rows.push(columns.map((_, j) => current[j] ?? null))
            }
          }
          row = undefined
        }
      },
      (s) => {
        if (on) text += s
      },
    )
    if (!rows.length) throw new Error(tr('工作表需要一行表头和至少一行数据'))
    return { columns, rows }
  }
  return { names: sheets.map((s) => s.name), read }
}
