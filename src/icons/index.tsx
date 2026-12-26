/**
 * Every icon in the app. A plain name ("search") is a one-colour Material
 * Symbol that takes the text colour. A name that starts with "mi:" ("mi:php")
 * is a coloured file or folder icon from Material Icon Theme.
 * The pictures are in art.ts; make.mjs says how to add one.
 */
import type { ReactElement } from 'react'
import { FILES, UI } from './art'

/** Our own, for which neither set has a picture. */
const OWN: Record<string, ReactElement> = {
  logo: <><path d="M240-840h160q50 0 85 35t35 85v160q0 50-35 85t-85 35H240q-50 0-85-35t-35-85v-160q0-50 35-85t85-35Z" /><path opacity=".6" d="M680-400h40q50 0 85 35t35 85v40q0 50-35 85t-85 35h-40q-50 0-85-35t-35-85v-40q0-50 35-85t85-35Z" /></>,
  dot: <circle cx="480" cy="-480" r="170" />,
}

export type IconName = string

export function Icon({ name, size, className, title }: { name: IconName; size?: number; className?: string; title?: string }) {
  const label = { 'aria-hidden': title ? undefined : true, role: title ? 'img' : undefined }
  const file = name.startsWith('mi:') ? FILES[name.slice(3)] : undefined
  // Safe as HTML: the shapes come from art.ts and never from a workspace.
  if (file) return <svg viewBox={file[0]} width={size} height={size} className={className} {...label} dangerouslySetInnerHTML={{ __html: file[1] }} />
  return (
    <svg viewBox="0 -960 960 960" width={size} height={size} className={className} fill="currentColor" {...label}>
      {title && <title>{title}</title>}
      {OWN[name] ?? <path d={UI[name] ?? UI.file} />}
    </svg>
  )
}

/** Icon by whole file name, checked before the ending. */
const BY_NAME: Record<string, string> = {
  'package.json': 'nodejs', 'package-lock.json': 'nodejs', '.npmrc': 'npm', '.gitignore': 'git', '.gitattributes': 'git', dockerfile: 'docker', 'docker-compose.yml': 'docker', 'compose.yaml': 'docker',
  makefile: 'makefile', license: 'license', 'license.md': 'license', 'license.txt': 'license', 'readme.md': 'readme', readme: 'readme', 'agents.md': 'robot', 'claude.md': 'robot', 'jdc.json': 'settings', gemfile: 'ruby', artisan: 'php',
  'build.gradle': 'gradle', 'cargo.toml': 'rust', 'cargo.lock': 'lock', 'composer.lock': 'lock', 'yarn.lock': 'lock',
}
/** Icon by file ending, one line for each icon. */
const BY_ENDING = Object.fromEntries(Object.entries({
  markdown: 'md markdown mdx', json: 'json jsonc json5', javascript: 'js mjs cjs', typescript: 'ts mts cts', react: 'jsx', react_ts: 'tsx', python: 'py ipynb', php: 'php', ruby: 'rb', java: 'java', kotlin: 'kt kts',
  csharp: 'cs', c: 'c h', cpp: 'cpp cc cxx hpp', go: 'go', rust: 'rs', swift: 'swift', dart: 'dart', lua: 'lua', vue: 'vue', svelte: 'svelte', html: 'html htm', css: 'css', sass: 'scss sass', graphql: 'graphql gql', prisma: 'prisma',
  database: 'sql db sqlite sqlite3', yaml: 'yml yaml', toml: 'toml', xml: 'xml', settings: 'ini env conf cfg properties', table: 'csv tsv xlsx', pdf: 'pdf', image: 'png jpg jpeg gif webp ico bmp avif', svg: 'svg', video: 'mp4 webm mov',
  zip: 'zip gz tar 7z rar', log: 'log', lock: 'lock', console: 'sh bash zsh bat cmd', powershell: 'ps1', gradle: 'gradle', document: 'txt rst', http: 'http',
}).flatMap(([icon, endings]) => endings.split(' ').map((e) => [e, icon])))

/** Folder icon by folder name, one line for each icon. A folder that is not here gets the plain one. */
const BY_FOLDER = Object.fromEntries(Object.entries({
  docs: 'docs doc documentation', examples: 'boards examples samples', database: 'models database db data sql', images: 'assets images img pictures', src: 'src source', dist: 'dist build out target bin', node: 'node_modules', test: 'test tests spec __tests__',
  public: 'public static www', components: 'components', controller: 'controllers controller', routes: 'routes router', views: 'views pages screens', migrations: 'migrations migrate', seeders: 'seeders seeds factories', middleware: 'middleware',
  config: 'config settings conf', scripts: 'scripts', server: 'server backend', client: 'client frontend web', api: 'api', app: 'app apps', core: 'core', lib: 'lib libs vendor', utils: 'utils util helpers', shared: 'shared common', temp: 'tmp temp cache',
  packages: 'packages', plugin: 'plugins', resource: 'resources', i18n: 'lang locales i18n', include: 'include', git: '.git', github: '.github', tools: 'tools timeline pins', mobile: 'mobile', ui: 'ui', base: 'base', typescript: 'types',
}).flatMap(([icon, names]) => names.split(' ').map((n) => [n, icon])))

const nameOf = (path: string) => path.split('/').pop()!.toLowerCase()

/** Icon and accent colour for a file in the explorer and tabs. What Data Canvas draws itself has its own icon. */
export function fileIcon(path: string, type?: string): { name: IconName; color: string } {
  if (type === 'board' || path.endsWith('.board.json')) return { name: 'board', color: 'var(--c-board)' }
  if (type === 'erd' || path.endsWith('.erd.json')) return { name: 'erd', color: 'var(--c-erd)' }
  if (type === 'timeline') return { name: 'timeline', color: 'var(--c-json)' }
  const name = nameOf(path)
  if (BY_NAME[name] === 'robot') return { name: 'robot', color: 'var(--done)' }
  const icon = BY_NAME[name] ?? (/\.d\.[mc]?ts$/.test(name) ? 'typescript-def' : BY_ENDING[name.slice(name.lastIndexOf('.') + 1)])
  if (icon && FILES[icon]) return { name: `mi:${icon}`, color: type === 'doc' ? 'var(--c-doc)' : 'var(--c-file)' }
  return type === 'doc' ? { name: 'doc', color: 'var(--c-doc)' } : { name: 'file', color: 'var(--c-file)' }
}

export function folderIcon(path: string, open: boolean): IconName {
  const special = BY_FOLDER[nameOf(path)]
  return `mi:folder${special ? `-${special}` : ''}${open ? '-open' : ''}`
}
