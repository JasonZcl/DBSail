import type { ViewNode } from '../model'

export const maxDependents = 300
export const maxViewDepth = 8
export interface ViewEdge {
  from: ViewNode
  to: ViewNode
}
export type ViewStep = (sources: ViewNode[]) => Promise<{ edges: ViewEdge[]; partial?: boolean }>
export const nodeKey = (node: ViewNode) => JSON.stringify([node.schema, node.name])

// Keep one shortest path per dependent, not all possible paths through a
// diamond. Grouping reads by level also bounds the number of SQL round trips.
export async function viewPaths(root: ViewNode, read: ViewStep, key = nodeKey, stop = () => false) {
  const paths: ViewNode[][] = []
  let frontier = [root]
  const seen = new Map<string, ViewNode[]>([[key(root), []]])
  let partial = false
  while (frontier.length) {
    if (stop()) return { paths, partial: true }
    const batch = await read(frontier)
    partial ||= !!batch.partial
    const current = new Set(frontier.map(key))
    frontier = []
    for (const { from, to } of batch.edges) {
      const next = key(to)
      if (seen.has(next)) continue
      const parent = key(from)
      if (!current.has(parent)) {
        partial = true
        continue
      }
      const path = seen.get(parent)!
      if (paths.length === maxDependents || path.length >= maxViewDepth) return { paths, partial: true }
      const trail = [...path, to]
      seen.set(next, trail)
      paths.push(trail)
      frontier.push(to)
    }
  }
  return { paths, partial }
}
