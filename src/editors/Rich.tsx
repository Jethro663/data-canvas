/**
 * Word-like editor for Markdown documents (Tiptap / ProseMirror).
 *
 * It edits only the document body; frontmatter is handled by the properties
 * bar so its keys and comments are never rewritten here. The Markdown file
 * stays the format on disk: the body is parsed into rich content on open and
 * serialised back to Markdown on every edit. Opening the editor does not
 * change the file; only an actual edit produces new Markdown.
 *
 * Because Markdown round-trips are not lossless for every construct (HTML
 * comments, raw HTML, unusual list markers), DocEditor checks `roundTrip`
 * before switching into this mode and warns when the file would change.
 *
 * Images: relative image paths are swapped for local-service URLs while
 * editing and swapped back on save; "Insert image" copies the picked file
 * into the workspace's assets/ folder.
 */
import { useEffect, useMemo, useRef } from 'react'
import { useEditor, EditorContent, type Editor as TEditor } from '@tiptap/react'
import { Editor } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { Markdown } from '@tiptap/markdown'
import { TableKit } from '@tiptap/extension-table'
import { TaskList } from '@tiptap/extension-task-list'
import { TaskItem } from '@tiptap/extension-task-item'
import Image from '@tiptap/extension-image'
import { Icon } from '../icons'
import { useApp } from '../state'
import { api, fileUrl } from '../api'
import { resolveRel } from '../markdown'

const extensions = () => [StarterKit.configure({ link: { openOnClick: false } }), TableKit.configure({ table: { resizable: false } }), TaskList, TaskItem.configure({ nested: true }), Image, Markdown]

/**
 * Undo serializer side effects J-D-C does not want: [[item-id]] mentions are
 * escaped to \[\[id\]\] by the Markdown serializer, and the file should end
 * with exactly one newline.
 */
export function cleanMarkdown(md: string) {
  return md.replace(/\\\[\\\[([\w:.-]+)\\\]\\\]/g, '[[$1]]').replace(/\n*$/, '\n')
}

/** What the body becomes after one Markdown -> rich -> Markdown pass. */
export function roundTrip(markdown: string): string {
  const editor = new Editor({ element: document.createElement('div'), extensions: extensions(), content: markdown, contentType: 'markdown' })
  try { return cleanMarkdown(editor.getMarkdown()) } finally { editor.destroy() }
}

/** Normalise for comparison: line endings and trailing whitespace/blank lines only. */
export const normalizeMd = (s: string) => s.replace(/\r\n/g, '\n').split('\n').map((l) => l.replace(/\s+$/, '')).join('\n').replace(/\n{3,}/g, '\n\n').trim()

function mapImages(body: string, docPath: string) {
  const urls = new Map<string, string>()
  const out = body.replace(/(!\[[^\]]*\]\()([^)\s]+)/g, (m, pre: string, src: string) => {
    if (/^[a-z]+:|^\/\//i.test(src)) return m
    const url = fileUrl(resolveRel(docPath, src))
    urls.set(url, src)
    return pre + url
  })
  return { out, urls }
}

export function Rich({ body, docPath, resetKey, onChange, onSave, toast }: { body: string; docPath: string; resetKey: unknown; onChange: (md: string) => void; onSave: () => void; toast: (t: string, k?: 'error' | 'info') => void }) {
  const urlsRef = useRef(new Map<string, string>())
  const cb = useRef({ onChange, onSave })
  cb.current = { onChange, onSave }
  const initial = useMemo(() => { const m = mapImages(body, docPath); urlsRef.current = m.urls; return m.out }, [resetKey]) // eslint-disable-line react-hooks/exhaustive-deps

  const editor = useEditor({
    extensions: extensions(),
    content: initial,
    contentType: 'markdown',
    editorProps: { handleKeyDown: (_v, e) => { if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); cb.current.onSave(); return true } return false } },
    onUpdate: ({ editor }) => {
      let md = cleanMarkdown(editor.getMarkdown())
      for (const [url, src] of urlsRef.current) md = md.split(url).join(src)
      cb.current.onChange(md)
    },
  }, [resetKey])

  useEffect(() => () => { editor?.destroy() }, [editor])
  if (!editor) return null
  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
      <RichToolbar editor={editor} docPath={docPath} urls={urlsRef.current} toast={toast} />
      <div className="rich-wrap" onClick={(e) => { if (e.target === e.currentTarget) editor.commands.focus('end') }}>
        <div className="rich-page"><EditorContent editor={editor} /></div>
      </div>
    </div>
  )
}

