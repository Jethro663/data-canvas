// Type declarations for lineDiff.mjs (plain JS so tests can run it).
export function lineDiff(a: string, b: string): { t: 'same' | 'add' | 'del'; s: string }[]
