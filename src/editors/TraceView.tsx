/**
 * Traceability tab: is every requirement built, tested and checked off?
 *
 * It looks like the Timeline: one card per requirement on a rail, unfinished
 * ones first. Inside a card the same three stops always come in the same order
 * (implemented, tested, criteria). A stop that nothing fills is a dashed, empty
 * ring, so a gap is a hole you can see. Below the requirements come the loose
 * ends: documents that should link to something and don't, and broken links.
 *
 * The service builds the report (rules in desktop/core/src/trace.rs), so this
 * tab, `jdc trace` and the exported files always agree. Read-only: coverage
 * changes by adding typed links in the Links panel. The report reloads when
 * any file changes.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { api, onEvent, type TraceItem, type TraceReport, type TraceRequirement } from '../api'
import { useApp } from '../state'
import { showInGraph } from '../graphNav'
import { Icon, fileIcon } from '../icons'
import { download } from './flowShared'
import '../timeline/timeline.css'
import './trace.css'

type Gap = TraceReport['gaps'][number]
/** How a stop or a card is doing. `none` is a stop that this requirement does not use. */
type State = 'done' | 'part' | 'hole' | 'none'
const STATE_ICON = { done: 'check', part: 'warning', hole: 'close' }

/** Headings for documents that link to nothing, by document type (`expected_link` in trace.rs). */
const LOOSE: Record<string, { title: string; hint: string }> = {
  'test-plan': { title: 'Test plans that test nothing', hint: 'Add a "tests" link from each one to what it tests.' },
  api: { title: 'API documents that implement nothing', hint: 'Add an "implements" link from each one to its requirement.' },
  'ui-plan': { title: 'UI plans that implement nothing', hint: 'Add an "implements" link from each one to its requirement.' },
}

/** What a requirement still lacks, in words, or null when it has no gap. */
function lacks(r: TraceRequirement, gaps: Gap[]) {
  const open = r.criteria.total - r.criteria.done
  const parts = [
    !r.implemented && !r.tested ? 'Nothing implements or tests it' : !r.implemented ? 'Nothing implements it' : !r.tested ? 'Nothing tests it' : '',
    gaps.some((g) => g.code === 'criteria_open') ? `Marked implemented with ${open} of ${r.criteria.total} criteria unchecked` : '',
    gaps.some((g) => g.code === 'broken_link') ? 'One of its links has nothing at the other end' : '',
  ].filter(Boolean)
  return parts.length ? parts.join('. ') + '.' : null
}

