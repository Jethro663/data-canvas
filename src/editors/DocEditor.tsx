/**
 * Markdown document tab. Four modes over the same .md file:
 *   Read    rendered document (default), with an outline
 *   Source  CodeMirror Markdown source
 *   Split   source and live preview side by side, scroll-linked
 *   Write   Word-like rich editor (body only; frontmatter stays untouched)
 *
 * The properties bar edits frontmatter keys (type, status, tags, title) in
 * place, keeping unknown keys and comments. Ctrl+S saves with the revision
 * the tab started from; outside changes reload clean tabs and raise a
 * conflict banner on dirty ones. The last chosen mode is remembered in the
 * browser (localStorage key "jdc:docMode").
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api'
import { useApp, pendingAnchor, type Tab } from '../state'
import { useItem } from '../useItem'
import { asEdited, asSaved } from '../lineEnds'
import { Code, type CodeHandle } from './Code'
import { Rich, roundTrip, normalizeMd } from './Rich'
import { CannotEdit, ConflictBanner, DeletedBanner } from './Conflict'
import { renderMarkdown, type Heading } from '../markdown'
import { splitFrontmatter, parseFrontmatter, setFrontmatterKeys } from '../../server/frontmatter.mjs'
import { Icon } from '../icons'

/** What Write mode would turn this Markdown into, or null when it says the same. */
function reformats(body: string) {
  const after = roundTrip(body)
  return normalizeMd(after) === normalizeMd(body) ? null : after
}

type Mode = 'read' | 'source' | 'split' | 'rich'
const STATUSES = ['', 'draft', 'proposed', 'approved', 'implemented', 'outdated', 'archived']
const KINDS = ['doc', 'requirement', 'decision', 'api', 'test-plan', 'ui-plan', 'note', 'glossary', 'meeting']

