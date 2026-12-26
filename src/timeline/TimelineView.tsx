/**
 * Timeline tab: what changed in the workspace, when and why, newest first.
 *
 * Entries are Markdown files that the service writes (desktop/core/src/timeline.rs says
 * when and in what format). This tab shows their sections in the order that
 * matters to a reader: the reason first, decisions and risks side by side, and
 * the list of changes folded away. With `only`, it shows the one entry a person
 * opened from the explorer.
 *
 * Nothing here rewrites an entry. A person can add a note below one, or write a
 * new one ("New note" here, "Note this" above an open item).
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, onEvent, type TimelineEntry } from '../api'
import { pendingAnchor, useApp } from '../state'
import { NOTE_EVENT, TIMELINE_PATH } from '../graphNav'
import { Icon, fileIcon } from '../icons'
import { renderMarkdown } from '../markdown'
import './timeline.css'

/** Entries loaded at first, and added by each "Show older". */
const PAGE = 100
/** Recently changed items offered when writing a note. */
const OFFERED = 8

interface Draft { title: string; text: string; about: string[]; offered: string[] }

export function TimelineView({ only }: { only?: string }) {
  const app = useApp()
  const [entries, setEntries] = useState<TimelineEntry[] | null>(null)
  const [limit, setLimit] = useState(only ? 100_000 : PAGE) // one old entry may be far down
  const [error, setError] = useState<string | null>(null)
  const [filter, setFilter] = useState('')
  const [draft, setDraft] = useState<Draft | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(() => { api.timeline(limit).then((e) => { setEntries(e); setError(null) }).catch((e) => setError(e.message)) }, [limit])
  useEffect(() => { load() }, [load])
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | null = null
    const off = onEvent((e) => { if (['changed', 'removed', 'tree', 'workspace'].includes(e.type)) { if (t) clearTimeout(t); t = setTimeout(load, 200) } })
    return () => { off(); if (t) clearTimeout(t) }
  }, [load])

  /** Start a note. It offers what changed since the newest entry; `id` is the item the person came from. */
  const start = (id?: string) => {
    const since = Date.parse(entries?.[0]?.at ?? '') || 0
    const recent = app.tree.files.filter((f) => ['doc', 'board', 'erd'].includes(f.type) && f.id && f.id !== id && f.mtime > since).sort((a, b) => b.mtime - a.mtime).slice(0, OFFERED).map((f) => f.id!)
    setDraft((d) => ({ title: d?.title ?? '', text: d?.text ?? '', about: [...new Set([...(d?.about ?? []), ...(id ? [id] : [])])], offered: [...new Set([...(d?.about ?? []), ...(id ? [id] : []), ...recent])] }))
  }
  // "Note this" on an open item: a new tab finds the item in pendingAnchor, an open one hears the event.
  const startRef = useRef(start)
  useEffect(() => { startRef.current = start })
  const loaded = entries !== null
  useEffect(() => {
    if (only || !loaded) return
    const take = () => { const id = pendingAnchor.get(TIMELINE_PATH); pendingAnchor.delete(TIMELINE_PATH); if (id) startRef.current(id) }
    take()
    window.addEventListener(NOTE_EVENT, take)
    return () => window.removeEventListener(NOTE_EVENT, take)
  }, [only, loaded])

  const save = async () => {
    if (!draft?.title.trim()) return
    setBusy(true)
    try {
      await api.addTimelineEntry({ title: draft.title, message: draft.text, items: draft.about })
      setDraft(null)
      load()
    } catch (e) { app.toast((e as Error).message, 'error') } finally { setBusy(false) }
  }

  const shown = useMemo(() => {
    const words = filter.toLowerCase().split(/\s+/).filter(Boolean)
    return (entries ?? []).filter((e) => {
      if (only) return e.path === only
      const text = `${e.title} ${e.by ?? ''} ${e.body} ${e.items.map((i) => app.byId.get(i)?.title ?? '').join(' ')}`.toLowerCase()
      return words.every((w) => text.includes(w))
    })
  }, [entries, filter, only, app.byId])

  const days: [string, TimelineEntry[]][] = []
  for (const e of shown) {
    const day = new Date(e.at).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
    if (days.at(-1)?.[0] === day) days.at(-1)![1].push(e)
    else days.push([day, [e]])
  }

  return (
    <div className="timeline">
      <div className="tl-head">
        {only ? <button className="btn secondary" onClick={() => app.openPath(TIMELINE_PATH, { view: 'timeline' })}>All entries</button> : <>
          <div className="grow"><h2>Timeline</h2><p className="muted">What changed and why. Changes you keep in a review are written here by themselves.</p></div>
          {!!entries?.length && <input className="input" type="search" aria-label="Filter the timeline" placeholder="Filter" value={filter} onChange={(e) => setFilter(e.target.value)} />}
          <button className="btn" onClick={() => (draft ? setDraft(null) : start())}>{draft ? 'Close' : 'New note'}</button>
        </>}
      </div>
      {error && <div className="banner err">{error}</div>}
      {draft && (
        <form className="tl-form" onSubmit={(e) => { e.preventDefault(); save() }}>
          <input className="input" autoFocus aria-label="Title" placeholder="What happened? One line." maxLength={120} value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} />
          <textarea className="input" rows={4} aria-label="Details" placeholder="Why, what you decided, what to watch out for. Optional, Markdown works." value={draft.text} onChange={(e) => setDraft({ ...draft, text: e.target.value })} />
          {draft.offered.length > 0 && (
            <fieldset><legend>Is it about any of these?</legend>
              {draft.offered.map((id) => <label key={id}><input type="checkbox" checked={draft.about.includes(id)} onChange={() => setDraft({ ...draft, about: draft.about.includes(id) ? draft.about.filter((x) => x !== id) : [...draft.about, id] })} />{app.byId.get(id)?.title ?? id}</label>)}
            </fieldset>
          )}
          <div className="tl-actions"><span className="muted small grow">An entry cannot be edited later, but you can add notes to it.</span><button type="submit" className="btn" disabled={busy || !draft.title.trim()}>Save</button></div>
        </form>
      )}
      <div className="tl-body">
        {days.map(([day, list]) => (
          <section key={day}>
            <h3>{day}</h3>
            <ol>{list.map((e) => <Card key={e.path} entry={e} open={!!only} onChanged={load} />)}</ol>
          </section>
        ))}
        {entries && !shown.length && (
          <div className="tl-none">
            <Icon name="timeline" size={44} />
            {only ? <p>This entry is no longer there.</p> : filter ? <p>No entry matches “{filter}”.</p> : <><h2>Nothing here yet</h2><p>Keep an agent's changes in the Review tab and the first entry writes itself. Or press New note.</p></>}
          </div>
        )}
        {!only && entries && entries.length >= limit && <button className="btn secondary" onClick={() => setLimit((n) => n + PAGE)}>Show older</button>}
      </div>
    </div>
  )
}

