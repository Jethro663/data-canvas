# J-D-C — Jethro’s Data Canvas: product and engineering plan

> Product name: **J-D-C — Jethro’s Data Canvas**. A standalone tool, not part of DLT; DLT-style sign-in is only sample content.
>
> Status (2026-12-19): **version 0.1.0 is built and runs locally.** This plan describes what exists now and what is still to do. Each feature is marked **Built**, **Partial** or **Not yet**. "Built" means it exists and was exercised in a browser or by tests on Linux. It does not mean it was tested on every platform or audited for accessibility.
>
> The original Tauri + Rust plan is kept at [docs/archive/phase-0-tauri/original-product-plan.md](docs/archive/phase-0-tauri/original-product-plan.md). The main change: J-D-C is now a **local web app** (a small service and a React UI in the browser) started by a script. Since 2026-12-25 there is also a desktop app, with the service rewritten in Rust and a Tauri window (section 5). Since then the browser version uses the same Rust service, and the first one, in Node, is gone.

## 1. Product outcome

A local tool where a full-stack developer designs and documents a whole software system: requirements, decisions, API specs, test plans, system diagrams and ERDs. All of it lives in **one ordinary folder** of Markdown and JSON that can be copied, zipped, put in Git or opened in any editor.

While the app runs, a coding agent such as Claude Code or Codex can list, read, search, create, change and delete that content through a small CLI (`jdc`). No MCP server or cloud service is involved. The app shows agent changes live and never lets them silently overwrite a person's unsaved work.

**Completion scenario:** design a sample feature from requirement to ERD, system board, API spec and test plan; link the pieces; ask a local agent to read, add, change and remove items while the app is open; see those changes in the app; then close, copy the folder elsewhere and reopen it with nothing lost.

### Product principles

1. **Local ownership.** Data lives in a folder the user picks. No account, cloud or network connection is needed. The service listens on 127.0.0.1 only.
2. **Readable files.** Markdown for prose, pretty-printed JSON for boards, ERDs and links. No hidden database; the search index is rebuilt in memory on start.
3. **One source of truth.** Each item has one file. Board cards point to documents by id instead of copying them.
4. **Agent-ready.** Every item type has a validated CLI path, stable ids, revision checks and JSON errors with a suggested fix.
5. **Protect user work.** Every overwrite keeps the previous version; deletes go to a trash folder; conflicting edits are shown, never silently merged.
6. **Practical.** Keyboard shortcuts, undo, search, light and dark themes, and a layout people know from code editors, with a look of its own.

### Scope boundary

**In scope now:** single user, one machine, one workspace open at a time, local agent access, documents, system boards, ERDs, links, history, trash and exports.

**Out of scope for now:** accounts, cloud sync, real-time collaboration, hosted AI, a full IDE, and database introspection or migration.

An agent must be able to run commands on the same computer as the user. A sandboxed or remote agent without that access cannot use the CLI; it can still read and edit the files if it can reach the folder.

## 2. Who it serves and the main workflow

| User | Need | Example |
|---|---|---|
| Solo full-stack developer | Understand a feature end to end | A requirement links to its decision, board, ERD, API spec and test plan |
| AI-assisted developer | Give an agent current, structured design context | The agent searches the workspace, reads items and patches a board |
| Student or adviser | Understand a design without reading code | Open the sample, read the docs, inspect the ERD, export a diagram |

### Representative journey (works today)

1. Run `./start.sh ~/designs/my-app` (or `start.bat` on Windows). A new folder is set up with `jdc.json`, `docs/`, `boards/`, `models/`, `assets/`, `links.json` and an `AGENTS.md` for agents.
2. Create a requirement from a template, write it in Write (rich) or Source mode, and set its status.
3. Add a decision record, an API spec and a test plan from templates.
4. Draw the system on a board (client, service, database, external system, trust boundary) and drag the requirement onto it as a linked card.
5. Model the tables in the ERD editor, draw foreign keys between fields, and export MySQL DDL.
6. Copy the prompt from the Agents panel into Claude Code or Codex. The agent reads `AGENTS.md`, searches, adds a node to the board and updates a status. The app shows a notice and updates the open tab.
7. If you were editing the same document, a banner offers Compare, Load their version or Keep mine.
8. Close the app, copy the folder to another machine and reopen it.

## 3. Inspiration

