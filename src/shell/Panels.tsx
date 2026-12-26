/**
 * Side bar panels, one per button above the side bar: Explorer, Search, Links, Problems,
 * Agents and Trash. Each reads from the shared app state or the API and
 * refreshes on live change events from the service.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { api, onEvent, type Entry, type LinkRow, type Problem, type ServerEvent } from '../api'
import { useApp } from '../state'
import { showInGraph } from '../graphNav'
import { Icon, fileIcon, folderIcon } from '../icons'
import { MoveOverOffer } from './MoveOver'
import { ContextMenu, type MenuItem } from './Menu'
import { DOC_TEMPLATES } from '../templates'

// ---------------------------------------------------------------- explorer
type TreeNode = { name: string; path: string; dir: boolean; entry?: Entry; children: TreeNode[] }

function buildTree(dirs: string[], files: Entry[]): TreeNode {
  const root: TreeNode = { name: '', path: '', dir: true, children: [] }
  const map = new Map<string, TreeNode>([['', root]])
  const ensure = (p: string): TreeNode => {
    if (map.has(p)) return map.get(p)!
    const parent = ensure(p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '')
    const node: TreeNode = { name: p.split('/').pop()!, path: p, dir: true, children: [] }
    parent.children.push(node)
    map.set(p, node)
    return node
  }
  dirs.forEach(ensure)
  for (const f of files) {
    const parent = ensure(f.path.includes('/') ? f.path.slice(0, f.path.lastIndexOf('/')) : '')
    parent.children.push({ name: f.path.split('/').pop()!, path: f.path, dir: false, entry: f, children: [] })
  }
  const sort = (n: TreeNode) => { n.children.sort((a, b) => (a.dir !== b.dir ? (a.dir ? -1 : 1) : a.name.localeCompare(b.name, undefined, { numeric: true }))); n.children.forEach(sort) }
  sort(root)
  return root
}

export function Explorer() {
  const app = useApp()
  const wsKey = `jdc:expanded:${app.status.workspace?.root}`
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set(JSON.parse(localStorage.getItem(wsKey) || '["jdc","jdc/docs","jdc/boards","jdc/models","docs","boards","models"]')))
  const [menu, setMenu] = useState<{ at: { x: number; y: number }; items: MenuItem[] } | null>(null)
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  const tree = useMemo(() => buildTree(app.tree.dirs, app.tree.files), [app.tree])
  const activePath = app.groups[app.focused]?.tabs.find((t) => t.key === app.groups[app.focused].active)?.path

  useEffect(() => { localStorage.setItem(wsKey, JSON.stringify([...expanded])) }, [expanded, wsKey])
  // Reveal the active file.
  useEffect(() => {
    if (!activePath) return
    const parts = activePath.split('/').slice(0, -1)
    setExpanded((s) => { const n = new Set(s); let acc = ''; for (const p of parts) { acc = acc ? `${acc}/${p}` : p; n.add(acc) } return n })
  }, [activePath])

  const toggle = (p: string) => setExpanded((s) => { const n = new Set(s); if (n.has(p)) n.delete(p); else n.add(p); return n })

  const rename = async (path: string) => {
    const name = path.split('/').pop()!
    const next = await app.ask({ title: 'Rename', input: true, value: name, ok: 'Rename' })
    if (!next || next === name) return
    const to = path.includes('/') ? `${path.slice(0, path.lastIndexOf('/'))}/${next}` : next
    try { await api.move(path, to) } catch (e) { app.toast((e as Error).message, 'error') }
  }
  const remove = async (path: string) => {
    const ok = await app.ask({ title: `Delete ${path.split('/').pop()}?`, message: 'It moves to the Trash panel (.jdc/trash) and can be restored.', ok: 'Move to trash', danger: true })
    if (ok === null) return
    try { await api.deleteFile(path) } catch (e) {
      const err = e as Error & { code?: string; extra?: { incoming?: LinkRow[] } }
      if (err.code === 'BROKEN_REFERENCE') {
        const force = await app.ask({ title: 'Other items point to this', message: `${err.message}\n\n${(err.extra?.incoming ?? []).map((l) => `• ${l.fromTitle ?? l.from} (${l.type})`).join('\n')}`, ok: 'Delete anyway', danger: true })
        if (force !== null) await api.deleteFile(path, true).catch((x) => app.toast(x.message, 'error'))
      } else app.toast(err.message, 'error')
    }
  }
  const newFolder = async (dir: string) => {
    const name = await app.ask({ title: 'New folder', input: true, placeholder: 'folder name', ok: 'Create' })
    if (name) { await api.mkdir(dir ? `${dir}/${name}` : name).catch((e) => app.toast(e.message, 'error')); setExpanded((s) => new Set(s).add(dir)) }
  }

  // Light up a file for a moment when an agent or another program changed it.
  const [fresh, setFresh] = useState<Map<string, number>>(new Map())
  useEffect(() => {
    const timers = new Set<ReturnType<typeof setTimeout>>()
    const off = onEvent((e) => {
      if (e.type !== 'changed' || !e.path || !['agent', 'outside', 'review'].includes(e.actor ?? '')) return
      const path = e.path, n = Date.now()
      setFresh((m) => new Map(m).set(path, n))
      const t = setTimeout(() => { timers.delete(t); setFresh((m) => { if (m.get(path) !== n) return m; const next = new Map(m); next.delete(path); return next }) }, 2500)
      timers.add(t)
    })
    return () => { off(); timers.forEach(clearTimeout) }
  }, [])

  const dirMenu = (dir: string): MenuItem[] => [
    { label: 'New document…', icon: 'doc', run: () => app.newItem('doc', dir) },
    ...Object.entries(DOC_TEMPLATES).filter(([k]) => !['doc', 'note'].includes(k)).map(([k, t]) => ({ label: `New ${t.label.toLowerCase()}…`, icon: 'noteAdd', run: () => app.newItem('doc', dir, { kind: k }) })),
    'sep',
    { label: 'New system design board…', icon: 'board', run: () => app.newItem('board', dir) },
    { label: 'New ERD…', icon: 'erd', run: () => app.newItem('erd', dir) },
    { label: 'New folder…', icon: 'newFolder', run: () => newFolder(dir) },
    ...(dir ? (['sep', { label: 'Rename…', hint: 'F2', icon: 'pen', run: () => rename(dir) }, { label: 'Delete folder', hint: 'Del', icon: 'trash', run: () => remove(dir) }] as MenuItem[]) : []),
  ]
  const fileMenu = (f: Entry): MenuItem[] => [
    { label: 'Open', hint: 'Enter', icon: 'external', run: () => app.openPath(f.path) },
    { label: 'Open to the side', icon: 'split', run: () => app.openPath(f.path, { group: 1 }) },
    { label: 'History', icon: 'history', run: () => app.openPath(f.path, { view: 'history' }) },
    ...(['doc', 'board', 'erd'].includes(f.type) ? [{ label: 'Make a pack…', icon: 'pack', run: () => app.makePack(f.path) }] : []),
    'sep',
    ...(f.id && !f.id.startsWith('path:') ? [{ label: 'Copy id', icon: 'key', hint: f.id, run: () => navigator.clipboard?.writeText(f.id!) }] : []),
    { label: 'Copy path', icon: 'copy', run: () => navigator.clipboard?.writeText(f.path) },
    { label: 'Copy full path', run: () => navigator.clipboard?.writeText(`${app.status.workspace?.root}/${f.path}`) },
    'sep',
    { label: 'Rename…', hint: 'F2', icon: 'pen', run: () => rename(f.path) },
    { label: 'Delete', hint: 'Del', icon: 'trash', run: () => remove(f.path) },
  ]

  async function onDrop(e: React.DragEvent, dir: string) {
    e.preventDefault()
    setDropTarget(null)
    const from = e.dataTransfer.getData('application/jdc-path')
    if (from) {
      const to = dir ? `${dir}/${from.split('/').pop()}` : from.split('/').pop()!
      if (to !== from && !to.startsWith(from + '/')) await api.move(from, to).catch((x) => app.toast(x.message, 'error'))
      return
    }
    // Files dragged in from the desktop are copied into the folder.
    const taken = (path: string) => [...app.entries.keys()].find((k) => k.toLowerCase() === path.toLowerCase())
    for (const file of Array.from(e.dataTransfer.files)) {
      let target = dir ? `${dir}/${file.name}` : file.name
      if (taken(target)) {
        const answer = await app.ask({ title: `Replace ${file.name}?`, message: 'A file with this name is already there. If you replace it, the old one stays in its history.', ok: 'Replace', alt: 'Keep both' })
        if (answer === null) continue
        const dot = target.indexOf('.', target.lastIndexOf('/') + 2), at = dot < 0 ? target.length : dot, name = target
        for (let n = 2; answer === 'alt' && taken(target); n++) target = `${name.slice(0, at)} ${n}${name.slice(at)}`
      }
      const data = await file.arrayBuffer().catch(() => null)
      if (!data) { app.toast(`Could not read ${file.name}. Folders cannot be dropped here.`, 'error'); continue }
      const buf = new Uint8Array(data)
      let bin = ''
      for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000))
      await api.writeBinary(target, btoa(bin)).catch((x) => app.toast(x.message, 'error'))
    }
  }

  // ---- keyboard: the tree has the focus, and `cursor` is the row the keys act on
  const [cursor, setCursor] = useState<string | null>(null)
  const rowId = (path: string) => `file-${path}`
  const rows: TreeNode[] = []
  const list = (ns: TreeNode[]) => { for (const n of ns) { rows.push(n); if (n.dir && expanded.has(n.path)) list(n.children) } }
  list(tree.children)
  const moveTo = (path: string) => { setCursor(path); document.getElementById(rowId(path))?.scrollIntoView({ block: 'nearest' }) }
  const onKey = (e: React.KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey || e.target !== e.currentTarget || !rows.length) return
    const i = rows.findIndex((n) => n.path === (cursor ?? activePath)), at = rows[i]
    const open = at?.dir && expanded.has(at.path)
    if (e.key === 'ArrowDown') moveTo(rows[Math.min(rows.length - 1, i + 1)].path)
    else if (e.key === 'ArrowUp') moveTo(rows[Math.max(0, i - 1)].path)
    else if (e.key === 'Home') moveTo(rows[0].path)
    else if (e.key === 'End') moveTo(rows[rows.length - 1].path)
    else if (!at) return
    else if (e.key === 'ArrowRight') { if (at.dir && !open) toggle(at.path); else if (at.children.length) moveTo(at.children[0].path) }
    else if (e.key === 'ArrowLeft') { if (open) toggle(at.path); else if (at.path.includes('/')) moveTo(at.path.slice(0, at.path.lastIndexOf('/'))) }
    else if (e.key === 'Enter' || e.key === ' ') { if (at.dir) toggle(at.path); else app.openPath(at.path) }
    else if (e.key === 'F2') rename(at.path)
    else if (e.key === 'Delete') remove(at.path)
    else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) { const r = document.getElementById(rowId(at.path))!.getBoundingClientRect(); setMenu({ at: { x: r.left + 40, y: r.bottom }, items: at.dir ? dirMenu(at.path) : fileMenu(at.entry!) }) }
    else return
    e.preventDefault()
  }

  /** Buttons on the row under the pointer. The keyboard and screen readers have the same in the row's menu. */
  const rowActions = (list: { title: string; icon: string; run: () => void }[], items: () => MenuItem[]) => (
    <span className="row-actions" aria-hidden="true" onClick={(e) => e.stopPropagation()}>
      {list.map((a) => <button key={a.icon} className="icon-btn" tabIndex={-1} title={a.title} onClick={a.run}><Icon name={a.icon} /></button>)}
      <button className="icon-btn" tabIndex={-1} title="More" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ at: { x: r.left, y: r.bottom + 2 }, items: items() }) }}><Icon name="more" /></button>
    </span>
  )

  const row = (n: TreeNode, depth: number): React.ReactNode => {
    const pad = 8 + depth * 12
    if (n.dir) {
      const open = expanded.has(n.path)
      return (
        <div key={n.path}>
          <div id={rowId(n.path)} className={`tree-row${cursor === n.path ? ' cursor' : ''}${dropTarget === n.path ? ' drop' : ''}`} style={{ paddingLeft: pad }} onClick={() => { setCursor(n.path); toggle(n.path) }} draggable onDragStart={(e) => e.dataTransfer.setData('application/jdc-path', n.path)}
            onContextMenu={(e) => { e.preventDefault(); setMenu({ at: { x: e.clientX, y: e.clientY }, items: dirMenu(n.path) }) }}
            onDragOver={(e) => { e.preventDefault(); setDropTarget(n.path) }} onDragLeave={() => setDropTarget(null)} onDrop={(e) => { e.stopPropagation(); onDrop(e, n.path) }}
            role="treeitem" aria-expanded={open}>
            <span className="twisty"><Icon name="chevronRight" size={16} /></span>
            <span className="ficon"><Icon name={folderIcon(n.path, open)} /></span>
            <span className="name">{n.name}</span>
            {rowActions([{ title: `New document in ${n.name}`, icon: 'newFile', run: () => app.newItem('doc', n.path) }], () => dirMenu(n.path))}
          </div>
          {open && n.children.length > 0 && <div className="tree-kids" role="group" style={{ ['--at' as string]: `${pad + 8}px` }}>{n.children.map((c) => row(c, depth + 1))}</div>}
        </div>
      )
    }
    const f = n.entry!
    const ic = fileIcon(f.path, f.type)
    const tip = [f.path, f.id && !f.id.startsWith('path:') ? `id: ${f.id}` : '', f.status ? `status: ${f.status}` : '', f.stale ? 'Its pinned code changed. Open it to check that it still fits.' : '', ...f.errors].filter(Boolean).join('\n')
    return (
      <div key={n.path} id={rowId(n.path)} aria-selected={activePath === f.path} className={`tree-row${fresh.has(f.path) ? ' fresh' : ''}${cursor === f.path ? ' cursor' : ''}${activePath === f.path ? ' active' : ''}${f.errors.length ? ' err' : ''}`} style={{ paddingLeft: pad + 16 }} title={tip}
        onClick={() => { setCursor(f.path); app.openPath(f.path) }} onContextMenu={(e) => { e.preventDefault(); setMenu({ at: { x: e.clientX, y: e.clientY }, items: fileMenu(f) }) }}
        draggable onDragStart={(e) => { e.dataTransfer.setData('application/jdc-path', f.path); e.dataTransfer.effectAllowed = 'copyMove' }} role="treeitem">
        <span className="ficon" style={{ color: ic.color }}><Icon name={ic.name} /></span>
        <span className="name">{['doc', 'board', 'erd'].includes(f.type) && f.title && f.title !== n.name ? f.title : n.name}</span>
        {rowActions([{ title: `Open ${n.name} to the side`, icon: 'split', run: () => app.openPath(f.path, { group: 1 }) }], () => fileMenu(f))}
        {f.stale ? <span className="chip stale">stale</span> : f.status && f.status !== 'draft' && <span className={`chip st-${f.status}`}>{f.status}</span>}
        {f.problemCount > 0 && <span className="meta sev-warning">{f.problemCount}</span>}
      </div>
    )
  }

  return (
    <>
      <div className="panel-title">
        <span>Explorer</span>
        <span className="actions">
          <button className="icon-btn" title="New document" onClick={() => app.newItem('doc')}><Icon name="newFile" /></button>
          <button className="icon-btn" title="New board" onClick={() => app.newItem('board')}><Icon name="board" /></button>
          <button className="icon-btn" title="New ERD" onClick={() => app.newItem('erd')}><Icon name="erd" /></button>
          <button className="icon-btn" title="New folder" onClick={() => newFolder('')}><Icon name="newFolder" /></button>
          <button className="icon-btn" title="Refresh" onClick={() => app.refresh()}><Icon name="refresh" /></button>
          <button className="icon-btn" title="Collapse folders" onClick={() => setExpanded(new Set())}><Icon name="collapse" /></button>
        </span>
      </div>
      <MoveOverOffer key={app.status.workspace?.root} />
      <div className="section-head" title={app.status.workspace?.root}><Icon name="chevronDown" size={14} />{app.status.workspace?.name}</div>
      <div className="panel-body" role="tree" aria-label="Files" tabIndex={0} onKeyDown={onKey} aria-activedescendant={cursor && rows.some((n) => n.path === cursor) ? rowId(cursor) : undefined}
        onContextMenu={(e) => { if (e.target === e.currentTarget) { e.preventDefault(); setMenu({ at: { x: e.clientX, y: e.clientY }, items: dirMenu('') }) } }}
        onDragOver={(e) => e.preventDefault()} onDrop={(e) => onDrop(e, '')}>
        {tree.children.map((c) => row(c, 0))}
        {!tree.children.length && <div className="empty"><p>This folder is empty.</p><button className="btn" onClick={() => app.newItem('doc')}>New document</button></div>}
        {app.status.workspace?.truncated && <div className="empty">This folder is very large. Of the files that are not documents, boards or ERDs, only 20,000 are listed.</div>}
        <div style={{ height: 40 }} onContextMenu={(e) => { e.preventDefault(); setMenu({ at: { x: e.clientX, y: e.clientY }, items: dirMenu('') }) }} />
      </div>
      {menu && <ContextMenu at={menu.at} items={menu.items} onClose={() => setMenu(null)} />}
    </>
  )
}

