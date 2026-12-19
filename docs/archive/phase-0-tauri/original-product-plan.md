# J-D-C — Jethro’s Design Canvas: complete product and engineering plan

> Product name: **J-D-C — Jethro’s Design Canvas**. This is a proposed standalone product, not an instruction to change DLT or its technology stack. The DLT authentication example is only a test scenario.
>
> Status: planning document. None of the features below should be presented as implemented until they have been built and verified. Technology choices and file examples are proposals, not existing behavior.

## 1. Product outcome

Build a local-first **desktop application** where a full-stack developer can design and document an entire software system, visually explore how its parts connect, and let a coding agent create, read, update, and delete that project information without an MCP server while the app is running.

A user can start with a blank folder and produce requirements, decisions, user flows, frontend plans, an ERD, API contracts, architecture diagrams, reference images, implementation links, and test plans. The same information remains readable as local files. People can work visually; agents with appropriate local access can use a documented command-line interface (CLI) or edit the supported files directly.

**The differentiator:** connect the reasoning behind a system to its visual design and implementation, in a workspace useful to both people and coding agents.

**Completion scenario:** a user designs a sample application from requirements to ERD, architecture, API, UI flows, and verification plan; connects items to repository files; asks a local agent to create, inspect, change, and remove representative items while the app is open; sees those changes and their references correctly in the app; closes, reopens, moves, and exports the workspace without losing data.

### Product principles

1. **Local ownership:** project data lives in a user-selected local folder. No account, cloud, subscription, or network connection is required for core features.
2. **Visual and readable:** use Markdown for prose and documented text-based structured files for visual and semantic data. Never hide the only copy in an opaque database.
3. **One source of truth:** each item has one authoritative home; canvases reference shared items rather than silently duplicating them.
4. **AI-compatible by design:** every user-facing type has a documented, validated CRUD path, stable IDs, meaningful errors, and a way for a running app to reflect external changes.
5. **Truth has context:** show source, date, status, and unresolved decisions. A retrieved or AI-generated statement is not automatically true.
6. **Protect user work:** preserve unsupported data, detect conflicts, provide recovery, and make destructive actions understandable.
7. **Accessible and practical:** keyboard, screen reader, readable contrast, undo, search, and offline behavior are product requirements.

### Scope boundary

**In scope:** single-user desktop app, local storage, local coding-agent access, project design, editable documents and visual artifacts, import/export, Git-friendly files, and a complete sample design.

**Not required for the first complete local release:** accounts, hosted backend, cloud sync, shared online workspaces, live multi-user collaboration, proprietary hosted AI, a full IDE, production database administration, or deployment automation. These can be future initiatives, not prerequisites.

An AI model or external agent is not included automatically: the user provides an agent with permission to run local commands or access the workspace. Some sandboxed or remote agents cannot access the host filesystem or local IPC; no file format can remove that limitation. The app can be fully useful without AI.

## 2. Who it serves and common workflows

| User | Need | Example result |
|---|---|---|
| Solo full-stack developer | Understand a feature end to end | Requirement links to flow, ERD, API, UI plan, code, tests |
| AI-assisted developer | Give an agent structured, current project context | Agent queries the feature graph and proposes or applies a documented edit |
| Student or adviser | Explain a design without reading the whole codebase | Open a readable overview, inspect ERD, export a diagram |
| Maintainer | See decisions, changes, and uncertainty | Find an outdated decision and its affected feature links |

### Representative journey

1. Create or open a folder and initialize a workspace without altering existing source files.
2. Capture an authentication requirement and mark its status as draft.
3. Write a decision record, draw a login flow, design user and role tables, document an API request/response, and sketch the login screen.
4. Link the artifacts to one feature and add paths to implementation and tests when available.
5. Give a local coding agent the workspace path and CLI instructions. It reads relevant items, adds a password-reset note and flow node, changes a relationship, then removes a temporary note.
6. See the changes in the running app; inspect history or review where configured. Resolve any simultaneous edit rather than silently losing either version.
7. Reopen the workspace, validate links, export a human-readable package, and copy the workspace to another computer.

## 3. Inspiration and product boundaries

These are feature inspirations, not a claim of full parity or permission to copy branding or proprietary assets.