function RichToolbar({ editor, docPath, urls, toast }: { editor: TEditor; docPath: string; urls: Map<string, string>; toast: (t: string, k?: 'error' | 'info') => void }) {
  const fileInput = useRef<HTMLInputElement>(null)
  const { ask } = useApp()
  const c = () => editor.chain().focus()
  const B = ({ icon, on, run, title, disabled }: { icon: string; on?: boolean; run: () => void; title: string; disabled?: boolean }) => (
    <button className={`tb${on ? ' on' : ''}`} title={title} aria-label={title} aria-pressed={on} disabled={disabled} onMouseDown={(e) => e.preventDefault()} onClick={run}><Icon name={icon} /></button>
  )
  const level = [1, 2, 3, 4].find((l) => editor.isActive('heading', { level: l }))
  const inTable = editor.isActive('table')

  async function insertImage(file: File) {
    const base64 = await new Promise<string>((res) => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.readAsDataURL(file) })
    const name = file.name.replace(/[^\w.-]+/g, '-')
    const target = `assets/${Date.now().toString(36)}-${name}`
    try {
      await api.writeBinary(target, base64)
      const depth = docPath.split('/').length - 1
      const rel = `${'../'.repeat(depth)}${target}`
      const url = fileUrl(target)
      urls.set(url, rel)
      c().setImage({ src: url, alt: file.name }).run()
    } catch (e) { toast(`Could not add image: ${(e as Error).message}`, 'error') }
  }

  return (
    <div className="toolbar" role="toolbar" aria-label="Formatting">
      <B icon="undo" title="Undo (Ctrl+Z)" run={() => c().undo().run()} disabled={!editor.can().undo()} />
      <B icon="redo" title="Redo (Ctrl+Y)" run={() => c().redo().run()} disabled={!editor.can().redo()} />
      <span className="sep" />
      <select aria-label="Paragraph style" value={level ?? 0} onChange={(e) => { const v = Number(e.target.value); if (v) c().setHeading({ level: v as 1 | 2 | 3 | 4 }).run(); else c().setParagraph().run() }}>
        <option value={0}>Normal text</option><option value={1}>Heading 1</option><option value={2}>Heading 2</option><option value={3}>Heading 3</option><option value={4}>Heading 4</option>
      </select>
      <span className="sep" />
      <B icon="bold" title="Bold (Ctrl+B)" on={editor.isActive('bold')} run={() => c().toggleBold().run()} />
      <B icon="italic" title="Italic (Ctrl+I)" on={editor.isActive('italic')} run={() => c().toggleItalic().run()} />
      <B icon="strike" title="Strikethrough" on={editor.isActive('strike')} run={() => c().toggleStrike().run()} />
      <B icon="inlineCode" title="Inline code" on={editor.isActive('code')} run={() => c().toggleCode().run()} />
      <B icon="link" title="Link" on={editor.isActive('link')} run={async () => {
        // The app's own dialog: window.prompt does not work in every desktop window.
        const prev = editor.getAttributes('link').href as string | undefined
        const href = await ask({ title: prev ? 'Change link' : 'Add link', message: 'URL or relative path to a workspace file', input: true, value: prev, ok: 'Apply', alt: prev ? 'Remove link' : undefined })
        if (href === null) return
        if (prev && href === 'alt') c().extendMarkRange('link').unsetLink().run(); else c().extendMarkRange('link').setLink({ href }).run()
      }} />
      <span className="sep" />
      <B icon="list" title="Bulleted list" on={editor.isActive('bulletList')} run={() => c().toggleBulletList().run()} />
      <B icon="olist" title="Numbered list" on={editor.isActive('orderedList')} run={() => c().toggleOrderedList().run()} />
      <B icon="task" title="Checklist" on={editor.isActive('taskList')} run={() => c().toggleTaskList().run()} />
      <B icon="quote" title="Quote" on={editor.isActive('blockquote')} run={() => c().toggleBlockquote().run()} />
      <B icon="codeBlock" title="Code block" on={editor.isActive('codeBlock')} run={() => c().toggleCodeBlock().run()} />
      <B icon="hr" title="Divider" run={() => c().setHorizontalRule().run()} />
      <span className="sep" />
      <B icon="table" title="Insert table" run={() => c().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run()} />
      {inTable && <>
        <button className="tb" onMouseDown={(e) => e.preventDefault()} onClick={() => c().addRowAfter().run()}>+ Row</button>
        <button className="tb" onMouseDown={(e) => e.preventDefault()} onClick={() => c().addColumnAfter().run()}>+ Col</button>
        <button className="tb" onMouseDown={(e) => e.preventDefault()} onClick={() => c().deleteRow().run()}>− Row</button>
        <button className="tb" onMouseDown={(e) => e.preventDefault()} onClick={() => c().deleteColumn().run()}>− Col</button>
        <button className="tb" onMouseDown={(e) => e.preventDefault()} onClick={() => c().deleteTable().run()}>Delete table</button>
      </>}
      <B icon="image" title="Insert image (copied into assets/)" run={() => fileInput.current?.click()} />
      <input ref={fileInput} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) insertImage(f) }} />
    </div>
  )
}
