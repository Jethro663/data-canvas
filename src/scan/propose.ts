/** Puts ticked rows of the scan into review and shows them there. Used by the Code scan tab and by the offer. */
import { api } from '../api'
import { REVIEW_PATH } from '../graphNav'
import type { AppCtx } from '../state'
import { buildDraft, type Found, type Row } from './scan.mjs'

/** True when the draft is waiting in Review. A refusal is shown to the person. */
export async function propose(app: AppCtx, ticked: Row[], found: Found): Promise<boolean> {
  try {
    const now = new Date(), today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
    const draft = buildDraft(ticked, found, { ids: new Set(app.byId.keys()), paths: new Set(app.entries.keys()) }, { today, home: app.status.workspace?.home })
    const drafted = ticked.some((r) => r.change === 'new')
    await api.propose({
      ...draft, agent: 'the code scan',
      title: drafted ? 'Draft from the code' : 'Bring the canvas up to date with the code',
      message: drafted ? 'Read from the code as text. Keep what is right and reject the rest; "Code scan: what to check" lists what the scan was not sure about.' : `${ticked.length} difference${ticked.length === 1 ? '' : 's'} between the code and the canvas.`,
      why: drafted ? 'The code was scanned to draw what it holds.' : 'The code had changed, and the canvas still said the old thing.',
    })
    app.openPath(REVIEW_PATH, { view: 'review' })
    return true
  } catch (e) { app.toast((e as Error).message, 'error'); return false }
}
