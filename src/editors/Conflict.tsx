/**
 * Shown when a file changed on disk (agent, CLI, another editor) while this
 * tab has unsaved edits. The person chooses: load the disk version (their
 * edits are dropped) or keep theirs (the next save overwrites the disk
 * version, which stays recoverable in History). "Compare" shows a line diff.
 */
import { useState } from 'react'
import { lineDiff } from '../lineDiff.mjs'

export function ConflictBanner({ mine, theirs, onTheirs, onMine }: { mine: string; theirs: string; onTheirs: () => void; onMine: () => void }) {
  const [compare, setCompare] = useState(false)
  return (
    <>
      <div className="banner warn" role="alert">
        <span className="grow"><b>This file changed outside the editor</b> while you had unsaved edits (for example, an agent updated it).</span>
        <button className="btn secondary small" onClick={() => setCompare((c) => !c)}>{compare ? 'Hide comparison' : 'Compare'}</button>
        <button className="btn secondary small" onClick={onTheirs}>Load their version</button>
        <button className="btn small" onClick={onMine}>Keep mine</button>
      </div>
      {compare && (
        <div className="conflict" style={{ maxHeight: '45%' }}>
          <div>
            <h5>Changes from yours to theirs <span className="muted">red = only in yours, green = only on disk</span></h5>
            <pre className="diff">{lineDiff(mine, theirs).map((d, i) => <span key={i} className={d.t === 'same' ? undefined : d.t}>{d.t === 'add' ? '+ ' : d.t === 'del' ? '- ' : '  '}{d.s}{'\n'}</span>)}</pre>
          </div>
        </div>
      )}
    </>
  )
}

/** Instead of an editor: such a file comes without its text, so an editor would show it empty and save it empty. */
export function CannotEdit({ size }: { size: number }) {
  return <div className="empty">This file is not UTF-8 text or is too large to edit here ({Math.ceil(size / 1024)} KB).</div>
}

export function DeletedBanner({ onRecreate }: { onRecreate?: () => void }) {
  return (
    <div className="banner err" role="alert">
      <span className="grow">This file was deleted or moved outside the editor. It may be in the Trash panel.</span>
      {onRecreate && <button className="btn small" onClick={onRecreate}>Save my copy again</button>}
    </div>
  )
}
