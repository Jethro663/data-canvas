/**
 * Review tab: what an agent wants to change, shown where each change lives.
 * New shapes glow on the board, changed fields light up in the ERD, and changed
 * text shows before and after. The person keeps or rejects each piece, then
 * applies the result or sends the proposal back with a note.
 *
 * Nothing here writes a file by itself. `Apply` builds the final content of
 * each file (pieces.mjs) and sends it to the service together with the versions
 * it was built from; if anything changed meanwhile, the service writes nothing
 * and this tab loads the new state.
 *
 * Code files the agent changed show next to the canvas change they are pinned to
 * (CodeChanges.tsx). They are already written; the person can only say what needs work.
 *
 * Choices and notes are kept per proposal in localStorage ("jdc:review:<id>"),
 * so closing the tab, or a new round after sending back, does not lose them.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, onEvent, type CodeChange, type CodeChanges, type ReviewInfo } from '../api'
import { useApp, type Toast } from '../state'
import { TIMELINE_PATH } from '../graphNav'
import { Icon, fileIcon } from '../icons'
import { renderMarkdown } from '../markdown'
import { boardDiagram, erdDiagram } from '../export/diagrams.mjs'
import { splitFrontmatter } from '../frontmatter.mjs'
import { buildReview, decide, defaults, outcome, overlaps, overlay, type Piece, type ReviewFile } from './pieces.mjs'
import { CodeRows, needsWork, type CodeMarks } from './CodeChanges'
import './review.css'

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`
const WORD = { added: 'New', changed: 'Changed', removed: 'Removed', moved: 'Moved' }
const sentence = (p: Piece) => `${WORD[p.change]} ${p.what}: ${p.label}`

/** How a piece is remembered as seen. One that turned into a conflict since counts as new, so the person's own version wins again. */
const seen = (p: Piece) => (p.conflict ? `${p.id}!` : p.id)

interface Saved { rejected: string[]; known: string[]; notes: Record<string, string>; code: CodeMarks }
const load = (id: string): Saved => { try { return { rejected: [], known: [], notes: {}, code: {}, ...JSON.parse(localStorage.getItem(`jdc:review:${id}`) || '{}') } } catch { return { rejected: [], known: [], notes: {}, code: {} } } }

