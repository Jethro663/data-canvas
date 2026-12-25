/**
 * Tabs that show the whole workspace instead of one file: the graph
 * (editors/GraphView.tsx), the traceability report (editors/TraceView.tsx),
 * the review of agent changes (review/ReviewView.tsx), the timeline
 * (timeline/TimelineView.tsx), the Library of architecture examples
 * (library/LibraryView.tsx) and the code scan (scan/ScanView.tsx),
 * and how other parts of the app open them. Kept apart from the components so
 * the shell can import it cheaply.
 */
import { pendingAnchor, type Tab } from './state'

/** Virtual tab paths; they are not files in the workspace. */
export const GRAPH_PATH = 'jdc:graph'
export const TRACE_PATH = 'jdc:traceability'
export const REVIEW_PATH = 'jdc:review'
export const TIMELINE_PATH = 'jdc:timeline'
export const LIBRARY_PATH = 'jdc:library'
export const SCAN_PATH = 'jdc:code-scan'
/** Tab name and icon of each workspace-wide view, keyed by its path. */
export const WORKSPACE_VIEWS: Record<string, { name: string; icon: string; color: string }> = {
  [GRAPH_PATH]: { name: 'Workspace graph', icon: 'graph', color: 'var(--c-graph)' },
  [TRACE_PATH]: { name: 'Traceability', icon: 'trace', color: 'var(--c-trace)' },
  [REVIEW_PATH]: { name: 'Review', icon: 'review', color: 'var(--done)' },
  [TIMELINE_PATH]: { name: 'Timeline', icon: 'timeline', color: 'var(--c-json)' },
  [LIBRARY_PATH]: { name: 'Library', icon: 'library', color: 'var(--c-library)' },
  [SCAN_PATH]: { name: 'Code scan', icon: 'code', color: 'var(--c-graph)' },
}
export const FOCUS_EVENT = 'jdc:graph-focus'
export const NOTE_EVENT = 'jdc:timeline-note'

/**
 * Open the graph focused on one item (used by "Show in graph" in the Links panel).
 * A new graph tab picks the item up from pendingAnchor when it mounts; a graph
 * tab that is already open hears the window event instead.
 */
export function showInGraph(openPath: (path: string, opts: { view: Tab['view']; anchor?: string }) => void, ref: string) {
  openPath(GRAPH_PATH, { view: 'graph', anchor: ref })
  window.dispatchEvent(new CustomEvent(FOCUS_EVENT, { detail: ref }))
}
/** Open the timeline with a new note about one item ("Note this"). An open timeline hears the event. */
export function noteThis(openPath: (path: string, opts: { view: Tab['view']; anchor?: string }) => void, id: string) {
  pendingAnchor.set(TIMELINE_PATH, id)
  openPath(TIMELINE_PATH, { view: 'timeline' })
  window.dispatchEvent(new Event(NOTE_EVENT))
}
export function takePendingFocus(key: string) {
  const ref = pendingAnchor.get(key)
  pendingAnchor.delete(key)
  return ref ? { ref, depth: 1 } : null
}
