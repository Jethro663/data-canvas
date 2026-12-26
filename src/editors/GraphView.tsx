/**
 * Workspace graph view: every document, board and ERD as a card, and every
 * link between them as an arrow, on one canvas. It opens as an editor tab
 * (GRAPH_PATH) from the activity bar, the command palette or the Links panel.
 *
 * What counts as a link (built by Workspace.graph on the service):
 *   - solid arrows: typed links in links.json (implements, tests, ...)
 *   - dashed arrows: "references" found in content: [[id]] mentions,
 *     relative Markdown links and document cards on boards
 *   - red dashed cards: link targets that do not exist (broken links)
 *
 * Using it:
 *   - a graph too big to read in one window opens at a readable size on its
 *     most linked item (READABLE, OPEN_ZOOM). The small map moves around in it
 *     (click or drag), "Fit to view" shows everything
 *   - point at a card, or at a row in the side panel, to see its full name and
 *     place and what it links to, at any zoom
 *   - type in "Find an item" to filter the side panel; Enter jumps from match
 *     to match
 *   - click a card to highlight what it links to and from (others fade) and
 *     list those links in the side panel; double-click it (or use Open
 *     in the side panel) to open it. The side panel also lists every item
 *     as a button, so the graph can be used from the keyboard
 *   - "Focus" keeps only items within 1 to 3 links of the selected item,
 *     which shows what a change or delete would touch (impact view)
 *   - filters hide item types, content references or unlinked items
 *
 * Card positions come from an automatic layout (graphLayout.ts). Dragging
 * cards rearranges the view only; nothing is written to the workspace.
 * The graph reloads itself when any file changes, keeping cards that were
 * already placed where they are.
 */
