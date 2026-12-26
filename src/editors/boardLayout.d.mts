// Type declarations so the board editor can use the layout (plain JS so tests can run it).
export function layoutBoard(shapes: { id: string; parent?: string; w: number; h: number }[], edges: { from: string; to: string }[]): Map<string, { x: number; y: number; w: number; h: number }>
