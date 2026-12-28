export interface MongoCollection {
  name: string
  type: string
}
export interface MongoPage {
  // Canonical Extended JSON keeps BSON values intact across IPC and downloads.
  documents: string[]
  next?: number
}
export interface MongoSelection {
  collection: string
  filter: string
  projection: string
  sort: string
}
export interface MongoQuery extends MongoSelection {
  offset: number
  size: number
}
export const mongoQueryLimit = 32768
export const mongoPageLimit = 100
