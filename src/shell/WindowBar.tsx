/**
 * The title bar, which is also the window's own in the desktop app: drag it to
 * move the window, double-click it to maximize, and on Linux and Windows press
 * minimize, maximize and close at its right end. macOS keeps its round buttons.
 *
 * The window's program (desktop/app/src/main.rs) sets `window.jdcWindow` to the
 * system's name. In a browser that is missing, and this is a plain header.
 */
import { useEffect, useState, type MouseEvent, type ReactNode } from 'react'
import { api, onEvent } from '../api'

const system = (window as { jdcWindow?: 'linux' | 'win32' | 'darwin' }).jdcWindow
const root = document.documentElement
/** How far the mouse moves before it is a drag, in pixels, so that a click or double-click stays one. */
const DRAG_FROM = 3

const tellWindow = (what: 'close' | 'minimize' | 'maximize' | 'drag' | 'tell') => { api.window({ do: what }).catch(() => {}) }

if (system) {
  root.dataset.window = system
  root.style.setProperty('--zoom', localStorage.getItem('jdc:zoom') || '1')
  // Grey while another window is in front, like every title bar.
  window.addEventListener('blur', () => { root.dataset.active = 'no' })
  window.addEventListener('focus', () => { delete root.dataset.active })
}

/** Only the bar itself moves the window, not what can be pressed in it. */
const onBar = (e: MouseEvent) => e.button === 0 && !(e.target as HTMLElement).closest('button, a, input')

function startDrag(e: MouseEvent) {
  if (!onBar(e)) return
  const { screenX, screenY } = e
  const stop = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', stop) }
  const move = (m: globalThis.MouseEvent) => {
    if (!(m.buttons & 1)) return stop()
    if (Math.hypot(m.screenX - screenX, m.screenY - screenY) < DRAG_FROM) return
    stop() // the system has the mouse from here, and this page never hears that it is up
    tellWindow('drag')
  }
  window.addEventListener('mousemove', move)
  window.addEventListener('mouseup', stop)
}

export function WindowBar({ children }: { children: ReactNode }) {
  if (!system) return <header className="titlebar">{children}</header>
  return <header className="titlebar" onMouseDown={startDrag} onDoubleClick={(e) => { if (onBar(e)) tellWindow('maximize') }}>{children}</header>
}

/** Minimize, maximize and close, for the systems where the page draws them. */
export function WindowButtons() {
  const [maximized, setMaximized] = useState(false)
  useEffect(() => {
    if (!system) return
    const off = onEvent((e) => {
      // The event stream opens after this first asks, so ask again once it is there.
      if (e.type === 'hello') tellWindow('tell')
      if (e.type !== 'window') return
      setMaximized(e.maximized === true)
      if (e.fullscreen) root.dataset.full = 'screen'
      else if (e.maximized) root.dataset.full = 'maximized'
      else delete root.dataset.full
    })
    tellWindow('tell')
    return off
  }, [])
  if (!system || system === 'darwin') return null
  const button = (what: 'minimize' | 'maximize' | 'close', label: string, shape: string) => (
    <button className={what === 'close' ? 'shut' : ''} title={label} aria-label={`${label} window`} onClick={() => tellWindow(what)}><svg viewBox="0 0 10 10" aria-hidden="true"><path d={shape} /></svg></button>
  )
  return (
    <div className="winbtns"><div>
      {button('minimize', 'Minimize', 'M0 5.5h10')}
      {maximized ? button('maximize', 'Restore', 'M.5 2.5h7v7h-7zM2.5 2.5v-2h7v7h-2') : button('maximize', 'Maximize', 'M.5 .5h9v9h-9z')}
      {button('close', 'Close', 'M.5 .5l9 9M9.5 .5l-9 9')}
    </div></div>
  )
}
