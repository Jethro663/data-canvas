/**
 * Traceability report tab: one row per requirement with what implements it,
 * what tests it, its acceptance criteria and its decisions, then a list of
 * gaps. Opens from the activity bar or the command palette (TRACE_PATH).
 *
 * The service builds the report (rules in desktop/core/src/trace.rs), so this
 * tab, `jdc trace` and the exported files always agree. Read-only: coverage
 * changes by adding typed links in the Links panel. The report reloads when
 * any file changes.
 */
import { useCallback, useEffect, useState } from 'react'
import { api, onEvent, type TraceItem, type TraceReport } from '../api'
import { useApp } from '../state'
import { showInGraph } from '../graphNav'
import { Icon } from '../icons'
import { download } from './flowShared'

export function TraceView() {
  const app = useApp()
  const [report, setReport] = useState<TraceReport | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [onlyGaps, setOnlyGaps] = useState(false)

  const load = useCallback(() => { api.traceability().then((r) => { setReport(r); setError(null) }).catch((e) => setError(e.message)) }, [])
  useEffect(() => { load() }, [load])
  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | null = null
    const off = onEvent((e) => { if (['changed', 'removed', 'moved', 'tree', 'workspace'].includes(e.type)) { if (t) clearTimeout(t); t = setTimeout(load, 250) } })
    return () => { off(); if (t) clearTimeout(t) }
  }, [load])

  const doExport = async (format: 'md' | 'csv') => {
    try { download(`traceability.${format}`, await api.traceabilityText(format), format === 'md' ? 'text/markdown' : 'text/csv') } catch (e) { app.toast((e as Error).message, 'error') }
  }

  const item = (x: TraceItem) => x.path
    ? <button key={x.id} className="trace-link" title={`${x.path}${x.status ? ` · ${x.status}` : ''}`} onClick={() => app.openPath(x.path!)}>{x.title}</button>
    : <span key={x.id} className="sev-error" title="Nothing in the workspace has this id">{x.title} (missing)</span>
  const cell = (items: TraceItem[], needed = false) => <td>{items.map(item)}{needed && !items.some((x) => !x.missing) && <span className="sev-error">None</span>}</td>

  const s = report?.summary
  const rows = (report?.requirements ?? []).filter((r) => !onlyGaps || !r.implemented || !r.tested)
  return (
    <div className="trace-view">
      <div className="toolbar" role="toolbar" aria-label="Traceability">
        {s && <span className="muted small">{s.requirements} requirement{s.requirements === 1 ? '' : 's'} · {s.implemented} implemented · {s.tested} tested · {s.criteriaDone} of {s.criteriaTotal} criteria checked · {s.gaps} gap{s.gaps === 1 ? '' : 's'}{s.archivedSkipped ? ` · ${s.archivedSkipped} archived left out` : ''}</span>}
        <span className="sep" />
        <label className="gfilter"><input type="checkbox" checked={onlyGaps} onChange={() => setOnlyGaps((v) => !v)} />Only uncovered requirements</label>
        <span className="grow" />
        <select aria-label="Export" value="" onChange={(e) => { if (e.target.value) doExport(e.target.value as 'md' | 'csv') }}>
          <option value="">Export…</option><option value="md">Markdown (download)</option><option value="csv">CSV (download)</option>
        </select>
      </div>
      {error && <div className="banner err">{error}</div>}
      {report && (
        <div className="trace-body">
          {!report.requirements.length ? <div className="empty">No requirements yet. Create one, or set a document's type to "requirement".</div> : (
            <table>
              <thead><tr><th scope="col">Requirement</th><th scope="col">Status</th><th scope="col">Criteria</th><th scope="col">Implemented by</th><th scope="col">Tested by</th><th scope="col">Documented by</th><th scope="col">Decisions</th><th scope="col">Depends on</th><th scope="col">Other links</th></tr></thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <th scope="row"><div className="trace-req">{item(r)}<button className="icon-btn" title="Show in graph" aria-label={`Show ${r.title} in graph`} onClick={() => showInGraph(app.openPath, r.id)}><Icon name="graph" /></button></div></th>
                    <td>{r.status && <span className={`chip st-${r.status}`}>{r.status}</span>}</td>
                    <td>{r.criteria.total ? `${r.criteria.done} of ${r.criteria.total}` : ''}</td>
                    {cell(r.implementedBy, true)}{cell(r.testedBy, true)}{cell(r.documentedBy)}{cell(r.decisions)}{cell(r.dependsOn)}{cell(r.other)}
                  </tr>
                ))}
                {!rows.length && <tr><td colSpan={9} className="muted">Every requirement has an implementation and a test.</td></tr>}
              </tbody>
            </table>
          )}
          <h3>Gaps ({report.gaps.length})</h3>
          {report.gaps.length ? <ul>{report.gaps.map((g, i) => <li key={i}>{item(g.item)}<span>{g.message}</span></li>)}</ul> : <p className="muted">None found.</p>}
          <p className="muted small">Only typed links count as coverage: "implements" and "tests" links that point to the requirement. Add them in the Links panel. Other links are listed so you can spot one that should be typed. The report shows recorded links; it does not prove that code or tests exist or pass.</p>
        </div>
      )}
    </div>
  )
}
