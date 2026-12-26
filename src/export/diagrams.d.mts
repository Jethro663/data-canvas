// Type declarations for diagrams.mjs (plain JS so tests can run it).
import type { Graph } from '../api'
import type { BoardWay } from '../editors/boardRoute.mjs'
/** Class and piece id for an element that belongs to a change under review. */
type Mark = (slot: string) => { cls: string; piece: string } | null
export const CONTAINERS: Set<string>
export function boxesOf(nodes: any[]): Map<string, { x: number; y: number; w: number; h: number; kind: string }>
export function esc(s: unknown): string
export function boardDiagram(board: any, item: (id: string) => { title: string; href: string } | null, mark?: Mark): string
export function boardWays(nodes: any[], edges: any[], options?: { dragging?: boolean }): Map<string, BoardWay>
export function boardText(board: any): string
export function erdDiagram(erd: any, mark?: Mark): string
export function erdText(erd: any): string
export function graphDiagram(graph: Graph, positions: Map<string, { x: number; y: number }>, href: (path: string | null) => string | null): string
