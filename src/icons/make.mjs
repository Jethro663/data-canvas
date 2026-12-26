/**
 * Makes src/icons/art.ts, the pictures behind <Icon>, from two open icon sets:
 *   Material Symbols (Google, Apache-2.0)      one-colour icons for buttons
 *   Material Icon Theme (PKief, MIT)           coloured icons for files and folders,
 *                                              the ones many people use in VS Code
 * Only the icons listed here are copied, so the app stays small and works
 * offline. Their licences are in public/licenses and ship with the app.
 *
 * To add an icon, add it to a list below and run this again. The packages are
 * not dependencies of the app; unpack them anywhere:
 *   npm pack @material-symbols/svg-400@0.51.0 material-icon-theme@5.41.0
 *   node src/icons/make.mjs <folder of the first> <folder of the second>
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** Name used in the app: name of the Material Symbol. */
const UI = {
  files: 'file_copy', search: 'search', link: 'link', warning: 'warning', error: 'error', info: 'info', robot: 'smart_toy', trash: 'delete', gear: 'settings',
  doc: 'description', board: 'account_tree', erd: 'schema', folder: 'folder', folderOpen: 'folder_open', file: 'draft', json: 'data_object', image: 'image',
  chevronRight: 'chevron_right', chevronDown: 'keyboard_arrow_down', close: 'close', plus: 'add', newFile: 'note_add', newFolder: 'create_new_folder', refresh: 'refresh',
  collapse: 'unfold_less', split: 'splitscreen_right', eye: 'visibility', code: 'code', pen: 'edit', history: 'history', bold: 'format_bold', italic: 'format_italic',
  strike: 'format_strikethrough', inlineCode: 'code', h: 'title', list: 'format_list_bulleted', olist: 'format_list_numbered', task: 'checklist', quote: 'format_quote',
  table: 'table', hr: 'horizontal_rule', undo: 'undo', redo: 'redo', codeBlock: 'code_blocks', download: 'download', upload: 'ios_share', fit: 'fit_screen', layout: 'auto_awesome_mosaic',
  check: 'check', palette: 'terminal', sun: 'light_mode', moon: 'dark_mode', plug: 'power', copy: 'content_copy', cut: 'content_cut', paste: 'content_paste', duplicate: 'library_add', ungroup: 'ungroup', swap: 'swap_horiz', sync: 'sync', save: 'save', more: 'more_vert',
  sidebar: 'left_panel_open', sidebarOpen: 'left_panel_close', pack: 'package_2', noteAdd: 'add_notes', pin: 'keep', up: 'arrow_upward', down: 'arrow_downward',
  alignLeft: 'align_horizontal_left', alignTop: 'align_vertical_top', alignH: 'align_horizontal_center', alignV: 'align_vertical_center',
  box: 'rectangle', note: 'sticky_note_2', text: 'title', actor: 'person', client: 'devices', service: 'dns', database: 'database', queue: 'stacks', storage: 'hard_drive',
  external: 'open_in_new', decision: 'alt_route', boundary: 'shield', group: 'select_all', entity: 'table_chart', key: 'key', graph: 'hub', trace: 'fact_check',
  review: 'rate_review', timeline: 'timeline', library: 'local_library', build: 'build', stop: 'stop',
}
/** File icons, by their name in Material Icon Theme. index.tsx says which file gets which. */
const FILES = 'c console cpp csharp css database docker document dart git go gradle graphql html http image java javascript json license lock log lua makefile markdown nodejs npm pdf php powershell prisma python react react_ts readme ruby rust sass settings svelte svg swift table toml typescript typescript-def video vue xml yaml zip'.split(' ')
/** Folder icons without "folder-". Each has an open and a closed picture. */
const FOLDERS = 'app api base client components config controller core database dist docs examples git github i18n images include lib middleware migrations mobile node packages plugin public resource routes scripts seeders server shared src temp test tools typescript ui utils views'.split(' ')

const [symbols, theme] = process.argv.slice(2)
if (!theme) throw new Error('Usage: node src/icons/make.mjs <@material-symbols/svg-400> <material-icon-theme>')
const read = (file) => fs.readFileSync(file, 'utf8').trim()
/** What is inside <svg>, with its size. Ids are dropped, because the same icon is on the page many times. */
const art = (file) => {
  const [, attrs, body] = read(file).match(/<svg([^>]*)>([\s\S]*)<\/svg>/)
  if (/url\(#|<script|<image|<use|\son\w+=/.test(body)) throw new Error(`${file} needs more than plain shapes`)
  const shapes = body.replace(/\s(id|class)="[^"]*"/g, '')
  return [attrs.match(/viewBox="([^"]+)"/)[1], /fill="none"/.test(attrs) ? `<g fill="none">${shapes}</g>` : shapes]
}
const ui = Object.entries(UI).map(([k, v]) => [k, read(path.join(symbols, 'rounded', `${v}.svg`)).match(/ d="([^"]+)"/)[1]])
const files = FILES.map((f) => [f, art(path.join(theme, 'icons', `${f}.svg`))])
for (const f of ['', ...FOLDERS.map((x) => `-${x}`)]) for (const o of ['', '-open']) files.push([`folder${f}${o}`, art(path.join(theme, 'icons', `folder${f}${o}.svg`))])
const lines = (list) => list.map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)},`).join('\n')
fs.writeFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'art.ts'), `/* Made by make.mjs; do not edit. Licences: public/licenses. */

/** Material Symbols, rounded, weight 400 (Google, Apache-2.0): one path each, on a 960 grid. */
export const UI: Record<string, string> = {
${lines(ui)}
}

/** Material Icon Theme (Material Extensions, MIT): size of the grid, then the shapes. */
export const FILES: Record<string, [string, string]> = {
${lines(files)}
}
`)
