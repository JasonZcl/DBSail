import { tr } from '../i18n'
import type { Table } from '../model'
import type { GraphNode, GraphEdge } from '../explore/types'

interface Box {
  position: { x: number; y: number }
  measured?: { width?: number; height?: number }
}
type Point = [number, number]
function path(points: Point[]) {
  const a = points.filter(([x, y], i) => !i || points[i - 1][0] !== x || points[i - 1][1] !== y)
  const move = (p: Point, q: Point, k: number) => p.map((v, i) => v + Math.sign(q[i] - v) * k).join(' ')
  let d = 'M ' + a[0].join(' ')
  for (let i = 1; i < a.length - 1; i++) {
    const before = a[i - 1],
      here = a[i],
      after = a[i + 1]
    const len = (p: Point) => Math.abs(here[0] - p[0]) + Math.abs(here[1] - p[1])
    const k = Math.min(6, len(before) / 2, len(after) / 2)
    d += ' L ' + move(here, before, k) + ' Q ' + here.join(' ') + ' ' + move(here, after, k)
  }
  return d + ' L ' + a[a.length - 1].join(' ')
}

export function relationPath(nodes: Box[], slot: number, sx: number, sy: number, tx: number, ty: number) {
  const offset = 20 + (slot % 6) * 10
  const points: Point[] = [[sx, sy]]
  const obstacles = nodes.filter(
    (n) =>
      n.position.x < Math.max(sx, tx) - 8 && n.position.x + (n.measured?.width ?? 244) > Math.min(sx, tx) + 8,
  )
  if (sx < tx - 10 && !obstacles.length) {
    const mid = sx + Math.min(tx - sx - 8, offset)
    points.push([mid, sy], [mid, ty])
  } else {
    // Bypass nodes in intervening layout columns. Recalculate after a drag.
    const ranges = obstacles.map((n) => [n.position.y - 12, n.position.y + (n.measured?.height ?? 150) + 12])
    const middle = (ty + sy) / 2
    const candidate = [middle, sy, ty, ...ranges.flat()].sort(
      (a, b) => Math.abs(a - middle) - Math.abs(b - middle),
    )
    const y = candidate.find((v) => !ranges.some(([lo, hi]) => v > lo && v < hi)) ?? middle
    points.push([sx + offset, sy], [sx + offset, y], [tx - offset, y], [tx - offset, ty])
  }
  points.push([tx, ty])
  return path(points)
}

export const vertexWidth = 142,
  vertexHeight = 54
export function graphPath(x: number, y: number, u: number, v: number, loop: boolean, offset: number) {
  if (!loop && u + vertexWidth < x - vertexWidth) {
    x -= vertexWidth
    u += vertexWidth
  }
  const midX = (x + u) / 2
  const midY = loop ? y - 68 + offset : (y + v) / 2 + offset
  const sign = x < u ? 1 : -1
  const d = loop
    ? `M ${x},${y} C ${x + 54},${y} ${x + 35},${midY} ${midX},${midY} S ${u - 54},${v} ${u},${v}`
    : `M ${x},${y} C ${x + 64 * sign},${y} ${midX - 38 * sign},${midY} ${midX},${midY} S ${u - 64 * sign},${v} ${u},${v}`
  return { d, midX, midY }
}

// SVG exports are reconstructed from the visible model, never serialized from
// the DOM. Only the displayed labels travel, without connection details,
// property JSON, SQL, stylesheets, handlers or external image references.
const xml = (v: string) =>
  v
    .replace(/[\uD800-\uDFFF]/gu, '�')
    .replace(/[\u0000-\u001f\ufffe\uffff]/g, ' ')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;')
