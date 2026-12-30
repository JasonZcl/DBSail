import { relationPath } from '../../shared/catalog/diagram'
import { BaseEdge, useNodes, type Edge, type EdgeProps } from '@xyflow/react'
import type { Relation } from '../../shared/sql/joins'

export type RelationLine = Edge<{ relation: Relation; slot: number }, 'relationship'>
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
  const d = relationPath(nodes, slot, sx, sy, tx, ty)
  return <BaseEdge id={id} path={d} markerEnd={markerEnd} style={style} interactionWidth={13} />
}
