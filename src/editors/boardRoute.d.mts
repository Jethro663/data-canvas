// Type declarations so the board editor can use the routes (plain JS so tests can run it).
export type BoardWay = { path: string; points: [number, number][]; label: [number, number]; from: string; to: string }
type Line = { id: string; from: string; to: string; label?: string; fromHandle?: string | null; toHandle?: string | null }
export function routeBoard(edges: Line[], boxes: Map<string, { x: number; y: number; w: number; h: number; kind?: string }>, solid: string[], dragging?: boolean): Map<string, BoardWay>
