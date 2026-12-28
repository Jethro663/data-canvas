<p align="center">
  <img src="docs/assets/banner.svg" alt="J-D-C: Joint Data Canvas" width="640">
</p>

```
 ╔══════════════════════════════════════════════════════════════════════╗
 ║  J-D-C  v0.2.0                                    640x480  16 COLORS ║
 ║  One folder. Plain text. Your computer. That is the whole covenant.  ║
 ╚══════════════════════════════════════════════════════════════════════╝
```

> *"An idiot admires complexity. A genius admires simplicity."* (Terry A. Davis)
> So this program keeps your designs in **one folder** of plain Markdown and JSON.
> Copy it. Zip it. Put it in Git. Open it in Notepad. It does not care. It is a folder.

**Your coding agent proposes. You decide, on the diagram.**

J-D-C keeps design documents, system diagrams and ERDs in one folder on your computer. Claude Code, Codex or another agent can work in it through a small command, `jdc`. What it changes that way waits until you keep it or reject it, piece by piece. The machines serve the operator. Not the other way around.

- **Free.** MIT licensed. There is no paid plan.
- **Local.** It listens on `127.0.0.1` and nowhere else, like a proper program. No cloud, no telemetry.
- **No account.** You open a folder. That is the sign-up.
- **No 3-file limit.** Code stops being listed after 20,000 files. Documents and boards never do. That is a safety stop, not a price tier.

