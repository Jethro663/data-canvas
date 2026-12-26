// Type declarations so the ERD editor can use the routes (plain JS so tests can run it).
export type RouteEnd = { x: number; y: number; side: 1 | -1 }
export type Route = { path: string; points: [number, number][]; label: [number, number]; from: RouteEnd; to: RouteEnd }
type End = { entity: string; field?: string }
export function routeErd(entities: { id: string; fields?: { id: string }[] }[], relationships: { id: string; from: End; to: End }[], boxes: Map<string, { x: number; y: number; w: number; h: number }>): Map<string, Route>
