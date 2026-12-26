/**
 * Library tab: shows the architecture examples (Library.tsx) and copies one
 * into the open project when the person presses "Use this" (copy.mjs says what
 * is copied). Opens from the title bar or the command palette (LIBRARY_PATH).
 *
 * The copy goes through the ordinary endpoints for items and links, so the
 * service needs to know nothing about the Library.
 */
import { useRef, useState } from 'react'
import { api } from '../api'
import { useApp } from '../state'
import { diagramItems, guideMarkdown, type Role } from './copy.mjs'
import { Library } from './Library'
import type { Lesson } from './lessons/index.mjs'

/** Which example was open last, so that the tab comes back to it. */
const OPEN_PREF = 'jdc:library'

export function LibraryView() {
  const app = useApp()
  const [open, setOpen] = useState(() => localStorage.getItem(OPEN_PREF))
  const busy = useRef(false)

  const show = (id: string | null) => {
    if (id) localStorage.setItem(OPEN_PREF, id); else localStorage.removeItem(OPEN_PREF)
    setOpen(id)
  }

  const use = async (lesson: Lesson) => {
    if (busy.current) return
    busy.current = true
    const made: string[] = []
    try {
      const title = (await app.ask({ title: 'Add this to your project', message: `You get a guide, a board, ${lesson.erd ? 'a flowchart and an ERD' : 'and a flowchart'} to change as you like. Your own files stay as they are.`, input: true, value: lesson.title, placeholder: 'Name', ok: 'Add' }))?.trim()
      if (!title) return
      const ids: Partial<Record<Role, string>> = {}
      for (const { role, ...item } of diagramItems(lesson, title)) {
        const { id } = await api.create(item)
        made.push(id!)
        ids[role] = id!
      }
      const guide = await api.create({ type: 'doc', title, kind: 'doc', content: guideMarkdown(lesson, title, ids) })
      made.push(guide.id!)
      for (const id of Object.values(ids)) await api.addLink(id, 'documents', guide.id!)
      // The guide is for reading first, whatever the last document was opened in.
      localStorage.setItem('jdc:docMode', 'read')
      // The guide names the new files, so the app has to know them before it opens.
      await app.refresh()
      app.openPath(guide.path)
      app.toast(`Added ${made.length} files. Start with this guide.`)
    } catch (e) {
      // Half a copy helps nobody. What was made goes to the trash.
      for (const id of made) await api.remove(id, true).catch(() => {})
      app.toast(`Could not add it: ${(e as Error).message}`, 'error')
    } finally { busy.current = false }
  }

  return <Library open={open} onOpen={show} onUse={use} />
}
