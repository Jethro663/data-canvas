/**
 * System design canvas for *.board.json files (React Flow).
 *
 * File format (see desktop/core/src/schemas.json "board"): nodes {id, kind, label, text,
 * x, y, width, height, parent, ref, color} and edges {id, from, to, label,
 * style, arrow, fromHandle, toHandle}. Positions of nodes inside a group or
 * trust boundary are relative to that parent. Unknown keys written by people
 * or agents are kept on save.
 *
 * Editing: drag shapes from the palette (or files from the explorer, which
 * become document cards linked by id), connect nodes from their edge handles,
 * double-click to rename, drag a node into a group/boundary to nest it.
 * Changes autosave. The keys and the right-click menus are in canvasInput.tsx;
 * `menuFor` below says what each menu offers. Only here: Ctrl+G groups,
 * Ctrl+Shift+G takes a group apart, Alt+O opens the object list.
 *
 * Copy/paste: Ctrl+C / Ctrl+X / Ctrl+V copy, cut and paste the selected
 * shapes (with anything nested in them and the connections between them) as
 * JSON text, so they can go to another board or tab. Rules live in
 * boardClipboard.mjs. Pasting plain text adds a note.
 *
 * Object list (toolbar "Objects", Alt+O): a keyboard and screen-reader
 * alternative to the canvas that lists every shape and connection and lets you
 * select, rename, connect and delete without a mouse.
 */