// ---------------------------------------------------------------- search
export function SearchPanel() {
  const app = useApp()
  const [q, setQ] = useState('')
  const [type, setType] = useState('')
  const [hits, setHits] = useState<(Entry & { matches: string[] })[]>([])
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => { inputRef.current?.focus() }, [])
  useEffect(() => {
    if (!q.trim()) { setHits([]); return }
    const t = setTimeout(() => api.search(q, type || undefined).then(setHits).catch(() => setHits([])), 150)
    return () => clearTimeout(t)
  }, [q, type, app.tree])
  const terms = q.toLowerCase().split(/\s+/).filter(Boolean)
  const mark = (s: string) => {
    if (!terms.length) return s
    const re = new RegExp(`(${terms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})`, 'ig')
    return s.split(re).map((part, i) => (i % 2 ? <mark key={i} style={{ background: 'color-mix(in srgb, var(--warn) 40%, transparent)', color: 'inherit' }}>{part}</mark> : part))
  }
  return (
    <>
      <div className="panel-title"><span>Search</span></div>
      <div className="pad" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <input ref={inputRef} className="input" placeholder="Search titles, text, nodes, entities…" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search" />
        <select className="input" value={type} onChange={(e) => setType(e.target.value)} aria-label="Filter by type">
          <option value="">All types</option><option value="doc">Documents</option><option value="board">Boards</option><option value="erd">ERDs</option><option value="file">Other files</option>
        </select>
      </div>
      <div className="panel-body">
        {q && <div className="pad small muted">{hits.length} result{hits.length === 1 ? '' : 's'}</div>}
        {hits.map((h) => {
          const ic = fileIcon(h.path, h.type)
          return (
            <div key={h.path} style={{ marginBottom: 4 }}>
              <div className="tree-row" style={{ paddingLeft: 12 }} onClick={() => app.openPath(h.path)} title={h.path}>
                <span className="ficon" style={{ color: ic.color }}><Icon name={ic.name} /></span><span className="name">{mark(h.title)}</span><span className="meta">{h.path.split('/').slice(0, -1).join('/')}</span>
              </div>
              {h.matches.map((m, i) => <div key={i} className="tree-row small" style={{ paddingLeft: 36, height: 'auto', whiteSpace: 'normal', color: 'var(--muted)' }} onClick={() => app.openPath(h.path)}>{mark(m)}</div>)}
            </div>
          )
        })}
      </div>
    </>
  )
}