export function ReviewView() {
  const app = useApp()
  const [info, setInfo] = useState<ReviewInfo | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [rejected, setRejected] = useState<Set<string>>(new Set())
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [marks, setMarks] = useState<CodeMarks>({})
  const [focus, setFocus] = useState<string | null>(null)
  const [reply, setReply] = useState<string | null>(null) // text of the note while sending back
  const [busy, setBusy] = useState(false)

  const byId = useRef(app.byId)
  byId.current = app.byId
  const review = useMemo(() => buildReview(info?.proposal?.changes ?? [], (id) => byId.current.get(id)?.title ?? null), [info])
  const { files, pieces } = review
  const proposal = info?.proposal
  const code = proposal?.code
  const beside = useMemo(() => placeCode(files, code), [files, code])

  const refresh = useCallback(async () => {
    try {
      const next = await api.review(true)
      if (next.proposal) {
        // Keep what was already decided; pieces seen for the first time get their default.
        const saved = load(next.proposal.id), all = buildReview(next.proposal.changes).pieces
        const known = new Set(saved.known), start = defaults(all)
        let no = new Set(all.filter((p) => start.has(p.id) && !known.has(seen(p))).map((p) => p.id))
        for (const p of all) if ((known.has(seen(p)) && saved.rejected.includes(p.id)) || p.blocked) no = decide(all, no, p.id, false)
        for (const id of [...no]) no = decide(all, no, id, false)
        setRejected(no)
        setNotes(saved.notes)
        setMarks(saved.code)
      }
      setInfo(next)
      setError(null)
    } catch (e) { setError((e as Error).message) }
  }, [])
  useEffect(() => { refresh() }, [refresh])
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | null = null
    const off = onEvent((e) => { if (['review', 'changed', 'removed', 'moved', 'workspace', 'access'].includes(e.type)) { if (t) clearTimeout(t); t = setTimeout(refresh, 200) } })
    return () => { off(); if (t) clearTimeout(t) }
  }, [refresh])

  const remember = (no: Set<string>, said: Record<string, string>, code = marks) => {
    setRejected(no)
    setNotes(said)
    setMarks(code)
    if (proposal) localStorage.setItem(`jdc:review:${proposal.id}`, JSON.stringify({ rejected: [...no], known: pieces.map(seen), notes: said, code }))
  }
  const mark = (path: string, m: CodeMarks[string] | null) => { const { [path]: _, ...rest } = marks; remember(rejected, notes, m ? { ...rest, [path]: m } : rest) }
  const choose = (list: Piece[], keep: boolean) => { let no = rejected; for (const p of list) no = decide(pieces, no, p.id, keep); remember(no, notes) }

  const toFix = (code?.files ?? []).filter((f) => needsWork(f, marks))
  const written = (code?.files ?? []).filter((f) => !f.early).length
  const summary = () => ({
    kept: pieces.filter((p) => !rejected.has(p.id)).map(sentence),
    rejected: [
      ...pieces.filter((p) => rejected.has(p.id)).map((p) => ({ label: sentence(p), path: p.path, ...(notes[p.id]?.trim() ? { note: notes[p.id].trim() } : {}) })),
      ...toFix.map((f) => ({ label: `Code needs work: ${f.path}`, path: f.path, ...(marks[f.path].note.trim() ? { note: marks[f.path].note.trim() } : {}) })),
    ],
  })
  const covering = useMemo(() => files.map((file) => ({ file, pairs: overlaps(file, rejected) })).filter((c) => c.pairs.length), [files, rejected])
  const keeping = pieces.filter((p) => !rejected.has(p.id)).length

  const run = async (send: () => Promise<ReviewInfo>, done: string, action?: Toast['action']) => {
    setBusy(true)
    try { await send(); app.toast(done, 'info', action); setReply(null) } catch (e) { app.toast((e as Error).message, 'error') }
    await refresh()
    setBusy(false)
  }
  const apply = async () => {
    if (!keeping && (await app.ask({ title: `Reject all ${plural(pieces.length, 'change')}?`, message: 'Your files stay as they are. ' + (written ? `That includes ${plural(written, 'changed code file')}: the app does not undo code. ` : '') + (proposal?.by === 'scan' ? 'The draft is dropped. You can scan again at any time.' : 'The agent\'s work is dropped and cannot be brought back. To ask for something different, use "Send back" instead.'), ok: 'Reject all', danger: true })) === null) return
    // Sentences per file for the timeline. A whole new or deleted file needs none: its title says it.
    const parts = (f: ReviewFile) => (f.mode === 'whole' ? [] : f.pieces.filter((p) => !rejected.has(p.id) && p.slot !== 'move').map(sentence))
    await run(() => api.decideReview({ files: files.map((f) => ({ ...outcome(f, rejected), kept: parts(f) })), ...summary() }), keeping ? `Applied ${plural(keeping, 'change')} and wrote it on the timeline.` : 'Rejected. Nothing was changed.', keeping ? { label: 'Timeline', run: () => app.openPath(TIMELINE_PATH, { view: 'timeline' }) } : undefined)
    if (proposal) localStorage.removeItem(`jdc:review:${proposal.id}`)
  }
  const sendBack = () => run(() => api.sendBackReview({ note: reply?.trim() ?? '', ...summary() }), 'Sent back. Nothing was written.')

  /** Select a piece and bring its row, or its place in the drawing, into view. */
  const select = (id: string, from: 'row' | 'drawing') => {
    setFocus(id)
    const target = from === 'row' ? pieces.find((p) => p.id === id)?.drawnAs ?? id : id
    requestAnimationFrame(() => document.querySelector(`${from === 'row' ? '.rv-dia' : '.rv-rows'} [data-piece="${CSS.escape(target)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' }))
  }

  if (error) return <div className="banner err">{error}</div>
  if (!info) return null
  if (!proposal) return <Nothing info={info} />

  const forAgent = `I looked at your proposal${proposal.title ? ` "${proposal.title}"` : ''} in J-D-C and sent it back. Run ${app.status.cli} review to read my notes, correct your draft, then submit it again.`
  // The code scan cannot read an answer, so there is nobody to send it back to.
  const scanned = proposal.by === 'scan'
  return (
    <div className="review">
      <div className="rv-head">
        <div className="grow">
          <h2>{proposal.title || 'Changes from an agent'}</h2>
          {proposal.message && <p>{proposal.message}</p>}
          {(['why', 'decisions', 'risks'] as const).filter((k) => proposal[k]).map((k) => <p key={k} className="rv-reason"><b>{{ why: 'Why', decisions: 'Decisions', risks: 'Risks' }[k]}:</b> {proposal[k]}</p>)}
          <p className="muted">{plural(pieces.length, 'change')} in {plural(files.length, 'file')}. Your files stay as they are until you apply.{scanned && ' Close this tab to decide later.'}{written > 0 && ` Also ${plural(written, 'code file')}, already changed on disk.`}</p>
          <div role="status">
            {covering.map(({ file, pairs }) => (
              <div key={file.path} className="rv-warn"><Icon name="warning" size={15} />
                <span>In {file.title}, your choices put {pairs.slice(0, 3).map(({ names: [a, b] }) => `“${a}” and “${b}”`).join(', ')}{pairs.length > 3 && `, and ${plural(pairs.length - 3, 'more pair')},`} on top of each other.</span>
              </div>
            ))}
            {toFix.length > 0 && <div className="rv-warn"><Icon name="warning" size={15} /><span>{toFix.length === 1 ? `${toFix[0].path} needs` : `${toFix.length} code files need`} work. Send back keeps the canvas changes waiting until the code is right. Apply takes them now and gives the agent only your notes.</span></div>}
          </div>
        </div>
        <div className="rv-actions">
          {!scanned && <button className={`btn${toFix.length ? '' : ' secondary'}`} disabled={busy} onClick={() => setReply((r) => (r === null ? '' : null))}>Send back…</button>}
          <button className={`btn${!keeping ? ' danger' : toFix.length ? ' secondary' : ''}`} disabled={busy} onClick={apply}>{keeping === pieces.length ? `Apply all ${keeping}` : keeping ? `Apply ${keeping} of ${pieces.length}` : 'Reject all'}</button>
        </div>
      </div>
      {reply !== null && (
        <form className="rv-reply" onSubmit={(e) => { e.preventDefault(); sendBack() }}>
          <label htmlFor="rv-note">What should the agent change?</label>
          <textarea id="rv-note" className="input" rows={3} autoFocus value={reply} onChange={(e) => setReply(e.target.value)} placeholder="No new table, reuse users." />
          <div className="rv-actions"><span className="muted small grow">Nothing is applied. The agent also sees what you marked below, with your notes.</span><button type="submit" className="btn" disabled={busy}>Send back</button></div>
        </form>
      )}
      {proposal.status === 'working' && <div className="banner info"><span className="grow">The agent has not said it is finished, so more may come.</span></div>}
      {proposal.status === 'sent_back' && <div className="banner info"><span className="grow">You sent this back{info.decision?.note ? <> with the note “{info.decision.note}”</> : '.'} An agent that is still waiting continues by itself. If yours has stopped, give it this message.</span><button className="btn secondary small" onClick={() => navigator.clipboard?.writeText(forAgent).then(() => app.toast('Copied.')).catch(() => {})}>Copy message</button></div>}
      <div className="rv-body">
        <svg className="rv-defs" aria-hidden="true"><defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" /></marker></defs></svg>
        {files.map((f) => (
          <FileCard key={f.path} file={f} scanned={scanned} rejected={rejected} focus={focus} notes={notes} pieces={pieces} code={beside.of.get(f)} marks={marks} onMark={mark} pairs={covering.find((c) => c.file === f)?.pairs ?? NONE}
            onSelect={select} onChoose={choose} onNote={(id, text) => remember(rejected, { ...notes, [id]: text })} />
        ))}
        {code && <OtherCode code={code} files={beside.other} early={beside.early} marks={marks} onMark={mark} />}
      </div>
    </div>
  )
}

interface Beside { files: CodeChange[]; above: string[] }

/** Put each code file under the first changed item it is pinned to, or under the pins themselves when only those changed. `above` names files that an earlier card already shows. */
function placeCode(files: ReviewFile[], code: CodeChanges | null | undefined) {
  const of = new Map<ReviewFile, Beside>(), placed = new Set<string>()
  const fresh = (code?.files ?? []).filter((f) => !f.early)
  for (const file of files) {
    const mine = file.id && file.type !== 'pins' ? fresh.filter((f) => f.items.includes(file.id!)) : []
    if (!mine.length) continue
    of.set(file, { files: mine.filter((f) => !placed.has(f.path)), above: mine.filter((f) => placed.has(f.path)).map((f) => f.path) })
    for (const f of mine) placed.add(f.path)
  }
  for (const file of files) {
    const owner = file.type === 'pins' && file.path.match(/([^/]+)\.json$/)?.[1]
    const mine = owner ? fresh.filter((f) => !placed.has(f.path) && f.items.includes(owner)) : []
    if (mine.length) of.set(file, { files: mine, above: [] })
    for (const f of mine) placed.add(f.path)
  }
  return { of, other: fresh.filter((f) => !placed.has(f.path)), early: (code?.files ?? []).filter((f) => f.early) }
}

/** Changed code that belongs to none of the changed items, and what there is to say about the comparison. */
function OtherCode({ code, files, early, marks, onMark }: { code: CodeChanges; files: CodeChange[]; early: CodeChange[]; marks: CodeMarks; onMark: (path: string, mark: CodeMarks[string] | null) => void }) {
  const why = { ok: '', no_git: 'Code changes show here when the project is in Git.', no_commit: 'Code changes show here after the first Git commit.', failed: 'Code changes cannot be shown: Git did not answer, or the project got its first commit while the agent worked.' }[code.state]
  if (why) return <p className="muted small rv-codenote">{why}</p>
  if (!code.files.length) return <p className="muted small rv-codenote">No code files changed.</p>
  return (
    <>
      {files.length > 0 && (
        <section className="rv-file" aria-label="Other code changes">
          <header><span className="ficon"><Icon name="code" size={20} /></span><div className="grow"><h3>Other code changes</h3><span className="muted small">Not pinned to anything this proposal changes.</span></div></header>
          <CodeRows files={files} marks={marks} onMark={onMark} />
        </section>
      )}
      {early.length > 0 && (
        <details className="rv-file rv-early">
          <summary>{plural(early.length, 'code file')} already changed before the agent started</summary>
          <CodeRows files={early} marks={marks} onMark={onMark} />
        </details>
      )}
      {code.moved && <p className="muted small rv-codenote">There are other commits since the agent started. What came with them is listed too.</p>}
      {code.cut > 0 && <p className="muted small rv-codenote">{plural(code.cut, 'more changed file')} not listed.</p>}
    </>
  )
}

function Nothing({ info }: { info: ReviewInfo }) {
  const app = useApp()
  const last = info.decision
  return (
    <div className="review"><div className="rv-none">
      <Icon name="review" size={44} />
      <h2>Nothing to review</h2>
      {info.enabled
        ? <p>When an agent changes something through <code>jdc</code>, it waits here until you keep or reject it.</p>
        : <><p>Review is off, so agents change your files directly.</p><button className="btn" onClick={() => api.setReview(true).then(() => app.refresh())}>Review agent changes first</button></>}
      {last?.action === 'finished' && <p className="muted">Last review, {new Date(last.at).toLocaleString()}{last.title ? `: ${last.title}` : ''}. {last.kept.length} kept, {last.rejected.length} rejected.</p>}
    </div></div>
  )
}

/** Stable, so a card without overlaps gets the same list each time. */
const NONE: ReturnType<typeof overlaps> = []

interface CardProps {
  /** Shapes that would cover each other with the present choices. */
  pairs: ReturnType<typeof overlaps>
  /** Changed code that is pinned to this item. */
  code?: Beside; marks: CodeMarks; onMark: (path: string, mark: CodeMarks[string] | null) => void
  file: ReviewFile; scanned: boolean; pieces: Piece[]; rejected: Set<string>; focus: string | null; notes: Record<string, string>
  onSelect: (id: string, from: 'row' | 'drawing') => void
  onChoose: (list: Piece[], keep: boolean) => void
  onNote: (id: string, text: string) => void
}

function FileCard({ file, scanned, pieces, pairs, code, marks, onMark, rejected, focus, notes, onSelect, onChoose, onNote }: CardProps) {
  const app = useApp()
  const icon = file.type === 'links' ? { name: 'link', color: 'var(--c-graph)' } : fileIcon(file.path, file.type)
  const kept = file.pieces.filter((p) => !rejected.has(p.id)).length
  const real = file.from ?? file.path
  return (
    <section className="rv-file" aria-label={file.title}>
      <header>
        <span className="ficon" style={{ color: icon.color }}><Icon name={icon.name} size={20} /></span>
        <div className="grow"><h3>{file.type === 'links' ? 'Links between items' : file.title}</h3><span className="muted small">{file.path}</span></div>
        {app.entries.has(real) && file.type !== 'links' && <button className="btn secondary small" onClick={() => app.openPath(real)}>Open current</button>}
        {file.pieces.length > 1 && <button className="btn secondary small" onClick={() => onChoose(file.pieces, kept === 0)}>{kept === 0 ? 'Keep all' : 'Reject all'}</button>}
      </header>
      <Drawing file={file} rejected={rejected} focus={focus} onSelect={(id) => onSelect(id, 'drawing')} />
      <div className="rv-rows">
        {file.pieces.map((p) => {
          const no = rejected.has(p.id)
          // Rejected elsewhere, but this one still mentions it: allowed, only pointed out.
          const lost = no ? [] : pieces.filter((q) => q.item && rejected.has(q.id) && p.mentions?.includes(q.item))
          return (
            <div key={p.id} data-piece={p.id} className={`rv-row ${p.change}${no ? ' no' : ''}${focus === p.id ? ' focus' : ''}`} onClick={() => onSelect(p.id, 'row')}>
              <div className="rv-line">
                <span className={`rv-tag ${p.change}`}>{WORD[p.change]}</span>
                <div className="grow">
                  <b>{p.label}</b> {p.what !== 'text' && <span className="muted small">{p.what}</span>}
                  {p.details.length > 0 && <ul className="rv-details">{p.details.map((d, i) => <li key={i}><span className="muted">{d.key}</span> {d.before !== undefined && <><del>{d.before}</del> <span aria-hidden="true">→</span> </>}<ins>{d.after}</ins></li>)}</ul>}
                  {(p.blocked || p.conflict) && <div className="rv-warn"><Icon name="warning" size={15} />{p.blocked ?? p.conflict}</div>}
                  {pairs.filter((c) => c.pieces.includes(p.id)).map(({ ids, names }) => {
                    const at = p.edit?.id === ids[0] ? 1 : 0
                    return <div key={ids.join()} className="rv-warn"><Icon name="warning" size={15} />{no ? 'Left where it is, it' : 'Here it'} would overlap “{names[at]}”.</div>
                  })}
                  {lost.map((q) => <div key={q.id} className="rv-warn"><Icon name="warning" size={15} />Mentions “{q.label}”, which you rejected.</div>)}
                </div>
                <div className="seg" role="group" aria-label={sentence(p)} onClick={(e) => e.stopPropagation()}>
                  <button className={no ? '' : 'on'} aria-pressed={!no} disabled={!!p.blocked} onClick={() => onChoose([p], true)}>Keep</button>
                  <button className={no ? 'on' : ''} aria-pressed={no} onClick={() => onChoose([p], false)}>Reject</button>
                </div>
              </div>
              {p.hunk && <pre className="diff rv-diff">{p.hunk.del.map((s, i) => <span key={`d${i}`} className="del">{`- ${s}\n`}</span>)}{p.hunk.add.map((s, i) => <span key={`a${i}`} className="add">{`+ ${s}\n`}</span>)}</pre>}
              {no && !p.blocked && <input className="input" aria-label={`Why reject ${p.label}?`} placeholder={scanned ? 'Why? It goes on the timeline. Optional.' : 'Why? The agent reads this. Optional.'} value={notes[p.id] ?? ''} onClick={(e) => e.stopPropagation()} onChange={(e) => onNote(p.id, e.target.value)} />}
            </div>
          )
        })}
      </div>
      {code && (
        <div className="rv-beside">
          <h4>Code for this</h4>
          {code.files.length > 0 && <CodeRows files={code.files} marks={marks} onMark={onMark} />}
          {code.above.length > 0 && <p className="muted small">{code.files.length > 0 && 'Also '}{code.above.join(', ')}, shown above.</p>}
        </div>
      )}
    </section>
  )
}

/** The file as a picture: a board, an ERD or a whole document. Other files have only their rows. */
function Drawing({ file, rejected, focus, onSelect }: { file: ReviewFile; rejected: Set<string>; focus: string | null; onSelect: (id: string) => void }) {
  const app = useApp()
  const box = useRef<HTMLDivElement>(null)
  const { entries, byId } = app
  // The drawing is only made again when a move is kept or rejected. The other choices set classes on it.
  const stay = JSON.stringify(file.pieces.filter((p) => p.slot.startsWith('place/') && rejected.has(p.id)).map((p) => p.id))
  const scroll = useRef({ left: 0, top: 0 })
  const html = useMemo(() => {
    if (file.type === 'board' || file.type === 'erd') {
      const drawn = overlay(file, new Set<string>(JSON.parse(stay)))
      if (!drawn) return null
      const mark = (slot: string) => {
        const p = drawn.marks.get(slot) ?? (file.mode === 'whole' ? file.pieces.find((x) => x.slot === 'file') : undefined)
        return p ? { cls: file.mode === 'whole' ? '' : `rv-${p.change}`, piece: p.id } : null
      }
      return file.type === 'board' ? boardDiagram(drawn.data, (id) => { const t = byId.get(id); return t ? { title: t.title, href: '#' } : null }, mark) : erdDiagram(drawn.data, mark)
    }
    if (file.type === 'doc' && file.mode === 'whole' && !file.binary) return renderMarkdown(splitFrontmatter(file.draft ?? file.base ?? '').body, file.path, (p) => entries.has(p), (id) => byId.get(id)?.title ?? null).html
    return null
  }, [file, stay, entries, byId])

  // Shrink a wide drawing to the card, but not below what can be read; then it scrolls.
  useEffect(() => {
    const dia = box.current?.querySelector<HTMLElement>('.dia')
    if (!dia) return
    const fit = () => {
      const w = Number(dia.dataset.w), h = Number(dia.dataset.h), scale = Math.max(0.55, Math.min(1, dia.clientWidth / w))
      const size = dia.firstElementChild as HTMLElement
      size.style.width = `${w * scale}px`
      size.style.height = `${h * scale}px`
      ;(size.firstElementChild as HTMLElement).style.transform = `scale(${scale})`
    }
    fit()
    // A new drawing starts at its top left corner: go back to what the person was looking at.
    dia.scrollTo(scroll.current)
    const keep = () => { scroll.current = { left: dia.scrollLeft, top: dia.scrollTop } }
    dia.addEventListener('scroll', keep)
    // `fit` changes the height of what is watched, so it waits for the next frame: inside the
    // observer's own callback that is a "ResizeObserver loop" error.
    let frame = 0
    const watch = new ResizeObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(fit) })
    watch.observe(dia)
    return () => { watch.disconnect(); cancelAnimationFrame(frame) }
  }, [html])

  // Choices change often, the drawing does not: only set classes on it.
  useEffect(() => {
    // A shape with new text and a new place has two pieces. It is only greyed out when both are rejected.
    const open = new Set(file.pieces.filter((p) => !rejected.has(p.id)).map((p) => p.drawnAs ?? p.id))
    const shown = file.pieces.find((p) => p.id === focus)?.drawnAs ?? focus
    for (const el of box.current?.querySelectorAll<HTMLElement>('[data-piece]') ?? []) {
      el.classList.toggle('rv-no', !open.has(el.dataset.piece!))
      el.classList.toggle('rv-focus', el.dataset.piece === shown)
    }
  }, [html, file, rejected, focus])

  if (!html) return null
  const doc = file.type === 'doc'
  return (
    <div ref={box} className={doc ? 'rv-doc markdown-body' : 'rv-dia'} onClick={(e) => {
      if ((e.target as HTMLElement).closest('a')) e.preventDefault()
      const id = (e.target as HTMLElement).closest<HTMLElement>('[data-piece]')?.dataset.piece
      if (id) onSelect(id)
    }} dangerouslySetInnerHTML={{ __html: html }} />
  )
}