import { memo, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  ReactFlow, ReactFlowProvider, Background, Controls, Handle, Position, MarkerType, BaseEdge,
  useNodesState, useReactFlow, useInternalNode, useViewportStore, getNodesBounds, getViewportForBounds, getStraightPath, type Node, type Edge, type NodeProps, type EdgeProps,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { api, onEvent, type Graph, type GraphEdge, type GraphNode } from '../api'
import { pendingAnchor, useApp, type Tab } from '../state'
import { FOCUS_EVENT, takePendingFocus } from '../graphNav'
import { Icon, fileIcon } from '../icons'
import { exportDiagram, FIT, Overview } from './flowShared'
import { layoutGraph, MANY, NODE_H, NODE_W, type XY } from '../graphLayout'

type NodeData = { node: GraphNode; dim: boolean; hit: boolean }
/** offset: sideways bend in pixels, so several links between the same two items do not overlap. */
type EdgeData = { edge: GraphEdge; dim: boolean; showLabel: boolean; offset: number }
type GNode = Node<NodeData, 'item'>
type GEdge = Edge<EdgeData, 'link'>

const TYPE_LABEL: Record<GraphNode['type'], string> = { doc: 'Document', board: 'Board', erd: 'ERD', missing: 'Missing item' }
const PRO = { hideAttribution: true }
/** Below this zoom the text on a card is too small to read: cards then show a bigger title only, and a click zooms in. */
const READABLE = 0.55
/** The zoom a big graph opens at, and the least zoom after jumping to an item. */
const OPEN_ZOOM = 0.85

function colorOf(n: GraphNode) { return n.type === 'missing' ? 'var(--err)' : fileIcon(n.path ?? '', n.type).color }

const ItemNode = memo(function ItemNode({ data, selected }: NodeProps<GNode>) {
  const n = data.node
  const ic = n.type === 'missing' ? { name: 'warning' } : fileIcon(n.path ?? '', n.type)
  return (
    <div className={`gnode t-${n.type}${data.dim ? ' dim' : ''}${data.hit ? ' hit' : ''}${selected ? ' sel' : ''}`} style={{ width: NODE_W, height: NODE_H, ['--gcolor' as string]: colorOf(n) }}>
      <Handle type="target" position={Position.Top} className="ghandle" isConnectable={false} />
      <span className="gicon"><Icon name={ic.name} size={16} /></span>
      <span className="gtext">
        <span className="gtitle">{n.title}</span>
        <span className="gsub">{n.missing ? 'not found' : [n.kind && n.kind !== n.type ? n.kind : TYPE_LABEL[n.type], n.status].filter(Boolean).join(' · ')}</span>
      </span>
      {n.problemCount > 0 && <span className="gwarn" title={`${n.problemCount} problem(s)`}><Icon name="warning" size={12} /></span>}
      <Handle type="source" position={Position.Bottom} className="ghandle" isConnectable={false} />
    </div>
  )
})

/** Full name, place and link counts of the card pointed at. Drawn over the canvas and not in it, so it reads the same at every zoom. */
function HoverTip({ node, out, into }: { node: GraphNode; out: number; into: number }) {
  const card = useInternalNode(node.key)
  const { transform: [tx, ty, zoom], width, height } = useViewportStore()
  if (!card) return null
  const { x, y } = card.internals.positionAbsolute
  const left = (x + NODE_W / 2) * zoom + tx, top = y * zoom + ty, bottom = top + NODE_H * zoom
  if (left < 0 || left > width || bottom < 0 || top > height) return null
  const below = top < 100
  // Half the widest tip (.gtip in index.css), so it stays inside the canvas.
  const side = Math.min(150, width / 2)
  return (
    <div className={`gtip${below ? ' below' : ''}`} style={{ left: Math.min(Math.max(left, side), width - side), top: below ? bottom + 8 : top - 8 }}>
      <b>{node.title}</b>
      <span className="mono">{node.path ?? 'Nothing has this id or path'}</span>
      <span>{out || into ? `Links to ${out} · linked from ${into}` : 'No links'}</span>
    </div>
  )
}

/** Tells the stylesheet how far the view is zoomed out, for the rules on .canvas.far in index.css. */
function ZoomClass({ target }: { target: React.RefObject<HTMLDivElement | null> }) {
  const zoom = useViewportStore((s) => s.transform[2])
  useEffect(() => {
    target.current?.classList.toggle('far', zoom < READABLE)
    target.current?.style.setProperty('--zoom', String(zoom))
  }, [zoom, target])
  return null
}

/** Where the line from a card's centre towards (tx, ty) leaves the card's rectangle. */
function borderPoint(cx: number, cy: number, w: number, h: number, tx: number, ty: number) {
  const dx = tx - cx, dy = ty - cy
  if (!dx && !dy) return { x: cx, y: cy }
  const s = Math.min(Math.abs((w / 2 + 4) / (dx || 1e-9)), Math.abs((h / 2 + 4) / (dy || 1e-9)))
  return { x: cx + dx * s, y: cy + dy * s }
}

/** Arrow between the borders of two cards, whatever direction they lie in; bent when it shares the pair with other links. */
function LinkEdge({ id, source, target, data, markerEnd, style }: EdgeProps<GEdge>) {
  const a = useInternalNode(source), b = useInternalNode(target)
  if (!a || !b || !data) return null
  const aw = a.measured.width ?? NODE_W, ah = a.measured.height ?? NODE_H
  const bw = b.measured.width ?? NODE_W, bh = b.measured.height ?? NODE_H
  const ac = { x: a.internals.positionAbsolute.x + aw / 2, y: a.internals.positionAbsolute.y + ah / 2 }
  const bc = { x: b.internals.positionAbsolute.x + bw / 2, y: b.internals.positionAbsolute.y + bh / 2 }
  // Bend towards a control point beside the midpoint. The side is measured in a fixed
  // direction (smaller key to larger), so links going opposite ways still fan apart.
  const flip = source < target ? 1 : -1
  const len = Math.max(1, Math.hypot(bc.x - ac.x, bc.y - ac.y))
  const nx = (-(bc.y - ac.y) / len) * flip, ny = ((bc.x - ac.x) / len) * flip
  const ctrl = { x: (ac.x + bc.x) / 2 + nx * data.offset * 2, y: (ac.y + bc.y) / 2 + ny * data.offset * 2 }
  const s = borderPoint(ac.x, ac.y, aw, ah, data.offset ? ctrl.x : bc.x, data.offset ? ctrl.y : bc.y)
  const t = borderPoint(bc.x, bc.y, bw, bh, data.offset ? ctrl.x : ac.x, data.offset ? ctrl.y : ac.y)
  let path: string, lx: number, ly: number
  if (data.offset) {
    path = `M ${s.x},${s.y} Q ${ctrl.x},${ctrl.y} ${t.x},${t.y}`
    lx = 0.25 * s.x + 0.5 * ctrl.x + 0.25 * t.x
    ly = 0.25 * s.y + 0.5 * ctrl.y + 0.25 * t.y
  } else {
    [path, lx, ly] = getStraightPath({ sourceX: s.x, sourceY: s.y, targetX: t.x, targetY: t.y })
  }
  const e = data.edge
  // Only typed links get a label; content references all read "references" and are told apart by their dashes.
  const label = data.showLabel && !data.dim && e.explicit ? e.type : undefined
  return <BaseEdge id={id} path={path} markerEnd={markerEnd} style={style} label={label} labelX={lx} labelY={ly} labelBgPadding={[4, 2]} labelBgBorderRadius={3} />
}

const nodeTypes = { item: ItemNode }
const edgeTypes = { link: LinkEdge }

export function GraphView(props: { tab: Tab; active: boolean }) {
  return <ReactFlowProvider><GraphInner {...props} /></ReactFlowProvider>
}

function GraphInner({ tab, active }: { tab: Tab; active: boolean }) {
  // Arrowheads and the dotted ground are found by an id with this in it. Shared with a diagram in a hidden tab, they would vanish.
  const flowId = useId()
  const app = useApp()
  const rf = useReactFlow<GNode, GEdge>()
  const wrapRef = useRef<HTMLDivElement>(null)
  const [graph, setGraph] = useState<Graph | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [focus, setFocus] = useState<{ ref: string; depth: number } | null>(() => takePendingFocus(tab.key))
  const [show, setShow] = useState({ doc: true, board: true, erd: true, implicit: true, unlinked: true, labels: true })
  const [query, setQuery] = useState('')
  const [hovered, setHovered] = useState<string | null>(null)
  const hoverTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const clickTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { for (const t of [hoverTimer, clickTimer]) if (t.current) clearTimeout(t.current) }, [])
  const [nodes, setNodes, onNodesChange] = useNodesState<GNode>([])
  const positions = useRef(new Map<string, XY>())
  const fitNext = useRef(true)

  // "Show in graph" while this tab is already open (see showInGraph).
  useEffect(() => {
    const onFocus = (e: Event) => { pendingAnchor.delete(tab.key); positions.current.clear(); fitNext.current = true; setFocus({ ref: (e as CustomEvent<string>).detail, depth: 1 }) }
    window.addEventListener(FOCUS_EVENT, onFocus)
    return () => window.removeEventListener(FOCUS_EVENT, onFocus)
  }, [tab.key])

  const load = useCallback(() => {
    api.graph(focus ? { focus: focus.ref, depth: focus.depth } : {})
      .then((g) => { setGraph(g); setError(null); if (g.focus) setSelected(g.focus) })
      .catch((e) => { setError(e.message); if (focus) setFocus(null) })
  }, [focus])
  useEffect(() => { load() }, [load])
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | null = null
    const off = onEvent((e) => { if (['changed', 'removed', 'moved', 'tree', 'workspace'].includes(e.type)) { if (t) clearTimeout(t); t = setTimeout(load, 250) } })
    return () => { off(); if (t) clearTimeout(t) }
  }, [load])

  // Apply filters. Missing targets follow the "implicit" switch only through their edges.
  const visible = useMemo(() => {
    if (!graph) return { nodes: [] as GraphNode[], edges: [] as GraphEdge[] }
    const typeOk = (n: GraphNode) => n.type === 'missing' || show[n.type]
    let ns = graph.nodes.filter(typeOk)
    const keys = new Set(ns.map((n) => n.key))
    const es = graph.edges.filter((e) => keys.has(e.from) && keys.has(e.to) && (show.implicit || e.explicit))
    const linked = new Set(es.flatMap((e) => [e.from, e.to]))
    ns = ns.filter((n) => linked.has(n.key) || (n.type !== 'missing' && (show.unlinked || n.key === graph.focus)))
    return { nodes: ns, edges: es }
  }, [graph, show])

  // Show the whole graph when that is readable. Otherwise start close up, at the focused or most linked item.
  const openView = useCallback(() => {
    const all = rf.getNodes(), box = wrapRef.current!
    const whole = getViewportForBounds(getNodesBounds(all), box.offsetWidth, box.offsetHeight, 0.05, FIT.maxZoom, FIT.padding)
    if (whole.zoom >= READABLE) { rf.fitView({ ...FIT, duration: 200 }); return }
    const start = all.find((n) => n.id === graph?.focus) ?? all.reduce((a, b) => (b.data.node.degree > a.data.node.degree ? b : a))
    rf.setCenter(start.position.x + NODE_W / 2, start.position.y + NODE_H / 2, { zoom: OPEN_ZOOM, duration: 200 })
  }, [rf, graph?.focus])

  // Set the view once after a layout change asked for it. Never while the tab is hidden: a hidden
  // canvas is 0 x 0, and fitting to that sends React Flow into an endless update that blanks the app.
  const fitIfDue = useCallback(() => {
    if (!fitNext.current || !wrapRef.current?.offsetWidth || !rf.getNodes().length) return
    fitNext.current = false
    openView()
  }, [rf, openView])

  // Lay out (keeping cards that already have a place), then fit the view on the first load or a focus change.
  useEffect(() => {
    const pos = layoutGraph(visible.nodes.map((n) => n.key), visible.edges.map((e) => [e.from, e.to]), positions.current)
    for (const [k, p] of pos) positions.current.set(k, p)
    setNodes((old) => {
      const sel = new Set(old.filter((n) => n.selected).map((n) => n.id))
      return visible.nodes.map((n) => ({ id: n.key, type: 'item', position: pos.get(n.key)!, data: { node: n, dim: false, hit: false }, selected: sel.has(n.key), width: NODE_W, height: NODE_H, zIndex: 2 }))
    })
    if (visible.nodes.length) setTimeout(fitIfDue, 60)
  }, [visible, setNodes, fitIfDue])
  // A fit that came due while another tab was in front happens when this tab is shown again.
  useEffect(() => { if (active) { const t = setTimeout(fitIfDue, 60); return () => clearTimeout(t) } }, [active, fitIfDue])

  const q = query.trim().toLowerCase()
  /** Drawing thousands of cards at once freezes the window, so draw those in sight, and don't zoom out to all. */
  const many = nodes.length > MANY
  /** The item whose links stand out: the selected one, else the one pointed at (not in a huge graph, where every change is slow). */
  const lit = selected ?? (q || many ? null : hovered)
  const neighbours = useMemo(() => {
    if (!lit) return null
    const s = new Set([lit])
    for (const e of visible.edges) { if (e.from === lit) s.add(e.to); if (e.to === lit) s.add(e.from) }
    return s
  }, [lit, visible.edges])
  const matches = (n: GraphNode) => !!q && `${n.title} ${n.id ?? ''} ${n.path ?? ''} ${n.tags.join(' ')}`.toLowerCase().includes(q)

  // Highlight: selection and pointing fade everything not linked to it; search fades non-matches.
  const shownNodes = useMemo(() => nodes.map((n) => {
    const dim = neighbours ? !neighbours.has(n.id) : q ? !matches(n.data.node) : false
    const hit = !!q && matches(n.data.node)
    const isSel = n.id === selected
    return dim === n.data.dim && hit === n.data.hit && isSel === !!n.selected ? n : { ...n, selected: isSel, data: { ...n.data, dim, hit } }
  }), [nodes, neighbours, selected, q]) // eslint-disable-line react-hooks/exhaustive-deps

  const showLabels = show.labels
  const edges: GEdge[] = useMemo(() => {
    const pairKey = (e: GraphEdge) => (e.from < e.to ? `${e.from}|${e.to}` : `${e.to}|${e.from}`)
    const pairCount = new Map<string, number>()
    for (const e of visible.edges) pairCount.set(pairKey(e), (pairCount.get(pairKey(e)) ?? 0) + 1)
    const seen = new Map<string, number>()
    return visible.edges.map((e) => {
    const k = pairKey(e), i = seen.get(k) ?? 0
    seen.set(k, i + 1)
    const offset = (i - ((pairCount.get(k) ?? 1) - 1) / 2) * 28
    const dim = neighbours ? !(e.from === lit || e.to === lit) : false
    const color = e.explicit ? 'var(--link)' : 'var(--muted)'
    return {
      id: e.key, source: e.from, target: e.to, type: 'link', selectable: false, zIndex: 0,
      data: { edge: e, dim, showLabel: showLabels, offset },
      markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16, color: color },
      style: { stroke: color, strokeWidth: e.explicit ? 1.6 : 1.2, strokeDasharray: e.explicit ? undefined : '5 4', opacity: dim ? 0.12 : 1 },
    }
    })
  }, [visible.edges, neighbours, lit, showLabels])

  const byKey = useMemo(() => new Map((graph?.nodes ?? []).map((n) => [n.key, n])), [graph])
  const sel = selected ? byKey.get(selected) : undefined
  const tip = hovered ? byKey.get(hovered) : undefined
  const open = useCallback((n: GraphNode | undefined) => { if (n?.path) app.openPath(n.path); else if (n) app.toast(`"${n.title}" does not exist. Fix or remove the link that points to it.`, 'error') }, [app])
  const focusOn = (n: GraphNode, depth = focus?.depth ?? 1) => { if (!n.id && !n.path) return; positions.current.clear(); fitNext.current = true; setFocus({ ref: n.id ?? n.path!, depth }) }
  const clearFocus = () => { positions.current.clear(); fitNext.current = true; setFocus(null) }
  const relayout = () => { positions.current.clear(); fitNext.current = true; setGraph((g) => (g ? { ...g } : g)) }
  const select = (key: string | null) => {
    setSelected(key)
    if (key) { const p = positions.current.get(key); const n = rf.getNode(key); const at = n?.position ?? p; if (at) rf.setCenter(at.x + NODE_W / 2, at.y + NODE_H / 2, { zoom: Math.max(rf.getZoom(), OPEN_ZOOM), duration: 250 }) }
  }

  /** Short waits, so crossing the canvas does not make every card on the way flash, and going from card to card does not flicker. */
  const hover = (key: string | null) => {
    if (hoverTimer.current) clearTimeout(hoverTimer.current)
    hoverTimer.current = setTimeout(() => setHovered(key), 70)
  }
  /** From far away a click also zooms in. That waits until it can't be a double-click, because the card would move away under it. */
  const clickCard = (key: string) => {
    setSelected(key)
    if (clickTimer.current) clearTimeout(clickTimer.current)
    if (rf.getZoom() < READABLE) clickTimer.current = setTimeout(() => select(key), 300)
  }

  const found = q ? visible.nodes.filter(matches) : visible.nodes
  const nextMatch = (step: number) => {
    if (!q || !found.length) return
    const at = found.findIndex((n) => n.key === selected)
    select(found[at < 0 ? (step > 0 ? 0 : found.length - 1) : (at + step + found.length) % found.length].key)
  }

  const doExport = async (format: 'png' | 'svg') => {
    try {
      if (many) throw new Error('Too many items for one picture. Focus on one item first.')
      const bg = getComputedStyle(document.documentElement).getPropertyValue('--canvas').trim() || '#ffffff'
      wrapRef.current?.classList.remove('far') // the picture is drawn at full size, so with full cards
      const name = await exportDiagram(wrapRef.current, rf.getNodes(), format, focus ? `graph-${focus.ref}` : 'workspace-graph', false, bg)
      app.toast(`Exported ${name}`)
    } catch (e) { app.toast((e as Error).message, 'error') } finally { wrapRef.current?.classList.toggle('far', rf.getZoom() < READABLE) }
  }

  const counts = useMemo(() => {
    const c = { doc: 0, board: 0, erd: 0, missing: 0, unlinked: 0 }
    for (const n of graph?.nodes ?? []) { c[n.type]++; if (!n.degree && n.type !== 'missing') c.unlinked++ }
    return c
  }, [graph])
  const linkRows = (dir: 'out' | 'in') => (sel ? visible.edges.filter((e) => (dir === 'out' ? e.from : e.to) === sel.key) : [])
  const toggle = (k: keyof typeof show) => setShow((s) => ({ ...s, [k]: !s[k] }))

  return (
    <div className="graph-view">
      <div className="toolbar" role="toolbar" aria-label="Graph">
        {focus ? (
          <>
            <span className="chip" title="Only items within this many links of the focused item are shown">Focus: {byKey.get(graph?.focus ?? '')?.title ?? focus.ref}</span>
            <select aria-label="Focus depth" value={focus.depth} onChange={(e) => { fitNext.current = true; positions.current.clear(); setFocus({ ...focus, depth: Number(e.target.value) }) }}>
              {[1, 2, 3].map((d) => <option key={d} value={d}>{d} link{d > 1 ? 's' : ''} away</option>)}
            </select>
            <button className="btn secondary small" onClick={clearFocus}>Show all</button>
          </>
        ) : <span className="muted small">{counts.doc} docs · {counts.board} boards · {counts.erd} ERDs · {graph?.edges.length ?? 0} links{counts.missing ? ` · ${counts.missing} broken` : ''}</span>}
        <span className="sep" />
        {(['doc', 'board', 'erd'] as const).map((t) => (
          <label key={t} className="gfilter" style={{ ['--gcolor' as string]: fileIcon('', t).color }}><input type="checkbox" checked={show[t]} onChange={() => toggle(t)} />{t === 'doc' ? 'Docs' : t === 'board' ? 'Boards' : 'ERDs'}</label>
        ))}
        <label className="gfilter" title="[[id]] mentions, Markdown links and board cards (dashed)"><input type="checkbox" checked={show.implicit} onChange={() => toggle('implicit')} />Content references</label>
        <label className="gfilter" title={`${counts.unlinked} item(s) with no links`}><input type="checkbox" checked={show.unlinked} onChange={() => toggle('unlinked')} />Unlinked</label>
        <label className="gfilter"><input type="checkbox" checked={show.labels} onChange={() => toggle('labels')} />Labels</label>
        <span className="grow" />
        <input className="input" style={{ width: 180 }} placeholder="Find an item…" aria-label="Find an item" title="Enter jumps to the next match, Shift+Enter to the one before, Esc clears" value={query}
          onChange={(e) => { setQuery(e.target.value); setSelected(null) }}
          onKeyDown={(e) => { if (e.key === 'Enter') nextMatch(e.shiftKey ? -1 : 1); else if (e.key === 'Escape') { setQuery(''); setSelected(null) } }} />
        <button className="tb" title="Re-arrange automatically" aria-label="Re-arrange automatically" onClick={relayout}><Icon name="layout" /></button>
        <button className="tb" title="Fit to view" aria-label="Fit to view" onClick={() => rf.fitView({ ...FIT, duration: 200 })}><Icon name="fit" /></button>
        <select aria-label="Export" value="" onChange={(e) => { if (e.target.value) doExport(e.target.value as 'png' | 'svg') }}>
          <option value="">Export…</option><option value="png">PNG (download)</option><option value="svg">SVG (download)</option>
        </select>
      </div>
      {error && <div className="banner err">{error}</div>}
      <div className="canvas-wrap">
        <div className="canvas" ref={wrapRef}>
          {graph && !visible.nodes.length && <div className="empty" style={{ position: 'absolute', zIndex: 5 }}>Nothing to show. Create a document, board or ERD, or change the filters.</div>}
          <ReactFlow<GNode, GEdge>
            id={flowId}
            nodes={shownNodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
            onNodesChange={onNodesChange}
            onNodeDragStop={(_, n) => positions.current.set(n.id, n.position)}
            onNodeClick={(_, n) => clickCard(n.id)}
            onNodeDoubleClick={(_, n) => { if (clickTimer.current) clearTimeout(clickTimer.current); open(n.data.node) }}
            onNodeMouseEnter={(_, n) => hover(n.id)}
            onNodeMouseLeave={() => hover(null)}
            onPaneClick={() => setSelected(null)}
            nodesConnectable={false} deleteKeyCode={null} forceColorMode={app.theme} zIndexMode="manual"
            minZoom={many ? 0.25 : 0.05} onlyRenderVisibleElements={many} maxZoom={2.5} proOptions={PRO}
          >
            <Background gap={24} />
            <Controls showInteractive={false} fitViewOptions={FIT} />
            <Overview nodeColor={(n) => colorOf((n as GNode).data.node)} onClick={(_, p) => rf.setCenter(p.x, p.y, { zoom: rf.getZoom(), duration: 250 })} />
            <ZoomClass target={wrapRef} />
            {tip && <HoverTip node={tip} out={visible.edges.filter((e) => e.from === tip.key).length} into={visible.edges.filter((e) => e.to === tip.key).length} />}
          </ReactFlow>
        </div>
        <aside className="inspector" aria-label="Graph details">
          {sel ? (
            <div>
              <h4>{TYPE_LABEL[sel.type]}<button className="icon-btn" aria-label="Clear selection" title="Clear selection" onClick={() => setSelected(null)}><Icon name="close" /></button></h4>
              <div className="f"><b>{sel.title}</b></div>
              <div className="f muted small mono">{sel.id ?? 'no id'}{sel.path ? ` · ${sel.path}` : ''}</div>
              {sel.status && <div className="f"><span className={`chip st-${sel.status}`}>{sel.status}</span></div>}
              {sel.missing && <div className="hint sev-error">Nothing in the workspace has this id or path. The links below point to it.</div>}
              <div className="actions">
                {!sel.missing && <button className="btn small" onClick={() => open(sel)}>Open</button>}
                {!sel.missing && <button className="btn secondary small" onClick={() => focusOn(sel)} title="Show only items near this one">Focus here</button>}
              </div>
              {(['out', 'in'] as const).map((dir) => {
                const rows = linkRows(dir)
                return (
                  <div key={dir}>
                    <h4 style={{ marginTop: 12 }}>{dir === 'out' ? 'Links to' : 'Linked from'} ({rows.length})</h4>
                    {rows.map((e) => {
                      const other = byKey.get(dir === 'out' ? e.to : e.from)
                      return (
                        <button key={e.key} className="glink" onClick={() => other && select(other.key)} onMouseEnter={() => other && hover(other.key)} onMouseLeave={() => hover(null)} onDoubleClick={() => open(other)} title={e.explicit ? `Typed link ${e.linkId ?? ''} in links.json${e.note ? `: ${e.note}` : ''}` : `Found in content: ${e.via?.join(', ')}`}>
                          <span className={`chip${e.explicit ? '' : ' implicit'}`}>{e.type}</span>
                          <span className={other?.missing ? 'sev-error' : ''}>{other?.title ?? '?'}</span>
                        </button>
                      )
                    })}
                  </div>
                )
              })}
            </div>
          ) : (
            <div>
              <h4>{q ? `Found (${found.length} of ${visible.nodes.length})` : `Items (${visible.nodes.length})`}</h4>
              <div className="hint">Point at a card to see what it links to. Click it to keep that, double-click to open it. Solid arrows are typed links; dashed arrows are references found in content; red cards are broken links.</div>
              {found.map((n) => (
                <button key={n.key} className="glink" title={n.path ?? undefined} onClick={() => select(n.key)} onDoubleClick={() => open(n)} onMouseEnter={() => hover(n.key)} onMouseLeave={() => hover(null)}>
                  <span className="gdot" style={{ background: colorOf(n) }} />
                  <span className={n.missing ? 'sev-error' : ''}>{n.title}</span>
                  <span className="muted small" style={{ marginLeft: 'auto' }}>{n.degree}</span>
                </button>
              ))}
            </div>
          )}
        </aside>
      </div>
    </div>
  )
}