import { createContext, memo, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  ReactFlow, ReactFlowProvider, Background, Controls, Handle, Position, NodeResizer, BaseEdge, MarkerType, ConnectionMode,
  useNodesState, useEdgesState, useReactFlow, type Node, type Edge, type NodeProps, type EdgeProps, type Connection, type NodeChangeset, type EdgeChangeset,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { api, type PinnedCode } from '../api'
import { useApp, type Tab } from '../state'
import { useItem } from '../useItem'
import { CannotEdit, ConflictBanner, DeletedBanner } from './Conflict'
import { FIT, Overview, useUndo, useDebounced, exportDiagram, download } from './flowShared'
import { Icon } from '../icons'
import { boardWays } from '../export/diagrams.mjs'
import { layoutBoard } from './boardLayout.mjs'
import type { BoardWay } from './boardRoute.mjs'
import { BOARD_TEMPLATES } from '../templates'
import { copySelection, parseClipboard, pasteNodes, payloadBounds, type BoardClipboard } from './boardClipboard.mjs'
import { useCanvasInput, type Point, type Shared, type Spot } from './canvasInput'
import type { MenuItem } from '../shell/Menu'

type BNode = { id: string; kind: string; label?: string; text?: string; x: number; y: number; width?: number; height?: number; parent?: string; ref?: string; color?: string; [k: string]: unknown }
type BEdge = { id: string; from: string; to: string; label?: string; style?: 'solid' | 'dashed'; arrow?: 'end' | 'both' | 'none'; fromHandle?: string; toHandle?: string; [k: string]: unknown }
type BoardMeta = { formatVersion: number; id: string; type: 'board'; title: string; description?: string; status?: string; [k: string]: unknown }
type Board = BoardMeta & { nodes: BNode[]; edges: BEdge[] }
type NData = { raw: BNode; editing?: boolean }
type RFNode = Node<NData, 'jnode'>
type RFEdge = Edge<{ raw: BEdge; way?: BoardWay }>

/** Shapes offered in the palette, with their default size. Add a kind here and in desktop/core/src/schemas.json. */
export const KINDS: { kind: string; label: string; w: number; h: number }[] = [
  { kind: 'box', label: 'Box', w: 160, h: 70 }, { kind: 'service', label: 'Service', w: 160, h: 80 }, { kind: 'database', label: 'Database', w: 150, h: 90 },
  { kind: 'client', label: 'Client', w: 160, h: 80 }, { kind: 'queue', label: 'Queue', w: 160, h: 60 }, { kind: 'storage', label: 'Storage', w: 150, h: 80 },
  { kind: 'external', label: 'External', w: 160, h: 70 }, { kind: 'actor', label: 'Actor', w: 120, h: 60 }, { kind: 'decision', label: 'Decision', w: 130, h: 100 },
  { kind: 'note', label: 'Note', w: 180, h: 110 }, { kind: 'text', label: 'Text', w: 180, h: 40 }, { kind: 'group', label: 'Group', w: 360, h: 240 },
  { kind: 'boundary', label: 'Boundary', w: 420, h: 280 }, { kind: 'doc', label: 'Doc card', w: 200, h: 90 },
]
const SIZE = Object.fromEntries(KINDS.map((k) => [k.kind, k]))
const CONTAINERS = new Set(['group', 'boundary'])
/** Words on the board, not things to build. */
const NOT_BUILT = new Set(['note', 'text'])
const COLORS = ['', '#3794ff', '#89d185', '#cca700', '#f14c4c', '#b180d7', '#4ec9b0', '#ce9178']
const COLOR_NAMES: Record<string, string> = { '': 'Default', '#3794ff': 'Blue', '#89d185': 'Green', '#cca700': 'Yellow', '#f14c4c': 'Red', '#b180d7': 'Purple', '#4ec9b0': 'Teal', '#ce9178': 'Orange' }
const sides = [['t', Position.Top], ['r', Position.Right], ['b', Position.Bottom], ['l', Position.Left]] as const

// Stable props for React Flow: new array/object literals on every render make it update its store in a loop.
const SNAP: [number, number] = [10, 10]
const MULTI_KEYS = ['Shift', 'Meta', 'Control']
const PRO = { hideAttribution: true }
const EDGE_DEFAULTS = { type: 'way' }

const newId = (p: string) => `${p}-${Math.random().toString(36).slice(2, 10)}`
/** How far each repeated paste on the same board moves, so copies don't stack exactly on top of each other. */
const PASTE_STEP = 30
/** Longest plain text that pasting turns into a note. */
const MAX_PASTED_TEXT = 2000
const LIST_PREF = 'jdc.board.objectList'

/** Parents must come before their children for React Flow. */
function orderByParent(list: BNode[]) {
  const byId = new Map(list.map((n) => [n.id, n]))
  const depth = (n: BNode, seen = new Set<string>()): number => (n.parent && byId.has(n.parent) && !seen.has(n.id) ? 1 + depth(byId.get(n.parent)!, seen.add(n.id)) : 0)
  return [...list].sort((a, b) => depth(a) - depth(b))
}

function toRFNode(n: BNode, ids: Set<string>): RFNode {
  const s = SIZE[n.kind] ?? SIZE.box
  return { id: n.id, type: 'jnode', position: { x: n.x ?? 0, y: n.y ?? 0 }, width: n.width ?? s.w, height: n.height ?? s.h, parentId: n.parent && ids.has(n.parent) ? n.parent : undefined, zIndex: CONTAINERS.has(n.kind) ? -1 : undefined, data: { raw: n } }
}
function toRFEdge(e: BEdge): RFEdge {
  const marker = { type: MarkerType.ArrowClosed, width: 18, height: 18, color: 'var(--edge)' }
  return {
    id: e.id, source: e.from, target: e.to, sourceHandle: e.fromHandle ?? null, targetHandle: e.toHandle ?? null, label: e.label, type: 'way',
    markerEnd: e.arrow === 'none' ? undefined : marker, markerStart: e.arrow === 'both' ? marker : undefined,
    style: e.style === 'dashed' ? { strokeDasharray: '6 4' } : undefined, data: { raw: e },
  }
}

export function BoardEditor(props: { tab: Tab; active: boolean }) {
  return <ReactFlowProvider><BoardInner {...props} /></ReactFlowProvider>
}

function BoardInner({ tab, active }: { tab: Tab; active: boolean }) {
  // Arrowheads and the dotted ground are found by an id with this in it. Shared with a diagram in a hidden tab, they would vanish.
  const flowId = useId()
  const app = useApp()
  const rf = useReactFlow<RFNode, RFEdge>()
  const dirtyRef = useRef(false)
  const { item, incoming, deleted, version, save, recreate, acceptIncoming, keepMine, error } = useItem(tab.path, () => dirtyRef.current)
  const [nodes, setNodes, onNodesChangeBase] = useNodesState<RFNode>([])
  const [edges, setEdges, onEdgesChangeBase] = useEdgesState<RFEdge>([])
  const [meta, setMeta] = useState<BoardMeta>({} as BoardMeta)
  /** Connections to a shape that isn't in the file. They can't be drawn, but saving must not drop them. */
  const [loose, setLoose] = useState<BEdge[]>([])
  const [sel, setSel] = useState<{ nodes: string[]; edges: string[] }>({ nodes: [], edges: [] })
  const [snap, setSnap] = useState(true)
  const [changes, setChanges] = useState(0)
  const lastSnap = useRef<Board | null>(null)
  const undo = useUndo<Board>()
  const wrapRef = useRef<HTMLDivElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const fitted = useRef(false)
  const [showList, setShowList] = useState(() => localStorage.getItem(LIST_PREF) === '1')
  const listRef = useRef<HTMLUListElement>(null)
  // Which clipboard text was pasted last and how many times, for the paste offset.
  const pasteCount = useRef<{ text: string; n: number }>({ text: '', n: 0 })

  const toData = useCallback((): Board => ({
    ...meta,
    nodes: nodes.map((n) => {
      const out: BNode = { ...n.data.raw, x: Math.round(n.position.x), y: Math.round(n.position.y), width: Math.round(n.width ?? n.measured?.width ?? SIZE[n.data.raw.kind]?.w ?? 160), height: Math.round(n.height ?? n.measured?.height ?? 70) }
      if (n.parentId) out.parent = n.parentId; else delete out.parent
      return out
    }),
    edges: [...edges.map((e) => {
      const out: BEdge = { ...(e.data?.raw ?? {}), id: e.id, from: e.source, to: e.target } as BEdge
      if (e.sourceHandle) out.fromHandle = e.sourceHandle; else delete out.fromHandle
      if (e.targetHandle) out.toHandle = e.targetHandle; else delete out.toHandle
      return out
    }), ...loose],
  } as Board), [meta, nodes, edges, loose])

  const applyData = useCallback((d: Board) => {
    const { nodes: ns = [], edges: es = [], ...rest } = d
    const ids = new Set(ns.map((n) => n.id))
    setMeta(rest as BoardMeta)
    setNodes(orderByParent(ns).map((n) => toRFNode(n, ids)))
    const drawn = (e: BEdge) => ids.has(e.from) && ids.has(e.to)
    setEdges(es.filter(drawn).map(toRFEdge))
    setLoose(es.filter((e) => !drawn(e)))
  }, [setNodes, setEdges])

  // (Re)load from disk.
  useEffect(() => {
    if (!item?.data) return
    applyData(item.data as Board)
    lastSnap.current = item.data as Board
    dirtyRef.current = false
    app.setDirty(tab.uid, false)
    // Frame the diagram once, after the first load (later reloads keep the user's viewport).
    if (!fitted.current) { fitted.current = true; setTimeout(() => rf.fitView(FIT), 80) }
  }, [version]) // eslint-disable-line react-hooks/exhaustive-deps

  const doSave = useCallback(async () => {
    if (!dirtyRef.current) return true
    const data = toData(), saving = lastSnap.current
    try {
      await save((rev) => api.update(tab.path, { ifRevision: rev, data }))
      // Every edit and undo replaces lastSnap, so the same object means nothing changed during the save.
      // (Comparing the JSON fails after undo to the version read from disk: its keys may be in another order.)
      if (lastSnap.current === saving) { dirtyRef.current = false; app.setDirty(tab.uid, false) }
    } catch (e) { app.toast(`Save failed: ${(e as Error).message}`, 'error') }
    return !dirtyRef.current
  }, [toData, save, tab.path, tab.uid, app])
  const saver = useDebounced(doSave, 600)
  const { registerSaver } = app
  useEffect(() => { registerSaver(tab.uid, saver.now); return () => registerSaver(tab.uid, null) }, [registerSaver, tab.uid, saver])

  // Record a structural change: undo snapshot + autosave.
  // It is a state, not a ref, so that the effect below never runs with the drawing from before the change.
  const commit = useCallback(() => setChanges((n) => n + 1), [])
  useEffect(() => {
    if (!changes) return
    const data = toData()
    if (lastSnap.current && JSON.stringify(lastSnap.current) === JSON.stringify(data)) return
    if (lastSnap.current) undo.push(lastSnap.current)
    lastSnap.current = data
    dirtyRef.current = true
    app.setDirty(tab.uid, true)
    if (!incoming) saver.schedule()
  }, [changes]) // eslint-disable-line react-hooks/exhaustive-deps

  const restore = (d: Board | null) => {
    if (!d) return
    applyData(d)
    lastSnap.current = d
    dirtyRef.current = true
    app.setDirty(tab.uid, true)
    saver.schedule()
  }

  const onNodesChange = useCallback((changes: NodeChangeset<RFNode>) => {
    onNodesChangeBase(changes)
    for (const c of changes.toArray()) {
      if ((c.type === 'position' && !c.dragging && c.position) || c.type === 'remove' || (c.type === 'dimensions' && c.resizing === false)) { commit(); break }
    }
  }, [onNodesChangeBase, commit])
  const onEdgesChange = useCallback((changes: EdgeChangeset<RFEdge>) => {
    onEdgesChangeBase(changes)
    if (changes.toArray().some((c) => c.type === 'remove')) commit()
  }, [onEdgesChangeBase, commit])

  const onConnect = useCallback((c: Connection) => {
    if (!c.source || !c.target || c.source === c.target) return
    const raw: BEdge = { id: newId('e'), from: c.source, to: c.target, ...(c.sourceHandle ? { fromHandle: c.sourceHandle } : {}), ...(c.targetHandle ? { toHandle: c.targetHandle } : {}) }
    setEdges((es) => [...es, toRFEdge(raw)])
    commit()
  }, [setEdges, commit])

  const updateNode = useCallback((id: string, patch: Partial<BNode>, extra?: Partial<RFNode>) => {
    setNodes((ns) => ns.map((n) => (n.id === id ? { ...n, ...extra, data: { ...n.data, raw: { ...n.data.raw, ...patch }, editing: false } } : n)))
    commit()
  }, [setNodes, commit])
  const updateEdge = useCallback((id: string, patch: Partial<BEdge>) => {
    setEdges((es) => es.map((e) => (e.id === id ? { ...toRFEdge({ ...(e.data!.raw), ...patch, id: e.id, from: e.source, to: e.target, fromHandle: e.sourceHandle ?? undefined, toHandle: e.targetHandle ?? undefined }), selected: e.selected } : e)))
    commit()
  }, [setEdges, commit])
  const setEditing = useCallback((id: string, editing: boolean) => setNodes((ns) => ns.map((n) => (n.id === id ? { ...n, data: { ...n.data, editing } } : n))), [setNodes])

  /** Absolute canvas position of a node (children store positions relative to their parent). */
  const absPos = useCallback((id: string) => rf.getInternalNode(id)?.internals.positionAbsolute ?? { x: 0, y: 0 }, [rf])

  /** Find the innermost container under a point that is larger than `area`, excluding a node and its descendants. */
  const containerAt = useCallback((pt: { x: number; y: number }, exclude?: string, area = 0) => {
    const isDesc = (id: string): boolean => { let cur = nodes.find((n) => n.id === id); while (cur?.parentId) { if (cur.parentId === exclude) return true; cur = nodes.find((n) => n.id === cur!.parentId) } return false }
    let best: RFNode | null = null
    for (const n of nodes) {
      if (!CONTAINERS.has(n.data.raw.kind) || n.id === exclude || (exclude && isDesc(n.id))) continue
      const p = absPos(n.id)
      const w = n.width ?? 0, h = n.height ?? 0
      if (w * h > area && pt.x >= p.x && pt.y >= p.y && pt.x <= p.x + w && pt.y <= p.y + h) if (!best || (w * h < (best.width ?? 0) * (best.height ?? 0))) best = n
    }
    return best
  }, [nodes, absPos])

  /** Canvas coordinates of the middle of the visible area. */
  const viewCenter = useCallback(() => rf.screenToFlowPosition({ x: (wrapRef.current?.getBoundingClientRect().left ?? 0) + (wrapRef.current?.clientWidth ?? 600) / 2, y: (wrapRef.current?.getBoundingClientRect().top ?? 0) + (wrapRef.current?.clientHeight ?? 400) / 2 }), [rf])

  const addNode = useCallback((kind: string, at?: { x: number; y: number }, extra: Partial<BNode> = {}) => {
    const s = SIZE[kind] ?? SIZE.box
    const center = at ?? viewCenter()
    let x = center.x - s.w / 2, y = center.y - s.h / 2
    const parent = CONTAINERS.has(kind) ? null : containerAt(center)
    if (parent) { const p = absPos(parent.id); x -= p.x; y -= p.y }
    const raw: BNode = { id: newId('n'), kind, label: kind === 'text' ? 'Text' : kind === 'note' ? 'Note' : s.label, x: Math.round(x), y: Math.round(y), width: s.w, height: s.h, ...(parent ? { parent: parent.id } : {}), ...extra }
    const ids = new Set(nodes.map((n) => n.id))
    ids.add(raw.id)
    setNodes((ns) => {
      const next = [...ns.map((n) => ({ ...n, selected: false })), { ...toRFNode(raw, ids), selected: true }]
      return CONTAINERS.has(kind) ? [next[next.length - 1], ...next.slice(0, -1)] : next
    })
    commit()
  }, [nodes, setNodes, commit, containerAt, absPos, viewCenter])

  // Re-parent a node when it is dropped into / out of a group or boundary.
  const onNodeDragStop = useCallback((_e: unknown, node: RFNode) => {
    const abs = absPos(node.id)
    const center = { x: abs.x + (node.width ?? 0) / 2, y: abs.y + (node.height ?? 0) / 2 }
    const target = containerAt(center, node.id)
    if ((target?.id ?? undefined) === node.parentId) return
    const pAbs = target ? absPos(target.id) : { x: 0, y: 0 }
    setNodes((ns) => {
      const updated = ns.map((n) => (n.id === node.id ? { ...n, parentId: target?.id, position: { x: abs.x - pAbs.x, y: abs.y - pAbs.y } } : n))
      const raws = updated.map((n) => ({ ...n.data.raw, parent: n.parentId }))
      const order = orderByParent(raws).map((r) => r.id)
      return order.map((id) => updated.find((n) => n.id === id)!)
    })
    commit()
  }, [absPos, containerAt, setNodes, commit])

  const onDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault()
    const pt = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY })
    const kind = e.dataTransfer.getData('application/jdc-kind')
    if (kind) { addNode(kind, pt); return }
    const path = e.dataTransfer.getData('application/jdc-path')
    if (path) {
      const entry = app.entries.get(path)
      if (!entry?.id) { app.toast('Only documents, boards and ERDs (files with an id) can be placed on a board.', 'error'); return }
      addNode('doc', pt, { label: entry.title, ref: entry.id })
    }
  }, [rf, addNode, app])

  /** The way of each line now (boardRoute.mjs). Only drawn: a side that nobody chose stays open in the file. */
  const ways = useMemo(() => boardWays(nodes.map((n) => ({ id: n.id, kind: n.data.raw.kind, parent: n.parentId, x: n.position.x, y: n.position.y, width: n.width, height: n.height })), edges.map((e) => ({ id: e.id, from: e.source, to: e.target, label: e.data?.raw.label, fromHandle: e.sourceHandle, toHandle: e.targetHandle })), { dragging: nodes.some((n) => n.dragging) }), [nodes, edges])
  /** The lines of the shape under the mouse, or of the one selected shape, light up. */
  const [hovered, setHovered] = useState<string | null>(null)
  const drawnEdges = useMemo(() => {
    const lit = [hovered, sel.nodes.length === 1 ? sel.nodes[0] : null].filter((id) => id && !CONTAINERS.has(nodes.find((n) => n.id === id)?.data.raw.kind ?? 'group'))
    return edges.map((e): RFEdge => {
      const way = ways.get(e.id), near = lit.includes(e.source) || lit.includes(e.target)
      return way ? { ...e, sourceHandle: way.from, targetHandle: way.to, className: near ? 'near' : undefined, zIndex: near ? 1 : 0, data: { ...e.data!, way } } : e
    })
  }, [nodes, edges, ways, hovered, sel.nodes])

  const selectedNodes = nodes.filter((n) => sel.nodes.includes(n.id))
  const selectedEdge = edges.find((e) => sel.edges.includes(e.id))

  /** Give every shape a new place. The sides that lines were drawn from suited the old places, so they are left open again. */
  const autoLayout = () => {
    const at = layoutBoard(nodes.map((n) => ({ id: n.id, parent: n.parentId, w: n.width ?? SIZE[n.data.raw.kind]?.w ?? 160, h: n.height ?? SIZE[n.data.raw.kind]?.h ?? 70 })), edges.map((e) => ({ from: e.source, to: e.target })))
    setNodes((ns) => ns.map((n) => { const p = at.get(n.id); return p ? { ...n, position: { x: p.x, y: p.y }, width: p.w, height: p.h } : n }))
    setEdges((es) => es.map((e) => ({ ...e, sourceHandle: null, targetHandle: null })))
    commit()
    setTimeout(() => rf.fitView({ ...FIT, duration: 300 }), 50)
  }

  const groupSelection = () => {
    const chosen = selectedNodes.filter((n) => !n.parentId)
    if (chosen.length < 1) { app.toast('Select top-level nodes to group.', 'info'); return }
    const xs = chosen.map((n) => n.position.x), ys = chosen.map((n) => n.position.y)
    const x2 = chosen.map((n) => n.position.x + (n.width ?? 0)), y2 = chosen.map((n) => n.position.y + (n.height ?? 0))
    const gx = Math.min(...xs) - 30, gy = Math.min(...ys) - 40
    const g: BNode = { id: newId('n'), kind: 'group', label: 'Group', x: gx, y: gy, width: Math.max(...x2) - gx + 30, height: Math.max(...y2) - gy + 30 }
    const ids = new Set([...nodes.map((n) => n.id), g.id])
    setNodes((ns) => [toRFNode(g, ids), ...ns.map((n) => (chosen.some((c) => c.id === n.id) ? { ...n, parentId: g.id, position: { x: n.position.x - gx, y: n.position.y - gy } } : n))])
    commit()
  }

  const align = (how: 'left' | 'top' | 'hcenter' | 'vcenter') => {
    if (selectedNodes.length < 2) return
    const ref = selectedNodes[0]
    setNodes((ns) => ns.map((n) => {
      if (!sel.nodes.includes(n.id) || n.parentId !== ref.parentId) return n
      const p = { ...n.position }
      if (how === 'left') p.x = ref.position.x
      if (how === 'top') p.y = ref.position.y
      if (how === 'hcenter') p.x = ref.position.x + (ref.width ?? 0) / 2 - (n.width ?? 0) / 2
      if (how === 'vcenter') p.y = ref.position.y + (ref.height ?? 0) / 2 - (n.height ?? 0) / 2
      return { ...n, position: p }
    }))
    commit()
  }

  /** Take the selected groups and boundaries apart. What was in them stays where it is. */
  const ungroupSelection = () => {
    const gone = new Set(selectedNodes.filter((n) => CONTAINERS.has(n.data.raw.kind)).map((n) => n.id))
    if (!gone.size) { app.toast('Select a group or boundary to take apart.', 'info'); return }
    const byId = new Map(nodes.map((n) => [n.id, n]))
    const kept = nodes.filter((n) => !gone.has(n.id)).map((n) => {
      if (!n.parentId || !gone.has(n.parentId)) return n
      let up = n.parentId as string | undefined
      while (up && gone.has(up)) up = byId.get(up)?.parentId
      const p = absPos(n.id), at = up ? absPos(up) : { x: 0, y: 0 }
      return { ...n, parentId: up, position: { x: p.x - at.x, y: p.y - at.y }, selected: true }
    })
    const order = orderByParent(kept.map((n) => ({ ...n.data.raw, parent: n.parentId }))).map((x) => x.id)
    setNodes(order.map((id) => kept.find((n) => n.id === id)!))
    setEdges((es) => es.filter((e) => !gone.has(e.source) && !gone.has(e.target)))
    commit()
  }

  /** Add copied shapes, moved by `offset`. One that lands in a group or boundary goes into it, as when you drop it there. */
  const addCopies = (clip: BoardClipboard<BNode, BEdge>, offset: Point) => {
    const pasted = pasteNodes(clip, { offset, newId, takenIds: new Set(nodes.map((n) => n.id)) })
    const top = new Set(pasted.nodes.filter((n) => !n.parent).map((n) => n.id))
    const placed = pasted.nodes.map((n) => {
      if (!top.has(n.id)) return n
      const w = n.width ?? SIZE[n.kind]?.w ?? 160, h = n.height ?? SIZE[n.kind]?.h ?? 70
      const inside = containerAt({ x: n.x + w / 2, y: n.y + h / 2 }, undefined, w * h)
      if (!inside) return n
      const p = absPos(inside.id)
      return { ...n, parent: inside.id, x: Math.round(n.x - p.x), y: Math.round(n.y - p.y) }
    })
    const ids = new Set([...nodes, ...placed].map((n) => n.id))
    const added = orderByParent(placed).map((n) => ({ ...toRFNode(n, ids), selected: top.has(n.id) }))
    setNodes((cur) => [...cur.map((n) => ({ ...n, selected: false })), ...added])
    setEdges((cur) => [...cur.map((x) => ({ ...x, selected: false })), ...pasted.edges.map(toRFEdge)])
    commit()
    return pasted.nodes.length
  }
  const duplicate = () => {
    const clip = copySelection(toData(), sel.nodes)
    if (clip) addCopies(clip, { x: PASTE_STEP, y: PASTE_STEP })
  }

  const insertTemplate = (key: string) => {
    const t = BOARD_TEMPLATES[key]
    if (!t || !t.nodes.length) return
    const offsetX = nodes.length ? Math.max(...nodes.filter((n) => !n.parentId).map((n) => n.position.x + (n.width ?? 0))) + 80 : 0
    const map = new Map(t.nodes.map((n) => [n.id, newId('n')]))
    const ns = t.nodes.map((n) => ({ ...n, id: map.get(n.id)!, parent: n.parent ? map.get(n.parent) : undefined, x: n.parent ? n.x : n.x + offsetX }))
    const es = t.edges.map((e) => ({ ...e, id: newId('e'), from: map.get(e.from)!, to: map.get(e.to)! })) as BEdge[]
    const ids = new Set([...nodes.map((n) => n.id), ...ns.map((n) => n.id)])
    setNodes((cur) => [...cur, ...orderByParent(ns).map((n) => toRFNode(n, ids))])
    setEdges((cur) => [...cur, ...es.map(toRFEdge)])
    commit()
    setTimeout(() => rf.fitView({ ...FIT, duration: 300 }), 50)
  }

  // ---- keyboard, clipboard and right click (canvasInput.tsx)
  const readOnly = !!item?.errors.length
  const shapes = (n: number) => `${n} shape${n === 1 ? '' : 's'}`
  const copy = (cut: boolean) => {
    const clip = sel.nodes.length ? copySelection(toData(), sel.nodes) : null
    if (!clip) return null
    const text = JSON.stringify(clip, null, 2)
    // After a cut the first paste lands in place; after a copy it is offset.
    pasteCount.current = { text, n: cut ? -1 : 0 }
    return { text, what: shapes(clip.nodes.length) }
  }
  const paste = (text: string, at?: Point) => {
    const spot = at && rf.screenToFlowPosition(at)
    const clip = parseClipboard(text) as BoardClipboard<BNode, BEdge> | null
    if (!clip) { addNode('note', spot, { label: text.trim().slice(0, MAX_PASTED_TEXT) }); return }
    let offset: Point
    if (!spot && clip.source && clip.source === meta.id) {
      const n = pasteCount.current.text === text ? pasteCount.current.n + 1 : 1
      pasteCount.current = { text, n }
      offset = { x: PASTE_STEP * n, y: PASTE_STEP * n }
    } else {
      // At the mouse, or from another board: in the middle of the current view.
      const b = payloadBounds(clip), c = viewCenter()
      offset = spot ? { x: spot.x - b.x, y: spot.y - b.y } : { x: c.x - (b.x + b.width / 2), y: c.y - (b.y + b.height / 2) }
    }
    app.toast(`Pasted ${shapes(addCopies(clip, offset))}.`, 'info')
  }
  const remove = () => { if (sel.nodes.length || sel.edges.length) void rf.deleteElements({ nodes: sel.nodes.map((id) => ({ id })), edges: sel.edges.map((id) => ({ id })) }) }
  const nudge = (dx: number, dy: number) => {
    if (!sel.nodes.length) return
    const step = snap ? SNAP[0] : 5
    // A shape inside a selected group moves with the group.
    const carried = (n: RFNode): boolean => { const p = n.parentId && nodes.find((x) => x.id === n.parentId); return !!p && (sel.nodes.includes(p.id) || carried(p)) }
    setNodes((ns) => ns.map((n) => (sel.nodes.includes(n.id) && !carried(n) ? { ...n, position: { x: n.position.x + dx * step, y: n.position.y + dy * step } } : n)))
    commit()
  }
  /** Go to the first field of the inspector, once it shows what is selected. */
  const toInspector = () => setTimeout(() => { const f = rootRef.current?.querySelector<HTMLInputElement>('.inspector textarea, .inspector input'); f?.focus(); f?.select() }, 0)

  // ---- selection from the object list
  /** Select one shape or connection (or add/remove a shape with `toggle`), and bring a shape into view. */
  const selectObject = (kind: 'node' | 'edge', id: string, toggle = false) => {
    const nextNodes = kind === 'node' ? (toggle ? (sel.nodes.includes(id) ? sel.nodes.filter((x) => x !== id) : [...sel.nodes, id]) : [id]) : []
    setNodes((ns) => ns.map((n) => ({ ...n, selected: nextNodes.includes(n.id) })))
    setEdges((es) => es.map((x) => ({ ...x, selected: kind === 'edge' && x.id === id })))
    setSel({ nodes: nextNodes, edges: kind === 'edge' ? [id] : [] })
    const n = kind === 'node' ? nodes.find((x) => x.id === id) : nodes.find((x) => x.id === edges.find((ed) => ed.id === id)?.source)
    if (n) { const p = absPos(n.id); rf.setCenter(p.x + (n.width ?? 0) / 2, p.y + (n.height ?? 0) / 2, { zoom: rf.getZoom() }) }
  }
  const selectAll = () => {
    setNodes((ns) => ns.map((n) => ({ ...n, selected: true })))
    setEdges((es) => es.map((x) => ({ ...x, selected: false })))
  }
  const reverse = (edge: RFEdge) => {
    setEdges((es) => es.map((e) => (e.id === edge.id ? { ...toRFEdge({ ...e.data!.raw, id: e.id, from: e.target, to: e.source, fromHandle: e.targetHandle ?? undefined, toHandle: e.sourceHandle ?? undefined }), selected: e.selected } : e)))
    commit()
  }
  const connect = (from: string, to: string, label: string) => {
    const raw: BEdge = { id: newId('e'), from, to, ...(label ? { label } : {}) }
    setEdges((es) => [...es, toRFEdge(raw)])
    commit()
    const name = (id: string) => nodes.find((n) => n.id === id)?.data.raw.label || id
    app.toast(`Connected ${name(from)} to ${name(to)}.`, 'info')
  }
  const toggleList = (focus: boolean) => {
    const next = focus ? true : !showList
    setShowList(next)
    localStorage.setItem(LIST_PREF, next ? '1' : '0')
    if (next && focus) setTimeout(() => listRef.current?.focus(), 0)
  }

  const mermaid = () => {
    const d = toData()
    const shape = (n: BNode) => { const l = JSON.stringify(n.label || n.kind); return n.kind === 'database' ? `[(${l})]` : n.kind === 'decision' ? `{${l}}` : n.kind === 'actor' ? `([${l}])` : n.kind === 'queue' ? `[[${l}]]` : n.kind === 'external' ? `>${l}]` : `[${l}]` }
    const safe = (id: string) => id.replace(/[^\w]/g, '_')
    const lines = ['flowchart LR']
    const emit = (parent: string | undefined, indent: string) => {
      for (const n of d.nodes.filter((x) => x.parent === parent)) {
        if (CONTAINERS.has(n.kind)) { lines.push(`${indent}subgraph ${safe(n.id)}[${JSON.stringify(n.label || n.kind)}]`); emit(n.id, indent + '  '); lines.push(`${indent}end`) }
        else if (n.kind !== 'text' && n.kind !== 'note') lines.push(`${indent}${safe(n.id)}${shape(n)}`)
      }
    }
    emit(undefined, '  ')
    for (const e of d.edges) lines.push(`  ${safe(e.from)} ${e.style === 'dashed' ? '-.->' : '-->'}${e.label ? `|${JSON.stringify(e.label)}|` : ''} ${safe(e.to)}`)
    return lines.join('\n')
  }

  const doExport = async (format: 'png' | 'svg' | 'mermaid', toAssets: boolean) => {
    const base = tab.path.split('/').pop()!.replace(/\.board\.json$/, '')
    try {
      if (format === 'mermaid') {
        const text = '```mermaid\n' + mermaid() + '\n```\n'
        await navigator.clipboard?.writeText(text).catch(() => {})
        if (toAssets) download(`${base}.mmd.md`, text, 'text/markdown')
        app.toast('Mermaid diagram copied to the clipboard.', 'info')
        return
      }
      const bg = getComputedStyle(document.documentElement).getPropertyValue('--canvas').trim() || '#fff'
      const where = await exportDiagram(wrapRef.current, nodes, format, base, toAssets ? `${app.status.workspace?.home ?? ''}assets/` : null, bg)
      app.toast(toAssets ? `Saved ${where}` : `Downloaded ${where}`, 'info')
    } catch (e) { app.toast(`Export failed: ${(e as Error).message}`, 'error') }
  }

  /** The agent reads the saved file, so the drawing is saved first. */
  const buildThis = async (n: BNode) => {
    if (await saver.now()) app.buildBox({ board: tab.path, box: n.id, label: n.label || (n.ref && app.byId.get(n.ref)?.title) || n.kind })
  }

  const menuFor = (spot: Spot, items: Shared): MenuItem[] => {
    const at = rf.screenToFlowPosition(spot.screen)
    const addShape: MenuItem = { label: 'Add shape', icon: 'plus', disabled: readOnly, items: KINDS.map((k) => ({ label: k.label, icon: k.kind, run: () => addNode(k.kind, at) })) }
    if (spot.edge && selectedEdge) {
      const raw = selectedEdge.data!.raw, id = selectedEdge.id
      return [
        { label: 'Edit label', hint: 'F2', icon: 'pen', disabled: readOnly, run: toInspector },
        { label: 'Reverse direction', icon: 'swap', disabled: readOnly, run: () => reverse(selectedEdge) },
        { label: raw.style === 'dashed' ? 'Make line solid' : 'Make line dashed', icon: 'hr', disabled: readOnly, run: () => updateEdge(id, { style: raw.style === 'dashed' ? 'solid' : 'dashed' }) },
        'sep', items.remove,
      ]
    }
    if ((spot.node || spot.selection) && selectedNodes.length) {
      const one = selectedNodes.length === 1 ? selectedNodes[0] : null
      const ref = one?.data.raw.ref
      const holds = selectedNodes.some((n) => CONTAINERS.has(n.data.raw.kind))
      const paint = (color: string) => { setNodes((ns) => ns.map((n) => (sel.nodes.includes(n.id) ? { ...n, data: { ...n.data, raw: { ...n.data.raw, color: color || undefined } } } : n))); commit() }
      return [
        ...(ref ? [{ label: 'Open linked item', icon: 'doc', run: () => ctx.openRef(ref) }, 'sep'] as MenuItem[] : []),
        ...(one && holds ? [addShape, 'sep'] as MenuItem[] : []),
        ...(one && !holds && !NOT_BUILT.has(one.data.raw.kind) ? [{ label: 'Build this…', icon: 'build', disabled: readOnly, run: () => void buildThis(one.data.raw) }, 'sep'] as MenuItem[] : []),
        ...(one ? [items.rename] : []),
        items.cut, items.copy, ...(one && holds ? [items.paste(spot.screen)] : []), items.duplicate,
        'sep',
        { label: 'Colour', icon: 'dot', disabled: readOnly, items: COLORS.map((c) => ({ label: COLOR_NAMES[c], icon: 'dot', color: c || undefined, run: () => paint(c) })) },
        ...(one ? [{ label: 'Change shape', icon: one.data.raw.kind, disabled: readOnly, items: KINDS.filter((k) => CONTAINERS.has(k.kind) === holds).map((k) => ({ label: k.label, icon: k.kind, run: () => updateNode(one.id, { kind: k.kind }) })) }] : [
          { label: 'Align', icon: 'alignLeft', disabled: readOnly, items: [
            { label: 'Left edges', icon: 'alignLeft', run: () => align('left') }, { label: 'Top edges', icon: 'alignTop', run: () => align('top') },
            { label: 'Center horizontally', icon: 'alignH', run: () => align('hcenter') }, { label: 'Center vertically', icon: 'alignV', run: () => align('vcenter') }] }] as MenuItem[]),
        { label: 'Group', hint: 'Ctrl+G', icon: 'group', disabled: readOnly, run: groupSelection },
        ...(holds ? [{ label: 'Ungroup', hint: 'Ctrl+Shift+G', icon: 'ungroup', disabled: readOnly, run: ungroupSelection }] : []),
        'sep', items.remove,
      ]
    }
    return [
      addShape,
      { label: 'Add note', icon: 'note', disabled: readOnly, run: () => addNode('note', at) },
      { label: 'Insert template', icon: 'layout', disabled: readOnly, items: Object.entries(BOARD_TEMPLATES).filter(([k]) => k !== 'blank').map(([k, t]) => ({ label: t.label, icon: 'board', run: () => insertTemplate(k) })) },
      'sep',
      { label: 'Undo', hint: 'Ctrl+Z', icon: 'undo', disabled: readOnly || !undo.canUndo(), run: () => restore(undo.undo(toData())) },
      { label: 'Redo', hint: 'Ctrl+Shift+Z', icon: 'redo', disabled: readOnly || !undo.canRedo(), run: () => restore(undo.redo(toData())) },
      items.paste(spot.screen), items.selectAll,
      'sep',
      { label: 'Arrange shapes', icon: 'layout', disabled: readOnly || !nodes.length, run: autoLayout },
      items.fit,
      { label: 'Snap to grid', icon: snap ? 'check' : undefined, run: () => setSnap(!snap) },
      { label: 'Object list', hint: 'Alt+O', icon: 'list', run: () => toggleList(true) },
      { label: 'Export', icon: 'download', disabled: !nodes.length, items: [
        { label: 'PNG picture', icon: 'image', run: () => doExport('png', false) }, { label: 'SVG picture', icon: 'image', run: () => doExport('svg', false) }, { label: 'Copy as Mermaid', icon: 'code', run: () => doExport('mermaid', false) }] },
    ]
  }

  const input = useCanvasInput(rootRef, active, {
    readOnly, copy, paste, remove, duplicate, selectAll, nudge,
    undo: () => restore(undo.undo(toData())),
    redo: () => restore(undo.redo(toData())),
    clear: () => { setNodes((ns) => ns.map((n) => ({ ...n, selected: false }))); setEdges((es) => es.map((x) => ({ ...x, selected: false }))) },
    rename: () => { if (sel.nodes.length === 1) setEditing(sel.nodes[0], true); else if (!sel.nodes.length && sel.edges.length === 1) toInspector() },
    fit: () => { void rf.fitView({ ...FIT, duration: 300 }) },
    more: (e, key, mod) => {
      if (mod && key === 'g') { if (!readOnly) { if (e.shiftKey) ungroupSelection(); else groupSelection() } }
      else if (e.altKey && key === 'o') toggleList(true)
      else return false
      return true
    },
    menu: menuFor,
    pick: ({ node, edge, selection }) => {
      if (selection || (node && sel.nodes.includes(node))) return
      setNodes((ns) => ns.map((n) => ({ ...n, selected: n.id === node })))
      setEdges((es) => es.map((x) => ({ ...x, selected: !node && x.id === edge })))
    },
  })

  const onSelectionChange = useCallback(({ nodes: n, edges: e }: { nodes: RFNode[]; edges: RFEdge[] }) => {
    const next = { nodes: n.map((x) => x.id), edges: e.map((x) => x.id) }
    setSel((cur) => (cur.nodes.join() === next.nodes.join() && cur.edges.join() === next.edges.join() ? cur : next))
  }, [])
  const nodeTypes = useMemo(() => ({ jnode: BoardNode }), [])
  const edgeTypes = useMemo(() => ({ way: BoardLine }), [])
  // Which boxes have code of their own.
  const [pinned, setPinned] = useState<Map<string, PinnedCode[]>>(new Map())
  useEffect(() => {
    let current = true
    api.pins(tab.path).then((p) => {
      const of = new Map<string, PinnedCode[]>()
      for (const f of p.files) if (f.box) of.set(f.box, [...(of.get(f.box) ?? []), f])
      if (current) setPinned(of)
    }).catch(() => {})
    return () => { current = false }
  }, [tab.path, app.tree])
  const ctx = useMemo(() => ({ codeOf: (id: string) => pinned.get(id), showCode: app.showCode, updateNode, setEditing, openRef: (id: string) => { const t = app.byId.get(id); if (t) app.openPath(t.path); else app.toast(`Linked item ${id} not found.`, 'error') }, titleOf: (id: string) => app.byId.get(id)?.title }), [updateNode, setEditing, app, pinned])

  if (error && !item) return <div className="empty">Could not open {tab.path}: {error}</div>
  if (!item) return <div className="empty">Loading…</div>
  if (item.binary) return <CannotEdit size={item.size} />

  return (
    <BoardCtx.Provider value={ctx}>
      <div className="board-root" ref={rootRef} tabIndex={-1} onContextMenu={input.onContextMenu}>
        {deleted && <DeletedBanner onRecreate={() => { const saving = lastSnap.current; recreate(JSON.stringify(toData(), null, 2) + '\n').then(() => { if (lastSnap.current === saving) { dirtyRef.current = false; app.setDirty(tab.uid, false) } }).catch((e) => app.toast(`Save failed: ${e.message}`, 'error')) }} />}
        {incoming && <ConflictBanner mine={JSON.stringify(toData(), null, 2)} theirs={JSON.stringify(incoming.data, null, 2)} onTheirs={acceptIncoming} onMine={() => { keepMine(); saver.schedule() }} />}
        {item.errors.length > 0 && <div className="banner err">This board file has errors and is shown read-only until fixed: {item.errors.join('; ')}</div>}
        <div className="toolbar">
          <button className="tb" title="Undo (Ctrl+Z)" onClick={() => restore(undo.undo(toData()))}><Icon name="undo" /></button>
          <button className="tb" title="Redo (Ctrl+Shift+Z)" onClick={() => restore(undo.redo(toData()))}><Icon name="redo" /></button>
          <span className="sep" />
          <select aria-label="Insert template" value="" onChange={(e) => insertTemplate(e.target.value)}>
            <option value="">Insert template…</option>
            {Object.entries(BOARD_TEMPLATES).filter(([k]) => k !== 'blank').map(([k, t]) => <option key={k} value={k}>{t.label}</option>)}
          </select>
          <button className="tb" title="Group selection (Ctrl+G)" onClick={groupSelection} disabled={selectedNodes.length < 1}><Icon name="group" /> Group</button>
          <button className="tb" title="Align left" onClick={() => align('left')} disabled={selectedNodes.length < 2}><Icon name="alignLeft" /></button>
          <button className="tb" title="Align top" onClick={() => align('top')} disabled={selectedNodes.length < 2}><Icon name="alignTop" /></button>
          <button className="tb" title="Center horizontally" onClick={() => align('hcenter')} disabled={selectedNodes.length < 2}><Icon name="alignH" /></button>
          <button className="tb" title="Center vertically" onClick={() => align('vcenter')} disabled={selectedNodes.length < 2}><Icon name="alignV" /></button>
          <button className="tb" title="Arrange all shapes by their connections" onClick={autoLayout} disabled={readOnly || !nodes.length}><Icon name="layout" /> Arrange</button>
          <span className="sep" />
          <button className={`tb${showList ? ' on' : ''}`} title="Object list (Alt+O): every shape and connection, usable from the keyboard" aria-pressed={showList} onClick={() => toggleList(false)}><Icon name="list" /> Objects</button>
          <label className="check small"><input type="checkbox" checked={snap} onChange={(e) => setSnap(e.target.checked)} /> Snap</label>
          <span className="grow" />
          <span className="muted small">{dirtyRef.current ? 'Saving…' : 'Saved'}</span>
          <select aria-label="Export" value="" onChange={(e) => { const [f, t] = e.target.value.split(':'); if (f) doExport(f as 'png', t === 'assets') }}>
            <option value="">Export…</option>
            <option value="png:download">PNG (download)</option><option value="svg:download">SVG (download)</option>
            <option value="png:assets">PNG into assets/</option><option value="svg:assets">SVG into assets/</option>
            <option value="mermaid:copy">Copy as Mermaid</option>
          </select>
        </div>
        <div className="canvas-wrap">
          {showList && (
            <ObjectList
              listRef={listRef} nodes={nodes} edges={edges} sel={sel} readOnly={readOnly} titleOf={ctx.titleOf}
              onSelect={selectObject} onRename={(id, label) => updateNode(id, { label })} onConnect={connect}
              onDelete={(kind, id) => rf.deleteElements(kind === 'node' ? { nodes: [{ id }] } : { edges: [{ id }] })}
              onEdit={toInspector}
              onClose={() => toggleList(false)}
            />
          )}
          <div className="canvas" ref={wrapRef} onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy' }} onDrop={onDrop}>
            <ReactFlow<RFNode, RFEdge>
              id={flowId}
              nodes={nodes} edges={drawnEdges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
              onNodesChange={onNodesChange} onEdgesChange={onEdgesChange} onConnect={onConnect}
              onNodeDragStop={onNodeDragStop}
              onNodeMouseEnter={(_e, n) => setHovered(n.id)} onNodeMouseLeave={() => setHovered(null)}
              onSelectionChange={onSelectionChange}
              connectionMode={ConnectionMode.Loose} snapToGrid={snap} snapGrid={SNAP}
              deleteKeyCode={null} multiSelectionKeyCode={MULTI_KEYS}
              forceColorMode={app.theme} minZoom={0.1} maxZoom={3}
              nodesDraggable={!item.errors.length} nodesConnectable={!item.errors.length}
              defaultEdgeOptions={EDGE_DEFAULTS} proOptions={PRO}
            >
              <Background gap={20} />
              <Controls fitViewOptions={FIT} />
              <Overview />
            </ReactFlow>
          </div>
          <aside className="inspector" aria-label="Inspector">
            {selectedNodes.length === 1 ? <NodeInspector node={selectedNodes[0]} update={updateNode} onDelete={() => { rf.deleteElements({ nodes: [{ id: selectedNodes[0].id }] }) }} />
              : selectedNodes.length > 1 ? <div><h4>{selectedNodes.length} nodes selected</h4><div className="hint">Ctrl+C copies them with the connections between them; paste with Ctrl+V here or on another board.</div><div className="actions"><button className="btn secondary small" onClick={groupSelection}>Group</button><button className="btn secondary small" onClick={duplicate}>Duplicate</button><button className="btn danger small" onClick={() => rf.deleteElements({ nodes: selectedNodes.map((n) => ({ id: n.id })) })}>Delete</button></div></div>
              : selectedEdge ? <EdgeInspector edge={selectedEdge} update={updateEdge} onDelete={() => rf.deleteElements({ edges: [{ id: selectedEdge.id }] })} onReverse={() => reverse(selectedEdge)} />
              : (
                <div>
                  <h4>Board</h4>
                  <div className="f"><label>Title</label><input className="input" value={meta.title ?? ''} onChange={(e) => setMeta((m) => ({ ...m, title: e.target.value }))} onBlur={commit} /></div>
                  <div className="f"><label>Status</label><select className="input" value={meta.status ?? ''} onChange={(e) => { setMeta((m) => ({ ...m, status: e.target.value || undefined })); commit() }}>{['', 'draft', 'proposed', 'approved', 'implemented', 'outdated', 'archived'].map((s) => <option key={s} value={s}>{s || '—'}</option>)}</select></div>
                  <div className="f"><label>Description</label><textarea className="input" rows={3} value={meta.description ?? ''} onChange={(e) => setMeta((m) => ({ ...m, description: e.target.value }))} onBlur={commit} /></div>
                  <h4 style={{ marginTop: 12 }}>Shapes <span className="muted" style={{ textTransform: 'none' }}>drag or click</span></h4>
                  <div className="shape-palette">
                    {KINDS.map((k) => (
                      <button key={k.kind} draggable onDragStart={(e) => { e.dataTransfer.setData('application/jdc-kind', k.kind); e.dataTransfer.effectAllowed = 'copy' }} onClick={() => addNode(k.kind)} title={`Add ${k.label}`}>
                        <Icon name={k.kind === 'doc' ? 'doc' : k.kind} />{k.label}
                      </button>
                    ))}
                  </div>
                  <div className="hint">Connect: drag from a node's edge dot to another node. Rename: double-click. Nest: drag a node into a group or boundary. Link a document: drag it from the Explorer onto the canvas. Delete: select and press Delete. Copy, cut and paste: Ctrl+C, Ctrl+X, Ctrl+V (works between boards). Right-click the canvas, a shape or a line for everything else. Keyboard only: open the object list with Alt+O.</div>
                  {item.problems.length > 0 && <><h4>Problems</h4><div className="problems-list">{item.problems.map((p, i) => <div key={i} className={`sev-${p.severity}`}><Icon name={p.severity} />{p.message}</div>)}</div></>}
                </div>
              )}
          </aside>
        </div>
        {input.menu}
      </div>
    </BoardCtx.Provider>
  )
}

