import type { Grid } from '../model'
export interface SearchSelection {
  index: string
  mode: 'text' | 'dsl'
  query: string
  fields: string[]
  sort?: { field: string; desc: boolean }
}
export interface SearchSchema {
  fields: { name: string; type: string; format?: string; source?: string }[]
  more: boolean
}
export interface SearchPage {
  documents: { id: string; index: string; json: string; score?: number }[]
  total: number
  offset: number
  cursor?: string
  took: number
}
export interface GraphCatalog {
  labels: string[]
  types: string[]
  properties: string[]
}
export interface GraphNode {
  id: string
  labels: string[]
  title: string
  json: string
}
export interface GraphEdge {
  id: string
  from: string
  to: string
  type: string
  json: string
}
export interface GraphResult {
  nodes: GraphNode[]
  edges: GraphEdge[]
  grid: Grid
  duration: number
  clipped: boolean
}
