/**
 * The architecture Library: a list of examples, and one page per example with
 * a board you can walk through step by step, a flowchart, when to use it, what
 * breaks first, tables, code and sources.
 *
 * The content is in lessons/. This file only shows it and needs nothing from
 * the rest of the app, so it can also run on a page of its own. "Use this" is
 * the caller's job (LibraryView.tsx); without `onUse` the button is left out.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { boardDiagram, erdDiagram } from '../export/diagrams.mjs'
import { Icon } from '../icons'
import { renderMarkdown } from '../markdown'
import { LESSONS, STAGES, type Lesson, type Walk } from './lessons/index.mjs'
// The colours and sizes of drawings are shared with the review tab (.rv-dia).
import '../review/review.css'
import './library.css'

/** Drawings come with 50 px of free space around them; this much of it is cut off, for small screens. */
const CROP = 36
/** A drawing never gets smaller than this. On a narrower screen it scrolls instead. */
const MIN_SCALE = 0.6

const toHtml = (text: string) => renderMarkdown(text, '', () => true, () => null).html
function Text({ text, className = '' }: { text: string; className?: string }) {
  const html = useMemo(() => toHtml(text), [text])
  return <div className={`lib-text ${className}`} dangerouslySetInnerHTML={{ __html: html }} />
}

/** A diagram that fits its column. `on` lights up some shapes and lines and dims the others. */
function Drawing({ html, on, trouble, onPick }: { html: string; on?: string[]; trouble?: boolean; onPick?: (id: string) => void }) {
  const box = useRef<HTMLDivElement>(null)
  // Each drawing gets its own arrowhead: one inside a hidden tab would leave lines elsewhere without any.
  const arrow = useId().replace(/[^\w-]/g, '')
  const drawn = useMemo(() => html.replaceAll('url(#arrow)', `url(#${arrow})`), [html, arrow])

  useEffect(() => {
    const dia = box.current?.querySelector<HTMLElement>('.dia')
    if (!dia) return
    const w = Number(dia.dataset.w) - 2 * CROP, h = Number(dia.dataset.h) - 2 * CROP
    const fit = () => {
      if (!dia.clientWidth) return // in a hidden tab
      const scale = Math.max(MIN_SCALE, Math.min(1, dia.clientWidth / w))
      const size = dia.firstElementChild as HTMLElement
      size.style.width = `${w * scale}px`
      size.style.height = `${h * scale}px`
      ;(size.firstElementChild as HTMLElement).style.transform = `scale(${scale}) translate(${-CROP}px, ${-CROP}px)`
    }
    fit()
    // `fit` changes the height of what is watched, so it waits for the next frame (see ReviewView.tsx).
    let frame = 0
    const watch = new ResizeObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(fit) })
    watch.observe(dia)
    return () => { watch.disconnect(); cancelAnimationFrame(frame) }
  }, [drawn])

  useEffect(() => {
    for (const el of box.current?.querySelectorAll<HTMLElement>('[data-piece]') ?? []) el.classList.toggle('lib-on', !!on?.includes(el.dataset.piece!))
  }, [drawn, on])

  return (
    <div className={`rv-dia lib-dia${on ? ' walking' : ''}${trouble ? ' trouble' : ''}${onPick ? ' pick' : ''}`}>
      <svg className="rv-defs" aria-hidden="true"><defs><marker id={arrow} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0 0L10 5L0 10z" /></marker></defs></svg>
      <div ref={box} dangerouslySetInnerHTML={{ __html: drawn }} onClick={(e) => {
        const id = (e.target as HTMLElement).closest<HTMLElement>('.jn[data-piece]')?.dataset.piece
        if (id) onPick?.(id)
      }} />
    </div>
  )
}

/** Names a drawn element by the id it has in the file, so that a step can light it up. */
const mark = (slot: string) => ({ cls: '', piece: slot.slice(slot.indexOf('/') + 1) })
const useBoard = (d: { nodes: any[]; edges: any[] }) => useMemo(() => boardDiagram(d, () => null, mark), [d])

