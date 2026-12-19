/**
 * CodeMirror 6 source editor used for Markdown source mode, JSON and any
 * other text file. The editor owns its text while mounted; the parent passes
 * `resetKey` to force-load a new `value` (e.g. after an outside change was
 * accepted) and receives every edit through `onChange`.
 */
import { useEffect, useRef } from 'react'
import { EditorView, basicSetup } from 'codemirror'
import { EditorState, Compartment } from '@codemirror/state'
import { keymap } from '@codemirror/view'
import { markdown } from '@codemirror/lang-markdown'
import { json } from '@codemirror/lang-json'
import { oneDark } from '@codemirror/theme-one-dark'
import { indentWithTab } from '@codemirror/commands'

export interface CodeHandle { view: EditorView | null }

export function Code({ value, onChange, language = 'text', theme, readOnly = false, resetKey, onSave, handle, onScrollLine }: {
  value: string
  onChange?: (v: string) => void
  language?: 'markdown' | 'json' | 'text'
  theme: 'dark' | 'light'
  readOnly?: boolean
  resetKey?: unknown
  onSave?: () => void
  handle?: CodeHandle
  onScrollLine?: (line: number) => void
}) {
  const host = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const themeComp = useRef(new Compartment())
  const cb = useRef({ onChange, onSave, onScrollLine })
  cb.current = { onChange, onSave, onScrollLine }

  // Create the editor once per resetKey.
  useEffect(() => {
    const lang = language === 'markdown' ? [markdown()] : language === 'json' ? [json()] : []
    const view = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: value,
        extensions: [
          basicSetup,
          keymap.of([indentWithTab, { key: 'Mod-s', preventDefault: true, run: () => { cb.current.onSave?.(); return true } }]),
          EditorView.lineWrapping,
          ...lang,
          themeComp.current.of(theme === 'dark' ? oneDark : []),
          EditorState.readOnly.of(readOnly),
          EditorView.updateListener.of((u) => { if (u.docChanged) cb.current.onChange?.(u.state.doc.toString()) }),
          EditorView.domEventHandlers({
            scroll: (_e, v) => {
              if (!cb.current.onScrollLine) return
              const block = v.lineBlockAtHeight(v.scrollDOM.scrollTop)
              cb.current.onScrollLine(v.state.doc.lineAt(block.from).number)
            },
          }),
        ],
      }),
    })
    viewRef.current = view
    if (handle) handle.view = view
    return () => { view.destroy(); viewRef.current = null }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetKey, language, readOnly])

  useEffect(() => {
    viewRef.current?.dispatch({ effects: themeComp.current.reconfigure(theme === 'dark' ? oneDark : []) })
  }, [theme])

  // A read-only viewer follows `value` directly.
  useEffect(() => {
    const v = viewRef.current
    if (v && readOnly && v.state.doc.toString() !== value) v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: value } })
  }, [value, readOnly])

  return <div className="cm-host" ref={host} />
}