| Reference | What we adopted |
|---|---|
| VS Code | Activity bar, explorer, tabs and split editor, quick open, command palette, search panel, status bar, dark and light themes |
| Word / Google Docs | Write mode toolbar: headings, bold/italic, lists, checklists, tables, images, links |
| Obsidian | Plain Markdown files, frontmatter properties, `[[id]]` links and backlinks |
| FigJam / draw.io | Drag-and-drop shapes, labelled connectors, groups and boundaries, templates |
| dbdiagram-style ERD tools | Entities with typed fields, keys and crow's-foot relationships, DDL export |

The design and code are original. Third-party libraries are listed in section 5.

## 4. Feature catalog and status

### 4.1 Workspace, navigation and files

| Feature | Status | Notes |
|---|---|---|
| Open or create a workspace folder; recent workspaces; folder picker | Built | Welcome screen, `--init`, `jdc open <folder>` |
| Explorer: create, rename, move (drag), delete, new folder, upload by dropping OS files | Built | Delete refuses when other items link to it unless confirmed |
| Tabs, two editor groups (split), breadcrumbs, quick open (Ctrl+P), command palette (Ctrl+Shift+P) | Built | Layout is remembered per workspace |
| Workspace search with snippets and type filter | Built | In-memory index; files over 2 MB are not indexed |
| Detect outside edits (other editors, agents) and refresh open tabs | Built | File watcher with 150 ms debounce; falls back to polling every 2 s |
| Problems panel (invalid files, broken links, ERD issues) | Built | |
| Open any existing folder; unmanaged Markdown still opens | Built | Files without an id get a path-based id until "Add id" is used |
| Reveal in system file manager, open in external editor | Not yet | |
| Bookmarks, navigation history | Not yet | |
| Several workspaces open at once | Not yet | One per running app; run a second app on another port if needed |

### 4.2 Documents

| Feature | Status | Notes |
|---|---|---|
| Read, Source (CodeMirror), Split (source + live preview with scroll sync) and Write (rich text) modes | Built | Mode choice is remembered |
| Write-mode toolbar: headings, bold, italic, strike, code, links, lists, checklists, quotes, code blocks, divider, tables, images | Built | Images are copied into `assets/` |
| Properties bar: type, status, tags; stable id in frontmatter | Built | Unknown frontmatter keys are preserved |
| Outline, Ctrl+S, unsaved indicator, find in Source mode | Built | |
| Links: relative Markdown links and `[[item-id]]`, with backlinks and broken-link marking | Built | |
| Templates: doc, requirement, decision, API spec, test plan, UI plan, meeting, glossary, note | Built | Edit in `src/templates.ts` |
| Safe rich editing | Partial | Write mode edits the body only and warns before switching if it would reformat Markdown (for example list markers, HTML comments). Source mode always keeps exact text. |
| Spellcheck | Partial | Browser spellcheck only |
| Status vocabulary `draft`, `proposed`, `approved`, `implemented`, `outdated`, `archived` | Built | User-controlled labels |

### 4.3 System design boards

| Feature | Status | Notes |
|---|---|---|
| Shapes: box, service, database, client, queue, storage, external, actor, decision, note, text, group, boundary, doc card | Built | |
| Zoom, pan, fit, minimap, snap to grid, multi-select, resize, inline rename, colours | Built | |
| Labelled connectors that stay attached; solid or dashed; arrowheads | Built | |
| Groups and trust boundaries (drag a node in to nest it) | Built | Ctrl+G groups the selection |
| Align, duplicate (Ctrl+D), undo/redo, autosave | Built | |
| Templates: blank, web app, flow | Built | |
| Doc cards: drag a document from the explorer; the card links by id | Built | |
| Export PNG, SVG, Mermaid; save image into `assets/` | Built | |
| Copy, cut and paste (Ctrl+C/X/V), including between boards; select all (Ctrl+A) | Built | Copies nested shapes and the connections between copied shapes as JSON text. Pasting plain text adds a note |
| Lock, distribute, layer order | Not yet | |
| Keyboard-only object list (non-visual alternative) | Built | Toolbar "Objects" or Alt+O: select, rename, connect and delete from the keyboard. Not yet tested with a screen reader |
| JSON Canvas import/export, PDF export | Not yet | |

### 4.4 ERD and data modelling

