// Type declarations so the ERD editor can use the layout (plain JS so tests can run it).
type Table = { id: string; name?: string; description?: string; x?: number; y?: number; fields?: { name?: string; type?: string }[] }
type Relation = { from: { entity: string; cardinality?: string }; to: { entity: string; cardinality?: string } }
type Places = Map<string, { x: number; y: number }>
export const HEAD_H: number
export const ROW_H: number
export function footText(entity: { description?: string; code?: unknown }): string
export function tableSize(entity: Omit<Table, 'id'>): { w: number; h: number; foot: number; lines: number }
export function layoutErd(entities: Table[], relationships: Relation[]): Places
export function bottomOf(entities: Table[]): number
export function placesOf(entities: Table[], relationships: Relation[]): Places
