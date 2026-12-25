# Claude Code run on the sample workspace, 2026-12-25

Claude Code (model Claude Opus 5.6) drove the `jdc` CLI itself, with J-D-C 0.1.0 (commit `8adf9e0`) open in a browser on a copy of `examples/sample-design`. The job was to design a password reset feature for the sample sign-in system: read, add, change and remove items, then close the app, copy the folder and reopen it.

**Result: the completion scenario works, and the run found six bugs.** All six are fixed in the same pull request as this record. Every command is in [commands.md](commands.md): 71 commands, of which 60 succeeded, 9 were refused on purpose and 2 found the app closed, as intended.

## How it was run

- Linux cloud container, Node 22.24.0, headless Chromium driven by Playwright. Not a person's desktop.
- The app was started with `./start.sh <copy> --no-open`. The workspace was a copy, so the sample in the repository is unchanged.
- The agent was the same Claude Code session that was asked to make this record. It had already read the app's source code, so this does **not** show how well `AGENTS.md` works for an agent that has seen nothing else.
- Each command went through a small wrapper that saved its arguments, exit code and output. Revisions passed to `--if-revision` were usually read with an extra, unlogged `jdc item get`.
- The browser part (typing the unsaved edit, using the access switch) was scripted by the agent, standing in for a person.
- Codex was not run.

## What happened

| Step | Result |
| --- | --- |
| `status` before the app was started | `APP_UNAVAILABLE`, exit 2 |
| Read the guide, schemas, search, items and graph | Worked, after `AGENTS.md` was created (bug 1) |
| Create a requirement and an API document | Worked; new ids and `[[id]]` links picked up |
| Add a queue, an external service, two edges and a document card to the board | Worked; the open board tab updated at once with a notice ([screenshot](live-board-edit.png)) |
| Add a `password_resets` table with a foreign key and an index | Worked; `item sql` printed matching MySQL |
| Add typed links; add the same link again | Worked; the repeat returned the existing link |
| Update the test plan from a file | Worked; only the two new rows changed |
| Write with a stale revision | Refused, `REVISION_CONFLICT` |
| Add an edge to a missing node, link to a missing item, use an unknown link type, omit the revision | All refused, nothing saved |
| Delete an item others point to | Refused, `BROKEN_REFERENCE`, with the three incoming links listed |
| Create, delete, restore and delete a scratch note | Worked |
| Change a document while the browser held unsaved edits to it | Conflict banner shown, unsaved text kept, file on disk had only the agent's change ([screenshot](unsaved-edit-conflict.png)) |
| Agent access off, then on | Refused with `ACCESS_DISABLED`, then worked again |
| Close the app, copy the folder elsewhere, reopen | All 28 files identical; items, links, trash and board history all there; no problems reported |

One attempt at the unsaved-edit step failed because the browser script looked for the wrong button, so that write (command 51) landed on a clean tab. The step was repeated correctly (command 52). That was a mistake in the script, not in the app.

## Bugs found

| # | Bug | Fix |
| --- | --- | --- |
| 1 | The copyable agent prompt says to read `AGENTS.md` first, but the bundled sample has none until someone presses "Write AGENTS.md" | The prompt mentions the file only when it exists |
| 2 | `jdc search "server-side"` found nothing although a document contains it. Hyphens and underscores were stripped from document text, and also from the snippets shown | Hyphens and underscores inside words are kept |
| 3 | `item meta --status done` was accepted on a document, though `done` is not a status. Boards refused it. `problems` said nothing | Agents get `INVALID_INPUT` for a status or kind outside the lists |
| 4 | After `file move`, a document's earlier versions no longer showed in `item history`. They were still on disk under the old path | A move takes the history with it |
| 5 | An agent's `file move` was logged a second time as an outside file edit | The move is announced once |
| 6 | In the Agents panel, the "app" badge was drawn as a large blue block | Style fixed |

After the fixes, the failing steps were repeated with the real app and CLI on a fresh copy of the sample and gave the expected results. Bugs 2 to 5 also have tests in `tests/workspace.test.mjs`.

## Still open

- Moving a document breaks relative Markdown links that point to it. `jdc problems` reports them, but nothing repairs them. `[[id]]` links are not affected.
- A new item is announced as "Agent updated …", not "created".
- Repeat the run with Codex, and with a fresh Claude Code session that is given only the prompt from the Agents panel.
