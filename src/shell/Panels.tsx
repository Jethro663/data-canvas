/**
 * Side bar panels, one per button in the dock: Explorer, Search, Links, Problems,
 * Agents and Trash. Each reads from the shared app state or the API and
 * refreshes on live change events from the service.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { api, onEvent, type Entry, type LinkRow, type Problem, type ServerEvent } from '../api'
import { useApp } from '../state'
import { showInGraph } from '../graphNav'
import { MoveOverOffer } from './MoveOver'
import { Icon, fileIcon } from '../icons'
import { DOC_TEMPLATES } from '../templates'

// ---------------------------------------------------------------- context menu
export type MenuItem = { label: string; run: () => void; hint?: string } | 'sep'
export function ContextMenu({ at, items, onClose }: { at: { x: number; y: number }; items: MenuItem[]; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const close = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) onClose() }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    setTimeout(() => window.addEventListener('mousedown', close), 0)
    window.addEventListener('keydown', esc)
    return () => { window.removeEventListener('mousedown', close); window.removeEventListener('keydown', esc) }
  }, [onClose])
  const top = Math.min(at.y, window.innerHeight - items.length * 26 - 20)
  return (
    <div className="ctxmenu" ref={ref} style={{ left: Math.min(at.x, window.innerWidth - 220), top }} role="menu">
      {items.map((it, i) => (it === 'sep' ? <hr key={i} /> : <button key={i} role="menuitem" onClick={() => { onClose(); it.run() }}>{it.label}{it.hint && <span className="muted">{it.hint}</span>}</button>))}
    </div>
  )
}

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

  const dirMenu = (dir: string): MenuItem[] => [
    { label: 'New document…', run: () => app.newItem('doc', dir) },
    ...Object.entries(DOC_TEMPLATES).filter(([k]) => !['doc', 'note'].includes(k)).map(([k, t]) => ({ label: `New ${t.label.toLowerCase()}…`, run: () => app.newItem('doc', dir, { kind: k }) })),
    'sep',
    { label: 'New system design board…', run: () => app.newItem('board', dir) },
    { label: 'New ERD…', run: () => app.newItem('erd', dir) },
    { label: 'New folder…', run: () => newFolder(dir) },
    ...(dir ? (['sep', { label: 'Rename…', run: () => rename(dir) }, { label: 'Delete folder', run: () => remove(dir) }] as MenuItem[]) : []),
  ]
  const fileMenu = (f: Entry): MenuItem[] => [
    { label: 'Open', run: () => app.openPath(f.path) },
    { label: 'Open to the side', run: () => app.openPath(f.path, { group: 1 }) },
    { label: 'History', run: () => app.openPath(f.path, { view: 'history' }) },
    ...(['doc', 'board', 'erd'].includes(f.type) ? [{ label: 'Make a pack…', run: () => app.makePack(f.path) }] : []),
    'sep',
    ...(f.id && !f.id.startsWith('path:') ? [{ label: 'Copy id', hint: f.id, run: () => navigator.clipboard?.writeText(f.id!) }] : []),
    { label: 'Copy path', run: () => navigator.clipboard?.writeText(f.path) },
    { label: 'Copy full path', run: () => navigator.clipboard?.writeText(`${app.status.workspace?.root}/${f.path}`) },
    'sep',
    { label: 'Rename…', run: () => rename(f.path) },
    { label: 'Delete', run: () => remove(f.path) },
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

  const row = (n: TreeNode, depth: number): React.ReactNode => {
    const pad = 8 + depth * 12
    if (n.dir) {
      const open = expanded.has(n.path)
      return (
        <div key={n.path}>
          <div className={`tree-row${dropTarget === n.path ? ' drop' : ''}`} style={{ paddingLeft: pad }} onClick={() => toggle(n.path)} draggable onDragStart={(e) => e.dataTransfer.setData('application/jdc-path', n.path)}
            onContextMenu={(e) => { e.preventDefault(); setMenu({ at: { x: e.clientX, y: e.clientY }, items: dirMenu(n.path) }) }}
            onDragOver={(e) => { e.preventDefault(); setDropTarget(n.path) }} onDragLeave={() => setDropTarget(null)} onDrop={(e) => { e.stopPropagation(); onDrop(e, n.path) }}
            role="treeitem" aria-expanded={open}>
            <span className="twisty"><Icon name={open ? 'chevronDown' : 'chevronRight'} size={14} /></span>
            <span className="name">{n.name}</span>
          </div>
          {open && n.children.map((c) => row(c, depth + 1))}
        </div>
      )
    }
    const f = n.entry!
    const ic = fileIcon(f.path, f.type)
    const tip = [f.path, f.id && !f.id.startsWith('path:') ? `id: ${f.id}` : '', f.status ? `status: ${f.status}` : '', f.stale ? 'Its pinned code changed. Open it to check that it still fits.' : '', ...f.errors].filter(Boolean).join('\n')
    return (
      <div key={n.path} className={`tree-row${activePath === f.path ? ' active' : ''}${f.errors.length ? ' err' : ''}`} style={{ paddingLeft: pad + 16 }} title={tip}
        onClick={() => app.openPath(f.path)} onContextMenu={(e) => { e.preventDefault(); setMenu({ at: { x: e.clientX, y: e.clientY }, items: fileMenu(f) }) }}
        draggable onDragStart={(e) => { e.dataTransfer.setData('application/jdc-path', f.path); e.dataTransfer.effectAllowed = 'copyMove' }} role="treeitem">
        <span className="ficon" style={{ color: ic.color }}><Icon name={ic.name} /></span>
        <span className="name">{['doc', 'board', 'erd'].includes(f.type) && f.title && f.title !== n.name ? f.title : n.name}</span>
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
      <div className="panel-body" role="tree" aria-label="Files"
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
  const copy = (t: string) => { navigator.clipboard?.writeText(t).then(() => app.toast('Copied.', 'info')).catch(() => {}) }
  return (
    <>
      <div className="panel-title"><span>Agents</span></div>
      <div className="panel-body">
        <div className="pad" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <button className={`switch${app.status.agentAccess ? ' on' : ''}`} onClick={() => api.setAccess(!app.status.agentAccess).then(() => app.refresh())} role="switch" aria-checked={app.status.agentAccess}><span className="track" />Agent access {app.status.agentAccess ? 'on' : 'off'}</button>
        </div>
        <div className="pad small muted">Coding agents on this computer (Claude Code, Codex, scripts) can read, search and change this workspace through the <code>jdc</code> CLI while the app runs. Turning access off blocks the CLI; direct file edits are still picked up live.</div>
        <div className="pad"><button className={`switch${app.status.agentReview ? ' on' : ''}`} onClick={() => api.setReview(!app.status.agentReview).then(() => app.refresh())} role="switch" aria-checked={app.status.agentReview}><span className="track" />Review changes first</button></div>
        <div className="pad small muted">{app.status.agentReview ? 'Changes made with jdc wait in the Review tab until you keep them. An agent that edits the files directly goes around this.' : 'Agents change your files at once. Every earlier version is in History.'}</div>
        <div className="section-head">Give this to an agent</div>
        <div className="copybox mono" onClick={() => copy(prompt)} title="Click to copy">{prompt}</div>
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
