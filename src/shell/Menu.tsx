/**
 * Pop-up menus: ContextMenu (right click, the "more" button, breadcrumbs) and
 * MenuBar (File, New, View in the title bar). Both take the same items and work
 * with the mouse or with the arrow keys, Enter and Escape. An item with its own
 * `items` opens a second menu beside it: point at it, press it, or use the
 * right arrow (the left arrow goes back).
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Icon } from '../icons'

type Look = { label: string; hint?: string; icon?: string; color?: string; disabled?: boolean }
export type MenuItem = (Look & { run: () => void }) | (Look & { items: MenuItem[] }) | 'sep'

/** How long the mouse rests on an item before its second menu opens or closes, so a diagonal move does not lose it. */
const REST = 160

/**
 * `onSide` hears the left and right arrow, for a menu that has neighbours.
 * The rest is for a second menu, which this component opens itself: `beside` is the
 * left edge of the first menu (used when there is no room on the right), `quiet` leaves the focus where it
 * is, `onBack` goes back to the first menu and `onEnter` says that the mouse arrived.
 */
export function ContextMenu({ at, items, onClose, onSide, beside, quiet, onBack, onEnter }: { at: { x: number; y: number }; items: MenuItem[]; onClose: () => void; onSide?: (step: number) => void; beside?: number; quiet?: boolean; onBack?: () => void; onEnter?: () => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [before] = useState(() => document.activeElement as HTMLElement | null)
  const [pos, setPos] = useState({ left: at.x, top: at.y })
  const [sub, setSub] = useState<{ i: number; at: { x: number; y: number }; beside: number; quiet: boolean } | null>(null)
  const rest = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(rest.current), [])
  const openSub = (i: number, el: HTMLElement, quiet: boolean) => {
    clearTimeout(rest.current)
    const b = el.getBoundingClientRect(), m = ref.current!.getBoundingClientRect()
    setSub({ i, at: { x: m.right - 3, y: b.top - 5 }, beside: m.left + 3, quiet })
  }
  // Keep the whole menu in the window, and start on the first item.
  useLayoutEffect(() => {
    const el = ref.current!
    const left = beside !== undefined && at.x + el.offsetWidth > window.innerWidth - 6 ? beside - el.offsetWidth : at.x
    setPos({ left: Math.max(6, Math.min(left, window.innerWidth - el.offsetWidth - 6)), top: Math.max(6, Math.min(at.y, window.innerHeight - el.offsetHeight - 6)) })
    if (!quiet) el.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true })
  }, [at.x, at.y, items.length, beside, quiet])
  useEffect(() => {
    // The menu bar's own buttons open and close by themselves.
    const close = (e: MouseEvent) => { const t = e.target as HTMLElement; if (!t.closest?.('.ctxmenu') && !t.closest?.('.menu [aria-expanded=true]')) onClose() }
    const t = setTimeout(() => window.addEventListener('mousedown', close, true), 0)
    return () => { clearTimeout(t); window.removeEventListener('mousedown', close, true) }
  }, [onClose])
  const onKey = (e: React.KeyboardEvent) => {
    const all = [...ref.current!.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')]
    const i = all.indexOf(document.activeElement as HTMLButtonElement)
    const go = { ArrowDown: (i + 1) % all.length, ArrowUp: (i - 1 + all.length) % all.length, Home: 0, End: all.length - 1 }[e.key]
    if (go !== undefined) all[go]?.focus()
    else if (e.key === 'ArrowRight' && all[i]?.getAttribute('aria-haspopup')) openSub(Number(all[i].dataset.i), all[i], false)
    else if (onBack && (e.key === 'ArrowLeft' || e.key === 'Escape')) onBack()
    else if (e.key === 'Escape') { onClose(); before?.focus() }
    else if (e.key === 'Tab') onClose()
    else if (onSide && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) onSide(e.key === 'ArrowLeft' ? -1 : 1)
    else return
    if (e.key !== 'Tab') e.preventDefault()
    e.stopPropagation()
  }
  const open = sub && items[sub.i]
  return (
    <>
      <div className="ctxmenu" ref={ref} style={{ ...pos, maxHeight: 'calc(100vh - 12px)' }} role="menu" onKeyDown={onKey} onContextMenu={(e) => e.preventDefault()} onMouseEnter={onEnter}>
        {items.map((it, i) => {
          if (it === 'sep') return <hr key={i} />
          const more = 'items' in it
          return (
            <button key={i} data-i={i} role="menuitem" disabled={it.disabled} aria-haspopup={more ? 'menu' : undefined} aria-expanded={more ? sub?.i === i : undefined}
              onMouseEnter={(e) => {
                const el = e.currentTarget
                el.focus({ preventScroll: true })
                clearTimeout(rest.current)
                if (more ? sub?.i !== i : sub) rest.current = setTimeout(() => (more ? openSub(i, el, true) : setSub(null)), REST)
              }}
              onClick={(e) => { e.stopPropagation(); if ('items' in it) openSub(i, e.currentTarget, false); else { onClose(); it.run() } }}>
              <span className="mi" style={{ color: it.color }}>{it.icon && <Icon name={it.icon} />}</span><span className="ml">{it.label}</span>
              {more ? <span className="mh"><Icon name="chevronRight" /></span> : it.hint && <span className="mh" aria-hidden="true">{it.hint}</span>}
            </button>
          )
        })}
      </div>
      {open && open !== 'sep' && 'items' in open && (
        <ContextMenu key={sub.i} at={sub.at} beside={sub.beside} quiet={sub.quiet} items={open.items} onClose={onClose} onEnter={() => clearTimeout(rest.current)}
          onBack={() => { setSub(null); ref.current?.querySelector<HTMLElement>(`[data-i="${sub.i}"]`)?.focus() }} />
      )}
    </>
  )
}

export function MenuBar({ menus }: { menus: { label: string; items: MenuItem[] }[] }) {
  const [open, setOpen] = useState<{ i: number; at: { x: number; y: number } } | null>(null)
  const bar = useRef<HTMLElement>(null)
  const show = (i: number) => { const r = bar.current!.querySelectorAll('.menu > button')[i].getBoundingClientRect(); setOpen({ i, at: { x: r.left, y: r.bottom + 3 } }) }
  return (
    <>
      <nav className="menu" aria-label="Menu" ref={(el) => { bar.current = el?.parentElement ?? null }}>
        {menus.map((m, i) => (
          <button key={m.label} aria-haspopup="menu" aria-expanded={open?.i === i} onClick={() => (open?.i === i ? setOpen(null) : show(i))} onMouseEnter={() => open && open.i !== i && show(i)}>{m.label}</button>
        ))}
      </nav>
      {open && menus[open.i] && <ContextMenu key={open.i} at={open.at} items={menus[open.i].items} onClose={() => setOpen(null)} onSide={(d) => show((open.i + d + menus.length) % menus.length)} />}
    </>
  )
}