const number = (n: number) => Number(n.toFixed(2))
const font = '#19304c'
function label(
  x: number,
  y: number,
  text: string,
  size: number,
  max: number,
  fill = font,
  bold = false,
  right = false,
) {
  let str = '',
    width = 0
  for (const c of text) {
    width += size * (!/[ -~]/.test(c) ? 1.03 : /[A-Z0-9_#%]/.test(c) ? 0.73 : 0.57)
    if (width > max) {
      str += '…'
      break
    }
    str += c
  }
  return `<text x="${x}" y="${y}" font-size="${size}" fill="${fill}" font-weight="${bold ? 600 : 400}" text-anchor="${right ? 'end' : 'start'}">${xml(str)}${str === text ? '' : '<title>' + xml(text) + '</title>'}</text>`
}
class Picture {
  private x0 = Infinity
  private y0 = Infinity
  private x1 = -Infinity
  private y1 = -Infinity
  private links: string[] = []
  private boxes: string[] = []
  private tags: string[] = []
  private include(x: number, y: number) {
    this.x0 = Math.min(this.x0, x)
    this.y0 = Math.min(this.y0, y)
    this.x1 = Math.max(this.x1, x)
    this.y1 = Math.max(this.y1, y)
  }
  box(x: number, y: number, w: number, h: number, markup: string) {
    this.include(x, y)
    this.include(x + w, y + h)
    this.boxes.push(`<g transform="translate(${number(x)} ${number(y)})">${markup}</g>`)
  }
  arrow(d: string, title: string, bold = false) {
    this.links.push(
      `<path d="${d}" stroke="${bold ? '#2055c9' : '#88a3c7'}" stroke-width="${bold ? 2.5 : 1.6}" fill="none" marker-end="url(#arrow)"><title>${xml(title)}</title></path>`,
    )
  }
  tag(x: number, y: number, text: string) {
    const w = Math.max(
      44,
      Math.min(
        124,
        Array.from(text.slice(0, 22)).reduce((n, c) => n + (/[ -~]/.test(c) ? 8 : 12), 18),
      ),
    )
    this.include(x - w / 2, y - 12)
    this.include(x + w / 2, y + 12)
    this.tags.push(
      `<g transform="translate(${number(x - w / 2)} ${number(y - 11)})"><rect width="${w}" height="22" rx="5" fill="#f3f7ff" stroke="#b2c7e5"/>${label(8, 15, text, 11, w - 19, '#37547e', true)}</g>`,
    )
  }
  draw(title: string) {
    if (!this.boxes.length || ![this.x0, this.x1, this.y0, this.y1].every(Number.isFinite))
      throw new Error(tr('当前没有可导出的图形。'))
    const width = Math.ceil(this.x1 - this.x0) + 196,
      height = Math.ceil(this.y1 - this.y0) + 88
    const x = Math.floor(this.x0) - 98,
      y = Math.floor(this.y0) - 44
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${x} ${y} ${width} ${height}" font-family="Segoe UI,Microsoft YaHei,Noto Sans CJK SC,sans-serif" role="img">
<title>${xml(title)}</title>
<defs><marker id="arrow" viewBox="0 0 10 10" markerWidth="7" markerHeight="7" refX="9" refY="5" orient="auto"><path d="M0 0 L10 5 L0 10Z" fill="#6789be"/></marker></defs>
<rect x="${x}" y="${y}" width="${width}" height="${height}" fill="#f7fafe"/>
${this.links.join('\n')}
${this.boxes.join('\n')}
${this.tags.join('\n')}
</svg>`
  }
}
type Entity = Box & { id: string; data: { table: Table; focus: boolean } }
type Reference = {
  id: string
  source: string
  target: string
  sourceHandle?: string | null
  targetHandle?: string | null
  ariaLabel?: string
  data?: { slot: number }
}
export function schemaSvg(nodes: Entity[], edges: Reference[], selected?: string) {
  const image = new Picture()
  const indexed = new Map(nodes.map((n) => [n.id, n]))
  if (nodes.reduce((n, v) => n + v.data.table.columns.length, 0) > 25000)
    throw new Error(tr('图中字段超过 25,000 个，请先聚焦到需要的表。'))
  const boxes = nodes.map((n) => ({
    position: n.position,
    measured: { width: 244, height: n.data.table.columns.length * 25 + 40 },
  }))
  for (const {
    data: { table, focus },
    position: { x, y },
  } of nodes) {
    const h = table.columns.length * 25 + 40
    const parts = [
      `<rect width="244" height="${h}" rx="8" fill="#ffffff" stroke="${focus ? '#2765dc' : '#bdcde3'}" stroke-width="${focus ? 2 : 1}"/><path d="M1 34 V8 Q1 1 8 1 H236 Q243 1 243 8 V34Z" fill="#e8f0ff"/>`,
      label(11, 22, table.name, 14, 175, '#1954b0', true),
      label(233, 22, String(table.columns.length), 12, 39, '#45648e', false, true),
    ]
    const refs = new Set(table.refs.map((r) => r.column))
    table.columns.forEach((c, i) => {
      const y = 52 + i * 25
      if (i) parts.push(`<path d="M10 ${y - 17}h224" stroke="#edf2f8"/>`)
      if (c.pk || refs.has(c.name))
        parts.push(label(9, y, c.pk ? 'PK' : 'FK', 10, 22, c.pk ? '#a46300' : '#2462cb', true))
      parts.push(label(32, y, c.name, 12, 100), label(233, y, c.type, 11, 83, '#536986', false, true))
    })
    image.box(x, y, 244, h, parts.join(''))
  }
  for (const edge of edges) {
    const start = indexed.get(edge.source)?.position,
      end = indexed.get(edge.target)?.position
    const i = Number(edge.sourceHandle?.slice(3)),
      j = Number(edge.targetHandle?.slice(2))
    if (!start || !end || !Number.isInteger(i) || !Number.isInteger(j)) continue
    image.arrow(
      relationPath(
        boxes,
        edge.data?.slot ?? 0,
        start.x + 244,
        start.y + 47.5 + i * 25,
        end.x,
        end.y + 47.5 + j * 25,
      ),
      edge.ariaLabel || '',
      selected === edge.id,
    )
  }
  return image.draw(tr('DBSail · 表关系图'))
}
type Vertex = Box & { id: string; data: { node: GraphNode; color: string } }
type Arc = { source: string; target: string; data?: { record: GraphEdge; offset: number } }
const colors = new Map([
  ['var(--accent)', '#2563d8'],
  ['var(--teal)', '#008277'],
  ['var(--purple)', '#8051c8'],
  ['var(--orange)', '#b15c10'],
  ['var(--red)', '#be3f56'],
])
export function graphSvg(nodes: Vertex[], edges: Arc[]) {
  const image = new Picture()
  const byId = new Map(nodes.map((n) => [n.id, n.position]))
  for (const {
    position: { x, y },
    data: { node, color },
  } of nodes) {
    const accent = colors.get(color) || '#2563d8'
    image.box(
      x,
      y,
      vertexWidth,
      vertexHeight,
      `<rect width="${vertexWidth}" height="${vertexHeight}" fill="white" stroke="${accent}" stroke-width="1.5" rx="9"/><path d="M2 9 V45" stroke="${accent}" stroke-width="4" stroke-linecap="round"/>` +
        label(14, 22, node.title, 13, 108, font, true) +
        label(14, 40, node.labels.join(' · ') || tr('节点'), 11, 108, accent, true),
    )
  }
  for (const { source, target, data } of edges) {
    const start = byId.get(source),
      end = byId.get(target)
    if (!start || !end || !data) continue
    const { d, midX, midY } = graphPath(
      start.x + vertexWidth,
      start.y + vertexHeight / 2,
      end.x,
      end.y + vertexHeight / 2,
      source === target,
      data.offset,
    )
    image.arrow(d, data.record.type)
    image.tag(midX, midY, data.record.type)
  }
  return image.draw(tr('DBSail · Neo4j 关系图'))
}
