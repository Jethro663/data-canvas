/**
 * System design canvas for *.board.json files (React Flow).
 *
 * File format (see server/schemas.mjs "board"): nodes {id, kind, label, text,
 * x, y, width, height, parent, ref, color} and edges {id, from, to, label,
 * style, arrow, fromHandle, toHandle}. Positions of nodes inside a group or
 * trust boundary are relative to that parent. Unknown keys written by people
 * or agents are kept on save.
 *
 * Editing: drag shapes from the palette (or files from the explorer, which
 * become document cards linked by id), connect nodes from their edge handles,
 * double-click to rename, drag a node into a group/boundary to nest it.
 * Changes autosave; Ctrl+Z / Ctrl+Shift+Z undo and redo.
 */
import { createContext, memo, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react'
import {
  ReactFlow, ReactFlowProvider, Background, Controls, MiniMap, Handle, Position, NodeResizer, MarkerType, ConnectionMode,
  useNodesState, useEdgesState, useReactFlow, type Node, type Edge, type NodeProps, type Connection, type NodeChangeset, type EdgeChangeset,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { api } from '../api'
import { useApp, type Tab } from '../state'
import { useItem } from '../useItem'
import { ConflictBanner, DeletedBanner } from './Conflict'
import { useUndo, useDebounced, exportDiagram, download } from './flowShared'
import { Icon } from '../icons'
import { BOARD_TEMPLATES } from '../templates'

type BNode = { id: string; kind: string; label?: string; text?: string; x: number; y: number; width?: number; height?: number; parent?: string; ref?: string; color?: string; [k: string]: unknown }
type BEdge = { id: string; from: string; to: string; label?: string; style?: 'solid' | 'dashed'; arrow?: 'end' | 'both' | 'none'; fromHandle?: string; toHandle?: string; [k: string]: unknown }
type BoardMeta = { formatVersion: number; id: string; type: 'board'; title: string; description?: string; status?: string; [k: string]: unknown }
type Board = BoardMeta & { nodes: BNode[]; edges: BEdge[] }
type NData = { raw: BNode; editing?: boolean }
type RFNode = Node<NData, 'jnode'>
type RFEdge = Edge<{ raw: BEdge }>

/** Shapes offered in the palette, with their default size. Add a kind here and in server/schemas.mjs NODE_KINDS. */
export const KINDS: { kind: string; label: string; w: number; h: number }[] = [
  { kind: 'box', label: 'Box', w: 160, h: 70 }, { kind: 'service', label: 'Service', w: 160, h: 80 }, { kind: 'database', label: 'Database', w: 150, h: 90 },
  { kind: 'client', label: 'Client', w: 160, h: 80 }, { kind: 'queue', label: 'Queue', w: 160, h: 60 }, { kind: 'storage', label: 'Storage', w: 150, h: 80 },
  { kind: 'external', label: 'External', w: 160, h: 70 }, { kind: 'actor', label: 'Actor', w: 120, h: 60 }, { kind: 'decision', label: 'Decision', w: 130, h: 100 },
  { kind: 'note', label: 'Note', w: 180, h: 110 }, { kind: 'text', label: 'Text', w: 180, h: 40 }, { kind: 'group', label: 'Group', w: 360, h: 240 },
  { kind: 'boundary', label: 'Boundary', w: 420, h: 280 }, { kind: 'doc', label: 'Doc card', w: 200, h: 90 },
]
const SIZE = Object.fromEntries(KINDS.map((k) => [k.kind, k]))
const CONTAINERS = new Set(['group', 'boundary'])
const COLORS = ['', '#3794ff', '#89d185', '#cca700', '#f14c4c', '#b180d7', '#4ec9b0', '#ce9178']
const sides = [['t', Position.Top], ['r', Position.Right], ['b', Position.Bottom], ['l', Position.Left]] as const

// Stable props for React Flow: new array/object literals on every render make it update its store in a loop.
const SNAP: [number, number] = [10, 10]
const DELETE_KEYS = ['Delete', 'Backspace']
const MULTI_KEYS = ['Shift', 'Meta', 'Control']
const PRO = { hideAttribution: true }
const EDGE_DEFAULTS = { type: 'smoothstep' }

const newId = (p: string) => `${p}-${Math.random().toString(36).slice(2, 10)}`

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
  const marker = { type: MarkerType.ArrowClosed, width: 18, height: 18 }
  return {
    id: e.id, source: e.from, target: e.to, sourceHandle: e.fromHandle ?? null, targetHandle: e.toHandle ?? null, label: e.label, type: 'smoothstep',
    markerEnd: e.arrow === 'none' ? undefined : marker, markerStart: e.arrow === 'both' ? marker : undefined,
    style: e.style === 'dashed' ? { strokeDasharray: '6 4' } : undefined, data: { raw: e },
  }
}

export function BoardEditor(props: { tab: Tab; active: boolean }) {
  return <ReactFlowProvider><BoardInner {...props} /></ReactFlowProvider>
}

function BoardInner({ tab }: { tab: Tab; active: boolean }) {
  const app = useApp()
  const rf = useReactFlow<RFNode, RFEdge>()
  const dirtyRef = useRef(false)
  const { item, incoming, deleted, version, save, acceptIncoming, keepMine, error } = useItem(tab.path, () => dirtyRef.current)
  const [nodes, setNodes, onNodesChangeBase] = useNodesState<RFNode>([])
  const [edges, setEdges, onEdgesChangeBase] = useEdgesState<RFEdge>([])
  const [meta, setMeta] = useState<BoardMeta>({} as BoardMeta)
  const [sel, setSel] = useState<{ nodes: string[]; edges: string[] }>({ nodes: [], edges: [] })
  const [snap, setSnap] = useState(true)
  const changed = useRef(false)
  const lastSnap = useRef<Board | null>(null)
  const undo = useUndo<Board>()
  const wrapRef = useRef<HTMLDivElement>(null)
  const fitted = useRef(false)

  const toData = useCallback((): Board => ({
    ...meta,
    nodes: nodes.map((n) => {
      const out: BNode = { ...n.data.raw, x: Math.round(n.position.x), y: Math.round(n.position.y), width: Math.round(n.width ?? n.measured?.width ?? SIZE[n.data.raw.kind]?.w ?? 160), height: Math.round(n.height ?? n.measured?.height ?? 70) }
      if (n.parentId) out.parent = n.parentId; else delete out.parent
      return out
    }),
    edges: edges.map((e) => {
      const out: BEdge = { ...(e.data?.raw ?? {}), id: e.id, from: e.source, to: e.target } as BEdge
      if (e.sourceHandle) out.fromHandle = e.sourceHandle; else delete out.fromHandle
      if (e.targetHandle) out.toHandle = e.targetHandle; else delete out.toHandle
      return out
    }),
  } as Board), [meta, nodes, edges])

  const applyData = useCallback((d: Board) => {
    const { nodes: ns = [], edges: es = [], ...rest } = d
    const ids = new Set(ns.map((n) => n.id))
    setMeta(rest as BoardMeta)
    setNodes(orderByParent(ns).map((n) => toRFNode(n, ids)))
    setEdges(es.filter((e) => ids.has(e.from) && ids.has(e.to)).map(toRFEdge))
  }, [setNodes, setEdges])

  // (Re)load from disk.
  useEffect(() => {
    if (!item?.data) return
    applyData(item.data as Board)
    lastSnap.current = item.data as Board
    dirtyRef.current = false
    app.setDirty(tab.key, false)
    // Frame the diagram once, after the first load (later reloads keep the user's viewport).
    if (!fitted.current) { fitted.current = true; setTimeout(() => rf.fitView({ padding: 0.12, maxZoom: 1.2 }), 80) }
  }, [version]) // eslint-disable-line react-hooks/exhaustive-deps

  const doSave = useCallback(async () => {
    if (!dirtyRef.current) return
    const data = toData()
    try {
      await save((rev) => api.update(tab.path, { ifRevision: rev, data }))
      if (JSON.stringify(lastSnap.current) === JSON.stringify(data)) { dirtyRef.current = false; app.setDirty(tab.key, false) }
    } catch (e) { app.toast(`Save failed: ${(e as Error).message}`, 'error') }
  }, [toData, save, tab.path, tab.key, app])
  const saver = useDebounced(doSave, 600)
  useEffect(() => { app.registerSaver(tab.key, async () => saver.flush()); return () => app.registerSaver(tab.key, null) }, [app, tab.key, saver])

  // Record a structural change: undo snapshot + autosave.
  const commit = useCallback(() => { changed.current = true }, [])
  useEffect(() => {
    if (!changed.current) return
    changed.current = false
    const data = toData()
    if (lastSnap.current && JSON.stringify(lastSnap.current) === JSON.stringify(data)) return
    if (lastSnap.current) undo.push(lastSnap.current)
    lastSnap.current = data
    dirtyRef.current = true
    app.setDirty(tab.key, true)
    if (!incoming) saver.schedule()
  }) // runs after every render; cheap unless a change was flagged

  const restore = (d: Board | null) => {
    if (!d) return
    applyData(d)
    lastSnap.current = d
    dirtyRef.current = true
    app.setDirty(tab.key, true)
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
    setEdges((es) => es.map((e) => (e.id === id ? toRFEdge({ ...(e.data!.raw), ...patch, id: e.id, from: e.source, to: e.target, fromHandle: e.sourceHandle ?? undefined, toHandle: e.targetHandle ?? undefined }) : e)))
    commit()
  }, [setEdges, commit])
  const setEditing = useCallback((id: string, editing: boolean) => setNodes((ns) => ns.map((n) => (n.id === id ? { ...n, data: { ...n.data, editing } } : n))), [setNodes])

  /** Absolute canvas position of a node (children store positions relative to their parent). */
  const absPos = useCallback((id: string) => rf.getInternalNode(id)?.internals.positionAbsolute ?? { x: 0, y: 0 }, [rf])

  /** Find the innermost container under a point, excluding a node and its descendants. */
  const containerAt = useCallback((pt: { x: number; y: number }, exclude?: string) => {
    const isDesc = (id: string): boolean => { let cur = nodes.find((n) => n.id === id); while (cur?.parentId) { if (cur.parentId === exclude) return true; cur = nodes.find((n) => n.id === cur!.parentId) } return false }
    let best: RFNode | null = null
    for (const n of nodes) {
      if (!CONTAINERS.has(n.data.raw.kind) || n.id === exclude || (exclude && isDesc(n.id))) continue
      const p = absPos(n.id)
      const w = n.width ?? 0, h = n.height ?? 0
      if (pt.x >= p.x && pt.y >= p.y && pt.x <= p.x + w && pt.y <= p.y + h) if (!best || (w * h < (best.width ?? 0) * (best.height ?? 0))) best = n
    }
    return best
  }, [nodes, absPos])

  const addNode = useCallback((kind: string, at?: { x: number; y: number }, extra: Partial<BNode> = {}) => {
    const s = SIZE[kind] ?? SIZE.box
    const center = at ?? rf.screenToFlowPosition({ x: (wrapRef.current?.getBoundingClientRect().left ?? 0) + (wrapRef.current?.clientWidth ?? 600) / 2, y: (wrapRef.current?.getBoundingClientRect().top ?? 0) + (wrapRef.current?.clientHeight ?? 400) / 2 })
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
  }, [rf, nodes, setNodes, commit, containerAt, absPos])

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

  const selectedNodes = nodes.filter((n) => sel.nodes.includes(n.id))
  const selectedEdge = edges.find((e) => sel.edges.includes(e.id))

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

  const duplicate = () => {
    const ids = new Set(nodes.map((n) => n.id))
    const copies = selectedNodes.filter((n) => !CONTAINERS.has(n.data.raw.kind)).map((n) => { const raw = { ...n.data.raw, id: newId('n'), x: Math.round(n.position.x + 30), y: Math.round(n.position.y + 30), parent: n.parentId }; ids.add(raw.id); return raw })
    setNodes((ns) => [...ns.map((n) => ({ ...n, selected: false })), ...copies.map((r) => ({ ...toRFNode(r, ids), selected: true }))])
    commit()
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
    setTimeout(() => rf.fitView({ duration: 300 }), 50)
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
      const where = await exportDiagram(wrapRef.current, nodes, format, base, toAssets, bg)
      app.toast(toAssets ? `Saved ${where}` : `Downloaded ${where}`, 'info')
    } catch (e) { app.toast(`Export failed: ${(e as Error).message}`, 'error') }
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    const mod = e.ctrlKey || e.metaKey
    if ((e.target as HTMLElement).closest('input,textarea,select')) return
    if (mod && e.key.toLowerCase() === 'z' && !e.shiftKey) { e.preventDefault(); restore(undo.undo(toData())) }
    else if (mod && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) { e.preventDefault(); restore(undo.redo(toData())) }
    else if (mod && e.key.toLowerCase() === 'd') { e.preventDefault(); duplicate() }
    else if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); saver.flush() }
    else if (mod && e.key.toLowerCase() === 'g') { e.preventDefault(); groupSelection() }
  }

  const onSelectionChange = useCallback(({ nodes: n, edges: e }: { nodes: RFNode[]; edges: RFEdge[] }) => {
    const next = { nodes: n.map((x) => x.id), edges: e.map((x) => x.id) }
    setSel((cur) => (cur.nodes.join() === next.nodes.join() && cur.edges.join() === next.edges.join() ? cur : next))
  }, [])
  const nodeTypes = useMemo(() => ({ jnode: BoardNode }), [])
  const ctx = useMemo(() => ({ updateNode, setEditing, openRef: (id: string) => { const t = app.byId.get(id); if (t) app.openPath(t.path); else app.toast(`Linked item ${id} not found.`, 'error') }, titleOf: (id: string) => app.byId.get(id)?.title }), [updateNode, setEditing, app])

  if (error && !item) return <div className="empty">Could not open {tab.path}: {error}</div>
  if (!item) return <div className="empty">Loading…</div>

  return (
    <BoardCtx.Provider value={ctx}>
      <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }} onKeyDown={onKeyDown}>
        {deleted && <DeletedBanner onRecreate={() => api.writeFile(tab.path, JSON.stringify(toData(), null, 2) + '\n')} />}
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
          <button className="tb" title="Align left" onClick={() => align('left')} disabled={selectedNodes.length < 2}>⇤</button>
          <button className="tb" title="Align top" onClick={() => align('top')} disabled={selectedNodes.length < 2}>⤒</button>
          <button className="tb" title="Center horizontally" onClick={() => align('hcenter')} disabled={selectedNodes.length < 2}>↔</button>
          <button className="tb" title="Center vertically" onClick={() => align('vcenter')} disabled={selectedNodes.length < 2}>↕</button>
          <label className="check small"><input type="checkbox" checked={snap} onChange={(e) => setSnap(e.target.checked)} /> Snap</label>
          <span className="grow" />
          <span className="muted small">{dirtyRef.current ? 'Saving…' : 'Saved'}</span>
          <select aria-label="Export" value="" onChange={(e) => { const [f, t] = e.target.value.split(':'); if (f) doExport(f as 'png', t === 'assets') }}>
            <option value="">Export…</option>
            <option value="png:download">PNG (download)</option><option value="svg:download">SVG (download)</option>
            <option value="png:assets">PNG into assets/</option><option value="svg:assets">SVG into assets/</option>
            <option value="mermaid:copy">Copy as Mermaid</option>
          </select>
          <button className="tb" title="History" onClick={() => app.openPath(tab.path, { view: 'history' })}><Icon name="history" /></button>
        </div>
        <div className="canvas-wrap">
          <div className="canvas" ref={wrapRef} onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy' }} onDrop={onDrop}>
            <ReactFlow<RFNode, RFEdge>
              nodes={nodes} edges={edges} nodeTypes={nodeTypes}
              onNodesChange={onNodesChange} onEdgesChange={onEdgesChange} onConnect={onConnect}
              onNodeDragStop={onNodeDragStop}
              onSelectionChange={onSelectionChange}
              connectionMode={ConnectionMode.Loose} snapToGrid={snap} snapGrid={SNAP}
              deleteKeyCode={DELETE_KEYS} multiSelectionKeyCode={MULTI_KEYS}
              forceColorMode={app.theme} minZoom={0.1} maxZoom={3}
              nodesDraggable={!item.errors.length} nodesConnectable={!item.errors.length}
              defaultEdgeOptions={EDGE_DEFAULTS} proOptions={PRO}
            >
              <Background gap={20} />
              <Controls />
              <MiniMap pannable zoomable />
            </ReactFlow>
          </div>
          <aside className="inspector" aria-label="Inspector">
            {selectedNodes.length === 1 ? <NodeInspector node={selectedNodes[0]} update={updateNode} onDelete={() => { rf.deleteElements({ nodes: [{ id: selectedNodes[0].id }] }) }} />
              : selectedNodes.length > 1 ? <div><h4>{selectedNodes.length} nodes selected</h4><div className="actions"><button className="btn secondary small" onClick={groupSelection}>Group</button><button className="btn secondary small" onClick={duplicate}>Duplicate</button><button className="btn danger small" onClick={() => rf.deleteElements({ nodes: selectedNodes.map((n) => ({ id: n.id })) })}>Delete</button></div></div>
              : selectedEdge ? <EdgeInspector edge={selectedEdge} update={updateEdge} onDelete={() => rf.deleteElements({ edges: [{ id: selectedEdge.id }] })} onReverse={() => { setEdges((es) => es.map((e) => (e.id === selectedEdge.id ? toRFEdge({ ...e.data!.raw, id: e.id, from: e.target, to: e.source, fromHandle: e.targetHandle ?? undefined, toHandle: e.sourceHandle ?? undefined }) : e))); commit() }} />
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
                  <div className="hint">Connect: drag from a node's edge dot to another node. Rename: double-click. Nest: drag a node into a group or boundary. Link a document: drag it from the Explorer onto the canvas. Delete: select and press Delete.</div>
                  {item.problems.length > 0 && <><h4>Problems</h4><div className="problems-list">{item.problems.map((p, i) => <div key={i} className={`sev-${p.severity}`}><Icon name={p.severity} />{p.message}</div>)}</div></>}
                </div>
              )}
          </aside>
        </div>
      </div>
    </BoardCtx.Provider>
  )
}

