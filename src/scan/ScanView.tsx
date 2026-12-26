/**
 * Code scan tab: what the code holds that the canvas does not say, and the
 * other way round. On an empty canvas that is a first draft of a board, an ERD
 * and an API list; later it is the drift between the two.
 *
 * The person ticks what the canvas should take over, and the ticked rows go to
 * the Review tab as a proposal. Nothing is written from here. What the scan is
 * unsure about has its own list, because a gap that is named is better than a
 * drawing that looks certain.
 *
 * Items whose pinned code changed ("stale") are listed too, with what the scan
 * can add: whether it found a difference in them.
 */
import { useState } from 'react'
import { api } from '../api'
import { useApp } from '../state'
import { REVIEW_PATH } from '../graphNav'
import { Icon } from '../icons'
import { asText, buildDraft, type Area, type AreaState, type Row } from './scan.mjs'
import { ignoreKey } from './useScan'
import '../review/review.css'
import './scan.css'

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
const AREAS: { id: Area; name: string; thing: string; icon: string; color: string }[] = [
  { id: 'board', name: 'Board', thing: 'part', icon: 'board', color: 'var(--c-board)' },
  { id: 'erd', name: 'ERD', thing: 'table', icon: 'erd', color: 'var(--c-erd)' },
  { id: 'api', name: 'API list', thing: 'route', icon: 'doc', color: 'var(--c-doc)' },
]
const TAG = { new: { cls: 'added', word: 'New' }, add: { cls: 'added', word: 'In code' }, change: { cls: 'changed', word: 'Different' }, remove: { cls: 'removed', word: 'Not in code' } }
/** Rows shown per area before "Show all". */
const SHORT = 40

export function ScanView() {
  const app = useApp()
  const { result, busy, error, ignored, ignore } = app.scan
  /** Ticks the person changed; every other row has the scan's suggestion. */
  const [ticks, setTicks] = useState<Record<string, boolean>>({})
  const [sending, setSending] = useState(false)

  if (error) return <div className="banner err">The scan did not work: {error}</div>
  if (!result) return <div className="review"><div className="rv-none"><Icon name="code" size={44} /><h2>Reading the code…</h2><p>It is read as text on this computer. Nothing is run and nothing is sent anywhere.</p></div></div>

  const { found, areas } = result
  const rows = result.rows.filter((r) => !ignored.has(ignoreKey(r))), hidden = result.rows.filter((r) => ignored.has(ignoreKey(r)))
  const isOn = (r: Row) => r.fix && (ticks[ignoreKey(r)] ?? r.on)
  const tick = (list: Row[], on: boolean) => setTicks((t) => ({ ...t, ...Object.fromEntries(list.map((r) => [ignoreKey(r), on])) }))
  const ticked = rows.filter(isOn)
  const fresh = AREAS.every((a) => areas[a.id].state !== 'compared' && areas[a.id].state !== 'unknown')
  const unsure = [...found.notes.general, ...found.notes.parts, ...found.notes.tables, ...found.notes.routes]
  const differences = rows.filter((r) => r.change !== 'new').length

  const send = async () => {
    setSending(true)
    try {
      const now = new Date(), today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
      const draft = buildDraft(ticked, found, { ids: new Set(app.byId.keys()), paths: new Set(app.entries.keys()) }, { today, home: app.status.workspace?.home })
      const drafted = ticked.some((r) => r.change === 'new')
      await api.propose({
        ...draft, agent: 'the code scan',
        title: drafted ? 'Draft from the code' : 'Bring the canvas up to date with the code',
        message: drafted ? 'Read from the code as text. Keep what is right and reject the rest; "Code scan: what to check" lists what the scan was not sure about.' : `${plural(ticked.length, 'difference')} between the code and the canvas.`,
        why: drafted ? 'The code was scanned to draw what it holds.' : 'The code had changed, and the canvas still said the old thing.',
      })
      setTicks({})
      app.openPath(REVIEW_PATH, { view: 'review' })
    } catch (e) { app.toast((e as Error).message, 'error') } finally { setSending(false) }
  }
  const copy = () => navigator.clipboard.writeText(asText(rows, found)).then(() => app.toast('Copied. Paste it to an agent.')).catch(() => app.toast('The browser did not allow copying.', 'error'))

  return (
    <div className="review scan">
      <div className="rv-head">
        <div className="grow">
          <h2>{!found.files.length ? 'No code here' : !rows.length && !fresh ? 'No differences found' : differences ? `${plural(differences, 'difference')} between code and canvas` : 'Draft a canvas from this code'}</h2>
          <p>{found.files.length
            ? <>Read {plural(found.files.length, 'file')} as text{busy ? '. Reading again…' : '.'} What is missing here can still be in the code.</>
            : 'This folder has no code that the scan can read. Open the folder that holds your project; the canvas lives in the same folder.'}</p>
        </div>
        {rows.length > 0 && <div className="rv-actions">
          {differences > 0 && <button className="btn secondary" title="Copy the differences as text, for when the code should change and not the canvas" onClick={copy}>Copy for an agent</button>}
          <button className="btn" disabled={!ticked.length || sending} onClick={send}>{ticked.length ? `Review ${fresh ? 'the draft' : plural(ticked.length, 'change')}` : 'Nothing ticked'}</button>
        </div>}
      </div>
      <div className="rv-body">
        {found.files.length > 0 && AREAS.map((a) => <AreaCard key={a.id} area={a} state={areas[a.id]} rows={rows.filter((r) => r.area === a.id)} isOn={isOn} onTick={tick} onIgnore={(r) => ignore([r], true)} />)}
        <Stale rows={rows} compared={AREAS.flatMap((a) => (areas[a.id].state === 'compared' ? areas[a.id].items ?? [] : [])).map((i) => i.id)} />
        {unsure.length > 0 && (
          <section className="rv-file" aria-label="What the scan was not sure about">
            <header><span className="ficon" style={{ color: 'var(--warn)' }}><Icon name="warning" size={20} /></span><h3 className="grow">What the scan was not sure about</h3></header>
            <ul className="scan-notes">{unsure.map((n) => <li key={n}>{n}</li>)}</ul>
          </section>
        )}
        {hidden.length > 0 && (
          <details className="rv-file">
            <summary>{plural(hidden.length, 'ignored difference')}</summary>
            <div className="rv-rows">{hidden.map((r) => <div key={ignoreKey(r)} className="rv-row"><div className="rv-line"><Tag row={r} /><Label row={r} /><button className="btn secondary small" onClick={() => ignore([r], false)}>Show again</button></div></div>)}</div>
          </details>
        )}
      </div>
    </div>
  )
}

