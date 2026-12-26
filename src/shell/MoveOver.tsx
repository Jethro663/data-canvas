/**
 * Moving an older project's files into the one folder jdc/. Projects made
 * before that rule have docs, boards, models and more in their top folder.
 *
 * `MoveOverOffer` is the card in the Explorer. It can be put away; the command
 * palette keeps the command. `MoveOverDialog` shows exactly what would move,
 * what stays and why, and which other files get corrected links. The service
 * decides all of that (desktop/core/src/layout.rs).
 */
import { useEffect, useState } from 'react'
import { api, type LayoutPlan } from '../api'
import { useApp } from '../state'
import { Icon } from '../icons'

const n = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`

export function MoveOverOffer() {
  const app = useApp()
  const ws = app.status.workspace
  const key = `jdc:keepLayout:${ws?.root}`
  const [away, setAway] = useState(() => localStorage.getItem(key) === '1')
  if (!ws?.oldLayout || away) return null
  return (
    <div className="banner info">
      <span className="grow" style={{ flexBasis: '100%' }}>J-D-C now keeps its files in one folder, <code>jdc</code>. This project still has them in the top folder.</span>
      <button className="btn small" onClick={() => app.runCommand('move-over')}>Move them…</button>
      <button className="btn secondary small" title="Hide this. The command palette can still do it." onClick={() => { localStorage.setItem(key, '1'); setAway(true) }}>Not now</button>
    </div>
  )
}

/** `save` stores all unsaved edits and tells whether that worked. */
export function MoveOverDialog({ save, onClose }: { save: () => Promise<boolean>; onClose: () => void }) {
  const app = useApp()
  const [plan, setPlan] = useState<LayoutPlan | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  // Save first, so the plan and the move see what is on the screen.
  useEffect(() => { save().then((ok) => { if (!ok) throw new Error('Some edits could not be saved. Save or close those files first.') }).then(api.layout).then(setPlan).catch((e) => setError(e.message)) }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const move = async () => {
    setBusy(true)
    setError('')
    try {
      const done = await api.moveOver()
      await app.refresh()
      onClose()
      app.toast(`Moved ${n(done.moved, 'file')} into jdc/.`)
      for (const p of done.problems) app.toast(p, 'error')
    } catch (e) {
      setError((e as Error).message)
      await app.refresh().catch(() => {})
    } finally { setBusy(false) }
  }

  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose() }} onKeyDown={(e) => { if (e.key === 'Escape' && !busy) onClose() }}>
      <div className="dialog" role="dialog" aria-label="Move J-D-C's files into jdc" style={{ width: 'min(680px, 94vw)' }}>
        <h2>Move J-D-C's files into jdc/</h2>
        {!plan && !error && <p className="muted">Looking…</p>}
        {plan && <>
          <p>{plan.moves.length ? `${n(plan.moves.length, 'file')} will move. Links, old versions and deleted files follow, and ids stay the same.` : 'There is nothing to move.'}</p>
          <List open rows={plan.moves.map((m) => ({ key: m.from, text: m.from, more: `→ ${m.to}` }))} title={`Moves (${plan.moves.length})`} />
          <List rows={plan.stays.map((s) => ({ key: s.path, text: s.path, more: s.why }))} title={`Stays where it is (${plan.stays.length})`} />
          <List rows={plan.edits.map((p) => ({ key: p, text: p, more: '' }))} title={`Also changed, so it shows the new places (${plan.edits.length})`} />
        </>}
        {error && <p className="sev-error" role="alert"><Icon name="error" size={16} /> {error}</p>}
        <div className="row">
          <button className="btn secondary" disabled={busy} onClick={onClose}>Cancel</button>
          <button className="btn" autoFocus disabled={busy || !plan?.moves.length} onClick={move}>{busy ? 'Moving…' : 'Move'}</button>
        </div>
      </div>
    </div>
  )
}

/** Longest list drawn; a project's own docs folder can hold thousands of files. */
const MAX_ROWS = 300

function List({ title, rows, open }: { title: string; rows: { key: string; text: string; more: string }[]; open?: boolean }) {
  if (!rows.length) return null
  return (
    <details open={open}>
      <summary>{title}</summary>
      <ul className="small" style={{ maxHeight: 220, overflow: 'auto', margin: '6px 0 12px', paddingLeft: 18 }}>
        {rows.slice(0, MAX_ROWS).map((r) => <li key={r.key}><span className="mono">{r.text}</span> <span className="muted">{r.more}</span></li>)}
        {rows.length > MAX_ROWS && <li className="muted">and {rows.length - MAX_ROWS} more</li>}
      </ul>
    </details>
  )
}
