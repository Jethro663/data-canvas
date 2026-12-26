/**
 * Modal UI: command palette / quick open, the ask dialog (confirm or text
 * input, used instead of window.prompt), the folder picker for opening or
 * creating a workspace, and the welcome page shown when no workspace is open.
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { api, type Entry } from '../api'
import type { AskOptions } from '../state'
import { Icon, fileIcon } from '../icons'

export type Command = { id: string; label: string; hint?: string; run: () => void }

/** Icon of a command, by the word before the colon in its label. */
const COMMAND_ICONS: Record<string, string> = { New: 'plus', File: 'file', View: 'eye', Agents: 'robot', Timeline: 'timeline', Code: 'code', Preferences: 'gear', Workspace: 'folder' }

/** Ctrl+P lists files; typing ">" (or Ctrl+Shift+P) switches to commands. */
export function Palette({ mode, files, commands, onClose, onOpen }: { mode: 'files' | 'commands'; files: Entry[]; commands: Command[]; onClose: () => void; onOpen: (path: string) => void }) {
  const [q, setQ] = useState(mode === 'commands' ? '>' : '')
  const [sel, setSel] = useState(0)
  const listRef = useRef<HTMLUListElement>(null)
  const isCmd = q.startsWith('>')
  const term = (isCmd ? q.slice(1) : q).trim().toLowerCase()
  const score = (text: string) => {
    if (!term) return 1
    const t = text.toLowerCase()
    if (t.includes(term)) return 100 - t.indexOf(term)
    let i = 0
    for (const ch of t) if (ch === term[i]) i++
    return i === term.length ? 10 : 0
  }
  const results = useMemo(() => {
    if (isCmd) return commands.map((c) => ({ c, s: score(c.label) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).map((x) => x.c)
    return files.map((f) => ({ f, s: Math.max(score(f.title) + 5, score(f.path)) })).filter((x) => x.s > 5).sort((a, b) => b.s - a.s).slice(0, 80).map((x) => x.f)
  }, [q, files, commands]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => setSel(0), [q])
  useEffect(() => { listRef.current?.children[sel]?.scrollIntoView({ block: 'nearest' }) }, [sel])
  const choose = (i: number) => {
    const r = results[i]
    if (!r) return
    onClose()
    if (isCmd) (r as Command).run(); else onOpen((r as Entry).path)
  }
  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="palette" role="dialog" aria-label={isCmd ? 'Command palette' : 'Quick open'}>
        <div className="pal-input">
          <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={isCmd ? 'Type a command' : 'Search files by name or title (type > for commands)'}
            onKeyDown={(e) => {
              if (e.key === 'Escape') onClose()
              else if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => Math.min(results.length - 1, s + 1)) }
              else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => Math.max(0, s - 1)) }
              else if (e.key === 'Enter') { e.preventDefault(); choose(sel) }
            }} aria-activedescendant={`pal-${sel}`} />
        </div>
        <ul ref={listRef} role="listbox">
          {results.map((r, i) => {
            if (isCmd) { const c = r as Command; return <li id={`pal-${i}`} key={c.id} role="option" aria-selected={i === sel} className={i === sel ? 'on' : ''} onMouseEnter={() => setSel(i)} onClick={() => choose(i)}><span className="muted" style={{ display: 'flex' }}><Icon name={COMMAND_ICONS[c.label.split(':')[0]] ?? 'palette'} /></span>{c.label}{c.hint && <span className="hint"><kbd>{c.hint}</kbd></span>}</li> }
            const f = r as Entry
            const ic = fileIcon(f.path, f.type)
            return <li id={`pal-${i}`} key={f.path} role="option" aria-selected={i === sel} className={i === sel ? 'on' : ''} onMouseEnter={() => setSel(i)} onClick={() => choose(i)}><span style={{ color: ic.color, display: 'flex' }}><Icon name={ic.name} /></span>{f.title}<span className="hint">{f.path}</span></li>
          })}
          {!results.length && <li className="group-label">No matches</li>}
        </ul>
      </div>
    </div>
  )
}