// ---------------------------------------------------------------- links
export function LinksPanel() {
  const app = useApp()
  const g = app.groups[app.focused]
  const path = g?.tabs.find((t) => t.key === g.active)?.path
  const entry = path ? app.entries.get(path) : undefined
  const [links, setLinks] = useState<{ outgoing: LinkRow[]; incoming: LinkRow[] } | null>(null)
  const [types, setTypes] = useState<string[]>([])
  const [newType, setNewType] = useState('implements')
  const [target, setTarget] = useState('')
  const [tick, setTick] = useState(0)
  useEffect(() => { api.schemas().then((s) => setTypes(s.enums.linkTypes)).catch(() => {}) }, [])
  useEffect(() => onEvent((e) => { if (e.type === 'changed' || e.type === 'tree') setTick((t) => t + 1) }), [])
  useEffect(() => {
    if (!entry?.id) { setLinks(null); return }
    api.item(entry.path).then((it) => setLinks(it.links ?? null)).catch(() => setLinks(null))
  }, [entry?.id, entry?.path, tick])
  const items = [...app.entries.values()].filter((e) => e.id && ['doc', 'board', 'erd'].includes(e.type) && e.id !== entry?.id)
  const open = (id: string) => { const t = app.byId.get(id); if (t) app.openPath(t.path); else app.toast(`Item ${id} not found`, 'error') }
  const row = (l: LinkRow, dir: 'out' | 'in', i: number) => {
    const other = dir === 'out' ? l.to : l.from
    const title = (dir === 'out' ? l.toTitle : l.fromTitle) ?? other
    return (
      <div key={`${dir}${i}`} className="tree-row" style={{ paddingLeft: 12 }} onClick={() => open(other)} title={l.implicit ? 'Found in the content (Markdown link, [[id]] or board card)' : 'Explicit link in links.json'}>
        <span className="chip">{dir === 'out' ? l.type : `${l.type} ←`}</span>
        <span className={`name${app.byId.has(other) ? '' : ' sev-error'}`}>{title}</span>
        {l.explicit && l.id && <button className="icon-btn" title="Remove link" onClick={(e) => { e.stopPropagation(); api.removeLink(l.id!).catch((x) => app.toast(x.message, 'error')) }}><Icon name="close" /></button>}
      </div>
    )
  }
  return (
    <>
      <div className="panel-title"><span>Links</span></div>
      {!entry ? <div className="empty">Open a document, board or ERD to see what it links to and what links to it.</div>
        : !entry.id || entry.id.startsWith('path:') ? <div className="empty"><p>{entry.title} has no stable id yet, so typed links cannot point to it.</p>{entry.type === 'doc' && <p>Use “Add id” in its properties bar.</p>}</div>
        : (
          <div className="panel-body">
            <div className="pad"><b>{entry.title}</b><div className="muted mono small">{entry.id}</div>
              <button className="btn secondary small" style={{ marginTop: 6 }} title="Open the workspace graph focused on this item" onClick={() => showInGraph(app.openPath, entry.id!)}>Show in graph</button></div>
            <div className="section-head">Links to ({links?.outgoing.length ?? 0})</div>
            {links?.outgoing.map((l, i) => row(l, 'out', i))}
            <div className="section-head">Linked from ({links?.incoming.length ?? 0})</div>
            {links?.incoming.map((l, i) => row(l, 'in', i))}
            <div className="section-head">Add link</div>
            <div className="pad" style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <select className="input" value={newType} onChange={(e) => setNewType(e.target.value)} aria-label="Link type">{types.map((t) => <option key={t}>{t}</option>)}</select>
              <select className="input" value={target} onChange={(e) => setTarget(e.target.value)} aria-label="Target item">
                <option value="">Choose an item…</option>
                {items.map((e) => <option key={e.id!} value={e.id!}>{e.title} — {e.path}</option>)}
              </select>
              <button className="btn" disabled={!target} onClick={() => api.addLink(entry.id!, newType, target).then(() => { setTarget(''); setTick((t) => t + 1) }).catch((x) => app.toast(x.message, 'error'))}>Add “{newType}” link</button>
            </div>
          </div>
        )}
    </>
  )
}

