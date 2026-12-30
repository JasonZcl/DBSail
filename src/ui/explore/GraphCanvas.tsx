import { tr } from '../../shared/i18n'
import { useMemo, useState } from 'react'
import {
  Background,
  BaseEdge,
  Controls,
  EdgeLabelRenderer,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  useNodesState,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
} from '@xyflow/react'
import * as dagre from '@dagrejs/dagre'
import '@xyflow/react/dist/style.css'
import {
  graphPath,
  graphSvg,
  vertexWidth as width,
  vertexHeight as height,
} from '../../shared/catalog/diagram'
import { download } from '../api'
import { Copy, Expand, Download, X } from 'lucide-react'
import type { GraphEdge, GraphNode, GraphResult } from '../../shared/explore/types'
import { Button, IconButton } from '../primitives'
import { copyText, report } from '../state'
import { JsonView } from './JsonView'

type Vertex = Node<{ node: GraphNode; color: string }, 'vertex'>
type Link = Edge<{ record: GraphEdge; offset: number }, 'link'>
const shades = ['var(--accent)', 'var(--teal)', 'var(--purple)', 'var(--orange)', 'var(--red)']

function VertexView({ data: { node, color } }: NodeProps<Vertex>) {
  return (
    <div className="graph-vertex" style={{ borderColor: color, width, height }}>
      <Handle type="target" position={Position.Left} />
      <b className="truncate" title={node.title}>
        {node.title}
      </b>
      <small className="truncate" style={{ color }}>
        {node.labels.join(' · ') || tr('节点')}
      </small>
      <Handle type="source" position={Position.Right} />
    </div>
  )
}
function Arc({
  id,
  sourceX: x,
  sourceY: y,
  targetX: u,
  targetY: v,
  source,
  target,
  data,
  markerEnd,
  selected,
}: EdgeProps<Link>) {
  const offset = data?.offset || 0
  const { d: path, midX, midY } = graphPath(x, y, u, v, source === target, offset)
  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        markerEnd={markerEnd}
        style={{ stroke: selected ? 'var(--accent)' : '#839bbd', strokeWidth: selected ? 2.4 : 1.55 }}
      />
      <EdgeLabelRenderer>
        <div
          className="graph-edge-label"
          style={{ transform: `translate(-50%, -50%) translate(${midX}px,${midY}px)` }}
        >
          {data?.record.type}
        </div>
      </EdgeLabelRenderer>
    </>
  )
}
const vertexTypes = { vertex: VertexView },
  edgeTypes = { link: Arc }
