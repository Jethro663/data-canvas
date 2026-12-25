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

  const queue = useRef<Promise<unknown>>(Promise.resolve())

  const load = useCallback(async () => {
    try {
      const it = await api.item(path)
      revRef.current = it.rev
      setItem(it)
      setError(null)
      setDeleted(false)
      setVersion((v) => v + 1)
    } catch (e) {
      setError((e as Error).message)
    }
  }, [path])

  /** Compare with the file on disk, and take over or announce what is new there. */
  const check = useCallback(async () => {
    for (;;) {
      const before = revRef.current
      const fresh = await api.item(path).catch((e) => { if (e instanceof ApiError && e.code === 'NOT_FOUND') setDeleted(true); return null })
      if (!fresh) return
      if (savingRef.current) { recheckRef.current = true; return }
      if (revRef.current !== before) continue // our own save finished meanwhile, so `fresh` may be older than it
      setDeleted(false)
      if (fresh.rev === revRef.current) { setIncoming(null); return }
      if (dirtyRef.current()) setIncoming(fresh)
      else { revRef.current = fresh.rev; setItem(fresh); setIncoming(null); setVersion((v) => v + 1) }
      return
    }
  }, [path])

  // The path of an open tab changes only when its file is moved. Then keep what is on screen.
  useEffect(() => { if (revRef.current === null) load(); else check() }, [load, check])

  useEffect(() => onEvent(async (ev) => {
    if (ev.type === 'removed' && ev.path === path) { setDeleted(true); return }
    // "hello" follows a lost connection and "tree" a large change; both can hide a change to this file.
    if (ev.type !== 'hello' && ev.type !== 'tree' && (ev.type !== 'changed' || ev.path !== path)) return
    if (revRef.current === null) { if (ev.type === 'changed') load(); return }
    if (savingRef.current) { recheckRef.current = true; return }
    if (ev.rev && ev.rev === revRef.current) { setDeleted(false); return }
    await check()
  }), [path, check, load])

  /**
   * Persist a change. `send` receives the base revision and returns the saved item.
   * Saves run one after another: two at once would start from the same revision,
   * and the second would look like a conflict with the first.
   */
  const save = useCallback((send: (rev: string | undefined) => Promise<ItemDetail>) => {
    const run = queue.current.then(async () => {
      savingRef.current = true
      try {
        const saved = await send(revRef.current ?? undefined)
        revRef.current = saved.rev
        setItem(saved)
        setDeleted(false)
        return saved
      } catch (e) {
        if (e instanceof ApiError && e.code === 'NOT_FOUND') setDeleted(true)
        if (e instanceof ApiError && e.code === 'REVISION_CONFLICT') {
          const fresh = await api.item(path).catch(() => null)
          if (fresh) setIncoming(fresh)
        }
        throw e
      } finally {
        savingRef.current = false
        if (recheckRef.current) { recheckRef.current = false; check() }
      }
    })
    queue.current = run.catch(() => {})
    return run
  }, [path, check])

  /** Write a deleted file again from what is on screen. */
  const recreate = useCallback((content: string) => save(async () => { await api.writeFile(path, content); return api.item(path) }), [path, save])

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

  return { item, error, incoming, deleted, version, save, recreate, acceptIncoming, keepMine }
}
