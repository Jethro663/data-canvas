/**
 * The code half of the Review tab: what changed in code files since the agent
 * started, next to the canvas change it belongs to (by its pins).
 *
 * These edits are already in the files, because agents edit code directly. So
 * there is no Keep or Reject here: a file either looks fine or needs work, and
 * "needs work" goes to the agent with the note. The app never undoes an edit,
 * because the person's own work can be in the same file.
 */
import { useMemo, useState } from 'react'
import type { CodeChange } from '../api'
import { useApp } from '../state'
import { Icon, fileIcon } from '../icons'
import { codeDiff } from '../lineDiff.mjs'

/** Files with more changed lines than this start closed. */
const LONG = 120

/** What the person said about a code file. `rev` is the version they saw: once the agent changes the file, the mark no longer counts. */
export interface CodeMark { rev: string | null; note: string }
export type CodeMarks = Record<string, CodeMark>
export const needsWork = (f: CodeChange, marks: CodeMarks) => !!marks[f.path] && marks[f.path].rev === f.rev

const WORD = { added: 'New', modified: 'Changed', deleted: 'Deleted', moved: 'Moved' }
const TAG = { added: 'added', modified: 'changed', deleted: 'removed', moved: 'moved' }
const HIDDEN = {
  secret: 'This file can hold passwords or keys, so its content is not shown.',
  binary: 'Not a text file.',
  large: 'Too large to show here.',
  many: 'Not shown: there is too much changed code for one page.',
}

interface Props { files: CodeChange[]; marks: CodeMarks; onMark: (path: string, mark: CodeMark | null) => void }

export function CodeRows({ files, marks, onMark }: Props) {
  return <div className="rv-rows">{files.map((f) => <CodeRow key={f.path} file={f} mark={marks[f.path]} onMark={onMark} />)}</div>
}

function CodeRow({ file, mark, onMark }: { file: CodeChange; mark?: CodeMark; onMark: Props['onMark'] }) {
  const app = useApp()
  const diff = useMemo(() => (file.hidden ? null : codeDiff(file.base, file.now)), [file.hidden, file.base, file.now])
  const [open, setOpen] = useState<boolean | null>(null) // null: not chosen yet
  const shown = open ?? (!file.early && !!diff && diff.added + diff.removed <= LONG)
  const bad = !!mark && mark.rev === file.rev
  const icon = fileIcon(file.path, 'file')
  return (
    <div className="rv-row rv-coderow" data-code={file.path}>
      <div className="rv-line">
        <span className={`rv-tag ${TAG[file.change]}`}>{WORD[file.change]}</span>
        <div className="grow">
          <button className="rv-toggle" aria-expanded={shown} disabled={!diff?.hunks.length} onClick={() => setOpen(!shown)}>
            <Icon name={shown ? 'chevronDown' : 'chevronRight'} size={16} />
            <span className="ficon" style={{ color: icon.color }}><Icon name={icon.name} size={16} /></span>
            <b>{file.path}</b>
            {diff && <span className="rv-count"><ins>+{diff.added}</ins> <del>−{diff.removed}</del></span>}
          </button>
          {file.from && <div className="muted small">Was {file.from}</div>}
          {file.hidden && <div className="muted small">{HIDDEN[file.hidden]}</div>}
          {file.mixed && <div className="muted small">You had changed this file before the agent started. Only what came after is shown.</div>}
          {mark && !bad && <div className="rv-warn"><Icon name="info" size={15} />Changed since you said it needs work{mark.note.trim() && `: “${mark.note.trim()}”`}</div>}
        </div>
        {app.entries.has(file.path) && <button className="btn secondary small" onClick={() => app.openPath(file.path)}>Open</button>}
        <div className="seg" role="group" aria-label={`Code: ${file.path}`}>
          <button className={bad ? '' : 'on'} aria-pressed={!bad} onClick={() => onMark(file.path, null)}>Looks fine</button>
          <button className={bad ? 'on' : ''} aria-pressed={bad} onClick={() => onMark(file.path, { rev: file.rev, note: mark?.note ?? '' })}>Needs work</button>
        </div>
      </div>
      {bad && <input className="input" aria-label={`What should change in ${file.path}?`} placeholder="What should change? The agent reads this." value={mark.note} onChange={(e) => onMark(file.path, { rev: file.rev, note: e.target.value })} />}
      {shown && diff && (
        <div className="rv-code" tabIndex={0} role="region" aria-label={`Changes in ${file.path}`}>
          <table><tbody>
            {diff.hunks.flatMap((h, i) => [
              ...(i ? [<tr key={`gap${i}`} className="gap"><td colSpan={4}>⋯</td></tr>] : []),
              ...h.map((d) => <tr key={`${d.a}/${d.b}`} className={d.t}><td className="n">{d.a}</td><td className="n">{d.b}</td><td className="m">{d.t === 'add' ? '+' : d.t === 'del' ? '−' : ''}</td><td className="s">{d.s}</td></tr>),
            ])}
          </tbody></table>
        </div>
      )}
    </div>
  )
}
