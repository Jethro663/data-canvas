/**
 * Helpers shared by the system-design board and the ERD canvas:
 * undo/redo history, debounced autosave, and image export.
 *
 * Autosave: canvases save ~600 ms after the last structural change (move end,
 * resize end, add, delete, edit in the inspector). Each save sends the
 * revision it started from; a refused save becomes a conflict banner.
 *
 * Overview: the small map, only while part of the diagram is out of sight.
 *
 * Export: renders the whole diagram (not just the visible part) to PNG or SVG
 * with html-to-image, then either downloads it or stores it in a folder of the
 * project (`saveTo`, such as "jdc/assets/").
 */
import { useCallback, useMemo, useRef } from 'react'
import { toPng, toSvg } from 'html-to-image'
import { getNodesBounds, getViewportForBounds, MiniMap, useNodesStore, useViewportStore, type MiniMapProps, type Node, type NodesStore, type ViewportStore } from '@xyflow/react'
import { api } from '../api'

/** How every canvas frames its diagram. The border is in pixels because lines run up to about 20 pixels outside the shapes. */
export const FIT = { padding: '44px', maxZoom: 1.2 } as const

const outOfSight = (nodes: NodesStore['nodeLookup'], { transform: [tx, ty, zoom], width, height }: ViewportStore) => {
  for (const n of nodes.values()) {
    const x = n.internals.positionAbsolute.x * zoom + tx, y = n.internals.positionAbsolute.y * zoom + ty
    if (x < 0 || y < 0 || x + (n.measured.width ?? 0) * zoom > width || y + (n.measured.height ?? 0) * zoom > height) return true
  }
  return false
}
/** The small map covers a corner of the canvas, so show it only when there is more to see than what is in view. */
export function Overview<T extends Node>(props: MiniMapProps<T>) {
  const view = useViewportStore()
  return useNodesStore((s) => outOfSight(s.nodeLookup, view)) ? <MiniMap pannable zoomable {...props} /> : null
}

export function useUndo<T>(limit = 60) {
  const undo = useRef<T[]>([])
  const redo = useRef<T[]>([])
  return {
    push(snapshot: T) { undo.current.push(snapshot); if (undo.current.length > limit) undo.current.shift(); redo.current = [] },
    undo(current: T): T | null { const prev = undo.current.pop(); if (prev === undefined) return null; redo.current.push(current); return prev },
    redo(current: T): T | null { const next = redo.current.pop(); if (next === undefined) return null; undo.current.push(current); return next },
    canUndo: () => undo.current.length > 0,
    canRedo: () => redo.current.length > 0,
  }
}

/** Run `fn` a moment after the last `schedule`, or at once with `now` (which also retries a save that failed). */
export function useDebounced<T>(fn: () => T, ms: number) {
  const t = useRef<ReturnType<typeof setTimeout> | null>(null)
  const f = useRef(fn)
  f.current = fn
  const schedule = useCallback(() => { if (t.current) clearTimeout(t.current); t.current = setTimeout(() => { t.current = null; f.current() }, ms) }, [ms])
  const now = useCallback(() => { if (t.current) clearTimeout(t.current); t.current = null; return f.current() }, [])
  return useMemo(() => ({ schedule, now }), [schedule, now])
}

export async function exportDiagram(container: HTMLElement | null, nodes: Node[], format: 'png' | 'svg', baseName: string, saveTo: string | null, background: string) {
  const viewportEl = container?.querySelector('.react-flow__viewport') as HTMLElement | null
  if (!viewportEl || !nodes.length) throw new Error('Nothing to export yet.')
  const bounds = getNodesBounds(nodes)
  const pad = 40
  const width = Math.min(8000, Math.ceil(bounds.width + pad * 2))
  const height = Math.min(8000, Math.ceil(bounds.height + pad * 2))
  const vp = getViewportForBounds(bounds, width, height, 0.1, 2, `${pad}px`)
  const opts = {
    backgroundColor: background, width, height, pixelRatio: 2,
    style: { width: `${width}px`, height: `${height}px`, transform: `translate(${vp.x}px, ${vp.y}px) scale(${vp.zoom})` },
    filter: (el: HTMLElement) => !(el.classList?.contains('react-flow__resize-control') || el.classList?.contains('react-flow__handle')),
  }
  // Edges are drawn in a separate SVG layer inside the viewport, so exporting the viewport keeps connectors.
  // html-to-image does not see styles that index.css gives to parts of an SVG, so write them on the connectors while it copies.
  const parts = [...viewportEl.querySelectorAll<SVGElement>('.react-flow__edge :is(path, rect, text)')]
  const before = parts.map((el) => el.getAttribute('style'))
  const computed = parts.map((el) => { const c = getComputedStyle(el); return { fill: c.fill, stroke: c.stroke, strokeWidth: c.strokeWidth, strokeDasharray: c.strokeDasharray, font: c.font } })
  parts.forEach((el, i) => Object.assign(el.style, computed[i]))
  let dataUrl: string
  try { dataUrl = format === 'png' ? await toPng(viewportEl, opts) : await toSvg(viewportEl, opts) } finally {
    parts.forEach((el, i) => (before[i] === null ? el.removeAttribute('style') : el.setAttribute('style', before[i]!)))
  }
  const fileName = `${baseName}.${format}`
  if (saveTo !== null) {
    const target = `${saveTo}${fileName}`
    if (format === 'png') await api.writeBinary(target, dataUrl.split(',')[1])
    else await api.writeFile(target, decodeURIComponent(dataUrl.split(',')[1]))
    return target
  }
  const a = document.createElement('a')
  a.href = dataUrl
  a.download = fileName
  a.click()
  return fileName
}

export function download(name: string, text: string, type = 'text/plain') {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(new Blob([text], { type }))
  a.download = name
  a.click()
  // A whole project can take a while to write, and a browser may first ask where to save it.
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000)
}
