// Type declarations for page.mjs (plain JS so tests can run it).
import type { Graph, TraceReport } from '../api'
export interface ExportItem {
  address: string; id: string | null; path: string; type: string; kind: string | null; title: string; status: string | null; tags: string[]; errors: string[]
  html?: string; data?: any; raw?: string; sql?: string
}
export function addressesFor(paths: Iterable<string>): Map<string, string>
export function buildPage(project: { name: string; date: string; nonce: string; items: ExportItem[]; graph: Graph; positions: Map<string, { x: number; y: number }>; trace: TraceReport | null }): string