export function TraceView() {
  const app = useApp()
  const [report, setReport] = useState<TraceReport | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [onlyGaps, setOnlyGaps] = useState(false)
  const [filter, setFilter] = useState('')

  const load = useCallback(() => { api.traceability().then((r) => { setReport(r); setError(null) }).catch((e) => setError(e.message)) }, [])
  useEffect(() => { load() }, [load])
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | null = null
    const off = onEvent((e) => { if (['changed', 'removed', 'moved', 'tree', 'workspace'].includes(e.type)) { if (t) clearTimeout(t); t = setTimeout(load, 250) } })
    return () => { off(); if (t) clearTimeout(t) }
  }, [load])

  const doExport = async (format: 'md' | 'csv') => {
    try { download(`traceability.${format}`, await api.traceabilityText(format), format === 'md' ? 'text/markdown' : 'text/csv') } catch (e) { app.toast((e as Error).message, 'error') }
  }

  const { unfinished, complete, loose, broken } = useMemo(() => {
    const words = filter.toLowerCase().split(/\s+/).filter(Boolean)
    const matches = (...texts: string[]) => { const text = texts.join(' ').toLowerCase(); return words.every((w) => text.includes(w)) }
    const gapsOf = new Map<string, Gap[]>()
    for (const g of report?.gaps ?? []) gapsOf.set(g.item.id, [...(gapsOf.get(g.item.id) ?? []), g])
    const cards = (report?.requirements ?? [])
      .filter((r) => matches(r.title, ...r.tags, ...[r.implementedBy, r.testedBy, r.documentedBy, r.decisions, r.dependsOn, r.other].flat().map((x) => x.title)))
      .map((r) => ({ r, missing: lacks(r, gapsOf.get(r.id) ?? []) }))
    const holes = (r: TraceRequirement) => Number(!r.implemented) + Number(!r.tested)
    // Gaps of a requirement are drawn in its card; the rest are loose ends.
    const shown = new Set((report?.requirements ?? []).map((r) => r.id))
    const rest = (report?.gaps ?? []).filter((g) => !shown.has(g.item.id) && matches(g.item.title, g.message))
    const byKind = new Map<string, TraceItem[]>()
    for (const g of rest) if (g.code === 'unlinked') byKind.set(g.item.kind ?? '', [...(byKind.get(g.item.kind ?? '') ?? []), g.item])
    return {
      unfinished: cards.filter((c) => c.missing).sort((a, b) => holes(b.r) - holes(a.r)),
      complete: cards.filter((c) => !c.missing),
      loose: [...byKind],
      broken: rest.filter((g) => g.code === 'broken_link'),
    }
  }, [report, filter])

  const s = report?.summary
  const nothing = !unfinished.length && !loose.length && !broken.length && (onlyGaps || !complete.length)
  return (
    <div className="timeline trace">
      <div className="tl-head">
        <div className="grow"><h2>Traceability</h2><p className="muted">What builds and what tests each requirement. An empty ring is a gap.</p></div>
        {!!s && (s.requirements > 0 || s.gaps > 0) && <>
          <label className="gfilter"><input type="checkbox" checked={onlyGaps} onChange={() => setOnlyGaps((v) => !v)} />Only gaps</label>
          <input className="input" type="search" aria-label="Filter the report" placeholder="Filter" value={filter} onChange={(e) => setFilter(e.target.value)} />
          <select className="input" aria-label="Export" value="" onChange={(e) => { if (e.target.value) doExport(e.target.value as 'md' | 'csv') }}>
            <option value="">Export…</option><option value="md">Markdown (download)</option><option value="csv">CSV (download)</option>
          </select>
        </>}
      </div>
      {error && <div className="banner err">{error}</div>}
      {report && s && (
        <div className="tl-body">
          {s.requirements > 0 && (
            <div className="tr-meters">
              <Meter label="Implemented" done={s.implemented} total={s.requirements} />
              <Meter label="Tested" done={s.tested} total={s.requirements} />
              {s.criteriaTotal > 0 && <Meter label="Criteria checked" done={s.criteriaDone} total={s.criteriaTotal} />}
              <div className={`tr-meter ${s.gaps ? 'gaps' : ''}`}><b>{s.gaps}</b><span>{s.gaps === 1 ? 'gap' : 'gaps'} left</span></div>
            </div>
          )}
          {unfinished.length > 0 && <section><h3>With gaps ({unfinished.length})</h3><ol>{unfinished.map((c) => <Card key={c.r.id} {...c} />)}</ol></section>}
          {(loose.length > 0 || broken.length > 0) && (
            <section>
              <h3>Loose ends ({loose.reduce((n, [, items]) => n + items.length, 0) + broken.length})</h3>
              <ol>
                {loose.map(([kind, items]) => (
                  <Row key={kind} state="part" icon="link" title={LOOSE[kind]?.title ?? `${kind} documents that link to nothing`}>
                    <p className="muted small">{LOOSE[kind]?.hint}</p>
                    <div className="tl-items tr-dangling">{items.map((x) => <Chip key={x.id} item={x} />)}</div>
                  </Row>
                ))}
                {broken.length > 0 && (
                  <Row state="hole" title="Links with nothing at the other end">
                    {broken.map((g, i) => <Broken key={i} gap={g} />)}
                  </Row>
                )}
              </ol>
            </section>
          )}
          {!onlyGaps && complete.length > 0 && <section><h3>Without gaps ({complete.length})</h3><ol>{complete.map((c) => <Card key={c.r.id} {...c} />)}</ol></section>}
          {nothing && (
            <div className="tl-none">
              <Icon name="trace" size={44} />
              {filter ? <p>Nothing matches “{filter}”.</p>
                : s.requirements ? <><h2>No gaps</h2><p>Every requirement has an implementation and a test.</p></>
                : <><h2>No requirements yet</h2><p>Create one, or set a document's type to "requirement".</p></>}
            </div>
          )}
          <p className="muted small tr-rules">Only typed links count: "implements" and "tests" links that point to the requirement. To add one, open the document that implements or tests it and use its Links panel. The report shows recorded links; it does not prove that code or tests exist or pass.{s.archivedSkipped ? ` ${s.archivedSkipped} archived ${s.archivedSkipped === 1 ? 'requirement is' : 'requirements are'} left out.` : ''}</p>
        </div>
      )}
    </div>
  )
}

function Meter({ label, done, total }: { label: string; done: number; total: number }) {
  return (
    <div className="tr-meter">
      <b>{done}<small> of {total}</small></b><span>{label}</span>
      <Bar done={done} total={total} />
    </div>
  )
}
/** Always beside the same numbers in text, so screen readers skip it. */
const Bar = ({ done, total }: { done: number; total: number }) => <span className="tr-bar" aria-hidden="true"><i style={{ width: `${(done / total) * 100}%` }} /></span>