export function DocEditor({ tab, active }: { tab: Tab; active: boolean }) {
  const app = useApp()
  const dirtyRef = useRef(false)
  const { item, incoming, deleted, version, save, recreate, acceptIncoming, keepMine, error } = useItem(tab.path, () => dirtyRef.current)
  const [text, setTextState] = useState('')
  const textNow = useRef('') // what is on screen, also while a save is on its way
  const setText = useCallback((t: string) => { textNow.current = t; setTextState(t) }, [])
  const [mode, setModeState] = useState<Mode>(() => (localStorage.getItem('jdc:docMode') as Mode) || 'read')
  const [richOk, setRichOk] = useState(false) // the person accepted that Write mode reformats this document
  const [outline, setOutline] = useState(true)
  const [resetKey, setResetKey] = useState(0)
  const codeHandle = useRef<CodeHandle>({ view: null })
  const previewRef = useRef<HTMLDivElement>(null)

  // Load the file text whenever a new version arrives from disk.
  useEffect(() => {
    if (item?.content == null) return
    setText(asEdited(item.content))
    dirtyRef.current = false
    app.setDirty(tab.uid, false)
    // Write mode may be on because it was used last, for another document. Don't reformat this one unasked.
    if (mode === 'rich' && !richOk && reformats(splitFrontmatter(asEdited(item.content)).body)) setModeState('read')
    setResetKey((k) => k + 1)
  }, [version]) // eslint-disable-line react-hooks/exhaustive-deps

  const { fm, body } = useMemo(() => splitFrontmatter(text), [text])
  const meta = useMemo(() => parseFrontmatter(fm), [fm])
  const fmPrefix = text.slice(0, text.length - body.length)

  const disk = item?.content
  const edit = useCallback((next: string) => {
    setText(next)
    const isDirty = next !== asEdited(disk ?? '')
    dirtyRef.current = isDirty
    app.setDirty(tab.uid, isDirty)
  }, [disk, app, tab.uid, setText])

  const { setDirty, registerSaver, toast } = app
  const doSave = useCallback(async () => {
    if (!dirtyRef.current) return true
    const content = textNow.current
    try {
      await save((rev) => api.update(tab.path, { ifRevision: rev, content: asSaved(content, disk) }))
      // Words typed while the save was on its way are not in it.
      if (textNow.current === content) { dirtyRef.current = false; setDirty(tab.uid, false) }
    } catch (e) {
      toast(`Save failed: ${(e as Error).message}`, 'error')
    }
    return !dirtyRef.current
  }, [save, tab.path, tab.uid, setDirty, toast, disk])

  useEffect(() => { registerSaver(tab.uid, doSave); return () => registerSaver(tab.uid, null) }, [doSave, registerSaver, tab.uid])

  const setMode = useCallback((m: Mode) => {
    if (m === 'rich' && !richOk) {
      const after = reformats(body)
      if (after) {
        const changed = after.split('\n').filter((l) => !body.includes(l)).length
        app.ask({
          title: 'Write mode will reformat some Markdown',
          message: `Converting this document to rich text and back changes about ${changed} line(s) (for example HTML comments, list markers or table spacing). Nothing changes until you edit. Continue in Write mode, or keep using Source mode for exact control?`,
          ok: 'Use Write mode',
        }).then((ok) => { if (ok !== null) { setRichOk(true); setModeState('rich'); localStorage.setItem('jdc:docMode', 'rich') } })
        return
      }
    }
    setModeState(m)
    localStorage.setItem('jdc:docMode', m)
  }, [body, richOk, app])

  const setMeta = (key: string, value: string | string[] | null) => edit(setFrontmatterKeys(text, { [key]: value }))

  const rendered = useMemo(() => renderMarkdown(body, tab.path, (p) => app.entries.has(p), (id) => app.byId.get(id)?.title ?? null), [body, tab.path, app.entries, app.byId])

  // Jump to a heading requested by openPath (search results, links with #anchor).
  useEffect(() => {
    const anchor = pendingAnchor.get(tab.key)
    if (!anchor || !active || !item) return
    pendingAnchor.delete(tab.key)
    setTimeout(() => previewRef.current?.querySelector(`#${CSS.escape(anchor)}`)?.scrollIntoView({ block: 'start' }), 50)
  }, [active, item, tab.key, rendered])

  function onPreviewClick(e: React.MouseEvent) {
    const a = (e.target as HTMLElement).closest('a') as HTMLAnchorElement | null
    if (!a) return
    if (a.dataset.id) { e.preventDefault(); const target = app.byId.get(a.dataset.id); if (target) app.openPath(target.path); else app.toast(`No item with id ${a.dataset.id}`, 'error'); return }
    if (a.dataset.path) { e.preventDefault(); if (app.entries.has(a.dataset.path)) app.openPath(a.dataset.path, { anchor: a.dataset.anchor }); else app.toast(`File not found: ${a.dataset.path}`, 'error'); return }
    if (a.getAttribute('href')?.startsWith('#')) { e.preventDefault(); previewRef.current?.querySelector(`#${CSS.escape(a.getAttribute('href')!.slice(1))}`)?.scrollIntoView() }
  }

  function scrollPreviewToLine(line: number) {
    if (mode !== 'split') return
    const fmLines = fmPrefix.split('\n').length - 1
    const target = line - 1 - fmLines
    const els = previewRef.current?.querySelectorAll<HTMLElement>('[data-line]')
    if (!els) return
    let best: HTMLElement | null = null
    for (const el of els) { if (Number(el.dataset.line) <= target) best = el; else break }
    if (best && previewRef.current) previewRef.current.scrollTop = best.offsetTop - 8
  }

  function jumpTo(h: Heading) {
    if (mode === 'read' || mode === 'split') previewRef.current?.querySelector(`#${CSS.escape(h.id)}`)?.scrollIntoView({ block: 'start' })
    if ((mode === 'source' || mode === 'split') && codeHandle.current.view) {
      const v = codeHandle.current.view
      const fmLines = fmPrefix.split('\n').length - 1
      const line = v.state.doc.line(Math.min(v.state.doc.lines, h.line + fmLines))
      v.dispatch({ selection: { anchor: line.from }, scrollIntoView: true })
      v.focus()
    }
  }

  if (error && !item) return <div className="empty">Could not open {tab.path}: {error}</div>
  if (!item) return <div className="empty">Loading…</div>
  if (item.binary) return <CannotEdit size={item.size} />

  const preview = (
    <div className="preview" ref={previewRef} onClick={onPreviewClick}>
      <article className="markdown-body" dangerouslySetInnerHTML={{ __html: rendered.html }} />
    </div>
  )

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
      {deleted && <DeletedBanner onRecreate={() => recreate(asSaved(text, disk)).then(() => { dirtyRef.current = textNow.current !== text; app.setDirty(tab.uid, dirtyRef.current) }).catch((e) => app.toast(`Save failed: ${e.message}`, 'error'))} />}
      {incoming && <ConflictBanner mine={text} theirs={asEdited(incoming.content ?? '')} onTheirs={acceptIncoming} onMine={keepMine} />}
      {item.errors.map((er) => <div key={er} className="banner err">{er}</div>)}
      <div className="props" aria-label="Document properties">
        <div className="seg" role="tablist" aria-label="View mode">
          {([['read', 'Read', 'eye'], ['source', 'Source', 'code'], ['split', 'Split', 'split'], ['rich', 'Write', 'pen']] as const).map(([m, label]) => (
            <button key={m} role="tab" aria-selected={mode === m} className={mode === m ? 'on' : ''} onClick={() => setMode(m)}>{label}</button>
          ))}
        </div>
        <label>Type <select value={String(meta.type ?? '')} onChange={(e) => setMeta('type', e.target.value || null)}>{['', ...KINDS].map((k) => <option key={k} value={k}>{k || '—'}</option>)}</select></label>
        <label>Status <select value={String(meta.status ?? '')} onChange={(e) => setMeta('status', e.target.value || null)}>{STATUSES.map((s) => <option key={s} value={s}>{s || '—'}</option>)}</select></label>
        <label>Tags <input style={{ width: 160 }} defaultValue={Array.isArray(meta.tags) ? meta.tags.join(', ') : String(meta.tags ?? '')} key={`tags-${resetKey}`} onBlur={(e) => { const v = e.target.value.split(',').map((s) => s.trim()).filter(Boolean); if (v.join() !== [meta.tags ?? []].flat().join()) setMeta('tags', v.length ? v : null) }} placeholder="comma, separated" /></label>
        {!meta.id && <button className="btn secondary small" title="Give this file a stable id so links survive renames" onClick={() => setMeta('id', `doc-${Math.random().toString(36).slice(2, 10)}`)}>Add id</button>}
        {meta.id && <span className="muted mono" title="Stable id used by links and agents">{String(meta.id)}</span>}
        <span style={{ flex: 1 }} />
        {(mode === 'read' || mode === 'split' || mode === 'source') && <button className={`tb${outline ? ' on' : ''}`} title="Toggle outline" onClick={() => setOutline((o) => !o)}><Icon name="list" /></button>}
        <button className="tb" title="History" onClick={() => app.openPath(tab.path, { view: 'history' })}><Icon name="history" /></button>
      </div>
      <div className="md-split">
        {(mode === 'source' || mode === 'split') && (
          <Code value={text} onChange={edit} language="markdown" theme={app.theme} resetKey={`${resetKey}-${mode}`} handle={codeHandle.current} onScrollLine={scrollPreviewToLine} />
        )}
        {(mode === 'read' || mode === 'split') && preview}
        {mode === 'rich' && (
          <Rich body={body} docPath={tab.path} resetKey={resetKey} onChange={(b) => edit(fmPrefix + b)} toast={app.toast} />
        )}
        {outline && mode !== 'rich' && rendered.headings.length > 1 && (
          <nav className="panel-body outline" aria-label="Outline">
            <div className="panel-title" style={{ paddingLeft: 12 }}>Outline</div>
            {rendered.headings.map((h) => (
              <div key={h.id} className="tree-row" style={{ paddingLeft: 12 * h.level }} onClick={() => jumpTo(h)} title={h.text}><span className="name">{h.text}</span></div>
            ))}
          </nav>
        )}
      </div>
    </div>
  )
}
