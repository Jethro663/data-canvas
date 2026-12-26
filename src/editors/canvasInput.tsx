/**
 * Keyboard, clipboard and right click for the two drawing canvases (the system
 * design board and the ERD), so both answer to the same keys.
 *
 *   Ctrl+Z / Ctrl+Shift+Z, Ctrl+Y   undo / redo       Ctrl+A   select everything
 *   Ctrl+C / Ctrl+X / Ctrl+V        copy, cut, paste  Ctrl+D   duplicate
 *   Delete, Backspace               delete            F2       rename
 *   Arrows (Shift: further)         move              Escape   select nothing
 *   Shift+1                         show everything
 *
 * On a Mac, Cmd works like Ctrl. A key only one canvas has goes in its `more`.
 *
 * Rules that matter:
 * - The keys work when the focus is in the editor, and also when nothing has
 *   the focus and this is the tab in front. The focus is lost whenever the
 *   focused shape or button goes away, for example after a delete, and Ctrl+Z
 *   must work right then.
 * - A key never reaches a drawing in a hidden tab or in the other half of a
 *   split view. That is why React Flow's own Delete key is switched off
 *   (deleteKeyCode={null}): it listens on the whole page, for every open tab.
 * - A text field keeps its own keys, clipboard and right-click menu.
 */
import { useEffect, useRef, useState, type RefObject } from 'react'
import { useApp } from '../state'
import { ContextMenu, type MenuItem } from '../shell/Menu'
import { letterOf } from '../keys'

export type Point = { x: number; y: number }
/** What was right-clicked. With neither `node` nor `edge` it is empty space. `selection` is the frame around several shapes. */
export type Spot = { screen: Point; node?: string; edge?: string; selection?: boolean }

/** Menu items that work the same on both canvases. `paste` takes the point on the screen to paste at. */
export type Shared = Record<'cut' | 'copy' | 'duplicate' | 'remove' | 'rename' | 'selectAll' | 'fit', MenuItem> & { paste: (at?: Point) => MenuItem }

export type CanvasActions = {
  /** Nothing may change, because the file has errors. Copying still works. */
  readOnly?: boolean
  undo: () => void
  redo: () => void
  /** The selection as text, and how to call it in a message; null when nothing is selected. `cut` says that it will be removed. */
  copy: (cut: boolean) => { text: string; what: string } | null
  /** Add what the text holds: at a point on the screen, or without one where the canvas thinks best. */
  paste: (text: string, at?: Point) => void
  remove: () => void
  duplicate: () => void
  selectAll: () => void
  clear: () => void
  rename: () => void
  /** Move the selection by so many steps. */
  nudge: (dx: number, dy: number) => void
  fit: () => void
  /** Keys of this canvas only. Returns true when it used the key. */
  more?: (e: KeyboardEvent, key: string, mod: boolean) => boolean
  /** The right-click menu for a spot, with the items every menu shares. It is asked again on every redraw, so it always acts on what is selected now. */
  menu: (spot: Spot, items: Shared) => MenuItem[]
  /** Select what was right-clicked, unless it already belongs to the selection. */
  pick: (spot: Spot) => void
}

const ARROWS: Record<string, [number, number]> = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }
/** How many steps an arrow key moves with Shift held. */
const FAR = 4

const isTyping = (t: EventTarget | null) => !!(t as HTMLElement | null)?.closest?.('textarea,[contenteditable="true"],input:not([type=checkbox],[type=radio],[type=button])')
/** A list or tick box in the toolbar keeps the focus after use. Plain keys belong to it, Ctrl+Z and the like do not. */
const isControl = (t: EventTarget | null) => !!(t as HTMLElement | null)?.closest?.('select,input')

/**
 * The last text copied here. "Paste" in the menu needs it when the browser does
 * not let a page read the clipboard. Ctrl+V never does: the browser hands the text over.
 */
let held = ''