export function AskDialog({ opts, onDone }: { opts: AskOptions; onDone: (v: string | null) => void }) {
  const [value, setValue] = useState(opts.value ?? '')
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => { if (ref.current) { ref.current.focus(); const dot = value.indexOf('.'); ref.current.setSelectionRange(0, dot > 0 ? dot : value.length) } }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const submit = () => onDone(opts.input ? (value.trim() || null) : 'ok')
  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onDone(null) }} onKeyDown={(e) => { if (e.key === 'Escape') onDone(null) }}>
      <form className="dialog" role="dialog" aria-label={opts.title} onSubmit={(e) => { e.preventDefault(); submit() }}>
        <h2>{opts.title}</h2>
        {opts.message && <p style={{ whiteSpace: 'pre-wrap' }}>{opts.message}</p>}
        {opts.input && <input ref={ref} className="input" value={value} placeholder={opts.placeholder} onChange={(e) => setValue(e.target.value)} />}
        {opts.choices && <select className="input" value={value} onChange={(e) => setValue(e.target.value)}>{opts.choices.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}</select>}
        <div className="row">
          <button type="button" className="btn secondary" onClick={() => onDone(null)}>Cancel</button>
          {opts.alt && <button type="button" className="btn secondary" onClick={() => onDone('alt')}>{opts.alt}</button>}
          <button type="submit" autoFocus={!opts.input} className={`btn${opts.danger ? ' danger' : ''}`}>{opts.ok ?? 'OK'}</button>
        </div>
      </form>
    </div>
  )
}