| Reference | Observed capability | What we adopt |
|---|---|---|
| [Obsidian Canvas](https://help.obsidian.md/plugins/canvas), [Backlinks](https://help.obsidian.md/plugins/backlinks), [Properties](https://help.obsidian.md/properties) | Notes, visual canvases, connected documents, structured properties | Local Markdown, backlinks, properties, file-linked cards, multiple views |
| [FigJam guide](https://help.figma.com/hc/en-us/articles/1500004362321-Guide-to-FigJam), [connectors](https://help.figma.com/hc/en-us/articles/1500004414542-Create-diagrams-and-flows-with-connectors-in-FigJam) | Shapes, stickies, sections, diagrams and snapping connectors | A usable visual design surface, groups, labeled connectors and templates |
| [VS Code Explorer](https://code.visualstudio.com/docs/editing/getting-started/userinterface), [search](https://code.visualstudio.com/docs/editing/codebasics), [source control](https://code.visualstudio.com/docs/sourcecontrol/overview) | Folder navigation, workspace search and change inspection | Folder-first workflow, search, external editor awareness, Git-friendly reviews |
| Word-like editing | Formatted document authoring and tables | Familiar editing controls and clear export; no promise of Microsoft Word feature or file-format parity |
| [JSON Canvas 1.0](https://jsoncanvas.org/spec/1.0/) | Open JSON representation of basic nodes and edges | Import/export or compatible subset where verified; our semantic ERD and richer objects need extra representation |

Design and UX should be original. Verify licenses and asset usage before incorporating third-party code, icons, or samples.

## 4. Complete feature catalog

Priority key: **Core** = required for the first complete local release; **Later** = valuable but not required for that release. Phases in section 10 place every Core group in build order.

### 4.1 Workspace, navigation, and files — Core

- Create, initialize, open, switch, close, and remove a workspace from recents without deleting its contents; open an existing repository folder.
- Explorer tree: expand, collapse, create, rename, move, copy, and delete project-managed files/folders; reveal in system file manager and open supported files in an external editor.
- Tabs, recent items, breadcrumbs, quick open, navigation history, bookmarks, and a command palette.
- Workspace-wide text search with result context, file filters and configurable exclusions; index only user-approved paths. Search by title, tags, type, status, and relationship.
- Detect changes made by external editors and agents. Show missing or moved references and help repair them. Do not automatically rewrite arbitrary source files.
- Attach existing Markdown and images; clearly distinguish a workspace-owned copy from a reference to an external location. Portable exports must include owned assets and report external dependencies.
- Multiple project workspaces, each isolated by its selected root. Workspace-level settings and local machine UI preferences have distinct homes.

### 4.2 Documents and knowledge — Core

- Markdown source editor and readable editing/preview experience for headings, paragraphs, lists, tasks, links, code blocks, blockquotes, images, and tables.
- Basic rich controls, keyboard shortcuts, find/replace, outline, autosave status, spellcheck where supported, undo/redo, and accessible document navigation.
- Properties: stable ID, title, type, tags, status, created/updated times, owner or author label, optional source references and review date. Dates and labels are claims, not verification.
- Links to documents, sections, canvas items, ERD objects, repository files, and URLs; backlinks and a broken-links report.
- Templates: product brief, requirement, feature, architecture decision, API contract, user flow, UI plan, test plan, glossary and meeting note.
- Preserve ordinary Markdown and unknown frontmatter. For unsupported formatting, offer source mode and prevent a visual editor save from silently removing content. Test exact supported round trips before enabling rich editing by default.
- Status vocabulary: `draft`, `proposed`, `approved`, `implemented`, `outdated`, `archived`; user-controlled, with no automatic claim that code matches a status.

### 4.3 Canvas and diagramming — Core

- Create multiple named canvases; zoom, pan, fit, selection, multi-select, drag, resize, duplicate, copy/paste, layer order, lock, group, align, distribute, snap, grid and minimap.
- Add text, sticky notes, shapes, simple lines, labeled and directional connectors, sections, document cards, links, images and references to structured artifacts.
- Connectors remain attached when objects move; support straight and elbow paths, labels, arrowheads and editable attachment points.
- Add visual hierarchy using color, borders, typography, grouping and labels; present a keyboard-accessible object list and alternative text for important images.
- Templates for mind maps, feature maps, user journeys, flowcharts, sequence-style flows and system architecture. System diagrams support actors, clients, services, stores, queues, boundaries, external systems, data-flow descriptions and trust-boundary annotations.
- Embed or reference a canvas in a document; export selected content or a full canvas as SVG/PNG and a printable PDF, with errors for unsupported items.
- Make diagram objects editable by users and agents. A rendered Mermaid image or generated screenshot alone does not satisfy editable diagramming.

### 4.4 ERD and domain modeling — Core

- Model entities/tables, descriptions, fields, data types, nullable/required, default, primary keys, foreign keys, uniqueness, indexes and check/business-rule notes. Allow conceptual models with undecided types.
- Model named relationships, source/target columns, cardinality and optionality on both ends; represent one-to-one, one-to-many, many-to-many through an explicit join entity where appropriate, self-relations and composite keys.
- Visual ERD view: create, edit, rename, move, connect and remove entities and fields; inspect relationships; filter/group by domain; diagram layout is separate from the entity definition.
- Validate duplicate identifiers, dangling references, incompatible declared relationship shapes and invalid cardinalities. Explain uncertainty; do not infer real database constraints solely from a drawing.
- Link entities and fields to requirements, API contracts, migration/source paths and decisions. Distinguish proposed design from observed implementation.
- Export a readable ERD and documented machine-readable model; support Mermaid ER export as a potentially lossy view. Import only a documented supported subset and report unsupported constructs. No production database changes or migration generation without a separate future decision.

### 4.5 Full-stack system design — Core

- Requirement records: problem, actors, acceptance criteria, priority, status, assumptions and sources.
- Feature map: dependencies and links among requirement, decision, flow, model, endpoint, UI plan, implementation and test evidence.
- Frontend design: pages/screens, navigation, states (loading, empty, error, success), component responsibilities, accessibility notes, responsive requirements and reference images. Low-fidelity wireframes use reusable shapes; this is not a full vector design tool.
- API contracts: endpoint name, method, path, description, request parameters/body, responses, error cases, authentication/authorization notes, version and example payloads; mark drafts. OpenAPI import/export is a later integration unless proven lossless for a specified subset.
- Architecture: service responsibilities, boundaries, integrations, deployment context, data flow, failure points and operational considerations as editable linked objects and notes.
- Verification plan: acceptance cases, test types, evidence links and manual checks. Track planned versus verified behavior without inventing test results.
- Decision log, risk/assumption register, glossary and questions. User-defined tags and relationships supplement the built-in vocabulary.

### 4.6 Search, graph, and traceability — Core

- Workspace graph with filtering by artifact type, status, tag and relationship; backlinks and per-item “used by” / “relates to” views.
- Relationship types: `requires`, `depends_on`, `implements`, `documents`, `tests`, `uses`, `references`, `decided_by`, `related_to`; directional semantics and custom labels are visible.
- Show unresolved, broken, external and possibly stale links. A stale warning is a prompt to review, not proof a feature is broken.
- Impact exploration shows reachable linked artifacts with the relationship path and depth; it must label results as **documented connections**, not a complete code dependency analysis.
- Provide a feature overview page and export a traceability report, including missing links and unresolved decisions.

### 4.7 Agent workflows and review — Core

- An on-demand, locally installed `j-d-c` CLI communicates with the running desktop app through local IPC. No MCP server, cloud service, or network listener is required.
- Discover workspace capabilities and JSON schemas; list, read, search, create, update and delete every supported artifact and nested object, including document bodies, canvas nodes/edges, ERD entities/fields/relationships, semantic links and assets.
- Agent operations use the same validation, concurrency checks and source-of-truth service as the UI. JSON output, stable IDs, useful errors, schema version and a `--dry-run` option make commands scriptable.
- Optional review-first mode produces a change set with before/after information for user approval; an explicitly enabled direct mode applies operations immediately, with local history. Clearly show the current mode. The CLI must be usable by a noninteractive coding agent once the user has configured access.
- A workspace-level `AGENTS.md` or generated agent guide documents CLI usage and data semantics; do not overwrite an existing `AGENTS.md`. Guidance is optional context, not an enforcement mechanism.
- Label AI-authored changes only when the client supplies a label; never imply reliable identity or AI provenance without verification. User-approved change application is not factual validation.
- Optional future model connectors and retrieval are separate from the core local agent interface. Full-text retrieval can be built locally; embeddings or remote model calls require explicit configuration and must not be described as guaranteeing truth.

### 4.8 Reliability, privacy, accessibility, export — Core

- Local-only by default: no analytics, remote model calls, remote assets, account checks or hidden network requests. Open external URLs only on user action. Show a clear opt-in before adding any network feature in future.
- Safe saves, change history, undo/redo within a session, recoverable local trash, backup/export, clear error reporting and recovery after interruption.
- Readable fonts, scalable UI, light/dark themes, adequate contrast, keyboard navigation, focus management and screen-reader labels. Provide a non-spatial outline/editor for canvas items and relationships.
- Export a portable workspace copy with assets, Markdown/JSON text and manifest; Markdown/HTML document export, SVG/PNG diagram export and PDF printing. Each export states its fidelity and omitted features.
- Support Linux, Windows and macOS as target platforms; ship each only after its own install, file-watching, IPC, keyboard, packaging and recovery checks pass. Start development on Linux; do not imply untested platforms work.

### 4.9 Later options, deliberately outside local release

Plugin ecosystem, cloud accounts, real-time collaboration, hosted agent/model integrations, reusable team libraries, advanced vector editing, native Word import/export, database introspection and migration generation, OpenAPI round trips, live code analysis, and automatic code generation. Each needs its own design, privacy, licensing, and validation decision.

## 5. Application architecture

```text
Human ──> React + TypeScript desktop UI ── Tauri IPC ──┐
                                                      │
Local coding agent ──> j-d-c CLI ── local IPC ├─> Rust workspace service
                                                      │      ├─ validate / permissions
External editor ─────> workspace files ── file watch ─┘      ├─ commands / revisions
                                                             ├─ link + search index
                                                             └─ safe disk writes
                                        Workspace folder: Markdown + JSON + assets
```

### Technology recommendations

- **Desktop shell and core:** Tauri 2 and Rust. The Rust service owns workspace access, validation, file operations, indexing and the local agent bridge. Tauri's [security model](https://v2.tauri.app/security/) separates the WebView and privileged core; define narrow commands and capabilities.
- **Frontend:** React, TypeScript and Vite. Use a state management library only if the evolving UI needs it; keep durable business rules in the core service, not only in React.
- **Canvas:** evaluate [React Flow](https://reactflow.dev/learn/concepts/building-a-flow) for nodes, edges and viewport. Prototype free-form selection, grouping, large boards, accessibility, exports and custom ERD nodes before adopting it. If it cannot support the whiteboard interactions, evaluate another canvas library; do not promise feature parity from a dependency alone.
- **Documents:** start with a source-preserving Markdown editor plus preview. Evaluate a rich editor such as Tiptap only after round-trip tests; its [Markdown extension documentation currently labels it beta](https://tiptap.dev/docs/editor/markdown/getting-started/installation). Preserve unsupported syntax instead of silently rewriting it.
- **Search/index:** start with a rebuildable local index, stored outside authoritative data or clearly marked as cache. SQLite is an optional local cache only if benchmarked and useful; it is not the only source of user data. Its [WAL documentation](https://www.sqlite.org/wal.html) describes concurrency and same-host limitations.
- **Validation:** versioned JSON Schema for interchange plus equivalent Rust domain validation for referential and business rules. Generate or share contracts where practical; test that CLI and UI report consistent errors.
- **Packaging/tests:** standard Tauri platform packaging and signing where available, Rust unit/integration tests, frontend component tests, and end-to-end desktop tests. Pin dependency versions at implementation and review licenses, maintenance and platform prerequisites.

No versions or exact library selections are guaranteed here; run a small technical spike and confirm documentation at the time implementation begins.

### Boundaries and responsibilities

| Layer | Owns | Must not do |
|---|---|---|
| UI | Interaction, transient selection, visual rendering, accessible alternatives | Invent persistence rules or silently overwrite external changes |
| Rust workspace service | Validation, revisions, commands, file watching, safe writes, access policy, search graph | Trust unvalidated WebView or CLI input |
| Agent CLI | User-facing commands and JSON output; requests to running service | Edit app internals or bypass validation in its supported mode |
| Workspace files | Authoritative portable content | Depend on a machine-specific cache to be readable |
| Cache | Search, backlinks and graph acceleration | Become the only record of project data |

## 6. Workspace format and data model

### 6.1 Proposed directory layout

```text
sample-project/
├── AGENTS.md                         # optional existing project instructions
├── src/                              # existing application code; not owned by this app
├── docs/
│   └── login.md                      # regular user-readable Markdown
└── .j-d-c/
    ├── workspace.json                # format version and workspace settings
    ├── catalog.json                  # IDs, types, paths and semantic links
    ├── boards/
    │   └── authentication.board.json
    ├── models/
    │   └── identity.erd.json
    ├── api/
    │   └── login.endpoint.json
    ├── assets/
    │   └── login-reference.png
    └── history/                      # local recoverable revisions; retention configurable
```

This is a proposed format, not yet a published specification. Make project data visible in the app even though the metadata directory is hidden by default. Document `.gitignore` guidance: project data and owned assets are shareable; transient cache, IPC descriptors and machine-specific preferences stay outside the workspace. History can be excluded from Git or stored in user data; do not claim it is a substitute for backups.

### 6.2 Ownership and relationships

- A Markdown file owns its prose; its catalog entry maps stable ID to path and metadata. A board card referencing it stores the ID and presentation only. Opening two cards edits the same document.
- An ERD model owns entities, fields, constraints and relations; board nodes reference model IDs and own placement. An endpoint file owns API contract fields. A visual connector owns a visual edge; a separately stored semantic relation owns traceability, unless explicitly marked as a view of that relation.
- Board notes with no document reference own their text in the board file. Converting one to a document is explicit and produces a linked card.
- Each workspace, artifact, entity, field, relationship, board node and edge has a stable generated ID. Display names and paths are mutable. IDs must be unique within their documented scope.
- Asset records refer to owned files by safe relative path, media type, size and content digest. Links outside the workspace are marked external and can break after moving the workspace.
- A source reference records target, optional location, observation date and user-supplied note. Status is user-managed. Paths to code are references; source code does not become design truth automatically.
- The semantic graph contains typed edges between IDs. On deletion, show inbound references and offer cancel, detach, or delete related references as an explicit operation. Never silently cascade-delete unrelated documents or source code.

### 6.3 Illustrative data

The following examples illustrate the proposed structure. Final names and schemas must be versioned and tested before public release.

```json
{
  "formatVersion": 1,
  "id": "board-auth",
  "title": "Authentication overview",
  "nodes": [
    {"id": "node-req", "type": "artifact", "ref": "doc-login", "x": 20, "y": 40, "width": 280, "height": 160},
    {"id": "node-note", "type": "note", "text": "Confirm session expiry", "x": 360, "y": 40, "width": 220, "height": 120}
  ],
  "edges": [{"id": "edge-1", "from": "node-req", "to": "node-note", "label": "open question"}]
}
```

```json
{
  "formatVersion": 1,
  "id": "erd-identity",
  "entities": [{"id": "entity-users", "name": "users", "fields": [
    {"id": "field-user-id", "name": "id", "type": "integer", "nullable": false, "primaryKey": true}
  ]}],
  "relationships": []
}
```

### 6.4 Format evolution and portability

- Publish schemas, examples, semantics, migration rules and a compatibility matrix. Every file carries a format version or inherits a documented workspace version.
- Open an unsupported newer version in read-only mode with a clear message. For older versions, make a backup, preview a migration and run an idempotent, tested migration; retain unknown fields where possible.
- Import JSON Canvas 1.0 only for its defined supported node/edge subset. Export a standards-compliant basic canvas where possible, with a loss report for semantic objects and unsupported visual features. No claim of complete round-trip compatibility until tested.
- Markdown remains readable in a normal text editor. Documents and diagrams are portable with their catalog and assets. Raw Markdown links and custom ID references need a documented mapping and explicit broken-link handling.
- Avoid declaring JSON and Markdown equally authoritative for the same text. Generated export files and caches are derived and may be rebuilt.

## 7. Agent CRUD without MCP: operational contract

### 7.1 Connection and scope

1. User opens a workspace in the desktop app and enables **local agent access**. The UI clearly shows the active workspace, access mode, and how to stop access. Default: disabled until enabled for that workspace.
2. The app starts a per-user local IPC endpoint: Unix domain socket on Linux/macOS; a named pipe with user-restricted access on Windows. No TCP port or browser-accessible server by default.
3. The app writes a discovery descriptor in an OS user-private runtime directory, containing protocol version, workspace ID, endpoint and ephemeral session credential. Use OS file and endpoint permissions; no credential in the project, logs, or command-line arguments. The CLI reads the descriptor using a workspace selector; two open workspaces do not share a selector or credential.
4. A local agent that can run the CLI with the same user permissions invokes commands. The CLI authenticates the session over IPC, validates responses, and returns machine-readable output. Same-user processes are not a strong security boundary; this feature is for a trusted local environment, not isolation from malicious software running as the user.
5. Disable access, close the workspace, or quit the app: close the endpoint, revoke the session credential and remove the descriptor. If the app is not running, CLI commands return `APP_UNAVAILABLE`; workspace files remain readable by ordinary tools subject to OS permissions.

If an agent runs in a restricted sandbox, container, remote machine, or has no ability to launch local commands, access may be unavailable. The user must grant the required local access or use an explicitly configured alternative; no MCP-free design can override its environment.

### 7.2 Draft CLI surface

Exact syntax is illustrative and must be finalized with a versioned `--help` and schema reference. `--json` provides stable structured results; write input via JSON file or standard input, not shell-interpolated text.

```text
j-d-c workspace list --json
j-d-c schema list --json
j-d-c item list --workspace <id> --type document --json
j-d-c item get --workspace <id> --id <item-id> --json
j-d-c search --workspace <id> --query <text> --json
j-d-c item create --workspace <id> --input <json-file> --json
j-d-c item update --workspace <id> --id <item-id> --if-revision <rev> --input <json-file> --json
j-d-c item delete --workspace <id> --id <item-id> --if-revision <rev> --json
j-d-c batch --workspace <id> --input <json-file> --dry-run --json
j-d-c changeset list --workspace <id> --json
j-d-c changeset submit --workspace <id> --input <json-file> --json
```

- `item` types cover document body and metadata; board, node, edge and group; ERD model, entity, field, constraint and relationship; endpoint; semantic link; and asset. Parent IDs and request schemas are mandatory for nested items. CRUD includes all editable properties, not just titles or screenshots. Binary assets use a scoped file-input operation and return an asset ID.
- `get` and list responses include IDs, type, parent, revision, relevant content, links and source location. Support pagination and bounded result sizes. `schema list` exposes supported types and protocol version.
- `create` returns ID and revision; `update` uses an explicit expected revision (or `ifAbsent` for creation); `delete` reports inbound links and requires an explicit handling policy. Provide a named restore operation for trash/history.
- `batch --dry-run` validates permissions, schemas, cross-references, revisions, intended effects and deletes without writing; apply uses the same checks. Conflicting revisions abort with structured `REVISION_CONFLICT`, current revision and a way to fetch both versions. An invalid nested operation aborts the batch.
- Review-first mode persists a proposed change set without applying it; app displays a human-readable diff and accept/reject. Direct mode applies authorized commands and displays history. The user chooses the mode; documentation must not claim automatic review in direct mode.
- Commands return structured error code, plain-language message, item ID/path where safe, remediation and nonzero exit code. Cover `APP_UNAVAILABLE`, `WORKSPACE_NOT_OPEN`, `ACCESS_DISABLED`, `INVALID_INPUT`, `NOT_FOUND`, `REVISION_CONFLICT`, `BROKEN_REFERENCE`, `PERMISSION_DENIED`, `IO_ERROR` and `UNSUPPORTED_VERSION`.
- Enforce user-selected workspace root, path canonicalization and symlink policy. API calls cannot write arbitrary paths or execute shell commands. Operating-system file permissions still permit a separately authorized agent to edit files directly; the app cannot prevent that.

### 7.3 Concurrent edits and external agents

- The workspace service is the single writer **for app and CLI operations**, serialized per workspace. Each object has a revision or content hash checked immediately before save. The UI keeps the last saved base and local unsaved edit separately.
- An external editor can bypass the service. Watch the workspace (with debounce and rescans on missed/overflowed events), validate changed files, update index and notify the UI. Ignore the app's own writes using expected hashes rather than timing alone.
- If an externally edited item is open and clean, reload it; if it is dirty, retain both versions, pause autosave for that item and offer compare/reload/merge or explicit overwrite. If a file is invalid or partially written, retain the last valid state, show an error, and retry when it changes; never replace the invalid file automatically.
- On rename/delete, match stable IDs when possible; unresolved file-path references become visible broken links. External edits to multiple files are not assumed atomic. Do not process an inconsistent intermediate state as a successful batch.
- Safe per-file writes: create a temporary file in the same directory, flush as supported, then atomically replace the target where the platform permits; detect and surface failures. This does **not** make multiple files atomic.
- For app/CLI batches spanning files, use a recoverable transaction journal with intent, old/new file hashes and staged files. Serialize commits, detect external interference, and on restart finish or roll back according to documented recovery rules. Verify actual platform behavior with crash-injection tests. If robust multi-file recovery cannot be guaranteed, reject the batch or split it into explicitly non-atomic operations; never promise database-like transactions without evidence.
- Provide undo/redo for local UI actions and persistent revision/trash restore for committed agent changes, subject to retention; avoid pretending one undo can safely reverse unrelated external edits.

### 7.4 End-to-end proof

A real local coding agent must run a scripted scenario while the app is open: discover workspace → create a document → read and update it → create ERD entity/field/relationship → add a board with linked nodes and edge → query links → delete a temporary object → observe app state → restart and verify persistence. Repeat with review-first mode, direct mode, concurrent unsaved edit, invalid input, missing app and disabled access. Record actual commands, outputs and screenshots/test logs. This proves a specific agent/environment, not universal compatibility.

## 8. UX outline

```text
┌──────────────────────────────────────────────────────────────┐
│ Workspace  | Search / command palette | Agent access status  │
├──────────────┬───────────────────────────────────┬───────────┤
│ Explorer     │ Tabs: Document | Canvas | ERD     │ Inspector │
│              │                                   │           │
│ documents    │ Active document or design surface │ properties│
│ canvases     │                                   │ backlinks │
│ models       │                                   │ sources   │
│ assets       │                                   │ history   │
├──────────────┴───────────────────────────────────┴───────────┤
│ Save / external changes / validation / local access status  │
└──────────────────────────────────────────────────────────────┘
```

First-run: explain local storage → select/create folder → initialize non-destructively → choose blank or sample workspace → create first note or canvas. Show exact storage location and what can be moved. Make agent access a separate explicit step.

Canvas users need direct manipulation and a nonvisual object list. Document users need both raw Markdown and a friendly view. The inspector changes with selection and always shows ID, source and edit status. A visible conflict indicator must not disappear until resolved.

## 9. Security, data safety, and privacy

- Treat Markdown, images, URLs, SVG, imported diagrams and CLI requests as untrusted content. Sanitize rendered HTML/SVG, restrict navigation and CSP, avoid executing embedded scripts, and do not fetch remote images automatically.
- Limit Tauri capabilities to required commands. Canonicalize paths, reject traversal and define symlink behavior. Never expose generic shell execution to the renderer or agent protocol.
- Agent bridge permissions: local authenticated endpoint, workspace-scoped commands, explicit enable/disable, read/write/review mode, session revocation and audit of actions. A same-user malicious process may still read local data or session credentials; document this limit.
- Do not include secrets in logs, exports, support bundles, sample workspaces or Git-tracked settings. Show what files are included before export. Agent/model use may transmit data depending on the user's separate agent configuration.
- Require confirmation in UI for irreversible deletion; favor recoverable trash. Set retention/size limits with a warning before pruning. Explain that local history can contain deleted sensitive content.
- Test disk full, permissions denied, process termination during save, corrupted JSON, malicious paths, oversized input, symlink escapes, stale revisions and backup restoration.

## 10. Implementation plan: from zero to a complete local release

Each phase produces a working increment. Phase numbers are sequencing, not percentage estimates. No feature is complete until its acceptance gate passes. Build on Linux first and verify other supported platforms individually.

### Phase 0 — Discovery and project foundation

1. Create a new repository outside the DLT application; select license and contribution policy. Write README, product scope, architecture decision records and agent guidance without overwriting existing instructions.
2. Validate Tauri/Rust toolchain, React/TypeScript, desktop packaging and local file access on development machine. Run a small prototype for canvas interactions and Markdown round-trip limitations.
3. Define design vocabulary, sample workspace, schema version strategy and accessibility baseline. Review third-party licenses and choose maintained libraries after spikes.

**Gate:** minimal signed-or-clearly-unsigned development build opens, closes and runs offline; documented platform/toolchain steps are reproducible; library tradeoffs and unresolved choices are recorded.

### Phase 1 — Workspace and resilient storage

1. Implement workspace creation/opening, explorer, tabs, settings separation, workspace manifest, owned assets and schema validation.
2. Implement safe per-file saves, stable IDs, revisions, external-change detection, local history/trash and recovery.
3. Add Markdown source editing, preview, search, document links, simple properties, templates and accessibility basics.

**Gate:** create/open/rename/move/delete/restore documents; edit externally while open, resolve dirty conflict, interrupt saves and reopen with no silent data loss; copy folder and open it elsewhere.

### Phase 2 — Canvas and visual thinking

1. Implement boards, view controls, notes/shapes/groups/images, connectors, selection and keyboard-accessible object list.
2. Link board cards to documents and local files; persist layout separately from linked document content.
3. Add export, canvas templates, source validation and basic JSON Canvas interoperability with loss reporting.

**Gate:** build an editable user flow, save/reopen it, move connected items, modify a linked document once and see both views update, export and verify documented import behavior.

### Phase 3 — Domain, API and architecture design

1. Implement domain/ERD schema and visual editor for entities, attributes, keys, cardinality, relationships and constraints.
2. Add API contracts, architecture and UI flow templates, low-fidelity wireframe primitives, requirements, decisions and test plans.
3. Add validation, graph/backlinks, traceability and feature overview.

**Gate:** create a sample feature with at least two related entities, composite/optional cases, API input/output, UI states and linked decisions/tests; save/reopen and flag broken references and invalid relationships.

### Phase 4 — Local agent integration

1. Implement local IPC lifecycle, user-scoped access controls, discovery, session credential, workspace selection and CLI schemas.
2. Implement complete CRUD for all supported content and nested types through the same service used by the UI, plus revisions, dry-run, direct/review modes and structured errors.
3. Implement journaled multi-file changes and crash recovery, or restrict operations until recovery is verified. Generate a non-destructive agent guide and sample commands.

**Gate:** execute every scenario in section 7.4 with an actual local agent, including conflict and disabled access; verify changes appear live and survive restart. Test endpoint revocation and no unexpected network listeners.

### Phase 5 — Polish, reliability and release

1. Finish accessible keyboard workflows, offline operation, performance work, exports, backup/restore, repair tools and error UX.
2. Run the full sample-system acceptance scenario and platform-specific packaging checks. Fix all release-blocking bugs and document known limitations.
3. Publish versioned schemas, CLI guide, user guide, security reporting process, release notes, install/uninstall instructions and license notices.

**Gate:** every Core item in section 4 has a corresponding test or manual evidence; complete release checklist in section 12. Only publish builds for platforms that pass their own checks.

## 11. Testing strategy and measurable acceptance

### Layered verification

| Layer | What to verify |
|---|---|
| Rust unit tests | IDs, validation, relationship rules, path policy, revisions, schema migration, errors |
| Integration tests | Workspace service, CLI IPC, permissions, journaling, search and file watcher behavior |
| Frontend/component tests | Editor actions, keyboard/focus behavior, graph and conflict states |
| Desktop end-to-end | Create/save/reopen/export/restore and live external-agent workflows in the actual packaged shell |
| Manual accessibility | Keyboard-only navigation, screen-reader labels, contrast, zoom and non-spatial canvas alternative |
| Platform | Install, open local workspace, watch changes, use IPC, close/reopen and uninstall on each released OS |
| Recovery/security | Crash injection, malicious paths/content, stale edits, disk errors, no unapproved network activity |

### Acceptance matrix for the complete local product

| Requirement | Evidence required |
|---|---|
| Design a full system | Saved sample includes requirement, architecture, flow, ERD, endpoint, UI plan, decision and test plan with working links |
| Visual editing | Create/edit/delete and reopen every advertised canvas object; connectors survive movement |
| Documents and portability | Markdown opens in normal editor; workspace folder plus assets opens on another machine; unsupported content is preserved or editing is blocked |
| ERD quality | Keys, optionality, cardinalities, composite and self-relations round-trip; validator catches dangling IDs |
| Agent CRUD without MCP | Real local agent uses CLI against running app to create/read/update/delete each supported category; app reflects and persists changes |
| Safe concurrent work | Dirty UI plus external and CLI edits show conflict and preserve both versions; revision checks reject stale writes |
| Recovery | Interrupted writes and batch commit recover to documented valid state; backup restores owned assets and links |
| Offline/privacy | Repeat core workflow with network disconnected and observe no external requests when network is available |
| Accessibility | Complete core authoring and navigation with keyboard and non-spatial alternatives; document tested assistive technology |
| Platforms | Each advertised installer passes its own platform gate; failures remain explicitly unsupported |

Performance targets are **initial budgets**, not measured claims: on the agreed reference machine, open a 1,000-document sample within 5 seconds after indexing; keep simple canvas interactions responsive on a 500-node / 750-edge board; complete ordinary local search within 1 second after warm indexing. Record hardware, sample sizes and percentiles in benchmarks. If missed, profile and adjust the design or explicitly revise the budget rather than claim success.

## 12. Release readiness checklist

- [ ] All Core capabilities in section 4 are implemented and individually mapped to acceptance evidence.
- [ ] Full representative system-design workflow passes on the packaged app.
- [ ] CLI covers all editable data categories and nested objects; local agent proof passes in review and direct modes.
- [ ] Document and structured-file formats are versioned, published, validated and covered by migration/round-trip tests.
- [ ] Save conflicts, external edits, invalid files, crash recovery, backups and restores are tested.
- [ ] Offline behavior, local access controls, untrusted content and privacy claims are verified.
- [ ] Accessibility, performance, exports, file watcher and IPC are tested on every advertised platform.
- [ ] Documentation, open-source licenses, contribution instructions and honest limitations are ready.

## 13. Risks and decisions to settle

| Risk | Consequence | Mitigation / decision |
|---|---|---|
| Project is too broad | Endless partial editor | Ship phases behind their gates; maintain the complete local-release acceptance scenario |
| Rich editor loses Markdown constructs | User data loss | Source mode first; round-trip fixtures and unsupported-content protection |
| File changes collide | Lost human/agent edits | Revisions, watcher, conflict UI, serialized service writes, documented journal recovery |
| Canvas library cannot handle freeform design | Rebuild required | Prototype real interactions and accessibility before committing |
| Custom format becomes a trap | Users cannot leave or agents cannot understand | Markdown + documented versioned JSON, open schemas, compatibility tests and exports |
| Diagram differs from implementation | Misleading decisions | Source/status/provenance, explicit verification evidence, no automatic truth claim |
| Direct local access is overestimated | Agent cannot connect from sandbox or remote host | Document OS/process/permission boundary; test actual target agent |
| Same-user IPC is overtrusted | Local malicious process can impersonate a client | OS restrictions, session credentials, narrow permissions, explicit limitation |
| Large workspaces slow down | Poor experience | Rebuildable index, lazy loading, canvas virtualization if proven necessary, measured budgets |
| Multi-platform packaging differs | Broken release on some OS | Separate platform gates and explicit support status |

**Decisions that can wait until implementation:** project name/license; exact canvas and editor libraries; JSON Schema organization; project history retention; precise CLI syntax; starter theme; platform release order after Linux. These do not block creating the repository and running technical spikes.

## 14. First implementation backlog

1. Create a standalone repository and document the product outcome, scope, and local-only promise.
2. Scaffold Tauri + React + TypeScript; verify a Linux build opens offline.
3. Implement select/create workspace and save a versioned manifest in a temporary test folder.
4. Implement one Markdown document's create/read/update/delete, atomic-save error handling and reopen test.
5. Implement one board with text nodes, edges and saved coordinates; reopen it and edit the saved file externally.
6. Prototype the local agent bridge with workspace discovery, `get`, revision-checked `update`, error handling and a live UI refresh. Prove an actual agent can use it in the target environment.
7. Record findings and refine the full schemas and phase plan before scaling to every artifact type.

The first backlog item begins implementation; this planning document itself does not create the application or claim any release is complete.