/** An item to open, or a red dashed name when nothing in the workspace has that id. */
function Chip({ item }: { item: TraceItem }) {
  const app = useApp()
  if (!item.path) return <span className="tr-gone" title="Nothing in the workspace has this id">{item.title} (missing)</span>
  const icon = fileIcon(item.path, item.type)
  return <button onClick={() => app.openPath(item.path!)} title={`${item.path}${item.status ? ` · ${item.status}` : ''}`}><span style={{ color: icon.color }}><Icon name={icon.name} size={16} /></span>{item.title}</button>
}

/**
 * A link with one end missing, drawn in the direction it was recorded. The report
 * names the two ends only inside its message, `Link "a relates_to b" points to…`;
 * when that cannot be taken apart, the message itself is shown.
 */
function Broken({ gap }: { gap: Gap }) {
  const { item, message } = gap
  const link = message.match(/^Link "(.+)" points/)?.[1] ?? ''
  const out = link.startsWith(`${item.id} `), into = link.endsWith(` ${item.id}`)
  if (item.missing || (!out && !into)) return <p className="tr-broken">{!item.missing && <Chip item={item} />}<span className="muted small">{message}</span></p>
  const rest = out ? link.slice(item.id.length + 1) : link.slice(0, -item.id.length - 1)
  const cut = out ? rest.indexOf(' ') : rest.lastIndexOf(' ')
  const type = out ? rest.slice(0, cut) : rest.slice(cut + 1), other = out ? rest.slice(cut + 1) : rest.slice(0, cut)
  const ends = [<Chip key="item" item={item} />, <span key="gone" className="tr-gone" title="Nothing in the workspace has this id">{other} (missing)</span>]
  if (into) ends.reverse()
  return <div className="tr-broken">{ends[0]}<span className="tr-wire">{type.replaceAll('_', ' ')}</span>{ends[1]}</div>
}

/** One card on the rail. */
function Row({ state, icon, title, head, children }: { state: Exclude<State, 'none'>; icon?: string; title: string; head?: ReactNode; children: ReactNode }) {
  return (
    <li className={`tl-card tr-${state}`}>
      <span className="tl-dot" aria-hidden="true"><Icon name={icon ?? STATE_ICON[state]} size={18} /></span>
      <article aria-label={title}>{head ?? <header><h4>{title}</h4></header>}{children}</article>
    </li>
  )
}

function Card({ r, missing }: { r: TraceRequirement; missing: string | null }) {
  const app = useApp()
  const { done, total } = r.criteria
  const mentions = r.other.filter((x) => !x.typed), linked = r.other.filter((x) => x.typed)
  const more: [string, TraceItem[]][] = [['Documented by', r.documentedBy], ['Decided by', r.decisions], ['Depends on', r.dependsOn], ['Other links', linked], ['Only mentioned, does not count', mentions]]
  const stop = (name: string, items: TraceItem[], filled: boolean) => (
    <Stop name={name} state={filled ? 'done' : 'hole'}>
      {!filled && <span className="tr-nothing">Nothing yet</span>}
      {items.length > 0 && <div className="tl-items">{items.map((x) => <Chip key={x.id} item={x} />)}</div>}
    </Stop>
  )
  return (
    <Row state={!missing ? 'done' : !r.implemented && !r.tested ? 'hole' : 'part'} title={r.title} head={
      <header className="tr-req">
        <div className="grow">
          <h4><button onClick={() => app.openPath(r.path!)} title={r.path!}>{r.title}</button>{r.status && <span className={`chip st-${r.status}`}>{r.status}</span>}</h4>
          {missing && <p>{missing}</p>}
        </div>
        <button className="icon-btn" title="Show in graph" aria-label={`Show ${r.title} in graph`} onClick={() => showInGraph(app.openPath, r.id)}><Icon name="graph" /></button>
      </header>
    }>
      <ul className="tr-track">
        {stop('Implemented', r.implementedBy, r.implemented)}
        {stop('Tested', r.testedBy, r.tested)}
        <Stop name="Criteria" state={!total ? 'none' : done === total ? 'done' : 'part'} empty={!done}>
          {total ? <><span className="small">{done} of {total} checked</span><Bar done={done} total={total} /></> : <span className="muted small">None written</span>}
        </Stop>
      </ul>
      {more.some(([, items]) => items.length) && (
        <dl className="tr-more">{more.filter(([, items]) => items.length).map(([name, items]) => <div key={name}><dt>{name}</dt><dd className="tl-items">{items.map((x) => <Chip key={x.id} item={x} />)}</dd></div>)}</dl>
      )}
    </Row>
  )
}

/** One stop on a card's track: a filled ring when done, half when begun, a dashed empty one when it is a gap. */
function Stop({ name, state, empty, children }: { name: string; state: State; empty?: boolean; children: ReactNode }) {
  return <li className={`tr-${state}${empty ? ' tr-empty' : ''}`}><span className="tr-ring" aria-hidden="true">{state === 'done' && <Icon name="check" size={14} />}</span><div><h5>{name}</h5>{children}</div></li>
}
