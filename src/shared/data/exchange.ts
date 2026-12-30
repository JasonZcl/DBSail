import { tr } from '../i18n'
import Papa from 'papaparse'
import { exactNumericToken } from '../decimal'
import { strToU8, zipSync } from 'fflate'
import { MAX_BATCH, type Cell, type Engine } from '../model'
import { type SqlScope, insertScript } from '../sql/statements'

export type Format = 'csv' | 'tsv' | 'json' | 'jsonl' | 'sql' | 'xlsx'
export type Loaded = { columns: string[]; rows: Cell[][] }
export function parseFile(text: string, format: 'csv' | 'json', emptyNull = false): Loaded {
  const input = text.replace(/^\uFEFF/, '')
  if (input.length > 16 * 1024 * 1024) throw new Error(tr('文件超过 16 MB，请先拆分'))
  let columns: string[], rows: Cell[][]
  if (format === 'json') {
    // Keep exact scalars as text at column boundaries while preserving their
    // JSON number type in nested objects and arrays.
    const raw = (JSON as typeof JSON & { rawJSON?: (source: string) => object }).rawJSON
    const tokens = new WeakMap<object, string>()
    const data = JSON.parse(input, (_k: string, v: unknown, ctx?: { source?: string }) => {
      if (typeof v !== 'number') return v
      if (ctx?.source === undefined) {
        if (!Number.isSafeInteger(v))
          throw new Error(tr('当前浏览器不支持高精度 JSON 数字，请使用新版浏览器或用字符串表示。'))
        return v
      }
      const exact = exactNumericToken(ctx.source, v)
      if (typeof exact === 'number') return exact
      if (!raw) throw new Error(tr('当前浏览器不支持高精度 JSON 数字，请使用新版浏览器或用字符串表示。'))
      const token = raw(exact)
      tokens.set(token, exact)
      return token
    })
    if (
      !Array.isArray(data) ||
      !data.length ||
      data.some(
        (item) => item === null || Array.isArray(item) || typeof item !== 'object' || tokens.has(item),
      )
    )
      throw new Error(tr('JSON 必须是非空的对象数组'))
    if (data.length > MAX_BATCH) throw new Error(tr('一次最多导入 ') + MAX_BATCH + tr(' 行'))
    columns = [...new Set(data.flatMap((r) => Object.keys(r)))]
    if (!columns.length || columns.length > 1000 || columns.length * data.length > 1_500_000)
      throw new Error(tr('文件列数或单元格数超过限制'))
    rows = data.map((row) =>
      columns.map((c) => {
        if (!Object.hasOwn(row, c)) return null
        const v = row[c]
        return v !== null && typeof v === 'object' ? (tokens.get(v) ?? JSON.stringify(v)) : v
      }),
    )
  } else {
    const parsed = Papa.parse<string[]>(input, { skipEmptyLines: true, preview: MAX_BATCH + 2 })
    const errors = parsed.errors.filter((e) => e.code !== 'UndetectableDelimiter')
    if (errors.length) throw new Error(tr('CSV 解析错误：') + errors[0].message)
    const [header, ...content] = parsed.data
    if (!header?.length) throw new Error(tr('缺少 CSV 表头'))
    if (header.length > 1000 || header.length * content.length > 1_500_000)
      throw new Error(tr('文件列数或单元格数超过限制'))
    columns = header.map((h) => h.trim())
    rows = content.map((r) => r.map((v) => (v === '' && emptyNull ? null : v)))
    const bad = rows.findIndex((r) => r.length !== columns.length)
    if (bad >= 0) throw new Error(tr('CSV 第 ') + (bad + 2) + tr(' 行列数与表头不同'))
  }
  if (!columns.length || columns.some((c) => !c.trim()) || new Set(columns).size !== columns.length)
    throw new Error(tr('列名不能为空或重复'))
  if (rows.length < 1 || rows.length > MAX_BATCH)
    throw new Error(tr('一次可导入 1 至 ') + MAX_BATCH + tr(' 行'))
  return { columns, rows }
}
function xml(s: string) {
  if (/[\x00-\x08\x0B\x0C\x0E-\x1F]/.test(s))
    throw new Error(tr('包含不适用于 Excel 的控制字符，请改用 JSON'))
  return s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}
