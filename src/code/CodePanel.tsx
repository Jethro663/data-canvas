/**
 * The side of an item that is code. The panel shows the files pinned to the
 * open item, whether they changed since the item was last checked, and what a
 * change here would touch. For an open code file it shows the items that
 * describe it. The rules are in desktop/core/src/pins.rs and desktop/core/src/impact.rs.
 *
 * StaleBanner is the message above an item whose pinned code changed.
 */
import { useEffect, useState } from 'react'
import { api, type Impact, type ImpactRow, type Pins } from '../api'
import { useApp } from '../state'
import { Icon, fileIcon } from '../icons'
import { SCAN_PATH } from '../graphNav'
import { ignoreKey } from '../scan/useScan'
import '../scan/scan.css'

const PINNABLE = ['doc', 'board', 'erd']
const STATES = {
  ok: { label: 'checked', about: 'This file is as it was when the item was last checked.' },
  changed: { label: 'changed', about: 'This file changed since the item was last checked.' },
  moved: { label: 'moved', about: 'The same file is now somewhere else. "Still right" follows it.' },
  missing: { label: 'missing', about: 'This file does not exist any more. Remove the pin, or pin the file that replaced it.' },
}

export function CodePanel() {
  const app = useApp()
  const g = app.groups[app.focused]
  const path = g?.tabs.find((t) => t.key === g.active)?.path
  const entry = path ? app.entries.get(path) : undefined
  const pinnable = !!entry && PINNABLE.includes(entry.type)
  const shown = entry && (pinnable || entry.type === 'file') ? entry.path : null
  const [found, setFound] = useState<{ path: string; pins: Pins | null; impact: Impact } | null>(null)
  const [error, setError] = useState('')
  const [typed, setTyped] = useState({ path: '', text: '' })

  useEffect(() => {
    if (!shown) return
    let current = true
    Promise.all([pinnable ? api.pins(shown) : null, api.impact(shown)])
      .then(([pins, impact]) => { if (current) { setFound({ path: shown, pins, impact }); setError('') } })
      .catch((e) => { if (current) setError((e as Error).message) })
    return () => { current = false }
  }, [shown, pinnable, app.tree])

  // What was typed belongs to one item.
  const find = typed.path === shown ? typed.text : ''
  const setFind = (text: string) => setTyped({ path: shown ?? '', text })
  const change = (body: { add?: string[]; remove?: string[]; check?: true | string[] }) =>
    api.changePins({ item: shown!, ...body }).then((pins) => { setFound((f) => (f?.path === shown ? { ...f, pins } : f)); setFind('') }).catch((e) => app.toast((e as Error).message, 'error'))

  if (!shown) return <StaleList />
  const now = found?.path === shown ? found : null
  const files = now?.pins?.files ?? []
  const pinned = new Set(files.map((f) => f.path))
  const term = find.trim().toLowerCase()
  const matches = term ? app.tree.files.filter((f) => f.type === 'file' && !pinned.has(f.path) && f.path.toLowerCase().includes(term)).slice(0, 8) : []
  return (
    <>
      <div className="panel-title"><span>Code</span></div>
      <div className="panel-body code-panel" onDragOver={(e) => { if (pinnable) e.preventDefault() }}
        onDrop={(e) => { const from = e.dataTransfer.getData('application/jdc-path'); if (pinnable && from) { e.preventDefault(); change({ add: [from] }) } }}>
        <ScanLine />
        <div className="pad"><b>{entry!.title}</b>
          {pinnable && <div><button className="btn small" title="One Markdown file with this item, its links and its code, ready to give to an agent" onClick={() => app.makePack(shown)}>Make a pack</button></div>}
        </div>
        {error && <div className="pad sev-error">{error}</div>}
        {pinnable && <>
          <div className="section-head">Pinned code ({files.length})</div>
          {now && !files.length && <div className="empty">Pin the files that build this item. When one of them changes, the item is marked, so its text does not go out of date unseen.</div>}
          {files.map((f) => (
            <div key={f.path} className="tree-row" title={`${f.path}\n${STATES[f.state].about}${f.now ? `\nNow: ${f.now}` : ''}`} onClick={() => f.state !== 'missing' && app.openPath(f.now ?? f.path)}>
              <FileName path={f.now ?? f.path} />
              <span className={`chip${f.state === 'ok' ? '' : ' stale'}`}>{STATES[f.state].label}</span>
              <button className="icon-btn" title="Remove this pin" aria-label={`Remove the pin of ${f.path}`} onClick={(e) => { e.stopPropagation(); change({ remove: [f.path] }) }}><Icon name="close" /></button>
            </div>
          ))}
          {files.some((f) => f.state === 'changed' || f.state === 'moved') && <div className="pad"><button className="btn small" title="Mark the item as checked against its code as it is now" onClick={() => change({ check: true })}>Still right</button></div>}
          <div className="pad"><input className="input" placeholder="Pin a file: type part of its name" aria-label="Pin a file" value={find} onChange={(e) => setFind(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && matches[0]) change({ add: [matches[0].path] }); if (e.key === 'Escape') setFind('') }} /></div>
          {matches.map((f) => <button key={f.path} className="tree-row" title={f.path} onClick={() => change({ add: [f.path] })}><FileName path={f.path} /><Icon name="plus" size={14} /></button>)}
          {term && !matches.length && <div className="empty">No other file has this in its name.</div>}
        </>}
        {now && <ImpactLists impact={now.impact} listed={pinned} />}
      </div>
    </>
  )
}

