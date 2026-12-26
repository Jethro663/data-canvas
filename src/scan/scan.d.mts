// Type declarations so the screens can use the code scan (plain JS so tests can run it).
export interface ScannedCode { files: { path: string; lines: number; test: boolean; imports: string[]; routes: string[]; text: string | null }[]; databases: { path: string; test: boolean; sql: string[] | null; behind: boolean }[]; cut: number; truncated: boolean }
export type Area = 'erd' | 'api' | 'board'
export interface Part { path: string; label: string; kind: string; text: string }
export interface Found {
  files: { path: string }[]
  /** SQLite files that were read completely, with their table names. */
  databases: { path: string; tables: string[] }[]
  tables: { name: string; file: string; how: string }[]
  routes: { method: string; path: string; file: string; sure: boolean; why?: string }[]
  parts: Part[]
  outside: { key: string; kind: string; label: string }[]
  notes: { general: string[]; tables: string[]; routes: string[]; parts: string[] }
}
/** An item of the canvas as the comparison needs it: `data` for boards and ERDs, `content` for documents. */
export interface CanvasItem { id: string; path: string; title: string; kind?: string | null; rev: string; content?: string; data?: any }
export interface Canvas { erds: CanvasItem[]; docs: CanvasItem[]; boards: CanvasItem[] }
/** One difference. `on` is the suggested tick; `fix: false` means there is nothing to draft, only something to know. */
export interface Row { id: string; area: Area; change: 'new' | 'add' | 'change' | 'remove'; label: string; detail: string; on: boolean; fix: boolean; item: CanvasItem | null }
/** How an area was compared. `why` says why it was not. */
export interface AreaState { state: 'none' | 'unknown' | 'new' | 'compared'; why?: string; items?: CanvasItem[]; count?: number }
export interface Draft { files: { path: string; content: string; ifRevision?: string }[]; pins: { item: string; add: string[] }[] }
export function isDatabase(path: unknown): boolean
export function scanCode(code: ScannedCode): Found
export function compare(found: Found, canvas: Canvas): { rows: Row[]; areas: Record<Area, AreaState> }
export function buildDraft(rows: Row[], found: Found, taken: { ids: Set<string>; paths: Set<string> }, options: { today: string; home?: string }): Draft
/** The differences as text to paste to an agent. */
export function asText(rows: Row[], found: Found): string
