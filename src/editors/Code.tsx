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
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { tags as t } from '@lezer/highlight'
import { indentWithTab } from '@codemirror/commands'

/** Text colours from the variables in index.css, so they follow the theme. `dark` only tells CodeMirror which of its own defaults fit. */
const colours = syntaxHighlighting(HighlightStyle.define([
  { tag: [t.heading, t.function(t.variableName)], color: 'var(--s-fn)', fontWeight: '600' },
  { tag: [t.keyword, t.bool, t.null, t.atom], color: 'var(--s-key)' },
  { tag: [t.string, t.monospace, t.regexp], color: 'var(--s-string)' },
  { tag: t.number, color: 'var(--s-num)' },
  { tag: [t.propertyName, t.tagName], color: 'var(--s-tag)' },
  { tag: [t.punctuation, t.operator, t.processingInstruction, t.contentSeparator], color: 'var(--s-op)' },
  { tag: [t.comment, t.quote], color: 'var(--s-comment)', fontStyle: 'italic' },
  { tag: [t.link, t.url], color: 'var(--link)' },
  { tag: t.strong, fontWeight: '700', color: 'var(--text-strong)' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: t.invalid, color: 'var(--err)' },
]))
const base = { '&': { color: 'var(--text)' }, '.cm-content': { caretColor: 'var(--accent)' }, '.cm-cursor': { borderLeft: '2px solid var(--accent)' }, '.cm-panels': { background: 'var(--side)', color: 'var(--text)' }, '.cm-tooltip': { background: 'var(--widget)', border: '1px solid var(--border)' }, '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground': { background: 'color-mix(in srgb, var(--accent) 28%, transparent)' } }
const LOOK = { dark: [EditorView.theme(base, { dark: true }), colours], light: [EditorView.theme(base), colours] }

export interface CodeHandle { view: EditorView | null }

export function Code({ value, onChange, language = 'text', theme, readOnly = false, resetKey, handle, onScrollLine }: {
  value: string
  onChange?: (v: string) => void
  language?: 'markdown' | 'json' | 'text'
  theme: 'dark' | 'light'
  readOnly?: boolean
  resetKey?: unknown
  handle?: CodeHandle
  onScrollLine?: (line: number) => void
}) {
  const host = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const themeComp = useRef(new Compartment())
  const cb = useRef({ onChange, onScrollLine })
  cb.current = { onChange, onScrollLine }

  // Create the editor once per resetKey.
  useEffect(() => {
    const lang = language === 'markdown' ? [markdown()] : language === 'json' ? [json()] : []
    const view = new EditorView({
      parent: host.current!,
      state: EditorState.create({
        doc: value,
        extensions: [
          basicSetup,
          keymap.of([indentWithTab]),
          EditorView.lineWrapping,
          ...lang,
          themeComp.current.of(LOOK[theme]),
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
    viewRef.current?.dispatch({ effects: themeComp.current.reconfigure(LOOK[theme]) })
  }, [theme])

  // A read-only viewer follows `value` directly.
  useEffect(() => {
    const v = viewRef.current
    if (v && readOnly && v.state.doc.toString() !== value) v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: value } })
  }, [value, readOnly])

  return <div className="cm-host" ref={host} />
}
