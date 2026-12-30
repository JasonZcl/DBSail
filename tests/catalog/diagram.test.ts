import { test } from 'node:test'
import assert from 'node:assert/strict'
import { SaxesParser } from 'saxes'
import { graphSvg, schemaSvg, graphPath } from '../../src/shared/catalog/diagram'
import { col, obj } from '../../src/server/drivers/base'
import type { GraphNode } from '../../src/shared/explore/types'
function check(svg: string) {
  const parser = new SaxesParser({ xmlns: true })
  let count = 0
  parser.on('opentag', (tag) => {
    assert.ok(['svg', 'title', 'marker', 'defs', 'g', 'rect', 'path', 'text'].includes(tag.local))
    if (tag.local === 'svg') {
      const box = tag.attributes.viewBox.value.split(' ').map(Number)
      assert.ok(box.length === 4 && box.every(Number.isFinite) && box[2] > 0 && box[3] > 0)
    }
    for (const k of Object.keys(tag.attributes)) assert.doesNotMatch(k, /^(?:on|href|style)/i)
    count++
  })
  parser.write(svg).close()
  assert.ok(count > 10)
  assert.doesNotMatch(svg, /NaN|Infinity|private-note|<script|<image|<foreignObject|javascript:/)
}
test('Schema SVG follows table positions and column handles, escapes text and omits values and comments', () => {
  const a = obj('客户 & 🚢', 'table', 'private-note')
  a.columns.push(col('id', 'INTEGER', { pk: true, comment: 'private-note' }))
  const b = obj('发票', 'table')
  b.columns.push(
    col('序号', 'INTEGER', { pk: true }),
    col('user_id', 'BIGINT'),
    col('</text><script>', 'VARCHAR(100)'),
  )
  b.refs.push({ column: 'user_id', table: a.name, target: 'id' })
  const nodes = [
    { id: 'a', position: { x: 440, y: 12 }, data: { table: a, focus: true } },
    { id: 'b', position: { x: -30, y: 5 }, data: { table: b, focus: false } },
  ]
  const edges = [
    {
      id: 'r',
      source: 'b',
      sourceHandle: 'out1',
      target: 'a',
      targetHandle: 'in0',
      ariaLabel: '发票.user_id = 客户.id',
    },
  ]
  const first = schemaSvg(nodes, edges, 'r')
  check(first)
  assert.ok(
    first.includes('客户 &amp; 🚢') &&
      first.includes('PK') &&
      first.includes('FK') &&
      first.includes('发票.user_id = 客户.id'),
  )
  nodes[0].position.x = 378
  const moved = schemaSvg(nodes, edges)
  check(moved)
  assert.notEqual(moved, first)
  assert.ok(moved.includes('translate(378 12)'))
  assert.throws(() => schemaSvg([], []), /图形/)
})
test('Neo4j exports displayed labels and arcs only, including self loops and reversed links', () => {
  const make = (id: string, x: number) => {
    const node: GraphNode = {
      id,
      title: id === 'a' ? '用户 <image/>' : '城市',
      json: '{"message":"private-note"}',
      labels: ['标签\u0000中文'],
    }
    return { id, position: { x, y: 66 }, data: { node, color: 'var(--teal)' } }
  }
  const edges = [
    ['a', 'b'],
    ['b', 'a'],
    ['a', 'a'],
  ].map(([source, target], i) => ({
    source,
    target,
    data: {
      record: { id: 'e' + i, from: source, to: target, type: '连接 < & ' + i, json: 'private-note' },
      offset: 16 - i * 16,
    },
  }))
  const svg = graphSvg([make('a', 0), make('b', 360)], edges)
  check(svg)
  assert.ok(svg.includes('连接 &lt; &amp;') && svg.includes('标签 中文'))
  assert.equal((svg.match(/marker-end=/g) || []).length, 3)
  assert.equal(graphPath(502, 15, 0, 15, false, 0).midX, 251)
})