| Feature | Status | Notes |
|---|---|---|
| Entities with fields: name, type, PK, not null, unique, default, note, foreign key | Built | |
| Draw a relationship by dragging from one field to another (sets the foreign key) | Built | Many-to-one by default |
| Crow's-foot notation, cardinality and optionality on both ends, self-relations | Built | |
| Many-to-many with a "create join table" helper; composite primary keys | Built | |
| Indexes: ordinary, unique and full-text, with ordered columns | Built | Edited in the entity inspector; checked (missing fields, duplicate names, repeats); exported to MySQL DDL, also via `jdc item sql` |
| Checks: duplicate names, missing primary key, broken references, many-to-many warning | Built | Shown in the editor and the Problems panel |
| Auto-arrange, undo/redo, autosave | Built | |
| Export MySQL DDL, Mermaid erDiagram, a Markdown document, PNG, SVG | Built | DDL is a starting point, not a migration |
| Import from SQL or an existing database | Not yet | |

### 4.5 Full-stack design content

| Feature | Status | Notes |
|---|---|---|
| Requirements, decisions, API specs, test plans, UI plans, glossary, meeting notes | Built | As Markdown templates, not separate structured file types |
| Typed links between items: `requires`, `depends_on`, `implements`, `documents`, `tests`, `uses`, `references`, `decided_by`, `related_to` | Built | Stored in `links.json` |
| Structured API endpoint files, OpenAPI import/export | Not yet | API specs are Markdown for now |
| Low-fidelity wireframe shapes | Not yet | |

### 4.6 Search and traceability

| Feature | Status | Notes |
|---|---|---|
| Links panel: outgoing and incoming links for the active item, including implicit ones from Markdown links, `[[id]]` and board cards | Built | |
| Add and remove typed links in the UI and CLI | Built | |
| Broken-link detection | Built | |
| Visual graph of the whole workspace (`jdc graph`, graph tab) | Built | Typed links plus content references; broken links shown as red cards; filters, highlight, PNG/SVG export |
| Impact view: focus on an item, 1 to 3 links away | Built | In the graph view and `jdc graph --focus <id> --depth N` |
| Traceability report (`jdc trace`, traceability tab) | Built | Per requirement: implements, tests, documents, decisions, dependencies and acceptance criteria; list of gaps; Markdown and CSV export. Only typed links count as coverage |

### 4.7 Agent access

| Feature | Status | Notes |
|---|---|---|
| `jdc` CLI (`jdc` / `jdc.cmd`) talking to the running app | Built | JSON output; exit code 1 on error, 2 when the app is not running |
| List, read, search, create, update, frontmatter-only update, patch, delete, history, restore | Built | |
| Patch ops on boards and ERDs (`set`, `add`, `update`, `remove`), including nested fields; cascades remove edges and relationships | Built | |
| Revision checks (`--if-revision`) and `REVISION_CONFLICT` | Built | |
| Agent edits that would add broken structure are refused (edge to a missing node, duplicate names, missing key targets) | Built | Edits from the app's own editors skip this so autosave never fails mid-edit |
| Links, files, folders, trash, activity log, schemas through the CLI | Built | |
| Agent access switch; CLI gets `ACCESS_DISABLED` when off | Built | In the Agents panel; on by default |
| `AGENTS.md` written into new workspaces; never overwrites an existing one | Built | Text in `desktop/core/src/agents-guide.md` |
| Copyable agent prompt and activity log (you / agent / outside) in the Agents panel | Built | |
| Live notices when an agent changes something | Built | |
| Review-first agent changes: hold, keep or reject each piece, send back with notes | Built | On by default, switch in the Agents panel. Direct file edits go around it |
| Dry-run, multi-operation batches across files | Not yet | With review on, everything up to `jdc review submit` is one proposal |

### 4.8 Reliability, privacy and export

| Feature | Status | Notes |
|---|---|---|
| Atomic writes (temp file + rename) | Built | One file at a time; multi-file changes are not atomic |
| History: previous version kept before every overwrite, including outside edits | Built | Last 40 per file in `.jdc/history/` |
| Trash with restore | Built | `.jdc/trash/` |
| Conflict banner with compare, load theirs, keep mine | Built | |
| Local only: no analytics, no remote calls, no remote assets | Built | |
| Light and dark themes | Built | |
| Linux | Built | Tested on Linux with Node 22 |
| Windows | Done | CI runs `start.bat`, the CLI (cmd, PowerShell 5 and 7, Git Bash), Edge and Chrome on every pull request |
| macOS | Done | CI runs `start.sh`, the CLI, Chrome and WebKit on every pull request |
| Accessibility audit (keyboard-only, screen reader, contrast) | Not yet | See [docs/accessibility-baseline.md](docs/accessibility-baseline.md) |
| Whole project as one HTML file | Built | Documents, boards, ERDs, document images, graph and traceability; read-only, works offline; made in the UI (`src/export/`), so not in the CLI |
| Whole-workspace export (zip) or PDF export | Not yet | The folder itself is the portable export; the HTML file prints one item per page |

