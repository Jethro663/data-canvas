/**
 * Viewers for everything that is not a document, board or ERD:
 *   FileEditor   any text file (JSON, YAML, SQL ...) in CodeMirror, images shown as images
 *   HistoryView  previous versions of a file kept in .jdc/history, with a diff
 *                against the current file and one-click restore (the current
 *                version is itself saved to history first, so restore is undoable)
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { EditorView } from 'codemirror'
import { api, fileUrl } from '../api'
import { pendingAnchor, useApp, type Tab } from '../state'
import { useItem } from '../useItem'
import { asEdited, asSaved } from '../lineEnds'
import { lineDiff } from '../lineDiff.mjs'
import { Code, type CodeHandle } from './Code'
import { CannotEdit, ConflictBanner, DeletedBanner } from './Conflict'

export function FileEditor({ tab, active }: { tab: Tab; active: boolean }) {
  const app = useApp()
  const isImage = /\.(png|jpe?g|gif|webp|svg|ico)$/i.test(tab.path)
  const dirtyRef = useRef(false)
  const { item, incoming, deleted, version, save, recreate, acceptIncoming, keepMine, error } = useItem(tab.path, () => dirtyRef.current)
  const [text, setTextState] = useState('')
  const textNow = useRef('') // what is on screen, also while a save is on its way
  const setText = (t: string) => { textNow.current = t; setTextState(t) }
  const [resetKey, setResetKey] = useState(0)

  useEffect(() => {
    if (item?.content == null) return
    setText(asEdited(item.content))
    dirtyRef.current = false
    app.setDirty(tab.uid, false)
    setResetKey((k) => k + 1)
  }, [version]) // eslint-disable-line react-hooks/exhaustive-deps

  // Go to the line that openPath asked for, such as "L12" for pinned code.
  const code = useRef<CodeHandle>({ view: null })
  useEffect(() => {
    const line = Number(/^L(\d+)$/.exec(pendingAnchor.get(tab.key) ?? '')?.[1])
    const view = code.current.view
    if (!active || !line || !resetKey || !view) return
    pendingAnchor.delete(tab.key)
    const at = view.state.doc.line(Math.min(line, view.state.doc.lines)).from
    view.dispatch({ selection: { anchor: at }, effects: EditorView.scrollIntoView(at, { y: 'start', yMargin: 40 }) })
  }, [active, resetKey, tab.key])

  const { setDirty, registerSaver, toast } = app
  const disk = item?.content
  const doSave = useCallback(async () => {
    if (!dirtyRef.current) return true
    const text = textNow.current
    try {
      await save(async (rev) => { await api.writeFile(tab.path, asSaved(text, disk), rev); return api.item(tab.path) })
      if (textNow.current === text) { dirtyRef.current = false; setDirty(tab.uid, false) }
    } catch (e) { toast(`Save failed: ${(e as Error).message}`, 'error') }
    return !dirtyRef.current
  }, [save, tab.path, tab.uid, setDirty, toast, disk])
  useEffect(() => { registerSaver(tab.uid, doSave); return () => registerSaver(tab.uid, null) }, [doSave, registerSaver, tab.uid])

  if (isImage) return <div className="image-view"><img src={`${fileUrl(tab.path)}&v=${item?.rev ?? ''}`} alt={tab.path} /></div>
  if (error && !item) return <div className="empty">Could not open {tab.path}: {error}</div>
  if (!item) return <div className="empty">Loading…</div>
  if (item.binary) return <CannotEdit size={item.size} />
  const json = /\.json$/i.test(tab.path)
  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
      {deleted && <DeletedBanner onRecreate={() => recreate(asSaved(text, disk)).then(() => { dirtyRef.current = textNow.current !== text; app.setDirty(tab.uid, dirtyRef.current) }).catch((e) => app.toast(`Save failed: ${e.message}`, 'error'))} />}
      {incoming && <ConflictBanner mine={text} theirs={asEdited(incoming.content ?? '')} onTheirs={acceptIncoming} onMine={keepMine} />}
      {item.errors.map((e) => <div key={e} className="banner err">{e}</div>)}
      <Code value={text} language={json ? 'json' : /\.(md|markdown)$/i.test(tab.path) ? 'markdown' : 'text'} theme={app.theme} resetKey={resetKey} handle={code.current}
        onChange={(v) => { setText(v); const d = v !== asEdited(item.content ?? ''); dirtyRef.current = d; app.setDirty(tab.uid, d) }} />
    </div>
  )
}

export function HistoryView({ tab }: { tab: Tab; active: boolean }) {
  const app = useApp()
  const [versions, setVersions] = useState<{ version: string; savedAt: string; rev: string; replacedBy: string }[] | null>(null)
  const [chosen, setChosen] = useState<string | null>(null)
  const [content, setContent] = useState('')
  const [current, setCurrent] = useState('')
  const [showDiff, setShowDiff] = useState(true)

  const load = useCallback(async () => {
    try {
      const [list, cur] = await Promise.all([api.history(tab.path), api.item(tab.path)])
      setVersions(list)
      setCurrent(cur.content ?? '')
      if (list.length && !chosen) setChosen(list[0].version)
    } catch (e) { app.toast((e as Error).message, 'error') }
  }, [tab.path, chosen, app])
  useEffect(() => { load() }, [load])
  useEffect(() => { if (chosen) api.historyVersion(tab.path, chosen).then((v) => setContent(v.content)).catch(() => setContent('')) }, [chosen, tab.path])

  const who = (w: string) => (w === 'agent' ? 'an agent (jdc CLI)' : w === 'outside' ? 'an outside edit' : w === 'review' ? 'an agent\'s change you kept' : 'the app')
  return (
    <div className="history">
      <div className="versions">
        <div className="panel-title" style={{ cursor: 'default' }}>Versions of {tab.path.split('/').pop()}</div>
        {versions?.length === 0 && <div className="empty">No earlier versions yet. A copy is kept here every time this file is overwritten.</div>}
        {versions?.map((v) => (
          <div key={v.version} className={chosen === v.version ? 'on' : ''} onClick={() => setChosen(v.version)}>
            {new Date(v.savedAt).toLocaleString()}
            <small>replaced by {who(v.replacedBy)} · rev {v.rev}</small>
          </div>
        ))}
      </div>
      <div className="view">
        <div className="toolbar">
          <label className="check"><input type="checkbox" checked={showDiff} onChange={(e) => setShowDiff(e.target.checked)} /> Show changes compared with the current file</label>
          <span className="grow" />
          <button className="btn small" disabled={!chosen} onClick={async () => {
            if (!chosen) return
            const ok = await app.ask({ title: 'Restore this version?', message: 'The current file is saved to history first, so you can undo this.', ok: 'Restore' })
            if (ok === null) return
            await api.restore(tab.path, chosen)
            app.toast('Version restored.', 'info')
            setChosen(null)
            load()
          }}>Restore this version</button>
        </div>
        {showDiff
          ? <pre className="diff">{lineDiff(content, current).map((d, i) => <span key={i} className={d.t === 'same' ? undefined : d.t}>{d.t === 'add' ? '+ ' : d.t === 'del' ? '- ' : '  '}{d.s}{'\n'}</span>)}</pre>
          : <pre>{content}</pre>}
        {showDiff && <div className="pad small muted">Red lines exist only in this old version; green lines exist only in the current file.</div>}
      </div>
    </div>
  )
}
