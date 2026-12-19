/**
 * How other parts of the app open the workspace graph view (editors/GraphView.tsx).
 * Kept apart from the component so the shell can import it cheaply.
 */
import { pendingAnchor, type Tab } from './state'

/** Virtual tab path for the graph view; it is not a file in the workspace. */
export const GRAPH_PATH = 'jdc:graph'
export const FOCUS_EVENT = 'jdc:graph-focus'

/**
 * Open the graph focused on one item (used by "Show in graph" in the Links panel).
 * A new graph tab picks the item up from pendingAnchor when it mounts; a graph
 * tab that is already open hears the window event instead.
 */
export function showInGraph(openPath: (path: string, opts: { view: Tab['view']; anchor?: string }) => void, ref: string) {
  openPath(GRAPH_PATH, { view: 'graph', anchor: ref })
  window.dispatchEvent(new CustomEvent(FOCUS_EVENT, { detail: ref }))
}
export function takePendingFocus(key: string) {
  const ref = pendingAnchor.get(key)
  pendingAnchor.delete(key)
  return ref ? { ref, depth: 1 } : null
}
