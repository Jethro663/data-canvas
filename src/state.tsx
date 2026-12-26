/**
 * App-wide state shared by the shell and editors: workspace tree, open tabs
 * (in up to two editor groups, side by side), dirty flags,
 * toasts and modal prompts.
 *
 * Tabs are keyed by workspace-relative path (history views use
 * "history:<path>"). Each open tab also has a `uid` that no other tab has and
 * that stays the same when its file is moved: a file can be open in both
 * groups, and each copy has its own unsaved text. Editors report unsaved
 * changes with `setDirty(uid)` and register a save function with
 * `registerSaver(uid)`, so that Ctrl+S, "Save all" and the close-tab guard work
 * the same way for every editor type. A save function answers whether
 * everything is saved now.
 */
import { createContext, useContext } from 'react'
import type { Entry, Status, Tree } from './api'
import type { CodeScan } from './scan/useScan'
import type { BuildAsk } from './code/BuildDialog'

export interface Tab { uid: string; key: string; path: string; view: 'item' | 'history' | 'graph' | 'trace' | 'review' | 'timeline' | 'library' | 'scan' | 'welcome' | 'agents-guide'; deleted?: boolean }
export interface Group { id: string; tabs: Tab[]; active: string | null }
export type Toast = { id: number; text: string; kind: 'info' | 'error' | 'agent'; action?: { label: string; run: () => void } }

export interface AskOptions { title: string; message?: string; placeholder?: string; value?: string; ok?: string; alt?: string; danger?: boolean; input?: boolean; choices?: { label: string; value: string }[] }

export interface AppCtx {
  status: Status
  tree: Tree
  entries: Map<string, Entry>
  byId: Map<string, Entry>
  groups: Group[]
  focused: number
  /** uids of the tabs with unsaved changes. */
  dirty: Set<string>
  theme: 'dark' | 'light'
  openPath: (path: string, opts?: { view?: Tab['view']; group?: number; anchor?: string }) => void
  closeTab: (key: string, group?: number) => Promise<void>
  setDirty: (uid: string, dirty: boolean) => void
  registerSaver: (uid: string, fn: (() => Promise<boolean>) | null) => void
  toast: (text: string, kind?: Toast['kind'], action?: Toast['action']) => void
  ask: (opts: AskOptions) => Promise<string | null>
  refresh: () => Promise<void>
  runCommand: (id: string) => void
  /** The last comparison of the code with the canvas (scan/useScan.ts). */
  scan: CodeScan
  /** Open the dialog that makes a pack of this item. */
  makePack: (path: string) => void
  /** Open the dialog that lets an agent build one box of a board. */
  buildBox: (ask: BuildAsk) => void
  openReview: () => void
  /** Open the panel with the pinned code. */
  showCode: () => void
  newItem: (type: 'doc' | 'board' | 'erd', dir?: string, opts?: { kind?: string; title?: string; content?: string }) => Promise<void>
}

export const Ctx = createContext<AppCtx>(null as unknown as AppCtx)
export const useApp = () => useContext(Ctx)

/** The anchor (heading id) an editor should scroll to after opening, set by openPath. */
export const pendingAnchor = new Map<string, string>()
