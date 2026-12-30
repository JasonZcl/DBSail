import { test } from 'node:test'
import assert from 'node:assert/strict'
import { strToU8, unzipSync, zipSync } from 'fflate'
import { workbook } from '../../src/shared/data/exchange'
import { readWorkbook } from '../../src/shared/data/excel'
import type { Cell } from '../../src/shared/model'

test('Excel import and export round-trip sparse rows, Unicode, escaped text, types and formula-like strings', () => {
  const columns = ['编号', '日期', '城市', '备注', '完成', '最后一列']
  const rows: Cell[][] = [
    ['0000123', '2024-01-01', '北京', '< & " text', true, null],
    ['9007199254740993', null, null, '=2+2', false, 8.1],
    [null, '', '深圳', null, null, 10],
  ]
  const w = readWorkbook(workbook(columns, rows))
  assert.deepEqual(w.names, ['DBSail'])
  assert.deepEqual(w.read(0), { columns, rows })
  assert.throws(() => w.read(2), /工作表/)
})
const files = () => unzipSync(workbook(['id', 'text'], [[1, 'a']]))
const main = 'xl/worksheets/sheet1.xml'
test('Excel accepts shared strings, dates and cached formulas, never evaluates formulas', () => {
  const x = files()
  x['xl/styles.xml'] = strToU8(
    '<styleSheet><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/></cellXfs></styleSheet>',
  )
  x['xl/sharedStrings.xml'] = strToU8(
    '<sst><si><t>编号</t></si><si><r><t>日</t></r><r><t>期</t></r></si></sst>',
  )
  const sheet = (cells: string) =>
    strToU8(`<worksheet><sheetData>
    <row><c t="s" r="A1"><v>0</v></c><c t="s" r="B1"><v>1</v></c></row>
    <row>${cells}</row>
  </sheetData></worksheet>`)
  x[main] = sheet('<c><f>2+2</f><v>4</v></c><c s="1"><v>25569</v></c>')
  assert.deepEqual(readWorkbook(zipSync(x)).read(0), { columns: ['编号', '日期'], rows: [[4, '1970-01-01']] })
  x[main] = sheet('<c r="A2"><f>2+2</f><v></v></c>')
  assert.throws(() => readWorkbook(zipSync(x)).read(0), /缓存/)
  x[main] = sheet('<c r="A2" t="e"><v>#N/A</v></c>')
  assert.throws(() => readWorkbook(zipSync(x)).read(0), /错误值/)
})
test('Reject invalid worksheets before mapping them to a table', () => {
  assert.throws(() => readWorkbook(new Uint8Array()), /xlsx/)
  assert.throws(() => readWorkbook(workbook(['a', 'a'], [[1, 2]])).read(0), /表头|列名/)
  const x = files()
  x[main] = strToU8('<!DOCTYPE worksheet><worksheet/>')
  assert.throws(() => readWorkbook(zipSync(x)).read(0), /DTD/)
  x[main] = strToU8('<worksheet><row><c r="XFD1"><v>123</v></c></row></worksheet>')
  assert.throws(() => readWorkbook(zipSync(x)).read(0), /过大/)
})

test('Excel XML decimal tokens are retained when JS cannot round-trip their digits', () => {
  const x = files()
  x[main] = strToU8(`<worksheet><sheetData>
  <row><c t="inlineStr"><is><t>x</t></is></c><c t="inlineStr"><is><t>y</t></is></c></row>
  <row><c><v>1.12345678901234567890</v></c><c><v>2.500000</v></c></row>
 </sheetData></worksheet>`)
  assert.deepEqual(readWorkbook(zipSync(x)).read(0).rows, [['1.12345678901234567890', 2.5]])
})