// ---------------------------------------------------------------- node rendering
const BoardCtx = createContext<{ codeOf: (id: string) => PinnedCode[] | undefined; showCode: () => void; updateNode: (id: string, p: Partial<BNode>) => void; setEditing: (id: string, e: boolean) => void; openRef: (id: string) => void; titleOf: (id: string) => string | undefined }>(null as never)

const BoardNode = memo(function BoardNode({ id, data, selected }: NodeProps<RFNode>) {
  const ctx = useContext(BoardCtx)
  const n = data.raw
  const code = ctx.codeOf(id), stale = code?.some((f) => f.state !== 'ok')
  const [draft, setDraft] = useState(n.label ?? '')
  useEffect(() => setDraft(n.label ?? ''), [n.label, data.editing])
  const plain = ['note', 'text', 'group', 'boundary', 'doc'].includes(n.kind)
  const style = n.color ? { borderColor: n.color, background: `color-mix(in srgb, ${n.color} 16%, var(--node))` } : undefined
  const minSize = n.kind === 'text' ? 20 : 40
  return (
    <>
      <NodeResizer isVisible={selected} minWidth={60} minHeight={minSize} />
      <div className={`jn k-${n.kind}${n.color ? ' tinted' : ''}`} style={style} onDoubleClick={(e) => { e.stopPropagation(); ctx.setEditing(id, true) }}>
        {!plain && <div className="kind"><Icon name={n.kind} />{n.kind}</div>}
        {n.kind === 'doc' && <div className="kind"><Icon name="doc" />linked item</div>}
        {data.editing
          ? <textarea className="nodrag" autoFocus rows={Math.max(1, draft.split('\n').length)} value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={() => ctx.updateNode(id, { label: draft })} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); (e.target as HTMLTextAreaElement).blur() } if (e.key === 'Escape') ctx.setEditing(id, false); e.stopPropagation() }} />
          : <div className="lbl">{n.label || (n.ref ? ctx.titleOf(n.ref) : '') || ''}</div>}
        {n.text && <div className="txt">{n.text}</div>}
        {n.ref && <button className="open nodrag" onClick={() => ctx.openRef(n.ref!)}>Open {ctx.titleOf(n.ref) ? `“${ctx.titleOf(n.ref)}”` : n.ref} →</button>}
      </div>
      {code && <button className={`code-badge nodrag${stale ? ' stale' : ''}`} title={`Its code${stale ? ', changed since it was last checked' : ''}:\n${code.map((f) => f.path).join('\n')}`} aria-label={`Show the ${code.length} pinned code file${code.length > 1 ? 's' : ''} of ${n.label || 'this box'}`} onClick={ctx.showCode}><Icon name="code" />{code.length}</button>}
      {sides.map(([sid, pos]) => <Handle key={sid} id={sid} type="source" position={pos} />)}
    </>
  )
})

