/**
 * Entity-relationship diagram editor for *.erd.json files.
 *
 * The file stores meaning (entities, fields, keys, relationships with
 * cardinality on both ends) plus each entity's x/y position; see
 * desktop/core/src/schemas.json "erd". Edges on the canvas are derived from
 * relationships, so moving an entity never changes the model. Their way around
 * the tables (erdRoute.mjs) and the size of a table (erdLayout.mjs) are worked
 * out here every time and not stored.
 *
 * Canvas: drag from a field's side dot to another entity's field to create a
 * many-to-one relationship (the source field becomes a foreign key). Ends are
 * drawn in crow's-foot notation: bar = one, fork = many, circle = optional.
 * The inspector edits entities, fields, indexes and relationships. Import MySQL
 * (erdImport.mjs) adds tables from pasted SQL. Exports: MySQL DDL
 * (src/editors/erdSql.mjs),
 * Mermaid erDiagram, PNG/SVG. Problems (dangling keys, duplicate names) come
 * from the service's validation and are listed in the inspector.
 *
 * The keys and the right-click menus are in canvasInput.tsx; `menuFor` below
 * says what each menu offers. Copied tables are JSON text (erdClipboard.mjs), so
 * they can go to another ERD. Pasting CREATE TABLE code opens the import.
 */