// ---------------------------------------------------------------- problems
export function ProblemsPanel({ problems }: { problems: Problem[] }) {
  const app = useApp()
  const grouped = useMemo(() => { const m = new Map<string, Problem[]>(); for (const p of problems) m.set(p.path, [...(m.get(p.path) ?? []), p]); return m }, [problems])
  return (
    <>
      <div className="panel-title"><span>Problems</span><span className="muted">{problems.length}</span></div>
      <div className="panel-body problems-list">
        {!problems.length && <div className="empty">No problems found. Broken links, invalid files and ERD/board validation issues appear here.</div>}
        {[...grouped].map(([path, list]) => (
          <div key={path} style={{ display: 'block', padding: 0 }}>
            <div className="tree-row" style={{ paddingLeft: 8, fontWeight: 600 }} onClick={() => app.openPath(path)}>{path}<span className="meta">{list.length}</span></div>
            {list.map((p, i) => <div key={i} className={`sev-${p.severity}`} style={{ paddingLeft: 20 }} onClick={() => app.openPath(path)}><Icon name={p.severity} /><span style={{ color: 'var(--text)' }}>{p.message}</span></div>)}
          </div>
        ))}
      </div>
    </>
  )
}

// ---------------------------------------------------------------- agents
export function AgentsPanel() {
  const app = useApp()
  const [log, setLog] = useState<ServerEvent[]>([])
  useEffect(() => { api.activity().then(setLog).catch(() => {}) }, [])
  useEffect(() => onEvent((e) => { if (['changed', 'removed', 'moved'].includes(e.type)) setLog((l) => [{ ...e, at: e.at ?? new Date().toISOString() }, ...l].slice(0, 100)) }), [])
  const root = app.status.workspace?.root ?? ''
  const cli = app.status.cli
  // A workspace made elsewhere (such as the bundled sample) may have no AGENTS.md; do not send the agent to a missing file.
  const hasGuide = app.entries.has('AGENTS.md')
  const readGuide = hasGuide ? `Read ${root}${app.status.platform === 'win32' ? '\\' : '/'}AGENTS.md first. ` : ''
  const prompt = `This folder is a J-D-C design workspace: ${root}\n${readGuide}While the J-D-C app is running, use the CLI ${cli} (run: ${cli} help${app.status.platform === 'win32' && cli.startsWith('"') ? '; in PowerShell put & before it, in Git Bash leave out .cmd' : ''}); it validates changes and the app shows them live${app.status.agentReview ? ', and I review them before they count. When you are done, run: review submit --title "..." --why "..." --wait' : ''}. Always pass --if-revision with the rev you read.`
  // User scope: it works in every folder, and it does not write into the project.
  const connect = `claude mcp add --scope user data-canvas -- ${cli} mcp`
  const copy = (t: string) => { navigator.clipboard?.writeText(t).then(() => app.toast('Copied.', 'info')).catch(() => {}) }
  return (
    <>
      <div className="panel-title"><span>Agents</span></div>
      <div className="panel-body">
        <div className="pad" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button className={`switch${app.status.agentAccess ? ' on' : ''}`} onClick={() => api.setAccess(!app.status.agentAccess).then(() => app.refresh())} role="switch" aria-checked={app.status.agentAccess}><span className="track" />Agent access {app.status.agentAccess ? 'on' : 'off'}</button>
        </div>
        <div className="pad small muted">Coding agents on this computer (Claude Code, Codex, scripts) can read, search and change this workspace through the <code>jdc</code> CLI or as MCP tools while the app runs. Turning access off blocks both; direct file edits are still picked up live.</div>
        <div className="pad"><button className={`switch${app.status.agentReview ? ' on' : ''}`} onClick={() => api.setReview(!app.status.agentReview).then(() => app.refresh())} role="switch" aria-checked={app.status.agentReview}><span className="track" />Review changes first</button></div>
        <div className="pad small muted">{app.status.agentReview ? 'Changes made with jdc or the MCP tools wait in the Review tab until you keep them. An agent that edits the files directly goes around this.' : 'Agents change your files at once. Every earlier version is in History.'}</div>
        <div className="section-head">Give this to an agent</div>
        <div className="copybox mono" onClick={() => copy(prompt)} title="Click to copy">{prompt}</div>
        <div className="section-head">Connect Claude Code (MCP)</div>
        <div className="pad small muted">Run this once in a terminal. Every Claude Code session you start after that has Data Canvas as tools.</div>
        <div className="copybox mono" onClick={() => copy(connect)} title="Click to copy">{connect}</div>
        <div className="pad small muted">For another agent that speaks MCP, add a local (stdio) server with the command <code>{cli}</code> and the argument <code>mcp</code>.</div>
        <div className="section-head">CLI</div>
        <div className="copybox mono" onClick={() => copy(`${cli} status`)} title="Click to copy">{cli} status</div>
        <div className="copybox mono" onClick={() => copy(`${cli} help`)} title="Click to copy">{cli} help</div>
        {!hasGuide && <div className="pad"><button className="btn small" onClick={() => api.init().then(() => app.refresh())}>Write AGENTS.md into this workspace</button></div>}
        {hasGuide && <div className="pad"><button className="btn secondary small" onClick={() => app.openPath('AGENTS.md')}>Open AGENTS.md</button></div>}
        <div className="section-head">Recent changes</div>
        <div className="agent-log">
          {!log.length && <div className="muted">No changes yet in this session.</div>}
          {log.map((e, i) => (
            <div key={i} onClick={() => e.path && app.entries.has(e.path) && app.openPath(e.path)} title={e.path}>
              <span className={`who ${e.actor === 'review' ? 'agent' : e.actor ?? 'app'}`}>{e.actor === 'review' ? 'agent, kept by you' : e.actor === 'outside' ? 'file edit' : e.actor === 'ui' ? 'you' : e.actor ?? 'app'}</span>
              {e.type === 'removed' ? 'deleted ' : e.type === 'moved' ? 'moved ' : ''}{e.path ?? `${e.from} → ${e.to}`}
              <time>{e.at ? new Date(e.at).toLocaleTimeString() : ''}</time>
            </div>
          ))}
        </div>
      </div>
    </>
  )
}

