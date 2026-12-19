// Type declarations so the board editor can use the clipboard helpers (plain JS so tests can run them).
type Pos = { x: number; y: number }
type AnyNode = { id: string; kind: string; x: number; y: number; width?: number; height?: number; parent?: string; [k: string]: unknown }
type AnyEdge = { id: string; from: string; to: string; [k: string]: unknown }
export type BoardClipboard<N extends AnyNode = AnyNode, E extends AnyEdge = AnyEdge> = { format: 'jdc-board-selection'; version: number; source?: string; nodes: N[]; edges: E[] }
export const CLIPBOARD_FORMAT: 'jdc-board-selection'
export function copySelection<N extends AnyNode, E extends AnyEdge>(board: { id?: string; nodes: N[]; edges: E[] }, selectedIds: Iterable<string>): BoardClipboard<N, E> | null
export function parseClipboard(text: string): BoardClipboard | null
export function payloadBounds(payload: BoardClipboard): Pos & { width: number; height: number }
export function pasteNodes<N extends AnyNode, E extends AnyEdge>(payload: BoardClipboard<N, E>, opts: { offset?: Pos; newId: (prefix: string) => string; takenIds?: Set<string> }): { nodes: N[]; edges: E[] }
