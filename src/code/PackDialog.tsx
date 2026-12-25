/**
 * Dialog that makes a pack: one Markdown file with an item, what it links to
 * and its code, to paste into any agent. The service builds it again for each
 * choice (desktop/core/src/pack.rs); this shows what went in, what did not, and why.
 */
import { useEffect, useState } from 'react'
import { api, type Pack } from '../api'
import { useApp } from '../state'
import { download } from '../editors/flowShared'

const MODES: { id: Pack['mode']; label: string; about: string }[] = [
  { id: 'build', label: 'Build', about: 'For writing what the item describes. Tests are listed by name.' },
  { id: 'fix', label: 'Fix', about: 'For finding why something does not work. Test code is included.' },
  { id: 'review', label: 'Review', about: 'For comparing the code with the item. Test code is included.' },
]
const BUDGETS = [8, 16, 32, 64, 128, 200]
const remembered = () => { const b = Number(localStorage.getItem('jdc:packBudget')); return BUDGETS.includes(b) ? b : 32 }
const thousands = (n: number) => (n < 1000 ? String(n) : `${(n / 1000).toFixed(n < 10000 ? 1 : 0)}k`)

export function PackDialog({ path, onClose }: { path: string; onClose: () => void }) {
  const app = useApp()
  const [mode, setMode] = useState<Pack['mode']>('build')
  const [budget, setBudget] = useState(remembered)
  const [pack, setPack] = useState<Pack | null>(null)
  const [error, setError] = useState('')
  const [asText, setAsText] = useState(false)
  useEffect(() => {
    let current = true
    api.pack(path, mode, budget * 1000).then((p) => { if (current) { setPack(p); setError('') } }).catch((e) => { if (current) setError((e as Error).message) })
    return () => { current = false }
  }, [path, mode, budget, app.tree])
  const ready = pack && pack.mode === mode && pack.budget === budget * 1000 ? pack : null
  const copy = () => navigator.clipboard.writeText(pack!.text).then(() => { app.toast(`Copied a pack of about ${thousands(pack!.tokens)} tokens.`); onClose() }).catch(() => app.toast('The browser did not allow copying. Use Download.', 'error'))
  const save = () => { download(`${path.split('/').pop()!.replace(/\..*$/, '')}-${mode}.pack.md`, pack!.text, 'text/markdown'); onClose() }
  const sections = [...new Set(pack?.included.map((x) => x.section))]
  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }} onKeyDown={(e) => { if (e.key === 'Escape') onClose() }}>
      <div className="dialog pack" role="dialog" aria-label="Make a pack">
        <h2>Pack: {app.entries.get(path)?.title ?? path}</h2>
        <p className="muted">One Markdown file with this item, what it links to and its code. Paste it into any agent.</p>
        <div className="choices">
          <div className="seg" role="group" aria-label="What the agent will do">{MODES.map((m) => <button key={m.id} autoFocus={m.id === mode} className={mode === m.id ? 'on' : ''} aria-pressed={mode === m.id} title={m.about} onClick={() => setMode(m.id)}>{m.label}</button>)}</div>
          <select className="input" value={budget} aria-label="Largest size" onChange={(e) => { setBudget(Number(e.target.value)); localStorage.setItem('jdc:packBudget', e.target.value) }}>{BUDGETS.map((b) => <option key={b} value={b}>Up to {b}k tokens</option>)}</select>
          <div className="seg" role="group" aria-label="Show">{['Contents', 'Text'].map((l, i) => <button key={l} className={asText === !!i ? 'on' : ''} aria-pressed={asText === !!i} onClick={() => setAsText(!!i)}>{l}</button>)}</div>
        </div>
        <p className="small muted">{MODES.find((m) => m.id === mode)!.about}</p>
        {error && <p className="sev-error">{error}</p>}
        {pack && <>
          <div className="meter" aria-hidden="true"><i style={{ width: `${Math.min(100, (pack.tokens / pack.budget) * 100)}%` }} /></div>
          <p className="small" aria-live="polite"><b>About {thousands(pack.tokens)} of {thousands(pack.budget)} tokens.</b> {pack.secretsRemoved > 0 ? `${pack.secretsRemoved} value${pack.secretsRemoved > 1 ? 's that look' : ' that looks'} like a secret ${pack.secretsRemoved > 1 ? 'were' : 'was'} removed.` : 'No secrets were found.'} Read it before you send it to anyone.</p>
          {asText ? <pre className="contents mono">{pack.text}</pre> : (
            <div className="contents">
              {sections.map((s) => <div key={s}><h3>{s}</h3>{pack.included.filter((x) => x.section === s).map((x) => (
                <div key={x.path} className="line"><span className="name">{x.title ?? x.path}<small className="muted">{x.why ?? x.path}</small></span>{x.how !== 'full' && <span className="chip">{x.how === 'cut' ? 'shortened' : 'outline only'}</span>}<span className="muted">{thousands(x.tokens)}</span></div>
              ))}</div>)}
              {pack.leftOut.length > 0 && <div><h3>Left out</h3>{pack.leftOut.map((x) => <div key={x.path} className="line"><span className="name">{x.path}<small className="muted">{x.why}</small></span></div>)}</div>}
            </div>
          )}
        </>}
        <div className="row">
          <button className="btn secondary" onClick={onClose}>Cancel</button>
          <button className="btn secondary" disabled={!ready} onClick={save}>Download</button>
          <button className="btn" disabled={!ready} onClick={copy}>Copy</button>
        </div>
      </div>
    </div>
  )
}
