// Type declarations so the ERD editor can use the layout (plain JS so tests can run it).
export function layoutErd(entities: { id: string; fields?: unknown[] }[], relationships: { from: { entity: string }; to: { entity: string; cardinality: string } }[]): Map<string, { x: number; y: number }>
