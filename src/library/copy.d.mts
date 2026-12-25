// Type declarations for copy.mjs (plain JS so tests can run it).
import type { Lesson } from './lessons/index.mjs'
export type Role = 'board' | 'flow' | 'erd'
export function diagramItems(lesson: Lesson, title: string): { role: Role; type: 'board' | 'erd'; title: string; data: any }[]
export function guideMarkdown(lesson: Lesson, title: string, ids: Partial<Record<Role, string>>): string
