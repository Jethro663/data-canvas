// The shape of a lesson (plain JS files so tests can run them). Texts are Markdown unless noted.
export interface Diagram { title?: string; nodes: any[]; edges: any[] }
/** One step of a walk. `at` lists ids of the shapes and lines on the board that light up. */
export interface Step { at: string[]; text: string }
/** One story told on the board. `trouble` marks a story in which something goes wrong. */
export interface Walk { title: string; trouble?: boolean; steps: Step[] }
export interface Source { title: string; by: string; url: string; note: string; kind: 'web' | 'pdf' | 'book' }
export interface Lesson {
  id: string
  /** Plain text. */
  title: string
  tagline: string
  idea: string
  board: Diagram
  /** What each shape on the board is for, by shape id. */
  parts: Record<string, string>
  walks: Walk[]
  flow: Diagram & { title: string }
  /** Plain text: a folder layout and a short example. The example shows the idea and is not a complete program. */
  code: { layout?: string; title: string; text: string }
  erd?: { title: string; entities: any[]; relationships: any[] }
  use: string[]
  avoid: string[]
  /** What usually breaks first, and what to do about it. */
  breaks: { what: string; fix: string }[]
  check: { q: string; a: string }[]
  sources: Source[]
}
export const STAGES: { title: string; note: string; lessons: Lesson[] }[]
export const LESSONS: Lesson[]