## 5. Architecture

```text
Person ──> browser UI (React) ──HTTP + live events──┐
                                                     ├─> Rust service (desktop/core/) ──> workspace folder
Agent ───> jdc CLI ─────────────HTTP────────────────┘     ├─ index + search            Markdown + JSON + assets
                                                          ├─ schemas + checks
Other editors ──────────> workspace files ── watcher ────>├─ revisions, history, trash
                                                          └─ live events to the UI
```

- **Service:** Rust, in `desktop/core/`, one program without a window (`jdc-server`) for the browser version. Binds to 127.0.0.1, checks the Host and Origin headers, and serves the built UI from `dist/`.
- **Tokens:** the UI gets its token from `/api/session` (refused for cross-site requests). The CLI reads a separate agent token from a runtime file in the system temp folder (`jdc-<user>/runtime.json`, readable only by the user; override with `JDC_RUNTIME_DIR`). Both are new on every run.
- **Live updates:** server-sent events tell the UI about every change and who made it (`ui`, `agent`, `outside`, `app`).
- **UI:** React 19, Vite, TypeScript. CodeMirror 6 for source editing, Tiptap 3 for Write mode, React Flow (`@xyflow/react`) for boards and ERDs, markdown-it (HTML disabled) for preview, html-to-image for PNG/SVG export.
- **Start scripts:** `start.sh` / `start.bat` check Node, install packages if missing, build if `dist/` is missing (or with `--rebuild`), download the service if `bin/` does not hold the version that belongs to this source (or build it with Rust, `desktop/service.mjs`), then start it and open the browser.
- **Desktop app:** `desktop/`, in Rust. `core/` is the service and `jdc`; `app/` (Tauri 2) runs it and shows the same UI in one window, drawn by the system's browser engine. It bundles neither Chromium nor Node.js.

### Responsibilities

| Layer | Owns | Must not |
|---|---|---|
| UI | Editing, display, local undo | Write files except through the API |
| Service | Validation, revisions, safe writes, history, trash, index, access switch | Write outside the workspace or run shell commands |
| CLI | Commands and JSON output | Bypass the service |
| Workspace files | The real data | Depend on the app to be readable |

Same-user processes can read the runtime file and the workspace. This protects against websites and other users, not against malicious software already running as you.

## 6. Workspace format

### 6.1 Layout

```text
my-project/
  jdc.json              workspace id, name, formatVersion
  AGENTS.md             guide for coding agents (written once)
  links.json            typed links between item ids
  docs/*.md             documents with id/title/type/status/tags frontmatter
  boards/*.board.json   system design boards
  models/*.erd.json     ERDs
  assets/               images
  .jdc/history/         previous versions
  .jdc/trash/           deleted files
```

Documents can live anywhere in the folder; the type comes from the extension and frontmatter. Folders such as `.git`, `node_modules`, `dist` and `vendor` are ignored. Limits: 20,000 files; files over 2 MB are listed but not indexed. These are constants at the top of `desktop/core/src/workspace.rs`.

### 6.2 Ownership and ids

- A Markdown file owns its text. A board doc card stores only the document id (`ref`) and its position.
- An ERD file owns its entities, fields and relationships. A board file owns its nodes and edges.
- Every item, node, edge, entity, field and relationship has an id that never changes. Paths and names can change.
- Deleting an item that others link to is refused unless forced; forced deletes leave visible broken links.

### 6.3 Example

```json
{
  "formatVersion": 1,
  "id": "board-signin01",
  "type": "board",
  "title": "Sign-in system",
  "nodes": [
    { "id": "api", "kind": "service", "label": "Auth API", "x": 30, "y": 115, "parent": "server" },
    { "id": "req", "kind": "doc", "label": "Sign-in requirement", "ref": "doc-signin01", "x": 980, "y": 220 }
  ],
  "edges": [{ "id": "e2", "from": "spa", "to": "api", "label": "HTTPS + cookie" }]
}
```

The full schemas are in `desktop/core/src/schemas.json` and available with `jdc schema get <type>`. A complete example is in `examples/sample-design/`.

### 6.4 Versions

