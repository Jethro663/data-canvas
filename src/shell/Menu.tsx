/**
 * Pop-up menus: ContextMenu (right click, the "more" button, breadcrumbs) and
 * MenuBar (File, New, View in the title bar). Both take the same items and work
 * with the mouse or with the arrow keys, Enter and Escape.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Icon } from '../icons'

export type MenuItem = { label: string; run: () => void; hint?: string; icon?: string; color?: string } | 'sep'

/** `onSide` hears the left and right arrow, for a menu that has neighbours. */
export function ContextMenu({ at, items, onClose, onSide }: { at: { x: number; y: number }; items: MenuItem[]; onClose: () => void; onSide?: (step: number) => void }) {
  const ref = useRef<HTMLDivElement>(null)
  const [before] = useState(() => document.activeElement as HTMLElement | null)
  const [pos, setPos] = useState({ left: at.x, top: at.y })
  // Keep the whole menu in the window, and start on the first item.
  useLayoutEffect(() => {
    const el = ref.current!
    setPos({ left: Math.max(6, Math.min(at.x, window.innerWidth - el.offsetWidth - 6)), top: Math.max(6, Math.min(at.y, window.innerHeight - el.offsetHeight - 6)) })
    el.querySelector('button')?.focus({ preventScroll: true })
  }, [at.x, at.y, items.length])
  useEffect(() => {
    // The menu bar's own buttons open and close by themselves.
    const close = (e: MouseEvent) => { const t = e.target as HTMLElement; if (!ref.current?.contains(t) && !t.closest?.('.menu [aria-expanded=true]')) onClose() }
    const t = setTimeout(() => window.addEventListener('mousedown', close, true), 0)
    return () => { clearTimeout(t); window.removeEventListener('mousedown', close, true) }
  }, [onClose])
  const onKey = (e: React.KeyboardEvent) => {
    const all = [...ref.current!.querySelectorAll('button')]
    const i = all.indexOf(document.activeElement as HTMLButtonElement)
    const go = { ArrowDown: (i + 1) % all.length, ArrowUp: (i - 1 + all.length) % all.length, Home: 0, End: all.length - 1 }[e.key]
    if (go !== undefined) all[go]?.focus()
    else if (e.key === 'Escape') { onClose(); before?.focus() }
    else if (e.key === 'Tab') onClose()
    else if (onSide && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) onSide(e.key === 'ArrowLeft' ? -1 : 1)
    else return
    if (e.key !== 'Tab') e.preventDefault()
    e.stopPropagation()
  }
  return (
    <div className="ctxmenu" ref={ref} style={{ ...pos, maxHeight: 'calc(100vh - 12px)' }} role="menu" onKeyDown={onKey} onContextMenu={(e) => e.preventDefault()}>
      {items.map((it, i) => (it === 'sep' ? <hr key={i} /> : (
        <button key={i} role="menuitem" onMouseEnter={(e) => e.currentTarget.focus({ preventScroll: true })} onClick={(e) => { e.stopPropagation(); onClose(); it.run() }}>
          <span className="mi" style={{ color: it.color }}>{it.icon && <Icon name={it.icon} />}</span><span className="ml">{it.label}</span>{it.hint && <span className="mh" aria-hidden="true">{it.hint}</span>}
        </button>
      )))}
    </div>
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
