/**
 * J-D-C shell: title bar, activity bar, side bar, editor groups with tabs,
 * status bar, command palette and dialogs (the look is in index.css).
 *
 * Data flow:
 *   - On start the UI asks the local service for its status and the open
 *     workspace's file tree, then subscribes to live change events.
 *   - Any change event (from this UI, the jdc CLI, or files edited directly)
 *     refreshes the tree and problems; open editors reload themselves
 *     (see useItem).
 *   - Open tabs and layout are remembered per workspace in localStorage
 *     ("jdc:layout:<folder>"); theme in "jdc:theme".
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, connectEvents, holdWrites, initToken, onEvent, type Entry, type Problem, type ReviewInfo, type Status, type Tree } from './api'
import { Ctx, pendingAnchor, useApp, type AppCtx, type AskOptions, type Group, type Tab, type Toast } from './state'
import { Icon, fileIcon } from './icons'
import { Explorer, SearchPanel, LinksPanel, ProblemsPanel, AgentsPanel, TrashPanel } from './shell/Panels'
import { ImportSqlDialog, count } from './shell/ImportSql'
import type { ErdImport } from './editors/erdImport.mjs'
import { Palette, AskDialog, FolderPicker, Welcome, type Command } from './shell/Dialogs'
import { DocEditor } from './editors/DocEditor'
import { BoardEditor } from './editors/BoardEditor'
import { ErdEditor } from './editors/ErdEditor'
import { FileEditor, HistoryView } from './editors/Other'
import { CodePanel, StaleBanner } from './code/CodePanel'
import { PackDialog } from './code/PackDialog'
import { GraphView } from './editors/GraphView'
import { TraceView } from './editors/TraceView'
import { ReviewView } from './review/ReviewView'
import { LibraryView } from './library/LibraryView'
import { ScanView } from './scan/ScanView'
import { ScanOffer } from './scan/ScanOffer'
import { useScan } from './scan/useScan'
import { TimelineView } from './timeline/TimelineView'
import { GRAPH_PATH, LIBRARY_PATH, REVIEW_PATH, SCAN_PATH, TIMELINE_PATH, TRACE_PATH, WORKSPACE_VIEWS, noteThis } from './graphNav'
import { DOC_TEMPLATES } from './templates'
import { download } from './editors/flowShared'
import { exportProject } from './export/exportProject'
import { letterOf } from './keys'

type Panel = 'explorer' | 'search' | 'links' | 'code' | 'problems' | 'agents' | 'trash'
const PANELS: { id: Panel; icon: string; label: string; key?: string }[] = [
  { id: 'explorer', icon: 'files', label: 'Explorer', key: 'Ctrl+Shift+E' },
  { id: 'search', icon: 'search', label: 'Search', key: 'Ctrl+Shift+F' },
  { id: 'links', icon: 'link', label: 'Links' },
  { id: 'code', icon: 'code', label: 'Code' },
  { id: 'problems', icon: 'warning', label: 'Problems' },
  { id: 'agents', icon: 'robot', label: 'Agents' },
  { id: 'trash', icon: 'trash', label: 'Trash' },
]

/** Give tabs and groups their own ids (see state.tsx). Also for a layout from localStorage, so another folder's tabs never reuse an editor. */
let ids = 0
const newUid = () => `t${++ids}`
const newGroup = (tabs: Omit<Tab, 'uid'>[] = [], active: string | null = null): Group => ({ id: newUid(), tabs: tabs.map((t) => ({ ...t, uid: newUid() })), active })

/**
 * A field in an editor's side panel hands over its text when the focus leaves it.
 * Do that now, before saving or closing, and give the editor a moment to take it in.
 */
async function commitField() {
  const el = document.activeElement
  if (!(el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) || !el.closest('.editor-host')) return
  el.blur()
  el.focus()
  await new Promise((r) => setTimeout(r, 30))
}

/**
 * A board or ERD. When its file has errors, show the text instead, so the
 * person can repair it; an editor would save its own reading of a broken file.
 * It never changes over while there are unsaved changes.
 */
function Drawing({ type, ...props }: { tab: Tab; active: boolean; type: 'board' | 'erd' }) {
  const app = useApp()
  const broken = !!app.entries.get(props.tab.path)?.errors.length
  const [asText, setAsText] = useState(broken)
  if (asText !== broken && !app.dirty.has(props.tab.uid)) setAsText(broken)
  if (asText) return <FileEditor {...props} />
  return type === 'board' ? <BoardEditor {...props} /> : <ErdEditor {...props} />
}