Every JSON file carries `formatVersion: 1`. A file from a newer version is shown but not saved. Migration tooling will be written when version 2 exists.

## 7. Agent contract

1. The user starts the app on a workspace. Agent access is on by default and can be switched off in the Agents panel.
2. The agent runs `jdc` (full path shown in the Agents panel). If the app is not running, it gets `APP_UNAVAILABLE`.
3. The agent reads before writing and passes `--if-revision <rev>`. A stale revision returns `REVISION_CONFLICT` with the current revision.
4. Errors are JSON with a code, a message and often a `fix` hint. Codes: `APP_UNAVAILABLE`, `WORKSPACE_NOT_OPEN`, `ACCESS_DISABLED`, `INVALID_INPUT`, `NOT_FOUND`, `REVISION_CONFLICT`, `BROKEN_REFERENCE`, `PERMISSION_DENIED`, `ALREADY_EXISTS`, `INVALID_FILE`, `UNSUPPORTED_VERSION`, `IO_ERROR`.
5. Paths are checked so nothing is written outside the workspace (including through symlinks).

### CLI summary

```text
jdc status | jdc open <folder> [--init] | jdc tree | jdc schema list|get <type>
jdc item list [--type doc|board|erd] [--status S] [--tag T]
jdc item get <id|path>
jdc item create --type doc|board|erd --title T [--kind K] [--content-file F | --data-file F]
jdc item update <id> --if-revision R (--content-file F | --data-file F)
jdc item meta <id> [--status S] [--title T] [--kind K] [--tags a,b]
jdc item patch <id> --if-revision R --ops '[{"op":"add","collection":"nodes","value":{...}}]'
jdc item delete <id> [--if-revision R] [--force]
jdc item history <id> | jdc item restore <id> <version>
jdc search <query> | jdc link list|add <from> <type> <to>|remove <id> | jdc problems
jdc file read|write|move|mkdir ... | jdc trash list|restore <name> | jdc activity
```

### Concurrent edits

- All app and CLI writes go through one service and are checked against the file's current revision.
- Outside edits are detected by the watcher. The previous content is saved to history first.
- An open, unchanged tab reloads automatically. An open tab with unsaved edits shows the conflict banner.
- Multi-file changes are separate writes; there is no cross-file transaction.

### End-to-end proof (done)

With the app open in a browser on the sample workspace, the CLI added a board node and edge (they appeared at once with a notice). It changed a document's status while that document had unsaved edits (the conflict banner and diff appeared). It was refused with `ACCESS_DISABLED` after access was switched off. A stale revision returned `REVISION_CONFLICT`, and an edge to a missing node was refused. Claude Code repeated the scenario by driving the CLI itself on 2026-12-25; see the [run record](docs/agent-runs/2026-12-25-claude-code/README.md). Not yet repeated with Codex.

## 8. UX layout

```text
┌ title bar: Open · New doc · New board · New ERD · [ quick open ] · theme ┐
├──┬────────────┬──────────────────────────────────────────┬────────────────┤
│A │ Explorer / │ tabs  │ tabs (split)                     │ inspector      │
│c │ Search /   │ breadcrumbs                              │ (board / ERD)  │
│t │ Links /    │ document · board · ERD · file · history  │                │
│  │ Problems / │                                          │                │
│  │ Agents /   │                                          │                │
│  │ Trash      │                                          │                │
├──┴────────────┴──────────────────────────────────────────┴────────────────┤
│ workspace · problems · unsaved · type/status · rev · agents on · version  │
└──────────────────────────────────────────────────────────────────────────┘
```

Keyboard: Ctrl+P quick open, Ctrl+Shift+P or F1 commands, Ctrl+Shift+F search, Ctrl+Shift+E explorer, Ctrl+B side bar, Ctrl+\ split, Ctrl+S save, Ctrl+W or Alt+W close tab, Alt+N new item, Ctrl+Tab next tab.

## 9. Security and data safety

- Markdown preview has raw HTML turned off. Remote images are not fetched for you.
- The service binds to 127.0.0.1, checks Host (blocks DNS rebinding) and Origin, and requires a token on every API call.
- No shell or "run command" endpoint exists.
- Deletes go to trash; overwrites go to history. History may keep sensitive text you deleted; clear `.jdc/history/` if needed.
- Still to test: disk full, permission errors, very large files and crash during save.

## 10. Roadmap

Phases 0 to 4 of the original plan are covered by version 0.1.0, in the web-app form. What remains:

### Next (0.2)