// ---------------------------------------------------------------- node rendering
const BoardCtx = createContext<{ updateNode: (id: string, p: Partial<BNode>) => void; setEditing: (id: string, e: boolean) => void; openRef: (id: string) => void; titleOf: (id: string) => string | undefined }>(null as never)

const BoardNode = memo(function BoardNode({ id, data, selected }: NodeProps<RFNode>) {
  const ctx = useContext(BoardCtx)
  const n = data.raw
  const [draft, setDraft] = useState(n.label ?? '')
  useEffect(() => setDraft(n.label ?? ''), [n.label, data.editing])
  const plain = ['note', 'text', 'group', 'boundary', 'doc'].includes(n.kind)
  const style = n.color ? { borderColor: n.color, background: `color-mix(in srgb, ${n.color} 16%, var(--node))` } : undefined
  const minSize = n.kind === 'text' ? 20 : 40
  return (
    <>
      <NodeResizer isVisible={selected} minWidth={60} minHeight={minSize} />
      <div className={`jn k-${n.kind}`} style={style} onDoubleClick={(e) => { e.stopPropagation(); ctx.setEditing(id, true) }}>
        {!plain && <div className="kind"><Icon name={n.kind} />{n.kind}</div>}
        {n.kind === 'doc' && <div className="kind"><Icon name="doc" />linked item</div>}
        {data.editing
          ? <textarea className="nodrag" autoFocus rows={Math.max(1, draft.split('\n').length)} value={draft} onChange={(e) => setDraft(e.target.value)} onBlur={() => ctx.updateNode(id, { label: draft })} onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); (e.target as HTMLTextAreaElement).blur() } if (e.key === 'Escape') ctx.setEditing(id, false); e.stopPropagation() }} />
          : <div className="lbl">{n.label || (n.ref ? ctx.titleOf(n.ref) : '') || ''}</div>}
        {n.text && <div className="txt">{n.text}</div>}
        {n.ref && <button className="open nodrag" onClick={() => ctx.openRef(n.ref!)}>Open {ctx.titleOf(n.ref) ? `“${ctx.titleOf(n.ref)}”` : n.ref} →</button>}
      </div>
      {sides.map(([sid, pos]) => <Handle key={sid} id={sid} type="source" position={pos} />)}
    </>
  )
})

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