export default function App() {
  const [status, setStatus] = useState<Status | null>(null)
  const [tree, setTree] = useState<Tree>({ dirs: [], files: [] })
  const [problems, setProblems] = useState<Problem[]>([])
  const [proposal, setProposal] = useState<ReviewInfo['proposal']>(null)
  const [connected, setConnected] = useState(true)
  const [bootError, setBootError] = useState<string | null>(null)
  const [groups, setGroups] = useState<Group[]>(() => [newGroup()])
  const [focused, setFocused] = useState(0)
  const [dirty, setDirtySet] = useState<Set<string>>(new Set())
  const [panel, setPanel] = useState<Panel | null>('explorer')
  const [sideW, setSideW] = useState(() => Number(localStorage.getItem('jdc:sideW')) || 270)
  const [theme, setTheme] = useState<'dark' | 'light'>(() => (localStorage.getItem('jdc:theme') as 'dark' | 'light') || (matchMedia('(prefers-color-scheme: light)').matches ? 'light' : 'dark'))
  const [palette, setPalette] = useState<'files' | 'commands' | null>(null)
  const [asking, setAsking] = useState<{ opts: AskOptions; resolve: (v: string | null) => void } | null>(null)
  const [picker, setPicker] = useState(false)
  const [importing, setImporting] = useState(false)
  const [packing, setPacking] = useState<string | null>(null)
  const [toasts, setToasts] = useState<Toast[]>([])
  const savers = useRef(new Map<string, () => Promise<boolean>>())
  /** The same as `dirty`, but right away and not one render later. */
  const dirtyNow = useRef(dirty)
  const switching = useRef(false)
  const deciding = useRef(false)
  const layoutLoaded = useRef<string | null>(null)
  const openPathRef = useRef<(path: string) => void>(() => {})
  const openHistoryRef = useRef<(path: string) => void>(() => {})
  const openReviewRef = useRef<() => void>(() => {})

  useEffect(() => { document.documentElement.dataset.theme = theme; localStorage.setItem('jdc:theme', theme) }, [theme])

  const entries = useMemo(() => new Map(tree.files.map((f) => [f.path, f])), [tree])
  const byId = useMemo(() => new Map(tree.files.filter((f) => f.id).map((f) => [f.id!, f])), [tree])

  const toast = useCallback((text: string, kind: Toast['kind'] = 'info', action?: Toast['action']) => {
    const id = Date.now() + Math.random()
    setToasts((t) => [...t.slice(-3), { id, text, kind, action }])
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), kind === 'error' ? 8000 : 4500)
  }, [])
  const ask = useCallback((opts: AskOptions) => new Promise<string | null>((resolve) => setAsking((open) => { open?.resolve(null); return { opts, resolve } })), [])

  const markDirty = useCallback((next: Set<string>) => { dirtyNow.current = next; setDirtySet(next) }, [])
  const setDirty = useCallback((uid: string, d: boolean) => {
    if (dirtyNow.current.has(uid) === d) return
    const next = new Set(dirtyNow.current)
    if (d) next.add(uid); else next.delete(uid)
    markDirty(next)
  }, [markDirty])
  const registerSaver = useCallback((uid: string, fn: (() => Promise<boolean>) | null) => { if (fn) savers.current.set(uid, fn); else savers.current.delete(uid) }, [])
  const saveAll = useCallback(async () => { await commitField(); for (const uid of dirtyNow.current) await savers.current.get(uid)?.() }, [])

  const refresh = useCallback(async function refresh(): Promise<void> {
    if (deciding.current) return
    const s = await api.status()
    const root = s.workspace?.root ?? null
    // Someone else (the CLI, another window) opened another folder while there are unsaved changes here.
    const mine = layoutLoaded.current
    if (mine && root !== mine && dirtyNow.current.size && !switching.current) {
      if (deciding.current) return
      deciding.current = true
      holdWrites(true)
      try {
        const n = dirtyNow.current.size
        const ans = await ask({ title: 'Another folder was opened', message: `${root ?? 'No folder'} is open now, but ${n} file${n > 1 ? 's' : ''} in ${mine} ${n > 1 ? 'have' : 'has'} unsaved changes.`, ok: 'Go back and save', alt: 'Discard changes' })
        if (ans === 'alt') markDirty(new Set())
        else { await api.open(mine); holdWrites(false); await saveAll() }
      } catch (e) { toast(`Could not go back: ${(e as Error).message}`, 'error'); return } finally { deciding.current = false }
      return refresh()
    }
    holdWrites(false)
    setStatus(s)
    // Restore this workspace's tabs the first time we see it.
    if (root && layoutLoaded.current !== root) {
      layoutLoaded.current = root
      markDirty(new Set())
      let saved: { groups?: Group[]; focused?: number } | null = null
      try { saved = JSON.parse(localStorage.getItem(`jdc:layout:${root}`) || 'null') } catch { /* ignore */ }
      if (saved?.groups?.length) { setGroups(saved.groups.map((g) => newGroup(g.tabs, g.active))); setFocused(Math.min(saved.focused ?? 0, saved.groups.length - 1)) }
      else { setGroups([newGroup()]); setFocused(0) }
    }
    if (s.workspace) {
      const [t, p, r] = await Promise.all([api.tree(), api.problems(), api.review()])
      // Another folder was opened meanwhile. Its tabs would be closed for not being in this list of files.
      if (layoutLoaded.current !== root) return
      setTree(t)
      setProblems(p)
      setProposal(r.proposal)
    } else {
      setProposal(null)
      setTree({ dirs: [], files: [] })
      setProblems([])
    }
  }, [ask, toast, markDirty, saveAll])

  // Boot: token, status, live events.
  useEffect(() => {
    let close: (() => void) | undefined
    initToken().then(refresh).then(async () => { close = await connectEvents((c) => { setConnected(c); if (c) refresh().catch(() => {}) }) })
      .catch((e) => setBootError(String(e?.message || e)))
    return () => close?.()
  }, [refresh])

  // Refresh tree/problems shortly after any change; follow moved files; announce agent edits.
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => onEvent((e) => {
    if (e.type === 'workspace' || e.type === 'access') {
      // Until refresh knows which folder it is, nothing may be saved into it.
      if (e.type === 'workspace' && dirtyNow.current.size && !switching.current) holdWrites(true)
      if (refreshTimer.current) clearTimeout(refreshTimer.current) // refresh reads the files too
      refresh().catch(() => {})
      return
    }
    if (['tree', 'changed', 'removed', 'moved'].includes(e.type)) {
      if (refreshTimer.current) clearTimeout(refreshTimer.current)
      const folder = layoutLoaded.current
      refreshTimer.current = setTimeout(() => { Promise.all([api.tree(), api.problems()]).then(([t, p]) => { if (layoutLoaded.current !== folder) return; setTree(t); setProblems(p) }).catch(() => {}) }, 120)
    }
    if (e.type === 'moved' && e.from && e.to) {
      const move = (p: string) => (p === e.from ? e.to! : p.startsWith(e.from + '/') ? e.to + p.slice(e.from!.length) : p)
      setGroups((gs) => gs.map((g) => ({ ...g, active: g.active ? (g.active.startsWith('history:') ? `history:${move(g.active.slice(8))}` : move(g.active)) : null, tabs: g.tabs.map((t) => ({ ...t, path: move(t.path), key: t.view === 'history' ? `history:${move(t.path)}` : move(t.path) })) })))
    }
    if (e.type === 'changed' && e.actor === 'agent' && e.path && e.path !== 'links.json' && !e.path.startsWith('pins/')) {
      toast(`Agent updated ${e.path}`, 'agent', { label: 'Open', run: () => openPathRef.current(e.path!) })
    }
  }), [refresh, toast])

  // An agent's proposal: keep the count current, and say once that one started and when it is ready.
  const proposalNow = useRef(proposal)
  const reviewShown = useRef(false)
  useEffect(() => { proposalNow.current = proposal }, [proposal])
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null
    let ready = false
    const off = onEvent((e) => {
      // Someone edited a file directly while a proposal is open. It may be the person, so only mention it.
      if (e.type === 'changed' && e.actor === 'outside' && e.path && proposalNow.current) toast(`${e.path} was changed directly, not through review.`, 'info', { label: 'History', run: () => openHistoryRef.current(e.path!) })
      if (!['review', 'changed', 'removed', 'moved'].includes(e.type)) return
      ready ||= e.type === 'review' && e.status === 'ready'
      if (timer) clearTimeout(timer)
      timer = setTimeout(async () => {
        const say = ready
        ready = false
        const { proposal: now } = await api.review().catch(() => ({ proposal: proposalNow.current }))
        const open = { label: 'Review', run: () => openReviewRef.current() }
        // No message needed for someone who already has the review in front of them.
        if (reviewShown.current) { /* the tab shows it */ }
        else if (now && say) toast(`${now.title || 'An agent\'s changes'}: ready for you to review.`, 'agent', open)
        else if (now && now.id !== proposalNow.current?.id) toast('An agent is preparing changes. They wait for you.', 'agent', open)
        setProposal(now)
      }, 200)
    })
    return () => { off(); if (timer) clearTimeout(timer) }
  }, [toast])

  // Persist tabs per workspace (restored in refresh).
  const root = status?.workspace?.root ?? null
  useEffect(() => { if (root && layoutLoaded.current === root) localStorage.setItem(`jdc:layout:${root}`, JSON.stringify({ groups, focused })) }, [groups, focused, root])
  // Drop tabs whose files vanished while the app was closed. Runs once per new
  // tree, during render (React's "adjust state when a prop changes" pattern).
  const [prunedTree, setPrunedTree] = useState(tree)
  if (prunedTree !== tree) {
    setPrunedTree(tree)
    if (tree.files.length || tree.dirs.length) {
      setGroups((gs) => {
        const next = gs.map((g) => { const tabs = g.tabs.filter((t) => WORKSPACE_VIEWS[t.path] || entries.has(t.path) || dirty.has(t.uid)); return { ...g, tabs, active: tabs.some((t) => t.key === g.active) ? g.active : tabs[tabs.length - 1]?.key ?? null } })
        return JSON.stringify(next) === JSON.stringify(gs) ? gs : next
      })
    }
  }

  // On a phone the side panel covers the editor (index.css), so step aside once something is opened.
  const openPath = useCallback((path: string, opts: { view?: Tab['view']; group?: number; anchor?: string } = {}) => {
    const view = opts.view ?? 'item'
    const key = view === 'history' ? `history:${path}` : path
    if (matchMedia('(max-width: 700px)').matches) setPanel(null)
    if (opts.anchor) pendingAnchor.set(key, opts.anchor)
    setGroups((gs) => {
      let g = opts.group ?? focused
      const next = gs.map((x) => ({ ...x, tabs: [...x.tabs] }))
      if (g >= next.length) { next.push(newGroup()); g = next.length - 1 }
      const grp = next[g]
      if (!grp.tabs.some((t) => t.key === key)) {
        const at = grp.tabs.findIndex((t) => t.key === grp.active)
        grp.tabs.splice(at + 1, 0, { uid: newUid(), key, path, view })
      }
      grp.active = key
      setFocused(g)
      return next
    })
  }, [focused])
  const openReview = useCallback(() => openPath(REVIEW_PATH, { view: 'review' }), [openPath])
  useEffect(() => { openPathRef.current = openPath; openReviewRef.current = openReview; openHistoryRef.current = (p) => openPath(p, { view: 'history' }) }, [openPath, openReview])

  const openScan = useCallback(() => openPath(SCAN_PATH, { view: 'scan' }), [openPath])
  const scan = useScan(root, tree, groups.some((g) => g.active === SCAN_PATH))

  /** Ask about each tab with unsaved changes. True means that all of them may go. */
  const mayClose = useCallback(async (tabs: Tab[]) => {
    await commitField()
    for (const t of tabs) {
      if (!dirtyNow.current.has(t.uid)) continue
      const name = t.path.split('/').pop()
      const ans = await ask({ title: `Save changes to ${name}?`, message: 'Your changes will be lost if you don\'t save them.', ok: 'Save', alt: 'Don\'t save' })
      if (ans === null) return false
      if (ans === 'ok' && !(await savers.current.get(t.uid)?.())) { toast(`${name} is not saved, so it stays open.`, 'error'); return false }
      setDirty(t.uid, false)
    }
    return true
  }, [ask, toast, setDirty])

  const closeTab = useCallback(async (key: string, group = focused) => {
    const from = groups[group], tab = from?.tabs.find((t) => t.key === key)
    if (!tab || !(await mayClose([tab]))) return
    const idx = from.tabs.indexOf(tab)
    setGroups((gs) => {
      const next = gs.map((g) => {
        const tabs = g.tabs.filter((t) => t.uid !== tab.uid)
        if (tabs.length === g.tabs.length) return g
        return { ...g, tabs, active: g.active === tab.key ? (tabs[Math.min(idx, tabs.length - 1)]?.key ?? null) : g.active }
      })
      const left = next.filter((g) => g.tabs.length)
      return next.length > 1 && left.length < next.length ? (left.length ? left : [next[0]]) : next
    })
    if (from.tabs.length === 1 && groups.length > 1) setFocused(0)
  }, [groups, focused, mayClose])

  const closeGroup = useCallback(async (group: Group) => {
    if (!(await mayClose(group.tabs))) return
    setGroups((gs) => (gs.length > 1 ? gs.filter((g) => g.id !== group.id) : gs))
    setFocused(0)
  }, [mayClose])

  const newItem = useCallback(async (type: 'doc' | 'board' | 'erd', dir?: string, opts: { kind?: string; title?: string; content?: string } = {}) => {
    const label = type === 'doc' ? (DOC_TEMPLATES[opts.kind ?? 'doc']?.label ?? 'Document') : type === 'board' ? 'System design board' : 'ERD'
    const title = opts.title ?? await ask({ title: `New ${label.toLowerCase()}`, message: dir ? `In ${dir}/` : undefined, input: true, placeholder: 'Title', ok: 'Create' })
    if (!title) return
    try {
      const kind = type === 'doc' ? (opts.kind ?? 'doc') : undefined
      const content = type === 'doc' ? (opts.content ?? DOC_TEMPLATES[kind!]?.body(title) ?? `# ${title}\n\n`) : undefined
      const created = await api.create({ type, title, kind, content, path: dir ? `${dir}/` : undefined })
      if (type === 'doc') localStorage.setItem('jdc:docMode', kind === 'doc' || kind === 'note' ? 'rich' : localStorage.getItem('jdc:docMode') || 'read')
      openPath(created.path)
    } catch (e) { toast(`Could not create: ${(e as Error).message}`, 'error') }
  }, [ask, openPath, toast])

  /** Save tables read from MySQL code as a new ERD and open it. */
  const importErd = useCallback(async ({ entities, relationships }: ErdImport, title: string) => {
    try {
      const created = await api.create({ type: 'erd', title, data: { entities, relationships } })
      setImporting(false)
      openPath(created.path)
      toast(`Imported ${count(entities.length, 'table')} into ${created.path}.`, 'info')
    } catch (e) { toast(`Could not import: ${(e as Error).message}`, 'error') }
  }, [openPath, toast])

  const activeTab = groups[focused]?.tabs.find((t) => t.key === groups[focused].active)
  const activeEntry = activeTab ? entries.get(activeTab.path) : undefined

  // With many tabs, the one just opened may be outside the row.
  useEffect(() => { document.querySelectorAll('.tab.active').forEach((t) => t.scrollIntoView({ block: 'nearest', inline: 'nearest' })) }, [groups])
  useEffect(() => { reviewShown.current = groups.some((g) => g.tabs.some((t) => t.key === g.active && t.view === 'review')) }, [groups])

  const saveActive = useCallback(async () => { await commitField(); if (activeTab) await savers.current.get(activeTab.uid)?.() }, [activeTab])
  const splitRight = useCallback(() => { if (activeTab) openPath(activeTab.path, { view: activeTab.view, group: 1 }) }, [activeTab, openPath])

  /** Ask about unsaved edits before something that would lose or miss them. True means go on. */
  const askSave = useCallback(async (title: string, ok: string, alt = 'Discard changes') => {
    await commitField()
    const n = dirtyNow.current.size
    if (!n) return true
    const ans = await ask({ title, message: `${n} file${n > 1 ? 's have' : ' has'} unsaved changes.`, ok, alt })
    if (ans !== 'ok') return ans !== null
    await saveAll()
    if (dirtyNow.current.size) toast('Some changes could not be saved, so nothing else was done.', 'error')
    return !dirtyNow.current.size
  }, [ask, saveAll, toast])

  /** Open another folder. Ask about unsaved changes first, unless that has just been done. */
  const openFolder = useCallback(async (path: string, opts: Parameters<typeof api.open>[1] = {}, asked = false) => {
    if (!asked && !(await askSave(`Open ${path}?`, 'Save and open'))) return false
    switching.current = true
    try { await api.open(path, opts); await refresh() } finally { switching.current = false }
    return true
  }, [askSave, refresh])

  /** Save the whole workspace as one HTML file. It is made from the files on disk, so ask about unsaved edits first. */
  const exporting = useRef(false)
  const exportHtml = useCallback(async () => {
    const ws = status?.workspace
    if (!ws || exporting.current) return
    exporting.current = true
    try {
      if (!(await askSave('Save before exporting?', 'Save and export', 'Export without them'))) return
      const out = await exportProject(ws.name)
      download(out.fileName, out.html, 'text/html')
      // The desktop app reports the finished download itself, with its folder.
      if (!status.desktop) toast(`Exported ${out.items} item${out.items === 1 ? '' : 's'} to ${out.fileName}`)
    } catch (e) { toast(`Export failed: ${(e as Error).message}`, 'error') } finally { exporting.current = false }
  }, [status, askSave, toast])
  const togglePanel = (p: Panel) => setPanel((cur) => (cur === p ? null : p))

  const commands: Command[] = useMemo(() => [
    { id: 'new-doc', label: 'New: Document', hint: 'Alt+N', run: () => newItem('doc', 'docs') },
    ...Object.entries(DOC_TEMPLATES).filter(([k]) => k !== 'doc').map(([k, t]) => ({ id: `new-${k}`, label: `New: ${t.label}`, run: () => newItem('doc', 'docs', { kind: k }) })),
    { id: 'new-board', label: 'New: System design board', run: () => newItem('board', 'boards') },
    { id: 'new-erd', label: 'New: ERD (entity-relationship diagram)', run: () => newItem('erd', 'models') },
    { id: 'import-mysql', label: 'New: ERD from MySQL code (import)', run: () => setImporting(true) },
    { id: 'open-folder', label: 'File: Open or create folder…', run: () => setPicker(true) },
    { id: 'save', label: 'File: Save', hint: 'Ctrl+S', run: saveActive },
    { id: 'save-all', label: 'File: Save all', run: saveAll },
    { id: 'export-html', label: 'File: Export project as one HTML file', run: exportHtml },
    { id: 'close', label: 'View: Close editor', hint: 'Alt+W', run: () => activeTab && closeTab(activeTab.key) },
    { id: 'split', label: 'View: Split editor right', hint: 'Ctrl+\\', run: splitRight },
    { id: 'history', label: 'File: Show history of current file', run: () => activeTab && openPath(activeTab.path, { view: 'history' }) },
    ...(activeEntry && ['doc', 'board', 'erd'].includes(activeEntry.type) ? [{ id: 'pack', label: 'Agents: Make a pack of this item', run: () => setPacking(activeEntry.path) }] : []),
    { id: 'graph', label: 'View: Open workspace graph', run: () => openPath(GRAPH_PATH, { view: 'graph' }) },
    { id: 'trace', label: 'View: Open traceability report', run: () => openPath(TRACE_PATH, { view: 'trace' }) },
    { id: 'review', label: 'View: Review agent changes', run: openReview },
    { id: 'timeline', label: 'View: Open timeline', run: () => openPath(TIMELINE_PATH, { view: 'timeline' }) },
    ...(activeEntry?.id && ['doc', 'board', 'erd'].includes(activeEntry.type) ? [{ id: 'note-this', label: 'Timeline: Note this (write an entry about the open item)', run: () => noteThis(openPath, activeEntry.id!) }] : []),
    { id: 'code-scan', label: 'Code: Scan the code and compare it with the canvas', run: openScan },
    { id: 'library', label: 'View: Open Library (architecture examples)', run: () => openPath(LIBRARY_PATH, { view: 'library' }) },
    { id: 'sidebar', label: 'View: Toggle side bar', hint: 'Ctrl+B', run: () => setPanel((p) => (p ? null : 'explorer')) },
    { id: 'theme', label: `Preferences: Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`, run: () => setTheme((t) => (t === 'dark' ? 'light' : 'dark')) },
    ...PANELS.map((p) => ({ id: `show-${p.id}`, label: `View: Show ${p.label}`, hint: p.key, run: () => setPanel(p.id) })),
    { id: 'agents-md', label: 'Agents: Open AGENTS.md', run: () => (entries.has('AGENTS.md') ? openPath('AGENTS.md') : api.init().then(refresh).then(() => openPath('AGENTS.md'))) },
    { id: 'access', label: `Agents: Turn agent access ${status?.agentAccess ? 'off' : 'on'}`, run: () => api.setAccess(!status?.agentAccess).then(refresh) },
    { id: 'review-mode', label: `Agents: ${status?.agentReview ? 'Let agents change files without review' : 'Review agent changes first'}`, run: () => api.setReview(!status?.agentReview).then(refresh) },
    { id: 'init', label: 'Workspace: Add jdc.json, AGENTS.md and standard folders', run: () => api.init().then(refresh) },
    { id: 'reload', label: 'Workspace: Reload from disk', run: refresh },
  ], [newItem, saveActive, saveAll, exportHtml, activeTab, activeEntry, closeTab, splitRight, openPath, openReview, openScan, theme, entries, status?.agentAccess, status?.agentReview, refresh])

  // Global shortcuts. Browser-reserved ones (Ctrl+W/N/T) have Alt alternatives.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey
      const k = letterOf(e)
      if ((mod && e.shiftKey && k === 'p') || e.key === 'F1') { e.preventDefault(); setPalette('commands') }
      else if (mod && !e.shiftKey && k === 'p') { e.preventDefault(); setPalette('files') }
      else if (mod && e.shiftKey && k === 'f') { e.preventDefault(); setPanel('search') }
      else if (mod && e.shiftKey && k === 'e') { e.preventDefault(); setPanel('explorer') }
      else if (mod && !e.shiftKey && k === 'b') { if (!(e.target as HTMLElement).closest('.ProseMirror')) { e.preventDefault(); setPanel((p) => (p ? null : 'explorer')) } }
      else if (mod && e.key === '\\') { e.preventDefault(); splitRight() }
      else if ((e.altKey && k === 'w') || (mod && k === 'w')) { e.preventDefault(); if (activeTab) closeTab(activeTab.key) }
      else if (e.altKey && k === 'n') { e.preventDefault(); newItem('doc', 'docs') }
      else if (mod && k === 's') { e.preventDefault(); if (e.shiftKey) saveAll(); else saveActive() }
      else if (mod && e.key === 'Tab') {
        e.preventDefault()
        const g = groups[focused]
        if (!g?.tabs.length) return
        const i = g.tabs.findIndex((t) => t.key === g.active)
        const n = g.tabs[(i + (e.shiftKey ? -1 : 1) + g.tabs.length) % g.tabs.length]
        setGroups((gs) => gs.map((x, j) => (j === focused ? { ...x, active: n.key } : x)))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [groups, focused, activeTab, closeTab, splitRight, saveActive, saveAll, newItem])

  // Requests from the desktop app's window (desktop/app/src/main.rs).
  const windowAsking = useRef(false)
  useEffect(() => onEvent(async (e) => {
    if (e.type === 'download') toast(e.ok ? `Saved ${e.path ?? 'to your Downloads folder'}` : 'The download failed.', e.ok ? 'info' : 'error')
    if (e.type !== 'close-request' && e.type !== 'open-request') return
    if (e.type === 'close-request') { await commitField(); if (dirtyNow.current.size) api.window({ close: false }).catch(() => {}) }
    if (windowAsking.current) return // the question is already on screen
    windowAsking.current = true
    try {
      if (e.type === 'close-request') {
        if (await askSave('Close Data Canvas?', 'Save and close')) await api.window({ close: true })
      } else if (e.path && (dirtyNow.current.size ? await askSave(`Open ${e.path}?`, 'Save and open') : await ask({ title: 'Open this folder?', message: e.path, ok: 'Open' }))) {
        await openFolder(e.path, {}, true)
      }
    } catch (err) { toast((err as Error).message, 'error') } finally { windowAsking.current = false }
  }), [ask, askSave, openFolder, toast])

  // Browsers zoom by themselves; the desktop window leaves it to the page.
  const desktop = status?.desktop === true
  useEffect(() => {
    if (!desktop) return
    const set = (z: number) => { localStorage.setItem('jdc:zoom', String(z)); api.window({ zoom: z }).catch(() => {}) }
    const now = () => Number(localStorage.getItem('jdc:zoom')) || 1
    if (now() !== 1) set(now())
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return
      const step = e.key === '+' || e.key === '=' ? 0.1 : e.key === '-' ? -0.1 : e.key === '0' ? 0 : null
      if (step === null) return
      e.preventDefault()
      set(step ? Math.min(3, Math.max(0.5, Math.round((now() + step) * 10) / 10)) : 1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [desktop])

  // Warn before leaving with unsaved documents.
  useEffect(() => {
    const h = (e: BeforeUnloadEvent) => { if (dirty.size) { e.preventDefault(); e.returnValue = '' } }
    window.addEventListener('beforeunload', h)
    return () => window.removeEventListener('beforeunload', h)
  }, [dirty])

  const startResize = (e: React.MouseEvent) => {
    const x0 = e.clientX, w0 = sideW
    const move = (ev: MouseEvent) => setSideW(Math.max(170, Math.min(600, w0 + ev.clientX - x0)))
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); localStorage.setItem('jdc:sideW', String(sideW)) }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  if (bootError) return <div className="welcome"><h1>J-D-C</h1><p className="sev-error">Cannot reach the local J-D-C service: {bootError}</p><p>Start it with <code>start.sh</code> (Linux/macOS) or <code>start.bat</code> (Windows) and reload this page.</p></div>
  if (!status) return <div className="welcome"><p className="muted">Starting…</p></div>

  const ctx: AppCtx = { status, tree, entries, byId, groups, focused, dirty, theme, openPath, closeTab, setDirty, registerSaver, toast, ask, refresh, runCommand: (id) => commands.find((c) => c.id === id)?.run(), newItem, makePack: setPacking, scan }
  const ws = status.workspace
  const errorCount = problems.filter((p) => p.severity === 'error').length
  // A stale item whose differences the scan lists is one thing to look at, not two.
  const codeCount = scan.count + tree.files.filter((f) => f.stale && !scan.items.has(f.path)).length
  const warnCount = problems.length - errorCount

  const renderEditor = (t: Tab, active: boolean) => {
    if (t.view === 'history') return <HistoryView tab={t} active={active} />
    if (t.view === 'graph') return <GraphView tab={t} active={active} />
    if (t.view === 'trace') return <TraceView />
    if (t.view === 'review') return <ReviewView />
    if (t.view === 'timeline') return <TimelineView />
    if (t.view === 'library') return <LibraryView />
    if (t.view === 'scan') return <ScanView />
    const type = entries.get(t.path)?.type ?? (t.path.endsWith('.board.json') ? 'board' : t.path.endsWith('.erd.json') ? 'erd' : /\.(md|markdown)$/i.test(t.path) ? 'doc' : 'file')
    if (type === 'timeline') return <TimelineView only={t.path} />
    if (type === 'doc') return <DocEditor tab={t} active={active} />
    if (type === 'board' || type === 'erd') return <Drawing tab={t} active={active} type={type} />
    return <FileEditor tab={t} active={active} />
  }

  return (
    <Ctx.Provider value={ctx}>
      <div className="app">
        <header className="titlebar">
          <div className="brand"><Icon name="logo" />J-D-C</div>
          <nav className="menu" aria-label="Menu">
            <button onClick={() => setPicker(true)}>Open…</button>
            {ws && <button onClick={() => newItem('doc', 'docs')}>New doc</button>}
            {ws && <button onClick={() => newItem('board', 'boards')}>New board</button>}
            {ws && <button onClick={() => newItem('erd', 'models')}>New ERD</button>}
            {ws && <button title="Save the whole project as one HTML file that anyone can open" onClick={exportHtml}>Export</button>}
          </nav>
          <div className="center"><button className="search" onClick={() => setPalette('files')}><Icon name="search" size={14} />{ws ? ws.name : 'J-D-C'} <span style={{ opacity: .7 }}>— Ctrl+P</span></button></div>
          <button className="icon-btn" title="Command palette (Ctrl+Shift+P)" onClick={() => setPalette('commands')}><Icon name="palette" /></button>
          <button className="icon-btn" title="Toggle theme" onClick={() => setTheme((t) => (t === 'dark' ? 'light' : 'dark'))}><Icon name={theme === 'dark' ? 'sun' : 'moon'} /></button>
        </header>

        {!ws ? (
          <div className="no-folder"><Welcome recent={status.recent} cli={status.cli} hasWorkspace={false} onPick={() => setPicker(true)} onOpenRecent={(p) => openFolder(p).catch((e) => toast(e.message, 'error'))} /></div>
        ) : (
          <div className={`main${panel ? '' : ' no-side'}`} style={{ ['--sidebar-w' as string]: `${sideW}px` }}>
            <nav className="activitybar" aria-label="Views">
              {PANELS.map((p) => (
                <button key={p.id} className={panel === p.id ? 'on' : ''} title={`${p.label}${p.key ? ` (${p.key})` : ''}`} aria-label={p.label} aria-pressed={panel === p.id} onClick={() => togglePanel(p.id)}>
                  <Icon name={p.icon} />
                  {p.id === 'problems' && problems.length > 0 && <span className="badge">{problems.length}</span>}
                  {p.id === 'code' && codeCount > 0 && <span className="badge">{codeCount}</span>}
                </button>
              ))}
              <button title="Review agent changes" aria-label={`Review agent changes${proposal ? `, ${proposal.changes.length} waiting` : ''}`} onClick={openReview}><Icon name="review" />{proposal && <span className="badge">{proposal.changes.length}</span>}</button>
              <button title="Timeline: what changed and why" aria-label="Timeline" onClick={() => openPath(TIMELINE_PATH, { view: 'timeline' })}><Icon name="timeline" /></button>
              <button title="Workspace graph" aria-label="Workspace graph" onClick={() => openPath(GRAPH_PATH, { view: 'graph' })}><Icon name="graph" /></button>
              <button title="Traceability report" aria-label="Traceability report" onClick={() => openPath(TRACE_PATH, { view: 'trace' })}><Icon name="trace" /></button>
              <button title="Library: architecture examples" aria-label="Library" onClick={() => openPath(LIBRARY_PATH, { view: 'library' })}><Icon name="library" /></button>
              <span className="spacer" />
              <button title="Commands (Ctrl+Shift+P)" aria-label="Commands" onClick={() => setPalette('commands')}><Icon name="gear" /></button>
            </nav>
            <aside className="sidebar">
              {panel === 'explorer' && <Explorer />}
              {panel === 'search' && <SearchPanel />}
              {panel === 'links' && <LinksPanel />}
              {panel === 'code' && <CodePanel />}
              {panel === 'problems' && <ProblemsPanel problems={problems} />}
              {panel === 'agents' && <AgentsPanel />}
              {panel === 'trash' && <TrashPanel />}
              <div className="resizer" onMouseDown={startResize} />
            </aside>
            <main className="editor-area">
              {groups.map((g, gi) => (
                <section key={g.id} className={`group${gi === focused ? ' focused' : ''}`} onMouseDownCapture={() => gi !== focused && setFocused(gi)} onFocusCapture={() => gi !== focused && setFocused(gi)}>
                  <div className="tabs" role="tablist">
                    {g.tabs.map((t) => {
                      const e = entries.get(t.path)
                      const whole = WORKSPACE_VIEWS[t.path]
                      const ic = whole ? { name: whole.icon, color: whole.color } : fileIcon(t.path, e?.type)
                      const name = whole ? whole.name : t.view === 'history' ? `History: ${t.path.split('/').pop()}` : (e && ['doc', 'board', 'erd', 'timeline'].includes(e.type) ? e.title : t.path.split('/').pop())
                      return (
                        <div key={t.key} role="tab" aria-selected={g.active === t.key} className={`tab${g.active === t.key ? ' active' : ''}${dirty.has(t.uid) ? ' dirty' : ''}`} title={t.path}
                          onClick={() => setGroups((gs) => gs.map((x, j) => (j === gi ? { ...x, active: t.key } : x)))}
                          onMouseDown={(ev) => { if (ev.button === 1) { ev.preventDefault(); closeTab(t.key, gi) } }}
                          draggable={!whole} onDragStart={(ev) => ev.dataTransfer.setData('application/jdc-path', t.path)}>
                          <span className="ficon" style={{ color: ic.color }}><Icon name={t.view === 'history' ? 'history' : ic.name} /></span>
                          <span className={`label${!e && t.view === 'item' ? ' deleted' : ''}`}>{name}</span>
                          <button className="x" aria-label={`Close ${name}`} onClick={(ev) => { ev.stopPropagation(); closeTab(t.key, gi) }}><span className="close"><Icon name="close" /></span><span className="dirtydot"><Icon name="dot" /></span></button>
                        </div>
                      )
                    })}
                    <div className="tab-actions">
                      {g.active && <button className="icon-btn" title="Split editor right (Ctrl+\)" onClick={splitRight}><Icon name="split" /></button>}
                      {gi > 0 && <button className="icon-btn" title="Close group" onClick={() => closeGroup(g)}><Icon name="close" /></button>}
                    </div>
                  </div>
                  {(() => {
                    const t = g.tabs.find((x) => x.key === g.active)
                    if (!t) return null
                    if (WORKSPACE_VIEWS[t.path]) return <div className="breadcrumbs"><span>{WORKSPACE_VIEWS[t.path].name}</span></div>
                    const parts = t.path.split('/')
                    const item = entries.get(t.path)
                    return <div className="breadcrumbs">{parts.map((p, i) => <span key={i} style={{ display: 'contents' }}>{i > 0 && <span className="sep">›</span>}<span>{p}</span></span>)}{entries.get(t.path)?.id && !entries.get(t.path)!.id!.startsWith('path:') && <span className="mono" style={{ marginLeft: 'auto', opacity: .7 }}>{entries.get(t.path)!.id}</span>}{item?.id && t.view === 'item' && ['doc', 'board', 'erd'].includes(item.type) && <button className="btn secondary small note-this" title="Write a timeline entry about this" onClick={() => noteThis(openPath, item.id!)}>Note this</button>}</div>
                  })()}
                  <div className="editor-host">
                    {gi === 0 && !proposal && g.active !== SCAN_PATH && <ScanOffer />}
                    {!g.tabs.length && <Welcome recent={status.recent} cli={status.cli} hasWorkspace onImport={() => setImporting(true)} onScan={openScan} onNew={(t) => newItem(t, t === 'doc' ? 'docs' : t === 'board' ? 'boards' : 'models')} onPick={() => setPicker(true)} onOpenRecent={(p) => openFolder(p).catch((e) => toast(e.message, 'error'))} />}
                    {g.tabs.map((t) => <div key={t.uid} className={`pane${g.active === t.key ? '' : ' hidden'}`}>{t.view === 'item' && proposal?.changes.some((c) => (c.from ?? c.path) === t.path) && <div className="banner info"><Icon name="robot" size={18} /><span className="grow">{proposal.by === 'scan' ? 'The code scan wants to change this.' : 'An agent wants to change this.'} What you see here is the current version.</span><button className="btn small" onClick={openReview}>Review</button></div>}{t.view === 'item' && entries.get(t.path)?.stale && <StaleBanner path={t.path} onShow={() => setPanel('code')} />}{renderEditor(t, g.active === t.key && gi === focused)}</div>)}
                  </div>
                </section>
              ))}
            </main>
          </div>
        )}

        <footer className="statusbar">
          <div className="start">
            {ws ? <button className="item ws" title={ws.root} onClick={() => setPicker(true)}><Icon name="folder" /><span>{ws.name}</span></button> : <span className="item">No folder open</span>}
            {ws && <button className="item" title="Problems" onClick={() => setPanel('problems')}><Icon name="error" />{errorCount}<Icon name="warning" />{warnCount}</button>}
            {!connected && <span className="item alert"><Icon name="sync" />Reconnecting to the J-D-C service…</span>}
            {ws && !ws.watching && <span className="item" title={ws.watchError ?? ''}>Polling for file changes</span>}
          </div>
          <div className="end">
            {dirty.size > 0 && <span className="item">{dirty.size} unsaved</span>}
            {activeEntry && <span className="item type">{activeEntry.type === 'doc' ? 'Markdown' : activeEntry.type === 'board' ? 'Board' : activeEntry.type === 'erd' ? 'ERD' : activeEntry.type === 'timeline' ? 'Timeline entry' : 'File'}{activeEntry.status ? ` · ${activeEntry.status}` : ''}</span>}
            {activeEntry && <span className="item mono rev" title="Revision (content hash) used to detect conflicting changes">rev {activeEntry.rev?.slice(0, 7)}</span>}
            {ws && <button className="item" title="Agents can use the jdc CLI while this is on. Click to toggle." onClick={() => api.setAccess(!status.agentAccess).then(refresh)}><Icon name="robot" />Agents {status.agentAccess ? 'on' : 'off'}</button>}
            <span className="item version">J-D-C {status.version}</span>
          </div>
        </footer>
      </div>

      {palette && <Palette mode={palette} files={tree.files.filter((f) => f.type !== 'workspace')} commands={commands} onClose={() => setPalette(null)} onOpen={(p) => openPath(p)} />}
      {importing && ws && <ImportSqlDialog titled onImport={importErd} onClose={() => setImporting(false)} />}
      {packing && ws && <PackDialog path={packing} onClose={() => setPacking(null)} />}
      {picker && <FolderPicker start={ws?.root} onClose={() => setPicker(false)} onOpen={openFolder} />}
      {/* Last, because the other dialogs ask questions too. */}
      {asking && <AskDialog opts={asking.opts} onDone={(v) => { asking.resolve(v); setAsking(null) }} />}
      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>
            <Icon name={t.kind === 'error' ? 'error' : t.kind === 'agent' ? 'robot' : 'info'} size={16} />
            <span style={{ flex: 1 }}>{t.text}</span>
            {t.action && <button className="btn small" onClick={() => { t.action!.run(); setToasts((x) => x.filter((y) => y.id !== t.id)) }}>{t.action.label}</button>}
          </div>
        ))}
      </div>
    </Ctx.Provider>
  )
}

export type { Entry }
