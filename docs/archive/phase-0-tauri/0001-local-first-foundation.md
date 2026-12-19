# 0001: Local-first desktop foundation

Status: proposed (Phase 0 spike)

## Context

J-D-C is intended to work offline with readable user-owned files, while supporting a visual interface and eventually local agent access. The Phase 0 plan calls for a Linux-first desktop experiment and for choices to be validated rather than treated as settled.

## Decision

Experiment with a React/TypeScript interface in a Tauri 2 shell. Reserve Rust for future workspace validation and file operations; do not expose generic filesystem or shell access. Treat Markdown and versioned structured files as the intended authoritative data and indexes as rebuildable caches. Start Markdown evaluation in source mode; the current browser-only file experiment downloads a copy and is not production persistence.

## Consequences

This separates interface experiments from privileged operations and leaves projects inspectable outside the app, but requires careful cross-process validation, file conflict handling and per-platform testing. The proposed format, agent bridge, and storage service are not implemented. Native prerequisites, offline desktop behavior, packaging and file access still require verification. Revisit the shell or editor choices if spikes do not meet accessibility, preservation, performance or platform requirements.
