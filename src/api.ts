/**
 * Browser client for the local J-D-C service.
 *
 * The UI talks to the same API as the `jdc` CLI. It first fetches a UI token
 * from /api/session (only same-origin pages can read it), then sends it on
 * every request. Live changes, including outside edits by agents or other
 * editors, arrive over a Server-Sent Events stream and are fanned out to
 * whatever panels and editors subscribed with `onEvent`.
 */

import type { Draft, ScannedCode } from './scan/scan.mjs'

export type ItemType = 'doc' | 'board' | 'erd' | 'file' | 'workspace' | 'links' | 'pins' | 'timeline'

export interface Entry {
  id: string | null
  path: string
  type: ItemType
  title: string
  kind: string | null
  status: string | null
  tags: string[]
  rev: string
  size: number
  mtime: number
  errors: string[]
  problemCount: number
  /** Its pinned code changed since someone last checked the item. */
  stale: boolean
}

export interface LinkRow { id?: string; from: string; to: string; type: string; note?: string; explicit?: boolean; implicit?: boolean; toTitle?: string | null; fromTitle?: string | null }

/** Workspace graph from GET /api/graph (see `Workspace::graph` in desktop/core/src/workspace.rs). */
export interface GraphNode { key: string; id: string | null; path: string | null; type: 'doc' | 'board' | 'erd' | 'missing'; title: string; kind: string | null; status: string | null; tags: string[]; problemCount: number; degree: number; missing?: boolean; distance?: number }
export interface GraphEdge { key: string; from: string; to: string; type: string; explicit?: boolean; implicit?: boolean; linkId?: string | null; note?: string; count?: number; via?: string[] }
export interface Graph { nodes: GraphNode[]; edges: GraphEdge[]; focus?: string; depth?: number }

/** Traceability report from GET /api/traceability (rules in desktop/core/src/trace.rs). */
export interface TraceItem { id: string; title: string; path: string | null; type: GraphNode['type']; kind: string | null; status: string | null; missing?: boolean }
export interface TraceRequirement extends TraceItem {
  tags: string[]; criteria: { done: number; total: number }; implemented: boolean; tested: boolean
  implementedBy: TraceItem[]; testedBy: TraceItem[]; documentedBy: TraceItem[]; decisions: TraceItem[]; dependsOn: TraceItem[]
  other: (TraceItem & { link: string; direction: 'to' | 'from'; typed: boolean })[]
}
export interface TraceReport {
  workspace: string; generatedAt: string
  summary: { requirements: number; implemented: number; tested: number; covered: number; criteriaDone: number; criteriaTotal: number; archivedSkipped: number; gaps: number }
  requirements: TraceRequirement[]
  gaps: { code: 'not_implemented' | 'not_tested' | 'criteria_open' | 'unlinked' | 'broken_link'; item: TraceItem; message: string }[]
}

/** One file of an agent's proposal (`changes` in desktop/core/src/review.rs). The three texts come only with `full`. */
export interface ReviewChange {
  path: string; from: string | null; change: 'added' | 'modified' | 'deleted' | 'moved'; type: ItemType; id: string | null; title: string
  draftRev: string | null; liveRev: string | null
  binary?: boolean; base?: string | null; draft?: string | null; live?: string | null
}
/** A code file that changed since the agent started (desktop/core/src/code_changes.rs explains each part). */
export interface CodeChange {
  path: string; from: string | null; change: 'added' | 'modified' | 'deleted' | 'moved'; rev: string | null
  early: boolean; mixed: boolean; items: string[]
  base: string | null; now: string | null; hidden: 'secret' | 'binary' | 'large' | 'many' | null
}
export interface CodeChanges { state: 'ok' | 'no_git' | 'no_commit' | 'failed'; moved: boolean; cut: number; files: CodeChange[] }
export interface ReviewInfo {
  enabled: boolean
  proposal: { id: string; by?: 'scan'; status: 'working' | 'ready' | 'sent_back'; title: string | null; message: string | null; why?: string; decisions?: string; risks?: string; agent?: string; startedAt: string; updatedAt: string; changes: ReviewChange[]; code?: CodeChanges | null } | null
  decision: { action: 'finished' | 'sent_back'; at: string; title: string | null; note: string | null; kept: string[]; rejected: { label: string; path: string; note?: string }[] } | null
}
/** What GET /api/timeline returns (desktop/core/src/timeline.rs). `items` are ids; some may be deleted by now. */
export interface TimelineEntry { id: string; path: string; title: string; at: string; source: 'review' | 'note' | 'agent'; by: string | null; items: string[]; body: string }
type ReviewSummary = { note?: string; kept: string[]; rejected: { label: string; path: string; note?: string }[] }

