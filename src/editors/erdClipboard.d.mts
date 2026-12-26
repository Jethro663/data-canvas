// Type declarations so the ERD editor can use the clipboard helpers (plain JS so tests can run them).
type AnyField = { id: string; name: string; references?: { entity: string; field?: string }; [k: string]: unknown }
type AnyIndex = { id: string; fields: string[]; [k: string]: unknown }
type AnyEntity = { id: string; name: string; x?: number; y?: number; fields: AnyField[]; indexes?: AnyIndex[]; [k: string]: unknown }
type AnyEnd = { entity: string; field?: string }
type AnyRel = { id: string; from: AnyEnd; to: AnyEnd; [k: string]: unknown }
export type ErdClipboard<E = AnyEntity, R = AnyRel> = { format: 'jdc-erd-selection'; version: number; source?: string; entities: E[]; relationships: R[] }
export const CLIPBOARD_FORMAT: 'jdc-erd-selection'
export function copyEntities<E extends AnyEntity, R extends AnyRel>(erd: { id?: string; entities: E[]; relationships: R[] }, ids: Iterable<string>): ErdClipboard<E, R> | null
export function parseClipboard(text: string): ErdClipboard | null
export function pasteEntities<E extends AnyEntity, R extends AnyRel>(clip: ErdClipboard<E, R>, into: { id?: string; entities: E[]; relationships: R[] }, opts: { offset?: { x: number; y: number }; newId: (prefix: string) => string }): { entities: E[]; relationships: R[]; dropped: number }
