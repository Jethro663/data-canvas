/**
 * Runs the code scan (scan.mjs) and keeps its last result for the whole app:
 * the Code scan tab shows it, the Code panel counts it, and the banner on a
 * stale item says whether the scan found a difference.
 *
 * It runs when the tab is on screen, and by itself after a change to the code
 * or the canvas once the canvas has something from the code. By itself it
 * writes nothing and says nothing; it only moves the number on the Code
 * button. A project that takes long to read is only scanned on the tab.
 *
 * What the person chose to ignore is kept per folder in localStorage
 * ("jdc:scan:<folder>").
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api, onEvent, type Tree } from '../api'
import { compare, scanCode, type Area, type AreaState, type Canvas, type Found, type Row } from './scan.mjs'

/** Longest scan, in milliseconds, that may run by itself. */
const QUIET_MS = 1500
/** Tag of the documents that a scan drafts. */
const TAG = 'from-code'

export interface CodeScan {
  /** null until the first scan of this folder is done. */
  result: { found: Found; rows: Row[]; areas: Record<Area, AreaState> } | null
  busy: boolean
  error: string | null
  /** Differences the scan is sure enough about to suggest a change, without the ignored ones. */
  count: number
  /** Items these differences are in, by path. */
  items: Set<string>
  ignored: Set<string>
  ignore: (rows: Row[], on: boolean) => void
}

/** A row that later says something else is a new difference. */
export const ignoreKey = (r: Row) => `${r.id}\n${r.detail}`
const load = (root: string | null) => { try { return new Set<string>(JSON.parse(localStorage.getItem(`jdc:scan:${root}`) || '[]')) } catch { return new Set<string>() } }

async function readCanvas(tree: Tree): Promise<Canvas> {
  const wanted = tree.files.filter((f) => f.id && f.status !== 'archived' && (f.type === 'erd' || f.type === 'board' || (f.type === 'doc' && f.kind === 'api')))
  const items = (await Promise.all(wanted.map((f) => api.item(f.id!).catch(() => null)))).filter((i) => i !== null)
  const of = (type: string) => items.filter((i) => i.type === type && (type === 'doc' ? i.content !== undefined : i.data)).map((i) => ({ id: i.id!, path: i.path, title: i.title, kind: i.kind, rev: i.rev, content: i.content, data: i.data }))
  return { erds: of('erd'), docs: of('doc'), boards: of('board') }
}

export function useScan(root: string | null, tree: Tree, shown: boolean): CodeScan {
  const [state, setState] = useState<{ root: string | null; result: CodeScan['result']; error: string | null }>({ root: null, result: null, error: null })
  const [busy, setBusy] = useState(false)
  const [ignored, setIgnored] = useState<{ root: string | null; keys: Set<string> }>({ root: null, keys: new Set() })
  // The code is read again only when a code file changed; a change on the canvas needs just the comparison.
  const last = useRef<{ code: string; found: Found } | null>(null)
  const [slow, setSlow] = useState(false)
  const latest = useRef(0)

  const code = useMemo(() => `${root}\n${tree.files.filter((f) => f.type === 'file').map((f) => `${f.path} ${f.rev}`).join('\n')}`, [root, tree])
  const drawn = useMemo(() => tree.files.some((f) => f.tags?.includes(TAG)), [tree])

  const run = useCallback(async () => {
    const turn = ++latest.current
    setBusy(true)
    try {
      if (last.current?.code !== code) {
        const from = performance.now()
        const answer = await api.code()
        // Let the page show that it is busy; reading a large project keeps it from drawing.
        await new Promise((r) => setTimeout(r, 30))
        if (turn !== latest.current) return
        last.current = { code, found: scanCode(answer) }
        setSlow(performance.now() - from > QUIET_MS)
      }
      const canvas = await readCanvas(tree)
      if (turn === latest.current) setState({ root, result: { found: last.current.found, ...compare(last.current.found, canvas) }, error: null })
    } catch (e) {
      if (turn === latest.current) setState({ root, result: null, error: (e as Error).message })
    } finally { if (turn === latest.current) setBusy(false) }
  }, [root, tree, code])

  const wanted = !!root && tree.files.length > 0 && (shown || (drawn && !slow))
  useEffect(() => {
    if (!wanted) return
    const t = setTimeout(run, shown ? 100 : 2500)
    return () => clearTimeout(t)
  }, [wanted, shown, run])
  // Another folder: what was read belongs to the old one.
  useEffect(() => onEvent((e) => { if (e.type === 'workspace') last.current = null }), [])

  const keys = useMemo(() => (ignored.root === root ? ignored.keys : load(root)), [ignored, root])
  const ignore = useCallback((rows: Row[], on: boolean) => {
    const next = new Set(load(root))
    for (const r of rows) if (on) next.add(ignoreKey(r)); else next.delete(ignoreKey(r))
    localStorage.setItem(`jdc:scan:${root}`, JSON.stringify([...next]))
    setIgnored({ root, keys: next })
  }, [root])

  const result = state.root === root ? state.result : null
  const sure = useMemo(() => result?.rows.filter((r) => r.on && r.change !== 'new' && !keys.has(ignoreKey(r))) ?? [], [result, keys])
  const items = useMemo(() => new Set(sure.flatMap((r) => (r.item ? [r.item.path] : []))), [sure])
  return { result, busy, error: state.root === root ? state.error : null, count: sure.length, items, ignored: keys, ignore }
}
