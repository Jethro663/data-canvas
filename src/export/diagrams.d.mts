// Type declarations for diagrams.mjs (plain JS so tests can run it).
import type { Graph } from '../api'
/** Class and piece id for an element that belongs to a change under review. */
type Mark = (slot: string) => { cls: string; piece: string } | null
export function esc(s: unknown): string
export function boardDiagram(board: any, item: (id: string) => { title: string; href: string } | null, mark?: Mark): string
export function openSides(nodes: any[], edges: any[]): Map<string, { from: string; to: string }>
export function boardText(board: any): string
export function erdDiagram(erd: any, mark?: Mark): string
export function erdText(erd: any): string
export function graphDiagram(graph: Graph, positions: Map<string, { x: number; y: number }>, href: (path: string | null) => string | null): string