function FileName({ path }: { path: string }) {
  const ic = fileIcon(path, 'file')
  const at = path.lastIndexOf('/')
  return <><span className="ficon" style={{ color: ic.color }}><Icon name={ic.name} /></span><span className="name">{path.slice(at + 1)}{at > 0 && <small className="muted"> {path.slice(0, at)}</small>}</span></>
}

/** What to do about a change, in the order to do it. `listed` files are already on screen as pins. */
function ImpactLists({ impact, listed }: { impact: Impact; listed: Set<string> }) {
  const app = useApp()
  const { reRead, mayBreak, tests } = impact
  const group = (title: string, about: string, rows: ImpactRow[]) => rows.length > 0 && (
    <>
      <div className="section-head" title={about}>{title} ({rows.length})</div>
      {rows.map((r) => (
        <div key={r.path} className="tree-row two" title={r.path} onClick={() => app.openPath(r.path)}>
          <span className="name">{r.title ?? r.path.split('/').pop()}<small className="muted">{r.why}</small></span>
        </div>
      ))}
    </>
  )
  const nothing = ![reRead.items, reRead.code, mayBreak.items, mayBreak.code, tests.files, tests.plans].some((l) => l.length)
  return (
    <>
      <div className="impact-head"><b>If you change this</b></div>
      {nothing && <div className="empty">Nothing here points to it, and no test for it was found.</div>}
      {group('Read again', 'Decides or explains this, so read it before the change', [...reRead.items, ...reRead.code.filter((r) => !listed.has(r.path))])}
      {group('May break', 'Depends on this, so check it after the change', [...mayBreak.items, ...mayBreak.code])}
      {group('Tests to run', 'Test files that reach this code, and test plans linked to it', [...tests.files, ...tests.plans])}
      {impact.more > 0 && <div className="empty">{impact.more} more are not listed.</div>}
    </>
  )
}

/** The way to the code scan, with what it found last. */
function ScanLine() {
  const { scan, openPath } = useApp()
  const matches = scan.result && Object.values(scan.result.areas).some((a) => a.state === 'compared')
  return (
    <button className="scan-open" onClick={() => openPath(SCAN_PATH, { view: 'scan' })}>
      <Icon name="search" size={18} />
      <span><b>{scan.count ? `${scan.count} difference${scan.count === 1 ? '' : 's'} with the code` : matches ? 'No differences found' : 'Scan the code'}</b><small className="muted">{scan.count || matches ? 'Open the code scan' : 'Draft a board, ERD and API list from it, or see what no longer matches'}</small></span>
    </button>
  )
}

/** Shown when no item is open: every item that has pins, the stale ones first. */
function StaleList() {
  const app = useApp()
  const [all, setAll] = useState<Pins[]>([])
  useEffect(() => { api.allPins().then(setAll).catch(() => setAll([])) }, [app.tree])
  const rows = [...all.filter((p) => p.stale), ...all.filter((p) => !p.stale)]
  return (
    <>
      <div className="panel-title"><span>Code</span></div>
      <div className="panel-body code-panel">
        <ScanLine />
        <div className="empty">Open a document, board, ERD or code file to see which code belongs to it and what a change would touch.</div>
        {rows.length > 0 && <div className="section-head">Items with pinned code ({rows.length})</div>}
        {rows.map((p) => (
          <div key={p.item} className="tree-row" onClick={() => p.path && app.openPath(p.path)}>
            <span className="name">{p.title ?? p.item}</span>{p.stale ? <span className="chip stale">stale</span> : <span className="meta">{p.files.length}</span>}
          </div>
        ))}
      </div>
    </>
  )
}

export function StaleBanner({ path, onShow }: { path: string; onShow: () => void }) {
  const app = useApp()
  const [pins, setPins] = useState<Pins | null>(null)
  useEffect(() => { let current = true; api.pins(path).then((p) => { if (current) setPins(p) }).catch(() => {}); return () => { current = false } }, [path, app.tree])
  const names = (state: string) => (pins?.files ?? []).filter((f) => f.state === state).map((f) => f.path.split('/').pop())
  const changed = names('changed'), missing = names('missing')
  if (!changed.length && !missing.length) return null
  // The scan can answer part of the question, for the items it compares.
  const rows = app.scan.result?.rows.filter((r) => r.item?.path === path && !app.scan.ignored.has(ignoreKey(r))).length ?? 0
  const say = (list: (string | undefined)[], verb: string) => (list.length ? `${list.slice(0, 3).join(', ')}${list.length > 3 ? ` and ${list.length - 3} more` : ''} ${verb}` : '')
  return (
    <div className="banner warn">
      <Icon name="code" size={18} />
      <span className="grow">{[say(changed, 'changed'), say(missing, missing.length > 1 ? 'are missing' : 'is missing')].filter(Boolean).join('; ')} since this was last checked. {rows ? `The code scan found ${rows} difference${rows > 1 ? 's' : ''}.` : 'Does it still fit?'}</span>
      <button className="btn secondary small" onClick={rows ? () => app.openPath(SCAN_PATH, { view: 'scan' }) : onShow}>Show</button>
      {!missing.length && !rows && <button className="btn small" title="Mark this item as checked against its code as it is now" onClick={() => api.changePins({ item: path, check: true }).then((p) => { setPins(p); app.toast('Marked as checked.') }).catch((e) => app.toast((e as Error).message, 'error'))}>Still right</button>}
    </div>
  )
}
