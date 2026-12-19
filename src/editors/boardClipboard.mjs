/**
 * Copy/paste helpers for system design boards, kept free of React so the
 * service tests can run them (see tests/board-clipboard.test.mjs).
 *
 * What goes on the clipboard: plain-text JSON in the board file format, with a
 * `format` marker so the board knows it is its own data:
 *   { "format": "jdc-board-selection", "version": 1, "source": "<board id>",
 *     "nodes": [...], "edges": [...] }
 * Plain text is used (not a custom MIME type) so the selection can be pasted
 * into another board, another browser tab, or a text file for an agent to read.
 *
 * Rules that matter:
 * - Copying a group or trust boundary copies everything nested inside it.
 * - Only connections whose two ends are both copied are kept; a connection to
 *   something left behind would point at nothing.
 * - A copied node whose parent was not copied is stored with its absolute
 *   position and no parent, so it pastes where it appeared on screen.
 * - Pasting always makes fresh ids, so the same selection can be pasted many
 *   times. Doc cards keep their `ref`, because they link to a document by id
 *   instead of copying it.
 */

export const CLIPBOARD_FORMAT = 'jdc-board-selection'

/** Every id in `ids` plus everything nested inside those nodes, at any depth. */
function withDescendants(nodes, ids) {
  const out = new Set(ids)
  let grew = true
  while (grew) {
    grew = false
    for (const n of nodes) if (n.parent && out.has(n.parent) && !out.has(n.id)) { out.add(n.id); grew = true }
  }
  return out
}

/** Absolute position of a node: children store x/y relative to their parent. */
function absolutePosition(byId, n) {
  let x = n.x ?? 0, y = n.y ?? 0
  const seen = new Set([n.id])
  let p = n.parent ? byId.get(n.parent) : undefined
  while (p && !seen.has(p.id)) { seen.add(p.id); x += p.x ?? 0; y += p.y ?? 0; p = p.parent ? byId.get(p.parent) : undefined }
  return { x, y }
}

/**
 * Build the clipboard payload for the selected node ids of a board
 * (`board` is in file format: { id, nodes, edges }). Returns null when
 * nothing is selected.
 */
export function copySelection(board, selectedIds) {
  const nodes = board.nodes ?? [], edges = board.edges ?? []
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const ids = withDescendants(nodes, [...selectedIds].filter((id) => byId.has(id)))
  if (!ids.size) return null
  const outNodes = nodes.filter((n) => ids.has(n.id)).map((n) => {
    const copy = structuredClone(n)
    if (!n.parent || !ids.has(n.parent)) { Object.assign(copy, absolutePosition(byId, n)); delete copy.parent }
    return copy
  })
  const outEdges = edges.filter((e) => ids.has(e.from) && ids.has(e.to)).map((e) => structuredClone(e))
  return { format: CLIPBOARD_FORMAT, version: 1, ...(board.id ? { source: board.id } : {}), nodes: outNodes, edges: outEdges }
}

/** Read clipboard text; returns the payload if it is a board selection, else null. */
export function parseClipboard(text) {
  if (typeof text !== 'string' || !text.trimStart().startsWith('{')) return null
  try {
    const d = JSON.parse(text)
    if (d?.format !== CLIPBOARD_FORMAT || !Array.isArray(d.nodes) || !Array.isArray(d.edges)) return null
    const nodes = d.nodes.filter((n) => n && typeof n.id === 'string' && typeof n.kind === 'string')
    return nodes.length ? { ...d, nodes } : null
  } catch { return null }
}

/** Bounding box of the top-level (unparented) nodes of a payload. */
export function payloadBounds(payload) {
  const top = payload.nodes.filter((n) => !n.parent)
  if (!top.length) return { x: 0, y: 0, width: 0, height: 0 }
  const x = Math.min(...top.map((n) => n.x ?? 0)), y = Math.min(...top.map((n) => n.y ?? 0))
  const x2 = Math.max(...top.map((n) => (n.x ?? 0) + (n.width ?? 0))), y2 = Math.max(...top.map((n) => (n.y ?? 0) + (n.height ?? 0)))
  return { x, y, width: x2 - x, height: y2 - y }
}

/**
 * Turn a payload into new board nodes and edges ready to add.
 * `offset` moves the top-level nodes (nested ones move with their parent);
 * `newId(prefix)` makes an id; ids already in `takenIds` are never reused.
 */
export function pasteNodes(payload, { offset = { x: 0, y: 0 }, newId, takenIds = new Set() }) {
  const taken = new Set(takenIds)
  const fresh = (prefix) => { let id; do id = newId(prefix); while (taken.has(id)); taken.add(id); return id }
  const map = new Map(payload.nodes.map((n) => [n.id, fresh('n')]))
  const nodes = payload.nodes.map((n) => {
    const out = { ...structuredClone(n), id: map.get(n.id) }
    if (n.parent && map.has(n.parent)) out.parent = map.get(n.parent)
    else { delete out.parent; out.x = Math.round((n.x ?? 0) + offset.x); out.y = Math.round((n.y ?? 0) + offset.y) }
    return out
  })
  const edges = payload.edges.filter((e) => map.has(e.from) && map.has(e.to))
    .map((e) => ({ ...structuredClone(e), id: fresh('e'), from: map.get(e.from), to: map.get(e.to) }))
  return { nodes, edges }
}
