/**
 * Markdown to HTML for the reader/preview.
 *
 * - Raw HTML in documents is shown as text, not executed (html: false), because
 *   agents and imported files can write anything into the folder.
 * - Relative image paths are resolved against the document's folder and
 *   loaded through the local service.
 * - Relative links to other workspace files and [[item-id]] mentions get a
 *   data-path / data-id attribute so the preview can open them in a tab.
 * - Headings get stable ids for the outline and #anchor links.
 * - GitHub-style task list items ("- [ ]", "- [x]") render as checkboxes.
 */
import MarkdownIt from 'markdown-it'
import { fileUrl } from './api'

const md = new MarkdownIt({ html: false, linkify: true, typographer: false })

export function slug(text: string) {
  return text.toLowerCase().trim().replace(/[^\w\s-]/g, '').replace(/\s+/g, '-')
}

export function resolveRel(fromPath: string, target: string) {
  const parts = fromPath.split('/').slice(0, -1)
  for (const seg of decodeURIComponent(target).split('/')) {
    if (seg === '..') parts.pop()
    else if (seg && seg !== '.') parts.push(seg)
  }
  return parts.join('/')
}

/** The address of the workspace file `to`, as written in the document `from`. */
export function relativeLink(from: string, to: string) {
  const dir = from.split('/').slice(0, -1), parts = to.split('/')
  let same = 0
  while (same < dir.length && same < parts.length - 1 && dir[same] === parts[same]) same++
  return [...dir.slice(same).map(() => '..'), ...parts.slice(same).map((p) => encodeURIComponent(p).replace(/[()]/g, (c) => (c === '(' ? '%28' : '%29')))].join('/')
}

export interface Heading { level: number; text: string; id: string; line: number }

export function renderMarkdown(body: string, docPath: string, known: (path: string) => boolean, idTitle: (id: string) => string | null): { html: string; headings: Heading[] } {
  const env = {}
  const tokens = md.parse(body, env)
  const headings: Heading[] = []
  const used = new Map<string, number>()
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    if (t.type === 'heading_open') {
      const text = tokens[i + 1]?.content ?? ''
      let id = slug(text) || 'section'
      const n = used.get(id) ?? 0
      used.set(id, n + 1)
      if (n) id = `${id}-${n}`
      t.attrSet('id', id)
      t.attrSet('data-line', String(t.map?.[0] ?? 0))
      headings.push({ level: Number(t.tag.slice(1)), text, id, line: (t.map?.[0] ?? 0) + 1 })
    }
    if ((t.type === 'paragraph_open' || t.type === 'bullet_list_open' || t.type === 'table_open' || t.type === 'fence' || t.type === 'blockquote_open') && t.map) t.attrSet('data-line', String(t.map[0]))
    if (t.type === 'inline' && t.children) {
      // task list checkboxes
      const prev = tokens[i - 2]
      if (prev?.type === 'list_item_open' && /^\[[ xX]\]\s/.test(t.content)) {
        const checked = /^\[[xX]\]/.test(t.content)
        prev.attrJoin('class', 'task')
        const first = t.children[0]
        if (first?.type === 'text') first.content = first.content.replace(/^\[[ xX]\]\s/, '')
        const box = new (t.constructor as any)('html_inline', '', 0)
        box.content = `<input type="checkbox" disabled ${checked ? 'checked' : ''}>`
        t.children.unshift(box)
      }
      for (const c of t.children) {
        if (c.type === 'image') {
          const src = String(c.attrGet('src') || '')
          if (src && !/^[a-z]+:|^\/\//i.test(src)) c.attrSet('src', fileUrl(resolveRel(docPath, src)))
        }
        if (c.type === 'link_open') {
          const href = String(c.attrGet('href') || '')
          if (href && !/^[a-z]+:|^\/\/|^#/i.test(href)) {
            const [p, anchor] = href.split('#')
            const target = resolveRel(docPath, p)
            c.attrSet('data-path', target)
            if (anchor) c.attrSet('data-anchor', anchor)
            if (!known(target)) c.attrJoin('class', 'broken')
          } else if (/^https?:/i.test(href)) {
            c.attrSet('target', '_blank')
            c.attrSet('rel', 'noreferrer noopener')
          }
        }
        if (c.type === 'text' && /\[\[[\w:.-]+\]\]/.test(c.content)) {
          // [[id]] mentions become links; split the text token into html.
          const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
          c.type = 'html_inline'
          c.content = esc(c.content).replace(/\[\[([\w:.-]+)\]\]/g, (_m, id: string) => {
            const title = idTitle(id)
            return `<a href="#" class="item-ref${title ? '' : ' broken'}" data-id="${id}">${esc(title ?? id)}</a>`
          })
        }
      }
    }
  }
  return { html: md.renderer.render(tokens, md.options, env), headings }
}
