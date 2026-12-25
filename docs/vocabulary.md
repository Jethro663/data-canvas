# Design vocabulary

What these words mean in J-D-C. The file formats themselves are defined by the schemas in `desktop/core/src/schemas.json` and summarized in each workspace's `AGENTS.md`.

| Term | Meaning |
| --- | --- |
| Workspace | A user-selected root containing design information and possibly unrelated source code. The app must not treat the entire folder as app-owned. |
| Artifact | A separately identifiable design item, such as a document, board, ERD or API contract. It has one authoritative home. |
| Document | A Markdown file that owns its prose; a board card references it instead of owning a second copy. |
| Board | A visual surface that owns its own notes, nodes, edges and layout. A board can contain references to other artifacts. |
| Node | A board object with an identity and placement. A note can own text; an artifact node references a separate artifact. |
| Edge | A connection between board nodes. A visual edge is not automatically a semantic traceability relationship. |
| Semantic relationship | A typed connection between identified design items with meaning beyond one board's presentation. |
| Reference | A pointer to an artifact, path, URL or source. Its target can move or disappear; a broken reference must be visible. |
| Revision | A short fingerprint of a file's exact bytes (`rev`). A save that names an older revision is refused, so nobody overwrites newer work by accident. |
| Status | A user-controlled label such as draft or approved. It does not prove that a claim or implementation is correct. |
| Source | Context describing where a claim came from, with optional date and notes; a source is not automatic verification. |
| Owned asset | An asset copied into and managed by the workspace. An external reference is not automatically portable. |

Every file format carries `formatVersion: 1`. The app shows a file from a newer version but refuses to save it, so nothing is lost.
