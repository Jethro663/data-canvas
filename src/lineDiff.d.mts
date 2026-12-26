// Type declarations for lineDiff.mjs (plain JS so tests can run it).
export function lineDiff(a: string, b: string): { t: 'same' | 'add' | 'del'; s: string }[]
export interface CodeLine { t: 'same' | 'add' | 'del'; s: string; a: number | null; b: number | null }
export function codeDiff(old: string | null, now: string | null, around?: number): { hunks: CodeLine[][]; added: number; removed: number }
