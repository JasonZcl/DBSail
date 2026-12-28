import { BaseEdge, useNodes, type Edge, type EdgeProps } from '@xyflow/react'
import type { Relation } from '../shared/joins'

export type RelationLine = Edge<{ relation: Relation; slot: number }, 'relationship'>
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
export function RelationEdge({
  id,
  sourceX: sx,
  sourceY: sy,
  targetX: tx,
  targetY: ty,
  style,
  data,
  markerEnd,
}: EdgeProps<RelationLine>) {
  const nodes = useNodes()
  const slot = data?.slot ?? 0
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
  return <BaseEdge id={id} path={path(points)} markerEnd={markerEnd} style={style} interactionWidth={13} />
}
