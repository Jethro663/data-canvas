/**
 * The side of an item that is code. The panel shows the code pinned to the
 * open item, whole files or parts of them, whether it changed since the item was last checked, and what a
 * change here would touch. For an open code file it shows the items that
 * describe it. The rules are in desktop/core/src/pins.rs and desktop/core/src/impact.rs.
 *
 * StaleBanner is the message above an item whose pinned code changed.
 */
import { useEffect, useState } from 'react'
import { api, placeOf, type Impact, type ImpactRow, type PinnedCode, type Pins } from '../api'
import { useApp } from '../state'
import { Icon, fileIcon } from '../icons'
import { SCAN_PATH } from '../graphNav'
import { ignoreKey } from '../scan/useScan'
import '../scan/scan.css'

const PINNABLE = ['doc', 'board', 'erd']
const STATES = {
  ok: { label: 'checked', about: 'This code is as it was when the item was last checked.' },
  changed: { label: 'changed', about: 'This code changed since the item was last checked.' },
  moved: { label: 'moved', about: 'The same code is now somewhere else. "Still right" follows it.' },
  lost: { label: 'lost', about: 'This part is not in the file any more. It may have a new name.' },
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
  const [narrowing, setNarrowing] = useState('')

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
  const change = (body: { box?: string; add?: string[]; remove?: string[]; check?: true | string[]; move?: { from: string; to: string } }) =>
    api.changePins({ item: shown!, ...body }).then((pins) => { setFound((f) => (f?.path === shown ? { ...f, pins } : f)); setFind(''); setNarrowing('') }).catch((e) => app.toast((e as Error).message, 'error'))

  if (!shown) return <StaleList />
  const now = found?.path === shown ? found : null
  const files = now?.pins?.files ?? []
  const pinned = new Set(files.map((f) => f.path))
  const open = (f: PinnedCode) => f.state !== 'missing' && app.openPath(f.now ?? f.path, f.lines && { anchor: `L${f.lines[0]}` })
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
          {now && !files.length && <div className="empty">Pin the files that build this item, or only the functions. When one of them changes, the item is marked, so its text does not go out of date unseen.</div>}
          {files.map((f) => {
            const place = placeOf(f), key = `${place} ${f.box ?? ''}`, choosing = f.state === 'lost' || narrowing === key
            return (
              <div key={key}>
                <div className={`tree-row${f.part || f.box ? ' two' : ''}`} title={`${place}\n${f.box ? `Of the box "${f.boxLabel ?? 'deleted'}"\n` : ''}${STATES[f.state].about}${f.now ? `\nNow: ${placeOf({ path: f.now, part: f.partNow ?? f.part })}` : ''}`} onClick={() => open(f)}>
                  <PinName pin={f} />
                  <span className={`chip${f.state === 'ok' ? '' : ' stale'}`}>{STATES[f.state].label}</span>
                  {!f.part && f.state !== 'missing' && <button className={`icon-btn${choosing ? ' on' : ''}`} title="Pin only a part of this file" aria-label={`Pin only a part of ${f.path}`} aria-expanded={choosing} onClick={(e) => { e.stopPropagation(); setNarrowing(choosing ? '' : key) }}><Icon name="codeBlock" /></button>}
                  <button className="icon-btn" title="Remove this pin" aria-label={`Remove the pin of ${place}`} onClick={(e) => { e.stopPropagation(); change({ box: f.box, remove: [place] }) }}><Icon name="close" /></button>
                </div>
                {choosing && <PartPicker pin={f} path={f.now ?? f.path} onPick={(part) => change({ box: f.box, move: { from: place, to: `${f.now ?? f.path} @ ${part}` } })} />}
              </div>
            )
          })}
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

/** A pinned file or part. Below it: the file of a part, and the box that the pin is for. */
function PinName({ pin }: { pin: PinnedCode }) {
  const path = pin.now ?? pin.path
  if (!pin.part && !pin.box) return <FileName path={path} />
  const ic = fileIcon(path, 'file'), file = path.split('/').pop()
  const about = [pin.part && file, pin.lines && `lines ${pin.lines[0]} to ${pin.lines[1]}`, pin.box && (pin.boxLabel === undefined ? 'its box was deleted' : `for ${pin.boxLabel || 'a box without a name'}`)].filter(Boolean).join(', ')
  return <><span className="ficon" style={{ color: ic.color }}><Icon name={ic.name} /></span><span className="name">{pin.partNow ?? pin.part ?? file}<small className="muted">{about}</small></span></>
}

/**
 * Chooses a function, class or block of a file: to pin less than the whole file,
 * or to say where a lost part went. Names come from the service. What has no
 * name can be found by typing a piece of its first line.
 */
function PartPicker({ pin, path, onPick }: { pin: PinnedCode; path: string; onPick: (part: string) => void }) {
  const app = useApp()
  const [parts, setParts] = useState<{ name: string; lines: [number, number] }[] | null>(null)
  const [text, setText] = useState('')
  useEffect(() => {
    let current = true
    api.parts(path).then((r) => { if (current) setParts(r.parts) }).catch(() => { if (current) setParts([]) })
    return () => { current = false }
  }, [path, app.tree])
  const term = text.trim(), low = term.toLowerCase(), maybe = pin.maybe ?? []
  // The likely new names come first. A name can be there twice; then only a piece of its line tells which.
  const known = (parts ?? []).filter((p, i, all) => all.findIndex((q) => q.name === p.name) === i)
  const rows = [...known.filter((p) => maybe.includes(p.name)), ...known.filter((p) => !maybe.includes(p.name))].filter((p) => p.name.toLowerCase().includes(low))
  const lost = pin.state === 'lost'
  return (
    <div className="part-picker">
      {lost && <p>{maybe.length ? `"${pin.part}" is now called "${maybe[0]}", it seems. Is that right?` : `"${pin.part}" is not in this file any more. Where did it go?`}</p>}
      <input className="input" placeholder="Name, or a piece of its first line" aria-label={lost ? `Where ${pin.part} went` : 'Part to pin'} value={text} onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && term) onPick(rows[0]?.name ?? term); if (e.key === 'Escape') setText('') }} />
      <div className="rows">
        {rows.map((p) => <button key={p.name} className="tree-row" onClick={() => onPick(p.name)}><span className="name">{p.name}</span>{maybe.includes(p.name) && <span className="chip">same code</span>}<span className="meta">{p.lines[0]} to {p.lines[1]}</span></button>)}
        {term && !rows.some((p) => p.name === term) && <button className="tree-row" onClick={() => onPick(term)}><span className="name">Find the line with &quot;{term}&quot;</span></button>}
        {parts && !parts.length && !term && <div className="empty">No names were found in this file. Type a piece of the line where the part starts.</div>}
      </div>
    </div>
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
  const names = (state: string) => (pins?.files ?? []).filter((f) => f.state === state).map((f) => { const file = f.path.split('/').pop()!; return f.part ? `${f.part} in ${file}` : file })
  const changed = names('changed'), missing = names('missing'), lost = names('lost')
  if (!changed.length && !missing.length && !lost.length) return null
  // The scan can answer part of the question, for the items it compares.
  const rows = app.scan.result?.rows.filter((r) => r.item?.path === path && !app.scan.ignored.has(ignoreKey(r))).length ?? 0
  const say = (list: (string | undefined)[], verb: string) => (list.length ? `${list.slice(0, 3).join(', ')}${list.length > 3 ? ` and ${list.length - 3} more` : ''} ${verb}` : '')
  return (
    <div className="banner warn">
      <Icon name="code" size={18} />
      <span className="grow">{[say(changed, 'changed'), say(missing, missing.length > 1 ? 'are missing' : 'is missing'), say(lost, lost.length > 1 ? 'are not there any more' : 'is not there any more')].filter(Boolean).join('; ')} since this was last checked. {rows ? `The code scan found ${rows} difference${rows > 1 ? 's' : ''}.` : 'Does it still fit?'}</span>
      <button className="btn secondary small" onClick={rows ? () => app.openPath(SCAN_PATH, { view: 'scan' }) : onShow}>Show</button>
      {!missing.length && !lost.length && !rows && <button className="btn small" title="Mark this item as checked against its code as it is now" onClick={() => api.changePins({ item: path, check: true }).then((p) => { setPins(p); app.toast('Marked as checked.') }).catch((e) => app.toast((e as Error).message, 'error'))}>Still right</button>}
    </div>
  )
}
