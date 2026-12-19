# Phase 0 notes

See [Phase 0 gate evidence](phase-0-gate.md) for the current requirement-by-requirement status.

## Scope and decisions

- The initial shell uses React, TypeScript, Vite and Tauri 2 as proposed in the plan. These are provisional until the desktop spike and dependency review pass.
- The experiment uses native HTML dragging and a Markdown source textarea to explore interaction without implying a production canvas or rich editor. The user can download a separate Markdown copy; no workspace is saved. Native dragging is not a complete accessible canvas solution.
- The authoritative workspace format is not yet defined. Experimental sample schemas and a proposed version strategy are in `schemas/experimental-v1`; unsupported newer versions must never be saved, and migrations and unknown-field preservation need implementation and tests before release.
- [Design vocabulary](vocabulary.md) defines proposed workspace, artifact, board, node, edge, relationship, reference and revision meanings. A board references shared artifacts; it does not own duplicate document text.
- [Accessibility baseline](accessibility-baseline.md) sets targets and required evidence. This spike does not meet or verify the complete baseline.

## Pending before the Phase 0 gate

1. Complete release-specific dependency and license review, including actual shipped components and distribution notices. The preliminary lockfile and Linux Rust graph review is documented in `docs/dependency-review.md`.
2. Extend offline desktop checks beyond the initial UI and temporary-file paths, and verify installation and packaging on supported platforms.
3. Design production workspace access and failure handling. The folder-preview experiment uses a native picker, lists only the first 100 immediate entry names and accepts no path from the frontend; it does not open a workspace or its files.
4. Extend the React Flow spike beyond the synthetic scale and viewport-export checks to cover realistic large boards, free-form interaction, complete-board export and a screen-reader audit; compare alternatives before adoption.
5. Expand Markdown tests and implement unsupported-content and byte-level preservation before production saving; the initial Tiptap experiment is not suitable for existing-file round trips.
6. Specify and validate a portable workspace format; implement version handling, unknown-field preservation, schema compatibility and migration tests. The sample and schemas remain illustrative only.

## Spike results (2026-12-19)

- Chrome on Linux: `npm run test:spike` loads and downloads a Markdown fixture containing unknown YAML, an HTML comment, Unicode, a table, a fenced block and a relative link. The unedited UTF-8/LF bytes matched. CRLF becomes LF and the UTF-8 BOM is removed; malformed UTF-8 is rejected and the current editor content remains. This is an experiment with a browser file picker and a separate download, not evidence for safe workspace saves, arbitrary encodings, rich-editor round trips, or Tauri file access. Line-ending normalization makes this unsuitable as a production lossless editor.
- `samples/authentication` illustrates a document referenced by a board and a catalog. Its version 1 and IDs are provisional; experimental JSON Schemas and sample tests now check selected structure and references. No application parser, migration, compatibility guarantee, or import exists.
- The project owner selected MIT. `CONTRIBUTING.md` records the initial contribution policy. A preliminary npm lockfile metadata review found MIT, Apache-2.0 (including dual-licensed Tauri), ISC, BSD-3-Clause and MPL-2.0 dependencies. This is not a complete distribution notice or Rust dependency review; check actual resolved packages and obligations before release.

## Library research, not an adoption decision