/** Code pinned to an item (states are explained in desktop/core/src/pins.rs). */
export interface Pins {
  item: string; title: string | null; path: string | null; type: ItemType | null; stale: boolean
  files: PinnedCode[]
}
/** `part` is the pinned function or block (none: the whole file), `lines` where it is now, `maybe` its likely new names when it is lost. */
export interface PinnedCode { path: string; part?: string; state: 'ok' | 'changed' | 'moved' | 'missing' | 'lost'; now?: string; partNow?: string; lines?: [number, number]; maybe?: string[]; checked: string | null; by: string | null
  /** The box of the board that it belongs to (none: the whole item). */
  box?: string; boxLabel?: string }
/** How a pin is written for the API and `jdc`. */
export const placeOf = (f: { path: string; part?: string }) => (f.part ? `${f.path} @ ${f.part}` : f.path)
/** What a change touches (desktop/core/src/impact.rs). */
export interface ImpactRow { path: string; title?: string; why: string }
export interface Impact { reRead: { items: ImpactRow[]; code: ImpactRow[] }; mayBreak: { items: ImpactRow[]; code: ImpactRow[] }; tests: { files: ImpactRow[]; plans: ImpactRow[] }; more: number }
/** One Markdown file for an agent (desktop/core/src/pack.rs). */
export interface Pack {
  mode: 'build' | 'fix' | 'review'; budget: number; tokens: number; secretsRemoved: number; text: string
  included: { section: string; path: string; title: string | null; why: string | null; how: 'full' | 'cut' | 'outline'; tokens: number }[]
  leftOut: { path: string; why: string }[]
}

/** An agent that writes the code of one box (desktop/core/src/build.rs). `problem` says why an agent cannot start now. */
export interface BuildAgent { id: 'claude' | 'codex'; name: string; found: boolean; install: string; program?: string; version?: string; projectSettings?: string[]; command?: string; commandWithSettings?: string; problem?: string }
/** What would run. `plan` names it, and starts it once. */
export interface BuildPlan { plan: string; label: string; board: string; boardTitle: string; box: string; folder: string; prompt: string; tokens: number; secretsRemoved: number; agents: BuildAgent[]; review: boolean; git: boolean; blocked: string | null }
export interface Build {
  id: string; state: 'running' | 'finishing' | 'done' | 'failed' | 'stopped'; agent: string; board: string; boardTitle: string; box: string; label: string; folder: string
  startedAt: string; endedAt: string | null; resume: string | null
  log: { at: string; kind: 'say' | 'do' | 'no' | 'error'; text: string }[]
  result: { message: string; refused: string[]; new: string[]; changed: string[]; deleted: string[]; pinned: string[]; review: boolean; problem?: string } | null
}
export const buildGoesOn = (b: Build | null) => b?.state === 'running' || b?.state === 'finishing'

export interface Problem { path: string; id: string | null; severity: 'error' | 'warning' | 'info'; message: string; target?: string }

export interface ItemDetail extends Entry {
  content?: string
  body?: string
  frontmatter?: Record<string, unknown>
  data?: any
  binary?: boolean
  problems: Omit<Problem, 'path' | 'id'>[]
  links?: { outgoing: LinkRow[]; incoming: LinkRow[] }
}