1. ~~Run on Windows and macOS and fix what breaks.~~ Done.
2. Have Codex run the end-to-end agent scenario itself; record the results. ([Claude Code run](docs/agent-runs/2026-12-25-claude-code/README.md) is done.)
3. Board: lock, distribute and layer order (copy/paste and the object list are done).
4. ERD: SQL import (the index editor is done).
5. ~~Workspace graph view and a traceability report.~~ Done.

### Later

- Dry-run and batch commands. (Review-first mode for agent changes is done.)
- Structured API endpoint files with OpenAPI export.
- Whole-workspace export (zip), PDF export, JSON Canvas import/export.
- Accessibility audit; performance budgets on large workspaces (1,000 documents, 500-node boards).
- Desktop app: ~~packaging~~ (done, `desktop/`); code signing, auto-update and published releases.

## 11. Testing

| Layer | What exists |
|---|---|
| Service tests (`npm test`) | 48 tests on Linux, 52 on Windows: create and search, stale revision refused, patch validation and cascade, protected delete and trash, history on overwrite, frontmatter round trip, search for hyphenated words, status and kind checks, history kept on move, workspace graph (links, mentions, board cards, broken targets, focus depth), board copy/paste rules (`tests/board-clipboard.test.mjs`), ERD index DDL export, checks and field-removal cascade (`tests/erd-indexes.test.mjs`), the traceability report (`tests/traceability.test.mjs`), the project export (`tests/export.test.mjs`), and the shells, file names and file watching that differ between systems (`tests/platform.test.mjs`) |
| Type check and build (`npm run build`) | Passes |
| Lint (`npm run lint`) | No errors; style warnings remain |
| Browser test | Run by hand against the sample workspace: documents in all modes, board, ERD, agent edits, conflict banner, access switch, light theme |
| Recorded answers (`tests/answers.test.mjs`) | Sends about 400 requests and commands to the service and compares answers, events and files with a recording. The recording was made with the Node service on the day it was removed |
| Desktop smoke test (`desktop/smoke.mjs`) | Runs the installed app on the sample workspace: the window, `jdc` without Node.js, a live agent edit, zoom, downloads, links, a second launch, unsaved changes on closing, no outside connections, a clean quit. On macOS only the checks from outside the window. `.github/workflows/desktop.yml` runs it on Linux, Windows and macOS |
| CLI smoke test | Create, patch, conflict, invalid edge, links, search, delete protection, outside-edit history |

Still to add: UI component tests, a fuller automated browser test (`tests/ui-smoke.mjs` covers first start and basic editing), and recovery tests (crash during save, disk full).

## 12. Release checklist for 1.0

- [x] Documents, boards and ERDs: create, edit, save, reopen
- [x] Agent CLI covers every item type, links, files and trash
- [x] Revision checks, history, trash and conflict handling
- [x] Sample workspace and README
- [x] Windows and macOS verified (CI machines)
- [x] Real Claude Code end-to-end run [recorded](docs/agent-runs/2026-12-25-claude-code/README.md)
- [ ] Real Codex end-to-end run recorded
- [ ] Accessibility pass (keyboard-only and screen reader)
- [ ] Automated UI tests
- [ ] Recovery and large-workspace tests

## 13. Risks

| Risk | Effect | Mitigation |
|---|---|---|
| Write mode reformats Markdown | Unwanted diffs | Warning before switching; Source mode keeps exact text; history keeps the old version |
| Agent and person edit the same file | Lost work | Revision checks, conflict banner, history |
| Same-user software reads the token | Unwanted changes | Access switch, history, trash; documented limit |
| Browser tab closed with unsaved edits | Lost edits | Warning on close; boards and ERDs autosave |
| Platform differences | Broken start or saves on Windows/macOS | CI runs the start script, CLI and a browser on all three systems |
| Large workspaces | Slow start or search | File and size limits; measure before optimizing |

## 14. Next backlog

1. ~~Run `start.bat` and the CLI on Windows.~~ Done.
2. ~~Ask Claude Code to follow `AGENTS.md` on the sample workspace and record the commands and results.~~ Done: [run record](docs/agent-runs/2026-12-25-claude-code/README.md). Next: the same with Codex.
3. Add board lock, distribute and layer order.
4. ~~Add an ERD index editor.~~ Done.
5. ~~Add a workspace graph panel.~~ Done: graph tab, impact focus and `jdc graph`. Traceability report: done, traceability tab and `jdc trace`.
