/**
 * Project export: collects the open workspace through the API and returns it
 * as one HTML file (built by page.mjs). It runs in the UI, not in the service,
 * so the desktop app and the Node version share one implementation.
 *
 * What goes in: every document, board and ERD, the images documents show, the
 * links between items, the graph and the traceability report.
 * What stays out, because the file is meant for other people:
 *   - AGENTS.md and CLAUDE.md: instructions for coding agents, and AGENTS.md
 *     names folders on this computer;
 *   - other files (code, data), history and trash;
 *   - the workspace's own location, and the access token in image addresses.
 * Images from the web become links, so opening the file contacts nobody.
 */
import { api, fileUrl, type Entry, type ItemDetail } from '../api'
import { layoutGraph } from '../graphLayout'
import { renderMarkdown } from '../markdown'
import { erdToMysql } from '../../server/erd-sql.mjs'
import { esc } from './diagrams.mjs'
import { addressesFor, buildPage, type ExportItem } from './page.mjs'

/** Items read at the same time. More is not faster: the service reads from one disk. */
const PARALLEL = 8
const FOR_AGENTS = /(^|\/)(agents|claude)(\.local)?\.md$/i

export async function exportProject(name: string): Promise<{ fileName: string; html: string; items: number }> {
  const [tree, fullGraph, trace] = await Promise.all([api.tree(), api.graph(), api.traceability()])
  const entries = tree.files.filter((f) => ['doc', 'board', 'erd'].includes(f.type) && !FOR_AGENTS.test(f.path))
  const addresses = addressesFor(entries.map((e) => e.path))
  const byId = new Map(entries.filter((e) => e.id).map((e) => [e.id!, e]))

  const images = new Map<string, Promise<string | null>>()
  const image = (path: string) => { if (!images.has(path)) images.set(path, imageData(path)); return images.get(path)! }
  const items: ExportItem[] = []
  const queue = [...entries]
  await Promise.all(Array.from({ length: PARALLEL }, async () => {
    for (let e = queue.shift(); e; e = queue.shift()) items.push(await toItem(e, await api.item(e.path), addresses, byId, image))
  }))

  // Leave the agents' files out of the graph too, with whatever only they pointed to.
  const hidden = new Set(fullGraph.nodes.filter((n) => n.path && !addresses.has(n.path)).map((n) => n.key))
  const edges = fullGraph.edges.filter((e) => !hidden.has(e.from) && !hidden.has(e.to))
  const linked = new Set(edges.flatMap((e) => [e.from, e.to]))
  const nodes = fullGraph.nodes.filter((n) => !hidden.has(n.key) && (!n.missing || linked.has(n.key)))
  const graph = { nodes, edges }
  const gaps = trace.gaps.filter((g) => !g.item.path || addresses.has(g.item.path))

  const html = buildPage({
    name, items, graph,
    date: new Date().toLocaleDateString(undefined, { dateStyle: 'long' }),
    nonce: Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join(''),
    positions: layoutGraph(nodes.map((n) => n.key), edges.map((e) => [e.from, e.to])),
    trace: trace.requirements.length ? { ...trace, gaps, summary: { ...trace.summary, gaps: gaps.length } } : null,
  })
  // Characters Windows refuses in file names, and dots or spaces at the end.
  const safe = name.replace(/[\\/:*?"<>|\p{Cc}]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 100).replace(/[. ]+$/, '')
  return { fileName: `${safe || 'project'}.html`, html, items: items.length }
}

async function toItem(e: Entry, detail: ItemDetail, addresses: Map<string, string>, byId: Map<string, Entry>, image: (path: string) => Promise<string | null>): Promise<ExportItem> {
  const item: ExportItem = { address: addresses.get(e.path)!, id: e.id, path: e.path, type: e.type, kind: e.kind, title: e.title, status: e.status, tags: e.tags.map(String), errors: detail.errors }
  if (detail.binary) return { ...item, raw: '', errors: ['it is too large to show here'] }
  if (e.type === 'doc') return { ...item, html: await documentHtml(detail.body ?? '', e, item.address, addresses, byId, image) }
  if (detail.errors.length || !detail.data) return { ...item, raw: detail.content ?? '', errors: detail.errors.length ? detail.errors : ['it is empty'] }
  return { ...item, data: detail.data, ...(e.type === 'erd' ? { sql: erdToMysql(detail.data, e.path) } : {}) }
}

/** A document as in Read mode, with links and images that work inside the exported file. */
async function documentHtml(body: string, { path, title }: Entry, address: string, addresses: Map<string, string>, byId: Map<string, Entry>, image: (path: string) => Promise<string | null>) {
  let html: string
  // A link with a broken %-code cannot be decoded; show such a document as plain text.
  try { html = renderMarkdown(body, path, (p) => addresses.has(p), (id) => byId.get(id)?.title ?? null).html } catch { return `<pre>${esc(body)}</pre>` }
  const root = new DOMParser().parseFromString(html, 'text/html').body
  // The page already shows the title above the document.
  const first = root.firstElementChild
  if (first?.tagName === 'H1' && first.textContent?.trim() === title) first.remove()
  for (const el of root.querySelectorAll('[data-line]')) el.removeAttribute('data-line')
  // Two documents may have the same heading, so its address starts with the document's.
  for (const el of root.querySelectorAll('[id]')) el.id = `${address}--${el.id}`

  for (const a of root.querySelectorAll('a')) {
    const { id, path: file, anchor } = a.dataset
    const href = a.getAttribute('href') ?? ''
    const target = file !== undefined ? addresses.get(file) : id !== undefined ? addresses.get(byId.get(id)?.path ?? '') : undefined
    if (target) a.setAttribute('href', `#${target}${anchor ? `--${anchor}` : ''}`)
    else if (file !== undefined || id !== undefined) {
      const span = document.createElement('span')
      span.title = 'Not included in this file'
      span.append(...a.childNodes)
      a.replaceWith(span)
    } else if (href.startsWith('#')) a.setAttribute('href', `#${address}--${href.slice(1)}`)
    for (const k of ['data-id', 'data-path', 'data-anchor', 'class']) a.removeAttribute(k)
  }

  const local = fileUrl('')
  for (const img of root.querySelectorAll('img')) {
    const src = img.getAttribute('src') ?? ''
    if (src.startsWith('data:')) continue
    // renderMarkdown turned a workspace path into a service address (fileUrl); take the path out again.
    const url = new URL(src, location.href)
    const inside = url.pathname === new URL(local, location.href).pathname && url.origin === location.origin
    const data = inside ? await image(url.searchParams.get('path') ?? '') : null
    if (data) { img.setAttribute('src', data); continue }
    const label = img.alt || 'image'
    if (inside || img.closest('a')) img.replaceWith(`[${label}]`)
    else {
      const a = document.createElement('a')
      a.href = src
      a.rel = 'noreferrer noopener'
      a.textContent = label
      img.replaceWith(a)
    }
  }
  return root.innerHTML
}

/** An image of the workspace as a data: address, or null when it is missing or not an image. */
async function imageData(path: string): Promise<string | null> {
  const res = await fetch(fileUrl(path)).catch(() => null)
  if (!res?.ok || !res.headers.get('Content-Type')?.startsWith('image/')) return null
  const blob = await res.blob()
  return new Promise((resolve) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => resolve(null)
    reader.readAsDataURL(blob)
  })
}