/** The body cut at its "## " headings; the text before the first one has no name. */
function sectionsOf(body: string) {
  const parts = body.split(/^## (.+?)\s*$/m)
  const out = [{ name: '', text: parts[0].trim() }]
  for (let i = 1; i < parts.length; i += 2) out.push({ name: parts[i], text: parts[i + 1].trim() })
  return out.filter((s) => s.text)
}

function Card({ entry, open, onChanged }: { entry: TimelineEntry; open: boolean; onChanged: () => void }) {
  const app = useApp()
  const [note, setNote] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const { entries, byId } = app
  const sections = useMemo(() => sectionsOf(entry.body).map((s) => {
    let html: string
    // A hand-edited link with a broken %-code cannot be decoded; show that section as plain text.
    try { html = renderMarkdown(s.text, entry.path, (p) => entries.has(p), (id) => byId.get(id)?.title ?? null).html } catch { html = '' }
    return { ...s, html }
  }), [entry, entries, byId])
  const show = (s: (typeof sections)[number]) => (s.html ? <div className="markdown-body" dangerouslySetInnerHTML={{ __html: s.html }} /> : <pre>{s.text}</pre>)

  const follow = (e: React.MouseEvent) => {
    const a = (e.target as HTMLElement).closest('a')
    if (!a || a.target === '_blank') return
    e.preventDefault()
    const path = a.dataset.path ?? byId.get(a.dataset.id ?? '')?.path
    if (path && entries.has(path)) app.openPath(path)
    else app.toast('That file has been moved or deleted since.')
  }
  const save = async () => {
    if (!note?.trim()) return
    setBusy(true)
    try { await api.addTimelineNote(entry.id, note); setNote(null); onChanged() } catch (e) { app.toast((e as Error).message, 'error') } finally { setBusy(false) }
  }

  const at = new Date(entry.at)
  const who = entry.source === 'note' ? 'You' : entry.by ?? 'An agent'
  const aside = sections.filter((s) => s.name === 'Decisions' || s.name === 'Risks')
  const changed = sections.find((s) => s.name === 'What changed')
  const count = changed?.text.split('\n').filter((l) => l.startsWith('- ')).length ?? 0
  const items = entry.items.map((id) => byId.get(id)).filter((x) => x !== undefined)
  return (
    <li className={`tl-card ${entry.source}`} onClick={follow}>
      <span className="tl-dot" aria-hidden="true"><Icon name={entry.source === 'note' ? 'pen' : 'robot'} size={18} /></span>
      <article aria-label={entry.title}>
        <header>
          <h4>{entry.title}</h4>
          <span className="muted small">{who} · <time dateTime={entry.at}>{at.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })}</time>{entry.source === 'review' ? ' · you kept it' : entry.source === 'agent' ? ' · without review' : ''}</span>
        </header>
        {sections.filter((s) => !s.name || s.name === 'Why').map((s) => <section key={s.name}>{s.name && <h5>{s.name}</h5>}{show(s)}</section>)}
        {aside.length > 0 && <div className="tl-aside">{aside.map((s) => <section key={s.name} className={s.name.toLowerCase()}><h5>{s.name}</h5>{show(s)}</section>)}</div>}
        {items.length > 0 && <div className="tl-items">{items.map((x) => { const ic = fileIcon(x.path, x.type); return <button key={x.id} onClick={() => app.openPath(x.path)} title={x.path}><span style={{ color: ic.color }}><Icon name={ic.name} size={16} /></span>{x.title}</button> })}</div>}
        {changed && <details open={open}><summary>What changed: {count} {count === 1 ? 'item' : 'items'}</summary>{show(changed)}</details>}
        {sections.filter((s) => s.name && !['Why', 'Decisions', 'Risks', 'What changed', 'About'].includes(s.name)).map((s) => <section key={s.name}><h5>{s.name}</h5>{show(s)}</section>)}
        {note === null
          ? <button className="tl-add" onClick={() => setNote('')}><Icon name="plus" size={15} />Add a note</button>
          : <form className="tl-note" onSubmit={(e) => { e.preventDefault(); save() }}>
              <textarea className="input" rows={2} autoFocus aria-label={`Note on ${entry.title}`} placeholder="What did you learn since?" value={note} onChange={(e) => setNote(e.target.value)} />
              <div className="tl-actions"><span className="grow" /><button type="button" className="btn secondary small" onClick={() => setNote(null)}>Cancel</button><button type="submit" className="btn small" disabled={busy || !note.trim()}>Add</button></div>
            </form>}
      </article>
    </li>
  )
}