![An agent's proposal in the review screen: its reasons on top, and the shapes it added glowing green on the system diagram](docs/site/img/review.jpg)

```sh
git clone https://github.com/Jethro663/data-canvas && cd data-canvas
./start.sh examples/sample-design      # Windows: start.bat examples\sample-design
```

That needs Node.js 20 or newer, nothing else, and opens the project from the tour below. Or skip the terminal and [**download the desktop app**](https://github.com/Jethro663/data-canvas/releases/latest) for Windows, macOS or Linux.

---

## ▓▓ THE TWO-MINUTE TOUR ▓▓

**1. Write and draw.** Requirements and decisions are Markdown. Boards and ERDs are drag and drop. They link to each other, so a shape on a board can open the requirement behind it.

| Document | ERD |
| --- | --- |
| ![A requirement with acceptance criteria](docs/site/img/document.jpg) | ![Tables joined by crow's-foot lines](docs/site/img/erd.jpg) |

**2. The agent works.** It reads the project, makes its changes with `jdc`, and submits them with its reasons. Your files have not changed yet.

**3. You review.** Here the agent added an email alert, which is good, and a table nobody needs. Reject the table, say why, apply the rest.

![The proposed table is greyed out and set to Reject, with a reason typed below it](docs/site/img/review-reject.jpg)

**4. The timeline remembers.** One entry: what changed, why, the risks, and what you refused. The next agent reads it before it starts.

![A timeline entry with the reason, a decision, a risk and the rejected table](docs/site/img/timeline.jpg)

**5. The code changes, and the canvas notices.** Keep the canvas in the folder that holds the code. Here somebody added a column and told nobody. The scan found it. On a project with no canvas yet, the same scan drafts one for you to review.

![The code scan lists the column users.locked_until, which is in the code and not on the canvas](docs/site/img/scan.jpg)

Not sure how to build it in the first place? The [Library](#library) has eight architectures to step through and copy.

Every picture is the real app. [`docs/site/shots.mjs`](docs/site/shots.mjs) takes them, playing the agent with the same commands an agent uses. The longer tour is a web page: open [`docs/site/index.html`](docs/site/index.html) from your copy. It has no JavaScript and 16 colors.

## ▓▓ WHAT IT DOES ▓▓

| Area | What you get |
| --- | --- |
| Documents | Markdown files with **Read**, **Source** (code editor), **Split** (source + live preview) and **Write** (Word-like rich text with toolbar, tables, checklists and images) modes. Type, status and tags live in the file's frontmatter. Outline, `[[item-id]]` links and Markdown links between items. Templates for requirements, decisions, API specs, test plans, UI plans, meeting notes and glossaries. |
| System design boards | Drag-and-drop canvas: services, databases, clients, queues, storage, external systems, actors, decisions, notes, groups and trust boundaries. Labelled connectors that go around shapes and keep apart, alignment, templates, **Arrange** to give every shape a sensible place (one undo step), and cards that link to documents. A keyboard object list (Alt+O) lets you select, rename, connect and delete without a mouse. Export PNG, SVG or Mermaid. |
| Keys and right click | The same on boards and ERDs. Undo, redo, copy, cut, paste, duplicate, select all and delete work as everywhere (`Ctrl+Z`, `Ctrl+Shift+Z`, `Ctrl+C`, `X`, `V`, `D`, `A`, `Delete`); arrows move, `F2` renames, `Esc` selects nothing, `Shift+1` shows everything, and on a board `Ctrl+G` / `Ctrl+Shift+G` group and ungroup. Copies go to other boards or ERDs too, and a copied table keeps its foreign keys. Right-click empty space to add something right there, or a shape, table or line for what you can do with it. Pasting `CREATE TABLE` code onto an ERD opens the import. |
| ERDs | Entities with typed fields, primary/unique/not-null flags and foreign keys. Draw a relationship by dragging between fields; crow's-foot notation; one-to-one, one-to-many and many-to-many (with a "create join table" helper). Indexes (ordinary, unique, full-text) with ordered columns. Problems list (missing primary key, broken references, bad indexes). **Import MySQL**: paste `CREATE TABLE` code or choose a dump file and get the ERD, as a new file or added to the open one; it shows what it will leave out before it creates anything. Export MySQL DDL (also `jdc item sql <erd>`), Mermaid, a Markdown document, PNG or SVG. |
| App shell | VS Code style layout with every button on top: menus and project views in the title bar, panels above the side bar, and the open file's actions beside its tab. Explorer with drag-and-drop and keyboard, quick open (`Ctrl+P`), command palette (`Ctrl+Shift+P`), search (`Ctrl+Shift+F`), tabs, split editor (`Ctrl+\`), links, problems, history and trash panels, dark (Material Oceanic, the default) and light themes. The look is one stylesheet, `src/index.css`. |
| Workspace graph | One canvas showing every document, board and ERD and how they link: typed links from `links.json` plus `[[id]]` mentions, Markdown links and board cards. A big workspace opens at a size you can read; the small map and **Find an item** take you around it. Point at a card to see its full name and what it links to. Filter by type, focus on one item to see what it touches (1 to 3 links away), spot broken links and unlinked items, double-click to open. Export PNG or SVG. |
| Traceability report | One card per requirement, unfinished ones first, each with the same three stops: implemented, tested, criteria checked. A gap is an empty dashed ring. Below them are the loose ends: test plans that test nothing, broken links. Only typed links count; a mention is not a test. Export Markdown or CSV (also `jdc trace --format md`). |
| Code and packs | Keep the code in the same folder and pin the files that build an item to it, or only one function of a file. When it changes, the item is marked **stale** until you or an agent say it is still right. The **Code** panel also shows what a change touches: what to read again, what may break, which tests to run. **Make a pack** gives one Markdown file with the item, what it links to and its code, inside a token budget, to paste into any agent. |
| Build this | Right-click a box on a board, press **Build this…**, and Claude Code or Codex on your own computer writes its code, with your own account and its limits. You first see the folder, the command and the text it gets. New files are pinned to the box and the result waits in **Review**. |
| Code scan | Reads the code in the folder and drafts a board of its parts, an ERD of its tables, a list of its API routes and the pins between them. The draft waits in **Review**, where you keep or reject each part. Later the same scan compares: tables, columns, routes and parts that are in the code and not on the canvas, or the other way round. Tick what the canvas should take over, ignore what you planned that way, or copy the list for an agent. See [what it can and cannot read](#code-scan). |
| Share | **File > Export** saves the whole project as one HTML file: every document, board and ERD, the images in documents, the graph and the traceability report. Anyone can open it in a browser, on a phone too, without this app or the internet. It reads like an editor: list on the left, tabs, outline, search (`/`), and dark, light and book themes. It leaves out `AGENTS.md`, `CLAUDE.md`, other files, history and trash. It is a copy to read, not to edit. |
| Safety | Every overwrite keeps the previous version in `.jdc/history/`: the newest 20, then one per hour of work. Deletes go to `.jdc/trash/`, also when another program deletes a document, board or ERD while the app is open. If a file changes on disk while you have unsaved edits, you choose: compare, load theirs or keep yours. |
| Agents | The `jdc` CLI, the same access as MCP tools (`jdc mcp`), an `AGENTS.md` written into each workspace, an on/off switch for agent access and a log of recent changes by you, agents or other programs. |
| Review | Changes an agent makes wait until you have looked. New shapes glow on the board, changed fields light up in the ERD, changed text shows before and after. Keep or reject each piece, or send it all back with a note. |
| Timeline | What changed and why, like Git history in plain words. When you keep an agent's changes, the app writes one entry: what changed, which agent, its reasons, decisions and risks, and what you did not want. **Note this** above an open item writes one about your own work. Agents read it with `jdc timeline` before they start. |

## ▓▓ RUN IT ▓▓

### Desktop app

One window. No Node.js. No browser packed inside: it is a Rust program that draws the interface with the engine your system already has. Download it from the [latest release](https://github.com/Jethro663/data-canvas/releases/latest), or build it yourself with [Rust](https://rustup.rs/), Node.js and [Tauri's system packages](https://v2.tauri.app/start/prerequisites/):

```sh
npm ci && npm run build
npm ci --prefix desktop
npm run dist --prefix desktop        # installers for this system, in desktop/target/release/bundle/
```

| System | File | Note |
| --- | --- | --- |
| Linux | [`.deb`](https://github.com/Jethro663/data-canvas/releases/latest/download/data-canvas-linux.deb) (Ubuntu 22.04, Debian 12 or newer) or [`.AppImage`](https://github.com/Jethro663/data-canvas/releases/latest/download/data-canvas-linux.AppImage) (others) | The `.deb` is small and uses the system's WebKitGTK. The AppImage is large because it brings its own. |
| Windows | [`.exe` installer](https://github.com/Jethro663/data-canvas/releases/latest/download/data-canvas-windows.exe) | Uses Microsoft's WebView2, which Windows 11 and updated Windows 10 have; otherwise the installer downloads it. Not code-signed, so SmartScreen warns: **More info**, then **Run anyway**. |
| macOS | [`.dmg`](https://github.com/Jethro663/data-canvas/releases/latest/download/data-canvas-macos.dmg) (Apple silicon and Intel, macOS 11.3 or newer) | Not notarized, so macOS blocks the first start: allow it in **System Settings > Privacy & Security**. |

The bar on top is the window's own title bar, like in VS Code: drag it, double-click it to maximize, and find minimize, maximize and close at its right end. On macOS the round buttons stay on the left.

Start it from your applications menu, or with a folder: `data-canvas ~/designs/my-project`. Recent folders and window size are kept in your app-data folder (`~/.config/data-canvas`, `%APPDATA%\data-canvas` or `~/Library/Application Support/data-canvas`). The `jdc` command for agents is there too, in `bin/`: a small Rust program with the same commands. There is no auto-update: install a newer file over the old one.

### From source, in your browser

You need [Node.js](https://nodejs.org/) 20 or newer. That is the only commandment. Nothing is installed globally. The first run installs packages, builds the interface and downloads the service, a Rust program of about 3 MB (about a minute); later runs start at once and need no network.

The download comes from this repository's [releases](https://github.com/Jethro663/data-canvas/releases), built by GitHub from the same source as your copy. It exists for 64-bit Linux (Ubuntu 22.04, Debian 12 or newer), Windows and macOS (Intel and Apple silicon). On anything else, or after you change the service yourself, the start script builds it, and then you need [Rust](https://rustup.rs/) and a C linker.

**Linux / macOS**

```sh
./start.sh                       # opens the last workspace, or a welcome screen
./start.sh ~/designs/my-project  # open (or create) this folder as a workspace
./start.sh --rebuild             # rebuild the app after pulling changes
```

**Windows** — double-click `start.bat`, or from a terminal:

```bat
start.bat C:\designs\my-project
```

The app opens in your browser at `http://127.0.0.1:4848/` (or the next free port). It only listens on your own computer. Stop it with `Ctrl+C` in the terminal.

Options: `--port 4900`, `--no-open` (do not open a browser), `--init` (make the folder a workspace without asking), `--name "My project"`.

Try the sample: `./start.sh examples/sample-design` (a sign-in feature with a requirement, decision, API spec, test plan, system board and ERD).

## ▓▓ THE WORKSPACE FOLDER ▓▓

```
my-project/
  AGENTS.md               instructions for coding agents (written once, and only if you have none)
  jdc/                    everything the app makes; put it in Git
    jdc.json              workspace name and format version
    links.json            typed links between items (implements, tests, depends_on ...)
    docs/*.md             documents, with id/title/type/status/tags frontmatter
    boards/*.board.json   system design boards
    models/*.erd.json     ERDs
    assets/               images used by documents and exported diagrams
    pins/*.json           code pinned to an item, one file per item
    timeline/             one Markdown file per timeline entry; the app adds to it and does not rewrite it
  .jdc/                   the app's own data; its .gitignore keeps it out of Git
    history/              previous versions (safe to delete to save space)
    trash/                deleted files, restorable from the Trash panel
    review/               an agent's changes that wait for your review, and your last decision
```

One folder. It does not squat in your root.

Projects from before `jdc/` have these folders in the top folder. They keep working. The Explorer offers to move them: **Move them…** first shows what moves, what stays and why. Only files that are surely J-D-C's move, so your own `docs`, `models` or `assets` stay where your code expects them. Old versions, the trash and links follow. A file called `jdc` in the top folder blocks the folder; then the old places are used.

You can open any existing folder. Markdown files without J-D-C frontmatter still open and can be given an id later; unknown files are left alone. Item ids never change, so links survive renames and moves. An id is forever.

## ▓▓ LET A CODING AGENT WORK IN IT ▓▓

1. Start the app on the workspace.
2. Open the **Agents** panel (robot icon) and copy the prompt into Claude Code, Codex or another agent. It points the agent to the workspace's `AGENTS.md` and the `jdc` command.

The agent then uses commands such as:

```sh
jdc status
jdc search "password reset"
jdc item get doc-signin01                       # content, revision ("rev"), links
jdc item create --type doc --title "Reset flow" --kind requirement
jdc item meta doc-signin01 --status approved
jdc item patch board-signin01 --if-revision <rev> --ops '[{"op":"add","collection":"nodes","value":{"kind":"queue","label":"Email queue"}}]'
jdc item sql erd-identity01 > identity.sql      # MySQL DDL, indexes included
jdc link add doc-test01 tests doc-signin01
jdc graph --focus doc-signin01 --depth 2         # everything within two links of the requirement
jdc trace                                        # requirements nothing implements or tests, and other gaps
jdc pin add doc-signin01 src/auth/signIn.ts      # this code belongs to that item
jdc pin add doc-signin01 "src/auth/session.ts @ createSession"  # only this function of the file
jdc pin add board-signin01 src/auth/login.ts --box api       # this code belongs to one box of that board
jdc pin list --stale                             # items whose code changed since they were last checked
jdc impact src/auth/session.ts                   # what to read again, what may break, which tests to run
jdc pack doc-signin01 --mode fix --budget 32k    # one Markdown file: the item, its links and its code
jdc problems
jdc timeline --limit 5                             # what changed lately, and why
jdc review submit --title "Password reset" --why "..." --wait  # done: ask for your review and wait for the answer
```

Use the full path to `jdc` (`jdc.exe` on Windows), which the Agents panel shows: in `bin/` when you run from source, in the app-data folder for the desktop app. Every command prints JSON unless it exports text (`pack`, `item sql`, `trace --format md` or `csv`). Writes must pass the revision the agent last read, so an agent never silently overwrites newer work. No clobbering. Not on my watch; structural mistakes such as an edge to a missing node are refused before anything is saved. Turning agent access off in the Agents panel blocks the CLI immediately.

An agent can also edit the files directly. The app notices and records those changes, but the CLI is safer because it validates first.

### Connect over MCP

MCP is a standard plug between agents and tools. With it, an agent sees ready-made tools such as `read_item`, `edit_diagram` and `submit_work`, and does not have to learn the commands. Run this once in a terminal; the Agents panel shows it with the right path:

```sh
claude mcp add --scope user data-canvas -- "/path/to/jdc" mcp
```

Then start a new Claude Code session, and `/mcp` lists `data-canvas`. For another agent, add a local (stdio) server with the command `/path/to/jdc` and the argument `mcp`; for Codex that is `codex mcp add data-canvas -- "/path/to/jdc" mcp`.

- **Same rules.** Changes wait in Review, writes need the revision the agent last read, and the agent access switch turns the tools off too.
- **Local.** The agent starts `jdc mcp` itself and talks to it through standard input and output. No port, no account, no cloud. The app must be running.
- **Right project.** The app shows one project at a time. When the agent was started in another J-D-C project, the tools refuse and say which one to open.
- **What it leaves out.** History, trash, moving files and exports stay in `jdc` and the app.

### Code, packs and stale marks

- **Pins.** Drag a file from the Explorer onto the Code panel, type part of its name there, or use `jdc pin add`. J-D-C remembers a fingerprint of the file. Line endings do not count as a change, and a file that only moved is found again.
- **Part of a file.** Press **Pin only a part of this file** next to a pinned file and pick a function or class, or type a piece of the line where the part starts. Then only a change in those lines counts, and a pack holds only them. On the command line this is `"src/auth.ts @ loginUser"`, and `jdc pin parts <file>` lists the names. No line numbers: code moves. When a function gets a new name, the Code panel asks where it went and points at the one with the same code. A function that moved to another file unchanged is found again.
- **Stale.** An item is stale when its pinned code changed or is gone. Read the item, correct it if needed, then press **Still right** (`jdc pin check`). Nobody types a status, so nobody can forget to.
- **Pack.** Three modes: *build*, *fix* and *review*; the last two include the code of the tests. First comes the item, then pinned code, linked items, and code found by the item's words and API routes. A file that is too long becomes an outline of what it defines. What did not fit is listed.
- **Secrets.** Files such as `.env` and private keys never go into a pack, and values that look like passwords, keys or tokens become `[removed]`. No filter knows every secret, so read a pack before you send it to anyone.
- **Limits.** Imports, definitions and the ends of functions are found with patterns and brackets (`desktop/core/src/code-rules.json`, `parts.rs`), not a compiler. They cover the common languages and can miss code that is loaded by a computed name. In C#, Java and Kotlin a file counts as using the files whose types it names, so calls of C# extension methods are missed. Files over 400 KB and what `.gitignore` names are left out. Token counts are estimates.

### Build this

Right-click a box on a board and press **Build this…**. An agent then writes the code for it. The agent gets the text of the box, what it connects to, the notes beside it, its pinned code and the items linked to it.

- **You need** [Claude Code](https://code.claude.com/docs/en/setup) 2.1.221 or newer, or [Codex](https://learn.chatgpt.com/docs/codex/cli) 0.100 or newer, installed and signed in. The dialog says what is missing. If the app does not find the program, put its full path in `JDC_CLAUDE` or `JDC_CODEX` and start the app again.
- **Before it starts** you see the folder, the command and the text. Nothing runs until you press **Start build**. A build can only be started there: not with `jdc`, not with the MCP tools, and in the desktop app not from a browser either.
- **What it may do.** Claude Code may write files in the folder. A command that would need your OK is refused and listed, unless your own Claude Code settings allow it. Codex works inside its own sandbox. The app never turns these checks off. Agent settings inside the project (`.claude`, `.codex`, `.mcp.json`) can start programs, so they are left out unless you tick the box for them.
- **While it runs** the status bar shows it. Click there to follow it or to press **Stop**. One build runs at a time. Closing the app stops it.
- **Afterwards** up to 20 new files are pinned to the box, and the result waits in Review. The code itself is already in the folder, as with any agent. A stopped or failed build leaves its files too. Use Git to go back. What you change in the code while a build runs counts as the build's.
- **Send back** a result with notes, then press **Build this…** on the box again: the agent gets your notes.

### Code scan

Open the folder that holds your code. When it has no board or no ERD yet, a line at the top says what the scan found: press **Review the draft**, then keep what is right. Nothing is on the canvas or in the graph until you keep it. You can also start a scan from the start page, the **Code** panel or the command palette. Nothing is run, and nothing leaves your computer: the scan reads the code as text.

| It drafts | From |
| --- | --- |
| Tables | SQL files (MySQL, PostgreSQL, SQLite, SQL Server), `CREATE TABLE` inside code, Prisma, Rails `schema.rb`, Diesel, Drizzle, Laravel and Knex migrations, Django, SQLAlchemy, SQLModel, EF Core, TypeORM, JPA, Mongoose, Sequelize, and SQLite database files (`.sqlite`, `.sqlite3`, `.db`, `.db3`, `.s3db`) |
| API routes | Express and routers like it, Next.js, SvelteKit, Nuxt, NestJS, Flask, FastAPI, Django, Spring, ASP.NET, Laravel, Rails, common Go and Rust routers |
| Parts | Folders, the imports between them, and packages for databases, queues and outside services that it knows |

A text reader misses things, so the app says where it is unsure:

- A dashed line on the board is a guess: one side mentions an address that the other answers.
- A board drafted by an older version can look cramped. Press **Arrange** above it.
- A route whose full address could not be worked out is marked in the list.
- `Code scan: what to check` lists what was skipped, and what no scan can know, such as why the parts are split this way.
- "No differences found" covers names, types, routes and connections. It does not say that your text is still right. That is what the **stale** mark asks when a pinned file changes.
- From a SQLite file the app reads how the tables are defined and never a row, also when `.gitignore` names the file. The code counts more than the file: when the code defines most of its tables, the others are only listed, because they may be left over.
- What only the canvas has is never ticked for removal, unless an earlier scan drew it. It may be a plan.

Once something from a scan is on the canvas, the app compares again after each change and shows the number of differences on the **Code** button. It changes nothing by itself. A project that takes longer than 1.5 seconds to read is compared only while the **Code scan** tab is open.

### Library

The **Library** button at the top right opens eight architecture examples: layers, modular monolith, cache-aside, background jobs, sign-in, event-driven, microservices and CQRS. All of them build the same small shop, so only the architecture changes. Step through a request on the diagram, then watch the version where it goes wrong.

**Use this** copies an example into your project as a guide, a board, a flowchart and usually an ERD. They are ordinary files. Change them, break them, delete them. The examples are written for this app and link to the sources. Reading works offline; the links need the internet.

### Review

Review is on by default. What an agent changes with `jdc` goes to a draft, and your files stay as they are. The agent itself sees its draft, so it can keep building on its own changes. The **Review** button at the top right shows how many files are waiting.

- **Keep or reject each piece.** A piece is one shape, one line on a board, one field, one table, one link or one passage of text. What a shape says and where it stands are two pieces, so you can keep the new text and reject the move. Pieces that need each other move together: reject a table and the relationship to it goes too.
- **Overlaps.** When your choices would put one shape or table on top of another, Review says which ones before you apply.
- **Apply** writes what you kept, through the same history as every other save. What you rejected is dropped.
- **Code shows beside the canvas.** In a Git project, Review also lists the code files that changed since the agent started, with their changed lines, under the item they are pinned to. Files without a pin come below. The agent has already written these files, so there is no Keep or Reject: a file *looks fine* or *needs work*, and your note goes to the agent. The app never undoes code, because your own work can be in the same file. What you had changed before the agent started is listed apart.
- **Send back** writes nothing. The agent reads your note and the reasons you gave, corrects its draft and submits again.
- **You keep working meanwhile.** Your own edits to the same file are merged. If you both changed the same thing, that piece is marked and starts as rejected, so your version stays unless you say otherwise.

The **Review changes first** switch is in the Agents panel. Some limits: an agent that edits the design files directly goes around the review (the app tells you and keeps the old version in History), there is one draft at a time, so two agents working at once end up in the same proposal, and code you edit yourself while the agent works is listed with its code.

## ▓▓ DEVELOP ▓▓

```sh
npm ci
npm start -- <workspace> --no-open   # API + built UI on :4848
npm run dev                          # Vite dev server with hot reload; proxies /api to :4848
npm run build                        # type-check and build the UI into dist/
npm test                             # everything the service must do (Node's built-in runner)
node tests/answers.test.mjs --update # after changing what the service answers; read the difference
node tests/ui-smoke.mjs              # start script + real browser; needs Playwright, see the file
node tests/ui-unsaved.mjs            # tries to lose unsaved changes in a real browser; build first
node tests/ui-build.mjs              # "Build this" in a real browser, with a stand-in agent; build first
npm run lint
```

| Path | Purpose |
| --- | --- |
| `desktop/core/` | The service, in Rust: workspace index and file watcher, schemas and checks, HTTP API and live events. Also the `jdc` command, which finds the running app through a runtime file in the system temp folder. |
| `desktop/app/` | The desktop app's window (Tauri), with the same service inside. `desktop/smoke.mjs` tests the installed app. |
| `desktop/service.mjs` | Downloads the service and `jdc` into `bin/`, or builds them. `start.sh` and `start.bat` use it. |
| `src/` | React UI: `shell/` (explorer, panels, dialogs), `editors/` (document, board, ERD, file, history), `code/` (Code panel, pack dialog), `review/`. |
| `src/scan/` | The code scan. `scan.mjs` compares and drafts; `tables.mjs`, `routes.mjs` and `parts.mjs` read the code. |
| `src/library/` | The Library. `lessons/` has one file per example, and `lessons/index.mjs` says how to add one. |
| `tests/` | Service tests (`answers.test.mjs` compares about 1,800 answers with a recording), platform tests (shells, file-name rules, file watching) and the first-start browser check that CI runs on all three systems. |
| `docs/archive/phase-0-tauri/` | Notes from the earlier Tauri prototype, kept for reference. |

Settings you might change: default port (`--port` or `JDC_PORT`), where the runtime file lives (`JDC_RUNTIME_DIR`), where recent folders are remembered (`JDC_STATE_DIR`), file-size and file-count limits and history depth (constants at the top of `desktop/core/src/workspace.rs`), document templates (`src/templates.ts`), and the agent guide text (`desktop/core/src/agents-guide.md`).

**Known limits** (honesty is a feature): every change is tested by CI on Windows (Edge, Chrome), macOS (Chrome, WebKit, the engine in Safari) and Linux (Chrome). Those are clean GitHub machines, not somebody's real laptop. On a Mac, Option+N, W and O work as shortcuts except while you type in a text field, where they still type symbols. Firefox is untested. Write mode can reformat some Markdown (for example list markers and HTML comments); the app warns before switching and Source mode always keeps exact text. One app instance per workspace. The desktop app opens no connection beyond your computer, and CI checks that; WebView2 on Windows is Microsoft's program and follows Microsoft's settings. On macOS the window itself cannot be driven by a test, so CI only checks that it opens and connects.

## ▓▓ THE LAW ▓▓

```
  ┌──────────────────────────────────────────────────────────────┐
  │ 1. Your files are yours. Plain text, readable in 100 years.  │
  │ 2. Deleting is not losing. History keeps 100 a file.         │
  │ 3. Agents ask with a revision, or they do not write at all.  │
  │ 4. Localhost only. The network is not invited.               │
  │ 5. Simple beats clever. Every time.                          │
  └──────────────────────────────────────────────────────────────┘
```

See [the product plan and roadmap](J-D-C%20-%20Joint%20Data%20Canvas%20-%20Complete%20Product%20and%20Engineering%20Plan.md) for feature status and next steps. MIT licensed; see [CONTRIBUTING.md](CONTRIBUTING.md). The front page in `docs/site/` uses VT323 and IBM Plex Mono, under the SIL Open Font License 1.1, like the app's own fonts, [Inter](https://github.com/rsms/inter) and [JetBrains Mono](https://github.com/JetBrains/JetBrainsMono). The icons are [Material Symbols](https://github.com/google/material-design-icons) (Apache 2.0) and [Material Icon Theme](https://github.com/material-extensions/vscode-material-icon-theme) (MIT); their licenses are in `public/licenses/`. The colors follow [Material Theme](https://material-theme.com/docs/reference/color-palette/).

```
 C:/Home> Bye.
```