/** Browse folders on this computer (served by the local service) to open or create a workspace. */
export function FolderPicker({ onClose, onOpen, start }: { onClose: () => void; onOpen: (path: string, opts: { init: boolean; create: boolean }) => Promise<boolean>; start?: string }) {
  const [dir, setDir] = useState<{ path: string; parent: string | null; dirs: string[]; isWorkspace: boolean; home: string; roots: string[] } | null>(null)
  const [pathInput, setPathInput] = useState('')
  const [newName, setNewName] = useState('')
  const [err, setErr] = useState('')
  const go = (p?: string, first = false) => api.listDir(p).then((d) => { setDir(d); setPathInput((typed) => (first && typed) || d.path); setErr('') }).catch((e) => setErr(e.message))
  // A path typed before the first folder has loaded stays.
  useEffect(() => { go(start, true) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const sep = dir?.path.includes('\\') ? '\\' : '/'
  const open = async (p: string, init: boolean, create = false) => {
    try { if (await onOpen(p, { init, create })) onClose() } catch (e) { setErr((e as Error).message) }
  }
  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }} onKeyDown={(e) => { if (e.key === 'Escape') onClose() }}>
      <div className="dialog" role="dialog" aria-label="Open folder" style={{ width: 'min(680px, 94vw)' }}>
        <h2>Open a design folder</h2>
        <p className="muted">Pick any folder. J-D-C reads Markdown, boards and ERDs in it; “Open as workspace” also adds one folder, <code>jdc</code>, for everything J-D-C makes, and an <code>AGENTS.md</code> for coding agents. Your own files are never changed.</p>
        <form style={{ display: 'flex', gap: 6 }} onSubmit={(e) => { e.preventDefault(); go(pathInput) }}>
          <input className="input mono" value={pathInput} onChange={(e) => setPathInput(e.target.value)} aria-label="Folder path" />
          <button className="btn secondary" type="submit">Go</button>
        </form>
        <div style={{ display: 'flex', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
          <button className="btn secondary small" onClick={() => go(dir?.home)}>Home</button>
          {dir?.parent && <button className="btn secondary small" onClick={() => go(dir.parent!)}>Up</button>}
          {dir?.roots.map((r) => <button key={r} className="btn secondary small" onClick={() => go(r)}>{r}</button>)}
        </div>
        <div className="folder-list">
          {dir?.dirs.map((d) => <div key={d} onDoubleClick={() => go(`${dir.path}${dir.path.endsWith(sep) ? '' : sep}${d}`)} onClick={() => setPathInput(`${dir.path}${dir.path.endsWith(sep) ? '' : sep}${d}`)}><Icon name="folder" />{d}</div>)}
          {dir && !dir.dirs.length && <div className="muted">No sub-folders.</div>}
        </div>
        {err && <p className="sev-error">{err}</p>}
        <label>Or create a new workspace folder inside {dir?.path}</label>
        <div style={{ display: 'flex', gap: 6 }}>
          <input className="input" placeholder="my-design" value={newName} onChange={(e) => setNewName(e.target.value)} />
          <button className="btn secondary" disabled={!newName.trim() || !dir} onClick={() => open(`${dir!.path}${dir!.path.endsWith(sep) ? '' : sep}${newName.trim()}`, true, true)}>Create</button>
        </div>
        <div className="row">
          <button className="btn secondary" onClick={onClose}>Cancel</button>
          <button className="btn secondary" disabled={!pathInput} onClick={() => open(pathInput, false)} title="Open without adding any J-D-C files">Open folder only</button>
          <button className="btn" disabled={!pathInput} onClick={() => open(pathInput, true)}>Open as workspace</button>
        </div>
      </div>
    </div>
  )
}

export function Welcome({ recent, onPick, onOpenRecent, cli, hasWorkspace, onNew, onImport, onScan }: { recent: string[]; onPick: () => void; onOpenRecent: (p: string) => void; cli: string; hasWorkspace: boolean; onNew?: (t: 'doc' | 'board' | 'erd') => void; onImport?: () => void; onScan?: () => void }) {
  return (
    <div className="welcome">
      <h1>J-D-C</h1>
      <div className="sub">Jethro's Data Canvas — documents, system diagrams and ERDs in one portable folder.</div>
      <div className="cols">
        <div>
          <h3>Start</h3>
          {hasWorkspace && onNew && <>
            <button className="link" onClick={() => onNew('doc')}><Icon name="doc" />New document</button>
            <button className="link" onClick={() => onNew('board')}><Icon name="board" />New system design board</button>
            <button className="link" onClick={() => onNew('erd')}><Icon name="erd" />New ERD</button>
            {onImport && <button className="link" onClick={onImport}><Icon name="database" />ERD from MySQL code…</button>}
            {onScan && <button className="link" onClick={onScan}><Icon name="code" />Draft from the code in this folder…</button>}
          </>}
          <button className="link" onClick={onPick}><Icon name="folderOpen" />Open or create a folder…</button>
          <h3 style={{ marginTop: 24 }}>Recent</h3>
          {!recent.length && <div className="muted">No recent folders.</div>}
          {recent.map((r) => <button key={r} className="link" onClick={() => onOpenRecent(r)} title={r}><Icon name="folder" />{r.split(/[\\/]/).pop()} <span className="muted small">{r}</span></button>)}
        </div>
        <div>
          <h3>Keyboard</h3>
          <div className="muted" style={{ lineHeight: 2 }}>
            <kbd>Ctrl</kbd>+<kbd>P</kbd> open a file by name<br />
            <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>P</kbd> all commands<br />
            <kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>F</kbd> search everything<br />
            <kbd>Ctrl</kbd>+<kbd>S</kbd> save · <kbd>Ctrl</kbd>+<kbd>B</kbd> toggle side bar<br />
            <kbd>Ctrl</kbd>+<kbd>\</kbd> split editor · <kbd>Ctrl</kbd>+<kbd>W</kbd> close tab
          </div>
          <h3 style={{ marginTop: 24 }}>For coding agents</h3>
          <p className="muted">While J-D-C runs, Claude Code, Codex or any script on this computer can read, search and change the open workspace:</p>
          <pre>{cli} status{'\n'}{cli} search "login"{'\n'}{cli} item create --type doc --title "Session rules"</pre>
          <p className="muted">Each workspace gets an <code>AGENTS.md</code> that explains the folder and the rules. Agents can also edit the files directly; open tabs update live.</p>
        </div>
      </div>
    </div>
  )
}