export interface WorkspaceInfo { root: string; name: string; initialized: boolean; /** Start of the paths of J-D-C's own files: "jdc/", or "" in an older project. */ home: string; /** The files can be moved into jdc/. */ oldLayout: boolean; manifest: any; truncated: boolean; watching: boolean; watchError: string | null }
/** What moving an older project's files into jdc/ would do (desktop/core/src/layout.rs). */
export interface LayoutPlan { moves: { from: string; to: string }[]; stays: { path: string; why: string }[]; edits: string[] }
export interface Status { app: string; version: string; agentAccess: boolean; agentReview: boolean; workspace: WorkspaceInfo | null; recent: string[]; cli: string; platform: string; url: string; desktop?: boolean }
export interface Tree { dirs: string[]; files: Entry[] }
export interface ServerEvent { type: 'hello' | 'changed' | 'removed' | 'moved' | 'tree' | 'workspace' | 'access' | 'close-request' | 'open-request' | 'download' | 'review' | 'window' | 'build'; maximized?: boolean; fullscreen?: boolean; status?: string; ok?: boolean; path?: string; id?: string; rev?: string; actor?: 'ui' | 'agent' | 'outside' | 'app' | 'review' | 'timeline'; from?: string; to?: string; enabled?: boolean; at?: string }

export class ApiError extends Error {
  code: string
  extra: any
  constructor(code: string, message: string, extra: any) { super(message); this.code = code; this.extra = extra }
}

let token = ''
async function newToken() { token = (await (await fetch('/api/session')).json()).token; return token }
const ensureToken = async () => token || newToken()

/**
 * While true, nothing is written. App.tsx turns it on when someone else opened
 * another folder and this window still holds unsaved changes of the old one:
 * an autosave would write them into the wrong folder.
 */
let held = false
export function holdWrites(on: boolean) { held = on }