const colName = (n: number) => {
  let out = ''
  for (let i = n + 1; i; i = Math.floor((i - 1) / 26)) out = String.fromCharCode(((i - 1) % 26) + 65) + out
  return out
}
// Write strings as inlineStr (never formulas). The workbook is intentionally
// free of macros, external references and automatic conversion of long IDs.
export function workbook(columns: string[], rows: Cell[][]) {
  if (columns.length > 16384 || rows.length * columns.length > 1_500_000)
    throw new Error(tr('数据太大，请按列或按行分批导出'))
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
  const pkg = 'http://schemas.openxmlformats.org/package/2006/relationships'
  const declaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
  const files: Record<string, Uint8Array> = {}
  const add = (path: string, s: string) => {
    files[path] = strToU8(declaration + s)
  }
  add(
    '[Content_Types].xml',
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`,
  )
  add(
    '_rels/.rels',
    `<Relationships xmlns="${pkg}"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
  )
  add(
    'xl/workbook.xml',
    `<workbook xmlns="${main}" xmlns:r="${rel}"><sheets><sheet name="DBSail" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  )
  add(
    'xl/_rels/workbook.xml.rels',
    `<Relationships xmlns="${pkg}"><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${rel}/styles" Target="styles.xml"/></Relationships>`,
  )
  add(
    'xl/styles.xml',
    `<styleSheet xmlns="${main}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF205CC7"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
  )
  const refs = columns.map((_, i) => colName(i))
  const lines = [columns, ...rows]
    .map((r, i) => {
      const cells = r
        .map((v, j) => {
          const attr = `r="${refs[j]}${i + 1}"`
          if (v === null) return ''
          if (typeof v === 'number') return `<c ${attr}><v>${v}</v></c>`
          if (typeof v === 'boolean') return `<c ${attr} t="b"><v>${+v}</v></c>`
          if (v.length > 32767) throw new Error(tr('单个 Excel 单元格超过 32,767 个字符，请改用 JSON'))
          return `<c ${attr} t="inlineStr"${!i ? ' s="1"' : ''}><is><t xml:space="preserve">${xml(v)}</t></is></c>`
        })
        .join('')
      return `<row r="${i + 1}" ht="${i === 0 ? 24 : 18}" customHeight="1">${cells}</row>`
    })
    .join('')
  const widths = columns
    .map((c, i) => {
      const width = Math.min(
        55,
        Math.max(
          13,
          c.length + 5,
          ...rows.slice(0, 120).map((row) => String(row[i] ?? '').replace(/[^\x00-\xff]/g, 'aa').length + 3),
        ),
      )
      return `<col min="${i + 1}" max="${i + 1}" width="${width}" customWidth="1"/>`
    })
    .join('')
  add(
    'xl/worksheets/sheet1.xml',
    `<worksheet xmlns="${main}"><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths}</cols><sheetData>${lines}</sheetData><autoFilter ref="A1:${refs.at(-1)}${rows.length + 1}"/></worksheet>`,
  )
  return zipSync(files, { level: 4 })
}
// Match the beginning only, so a newline later in a cell never prevents escaping.
export function csvOptions(safe: boolean, format: 'csv' | 'tsv' = 'csv') {
  return {
    delimiter: format === 'tsv' ? '\t' : ',',
    escapeFormulae: safe ? /^[\p{Zs}\uFEFF]*[=+\-@\t\r\n＝＋－＠]/u : false,
    newline: '\r\n',
  }
}
export function serialize(
  format: Format,
  columns: string[],
  rows: Cell[][],
  engine: Engine,
  table: string,
  safe = true,
  schema?: SqlScope,
) {
  switch (format) {
    case 'tsv':
    case 'csv':
      return '\uFEFF' + Papa.unparse({ fields: columns, data: rows }, csvOptions(safe, format))
    case 'jsonl':
      return (
        rows
          .map((row) => JSON.stringify(Object.fromEntries(columns.map((key, i) => [key, row[i]]))))
          .join('\n') + '\n'
      )
    case 'json':
      return JSON.stringify(
        rows.map((r) => Object.fromEntries(columns.map((c, i) => [c, r[i]]))),
        null,
        2,
      )
    case 'sql':
      return insertScript(engine, table, columns, rows, schema)
    case 'xlsx':
      return workbook(columns, rows)
  }
}
