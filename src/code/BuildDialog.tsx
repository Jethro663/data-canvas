/**
 * "Build this": let an agent on this computer write the code for one box of a board.
 *
 * It first shows everything that would run: the agent, the folder, the command
 * and the text that the agent gets. Only the button here starts it. Then the
 * same dialog follows the build, and can stop it. Closing the dialog does not:
 * the status bar leads back. The rules are in desktop/core/src/build.rs.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { api, buildGoesOn, type Build, type BuildPlan } from '../api'
import { useApp } from '../state'
import { Icon } from '../icons'

export interface BuildAsk { board: string; box: string; label: string }

const list = (names: string[]) => names.join(', ')
const LAST = 'jdc:buildAgent'

export function BuildDialog({ ask, build, onStarted, onClose }: { ask: BuildAsk | null; build: Build | null; onStarted: (b: Build) => void; onClose: () => void }) {
  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }} onKeyDown={(e) => { if (e.key === 'Escape') onClose() }}>
      <div className="dialog pack build" role="dialog" aria-label="Build this">
        {ask ? <Preview ask={ask} onStarted={onStarted} onClose={onClose} /> : build ? <Progress build={build} onClose={onClose} /> : null}
      </div>
    </div>
  )
}

function Preview({ ask, onStarted, onClose }: { ask: BuildAsk; onStarted: (b: Build) => void; onClose: () => void }) {
  const [plan, setPlan] = useState<BuildPlan | null>(null)
  const [picked, setPicked] = useState(() => localStorage.getItem(LAST) ?? '')
  const [extra, setExtra] = useState('')
  const [projectSettings, setProjectSettings] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(true)
  const { board, box } = ask

  const look = useCallback(() => {
    setBusy(true)
    return api.planBuild(board, box).then((p) => { setPlan(p); setError('') }).catch((e) => setError((e as Error).message)).finally(() => setBusy(false))
  }, [board, box])
  useEffect(() => { void look() }, [look])

  // The one used last, else the first that can start.
  const agents = plan?.agents ?? []
  const agent = agents.find((a) => a.id === picked) ?? agents.find((a) => !a.problem) ?? agents.find((a) => a.found) ?? agents[0]
  const own = agent?.projectSettings ?? []
  const withOwn = projectSettings && own.length > 0

  const start = async () => {
    if (!plan || !agent) return
    setBusy(true)
    try {
      const started = await api.startBuild({ plan: plan.plan, agent: agent.id, extra, projectSettings: withOwn })
      localStorage.setItem(LAST, agent.id)
      onStarted(started)
    } catch (e) {
      const why = (e as Error).message
      await look() // what was shown can be started only once
      setError(why)
    }
  }

  return (
    <>
      <h2>Build: {plan?.label ?? ask.label}</h2>
      <p className="muted">An agent on this computer writes the code for this box, with your own account and its limits. Nothing runs until you press Start.</p>
      {!plan && !error && <p className="muted" aria-live="polite">Looking for agents…</p>}
      {plan && agent && <>
        <div className="choices">
          <div className="seg" role="group" aria-label="Agent">{agents.map((a) => <button key={a.id} className={a === agent ? 'on' : ''} aria-pressed={a === agent} onClick={() => setPicked(a.id)}>{a.name}</button>)}</div>
          <span className="muted small">{agent.version ? `Version ${agent.version}` : agent.found ? '' : 'Not installed'}</span>
        </div>
        {agent.problem && <div className="notice"><Icon name="warning" size={18} /><span>{agent.problem} {!agent.found && <a href={agent.install} target="_blank" rel="noreferrer noopener">How to install it</a>}</span><button className="btn secondary small" disabled={busy} onClick={() => void look()}>Check again</button></div>}
        {plan.blocked && <div className="notice"><Icon name="warning" size={18} /><span>{plan.blocked}</span></div>}
        <dl>
          <dt>Folder</dt><dd className="mono">{plan.folder}</dd>
          {agent.command && <><dt>Command</dt><dd className="mono">{withOwn ? agent.commandWithSettings : agent.command}</dd></>}
          <dt>It may</dt><dd>{agent.id === 'codex'
            ? 'Write files and run commands inside its own sandbox: this folder and the folders for temporary files. Your own Codex settings can add to that.'
            : 'Write files in this folder. A command that would need your OK is refused, unless your own Claude Code settings allow it.'}</dd>
          <dt>Afterwards</dt><dd>{plan.review ? 'New files are pinned to this box, and everything waits in Review.' : 'New files are pinned to this box right away, because "Review changes first" is off.'}{agent.id === 'codex' && ' Codex is told to leave the canvas files alone, but its sandbox does not stop it. A direct change shows in the History of the file.'}</dd>
        </dl>
        {!plan.git && <div className="notice"><Icon name="warning" size={18} /><span>This folder has no Git, so nothing keeps the old version of a code file that the agent changes.</span></div>}
        {own.length > 0 && <label className="tick"><input type="checkbox" checked={projectSettings} onChange={(e) => setProjectSettings(e.target.checked)} /><span>Also use the agent settings of this project ({list(own)}). They can start programs, so read them first if the project is not yours.</span></label>}
        <label htmlFor="build-extra">Anything to add? You do not have to.</label>
        <textarea id="build-extra" className="input" autoFocus rows={2} maxLength={4000} placeholder="For example: use Express, and write tests too" value={extra} onChange={(e) => setExtra(e.target.value)} />
        <details><summary>What the agent is told (about {Math.max(1, Math.round(plan.tokens / 1000))}k tokens)</summary><pre className="contents mono">{plan.prompt}</pre></details>
        {plan.secretsRemoved > 0 && <p className="small muted">{plan.secretsRemoved} value{plan.secretsRemoved > 1 ? 's' : ''} that looked like a secret {plan.secretsRemoved > 1 ? 'were' : 'was'} left out of this text. The agent can still read the files in the folder.</p>}
      </>}
      {error && <p className="sev-error" role="alert">{error}</p>}
      <div className="row">
        <button className="btn secondary" onClick={onClose}>Cancel</button>
        <button className="btn" disabled={busy || !plan || !agent || !!agent.problem || !!plan.blocked} onClick={() => void start()}><Icon name="build" size={16} />Start build</button>
      </div>
    </>
  )
}

const STATES: Record<Build['state'], string> = { running: 'Building', finishing: 'Finishing', done: 'Built', failed: 'Failed', stopped: 'Stopped' }
const MARKS = { say: 'robot', do: 'chevronRight', no: 'close', error: 'warning' } as const

function Progress({ build, onClose }: { build: Build; onClose: () => void }) {
  const app = useApp()
  const [stopping, setStopping] = useState(false)
  const goesOn = buildGoesOn(build)
  const { result } = build

  // Stay at the newest line, unless the person scrolled up to read.
  const log = useRef<HTMLDivElement>(null)
  const atEnd = useRef(true)
  useEffect(() => { if (log.current && atEnd.current) log.current.scrollTop = log.current.scrollHeight }, [build.log.length])

  const stop = () => { setStopping(true); api.stopBuild().catch((e) => { setStopping(false); app.toast((e as Error).message, 'error') }) }
  const open = (path: string) => { app.openPath(path); onClose() }
  const files = (title: string, paths: string[], gone = false) => paths.length > 0 && (
    <div><h3>{title} ({paths.length})</h3>{paths.map((p) => gone ? <div key={p} className="line">{p}</div> : <button key={p} className="line link" onClick={() => open(p)}>{p}</button>)}</div>
  )
  return (
    <>
      <h2>{STATES[build.state]}: {build.label}</h2>
      <p className="muted small">{build.agent} in <span className="mono">{build.folder}</span></p>
      {goesOn && <p>{build.state === 'finishing' ? 'The agent is done. The app is sorting what it made.' : 'You can close this and go on working. The status bar at the bottom leads back here.'}</p>}
      {result && <>
        {result.message && <p className="said">{result.message}</p>}
        {result.problem && <div className="notice"><Icon name="warning" size={18} /><span>{result.problem}</span></div>}
        <div className="made">
          {files('New files', result.new)}
          {files('Changed files', result.changed)}
          {files('Deleted files', result.deleted, true)}
          {files('Not allowed, so not done', result.refused, true)}
          {!result.new.length && !result.changed.length && !result.deleted.length && <p className="muted">No code file changed.</p>}
        </div>
      </>}
      <details open={goesOn} key={String(goesOn)}><summary>{goesOn ? 'What it is doing' : 'What it did'}, step by step</summary>
        <div className="contents steps" ref={log} role="log" aria-label="Steps" tabIndex={0} onScroll={(e) => { const el = e.currentTarget; atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 30 }}>
          {!build.log.length && <p className="muted">Starting…</p>}
          {build.log.map((l, i) => <div key={i} className={`step ${l.kind}`}><Icon name={MARKS[l.kind]} size={15} /><span>{l.kind === 'no' && 'Not allowed: '}{l.text}</span></div>)}
        </div>
      </details>
      {!goesOn && build.resume && <p className="small muted">To go on talking with this agent, run <code>{build.resume}</code> in the folder.</p>}
      <div className="row">
        {goesOn && <button className="btn danger" disabled={stopping || build.state !== 'running'} onClick={stop}><Icon name="stop" size={16} />{stopping ? 'Stopping…' : 'Stop'}</button>}
        <button className="btn secondary" autoFocus onClick={onClose}>Close</button>
        {result?.review && <button className="btn" onClick={() => { app.openReview(); onClose() }}>Open Review</button>}
      </div>
    </>
  )
}