export async function call<T = any>(method: string, route: string, body?: unknown, headers?: Record<string, string>): Promise<T> {
  if (held && method !== 'GET' && route !== '/api/workspace/open') throw new ApiError('WORKSPACE_CHANGED', 'Another folder is open now.', null)
  const send = (t: string) => fetch(route, { method, headers: { 'X-JDC-Token': t, ...headers, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined })
  const used = await ensureToken()
  let res = await send(used)
  // The service makes a new token each time it starts, so a restart must not leave this window unable to save.
  if (res.status === 403 && (await newToken()) !== used) res = await send(token)
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new ApiError(data?.error?.code || 'IO_ERROR', data?.error?.message || `HTTP ${res.status}`, data?.error)
  return data as T
}

const enc = encodeURIComponent
export const api = {
  status: () => call<Status>('GET', '/api/status'),
  workspace: () => call<WorkspaceInfo & { tree: Tree }>('GET', '/api/workspace'),
  open: (path: string, opts: { init?: boolean; create?: boolean; name?: string } = {}) => call<WorkspaceInfo>('POST', '/api/workspace/open', { path, ...opts }),
  init: (name?: string) => call<WorkspaceInfo>('POST', '/api/workspace/init', { name }),
  layout: () => call<LayoutPlan>('GET', '/api/workspace/layout'),
  moveOver: () => call<{ moved: number; edited: string[]; problems: string[] }>('POST', '/api/workspace/layout'),
  listDir: (path?: string) => call<{ path: string; parent: string | null; dirs: string[]; isWorkspace: boolean; home: string; roots: string[] }>('GET', `/api/fs/list${path ? `?path=${enc(path)}` : ''}`),
  tree: () => call<Tree>('GET', '/api/tree'),
  item: (id: string) => call<ItemDetail>('GET', `/api/items/${enc(id)}`),
  create: (input: { type: 'doc' | 'board' | 'erd'; title: string; path?: string; kind?: string; content?: string; data?: any }) => call<ItemDetail>('POST', '/api/items', input),
  update: (id: string, body: { ifRevision?: string; content?: string; data?: any; meta?: Record<string, unknown> }) => call<ItemDetail>('PUT', `/api/items/${enc(id)}`, body),
  remove: (id: string, force = false) => call('DELETE', `/api/items/${enc(id)}${force ? '?force=1' : ''}`),
  history: (id: string) => call<{ version: string; savedAt: string; rev: string; replacedBy: string }[]>('GET', `/api/items/${enc(id)}/history`),
  historyVersion: (id: string, version: string) => call<{ content: string }>('GET', `/api/items/${enc(id)}/history?version=${enc(version)}`),
  restore: (id: string, version: string) => call<ItemDetail>('POST', `/api/items/${enc(id)}/restore`, { version }),
  search: (q: string, type?: string) => call<(Entry & { score: number; matches: string[] })[]>('GET', `/api/search?q=${enc(q)}${type ? `&type=${type}` : ''}`),
  problems: () => call<Problem[]>('GET', '/api/problems'),
  graph: (opts: { focus?: string; depth?: number; implicit?: boolean } = {}) => call<Graph>('GET', `/api/graph?${new URLSearchParams({ ...(opts.focus ? { focus: opts.focus, depth: String(opts.depth ?? 1) } : {}), ...(opts.implicit === false ? { implicit: '0' } : {}) })}`),
  traceability: () => call<TraceReport>('GET', '/api/traceability'),
  traceabilityText: async (format: 'md' | 'csv') => { const t = await ensureToken(); const r = await fetch(`/api/traceability?format=${format}`, { headers: { 'X-JDC-Token': t } }); if (!r.ok) throw new Error(`Export failed (HTTP ${r.status})`); return r.text() },
  allPins: () => call<Pins[]>('GET', '/api/pins'),
  pins: (item: string) => call<Pins>('GET', `/api/pins?item=${enc(item)}`),
  changePins: (body: { item: string; box?: string; add?: string[]; remove?: string[]; check?: true | string[]; move?: { from: string; to: string } }) => call<Pins>('POST', '/api/pins', body),
  parts: (path: string) => call<{ path: string; parts: { name: string; lines: [number, number] }[] }>('GET', `/api/parts?path=${enc(path)}`),
  impact: (item: string) => call<Impact>('GET', `/api/impact?item=${enc(item)}`),
  pack: (item: string, mode: Pack['mode'], budget: number) => call<Pack>('GET', `/api/pack?item=${enc(item)}&mode=${mode}&budget=${budget}`),
  build: () => call<Build | null>('GET', '/api/build'),
  planBuild: (board: string, box: string) => call<BuildPlan>('POST', '/api/build/plan', { board, box }),
  /** In the desktop app this needs the key that only its window has (desktop/app/src/main.rs). */
  startBuild: (body: { plan: string; agent: string; extra: string; projectSettings: boolean }) => call<Build>('POST', '/api/build/start', body, { 'X-JDC-Window': (window as { jdcKey?: string }).jdcKey ?? '' }),
  stopBuild: () => call<Build | null>('POST', '/api/build/stop'),
  links: () => call<LinkRow[]>('GET', '/api/links'),
  addLink: (from: string, type: string, to: string) => call<LinkRow>('POST', '/api/links', { from, type, to }),
  removeLink: (id: string) => call('DELETE', `/api/links/${enc(id)}`),
  writeFile: (path: string, content: string, ifRevision?: string) => call<Entry>('PUT', '/api/file', { path, content, ifRevision }),
  writeBinary: (path: string, base64: string) => call<Entry>('PUT', '/api/file', { path, base64 }),
  readText: async (path: string) => { const t = await ensureToken(); const r = await fetch(`/api/file?path=${enc(path)}&token=${t}`); if (!r.ok) throw new Error(`Cannot read ${path}`); return r.text() },
  move: (from: string, to: string) => call('POST', '/api/file/move', { from, to }),
  mkdir: (path: string) => call('POST', '/api/file/mkdir', { path }),
  deleteFile: (path: string, force = false) => call('DELETE', `/api/file?path=${enc(path)}${force ? '&force=1' : ''}`),
  trash: () => call<{ name: string; originalPath: string; deletedAt: string; actor: string }[]>('GET', '/api/trash'),
  restoreTrash: (name: string) => call('POST', '/api/trash/restore', { name }),
  setAccess: (enabled: boolean) => call<{ agentAccess: boolean }>('POST', '/api/access', { enabled }),
  setReview: (enabled: boolean) => call<{ agentReview: boolean }>('POST', '/api/review/mode', { enabled }),
  review: (full = false) => call<ReviewInfo>('GET', `/api/review${full ? '?full=1' : ''}`),
  decideReview: (body: ReviewSummary & { files: { path: string; draftRev: string | null; liveRev: string | null; take: string; content?: string; move?: boolean; kept?: string[] }[] }) => call<ReviewInfo & { entry: { id: string; path: string; title: string } | null }>('POST', '/api/review/decide', body),
  sendBackReview: (body: ReviewSummary) => call<ReviewInfo>('POST', '/api/review/send-back', body),
  /** Every code file with its text, for the code scan (src/scan/). */
  code: () => call<ScannedCode>('GET', '/api/code'),
  /** Put what the code scan drafted into review. */
  propose: (body: Draft & { title: string; message: string; why: string; agent: string }) => call('POST', '/api/review/propose', body),
  timeline: (limit: number) => call<TimelineEntry[]>('GET', `/api/timeline?limit=${limit}`),
  addTimelineEntry: (body: { title: string; message?: string; items?: string[] }) => call<{ id: string; path: string; title: string }>('POST', '/api/timeline', body),
  addTimelineNote: (id: string, text: string) => call('POST', `/api/timeline/${enc(id)}/notes`, { text }),
  activity: () => call<ServerEvent[]>('GET', '/api/activity'),
  /** The desktop app's own window; refused in a browser. close: false means "wait, the person is being asked". */
  window: (body: { close: boolean } | { zoom: number } | { do: 'close' | 'minimize' | 'maximize' | 'drag' | 'tell' }) => call('POST', '/api/window', body),
  schemas: () => call<{ types: string[]; enums: { statuses: string[]; docKinds: string[]; nodeKinds: string[]; linkTypes: string[] } }>('GET', '/api/schemas'),
}

/** URL for an image or other workspace file, usable in <img src>. */
export function fileUrl(path: string) { return `/api/file?path=${enc(path)}&token=${token}` }
export async function initToken() { await ensureToken() }

// ---------------------------------------------------------------- live events
type Listener = (e: ServerEvent) => void
const listeners = new Set<Listener>()
export function onEvent(fn: Listener) { listeners.add(fn); return () => { listeners.delete(fn) } }

/**
 * Open the SSE stream and report connection state. EventSource reconnects by
 * itself after a lost connection, but gives up when it is refused, which is
 * what a restarted service does with the old token. Then ask for a new one.
 */
export async function connectEvents(onState: (connected: boolean) => void) {
  await ensureToken()
  let es: EventSource, timer: ReturnType<typeof setTimeout> | undefined, closed = false
  const open = () => {
    es = new EventSource(`/api/events?token=${token}`)
    es.onopen = () => onState(true)
    es.onerror = () => {
      onState(false)
      if (es.readyState !== EventSource.CLOSED || closed) return
      timer = setTimeout(() => newToken().catch(() => {}).then(() => { if (!closed) open() }), 1000)
    }
    es.onmessage = (m) => { try { const e = JSON.parse(m.data) as ServerEvent; listeners.forEach((fn) => fn(e)) } catch { /* ignore */ } }
  }
  open()
  return () => { closed = true; clearTimeout(timer); es.close() }
}