/** A connection, drawn the way that boardRoute.mjs found for it. */
function BoardLine({ id, data, label, markerStart, markerEnd, style }: EdgeProps<RFEdge>) {
  const way = data?.way
  return way ? <BaseEdge id={id} path={way.path} label={label} labelX={way.label[0]} labelY={way.label[1]} markerStart={markerStart} markerEnd={markerEnd} style={style} /> : null
}

function NodeInspector({ node, update, onDelete }: { node: RFNode; update: (id: string, p: Partial<BNode>, extra?: Partial<RFNode>) => void; onDelete: () => void }) {
  const app = useApp()
  const n = node.data.raw
  const [label, setLabel] = useState(n.label ?? '')
  const [text, setText] = useState(n.text ?? '')
  useEffect(() => { setLabel(n.label ?? ''); setText(n.text ?? '') }, [n.id, n.label, n.text])
  const linkable = [...app.entries.values()].filter((e) => e.id && ['doc', 'board', 'erd'].includes(e.type))
  return (
    <div>
      <h4>{n.kind} <span className="muted mono" style={{ textTransform: 'none' }}>{n.id}</span></h4>
      <div className="f"><label>Label</label><textarea className="input" rows={2} value={label} onChange={(e) => setLabel(e.target.value)} onBlur={() => label !== (n.label ?? '') && update(n.id, { label })} /></div>
      <div className="f"><label>Details</label><textarea className="input" rows={3} value={text} placeholder="Optional second line, notes, tech" onChange={(e) => setText(e.target.value)} onBlur={() => text !== (n.text ?? '') && update(n.id, { text: text || undefined })} /></div>
      <div className="f"><label>Shape</label><select className="input" value={n.kind} onChange={(e) => update(n.id, { kind: e.target.value })}>{KINDS.map((k) => <option key={k.kind} value={k.kind}>{k.label}</option>)}</select></div>
      <div className="f"><label>Colour</label><div style={{ display: 'flex', gap: 4 }}>{COLORS.map((c) => <button key={c || 'none'} title={c || 'Default'} aria-label={c || 'Default colour'} onClick={() => update(n.id, { color: c || undefined })} style={{ width: 22, height: 22, borderRadius: 4, cursor: 'pointer', border: `2px solid ${n.color === c || (!n.color && !c) ? 'var(--focus)' : 'var(--border)'}`, background: c || 'var(--node)' }} />)}</div></div>
      <div className="f"><label>Linked item</label>
        <select className="input" value={n.ref ?? ''} onChange={(e) => update(n.id, { ref: e.target.value || undefined })}>
          <option value="">— none —</option>
          {linkable.map((e) => <option key={e.id!} value={e.id!}>{e.title} ({e.path})</option>)}
        </select>
      </div>
      <div className="f row2"><div><label>Width</label><input className="input" type="number" value={Math.round(node.width ?? 0)} onChange={(e) => update(n.id, {}, { width: Number(e.target.value) })} /></div><div><label>Height</label><input className="input" type="number" value={Math.round(node.height ?? 0)} onChange={(e) => update(n.id, {}, { height: Number(e.target.value) })} /></div></div>
      <div className="actions">
        {n.ref && <button className="btn secondary small" onClick={() => { const t = app.byId.get(n.ref!); if (t) app.openPath(t.path) }}>Open linked</button>}
        <button className="btn danger small" onClick={onDelete}>Delete</button>
      </div>
    </div>
  )
}