function place(result: GraphResult) {
  const vertices = new Map(result.nodes.map((n) => [n.id, n]))
  for (const edge of result.edges)
    for (const id of [edge.from, edge.to])
      if (!vertices.has(id) && vertices.size < 150)
        vertices.set(id, {
          id,
          title: tr('节点 ') + id.split(':').at(-1),
          labels: [],
          json: JSON.stringify({ id }),
        })
  const links = result.edges.filter((e) => vertices.has(e.from) && vertices.has(e.to))
  const g = new dagre.graphlib.Graph()
  g.setGraph({ rankdir: 'LR', nodesep: 52, ranksep: 148, marginx: 12, marginy: 24 })
  g.setDefaultEdgeLabel(() => ({}))
  for (const node of vertices.values()) g.setNode(node.id, { width, height })
  const groups = new Map<string, GraphEdge[]>()
  for (const link of links) {
    if (link.from !== link.to) g.setEdge(link.from, link.to)
    const key = JSON.stringify([link.from, link.to].sort())
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key)!.push(link)
  }
  dagre.layout(g)
  // Pack disconnected paths into rows instead of a single tall column.
  const components = dagre.graphlib.alg.components(g)
  const cols =
    components.length <= 3 && links.length
      ? 1
      : Math.max(1, Math.round(Math.sqrt(components.length * (links.length ? 0.56 : 1.1))))
  let left = 0,
    top = 0,
    bottom = 0
  const colors = new Map<string, string>(),
    nodes: Vertex[] = []
  components.forEach((ids, index) => {
    if (index % cols === 0) {
      left = 0
      top = bottom
    }
    const points = ids.map((id) => g.node(id))
    const minX = Math.min(...points.map((p) => p.x)),
      minY = Math.min(...points.map((p) => p.y))
    for (const id of ids) {
      const node = vertices.get(id)!,
        label = node.labels[0] || ''
      if (!colors.has(label)) colors.set(label, shades[colors.size % shades.length])
      const point = g.node(id)
      nodes.push({
        id,
        width,
        height,
        type: 'vertex',
        position: { x: left + point.x - minX, y: top + point.y - minY },
        data: { node, color: colors.get(label)! },
      })
    }
    left += Math.max(...points.map((p) => p.x)) - minX + width + 76
    bottom = Math.max(bottom, top + Math.max(...points.map((p) => p.y)) - minY + height + 86)
  })
  const edges: Link[] = Array.from(groups.values()).flatMap((group) =>
    group.map((record, i) => ({
      id: record.id,
      source: record.from,
      target: record.to,
      type: 'link' as const,
      data: { record, offset: record.from === record.to ? -i * 32 : (i - (group.length - 1) / 2) * 32 },
      markerEnd: { type: MarkerType.ArrowClosed, color: '#839bbd', width: 16, height: 16 },
    })),
  )
  return { nodes, edges }
}
export default function GraphCanvas({
  result,
  neighbors,
  busy,
}: {
  result: GraphResult
  neighbors: (id: string) => void
  busy: boolean
}) {
  const graph = useMemo(() => place(result), [result])
  const [nodes, , onNodesChange] = useNodesState(graph.nodes)
  const [detail, inspect] = useState<GraphNode | GraphEdge>()
  return (
    <div className="graph-canvas">
      <ReactFlow<Vertex, Link>
        nodes={nodes}
        edges={graph.edges}
        nodeTypes={vertexTypes}
        edgeTypes={edgeTypes}
        onNodesChange={onNodesChange}
        onNodeClick={(_, node) => inspect(node.data.node)}
        onEdgeClick={(_, edge) => inspect(edge.data?.record)}
        onPaneClick={() => inspect(undefined)}
        nodesConnectable={false}
        edgesReconnectable={false}
        deleteKeyCode={null}
        minZoom={0.08}
        maxZoom={2.2}
        fitView
        fitViewOptions={{ padding: graph.edges.some((e) => e.target === e.source) ? 56 : 22, maxZoom: 1.25 }}
        onlyRenderVisibleElements
      >
        <Background gap={22} color="var(--line-strong)" />
        <Controls showInteractive={false} />
      </ReactFlow>
      <div className="graph-download">
        <IconButton
          icon={Download}
          title={tr('导出关系图 SVG')}
          onClick={() => {
            try {
              download(graphSvg(nodes, graph.edges), tr('Neo4j-关系图.svg'), 'image/svg+xml;charset=utf-8')
            } catch (e) {
              report(e)
            }
          }}
        />
      </div>
      {detail && (
        <aside className="json-detail graph-detail">
          <div className="explorer-strip">
            <strong>{'labels' in detail ? tr('节点属性') : tr('关系属性')}</strong>
            <span className="grow" />
            <IconButton icon={Copy} title={tr('复制属性')} onClick={() => copyText(detail.json)} />
            <IconButton icon={X} title={tr('关闭属性')} onClick={() => inspect(undefined)} />
          </div>
          <JsonView raw={detail.json} />
          {'labels' in detail && (
            <Button tone="soft" icon={Expand} disabled={busy} onClick={() => neighbors(detail.id)}>
              {tr('查看相邻节点')}
            </Button>
          )}
        </aside>
      )}
    </div>
  )
}
