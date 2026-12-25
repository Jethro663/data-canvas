// Type declarations for diagrams.mjs (plain JS so tests can run it).
import type { Graph } from '../api'
export function esc(s: unknown): string
export function boardDiagram(board: any, item: (id: string) => { title: string; href: string } | null): string
export function boardText(board: any): string
export function erdDiagram(erd: any): string
export function erdText(erd: any): string
export function graphDiagram(graph: Graph, positions: Map<string, { x: number; y: number }>, href: (path: string | null) => string | null): string