function EdgeInspector({ edge, update, onDelete, onReverse }: { edge: RFEdge; update: (id: string, p: Partial<BEdge>) => void; onDelete: () => void; onReverse: () => void }) {
  const raw = edge.data!.raw
  const [label, setLabel] = useState(raw.label ?? '')
  useEffect(() => setLabel(raw.label ?? ''), [edge.id, raw.label])
  return (
    <div>
      <h4>Connection <span className="muted mono" style={{ textTransform: 'none' }}>{edge.id}</span></h4>
      <div className="f"><label>Label</label><input className="input" value={label} placeholder="e.g. HTTPS, publishes, reads" onChange={(e) => setLabel(e.target.value)} onBlur={() => label !== (raw.label ?? '') && update(edge.id, { label: label || undefined })} /></div>
      <div className="f"><label>Line</label><select className="input" value={raw.style ?? 'solid'} onChange={(e) => update(edge.id, { style: e.target.value as 'solid' })}><option value="solid">Solid (synchronous)</option><option value="dashed">Dashed (async / optional)</option></select></div>
      <div className="f"><label>Arrows</label><select className="input" value={raw.arrow ?? 'end'} onChange={(e) => update(edge.id, { arrow: e.target.value as 'end' })}><option value="end">To target</option><option value="both">Both ends</option><option value="none">None</option></select></div>
      <div className="actions"><button className="btn secondary small" onClick={onReverse}>Reverse</button><button className="btn danger small" onClick={onDelete}>Delete</button></div>
    </div>
  )
}