// ---------------------------------------------------------------- trash
export function TrashPanel() {
  const app = useApp()
  const [items, setItems] = useState<{ name: string; originalPath: string; deletedAt: string; actor: string }[]>([])
  const load = () => api.trash().then(setItems).catch(() => setItems([]))
  useEffect(() => { load() }, [app.tree])
  return (
    <>
      <div className="panel-title"><span>Trash</span><span className="actions"><button className="icon-btn" title="Refresh" onClick={load}><Icon name="refresh" /></button></span></div>
      <div className="panel-body">
        <div className="pad small muted">Deleted files are kept in <code>.jdc/trash</code> inside the workspace. Every overwritten file also keeps earlier versions under History.</div>
        {!items.length && <div className="empty">Trash is empty.</div>}
        {items.map((t) => (
          <div key={t.name} className="tree-row" style={{ paddingLeft: 12, height: 'auto', padding: '4px 8px 4px 12px' }}>
            <span className="name" title={t.name}>{t.originalPath}<div className="muted small">{new Date(t.deletedAt).toLocaleString()} · by {t.actor === 'agent' ? 'agent' : t.actor === 'ui' ? 'you' : t.actor === 'review' ? 'agent, kept by you' : t.actor}</div></span>
            <button className="btn secondary small" onClick={() => api.restoreTrash(t.name).then((r: any) => { load(); app.toast(`Restored ${r.restored}`, 'info') }).catch((e) => app.toast(e.message, 'error'))}>Restore</button>
          </div>
        ))}
      </div>
    </>
  )
}
