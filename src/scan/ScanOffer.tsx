/**
 * The line that appears when a folder with code is opened and the canvas has
 * no board or no ERD yet: what the scan found, and one button to draft it.
 * Without it people look for an ERD that nobody has drawn.
 *
 * When it shows is decided in useScan.ts (`offer`). It writes nothing: the
 * draft goes to Review. "Not now" is remembered for the folder.
 */
import { useState } from 'react'
import { SCAN_PATH } from '../graphNav'
import { Icon } from '../icons'
import { useApp } from '../state'
import { propose } from './propose'

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`

export function ScanOffer() {
  const app = useApp()
  const { offer, result, dismissOffer } = app.scan
  const [sending, setSending] = useState(false)
  if (!offer) return null
  const look = () => app.openPath(SCAN_PATH, { view: 'scan' })
  const found = offer.length ? result?.found : null
  const has = (area: string) => offer.some((r) => r.area === area)
  const got = found ? [has('erd') && plural(found.tables.length, 'table'), has('api') && plural(found.routes.length, 'API route'), has('board') && plural(found.parts.length, 'part')].filter(Boolean) : []
  const draw = async () => {
    setSending(true)
    if (await propose(app, offer, found!)) dismissOffer()
    setSending(false)
  }
  return (
    <div className="banner info" role="region" aria-label="Draft from the code">
      <Icon name="code" size={18} />
      <span className="grow">{found
        ? <><b>This folder has code that is not drawn yet.</b> The scan found {got.length > 1 ? `${got.slice(0, -1).join(', ')} and ${got[got.length - 1]}` : got[0]}. You review the draft before anything is added.</>
        : <><b>This folder has a lot of files.</b> Scan its code to draft a board, an ERD and a list of API routes.</>}</span>
      {found
        ? <><button className="btn small" disabled={sending} onClick={draw}>Review the draft</button><button className="btn secondary small" onClick={look}>See what it found</button></>
        : <button className="btn small" onClick={look}>Scan the code</button>}
      <button className="btn secondary small" title="You can still scan from the Code panel" onClick={dismissOffer}>Not now</button>
    </div>
  )
}