- [React Flow](https://github.com/xyflow/xyflow/blob/main/packages/react/README.md) advertises MIT licensing, zoom, selection, keyboard shortcuts and custom nodes. Its [grouping model](https://reactflow.dev/learn/layouting/sub-flows) positions child nodes relative to a parent. Prototype free-form whiteboarding, accessible alternatives, performance and export before selecting it.
- [tldraw's SDK license](https://tldraw.dev/community/license) requires an applicable license for production; assess its terms and offline implications before considering it. It is not installed or selected.
- [Tiptap's Markdown documentation](https://tiptap.dev/docs/editor/markdown) warns that comments may be lost. Do not enable rich editing for existing Markdown until representative round trips and unsupported-content handling are verified.

## React Flow experiment

- The frontend now includes a temporary React Flow 13.1.0 experiment with a group, child, labeled edge, a second node and a textual list of objects and links. This is an evaluation dependency, not a decision to ship it.
- Automated Chrome checks select and move a node with the keyboard, observe its edge path change, and check that moving a parent moves its child. They also confirm that the object and link lists render. These checks do not establish screen-reader usability, drag behavior, export, whiteboard features, large-board performance, or desktop WebKit behavior.
- The frontend build emits a `use no memo` bundler warning in the React compiler runtime. The configuration and upstream documentation were reviewed in `docs/dependency-review.md`; practical runtime impact remains unverified.

## Linux desktop smoke test (2026-12-19)

- Linux Mint 22.3 x86-64: WebKitGTK 2.52.6, GTK 3.24.41, libsoup 3.4.4, librsvg 2.58.0, Node 22.23.1, npm 10.9.8 and Rust/Cargo 1.99.0. `npm run tauri info` reports the required WebKit and librsvg dependencies available.
- `CARGO_BUILD_JOBS=2 npm run tauri build -- --bundles deb` produced an unsigned `J-D-C_0.1.0_amd64.deb`. It has not been installed or tested on another machine.
- The release binary opened a window and exited with code 0 after closing it, while launched inside a new network namespace using `unshare -Urn`. This verifies window lifecycle without a normal network interface; it does not prove that every screen rendered or every feature worked offline. The isolated run emitted an accessibility-bus connection warning, so it is not an accessibility test.
- `cargo test --release --lib --locked` passed the temporary-file command's round-trip unit test. The command accepts no input paths, creates a disposable OS temporary file, writes and reads a fixed value, and closes it. The UI-to-Rust invocation has since been tested in the desktop app; user-selected workspace access has not.

## Desktop command and sample format follow-up (2026-12-19)

- In the release desktop app, the accessible "Check temporary file" button returned "Temporary file created, written, and read successfully." through the UI. A second app instance with an intentionally nonexistent `TMPDIR` returned a visible file-creation error; the temporary test instance was closed. These checks cover one success and one error path, not all filesystem failures. The release build was subsequently rebuilt after the test-only Rust refactor.
- The Rust unit tests now cover the temporary-file success path and a nonexistent directory error. `npm run test:sample` validates the checked-in fixture against provisional schemas and checks selected references, IDs, paths and invalid inputs. These tests do not constitute a production reader, a complete path security policy or preservation/migration evidence.

## Offline UI and keyboard-link follow-up (2026-12-19)

- `tests/desktop-offline-smoke.sh` launches the release build in a Linux network namespace with only a disabled loopback interface. Using the host X11 and AT-SPI Unix sockets, it confirms that the app UI renders, activates the actual temporary-file button, checks success and a deliberately induced creation error, and closes both test windows cleanly. This checks these flows without network interfaces, not every app feature or indirect access through desktop services. The script requires an X11 session, user namespaces, `wmctrl`, `ip`, and system Python with `pyatspi`.
- The React Flow spike has a keyboard-usable source/target form for creating links, plus duplicate and self-link feedback. A Chrome test drives the form with keyboard input and verifies the edge and object list; a screen-reader audit and desktop WebKit test of that form remain outstanding.

## Markdown and dependency review follow-up (2026-12-19)

- `npm run test:tiptap` evaluates Tiptap 3.35.3 with StarterKit, table and task extensions in Chrome. The pinned example preserves sampled table cells, a task checkbox and a link, but rewrites YAML frontmatter and escapes an HTML comment into visible text. Even ordinary output is normalized. It must not be used to overwrite existing Markdown; a wider fixture corpus and a preservation design remain necessary.
- `docs/dependency-review.md` records provisional library choices, their tradeoffs, and release follow-ups. `scripts/dependency_inventory.py` captures declared license metadata from both lockfiles into `docs/dependency-inventory.json`; it is not a shipped-component inventory or release notice.

## Canvas scale experiment (2026-12-19)

- `npm run test:flow-scale` uses a separate Vite test page to create synthetic graphs of 100 nodes/99 edges and 500 nodes/499 edges. Headless Chrome verified that all nodes and edges reached the DOM and that keyboard movement of the first node changed its connected edge. One local run observed DOM counts after 1,101 ms and 455 ms respectively; these figures include navigation, development-server compilation, and browser scheduling, so they are not comparable benchmarks or a performance guarantee.
- The test does not measure first paint, frame rate, memory, long sessions, actual documents, grouping at scale, export, mobile, or desktop WebKit. Establish representative fixtures and measurable budgets before choosing a performance threshold.

## Folder and export experiments (2026-12-19)

- The desktop app can invoke a native folder picker from Rust and show at most 100 immediate entry names. It does not open child entries or modify the selected folder, and the UI cannot send a filesystem path to that command. On Linux/X11 with the GTK desktop portal, `tests/desktop-folder-smoke.py` tested cancellation, selection, hidden names, listing and unchanged fixture contents; Rust tests cover the limit, missing-folder errors, and listing without traversing a child symlink. This is not workspace opening, path-based file access, a recursive explorer, or a security audit. The selected path can change between selection and enumeration; a production service needs a documented race and symlink policy. The portal and other operating systems need separate testing.
- `npm run test:flow-export` evaluates `html-to-image` in headless Chrome with two visible nodes, a connector and an offscreen node. A viewport PNG clipped the offscreen node; a bounds-based PNG included all three colored nodes after measurement. In this Chrome fixture, both PNG approaches lost connector pixels present in the on-screen screenshot. The SVG contained labels and connector markup inside an HTML `foreignObject`, which alone does not establish rendered fidelity. These are test-only snapshots, not a production SVG/PNG exporter: full-board bounds, connected-edge fidelity, external assets, text alternatives, portability, untrusted content, WebKit and other platforms remain unverified.
- The updated unsigned Linux Debian package built successfully. The offline desktop smoke test still passes the temporary-file UI paths. `tests/desktop-folder-offline-smoke.sh` also passed with the app process in a network namespace containing only a disabled loopback interface; it used the host X11, accessibility and desktop portal Unix sockets, so it does not establish that host services had no network access.

## Project license packaging follow-up (2026-12-19)

- The rebuilt unsigned Debian package contains the repository's MIT license under `usr/lib/J-D-C/licenses`; `python3 tests/check_deb_license.py` verifies the included bytes. The package still lacks a complete third-party notice bundle and is not distribution-ready.

## License-file scan follow-up (2026-12-19)

- `python3 scripts/audit_license_files.py` checks candidate top-level license and notice filenames for the installed npm packages and resolved Linux Rust graph. It flagged 7 installed npm packages and 6 Rust packages for closer inspection; the scan is incomplete by design and is not a third-party notice bundle or a finding that the packages lack licenses. See `docs/dependency-review.md`.

## Clean-build context follow-up (2026-12-19)

- The first clean build from the current context failed at lint because the copied context omitted `.gitignore`, causing Oxlint to inspect installed dependencies. The context copier now includes `.gitignore`, and lint explicitly targets `src`, `tests`, and `vite.config.ts`. Local lint, context tests and the Dockerfile configuration check pass. A full clean rebuild is running; its result must be recorded separately.