import { createContext, memo, useCallback, useContext, useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  ReactFlow, ReactFlowProvider, Background, Controls, Handle, Position, ConnectionMode,
  useNodesState, useReactFlow, type Node, type Edge, type NodeProps, type EdgeProps, type Connection, type NodeChangeset,
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { api } from '../api'
import { useApp, type Tab } from '../state'
import { useItem } from '../useItem'
import { relativeLink } from '../markdown'
import { CannotEdit, ConflictBanner, DeletedBanner } from './Conflict'
import { FIT, Overview, useUndo, useDebounced, exportDiagram, download } from './flowShared'
import { Icon } from '../icons'
import { erdToMysql, indexName } from './erdSql.mjs'
import { footText, layoutErd, placesOf, tableSize } from './erdLayout.mjs'
import { routeErd, type Route } from './erdRoute.mjs'
import type { ErdImport } from './erdImport.mjs'
import { ImportSqlDialog, count } from '../shell/ImportSql'
import { useCanvasInput, type Point, type Shared, type Spot } from './canvasInput'
import { copyEntities, parseClipboard, pasteEntities, type ErdClipboard } from './erdClipboard.mjs'
import type { MenuItem } from '../shell/Menu'

type Field = { id: string; name: string; type?: string; nullable?: boolean; pk?: boolean; unique?: boolean; default?: string; references?: { entity: string; field?: string }; note?: string; [k: string]: unknown }
type Index = { id: string; name?: string; fields: string[]; unique?: boolean; type?: 'index' | 'fulltext'; note?: string; [k: string]: unknown }
type Entity = { id: string; name: string; description?: string; x?: number; y?: number; color?: string; fields: Field[]; indexes?: Index[]; [k: string]: unknown }
type End = { entity: string; field?: string; cardinality: 'one' | 'many'; optional?: boolean }
type Rel = { id: string; name?: string; note?: string; from: End; to: End; [k: string]: unknown }
type ErdMeta = { formatVersion: number; id: string; type: 'erd'; title: string; description?: string; status?: string; [k: string]: unknown }
type Erd = ErdMeta & { entities: Entity[]; relationships: Rel[] }
type ENode = Node<{ raw: Entity; selField?: string }, 'entity'>
type REdge = Edge<{ rel: Rel; route: Route }, 'rel'>

const TYPES = ['bigint unsigned', 'bigint', 'int', 'smallint', 'tinyint(1)', 'varchar(255)', 'char(36)', 'text', 'longtext', 'boolean', 'date', 'datetime', 'timestamp', 'decimal(10,2)', 'float', 'json', 'uuid', 'enum(...)', 'blob']
const SNAP: [number, number] = [10, 10]
/** How far a duplicate, and each repeated paste, moves away from the original. */
const PASTE_STEP = 30
const COLORS: [string, string][] = [['', 'Default'], ['#3794ff', 'Blue'], ['#89d185', 'Green'], ['#cca700', 'Yellow'], ['#f14c4c', 'Red'], ['#b180d7', 'Purple'], ['#4ec9b0', 'Teal']]
const PRO = { hideAttribution: true }

const newId = (p: string) => `${p}-${Math.random().toString(36).slice(2, 10)}`

export function ErdEditor(props: { tab: Tab; active: boolean }) {
  return <ReactFlowProvider><ErdInner {...props} /></ReactFlowProvider>
}

const ErdCtx = createContext<{ selectField: (entity: string, field: string) => void }>(null as never)

function ErdInner({ tab, active }: { tab: Tab; active: boolean }) {
  // Arrowheads and the dotted ground are found by an id with this in it. Shared with a diagram in a hidden tab, they would vanish.
  const flowId = useId()
  const app = useApp()
  const rf = useReactFlow<ENode, REdge>()
  const dirtyRef = useRef(false)
  const { item, incoming, deleted, version, save, recreate, acceptIncoming, keepMine, error } = useItem(tab.path, () => dirtyRef.current)
  const [nodes, setNodes, onNodesChangeBase] = useNodesState<ENode>([])
  const [rels, setRels] = useState<Rel[]>([])
  const [meta, setMeta] = useState<ErdMeta>({} as ErdMeta)
  const [sel, setSel] = useState<{ entity?: string; field?: string; rel?: string }>({})
  const [hovered, setHovered] = useState<string>()
  /** The import dialog is open, with this code in it. */
  const [importing, setImporting] = useState<string | null>(null)
  const [changes, setChanges] = useState(0)
  const lastSnap = useRef<Erd | null>(null)
  const undo = useUndo<Erd>()
  const wrapRef = useRef<HTMLDivElement>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  // Which clipboard text was pasted last and how many times, for the paste offset.
  const pasteCount = useRef<{ text: string; n: number }>({ text: '', n: 0 })
  const fitted = useRef(false)

  const entities = useMemo(() => nodes.map((n) => n.data.raw), [nodes])
  const placed = useMemo(() => nodes.map((n) => ({ ...n.data.raw, ...n.position })), [nodes])
  const entById = useMemo(() => new Map(entities.map((e) => [e.id, e])), [entities])

  const toData = useCallback((): Erd => ({
    ...meta,
    entities: nodes.map((n) => ({ ...n.data.raw, x: Math.round(n.position.x), y: Math.round(n.position.y) })),
    relationships: rels,
  } as Erd), [meta, nodes, rels])

  const applyData = useCallback((d: Erd) => {
    const { entities: es = [], relationships = [], ...rest } = d
    setMeta(rest as ErdMeta)
    const at = placesOf(es, relationships)
    setNodes(es.map((e) => ({ id: e.id, type: 'entity', position: at.get(e.id)!, data: { raw: e } })))
    setRels(relationships)
  }, [setNodes])

  useEffect(() => {
    if (!item?.data) return
    applyData(item.data as Erd)
    lastSnap.current = item.data as Erd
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

  const restore = (d: Erd | null) => { if (!d) return; applyData(d); lastSnap.current = d; dirtyRef.current = true; app.setDirty(tab.uid, true); saver.schedule() }

  const onNodesChange = useCallback((changes: NodeChangeset<ENode>) => {
    const removed = changes.toArray().filter((c) => c.type === 'remove').map((c) => (c as { id: string }).id)
    onNodesChangeBase(changes)
    if (removed.length) setRels((rs) => rs.filter((r) => !removed.includes(r.from.entity) && !removed.includes(r.to.entity)))
    if (changes.toArray().some((c) => (c.type === 'position' && !c.dragging && c.position) || c.type === 'remove')) commit()
  }, [onNodesChangeBase, commit])

  const updateEntity = useCallback((id: string, fn: (e: Entity) => Entity) => {
    setNodes((ns) => ns.map((n) => (n.id === id ? { ...n, data: { ...n.data, raw: fn(n.data.raw) } } : n)))
    commit()
  }, [setNodes, commit])
  const updateRel = useCallback((id: string, fn: (r: Rel) => Rel) => { setRels((rs) => rs.map((r) => (r.id === id ? fn(r) : r))); commit() }, [commit])

  /** Add an empty table, with its corner at a point of the canvas, or near the top of what is in view. */
  const addEntity = (at?: Point) => {
    const c = at ?? rf.screenToFlowPosition({ x: (wrapRef.current?.getBoundingClientRect().left ?? 0) + (wrapRef.current?.clientWidth ?? 600) / 2, y: (wrapRef.current?.getBoundingClientRect().top ?? 0) + 120 })
    let n = 1
    while (entities.some((e) => e.name === `table_${n}`)) n++
    const e: Entity = { id: newId('ent'), name: `table_${n}`, fields: [{ id: newId('f'), name: 'id', type: 'bigint unsigned', pk: true, nullable: false }] }
    setNodes((ns) => [...ns.map((x) => ({ ...x, selected: false })), { id: e.id, type: 'entity', position: { x: Math.round(at ? c.x : c.x - 105), y: Math.round(c.y) }, data: { raw: e }, selected: true }])
    setSel({ entity: e.id })
    commit()
  }

  /** Dragging between field dots creates a many-to-one relationship and marks the source field as a foreign key. */
  const onConnect = useCallback((c: Connection) => {
    if (!c.source || !c.target) return
    const fieldOf = (h?: string | null) => (h && !h.startsWith('h-') ? h.replace(/-(l|r)$/, '') : undefined)
    const fromField = fieldOf(c.sourceHandle), toField = fieldOf(c.targetHandle)
    const target = entById.get(c.target)
    const toPk = toField ?? target?.fields.find((f) => f.pk)?.id
    const rel: Rel = { id: newId('rel'), from: { entity: c.source, ...(fromField ? { field: fromField } : {}), cardinality: 'many' }, to: { entity: c.target, ...(toPk ? { field: toPk } : {}), cardinality: 'one' } }
    setRels((rs) => [...rs, rel])
    if (fromField) updateEntity(c.source, (e) => ({ ...e, fields: e.fields.map((f) => (f.id === fromField && !f.references ? { ...f, references: { entity: c.target!, ...(toPk ? { field: toPk } : {}) } } : f)) }))
    setSel({ rel: rel.id })
    commit()
  }, [entById, updateEntity, commit])

  const boxes = useMemo(() => new Map(nodes.map((n) => [n.id, { ...n.position, ...tableSize(n.data.raw) }])), [nodes])
  const routes = useMemo(() => routeErd(entities, rels, boxes), [entities, rels, boxes])
  const edges: REdge[] = useMemo(() => rels.filter((r) => routes.has(r.id)).map((r) => {
    const route = routes.get(r.id)!
    const near = [hovered, sel.entity].some((id) => id && (r.from.entity === id || r.to.entity === id))
    const handle = (end: End, side: number) => `${end.field && entById.get(end.entity)?.fields.some((f) => f.id === end.field) ? end.field : 'h'}-${side > 0 ? 'r' : 'l'}`
    return {
      id: r.id, type: 'rel', source: r.from.entity, target: r.to.entity,
      sourceHandle: handle(r.from, route.from.side), targetHandle: handle(r.to, route.to.side),
      selected: sel.rel === r.id, className: near ? 'near' : undefined, zIndex: near ? 1 : 0, data: { rel: r, route },
    }
  }), [rels, routes, entById, sel.rel, sel.entity, hovered])

  const deleteRel = (id: string) => { setRels((rs) => rs.filter((r) => r.id !== id)); setSel({}); commit() }

  /** Replace a many-to-many relationship by a join entity with two foreign keys. */
  const makeJoin = (r: Rel) => {
    const a = entById.get(r.from.entity), b = entById.get(r.to.entity)
    if (!a || !b) return
    const pkA = a.fields.find((f) => f.pk), pkB = b.fields.find((f) => f.pk)
    const fa: Field = { id: newId('f'), name: `${a.name.replace(/s$/, '')}_id`, type: pkA?.type || 'bigint unsigned', pk: true, nullable: false, references: { entity: a.id, ...(pkA ? { field: pkA.id } : {}) } }
    const fb: Field = { id: newId('f'), name: `${b.name.replace(/s$/, '')}_id`, type: pkB?.type || 'bigint unsigned', pk: true, nullable: false, references: { entity: b.id, ...(pkB ? { field: pkB.id } : {}) } }
    const j: Entity = { id: newId('ent'), name: [a.name, b.name].sort().map((s) => s.replace(/s$/, '')).join('_') + 's', fields: [fa, fb] }
    const na = nodes.find((n) => n.id === a.id)!, nb = nodes.find((n) => n.id === b.id)!
    setNodes((ns) => [...ns, { id: j.id, type: 'entity', position: { x: Math.round((na.position.x + nb.position.x) / 2), y: Math.round(Math.max(na.position.y, nb.position.y) + 220) }, data: { raw: j } }])
    setRels((rs) => [...rs.filter((x) => x.id !== r.id),
      { id: newId('rel'), from: { entity: j.id, field: fa.id, cardinality: 'many' }, to: { entity: a.id, ...(pkA ? { field: pkA.id } : {}), cardinality: 'one' } },
      { id: newId('rel'), from: { entity: j.id, field: fb.id, cardinality: 'many' }, to: { entity: b.id, ...(pkB ? { field: pkB.id } : {}), cardinality: 'one' } }])
    setSel({ entity: j.id })
    commit()
  }

  const autoLayout = () => {
    const positions = layoutErd(entities, rels)
    setNodes((ns) => ns.map((n) => ({ ...n, position: positions.get(n.id) ?? n.position })))
    commit()
    setTimeout(() => rf.fitView({ ...FIT, duration: 300 }), 50)
  }

  /** Add tables read from MySQL code below the ones already here. One step for undo. */
  const addImported = (d: ErdImport) => {
    setNodes((ns) => [...ns.map((n) => ({ ...n, selected: false })), ...d.entities.map((e): ENode => ({ id: e.id, type: 'entity', position: { x: e.x, y: e.y }, data: { raw: e }, selected: true }))])
    setRels((rs) => [...rs, ...d.relationships])
    setImporting(null)
    commit()
    app.toast(`Added ${count(d.entities.length, 'table')}. Undo reverses it.`, 'info')
    setTimeout(() => rf.fitView({ ...FIT, duration: 300 }), 80)
  }

  const sql = () => erdToMysql({ entities }, tab.path)

  const mermaid = () => {
    const name = (id: string) => (entById.get(id)?.name ?? id).replace(/[^\w-]/g, '_')
    const L = { one: ['||', '|o'], many: ['}|', '}o'] }, R = { one: ['||', 'o|'], many: ['|{', 'o{'] }
    const lines = ['erDiagram']
    for (const r of rels) lines.push(`  ${name(r.from.entity)} ${L[r.from.cardinality][r.from.optional ? 1 : 0]}--${R[r.to.cardinality][r.to.optional ? 1 : 0]} ${name(r.to.entity)} : ${JSON.stringify(r.name || 'relates')}`)
    for (const e of entities) {
      lines.push(`  ${name(e.id)} {`)
      for (const f of e.fields) lines.push(`    ${(f.type || 'string').replace(/[^\w]/g, '_')} ${f.name.replace(/[^\w-]/g, '_')}${f.pk ? ' PK' : f.references ? ' FK' : f.unique ? ' UK' : ''}`)
      lines.push('  }')
    }
    return lines.join('\n')
  }

  const doExport = async (kind: string) => {
    const base = tab.path.split('/').pop()!.replace(/\.erd\.json$/, ''), home = app.status.workspace?.home ?? ''
    try {
      if (kind === 'sql') { download(`${base}.sql`, sql()); return }
      if (kind === 'mermaid') { await navigator.clipboard?.writeText('```mermaid\n' + mermaid() + '\n```\n').catch(() => {}); app.toast('Mermaid erDiagram copied to the clipboard.', 'info'); return }
      if (kind === 'mermaid-doc') {
        const created = await api.create({ type: 'doc', title: `${meta.title} (ERD)`, content: `# ${meta.title} (ERD)\n\nGenerated from [${tab.path}](${relativeLink(`${home}docs/x.md`, tab.path)}).\n\n\`\`\`mermaid\n${mermaid()}\n\`\`\`\n\n\`\`\`sql\n${sql()}\`\`\`\n` })
        app.openPath(created.path)
        return
      }
      const [format, where] = kind.split(':')
      const bg = getComputedStyle(document.documentElement).getPropertyValue('--canvas').trim() || '#fff'
      const out = await exportDiagram(wrapRef.current, nodes, format as 'png', base, where === 'assets' ? `${home}assets/` : null, bg)
      app.toast(where === 'assets' ? `Saved ${out}` : `Downloaded ${out}`, 'info')
    } catch (e) { app.toast(`Export failed: ${(e as Error).message}`, 'error') }
  }

  // ---- keyboard, clipboard and right click (canvasInput.tsx)
  /** Selected tables. The inspector can show one that was chosen from a list and is not selected on the canvas. */
  const selected = nodes.filter((n) => n.selected).map((n) => n.id)
  const chosen = selected.length ? selected : sel.entity && entById.has(sel.entity) ? [sel.entity] : []
  /** Select these tables, or one relationship, on the canvas and in the inspector. */
  const pick = (ids: string[], rel?: string) => {
    setNodes((ns) => ns.map((n) => (!!n.selected === ids.includes(n.id) ? n : { ...n, selected: ids.includes(n.id) })))
    setSel(rel ? { rel } : ids.length === 1 ? { entity: ids[0] } : {})
  }
  const addCopies = (clip: ErdClipboard<Entity, Rel>, offset: Point) => {
    const added = pasteEntities(clip, toData(), { offset, newId })
    setNodes((ns) => [...ns.map((n) => ({ ...n, selected: false })), ...added.entities.map((e): ENode => ({ id: e.id, type: 'entity', position: { x: e.x ?? 0, y: e.y ?? 0 }, data: { raw: e }, selected: true }))])
    setRels((rs) => [...rs, ...added.relationships])
    setSel(added.entities.length === 1 ? { entity: added.entities[0].id } : {})
    commit()
    return added
  }
  const copy = (cut: boolean) => {
    const clip = copyEntities(toData(), chosen)
    if (!clip) return null
    const text = JSON.stringify(clip, null, 2)
    // After a cut the first paste lands in place; after a copy it is offset.
    pasteCount.current = { text, n: cut ? -1 : 0 }
    return { text, what: count(clip.entities.length, 'table') }
  }
  const paste = (text: string, at?: Point) => {
    const clip = parseClipboard(text) as ErdClipboard<Entity, Rel> | null
    if (!clip) {
      if (/\bcreate\s+(temporary\s+)?table\b/i.test(text)) setImporting(text)
      else app.toast('Only tables copied from an ERD, or CREATE TABLE code, can be pasted here.', 'info')
      return
    }
    const x = Math.min(...clip.entities.map((e) => e.x ?? 0)), y = Math.min(...clip.entities.map((e) => e.y ?? 0))
    let offset: Point
    if (!at && clip.source && clip.source === meta.id) {
      const n = pasteCount.current.text === text ? pasteCount.current.n + 1 : 1
      pasteCount.current = { text, n }
      offset = { x: PASTE_STEP * n, y: PASTE_STEP * n }
    } else {
      // At the mouse, or from another ERD: near the top left of the current view.
      const box = wrapRef.current!.getBoundingClientRect()
      const to = rf.screenToFlowPosition(at ?? { x: box.left + 60, y: box.top + 60 })
      offset = { x: to.x - x, y: to.y - y }
    }
    const added = addCopies(clip, offset)
    app.toast(`Pasted ${count(added.entities.length, 'table')}.${added.dropped ? ` Left out ${count(added.dropped, 'foreign key')} to tables that are not here; the columns are kept.` : ''}`, 'info')
  }
  const duplicate = () => {
    const clip = copyEntities(toData(), chosen)
    if (clip) addCopies(clip, { x: PASTE_STEP, y: PASTE_STEP })
  }
  const remove = () => {
    if (chosen.length) { void rf.deleteElements({ nodes: chosen.map((id) => ({ id })) }); setSel({}) }
    else if (sel.rel) deleteRel(sel.rel)
  }
  const selectAll = () => pick(nodes.map((n) => n.id))
  /** Go to the first field of the inspector (the name), once it shows what is selected. */
  const toInspector = () => setTimeout(() => { const f = rootRef.current?.querySelector<HTMLInputElement>('.inspector input'); f?.focus(); f?.select() }, 0)
  const addField = (id: string) => {
    const f: Field = { id: newId('f'), name: `field_${(entById.get(id)?.fields.length ?? 0) + 1}`, type: 'varchar(255)', nullable: true }
    updateEntity(id, (e) => ({ ...e, fields: [...e.fields, f] }))
    setSel({ entity: id, field: f.id })
  }
  const fit = () => { void rf.fitView({ ...FIT, duration: 300 }) }

  const menuFor = (spot: Spot, items: Shared): MenuItem[] => {
    const rel = spot.edge ? rels.find((r) => r.id === sel.rel) : undefined
    if (rel) {
      return [
        { label: 'Edit relationship', hint: 'F2', icon: 'pen', run: toInspector },
        ...(rel.from.cardinality === 'many' && rel.to.cardinality === 'many' ? [{ label: 'Create join table', icon: 'table', run: () => makeJoin(rel) }] : []),
        'sep', items.remove,
      ]
    }
    if ((spot.node || spot.selection) && chosen.length) {
      const one = chosen.length === 1 ? chosen[0] : null
      const paint = (color: string) => { setNodes((ns) => ns.map((n) => (chosen.includes(n.id) ? { ...n, data: { ...n.data, raw: { ...n.data.raw, color: color || undefined } } } : n))); commit() }
      return [
        ...(one ? [{ label: 'Add field', icon: 'plus', run: () => addField(one) }, items.rename, 'sep'] as MenuItem[] : []),
        items.cut, items.copy, items.duplicate,
        'sep',
        { label: 'Colour', icon: 'dot', items: COLORS.map(([c, label]) => ({ label, icon: 'dot', color: c || undefined, run: () => paint(c) })) },
        'sep', items.remove,
      ]
    }
    return [
      { label: 'Add table', icon: 'plus', run: () => addEntity(rf.screenToFlowPosition(spot.screen)) },
      { label: 'Import MySQL…', icon: 'database', run: () => setImporting('') },
      'sep',
      { label: 'Undo', hint: 'Ctrl+Z', icon: 'undo', disabled: !undo.canUndo(), run: () => restore(undo.undo(toData())) },
      { label: 'Redo', hint: 'Ctrl+Shift+Z', icon: 'redo', disabled: !undo.canRedo(), run: () => restore(undo.redo(toData())) },
      items.paste(spot.screen), items.selectAll,
      'sep',
      { label: 'Arrange tables', icon: 'layout', disabled: !nodes.length, run: autoLayout },
      items.fit,
      { label: 'Export', icon: 'download', disabled: !nodes.length, items: [
        { label: 'SQL (MySQL)', icon: 'database', run: () => doExport('sql') }, { label: 'PNG picture', icon: 'image', run: () => doExport('png:download') },
        { label: 'SVG picture', icon: 'image', run: () => doExport('svg:download') }, { label: 'Copy as Mermaid', icon: 'code', run: () => doExport('mermaid') }] },
    ]
  }

  const input = useCanvasInput(rootRef, active, {
    copy, paste, remove, duplicate, selectAll, fit,
    undo: () => restore(undo.undo(toData())),
    redo: () => restore(undo.redo(toData())),
    clear: () => pick([]),
    rename: () => { if (chosen.length === 1) { pick(chosen); toInspector() } else if (!chosen.length && sel.rel) toInspector() },
    nudge: (dx, dy) => {
      if (!chosen.length) return
      setNodes((ns) => ns.map((n) => (chosen.includes(n.id) ? { ...n, position: { x: n.position.x + dx * SNAP[0], y: n.position.y + dy * SNAP[1] } } : n)))
      commit()
    },
    menu: menuFor,
    pick: ({ node, edge, selection }) => { if (!selection && !(node && chosen.includes(node))) pick(node ? [node] : [], node ? undefined : edge) },
  })

  // One table selected in any way, such as by dragging it, is the one the inspector shows.
  const onSelectionChange = useCallback(({ nodes: ns }: { nodes: ENode[] }) => { if (ns.length === 1) setSel((s) => (s.entity === ns[0].id ? s : { entity: ns[0].id })) }, [])
  const onNodeClick = useCallback((_e: unknown, n: ENode) => setSel((s) => (s.entity === n.id ? s : { entity: n.id })), [])
  const onEdgeClick = useCallback((_e: unknown, ed: REdge) => setSel((s) => (s.rel === ed.id ? s : { rel: ed.id })), [])
  const onNodeMouseEnter = useCallback((_e: unknown, n: ENode) => setHovered(n.id), [])
  const onNodeMouseLeave = useCallback(() => setHovered(undefined), [])
  const onPaneClick = useCallback(() => setSel((s) => (s.entity || s.rel ? {} : s)), [])
  const nodeTypes = useMemo(() => ({ entity: EntityNode }), [])
  const edgeTypes = useMemo(() => ({ rel: RelEdge }), [])
  const ctx = useMemo(() => ({ selectField: (entity: string, field: string) => setSel({ entity, field }) }), [])
  const selEntity = sel.entity ? entById.get(sel.entity) : undefined
  const selRel = sel.rel ? rels.find((r) => r.id === sel.rel) : undefined

  // Highlight the field chosen in the inspector on the canvas.
  useEffect(() => { setNodes((ns) => ns.map((n) => (n.data.selField !== (n.id === sel.entity ? sel.field : undefined) ? { ...n, data: { ...n.data, selField: n.id === sel.entity ? sel.field : undefined } } : n))) }, [sel.entity, sel.field, setNodes])

  if (error && !item) return <div className="empty">Could not open {tab.path}: {error}</div>
  if (!item) return <div className="empty">Loading…</div>
  if (item.binary) return <CannotEdit size={item.size} />

  return (
    <ErdCtx.Provider value={ctx}>
      <div className="board-root" ref={rootRef} tabIndex={-1} onContextMenu={input.onContextMenu}>
        {deleted && <DeletedBanner onRecreate={() => { const saving = lastSnap.current; recreate(JSON.stringify(toData(), null, 2) + '\n').then(() => { if (lastSnap.current === saving) { dirtyRef.current = false; app.setDirty(tab.uid, false) } }).catch((e) => app.toast(`Save failed: ${e.message}`, 'error')) }} />}
        {incoming && <ConflictBanner mine={JSON.stringify(toData(), null, 2)} theirs={JSON.stringify(incoming.data, null, 2)} onTheirs={acceptIncoming} onMine={() => { keepMine(); saver.schedule() }} />}
        {item.errors.length > 0 && <div className="banner err">This ERD file has errors: {item.errors.join('; ')}</div>}
        <div className="toolbar">
          <button className="tb" title="Undo (Ctrl+Z)" onClick={() => restore(undo.undo(toData()))}><Icon name="undo" /></button>
          <button className="tb" title="Redo (Ctrl+Shift+Z)" onClick={() => restore(undo.redo(toData()))}><Icon name="redo" /></button>
          <span className="sep" />
          <button className="tb" onClick={() => addEntity()} title="Add entity"><Icon name="plus" /> Entity</button>
          <button className="tb" onClick={autoLayout} title="Arrange entities by their references"><Icon name="layout" /> Arrange</button>
          <button className="tb" onClick={() => setImporting('')} title="Add tables from MySQL code"><Icon name="database" /> Import MySQL</button>
          <span className="grow" />
          <span className="muted small">{entities.length} entities · {rels.length} relationships · {dirtyRef.current ? 'Saving…' : 'Saved'}</span>
          <select aria-label="Export" value="" onChange={(e) => e.target.value && doExport(e.target.value)}>
            <option value="">Export…</option>
            <option value="sql">SQL DDL (MySQL)</option>
            <option value="mermaid">Copy as Mermaid</option>
            <option value="mermaid-doc">New document with Mermaid + SQL</option>
            <option value="png:download">PNG (download)</option><option value="svg:download">SVG (download)</option>
            <option value="png:assets">PNG into assets/</option>
          </select>
        </div>
        <div className="canvas-wrap">
          <div className="canvas" ref={wrapRef}>
            <ReactFlow<ENode, REdge>
              id={flowId}
              nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes}
              onNodesChange={onNodesChange} onConnect={onConnect}
              onNodeMouseEnter={onNodeMouseEnter} onNodeMouseLeave={onNodeMouseLeave}
              onNodeClick={onNodeClick} onEdgeClick={onEdgeClick} onPaneClick={onPaneClick} onSelectionChange={onSelectionChange}
              connectionMode={ConnectionMode.Loose} deleteKeyCode={null}
              forceColorMode={app.theme} minZoom={0.1} maxZoom={2.5} snapToGrid snapGrid={SNAP}
              proOptions={PRO}
            >
              <Background gap={20} />
              <Controls fitViewOptions={FIT} />
              <Overview />
            </ReactFlow>
          </div>
          <aside className="inspector" aria-label="Inspector">
            {selected.length > 1 ? <div><h4>{selected.length} tables selected</h4><div className="hint">Ctrl+C copies them with their relationships; paste with Ctrl+V here or in another ERD.</div><div className="actions"><button className="btn secondary small" onClick={duplicate}>Duplicate</button><button className="btn danger small" onClick={remove}>Delete</button></div></div>
              : selEntity ? <EntityInspector key={selEntity.id} e={selEntity} all={entities} selField={sel.field} onSelField={(f) => setSel({ entity: selEntity.id, field: f })} update={(fn) => updateEntity(selEntity.id, fn)}
                onAddRel={(rel) => { setRels((rs) => (rs.some((r) => r.from.entity === rel.from.entity && r.from.field === rel.from.field) ? rs : [...rs, rel])); commit() }}
                onDelete={() => { rf.deleteElements({ nodes: [{ id: selEntity.id }] }); setSel({}) }} />
              : selRel ? <RelInspector r={selRel} all={entities} update={(fn) => updateRel(selRel.id, fn)} onDelete={() => deleteRel(selRel.id)} onJoin={() => makeJoin(selRel)} />
              : (
                <div>
                  <h4>Model</h4>
                  <div className="f"><label>Title</label><input className="input" value={meta.title ?? ''} onChange={(e) => setMeta((m) => ({ ...m, title: e.target.value }))} onBlur={commit} /></div>
                  <div className="f"><label>Status</label><select className="input" value={meta.status ?? ''} onChange={(e) => { setMeta((m) => ({ ...m, status: e.target.value || undefined })); commit() }}>{['', 'draft', 'proposed', 'approved', 'implemented', 'outdated', 'archived'].map((s) => <option key={s} value={s}>{s || '—'}</option>)}</select></div>
                  <div className="f"><label>Description</label><textarea className="input" rows={3} value={meta.description ?? ''} onChange={(e) => setMeta((m) => ({ ...m, description: e.target.value }))} onBlur={commit} /></div>
                  <div className="actions"><button className="btn small" onClick={() => addEntity()}>Add entity</button></div>
                  <div className="hint">Select an entity to edit its fields. Drag from a field's side dot to a field of another entity to create a foreign key (many → one). Click a relationship line to set cardinality. Copy, cut and paste: Ctrl+C, Ctrl+X, Ctrl+V (works between ERDs). Right-click the canvas, a table or a line for everything else.</div>
                  <h4>Entities</h4>
                  <div className="problems-list">{entities.map((e) => <div key={e.id} onClick={() => { pick([e.id]); const n = nodes.find((x) => x.id === e.id); if (n) rf.setCenter(n.position.x + 110, n.position.y + 60, { duration: 300, zoom: 1 }) }}><Icon name="entity" />{e.name}<span className="muted" style={{ marginLeft: 'auto' }}>{e.fields.length}</span></div>)}</div>
                </div>
              )}
            {item.problems.length > 0 && <><h4 style={{ marginTop: 12 }}>Problems ({item.problems.length})</h4><div className="problems-list">{item.problems.map((p, i) => <div key={i} className={`sev-${p.severity}`} onClick={() => { if (p.target && entById.has(p.target)) pick([p.target]); else if (p.target) pick([], p.target) }}><Icon name={p.severity} /><span style={{ color: 'var(--text)' }}>{p.message}</span></div>)}</div></>}
          </aside>
        </div>
      </div>
      {input.menu}
      {importing !== null && <ImportSqlDialog start={importing} existing={placed} onImport={addImported} onClose={() => setImporting(null)} />}
    </ErdCtx.Provider>
  )
}

const EntityNode = memo(function EntityNode({ data, id }: NodeProps<ENode>) {
  const ctx = useContext(ErdCtx)
  const e = data.raw, { w, foot, lines } = tableSize(e)
  const head = e.color ? { background: `color-mix(in srgb, ${e.color} 30%, var(--node))` } : undefined
  return (
    <div className="ent" style={{ width: w, borderColor: e.color }}>
      <div className={`ehead${head ? ' tinted' : ''}`} style={head}>
        <span className="t" title={e.name}>{e.name}</span><span className="cnt">{e.fields.length}</span>
        <Handle id="h-l" type="source" position={Position.Left} />
        <Handle id="h-r" type="source" position={Position.Right} />
      </div>
      {e.fields.map((f) => (
        <div key={f.id} className={`frow${data.selField === f.id ? ' sel' : ''}`} onClick={() => ctx.selectField(id, f.id)}>
          <span className={`key${f.references && !f.pk ? ' fk' : ''}`}>{f.pk ? 'PK' : f.references ? 'FK' : f.unique ? 'UQ' : ''}</span>
          <span className={`nm${f.nullable === false && !f.pk ? ' nn' : ''}${f.unique ? ' uq' : ''}`} title={f.name}>{f.name}</span>
          <span className="ty" title={f.type}>{f.type || ''}</span>
          <Handle id={`${f.id}-l`} type="source" position={Position.Left} />
          <Handle id={`${f.id}-r`} type="source" position={Position.Right} />
        </div>
      ))}
      {e.description && <div className="efoot" style={{ height: foot }} title={e.description}><span style={{ WebkitLineClamp: lines }}>{footText(e)}</span></div>}
    </div>
  )
})

/** Relationship line with crow's-foot ends drawn directly in the edge SVG (so exports include them). */
function RelEdge({ id, data, selected }: EdgeProps<REdge>) {
  const { rel: r, route: { path, label: [lx, ly], from, to } } = data!
  const color = selected ? 'var(--focus)' : 'var(--edge)'
  const glyph = ({ x, y, side }: Route['from'], end: End) => {
    const at = (d: number, s = 0) => `${x + side * d},${y + s}`
    const bar = (d: number) => <path d={`M${at(d, -7)}L${at(d, 7)}`} />
    const ring = (d: number) => <circle cx={x + side * d} cy={y} r={4.5} fill="var(--canvas)" />
    return end.cardinality === 'many'
      ? <g stroke={color} strokeWidth={2} fill="none"><path d={`M${at(14)}L${at(0, -8)}M${at(14)}L${at(0, 8)}M${at(14)}L${at(0)}`} />{end.optional ? ring(22) : bar(19)}</g>
      : <g stroke={color} strokeWidth={2} fill="none">{bar(9)}{end.optional ? ring(19) : bar(15)}</g>
  }
  return (
    <g className="rel">
      <path id={id} d={path} fill="none" stroke={color} strokeWidth={selected ? 3 : 2} className="react-flow__edge-path" />
      <path d={path} fill="none" stroke="transparent" strokeWidth={18} className="react-flow__edge-interaction" />
      {glyph(from, r.from)}
      {glyph(to, r.to)}
      {r.name && <g transform={`translate(${lx},${ly})`}><rect x={-r.name.length * 3.4 - 6} y={-10} width={r.name.length * 6.8 + 12} height={20} rx={4} fill="var(--canvas)" stroke="var(--border)" /><text textAnchor="middle" dominantBaseline="central" fontSize={11} fill="var(--text)">{r.name}</text></g>}
    </g>
  )
}

function EntityInspector({ e, all, selField, onSelField, update, onAddRel, onDelete }: { e: Entity; all: Entity[]; selField?: string; onSelField: (f: string) => void; update: (fn: (e: Entity) => Entity) => void; onAddRel: (r: Rel) => void; onDelete: () => void }) {
  const [name, setName] = useState(e.name)
  const [desc, setDesc] = useState(e.description ?? '')
  useEffect(() => { setName(e.name); setDesc(e.description ?? '') }, [e.name, e.description])
  const setField = (fid: string, patch: Partial<Field>) => update((x) => ({ ...x, fields: x.fields.map((f) => { if (f.id !== fid) return f; const n = { ...f, ...patch }; for (const k of Object.keys(patch)) if ((patch as Record<string, unknown>)[k] === undefined) delete (n as Record<string, unknown>)[k]; return n }) }))
  const move = (i: number, d: number) => update((x) => { const fs = [...x.fields]; const j = i + d; if (j < 0 || j >= fs.length) return x; [fs[i], fs[j]] = [fs[j], fs[i]]; return { ...x, fields: fs } })
  const cardRefs = useRef(new Map<string, HTMLDivElement>())
  useEffect(() => { if (selField) cardRefs.current.get(selField)?.scrollIntoView({ block: 'nearest' }) }, [selField])
  return (
    <div>
      <h4>Entity <span className="muted mono" style={{ textTransform: 'none' }}>{e.id}</span></h4>
      <div className="f"><label>Name</label><input className="input" value={name} onChange={(ev) => setName(ev.target.value)} onBlur={() => name.trim() && name !== e.name && update((x) => ({ ...x, name: name.trim() }))} /></div>
      <div className="f"><label>Description</label><textarea className="input" rows={2} value={desc} onChange={(ev) => setDesc(ev.target.value)} onBlur={() => desc !== (e.description ?? '') && update((x) => ({ ...x, description: desc || undefined }))} /></div>
      <div className="f"><label>Colour</label><div style={{ display: 'flex', gap: 4 }}>{['', '#3794ff', '#89d185', '#cca700', '#f14c4c', '#b180d7', '#4ec9b0'].map((c) => <button key={c || 'none'} aria-label={c || 'Default colour'} onClick={() => update((x) => ({ ...x, color: c || undefined }))} style={{ width: 22, height: 22, borderRadius: 4, cursor: 'pointer', border: `2px solid ${(e.color ?? '') === c ? 'var(--focus)' : 'var(--border)'}`, background: c || 'var(--node)' }} />)}</div></div>
      <h4 style={{ marginTop: 10 }}>Fields <button className="btn small" onClick={() => { const f = { id: newId('f'), name: `field_${e.fields.length + 1}`, type: 'varchar(255)', nullable: true }; update((x) => ({ ...x, fields: [...x.fields, f] })); onSelField(f.id) }}>+ Field</button></h4>
      <datalist id="jdc-types">{TYPES.map((t) => <option key={t} value={t} />)}</datalist>
      {e.fields.map((f, i) => {
        const target = f.references ? all.find((x) => x.id === f.references!.entity) : undefined
        return (
          <div key={f.id} ref={(el) => { if (el) cardRefs.current.set(f.id, el) }} className={`field-card${selField === f.id ? ' sel' : ''}`} onFocus={() => onSelField(f.id)}>
            <div className="top">
              <FieldInput value={f.name} onCommit={(v) => v && setField(f.id, { name: v })} aria-label="Field name" />
              <FieldInput value={f.type ?? ''} list="jdc-types" onCommit={(v) => setField(f.id, { type: v || undefined })} aria-label="Type" placeholder="type" />
              <button className="icon-btn" title="Delete field" onClick={() => update((x) => withoutField(x, f.id))}><Icon name="close" /></button>
            </div>
            <div className="flags">
              <label className="check"><input type="checkbox" checked={!!f.pk} onChange={(ev) => setField(f.id, { pk: ev.target.checked || undefined, ...(ev.target.checked ? { nullable: false } : {}) })} />PK</label>
              <label className="check"><input type="checkbox" checked={f.nullable === false || !!f.pk} disabled={!!f.pk} onChange={(ev) => setField(f.id, { nullable: !ev.target.checked })} />Not null</label>
              <label className="check"><input type="checkbox" checked={!!f.unique} onChange={(ev) => setField(f.id, { unique: ev.target.checked || undefined })} />Unique</label>
              <span style={{ marginLeft: 'auto' }}><button className="icon-btn" style={{ display: 'inline-grid' }} title="Move up" onClick={() => move(i, -1)}><Icon name="up" size={15} /></button><button className="icon-btn" style={{ display: 'inline-grid' }} title="Move down" onClick={() => move(i, 1)}><Icon name="down" size={15} /></button></span>
            </div>
            <div className="more">
              <FieldInput value={f.default ?? ''} onCommit={(v) => setField(f.id, { default: v || undefined })} placeholder="default" aria-label="Default" />
              <select aria-label="References entity" value={f.references?.entity ?? ''} onChange={(ev) => {
                const t = all.find((x) => x.id === ev.target.value)
                if (!t) { setField(f.id, { references: undefined }); return }
                const pk = t.fields.find((x) => x.pk)
                setField(f.id, { references: { entity: t.id, ...(pk ? { field: pk.id } : {}) } })
                onAddRel({ id: newId('rel'), from: { entity: e.id, field: f.id, cardinality: 'many', optional: f.nullable !== false }, to: { entity: t.id, ...(pk ? { field: pk.id } : {}), cardinality: 'one' } })
              }}>
                <option value="">no foreign key</option>
                {all.map((x) => <option key={x.id} value={x.id}>→ {x.name}</option>)}
              </select>
              {target && <select style={{ gridColumn: '2' }} aria-label="References field" value={f.references?.field ?? ''} onChange={(ev) => setField(f.id, { references: { entity: target.id, ...(ev.target.value ? { field: ev.target.value } : {}) } })}>
                <option value="">(any key)</option>{target.fields.map((x) => <option key={x.id} value={x.id}>.{x.name}</option>)}
              </select>}
            </div>
          </div>
        )
      })}
      <IndexEditor e={e} selField={selField} update={update} />
      <div className="actions"><button className="btn danger small" onClick={onDelete}>Delete entity</button></div>
    </div>
  )
}

/** Remove a field and drop it from the entity's indexes (an index left with no columns goes too). */
function withoutField(e: Entity, fid: string): Entity {
  const indexes = e.indexes?.map((ix) => ({ ...ix, fields: ix.fields.filter((x) => x !== fid) })).filter((ix) => ix.fields.length)
  return { ...e, fields: e.fields.filter((f) => f.id !== fid), ...(e.indexes ? { indexes } : {}) }
}

/**
 * Index editor for one entity, shown under its fields in the inspector.
 * Each index has a name (empty = generated, shown as the placeholder), a kind
 * (ordinary, unique or MySQL full-text) and an ordered list of columns; column
 * order matters for MySQL, so columns can be moved up and down. Saved to
 * `indexes` in the ERD file and exported by src/editors/erdSql.mjs.
 */
function IndexEditor({ e, selField, update }: { e: Entity; selField?: string; update: (fn: (e: Entity) => Entity) => void }) {
  const indexes = e.indexes ?? []
  const fieldName = (fid: string) => e.fields.find((f) => f.id === fid)?.name
  const setIndex = (id: string, fn: (ix: Index) => Index) => update((x) => ({ ...x, indexes: (x.indexes ?? []).map((ix) => (ix.id === id ? fn(ix) : ix)) }))
  const drop = <T extends object>(o: T, k: keyof T) => { const n = { ...o }; delete n[k]; return n }
  const add = () => {
    // Start from the field selected in the inspector, else the first field that is not the primary key.
    const first = selField ?? e.fields.find((f) => !f.pk)?.id ?? e.fields[0]?.id
    update((x) => ({ ...x, indexes: [...(x.indexes ?? []), { id: newId('idx'), fields: first ? [first] : [] }] }))
  }
  const moveCol = (ix: Index, i: number, d: number) => setIndex(ix.id, (x) => { const fs = [...x.fields]; const j = i + d; if (j < 0 || j >= fs.length) return x; [fs[i], fs[j]] = [fs[j], fs[i]]; return { ...x, fields: fs } })
  return (
    <>
      <h4 style={{ marginTop: 10 }}>Indexes <button className="btn small" onClick={add} disabled={!e.fields.length}>+ Index</button></h4>
      {!indexes.length && <div className="hint">No indexes. Primary keys and fields marked Unique are indexed already; add an index for columns you search, sort or join on.</div>}
      {indexes.map((ix) => {
        const kind = ix.type === 'fulltext' ? 'fulltext' : ix.unique ? 'unique' : 'index'
        const unused = e.fields.filter((f) => !ix.fields.includes(f.id))
        return (
          <div key={ix.id} className="field-card index-card" role="group" aria-label={`Index ${indexName(e, ix)}`}>
            <div className="top">
              <FieldInput value={ix.name ?? ''} title={ix.name ? undefined : `Generated name: ${indexName(e, ix)}`} placeholder={indexName(e, { ...ix, name: undefined })} aria-label="Index name" onCommit={(v) => setIndex(ix.id, (x) => (v ? { ...x, name: v } : drop(x, 'name')))} />
              <select aria-label="Index kind" value={kind} onChange={(ev) => setIndex(ix.id, (x) => {
                const n = drop(drop(x, 'unique'), 'type')
                return ev.target.value === 'unique' ? { ...n, unique: true } : ev.target.value === 'fulltext' ? { ...n, type: 'fulltext' } : n
              })}>
                <option value="index">Index</option><option value="unique">Unique</option><option value="fulltext">Full-text</option>
              </select>
              <button className="icon-btn" title="Delete index" aria-label="Delete index" onClick={() => update((x) => ({ ...x, indexes: (x.indexes ?? []).filter((y) => y.id !== ix.id) }))}><Icon name="close" /></button>
            </div>
            <ol className="index-cols" aria-label="Columns, in index order">
              {ix.fields.map((fid, i) => (
                <li key={fid + i} className={fieldName(fid) ? undefined : 'missing'}>
                  <span className="muted" aria-hidden="true">{i + 1}.</span>
                  <span className="grow mono">{fieldName(fid) ?? `missing field ${fid}`}</span>
                  <button className="icon-btn" title="Move column up" aria-label={`Move ${fieldName(fid) ?? fid} up`} disabled={i === 0} onClick={() => moveCol(ix, i, -1)}><Icon name="up" size={15} /></button>
                  <button className="icon-btn" title="Move column down" aria-label={`Move ${fieldName(fid) ?? fid} down`} disabled={i === ix.fields.length - 1} onClick={() => moveCol(ix, i, 1)}><Icon name="down" size={15} /></button>
                  <button className="icon-btn" title="Remove column" aria-label={`Remove ${fieldName(fid) ?? fid} from index`} onClick={() => setIndex(ix.id, (x) => ({ ...x, fields: x.fields.filter((_, k) => k !== i) }))}><Icon name="close" /></button>
                </li>
              ))}
            </ol>
            <div className="more">
              <select aria-label="Add column to index" value="" disabled={!unused.length} onChange={(ev) => { const v = ev.target.value; if (v) setIndex(ix.id, (x) => ({ ...x, fields: [...x.fields, v] })) }}>
                <option value="">{unused.length ? '+ column…' : 'all fields used'}</option>
                {unused.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
              </select>
              <FieldInput value={ix.note ?? ''} placeholder="note" aria-label="Index note" onCommit={(v) => setIndex(ix.id, (x) => (v ? { ...x, note: v } : drop(x, 'note')))} />
            </div>
          </div>
        )
      })}
    </>
  )
}

function FieldInput({ value, onCommit, ...rest }: { value: string; onCommit: (v: string) => void } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  const [v, setV] = useState(value)
  useEffect(() => setV(value), [value])
  return <input {...rest} value={v} onChange={(e) => setV(e.target.value)} onBlur={() => v !== value && onCommit(v.trim())} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />
}

function RelInspector({ r, all, update, onDelete, onJoin }: { r: Rel; all: Entity[]; update: (fn: (r: Rel) => Rel) => void; onDelete: () => void; onJoin: () => void }) {
  const [name, setName] = useState(r.name ?? '')
  useEffect(() => setName(r.name ?? ''), [r.id, r.name])
  const end = (which: 'from' | 'to') => {
    const en = r[which]
    const ent = all.find((x) => x.id === en.entity)
    const set = (patch: Partial<End>) => update((x) => ({ ...x, [which]: { ...x[which], ...patch } }))
    return (
      <div className="f">
        <label>{which === 'from' ? 'From' : 'To'}</label>
        <div className="row2">
          <select className="input" value={en.entity} onChange={(e) => set({ entity: e.target.value, field: undefined })}>{all.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select>
          <select className="input" value={en.field ?? ''} onChange={(e) => set({ field: e.target.value || undefined })}><option value="">(entity)</option>{ent?.fields.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</select>
          <select className="input" value={en.cardinality} onChange={(e) => set({ cardinality: e.target.value as 'one' })}><option value="one">one</option><option value="many">many</option></select>
          <label className="check"><input type="checkbox" checked={!!en.optional} onChange={(e) => set({ optional: e.target.checked || undefined })} />optional</label>
        </div>
      </div>
    )
  }
  const a = all.find((x) => x.id === r.from.entity)?.name, b = all.find((x) => x.id === r.to.entity)?.name
  return (
    <div>
      <h4>Relationship</h4>
      <div className="hint">Each {a} relates to {r.to.optional ? 'zero or ' : ''}{r.to.cardinality === 'one' ? 'one' : 'many'} {b}; each {b} relates to {r.from.optional ? 'zero or ' : ''}{r.from.cardinality === 'one' ? 'one' : 'many'} {a}.</div>
      <div className="f"><label>Name</label><input className="input" value={name} placeholder="e.g. has, belongs to" onChange={(e) => setName(e.target.value)} onBlur={() => name !== (r.name ?? '') && update((x) => ({ ...x, name: name || undefined }))} /></div>
      {end('from')}
      {end('to')}
      <div className="actions">
        <button className="btn secondary small" onClick={() => update((x) => ({ ...x, from: x.to, to: x.from }))}>Swap ends</button>
        {r.from.cardinality === 'many' && r.to.cardinality === 'many' && <button className="btn small" onClick={onJoin}>Create join table</button>}
        <button className="btn danger small" onClick={onDelete}>Delete</button>
      </div>
    </div>
  )
}