// ---------------------------------------------------------------- object list
/**
 * Non-visual view of the board: every shape (indented under its group or
 * boundary) and every connection, in one keyboard-operable list box.
 *
 * Keys in the list: Up/Down/Home/End move and select (the canvas scrolls to the
 * shape), Space adds or removes a shape from the selection, Enter jumps to the
 * inspector to edit, F2 renames, Delete removes. Ctrl+C/X/V work as on the
 * canvas. The form under the list connects two shapes without dragging.
 */
type Row = { key: string; kind: 'node' | 'edge'; id: string; depth: number; text: string; detail: string }

function ObjectList(props: {
  listRef: React.RefObject<HTMLUListElement | null>; nodes: RFNode[]; edges: RFEdge[]; sel: { nodes: string[]; edges: string[] }; readOnly: boolean
  titleOf: (id: string) => string | undefined
  onSelect: (kind: 'node' | 'edge', id: string, toggle?: boolean) => void; onRename: (id: string, label: string) => void
  onConnect: (from: string, to: string, label: string) => void; onDelete: (kind: 'node' | 'edge', id: string) => void
  onEdit: () => void; onClose: () => void
}) {
  const { nodes, edges, sel, readOnly, titleOf } = props
  const nameOf = useCallback((n: RFNode | undefined) => (n ? n.data.raw.label || (n.data.raw.ref ? titleOf(n.data.raw.ref) : '') || `Unnamed ${n.data.raw.kind}` : '(missing)'), [titleOf])

  const { shapeRows, edgeRows } = useMemo(() => {
    const byParent = new Map<string, RFNode[]>()
    const ids = new Set(nodes.map((n) => n.id))
    for (const n of nodes) { const p = n.parentId && ids.has(n.parentId) ? n.parentId : ''; byParent.set(p, [...(byParent.get(p) ?? []), n]) }
    const shapeRows: Row[] = []
    const walk = (parent: string, depth: number, seen: Set<string>) => {
      for (const n of byParent.get(parent) ?? []) {
        if (seen.has(n.id)) continue
        seen.add(n.id)
        const inside = depth ? `, inside ${nameOf(nodes.find((x) => x.id === parent))}` : ''
        shapeRows.push({ key: `n:${n.id}`, kind: 'node', id: n.id, depth, text: nameOf(n), detail: `${n.data.raw.kind}${inside}` })
        walk(n.id, depth + 1, seen)
      }
    }
    walk('', 0, new Set())
    const edgeRows: Row[] = edges.map((e) => {
      const raw = e.data?.raw
      const from = nameOf(nodes.find((n) => n.id === e.source)), to = nameOf(nodes.find((n) => n.id === e.target))
      const arrow = raw?.arrow === 'both' ? '↔' : raw?.arrow === 'none' ? '—' : '→'
      return { key: `e:${e.id}`, kind: 'edge', id: e.id, depth: 0, text: `${from} ${arrow} ${to}`, detail: [raw?.label, raw?.style === 'dashed' ? 'dashed' : ''].filter(Boolean).join(', ') || 'connection' }
    })
    return { shapeRows, edgeRows }
  }, [nodes, edges, nameOf])
  const rows = useMemo(() => [...shapeRows, ...edgeRows], [shapeRows, edgeRows])

  const isSelected = (r: Row) => (r.kind === 'node' ? sel.nodes.includes(r.id) : sel.edges.includes(r.id))
  const [activeKey, setActiveKey] = useState<string | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [draft, setDraft] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [label, setLabel] = useState('')
  // When the selection changes (on the canvas or here), move the active row to it,
  // and prefill the connect form when exactly two shapes are selected.
  const [seenSel, setSeenSel] = useState(sel)
  if (seenSel !== sel) {
    setSeenSel(sel)
    const k = sel.nodes.length ? `n:${sel.nodes[sel.nodes.length - 1]}` : sel.edges.length ? `e:${sel.edges[0]}` : null
    if (k) setActiveKey(k)
    if (sel.nodes.length === 2) { setFrom(sel.nodes[0]); setTo(sel.nodes[1]) }
  }
  const active = Math.max(0, rows.findIndex((r) => r.key === activeKey))
  const current = rows[active]
  useEffect(() => { if (current) document.getElementById(`obj-${current.key}`)?.scrollIntoView({ block: 'nearest' }) }, [current])

  const move = (i: number) => { if (!rows.length) return; const next = rows[Math.max(0, Math.min(rows.length - 1, i))]; setActiveKey(next.key); props.onSelect(next.kind, next.id) }
  const onKey = (e: React.KeyboardEvent) => {
    if (renaming || e.ctrlKey || e.metaKey || e.altKey) return
    const r = current
    if (e.key === 'ArrowDown') { e.preventDefault(); move(active + 1) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(active - 1) }
    else if (e.key === 'Home') { e.preventDefault(); move(0) }
    else if (e.key === 'End') { e.preventDefault(); move(rows.length - 1) }
    else if (!r) return
    else if (e.key === ' ') { e.preventDefault(); props.onSelect(r.kind, r.id, r.kind === 'node') }
    else if (e.key === 'Enter') { e.preventDefault(); if (!isSelected(r)) props.onSelect(r.kind, r.id); setTimeout(props.onEdit, 0) }
    else if (e.key === 'F2' && r.kind === 'node' && !readOnly) { e.preventDefault(); setDraft(nodes.find((n) => n.id === r.id)?.data.raw.label ?? ''); setRenaming(r.id) }
    else if ((e.key === 'Delete' || e.key === 'Backspace') && !readOnly) {
      e.preventDefault()
      // Keep focus on a neighbouring row once this one is gone.
      setActiveKey((rows[active + 1] ?? rows[active - 1])?.key ?? null)
      props.onDelete(r.kind, r.id)
    }
    else if (e.key === 'Escape') { e.preventDefault(); props.onClose() }
    else return
    e.stopPropagation()
  }
  const finishRename = (save: boolean) => {
    if (save && renaming) props.onRename(renaming, draft)
    setRenaming(null)
    setTimeout(() => props.listRef.current?.focus(), 0)
  }

  const renderRow = (r: Row) => {
    const i = rows.indexOf(r)
    return (
      <li key={r.key} id={`obj-${r.key}`} role="option" aria-selected={isSelected(r)} className={`${isSelected(r) ? 'sel ' : ''}${i === active ? 'active' : ''}`} style={{ paddingLeft: 10 + r.depth * 14 }}
        onClick={(e) => { setActiveKey(r.key); props.onSelect(r.kind, r.id, (e.ctrlKey || e.metaKey || e.shiftKey) && r.kind === 'node'); props.listRef.current?.focus() }}>
        {renaming === r.id
          ? <input className="input" autoFocus aria-label="New label" value={draft} onFocus={(e) => e.target.select()} onChange={(e) => setDraft(e.target.value)} onBlur={() => finishRename(true)} onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); finishRename(true) } if (e.key === 'Escape') { e.preventDefault(); finishRename(false) } }} />
          : <><span className="t">{r.text}</span> <span className="d">{r.detail}</span></>}
      </li>
    )
  }

  // Connect form: defaults to the first two selected shapes, when there are two.
  const shapeOpts = shapeRows.map((r) => <option key={r.id} value={r.id}>{'  '.repeat(r.depth)}{r.text} ({r.detail.split(',')[0]})</option>)
  const valid = !!from && !!to && from !== to && nodes.some((n) => n.id === from) && nodes.some((n) => n.id === to)

  return (
    <aside className="objlist" aria-label="Object list">
      <h4>Objects <span className="muted" style={{ textTransform: 'none' }}>{shapeRows.length} shapes, {edgeRows.length} connections</span>
        <button className="tb" title="Close object list" aria-label="Close object list" onClick={props.onClose}>×</button></h4>
      <ul ref={props.listRef} role="listbox" aria-multiselectable="true" aria-label="Shapes and connections" tabIndex={0}
        aria-activedescendant={current ? `obj-${current.key}` : undefined} onKeyDown={onKey}>
        {!rows.length && <li className="empty-row">This board is empty. Add a shape from the inspector.</li>}
        {shapeRows.length > 0 && <li role="presentation" className="grp">Shapes</li>}
        {shapeRows.map(renderRow)}
        {edgeRows.length > 0 && <li role="presentation" className="grp">Connections</li>}
        {edgeRows.map(renderRow)}
      </ul>
      <div className="hint">Arrows move, Space adds to the selection, Enter edits, F2 renames, Delete removes, Ctrl+C / Ctrl+V copy and paste, Esc closes.</div>
      {!readOnly && shapeRows.length > 1 && (
        <form className="connect" aria-label="Connect two shapes" onSubmit={(e) => { e.preventDefault(); if (valid) { props.onConnect(from, to, label.trim()); setLabel('') } }}>
          <h4>Connect</h4>
          <div className="f"><label htmlFor="obj-from">From</label><select id="obj-from" className="input" value={from} onChange={(e) => setFrom(e.target.value)}><option value="">Choose a shape…</option>{shapeOpts}</select></div>
          <div className="f"><label htmlFor="obj-to">To</label><select id="obj-to" className="input" value={to} onChange={(e) => setTo(e.target.value)}><option value="">Choose a shape…</option>{shapeOpts}</select></div>
          <div className="f"><label htmlFor="obj-label">Label (optional)</label><input id="obj-label" className="input" value={label} placeholder="e.g. HTTPS" onChange={(e) => setLabel(e.target.value)} /></div>
          <div className="actions"><button className="btn secondary small" type="submit" disabled={!valid}>Add connection</button></div>
        </form>
      )}
    </aside>
  )
}