export function useCanvasInput(root: RefObject<HTMLElement | null>, active: boolean, a: CanvasActions) {
  const app = useApp()
  const [spot, setSpot] = useState<Spot | null>(null)
  /** Give the keys back to the drawing, for example after a menu closed. */
  const focus = () => root.current?.focus({ preventScroll: true })

  const mine = (e: Event) => {
    const at = document.activeElement, inside = root.current?.contains(at)
    if (e.defaultPrevented || isTyping(at) || isTyping(e.target) || at?.closest('.ctxmenu')) return false
    return inside || (active && (!at || at === document.body) && !document.querySelector('.overlay'))
  }

  const took = (cut: boolean) => {
    const c = a.copy(cut && !a.readOnly)
    if (!c) return null
    held = c.text
    return c
  }
  const done = (cut: boolean, what: string) => {
    if (cut && !a.readOnly) a.remove()
    app.toast(`${cut && !a.readOnly ? 'Cut' : 'Copied'} ${what}.`, 'info')
  }

  // No list of dependencies on purpose: the listeners must see the drawing as it is now.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!mine(e)) return
      const mod = e.ctrlKey || e.metaKey, key = letterOf(e)
      if (!mod && isControl(document.activeElement)) return
      const run = (what: () => void, changes = true) => { e.preventDefault(); if (!changes || !a.readOnly) what() }
      if (a.more?.(e, key, mod)) e.preventDefault()
      else if (e.altKey) return
      else if (mod && key === 'z') run(e.shiftKey ? a.redo : a.undo)
      else if (mod && key === 'y') run(a.redo)
      else if (mod && key === 'd') run(a.duplicate)
      else if (mod && key === 'a') run(a.selectAll, false)
      else if (mod) return
      else if (e.key === 'Delete' || e.key === 'Backspace') run(a.remove)
      else if (e.key === 'Escape') run(a.clear, false)
      else if (e.key === 'F2') run(a.rename)
      else if (e.shiftKey && e.code === 'Digit1') run(a.fit, false)
      else if (ARROWS[e.key]) { const by = e.shiftKey ? FAR : 1, [x, y] = ARROWS[e.key]; run(() => a.nudge(x * by, y * by)) }
    }
    // Firefox sends these events to the page and not to the element with the focus, so listen on the window.
    const onClipboard = (e: ClipboardEvent) => {
      if (!e.clipboardData || !mine(e)) return
      if (e.type === 'paste') {
        const text = e.clipboardData.getData('text/plain')
        if (text.trim() && !a.readOnly) { e.preventDefault(); a.paste(text) }
        return
      }
      const c = took(e.type === 'cut')
      if (!c) return
      e.preventDefault()
      e.clipboardData.setData('text/plain', c.text)
      done(e.type === 'cut', c.what)
    }
    const kinds = ['copy', 'cut', 'paste'] as const
    window.addEventListener('keydown', onKey)
    for (const k of kinds) window.addEventListener(k, onClipboard)
    return () => { window.removeEventListener('keydown', onKey); for (const k of kinds) window.removeEventListener(k, onClipboard) }
  })

  const onContextMenu = (e: React.MouseEvent) => {
    const t = e.target as HTMLElement
    // The toolbar, the inspector and text fields keep the browser's menu. The keyboard's menu key arrives on the root.
    const byKey = t === root.current
    if ((!byKey && !t.closest('.canvas')) || isTyping(t)) return
    e.preventDefault()
    const box = root.current!.querySelector('.canvas')!.getBoundingClientRect()
    const next: Spot = {
      screen: byKey ? { x: box.left + box.width / 2, y: box.top + box.height / 2 } : { x: e.clientX, y: e.clientY },
      node: t.closest('.react-flow__node')?.getAttribute('data-id') ?? undefined,
      edge: t.closest('.react-flow__edge')?.getAttribute('data-id') ?? undefined,
      selection: !!t.closest('.react-flow__nodesselection'),
    }
    a.pick(next)
    setSpot(next)
  }

  /** Copy or cut from a menu. The browser may refuse; the text is then kept for "Paste" in the menu. */
  const toClipboard = async (cut: boolean) => {
    const c = took(cut)
    if (!c) return
    done(cut, c.what)
    try { await navigator.clipboard.writeText(c.text) } catch { app.toast('The browser did not allow the clipboard, so this can only be pasted from the right-click menu here.', 'info') }
  }
  const fromClipboard = async (at?: Point) => {
    let text = held
    try { text = (await navigator.clipboard.readText()) || held } catch { if (!held) { app.toast('The browser did not allow reading the clipboard. Press Ctrl+V instead.', 'info'); return } }
    if (text.trim()) latest.current.paste(text, at); else app.toast('The clipboard is empty.', 'info')
  }
  // Reading the clipboard can take a while (the browser may ask first), so paste into the drawing as it is by then.
  const latest = useRef(a)
  latest.current = a

  const items: Shared = {
    cut: { label: 'Cut', hint: 'Ctrl+X', icon: 'cut', disabled: a.readOnly, run: () => { void toClipboard(true) } },
    copy: { label: 'Copy', hint: 'Ctrl+C', icon: 'copy', run: () => { void toClipboard(false) } },
    paste: (at) => ({ label: 'Paste', hint: 'Ctrl+V', icon: 'paste', disabled: a.readOnly, run: () => { void fromClipboard(at) } }),
    duplicate: { label: 'Duplicate', hint: 'Ctrl+D', icon: 'duplicate', disabled: a.readOnly, run: a.duplicate },
    remove: { label: 'Delete', hint: 'Del', icon: 'trash', disabled: a.readOnly, run: a.remove },
    rename: { label: 'Rename', hint: 'F2', icon: 'pen', disabled: a.readOnly, run: a.rename },
    selectAll: { label: 'Select all', hint: 'Ctrl+A', icon: 'group', run: a.selectAll },
    fit: { label: 'Show everything', hint: 'Shift+1', icon: 'fit', run: a.fit },
  }
  return {
    onContextMenu,
    menu: spot && <ContextMenu key={`${spot.screen.x},${spot.screen.y}`} at={spot.screen} items={a.menu(spot, items)} onClose={() => { setSpot(null); focus() }} />,
  }
}
