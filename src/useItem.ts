/**
 * Load one workspace item and keep it in step with the folder.
 *
 * - When the file changes on disk (an agent, the CLI, another editor) and the
 *   editor has no unsaved changes, the new version is loaded and `version`
 *   increments so the editor resets its local state.
 * - When the editor *does* have unsaved changes, the incoming version is kept
 *   in `incoming` instead and the editor shows a conflict banner; nothing is
 *   overwritten until the person chooses.
 * - `save` sends the change with the revision the editor started from, so a
 *   save over a newer file is refused by the service and also becomes a
 *   conflict rather than silent data loss.
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { api, ApiError, onEvent, type ItemDetail } from './api'

export function useItem(path: string, isDirty: () => boolean) {
  const [item, setItem] = useState<ItemDetail | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [incoming, setIncoming] = useState<ItemDetail | null>(null)
  const [deleted, setDeleted] = useState(false)
  const [version, setVersion] = useState(0)
  const revRef = useRef<string | null>(null)
  const dirtyRef = useRef(isDirty)
  dirtyRef.current = isDirty
  // While our own save is in flight, change events for this file are held
  // back and re-checked afterwards, so our own write never looks "outside".
  const savingRef = useRef(false)
  const recheckRef = useRef(false)

  const load = useCallback(async (reset = true) => {
    try {
      const it = await api.item(path)
      revRef.current = it.rev
      setItem(it)
      setError(null)
      setDeleted(false)
      if (reset) setVersion((v) => v + 1)
      return it
    } catch (e) {
      setError((e as Error).message)
      return null
    }
  }, [path])

  useEffect(() => { setItem(null); load() }, [load])

  const check = useCallback(async () => {
    const fresh = await api.item(path).catch(() => null)
    if (!fresh || fresh.rev === revRef.current) return
    if (dirtyRef.current()) setIncoming(fresh)
    else { revRef.current = fresh.rev; setItem(fresh); setDeleted(false); setVersion((v) => v + 1) }
  }, [path])

  useEffect(() => onEvent(async (ev) => {
    if (ev.type === 'removed' && ev.path === path) { setDeleted(true); return }
    if (ev.type !== 'changed' || ev.path !== path) return
    if (ev.rev && ev.rev === revRef.current) return
    if (savingRef.current) { recheckRef.current = true; return }
    await check()
  }), [path, check])

  /** Persist a change. `send` receives the base revision and returns the saved item. */
  const save = useCallback(async (send: (rev: string | undefined) => Promise<ItemDetail>) => {
    savingRef.current = true
    try {
      const saved = await send(revRef.current ?? undefined)
      revRef.current = saved.rev
      setItem(saved)
      return saved
    } catch (e) {
      if (e instanceof ApiError && e.code === 'REVISION_CONFLICT') {
        const fresh = await api.item(path).catch(() => null)
        if (fresh) setIncoming(fresh)
      }
      throw e
    } finally {
      savingRef.current = false
      if (recheckRef.current) { recheckRef.current = false; check() }
    }
  }, [path, check])

  /** Accept the version from disk, dropping local edits. */
  const acceptIncoming = useCallback(() => {
    if (!incoming) return
    revRef.current = incoming.rev
    setItem(incoming)
    setIncoming(null)
    setVersion((v) => v + 1)
  }, [incoming])

  /** Keep local edits; the next save will overwrite the disk version (which stays in history). */
  const keepMine = useCallback(() => {
    if (!incoming) return
    revRef.current = incoming.rev
    setIncoming(null)
  }, [incoming])

  return { item, setItem, error, incoming, deleted, version, load, save, acceptIncoming, keepMine, rev: () => revRef.current }
}

/** Tiny line diff (LCS) used by conflict and history views. Fine for design-doc sized files. */
export function lineDiff(a: string, b: string): { t: 'same' | 'add' | 'del'; s: string }[] {
  const x = a.split('\n'), y = b.split('\n')
  if (x.length * y.length > 4_000_000) return [...x.map((s) => ({ t: 'del' as const, s })), ...y.map((s) => ({ t: 'add' as const, s }))]
  const n = x.length, m = y.length
  const dp = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1))
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) dp[i][j] = x[i] === y[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
  const out: { t: 'same' | 'add' | 'del'; s: string }[] = []
  let i = 0, j = 0
  while (i < n && j < m) {
    if (x[i] === y[j]) { out.push({ t: 'same', s: x[i] }); i++; j++ }
    else if (dp[i + 1][j] >= dp[i][j + 1]) out.push({ t: 'del', s: x[i++] })
    else out.push({ t: 'add', s: y[j++] })
  }
  while (i < n) out.push({ t: 'del', s: x[i++] })
  while (j < m) out.push({ t: 'add', s: y[j++] })
  return out
}