/** The board with its stories: choose one, then step through it. Click a shape to read what it is for. */
function WalkThrough({ lesson }: { lesson: Lesson }) {
  const [walk, setWalk] = useState<Walk>(lesson.walks[0])
  const [at, setAt] = useState(0)
  const [part, setPart] = useState<string | null>(null)
  const html = useBoard(lesson.board)
  const step = walk.steps[at]
  const label = lesson.board.nodes.find((n) => n.id === part)?.label
  const go = (i: number) => { setAt(i); setPart(null) }
  const pick = useCallback((id: string) => setPart((now) => (now === id || !lesson.parts[id] ? null : id)), [lesson])
  return (
    <>
      <div className="lib-walks" role="group" aria-label="Story">
        {lesson.walks.map((w) => <button key={w.title} className={`${w === walk ? 'on' : ''}${w.trouble ? ' trouble' : ''}`} aria-pressed={w === walk} onClick={() => { setWalk(w); go(0) }}><Icon name={w.trouble ? 'warning' : 'check'} size={16} />{w.title}</button>)}
      </div>
      <div className="lib-walk">
        <div className={`lib-steps${walk.trouble ? ' trouble' : ''}`}>
          <ol>
            {walk.steps.map((s, i) => (
              <li key={i} className={i === at ? 'on' : ''} aria-current={i === at ? 'step' : undefined} onClick={() => go(i)}>
                <span className="num" aria-hidden="true">{i + 1}</span><Text text={s.text} />
              </li>
            ))}
          </ol>
          <div className="nav">
            <button className="btn secondary" disabled={at === 0} onClick={() => go(at - 1)}>Back</button>
            <span className="muted">Step {at + 1} of {walk.steps.length}</span>
            {at < walk.steps.length - 1 ? <button className="btn" onClick={() => go(at + 1)}>Next</button> : <button className="btn" onClick={() => go(0)}>Again</button>}
          </div>
          {/* The list only changes colour, which a screen reader does not say. */}
          <div className="lib-sr" aria-live="polite" dangerouslySetInnerHTML={{ __html: at ? toHtml(step.text) : '' }} />
        </div>
        <div>
          <Drawing html={html} on={part ? [part] : step.at} trouble={walk.trouble && !part} onPick={pick} />
          <div className="lib-part" aria-live="polite">
            {part ? <><b>{label}</b><Text text={lesson.parts[part]} /></> : <span className="muted">Pick a part to see what it does.</span>}
          </div>
        </div>
      </div>
    </>
  )
}

