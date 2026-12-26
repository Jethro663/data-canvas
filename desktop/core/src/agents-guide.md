# {{name}} — J-D-C design workspace

This folder is a J-D-C (Joint Data Canvas) workspace: software design
documents, system diagrams and ERDs stored as plain Markdown and JSON.
People edit it in the J-D-C app; coding agents may read and change it too.

## Layout

| Path | What it holds |
| --- | --- |
| `{{home}}jdc.json` | Workspace manifest. Do not change `id` or `formatVersion`. |
| `{{home}}docs/*.md` | Documents. Frontmatter: `id`, `title`, `type` (doc, requirement, decision, api, test-plan, ui-plan, note, glossary, meeting), `status` (draft, proposed, approved, implemented, outdated, archived), `tags`. |
| `{{home}}boards/*.board.json` | System design canvases: `nodes` (id, kind, label, x, y, width?, height?, parent?, ref?) and `edges` (id, from, to, label?, style? solid|dashed, arrow? end|both|none, fromHandle?, toHandle?). |
| `{{home}}models/*.erd.json` | ERDs: `entities` (id, name, fields[], x, y) with fields (id, name, type, pk, nullable, unique, default, references{entity, field}), optional `indexes` (id, name?, fields[] = field ids in column order, unique?, type? "fulltext") and `relationships` (from/to: entity, field?, cardinality one|many, optional). |
| `{{home}}links.json` | Typed links between item ids: requires, depends_on, implements, documents, tests, uses, references, decided_by, related_to. |
| `{{home}}pins/*.json` | Code pinned to an item, one file per item. Change them with `jdc pin`. |
| `{{home}}assets/` | Images used by documents. |
| `{{home}}timeline/` | What changed and why, one Markdown file per entry, written by the app. Read it; do not edit it. |
| `.jdc/` | App data: history/ (previous versions), trash/ (deleted files). Do not edit. |

New items go into these folders by themselves, so leave out `--path` unless the
person asks for another place. Do not add design files to the top folder.

## Before you start

Run `timeline --limit 5` to see what changed lately, why, and what the person
did not want. `timeline --item <id>` shows the same for one item.

## How to make changes

Prefer the `jdc` CLI while the app is running. It validates against the
schemas, checks revisions so you never overwrite newer work, and the app
shows your change, or holds it for review (see below). Every command prints JSON.

```sh
{{jdc}} status
{{jdc}} item list [--type doc|board|erd] [--status draft] [--tag auth]
{{jdc}} item get <id-or-path>                 # content, data, revision ("rev"), links
{{jdc}} search "password reset" [--type doc]
{{jdc}} item create --type doc --title "Login flow" [--kind requirement] [--content-file body.md]
{{jdc}} item create --type board --title "Auth system"
{{jdc}} item update <id> --if-revision <rev> --content-file new.md      # new Markdown; without frontmatter, the old one stays
{{jdc}} item meta <id> --status approved --tags auth,login               # frontmatter only
{{jdc}} item patch <id> --if-revision <rev> --ops '[{"op":"add","collection":"nodes","value":{"kind":"service","label":"API","x":200,"y":80}}]'
{{jdc}} item delete <id> --if-revision <rev>                             # goes to .jdc/trash
{{jdc}} link add <from-id> implements <to-id>
{{jdc}} graph --focus <id> --depth 2                                     # what an item touches, before changing or deleting it
{{jdc}} trace                                                        # requirements with no implements/tests link, and other gaps (--format md|csv)
{{jdc}} pack "Login flow" --mode build --budget 32k               # one Markdown file: the item, its links and its code
{{jdc}} impact <id-or-code-file>                                 # before a change: what to read again, what may break, which tests to run
{{jdc}} pin add <id> src/login.ts src/session.ts                 # say which code belongs to an item
{{jdc}} pin add <id> "src/auth.ts @ loginUser"                   # only this function; `pin parts src/auth.ts` lists the names
{{jdc}} pin add <board-id> src/login.ts --box <shape-id>            # only this box of a board
{{jdc}} pin list --stale                                         # items whose code changed since they were last checked
{{jdc}} problems
{{jdc}} schema get board
{{jdc}} review submit --title "Add password reset" --why "..." --wait   # tell the person your held changes are ready
{{jdc}} timeline --limit 5                                          # what changed lately, and why
```
{{windows}}
If you have the Data Canvas MCP tools (`project_status`, `read_item`, `edit_diagram`,
`submit_work` and others), use them instead of the commands. The rules below are the same.

