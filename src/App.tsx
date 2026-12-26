/**
 * J-D-C shell: title bar with the menus and the views of the whole project, the
 * side bar with its panels on top, editor groups with tabs and the open file's
 * actions, status bar, command palette and dialogs (the look is in index.css).
 *
 * Data flow:
 *   - On start the UI asks the local service for its status and the open
 *     workspace's file tree, then subscribes to live change events.
 *   - Any change event (from this UI, the jdc CLI, or files edited directly)
 *     refreshes the tree and problems; open editors reload themselves
 *     (see useItem).
 *   - Open tabs and layout are remembered per workspace in localStorage
 *     ("jdc:layout:<folder>"); a theme that was picked in
 *     "jdc:colours" (dark until then).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, buildGoesOn, connectEvents, holdWrites, initToken, onEvent, type Build, type Entry, type Problem, type ReviewInfo, type Status, type Tree } from './api'
import { Ctx, pendingAnchor, useApp, type AppCtx, type AskOptions, type Group, type Tab, type Toast } from './state'
import { Icon, fileIcon, folderIcon } from './icons'
import { WindowBar, WindowButtons } from './shell/WindowBar'
import { ContextMenu, MenuBar, type MenuItem } from './shell/Menu'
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
import { BuildDialog, type BuildAsk } from './code/BuildDialog'
import { GraphView } from './editors/GraphView'
import { TraceView } from './editors/TraceView'
import { ReviewView } from './review/ReviewView'
import { LibraryView } from './library/LibraryView'
import { ScanView } from './scan/ScanView'
import { ScanOffer } from './scan/ScanOffer'
import { useScan } from './scan/useScan'
import { MoveOverDialog } from './shell/MoveOver'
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

/** The views of the whole project, in the title bar and the View menu. */
const VIEWS: { path: string; view: Tab['view']; label: string }[] = [
  { path: REVIEW_PATH, view: 'review', label: 'Review agent changes' },
  { path: TIMELINE_PATH, view: 'timeline', label: 'Timeline' },
  { path: GRAPH_PATH, view: 'graph', label: 'Workspace graph' },
  { path: TRACE_PATH, view: 'trace', label: 'Traceability report' },
  { path: LIBRARY_PATH, view: 'library', label: 'Library' },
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
  const [theme, setTheme] = useState<'dark' | 'light'>(() => (localStorage.getItem('jdc:colours') === 'light' ? 'light' : 'dark'))
  const [menu, setMenu] = useState<{ at: { x: number; y: number }; items: MenuItem[] } | null>(null)
  const [dropAt, setDropAt] = useState<string | null>(null) // the tab or group that a dragged file is over
  const [palette, setPalette] = useState<'files' | 'commands' | null>(null)
  const [asking, setAsking] = useState<{ opts: AskOptions; resolve: (v: string | null) => void } | null>(null)
  const [picker, setPicker] = useState(false)
  const [importing, setImporting] = useState(false)
  const [movingOver, setMovingOver] = useState(false)
  const [packing, setPacking] = useState<string | null>(null)
  /** "Build this": the box asked about, or 'now' to look at the build itself. */
  const [building, setBuilding] = useState<BuildAsk | 'now' | null>(null)
  const [build, setBuild] = useState<Build | null>(null)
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

  useEffect(() => { document.documentElement.dataset.theme = theme }, [theme])
  const toggleTheme = useCallback(() => setTheme((t) => { const next = t === 'dark' ? 'light' : 'dark'; localStorage.setItem('jdc:colours', next); return next }), [])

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
    if (e.type === 'changed' && e.actor === 'agent' && e.path && !/^(jdc\/)?(links\.json$|pins\/)/.test(e.path)) {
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
      // Agents edit code directly, and Review shows that. Only the canvas has to go through review.
      if (e.type === 'changed' && e.actor === 'outside' && e.path && /^jdc\/|\.(md|markdown|board\.json|erd\.json)$/i.test(e.path) && proposalNow.current) toast(`${e.path} was changed directly, not through review.`, 'info', { label: 'History', run: () => openHistoryRef.current(e.path!) })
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

  // A build: follow it, and say when it ended without anything new in Review (that has its own message).
  const buildNow = useRef(build)
  const buildShown = useRef(false)
  useEffect(() => { buildNow.current = build }, [build])
  useEffect(() => { buildShown.current = building !== null }, [building])
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null
    const off = onEvent((e) => {
      if (!['build', 'hello', 'workspace'].includes(e.type) || timer) return
      timer = setTimeout(async () => {
        timer = null
        const last = buildNow.current
        const now = await api.build().catch(() => last)
        setBuild(now)
        if (!now?.result || !buildGoesOn(last) || buildShown.current || now.result.review) return
        const how = { done: 'is built', failed: 'could not be built', stopped: 'was stopped' }[now.state as 'done']
        toast(`"${now.label}" ${how}.`, now.state === 'failed' ? 'error' : 'agent', { label: 'Show', run: () => setBuilding('now') })
      }, 150)
    })
    return () => { off(); if (timer) clearTimeout(timer) }
  }, [toast])

  // Persist tabs per workspace (restored in refresh).
  const root = status?.workspace?.root ?? null
  const home = status?.workspace?.home ?? ''
  const oldLayout = status?.workspace?.oldLayout === true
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

  /** Close several tabs of one group ("Close others"). */
  const closeTabs = useCallback(async (group: Group, tabs: Tab[]) => {
    if (!tabs.length || !(await mayClose(tabs))) return
    const gone = new Set(tabs.map((t) => t.uid))
    const empties = groups.length > 1 && gone.size === group.tabs.length
    setGroups((gs) => {
      const next = gs.map((g) => { const left = g.tabs.filter((t) => !gone.has(t.uid)); return left.length === g.tabs.length ? g : { ...g, tabs: left, active: left.some((t) => t.key === g.active) ? g.active : left[left.length - 1]?.key ?? null } })
      return empties ? next.filter((g) => g.tabs.length || g.id !== group.id) : next
    })
    if (empties) setFocused(0)
  }, [groups.length, mayClose])

  const closeGroup = useCallback(async (group: Group) => {
    if (!(await mayClose(group.tabs))) return
    setGroups((gs) => (gs.length > 1 ? gs.filter((g) => g.id !== group.id) : gs))
    setFocused(0)
  }, [mayClose])

  const newItem = useCallback(async (type: 'doc' | 'board' | 'erd', dir?: string, opts: { kind?: string; title?: string; content?: string } = {}) => {
    const label = type === 'doc' ? (DOC_TEMPLATES[opts.kind ?? 'doc']?.label ?? 'Document') : type === 'board' ? 'System design board' : 'ERD'
    const title = opts.title ?? await ask({ title: `New ${label.toLowerCase()}`, message: `In ${dir ?? home + (type === 'doc' ? 'docs' : type === 'board' ? 'boards' : 'models')}/`, input: true, placeholder: 'Title', ok: 'Create' })
    if (!title) return
    try {
      const kind = type === 'doc' ? (opts.kind ?? 'doc') : undefined
      const content = type === 'doc' ? (opts.content ?? DOC_TEMPLATES[kind!]?.body(title) ?? `# ${title}\n\n`) : undefined
      const created = await api.create({ type, title, kind, content, path: dir ? `${dir}/` : undefined })
      if (type === 'doc') localStorage.setItem('jdc:docMode', kind === 'doc' || kind === 'note' ? 'rich' : localStorage.getItem('jdc:docMode') || 'read')
      openPath(created.path)
    } catch (e) { toast(`Could not create: ${(e as Error).message}`, 'error') }
  }, [ask, openPath, toast, home])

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

  // With many tabs, the active one may be outside the row: just opened, or pushed out when the row got narrower.
  useEffect(() => {
    const show = () => document.querySelectorAll('.tab.active').forEach((t) => t.scrollIntoView({ block: 'nearest', inline: 'nearest' }))
    show()
    window.addEventListener('resize', show)
    return () => window.removeEventListener('resize', show)
  }, [groups, panel])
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
    { id: 'new-doc', label: 'New: Document', hint: 'Alt+N', run: () => newItem('doc') },
    ...Object.entries(DOC_TEMPLATES).filter(([k]) => k !== 'doc').map(([k, t]) => ({ id: `new-${k}`, label: `New: ${t.label}`, run: () => newItem('doc', undefined, { kind: k }) })),
    { id: 'new-board', label: 'New: System design board', run: () => newItem('board') },
    { id: 'new-erd', label: 'New: ERD (entity-relationship diagram)', run: () => newItem('erd') },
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
    { id: 'theme', label: `Preferences: Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`, run: toggleTheme },
    ...PANELS.map((p) => ({ id: `show-${p.id}`, label: `View: Show ${p.label}`, hint: p.key, run: () => setPanel(p.id) })),
    { id: 'agents-md', label: 'Agents: Open AGENTS.md', run: () => (entries.has('AGENTS.md') ? openPath('AGENTS.md') : api.init().then(refresh).then(() => openPath('AGENTS.md'))) },
    { id: 'access', label: `Agents: Turn agent access ${status?.agentAccess ? 'off' : 'on'}`, run: () => api.setAccess(!status?.agentAccess).then(refresh) },
    { id: 'review-mode', label: `Agents: ${status?.agentReview ? 'Let agents change files without review' : 'Review agent changes first'}`, run: () => api.setReview(!status?.agentReview).then(refresh) },
    { id: 'init', label: 'Workspace: Add the jdc folder and AGENTS.md', run: () => api.init().then(refresh) },
    ...(oldLayout ? [{ id: 'move-over', label: 'Workspace: Move J-D-C\'s files into the jdc folder…', run: () => setMovingOver(true) }] : []),
    { id: 'reload', label: 'Workspace: Reload from disk', run: refresh },
  ], [newItem, saveActive, saveAll, exportHtml, toggleTheme, activeTab, activeEntry, closeTab, splitRight, openPath, openReview, openScan, theme, entries, oldLayout, status?.agentAccess, status?.agentReview, refresh])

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
      else if (e.altKey && k === 'n') { e.preventDefault(); newItem('doc') }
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
    if (e.type === 'close-request') { await commitField(); if (dirtyNow.current.size || buildGoesOn(buildNow.current)) api.window({ close: false }).catch(() => {}) }
    if (windowAsking.current) return // the question is already on screen
    windowAsking.current = true
    try {
      if (e.type === 'close-request') {
        if (buildGoesOn(buildNow.current) && !(await ask({ title: 'Stop the build and close?', message: `${buildNow.current!.agent} is still building "${buildNow.current!.label}". Closing the app stops it. The files it wrote stay.`, ok: 'Stop and close', danger: true }))) return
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
    const set = (z: number) => { localStorage.setItem('jdc:zoom', String(z)); document.documentElement.style.setProperty('--zoom', String(z)); api.window({ zoom: z }).catch(() => {}) }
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
  if (!status) return <div className="app"><WindowBar><span className="center" /><WindowButtons /></WindowBar><div className="welcome"><p className="muted">Starting…</p></div></div>

  const ctx: AppCtx = { status, tree, entries, byId, groups, focused, dirty, theme, openPath, closeTab, setDirty, registerSaver, toast, ask, refresh, runCommand: (id) => commands.find((c) => c.id === id)?.run(), newItem, makePack: setPacking, buildBox: (what) => setBuilding(buildGoesOn(build) ? 'now' : what), openReview, showCode: () => setPanel('code'), scan }
  const ws = status.workspace
  const errorCount = problems.filter((p) => p.severity === 'error').length
  // A stale item whose differences the scan lists is one thing to look at, not two.
  const codeCount = scan.count + tree.files.filter((f) => f.stale && !scan.items.has(f.path)).length
  const warnCount = problems.length - errorCount

  // ---- what can be pressed at the top. Everything here is also a command, so the command list has it all.
  const cmd = (id: string, icon: string, label?: string): MenuItem => { const c = commands.find((x) => x.id === id)!; return { label: label ?? c.label.replace(/^\w+: /, ''), hint: c.hint, icon, run: c.run } }
  const menus = [
    { label: 'File', items: [cmd('open-folder', 'folderOpen'), ...(ws ? ['sep' as const, cmd('save', 'save'), cmd('save-all', 'save'), 'sep' as const, cmd('export-html', 'upload', 'Export as one HTML file'), 'sep' as const, cmd('reload', 'refresh')] : [])] },
    ...(ws ? [
      { label: 'New', items: [cmd('new-doc', 'doc'), cmd('new-board', 'board'), cmd('new-erd', 'erd', 'ERD'), cmd('import-mysql', 'database'), 'sep' as const, ...Object.keys(DOC_TEMPLATES).filter((k) => k !== 'doc').map((k) => cmd(`new-${k}`, 'noteAdd'))] },
      { label: 'View', items: [...VIEWS.map((v) => ({ label: v.label, icon: WORKSPACE_VIEWS[v.path].icon, run: () => openPath(v.path, { view: v.view }) })), cmd('code-scan', 'code'), 'sep' as const, ...PANELS.map((p) => ({ label: p.label, hint: p.key, icon: p.icon, run: () => setPanel(p.id) })), 'sep' as const, cmd('sidebar', panel ? 'sidebarOpen' : 'sidebar'), cmd('split', 'split'), { label: theme === 'dark' ? 'Light theme' : 'Dark theme', icon: theme === 'dark' ? 'sun' : 'moon', run: toggleTheme }] },
    ] : []),
  ]
  const under = (el: HTMLElement) => { const r = el.getBoundingClientRect(); return { x: r.left, y: r.bottom + 3 } }
  const isItem = (path: string) => { const e = entries.get(path); return e && ['doc', 'board', 'erd'].includes(e.type) ? e : undefined }

  const tabMenu = (g: Group, gi: number, t: Tab): MenuItem[] => {
    const at = g.tabs.indexOf(t), others = g.tabs.filter((x) => x !== t), right = g.tabs.slice(at + 1)
    return [
      { label: 'Close', icon: 'close', hint: 'Alt+W', run: () => closeTab(t.key, gi) },
      ...(others.length ? [{ label: 'Close others', run: () => closeTabs(g, others) }] : []),
      ...(right.length ? [{ label: 'Close to the right', run: () => closeTabs(g, right) }] : []),
      { label: 'Close all', run: () => closeTabs(g, g.tabs) },
      'sep',
      { label: gi === 0 ? 'Open to the side' : 'Open in the first group', icon: 'split', run: () => openPath(t.path, { view: t.view, group: gi === 0 ? 1 : 0 }) },
      ...(entries.has(t.path) ? fileMenu(t) : []),
    ]
  }
  const fileMenu = (t: Tab): MenuItem[] => [
    ...(t.view === 'item' ? [{ label: 'History', icon: 'history', run: () => openPath(t.path, { view: 'history' }) }] : []),
    ...(isItem(t.path) ? [{ label: 'Make a pack…', icon: 'pack', run: () => setPacking(t.path) }] : []),
    { label: 'Copy path', icon: 'copy', run: () => { navigator.clipboard?.writeText(t.path).then(() => toast('Copied the path.')).catch(() => {}) } },
    { label: 'Show in Explorer', icon: 'files', run: () => setPanel('explorer') },
  ]

  /** Drop a tab of this group to move it, or a file from the Explorer or another group to open it here. */
  const dropOnTabs = (ev: React.DragEvent, g: Group, gi: number, before?: Tab) => {
    setDropAt(null)
    ev.preventDefault()
    const uid = ev.dataTransfer.getData('application/jdc-tab'), path = ev.dataTransfer.getData('application/jdc-path')
    if (g.tabs.some((t) => t.uid === uid)) {
      // Only the order changes. A tab never moves to another group, because its editor would start again without the unsaved text.
      if (uid !== before?.uid) setGroups((gs) => gs.map((x) => {
        if (x.id !== g.id) return x
        const moved = x.tabs.find((t) => t.uid === uid)
        if (!moved) return x
        const from = x.tabs.indexOf(moved), to = before ? x.tabs.findIndex((t) => t.uid === before.uid) : x.tabs.length
        const rest = x.tabs.filter((t) => t !== moved)
        rest.splice(before ? to : from < to ? to - 1 : to, 0, moved)
        return { ...x, tabs: rest }
      }))
    } else if (entries.has(path)) openPath(path, { group: gi })
  }

  /** The buttons beside the tabs: what can be done with the file that is open below. */
  const fileActions = (g: Group, gi: number) => {
    const t = g.tabs.find((x) => x.key === g.active)
    if (!t && gi === 0) return null
    const item = t && t.view === 'item' ? isItem(t.path) : undefined
    const unsaved = t && dirty.has(t.uid)
    return (
      <div className="tab-actions" role="toolbar" aria-label="Actions for the open file">
        {t && entries.has(t.path) && t.view === 'item' && <button className={`icon-btn${unsaved ? ' go' : ''}`} disabled={!unsaved} title="Save (Ctrl+S)" aria-label="Save file" onClick={async () => { await commitField(); await savers.current.get(t.uid)?.() }}><Icon name="save" /></button>}
        {item?.id && <button className="icon-btn" title="Note this: write a timeline entry about it" aria-label="Note this" onClick={() => noteThis(openPath, item.id!)}><Icon name="noteAdd" /></button>}
        {t && entries.has(t.path) && t.view === 'item' && <button className="icon-btn spare" title="History" aria-label="History" onClick={() => openPath(t.path, { view: 'history', group: gi })}><Icon name="history" /></button>}
        {t && <button className="icon-btn spare" title="Split editor right (Ctrl+\)" aria-label="Split editor right" onClick={() => openPath(t.path, { view: t.view, group: 1 })}><Icon name="split" /></button>}
        {t && <button className="icon-btn" title="More" aria-label="More actions" aria-haspopup="menu" onClick={(ev) => setMenu({ at: under(ev.currentTarget), items: tabMenu(g, gi, t) })}><Icon name="more" /></button>}
        {gi > 0 && <button className="icon-btn" title="Close group" aria-label="Close group" onClick={() => closeGroup(g)}><Icon name="close" /></button>}
      </div>
    )
  }

  /** What is in a folder, as a menu. A folder in it opens its own. */
  const folderMenu = (dir: string, at: { x: number; y: number }): MenuItem[] => {
    const inDir = (p: string) => p.slice(0, Math.max(0, p.lastIndexOf('/'))) === dir
    return [
      ...tree.dirs.filter((d) => d && inDir(d)).sort().map((d) => ({ label: d.split('/').pop()!, icon: folderIcon(d, false), run: () => setMenu({ at, items: folderMenu(d, at) }) })),
      ...tree.files.filter((f) => inDir(f.path)).sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true })).map((f) => { const ic = fileIcon(f.path, f.type); return { label: isItem(f.path) ? f.title : f.path.split('/').pop()!, icon: ic.name, color: ic.color, run: () => openPath(f.path) } }),
    ]
  }
  const crumbs = (g: Group) => {
    const t = g.tabs.find((x) => x.key === g.active)
    // A view of the whole project has no path, and its tab already says its name.
    if (!t || WORKSPACE_VIEWS[t.path]) return null
    const parts = t.path.split('/'), id = entries.get(t.path)?.id
    return (
      <div className="breadcrumbs">
        {parts.map((p, i) => {
          const dir = parts.slice(0, i + 1).join('/')
          return <span key={i} style={{ display: 'contents' }}>{i > 0 && <span className="sep"><Icon name="chevronRight" /></span>}{i < parts.length - 1 ? <button aria-haspopup="menu" title={`Files in ${dir}`} onClick={(ev) => { const at = under(ev.currentTarget); setMenu({ at, items: folderMenu(dir, at) }) }}>{p}</button> : <span>{p}</span>}</span>
        })}
        {id && !id.startsWith('path:') && <span className="mono id" title="Stable id used by links and agents">{id}</span>}
      </div>
    )
  }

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
        <WindowBar>
          <div className="brand"><img src="/logo.png" alt="" /><span>J-D-C</span></div>
          <MenuBar menus={menus} />
          <div className="center"><button className="search" title="Open a file by name (Ctrl+P)" onClick={() => setPalette('files')}><Icon name="search" />{ws ? ws.name : 'J-D-C'} <span className="key" style={{ opacity: .7 }}>Ctrl+P</span></button></div>
          {ws && <nav className="views" aria-label="Project views">
            {VIEWS.map((v) => {
              const waiting = v.path === REVIEW_PATH ? proposal?.changes.length : 0
              return <button key={v.path} className={`icon-btn${activeTab?.path === v.path ? ' on' : ''}`} title={v.label} aria-label={waiting ? `${v.label}, ${waiting} waiting` : v.label} onClick={() => openPath(v.path, { view: v.view })}><Icon name={WORKSPACE_VIEWS[v.path].icon} />{!!waiting && <span key={waiting} className="badge">{waiting}</span>}</button>
            })}
          </nav>}
          <span className="rule" />
          <button className="icon-btn" title="All commands (Ctrl+Shift+P)" aria-label="Commands" onClick={() => setPalette('commands')}><Icon name="palette" /></button>
          <button className="icon-btn" title={`Switch to the ${theme === 'dark' ? 'light' : 'dark'} theme`} aria-label="Toggle theme" onClick={toggleTheme}><Icon name={theme === 'dark' ? 'sun' : 'moon'} /></button>
          <WindowButtons />
        </WindowBar>

        {!ws ? (
          <div className="no-folder"><Welcome recent={status.recent} cli={status.cli} hasWorkspace={false} onPick={() => setPicker(true)} onOpenRecent={(p) => openFolder(p).catch((e) => toast(e.message, 'error'))} /></div>
        ) : (
          <div className={`main${panel ? '' : ' no-side'}`} style={{ ['--sidebar-w' as string]: `${sideW}px` }}>
            <div className="side">
              <nav className="activitybar" aria-label="Side bar panels">
                {PANELS.map((p) => {
                  const n = p.id === 'problems' ? problems.length : p.id === 'code' ? codeCount : 0
                  return (
                    <button key={p.id} className={panel === p.id ? 'on' : ''} title={`${p.label}${p.key ? ` (${p.key})` : ''}`} aria-label={p.label} aria-pressed={panel === p.id} onClick={() => togglePanel(p.id)}>
                      <Icon name={p.icon} />{n > 0 && <span key={n} className="badge">{n}</span>}
                    </button>
                  )
                })}
              </nav>
              {panel && <aside className="sidebar">
                {panel === 'explorer' && <Explorer />}
                {panel === 'search' && <SearchPanel />}
                {panel === 'links' && <LinksPanel />}
                {panel === 'code' && <CodePanel />}
                {panel === 'problems' && <ProblemsPanel problems={problems} />}
                {panel === 'agents' && <AgentsPanel />}
                {panel === 'trash' && <TrashPanel />}
              </aside>}
              {panel && <div className="resizer" onMouseDown={startResize} />}
            </div>
            <main className="editor-area">
              {groups.map((g, gi) => (
                <section key={g.id} className={`group${gi === focused ? ' focused' : ''}`} onMouseDownCapture={() => gi !== focused && setFocused(gi)} onFocusCapture={() => gi !== focused && setFocused(gi)}>
                  <div className={`tabbar${dropAt === g.id ? ' drop' : ''}`} onDragOver={(ev) => { ev.preventDefault(); if (dropAt !== g.id && !(ev.target as HTMLElement).closest('.tab')) setDropAt(g.id) }} onDragLeave={() => setDropAt(null)} onDrop={(ev) => dropOnTabs(ev, g, gi)}>
                  <div className="tabs" role="tablist">
                    {g.tabs.map((t) => {
                      const e = entries.get(t.path)
                      const whole = WORKSPACE_VIEWS[t.path]
                      const ic = whole ? { name: whole.icon, color: whole.color } : fileIcon(t.path, e?.type)
                      const name = whole ? whole.name : t.view === 'history' ? `History: ${t.path.split('/').pop()}` : (e && ['doc', 'board', 'erd', 'timeline'].includes(e.type) ? e.title : t.path.split('/').pop())
                      return (
                        <div key={t.key} role="tab" aria-selected={g.active === t.key} className={`tab${dropAt === t.uid ? ' over' : ''}${g.active === t.key ? ' active' : ''}${dirty.has(t.uid) ? ' dirty' : ''}`} title={t.path}
                          onContextMenu={(ev) => { ev.preventDefault(); setMenu({ at: { x: ev.clientX, y: ev.clientY }, items: tabMenu(g, gi, t) }) }}
                          onDragOver={() => dropAt !== t.uid && setDropAt(t.uid)} onDrop={(ev) => { ev.stopPropagation(); dropOnTabs(ev, g, gi, t) }}
                          onClick={() => setGroups((gs) => gs.map((x, j) => (j === gi ? { ...x, active: t.key } : x)))}
                          onMouseDown={(ev) => { if (ev.button === 1) { ev.preventDefault(); closeTab(t.key, gi) } }}
                          draggable onDragStart={(ev) => { ev.dataTransfer.setData('application/jdc-tab', t.uid); if (!whole) ev.dataTransfer.setData('application/jdc-path', t.path) }}>
                          <span className="ficon" style={{ color: ic.color }}><Icon name={t.view === 'history' ? 'history' : ic.name} /></span>
                          <span className={`label${!e && t.view === 'item' ? ' deleted' : ''}`}>{name}</span>
                          <button className="x" aria-label={`Close ${name}`} onClick={(ev) => { ev.stopPropagation(); closeTab(t.key, gi) }}><span className="close"><Icon name="close" /></span><span className="dirtydot"><Icon name="dot" /></span></button>
                        </div>
                      )
                    })}
                  </div>
                  {fileActions(g, gi)}
                  </div>
                  {crumbs(g)}
                  <div className="editor-host">
                    {gi === 0 && !proposal && g.active !== SCAN_PATH && <ScanOffer />}
                    {!g.tabs.length && <Welcome recent={status.recent} cli={status.cli} hasWorkspace onImport={() => setImporting(true)} onScan={openScan} onNew={(t) => newItem(t)} onPick={() => setPicker(true)} onOpenRecent={(p) => openFolder(p).catch((e) => toast(e.message, 'error'))} />}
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
            {ws && build && build.folder === ws.root && <button className={`item${buildGoesOn(build) ? ' live' : ''}`} title="Show the build" onClick={() => setBuilding('now')}><Icon name="build" />{buildGoesOn(build) ? `Building ${build.label}` : build.state === 'done' ? `Built ${build.label}` : build.state === 'failed' ? 'Build failed' : 'Build stopped'}</button>}
            {dirty.size > 0 && <button className="item live" title="Save all" onClick={saveAll}><Icon name="save" />{dirty.size} unsaved</button>}
            {activeEntry && <span className="item type">{activeEntry.type === 'doc' ? 'Markdown' : activeEntry.type === 'board' ? 'Board' : activeEntry.type === 'erd' ? 'ERD' : activeEntry.type === 'timeline' ? 'Timeline entry' : 'File'}{activeEntry.status ? ` · ${activeEntry.status}` : ''}</span>}
            {activeEntry && <span className="item mono rev" title="Revision (content hash) used to detect conflicting changes">rev {activeEntry.rev?.slice(0, 7)}</span>}
            {ws && <button className={`item${status.agentAccess ? ' live' : ''}`} title="Agents can use the jdc CLI and the MCP tools while this is on. Click to toggle." onClick={() => api.setAccess(!status.agentAccess).then(refresh)}><Icon name="robot" />Agents {status.agentAccess ? 'on' : 'off'}</button>}
            <span className="item version">J-D-C {status.version}</span>
          </div>
        </footer>
      </div>

      {menu && <ContextMenu at={menu.at} items={menu.items} onClose={() => setMenu(null)} />}
      {palette && <Palette mode={palette} files={tree.files.filter((f) => f.type !== 'workspace')} commands={commands} onClose={() => setPalette(null)} onOpen={(p) => openPath(p)} />}
      {importing && ws && <ImportSqlDialog titled onImport={importErd} onClose={() => setImporting(false)} />}
      {movingOver && ws && <MoveOverDialog save={async () => { await saveAll(); return !dirtyNow.current.size }} onClose={() => setMovingOver(false)} />}
      {packing && ws && <PackDialog path={packing} onClose={() => setPacking(null)} />}
      {building && ws && <BuildDialog ask={building === 'now' ? null : building} build={build} onStarted={(b) => { setBuild(b); setBuilding('now') }} onClose={() => setBuilding(null)} />}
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