function LessonPage({ lesson, onOpen, onUse }: { lesson: Lesson; onOpen: (id: string | null) => void; onUse?: (lesson: Lesson) => void }) {
  const i = LESSONS.indexOf(lesson)
  const flow = useBoard(lesson.flow)
  const tables = useMemo(() => (lesson.erd ? erdDiagram(lesson.erd) : null), [lesson])
  const next = LESSONS[i + 1]
  const names = new Map(lesson.board.nodes.map((n) => [n.id, n.label]))
  return (
    <article className="lib-page">
      <button className="tb lib-back" onClick={() => onOpen(null)}><span aria-hidden="true">←</span> All examples</button>
      <header>
        <div>
          <h1 tabIndex={-1}><span className="num" aria-hidden="true">{i + 1}</span>{lesson.title}</h1>
          <p className="tagline">{lesson.tagline}</p>
        </div>
        {onUse && <button className="btn" onClick={() => onUse(lesson)}>Use this</button>}
      </header>
      <Text text={lesson.idea} />

      <h2>Watch it work</h2>
      <WalkThrough lesson={lesson} />

      <div className="lib-two">
        <section className="lib-card yes"><h2>Use it when</h2><ul>{lesson.use.map((x) => <li key={x}><Text text={x} /></li>)}</ul></section>
        <section className="lib-card no"><h2>Leave it when</h2><ul>{lesson.avoid.map((x) => <li key={x}><Text text={x} /></li>)}</ul></section>
      </div>

      <h2>What breaks first</h2>
      <ol className="lib-breaks">{lesson.breaks.map((b) => <li key={b.what}><b>{b.what}</b><Text text={b.fix} /></li>)}</ol>

      <h2>{lesson.flow.title}</h2>
      <Drawing html={flow} />

      <h2>The parts</h2>
      <dl className="lib-parts">{Object.entries(lesson.parts).map(([id, text]) => <div key={id}><dt>{names.get(id)}</dt><dd><Text text={text} /></dd></div>)}</dl>

      {tables && <><h2>{lesson.erd!.title}</h2><Drawing html={tables} /><Notes lesson={lesson} /></>}

      {lesson.code.layout && <><h2>Folders</h2><pre className="lib-code">{lesson.code.layout}</pre></>}
      <h2>{lesson.code.title}</h2>
      <p className="muted">This shows the idea. It is not a complete program.</p>
      <pre className="lib-code">{lesson.code.text}</pre>

      <h2>Check yourself</h2>
      {lesson.check.map((c) => <details key={c.q} className="lib-check"><summary>{c.q}</summary><Text text={c.a} /></details>)}

      <h2>Sources</h2>
      <p className="muted">The text and diagrams here are our own. These are the places to read more.</p>
      <ul className="lib-sources">{lesson.sources.map((s) => (
        <li key={s.url}><a href={s.url} target="_blank" rel="noreferrer noopener">{s.title}</a>{s.kind === 'pdf' && <span className="chip">Free PDF</span>}{s.kind === 'book' && <span className="chip">Book, paid</span>}<div className="muted">{s.by}. {s.note}</div></li>
      ))}</ul>

      <footer>
        {onUse && <button className="btn" onClick={() => onUse(lesson)}>Use this</button>}
        {next && <button className="btn secondary" onClick={() => onOpen(next.id)}>Next: {next.title}</button>}
      </footer>
    </article>
  )
}

/** Notes on table fields, which the drawing has no room for. */
function Notes({ lesson }: { lesson: Lesson }) {
  const notes = lesson.erd!.entities.flatMap((t: any) => t.fields.filter((f: any) => f.note).map((f: any) => ({ name: `${t.name}.${f.name}`, note: f.note })))
  if (!notes.length) return null
  return <ul className="lib-notes">{notes.map((x: any) => <li key={x.name}><code>{x.name}</code> {x.note}</li>)}</ul>
}

/** `open` is the id of the example to show, or null for the list. */
export function Library({ open, onOpen, onUse }: { open: string | null; onOpen: (id: string | null) => void; onUse?: (lesson: Lesson) => void }) {
  const root = useRef<HTMLDivElement>(null)
  const lesson = LESSONS.find((l) => l.id === open)
  const shown = useRef(open)
  useEffect(() => {
    if (shown.current === open) return
    shown.current = open
    root.current?.scrollTo(0, 0)
    root.current?.querySelector<HTMLElement>('h1')?.focus({ preventScroll: true })
  }, [open])
  return (
    <div className="library" ref={root}>
      {lesson ? <LessonPage key={lesson.id} lesson={lesson} onOpen={onOpen} onUse={onUse} /> : (
        <div className="lib-page">
          <h1 tabIndex={-1}>Library</h1>
          <p className="tagline">One small online shop, built with different architectures. Same shop every time, so what changes is the architecture.</p>
          {STAGES.map((s) => (
            <section key={s.title}>
              <h2>{s.title}</h2>
              <p className="muted">{s.note}</p>
              <ul className="lib-list">{s.lessons.map((l) => (
                <li key={l.id}><button onClick={() => onOpen(l.id)}><span className="num">{LESSONS.indexOf(l) + 1}</span><span><b>{l.title}</b><span>{l.tagline}</span></span></button></li>
              ))}</ul>
            </section>
          ))}
        </div>
      )}
    </div>
  )
}
