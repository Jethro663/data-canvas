/**
 * Copy/paste helpers for ERDs, kept free of React so the tests can run them
 * (see tests/erd-clipboard.test.mjs). The board has its own, boardClipboard.mjs.
 *
 * What goes on the clipboard: plain-text JSON in the ERD file format, marked
 *   { "format": "jdc-erd-selection", "version": 1, "source": "<erd id>",
 *     "entities": [...], "relationships": [...] }
 *
 * Rules that matter:
 * - Every relationship that touches a copied table goes along. Pasting decides
 *   which of them still make sense.
 * - A pasted table is a copy: it gets new ids, and a new name when its name is
 *   taken. Its foreign keys keep pointing at tables that were not copied, as
 *   long as those are in the ERD it is pasted into. Nothing that pointed at the
 *   original points at the copy.
 * - Except after a cut: when the original is gone from its own ERD, the table is
 *   being moved. It keeps its ids, and foreign keys that pointed at it work again.
 * - A foreign key to a table that is not there is removed (the column stays) and
 *   counted in `dropped`, so the person can be told.
 */

export const CLIPBOARD_FORMAT = 'jdc-erd-selection'

/** Clipboard payload for the chosen table ids of an ERD in file format, or null when nothing is chosen. */
export function copyEntities(erd, ids) {
  const wanted = new Set(ids)
  const entities = (erd.entities ?? []).filter((e) => wanted.has(e.id))
  if (!entities.length) return null
  const relationships = (erd.relationships ?? []).filter((r) => wanted.has(r.from.entity) || wanted.has(r.to.entity))
  return structuredClone({ format: CLIPBOARD_FORMAT, version: 1, ...(erd.id ? { source: erd.id } : {}), entities, relationships })
}

/** Read clipboard text; returns the payload if it is an ERD selection, else null. */
export function parseClipboard(text) {
  if (typeof text !== 'string' || !text.trimStart().startsWith('{')) return null
  try {
    const d = JSON.parse(text)
    if (d?.format !== CLIPBOARD_FORMAT || !Array.isArray(d.entities) || !Array.isArray(d.relationships)) return null
    const entities = d.entities.filter((e) => e && typeof e.id === 'string' && typeof e.name === 'string' && Array.isArray(e.fields))
    const relationships = d.relationships.filter((r) => r && typeof r.from?.entity === 'string' && typeof r.to?.entity === 'string')
    return entities.length ? { ...d, entities, relationships } : null
  } catch { return null }
}

/**
 * Turn a payload into new tables and relationships for the ERD `into`.
 * `offset` moves the tables; `newId(prefix)` makes an id.
 */
export function pasteEntities(clip, into, { offset = { x: 0, y: 0 }, newId }) {
  const here = new Map((into.entities ?? []).map((e) => [e.id, e]))
  const names = new Set([...here.values()].map((e) => e.name.toLowerCase()))
  const usedRels = new Set((into.relationships ?? []).map((r) => r.id))
  const sameErd = !!clip.source && clip.source === into.id
  const moved = new Set(sameErd ? clip.entities.filter((e) => !here.has(e.id)).map((e) => e.id) : [])

  /** Old table id to its new id, and old "table field" to the new field id. */
  const tableIds = new Map(), fieldIds = new Map()
  for (const e of clip.entities) {
    tableIds.set(e.id, moved.has(e.id) ? e.id : newId('ent'))
    for (const f of e.fields) fieldIds.set(`${e.id} ${f.id}`, moved.has(e.id) ? f.id : newId('f'))
  }
  /** Where a reference points after pasting, or null when that table is not there. */
  const target = (end) => {
    if (tableIds.has(end.entity)) {
      const field = end.field && fieldIds.get(`${end.entity} ${end.field}`)
      const out = { ...end, entity: tableIds.get(end.entity) }
      if (field) out.field = field; else delete out.field
      return out
    }
    return sameErd && here.has(end.entity) ? end : null
  }

  /** Foreign keys left out. A key can be both a field's reference and a relationship; it counts once. */
  const dropped = new Set()
  const entities = clip.entities.map((e) => {
    let name = e.name
    for (let n = 1; names.has(name.toLowerCase()); n++) name = `${e.name}_copy${n > 1 ? n : ''}`
    names.add(name.toLowerCase())
    const fields = e.fields.map((f) => {
      const out = { ...structuredClone(f), id: fieldIds.get(`${e.id} ${f.id}`) }
      if (f.references) {
        const to = target(f.references)
        if (to) out.references = to; else { delete out.references; dropped.add(`${e.id} ${f.id}`) }
      }
      return out
    })
    const out = { ...structuredClone(e), id: tableIds.get(e.id), name, x: Math.round((e.x ?? 0) + offset.x), y: Math.round((e.y ?? 0) + offset.y), fields }
    if (Array.isArray(e.indexes) && !moved.has(e.id)) out.indexes = e.indexes.map((i) => ({ ...structuredClone(i), id: newId('idx'), fields: i.fields.map((f) => fieldIds.get(`${e.id} ${f}`) ?? f) }))
    return out
  })

  const relationships = []
  for (const r of clip.relationships) {
    // The "from" end holds the foreign key. A copy brings its own keys, but nobody else's.
    if (!tableIds.has(r.from.entity) && !moved.has(r.to.entity)) continue
    const from = target(r.from), to = target(r.to)
    if (!from || !to) { dropped.add(r.from.field ? `${r.from.entity} ${r.from.field}` : r.id); continue }
    const id = usedRels.has(r.id) || !(moved.has(r.from.entity) || moved.has(r.to.entity)) ? newId('rel') : r.id
    usedRels.add(id)
    relationships.push({ ...structuredClone(r), id, from, to })
  }
  return { entities, relationships, dropped: dropped.size }
}
