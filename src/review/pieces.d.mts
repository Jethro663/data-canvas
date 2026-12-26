// Type declarations for pieces.mjs (plain JS so tests can run it).
import type { ReviewChange } from '../api'
export interface Piece {
  id: string; path: string; slot: string
  change: 'added' | 'changed' | 'removed' | 'moved'
  what: string; label: string
  details: { key: string; before?: string; after?: string }[]
  needs: string[]; mentions?: string[]
  /** Id of the new item, for a piece that adds one. */
  item?: string | null
  /** Id of the piece that the shape or table in the drawing carries, when that is not this one: a text change and a move share one shape. */
  drawnAs?: string
  conflict: string | null; blocked?: string
  hunk?: { start: number; end: number; del: string[]; add: string[] }
  edit?: { key: string; owner?: string | null; id?: string }
}
export interface ReviewFile extends ReviewChange { mode: 'whole' | 'text' | 'json'; pieces: Piece[] }
export function buildReview(changes: ReviewChange[], titleOf?: (id: string) => string | null): { files: ReviewFile[]; pieces: Piece[] }
export function defaults(pieces: Piece[]): Set<string>
export function decide(pieces: Piece[], rejected: Set<string>, id: string, keep: boolean): Set<string>
export function outcome(file: ReviewFile, rejected: Set<string>): { path: string; draftRev: string | null; liveRev: string | null; take: 'content' | 'draft' | 'delete' | 'none'; content?: string; move?: boolean }
/** Shapes or tables that would cover each other with these choices; `pieces` are the choices about where they stand. */
export function overlaps(file: ReviewFile, rejected: Set<string>): { ids: string[]; names: string[]; pieces: string[] }[]
export function overlay(file: ReviewFile, rejected?: Set<string>): { data: any; marks: Map<string, Piece> } | null