Patch ops for boards and ERDs: `set` {key, value}; `add` {collection, value};
`update` {collection, id, set}; `remove` {collection, id}. Collections:
`nodes`, `edges`, `entities`, `relationships`, `entities/<entityId>/fields`,
`entities/<entityId>/indexes`. Removing a field also removes it from its entity's indexes.
In `update`, a value of `null` removes that key.

Lines on a board: `fromHandle` and `toHandle` are the sides of the shapes where a
line leaves and arrives: `t` (top), `r` (right), `b` (bottom) or `l` (left). Leave
them out in new lines and the app picks the best sides. A line that has them keeps
them, so after you move a shape, look at its lines and set better sides, or `null`
to let the app choose. In a review, the text of a shape and its place are separate
choices, so leave enough space around shapes that you do not move.

`{{jdc}} item sql <erd-id>` prints MySQL DDL for an ERD, indexes included.

If the app is closed (`APP_UNAVAILABLE`), you may edit the files directly.
You may also edit files directly while it runs, unless review is on; the app reloads them live.

## Code in this folder

The code this design describes can live in the same folder. Edit code files as you
always do; they are never held. In a Git project the person sees your changed
lines in the review, beside the item the file is pinned to. So run a `jdc` command
before your first edit: what changed earlier counts as the person's own work.

1. Starting on an item: run `pack <item>` and read it first.
2. Before changing an item or a shared code file: run `impact` on it.
3. When you write code for an item, pin the main files to it with `pin add`. A few
   files that explain it best are better than all of them. When the item is about one
   function or class of a larger file, pin only that: `"src/auth.ts @ loginUser"`. The
   item then goes stale only when that part changes, and a pack holds only its lines.
4. After changing pinned code, the item is marked stale. Read the item again, correct
   it where it no longer fits, then run `pin check <item>`. Do not run it unread.
   A pin with the state `lost` names a part that is gone, such as after a rename. Say
   where it went: `pin move <item> "src/auth.ts @ loginUser" "src/auth.ts @ signIn"`.

## Review

The person can ask to review agent changes first; `jdc status` then shows
`"agentReview": true`. Your changes are held in a draft: the `jdc` commands show
them to you, but the real files stay as they are until the person keeps them.

1. Make all changes that belong together with `jdc`, then run
   `review submit --title "..." --message "..." --why "..." --decisions "..." --risks "..." --wait`.
   It returns when the person has decided, or after 110 seconds; `review --wait` waits again.
   The app lists what changed by itself. You write what it cannot know, in plain
   sentences: `--message` a short summary, `--why` the reason, `--decisions` what you
   chose over what, `--risks` what could break or is still open (one per line).
   What the person keeps becomes an entry on the timeline with these words in it.
2. `decision.action` is `finished`: `kept` is now in the workspace, `rejected` is not.
   Do not propose rejected changes again unless the person asks.
3. `sent_back`: nothing was written and the draft is still yours. Read `note` and the
   notes under `rejected`, correct the draft and submit again.
   A `rejected` entry "Code needs work: <path>" is about a code file, also after
   `finished`: that file is still as you left it, so correct it there.
4. While review is off, write the entry yourself when a piece of work is done:
   `timeline add --title "..." --why "..." --items <id>,<id>`.
5. While review is on, do not edit the design files directly: that goes around the review.
   Code files are yours to edit directly.

## Rules

1. Refer to items by `id`, not by path. Paths can change; ids do not.
2. Read before you write, and pass `--if-revision` with the `rev` you read.
   On `REVISION_CONFLICT`, read again and reapply your change.
3. Keep existing ids, unknown fields and frontmatter keys you do not understand.
4. Write pretty-printed JSON (2 spaces) and UTF-8 Markdown.
5. Never delete without checking incoming links (`item get` shows them).
6. Do not edit anything in `.jdc/`.
7. Boards and models are checked: a change that adds an edge to a missing node,
   a duplicate name or a key to a missing field is refused and nothing is saved.
   Run `problems` to see what needs fixing.
