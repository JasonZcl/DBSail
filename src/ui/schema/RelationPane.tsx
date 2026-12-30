import { objectScope } from '../../shared/sql/statements'
import { tr } from '../../shared/i18n'
import { useEffect, useMemo, useState } from 'react'
import {
  Background,
  Controls,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useNodesState,
  useReactFlow,
  type Node,
  type NodeProps,
} from '@xyflow/react'
import * as dagre from '@dagrejs/dagre'
import '@xyflow/react/dist/style.css'
import {
  Database,
  KeyRound,
  Link2,
  Download,
  LocateFixed,
  Network,
  RefreshCw,
  Table2,
  SquareTerminal,
} from 'lucide-react'
import { type Table } from '../../shared/model'
import { schemaSvg } from '../../shared/catalog/diagram'
import { download } from '../api'
import { Button, cx, Empty, IconButton } from '../primitives'
import { relations, relationQuery, joinCondition } from '../../shared/sql/joins'
import { RelationEdge, type RelationLine } from './RelationEdge'
import { patchTab, profileBy, report, useApp, type ERTab } from '../state'
import { openSql, openTable, refresh } from '../workbench'

type TableNode = Node<{ table: Table; profile: string; focus: boolean }, 'relation'>
function Entity({ data: { table, profile, focus }, selected }: NodeProps<TableNode>) {
  return (
    <div className={cx('entity', (selected || focus) && 'focused')}>
      <div className="entity-title">
        <Table2 size={15} />
        <button
          title={tr('打开表数据')}
          className="truncate nodrag"
          onClick={() => openTable(profile, table.name)}
        >
          {table.name}
        </button>
        <small>{table.columns.length}</small>
      </div>
      {table.columns.map((c, i) => (
        <div className="entity-column" key={c.name}>
          <Handle type="target" id={'in' + i} position={Position.Left} isConnectable={false} />
          {c.pk ? (
            <KeyRound size={12} className="gold" />
          ) : table.refs.some((f) => f.column === c.name) ? (
            <Link2 size={12} className="accent" />
          ) : (
            <i />
          )}
          <span className="truncate">{c.name}</span>
          <small className="truncate">{c.type}</small>
          <Handle type="source" id={'out' + i} position={Position.Right} isConnectable={false} />
        </div>
      ))}
    </div>
  )
}
const types = { relation: Entity }
const edgeTypes = { relationship: RelationEdge }
const fit = { padding: 28, maxZoom: 1.1 }
function layout(tables: Table[], profile: string, focus?: string) {
  const visible = tables
    .filter((t) => t.kind === 'table')
    .filter(
      (t) =>
        !focus ||
        t.name === focus ||
        t.refs.some((r) => r.table === focus) ||
        tables.find((x) => x.name === focus)?.refs.some((r) => r.table === t.name),
    )
    .slice(0, 100)
  const g = new dagre.graphlib.Graph()
  g.setGraph({ rankdir: 'LR', nodesep: 34, ranksep: 96, marginx: 16, marginy: 16 })
  g.setDefaultEdgeLabel(() => ({}))
  const edges: RelationLine[] = []
  const links = relations(visible)
  const nodes: TableNode[] = visible.map((t, i) => {
    const id = 'n' + i
    g.setNode(id, { width: 244, height: t.columns.length * 25 + 40 })
    return {
      id,
      type: 'relation',
      position: { x: 0, y: 0 },
      data: { table: t, profile, focus: focus === t.name },
    }
  })
  for (const [i, t] of visible.entries()) {
    for (const [j, link] of links.entries()) {
      if (link.from !== t.name) continue
      const to = visible.findIndex((t) => t.name === link.to)
      if (to < 0) continue
      for (const [k, r] of link.pairs.entries()) {
        const fromCol = t.columns.findIndex((c) => c.name === r.column)
        const toCol = visible[to].columns.findIndex((c) => c.name === r.target || (!r.target && c.pk))
        if (fromCol < 0 || toCol < 0) continue
        g.setEdge('n' + i, 'n' + to)
        edges.push({
          id: i + '-' + j + '-' + k,
          data: { relation: link, slot: j },
          ariaLabel: joinCondition(link, link.from, link.to),
          source: 'n' + i,
          target: 'n' + to,
          sourceHandle: 'out' + fromCol,
          targetHandle: 'in' + toCol,
          type: 'relationship',
          style: { stroke: '#7196db', strokeWidth: 1.6 },
          markerEnd: { type: MarkerType.ArrowClosed, color: '#7196db', height: 14, width: 14 },
        })
      }
    }
  }
  dagre.layout(g)
  for (const n of nodes) {
    const center = g.node(n.id)
    n.position = { x: center.x - 122, y: center.y - (center.height ?? 0) / 2 }
  }
  return { nodes, edges, links }
}
function Diagram({ tab }: { tab: ERTab }) {
  const cat = useApp((s) => s.catalogs[tab.profile])
  const minimap = useApp((s) => s.prefs.minimap)
  const graph = useMemo(
    () => layout(cat?.tables ?? [], tab.profile, tab.focus),
    [cat, tab.profile, tab.focus],
  )
  const [nodes, setNodes, onNodesChange] = useNodesState<TableNode>(graph.nodes)
  const { fitView } = useReactFlow()
  const [picked, pick] = useState<string>()
  const active = graph.edges.find((e) => e.id === picked)?.data?.relation
  const edges = useMemo<RelationLine[]>(
    () =>
      !active
        ? graph.edges
        : graph.edges.map((e) =>
            e.data?.relation === active
              ? { ...e, animated: true, zIndex: 8, style: { stroke: 'var(--accent)', strokeWidth: 2.5 } }
              : { ...e, style: { ...e.style, opacity: 0.42 } },
          ),
    [graph, active],
  )
  const generate = () => {
    if (active)
      openSql(
        relationQuery(profileBy(tab.profile)!.engine, active, objectScope(profileBy(tab.profile)!, cat)),
        tab.profile,
        active.from + ' · ' + active.to + '.sql',
      )
  }
  useEffect(() => {
    setNodes(graph.nodes)
    pick(undefined)
    const timer = setTimeout(() => void fitView(fit), 80)
    return () => clearTimeout(timer)
  }, [graph, setNodes, fitView])
  return (
    <div className="diagram">
      <div className="toolbar">
        <Network size={17} className="accent" />
        <strong>{tr('关系图')}</strong>
        <span className="sep" />
        <select
          aria-label={tr('聚焦关系表')}
          value={tab.focus ?? ''}
          onChange={(e) => patchTab(tab.id, { focus: e.target.value || undefined })}
        >
          <option value="">{tr('全部表')}</option>
          {cat?.tables
            .filter((t) => t.kind === 'table')
            .map((t) => (
              <option key={t.name}>{t.name}</option>
            ))}
        </select>
        <span className="muted">
          {nodes.length} {tr('张表 · ')}
          {graph.links.length} {tr('条关联')}
          {!tab.focus && cat && cat.tables.length > 100 ? tr(' · 显示前 100 张表') : ''}
        </span>
        <span className="grow" />
        {!!graph.links.length && (
          <>
            <select
              aria-label={tr('选择外键')}
              title={active ? joinCondition(active, active.from, active.to) : undefined}
              value={active ? graph.links.indexOf(active) : -1}
              onChange={(event) =>
                pick(
                  graph.edges.find((e) => e.data?.relation === graph.links[Number(event.target.value)])?.id,
                )
              }
            >
              <option value={-1}>{tr('选择外键或点选连线')}</option>
              {graph.links.map((r, i) => (
                <option key={i} value={i}>
                  {joinCondition(r, r.from, r.to)}
                </option>
              ))}
            </select>
            <Button small tone="soft" icon={SquareTerminal} disabled={!active} onClick={generate}>
              {tr('生成 JOIN')}
            </Button>
          </>
        )}
        <Button small tone="ghost" icon={LocateFixed} onClick={() => void fitView({ ...fit, duration: 250 })}>
          {tr('适应窗口')}
        </Button>
        <IconButton
          title={tr('导出关系图 SVG')}
          icon={Download}
          disabled={!nodes.length}
          onClick={() => {
            try {
              download(
                schemaSvg(nodes, edges, picked),
                (tab.focus || cat?.database || 'DBSail') + tr('-关系图.svg'),
                'image/svg+xml;charset=utf-8',
              )
            } catch (e) {
              report(e)
            }
          }}
        />
        <IconButton title={tr('重新加载关系')} icon={RefreshCw} onClick={() => refresh(tab.profile)} />
      </div>
      {!nodes.length ? (
        <Empty icon={Database} title={tr('当前没有可展示的表')}>
          <Button onClick={() => refresh(tab.profile)}>{tr('刷新连接')}</Button>
        </Empty>
      ) : (
        <div className="canvas">
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={types}
            edgeTypes={edgeTypes}
            onNodesChange={onNodesChange}
            onEdgeClick={(_, edge) => pick(edge.id)}
            onPaneClick={() => pick(undefined)}
            fitViewOptions={fit}
            onNodeDoubleClick={(_, node) => openTable(tab.profile, node.data.table.name, 'columns')}
            nodesConnectable={false}
            edgesReconnectable={false}
            deleteKeyCode={null}
            minZoom={0.15}
            maxZoom={1.8}
            fitView
          >
            <Background gap={17} size={1} color="var(--line-strong)" />
            <Controls showInteractive={false} />
            {minimap && (
              <MiniMap
                pannable
                zoomable
                nodeColor="var(--accentbg)"
                maskColor="rgba(100,135,180,.15)"
                style={{ width: 155, height: 100 }}
              />
            )}
          </ReactFlow>
        </div>
      )}
    </div>
  )
}
export default function RelationPane({ tab }: { tab: ERTab }) {
  return (
    <ReactFlowProvider>
      <Diagram tab={tab} />
    </ReactFlowProvider>
  )
}