const Tag = ({ row }: { row: Row }) => <span className={`rv-tag ${TAG[row.change].cls}`}>{TAG[row.change].word}</span>
const Label = ({ row }: { row: Row }) => <div className="grow"><b>{row.label}</b><div className="muted small">{row.detail}</div></div>

interface AreaProps { area: (typeof AREAS)[number]; state: AreaState; rows: Row[]; isOn: (r: Row) => boolean; onTick: (rows: Row[], on: boolean) => void; onIgnore: (r: Row) => void }

function AreaCard({ area, state, rows, isOn, onTick, onIgnore }: AreaProps) {
  const [all, setAll] = useState(false)
  const own = rows.filter((r) => r.fix), on = own.filter(isOn).length, fresh = state.state === 'new'
  const say = state.why ? `${state.why}${state.state === 'unknown' ? ` So your ${area.name === 'ERD' ? 'ERD was' : 'documents were'} not compared.` : ''}`
    : fresh ? '' : `${rows.length ? plural(rows.length, 'difference') : 'No difference'} in ${plural(state.count ?? 0, area.thing)}.`
  return (
    <section className="rv-file" aria-label={area.name}>
      <header>
        <span className="ficon" style={{ color: area.color }}><Icon name={area.icon} size={20} /></span>
        <div className="grow"><h3>{area.name}</h3>{say && <span className="muted small">{say}</span>}</div>
        {own.length > 1 && <button className="btn secondary small" onClick={() => onTick(own, on < own.length)}>{on < own.length ? 'Tick all' : 'Tick none'}</button>}
      </header>
      {rows.length > 0 && <div className="rv-rows">
        {(all ? rows : rows.slice(0, SHORT)).map((r) => (
          <div key={ignoreKey(r)} className="rv-row">
            <div className="rv-line">
              <label className="scan-tick grow">
                <input type="checkbox" checked={isOn(r)} disabled={!r.fix} onChange={(e) => onTick([r], e.target.checked)} />
                <Tag row={r} /><Label row={r} />
              </label>
              {r.change !== 'new' && <button className="btn secondary small" title="Do not show this difference again unless it changes" onClick={() => onIgnore(r)}>Ignore</button>}
            </div>
          </div>
        ))}
        {!all && rows.length > SHORT && <button className="btn secondary small" onClick={() => setAll(true)}>Show all {rows.length}</button>}
      </div>}
    </section>
  )
}

/** Items marked stale because a pinned file changed. The scan can only speak about what it compares. */
function Stale({ rows, compared }: { rows: Row[]; compared: string[] }) {
  const app = useApp()
  const stale = app.tree.files.filter((f) => f.stale && f.id)
  if (!stale.length) return null
  const check = (id: string) => api.changePins({ item: id, check: true }).then(() => app.toast('Marked as checked.')).catch((e) => app.toast((e as Error).message, 'error'))
  return (
    <section className="rv-file" aria-label="Items whose code changed">
      <header><span className="ficon" style={{ color: 'var(--warn)' }}><Icon name="sync" size={20} /></span><div className="grow"><h3>Items whose code changed</h3><span className="muted small">A file pinned to them is not as it was when they were last checked.</span></div></header>
      <div className="rv-rows">{stale.map((f) => {
        const n = rows.filter((r) => r.item?.id === f.id).length
        return (
          <div key={f.path} className="rv-row"><div className="rv-line">
            <div className="grow"><b>{f.title}</b><div className="muted small">{n ? `The scan found ${plural(n, 'difference')}, listed above.` : compared.includes(f.id!) ? 'The scan found no difference. It compares names and types, not what the text says.' : 'The scan does not compare this one. Read it yourself.'}</div></div>
            <button className="btn secondary small" onClick={() => app.openPath(f.path)}>Open</button>
            {!n && <button className="btn small" title="Mark this item as checked against its code as it is now" onClick={() => check(f.id!)}>Still right</button>}
          </div></div>
        )
      })}</div>
    </section>
  )
}
