/**
 * Dialog that turns MySQL code into ERD tables (rules: editors/erdImport.mjs).
 *
 * The code is read again as you type, so the counts and the list of what will
 * be left out are there before anything is created. Used twice: with `titled`
 * for a new ERD (App.tsx), and with `existing` to add tables to an open one
 * (ErdEditor.tsx).
 */
import { useDeferredValue, useMemo, useState } from 'react'
import { mysqlToErd, type ErdImport } from '../editors/erdImport.mjs'

export const count = (n: number, what: string) => `${n} ${what}${n === 1 ? '' : 's'}`

type Props = {
  /** Ask for a title for the new ERD. */
  titled?: boolean
  /** Code to begin with, such as what was pasted onto the canvas. */
  start?: string
  /** Tables already in the open ERD. */
  existing?: NonNullable<Parameters<typeof mysqlToErd>[1]>['existing']
  onImport: (d: ErdImport, title: string) => void
  onClose: () => void
}

export function ImportSqlDialog({ titled, start = '', existing, onImport, onClose }: Props) {
  const [text, setText] = useState(start)
  // A chosen file is kept out of the text box: a dump with its rows can be far larger than a text box can handle.
  const [file, setFile] = useState('')
  const [title, setTitle] = useState('')
  const [error, setError] = useState('')
  const sql = useDeferredValue(text)
  const result = useMemo(() => (sql.trim() ? mysqlToErd(sql, { existing }) : null), [sql, existing])
  const tables = result?.entities.length ?? 0

  const choose = async (f?: File) => {
    if (!f) return
    try {
      setText(await f.text())
      setFile(f.name)
      setError('')
      if (!title) setTitle(f.name.replace(/\.[^.]*$/, ''))
    } catch (e) { setError(`Could not read ${f.name}: ${(e as Error).message}`) }
  }

  return (
    <div className="overlay" onMouseDown={(e) => { if (e.target === e.currentTarget && !text) onClose() }} onKeyDown={(e) => { if (e.key === 'Escape') onClose() }}>
      <form className="dialog import-sql" role="dialog" aria-label="Import MySQL code" style={{ width: 'min(720px, 94vw)' }}
        onSubmit={(e) => { e.preventDefault(); if (result && tables) onImport(result, title.trim() || 'Imported database') }}>
        <h2>{titled ? 'New ERD from MySQL code' : 'Add tables from MySQL code'}</h2>
        <p className="muted">Paste <code>CREATE TABLE</code> statements or choose a dump file. <code>mysqldump --no-data my_database</code> writes one. The code is only read, never run.</p>
        {titled && <><label htmlFor="import-title">Title</label><input id="import-title" className="input" value={title} placeholder="Imported database" onChange={(e) => setTitle(e.target.value)} /></>}
        <label htmlFor="import-code">MySQL code</label>
        <textarea id="import-code" className="input mono" autoFocus spellCheck={false} value={file ? '' : text}
          placeholder={file ? `Reading from ${file}. Paste here to use other code.` : 'CREATE TABLE users (\n  id bigint unsigned NOT NULL AUTO_INCREMENT PRIMARY KEY,\n  email varchar(255) NOT NULL UNIQUE\n);'}
          onChange={(e) => { setFile(''); setText(e.target.value) }} />
        <label htmlFor="import-file">Or a .sql file</label>
        <input id="import-file" type="file" accept=".sql,.txt,.ddl" onClick={(e) => { e.currentTarget.value = '' }} onChange={(e) => choose(e.target.files?.[0])} />
        <div aria-live="polite" style={{ marginTop: 10 }}>
          {error && <span className="sev-error">{error}</span>}
          {!error && result && (tables
            ? <strong>{count(tables, 'table')}, {count(result.relationships.length, 'relationship')}{result.messages.length > 0 && `, ${count(result.messages.length, 'note')}`}</strong>
            : <span className="sev-error">{result.messages.length ? 'Nothing to import.' : 'No CREATE TABLE found in this code.'}</span>)}
        </div>
        {!!result?.messages.length && <ul className="notes">{result.messages.map((m) => <li key={m}>{m}</li>)}</ul>}
        <div className="row">
          <button type="button" className="btn secondary" onClick={onClose}>Cancel</button>
          <button type="submit" className="btn" disabled={!tables || sql !== text}>{titled ? 'Create ERD' : 'Add to this ERD'}</button>
        </div>
      </form>
    </div>
  )
}
