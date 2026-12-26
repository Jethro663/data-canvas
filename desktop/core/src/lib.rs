//! J-D-C's service: workspace files, checks and the HTTP API. The browser
//! version (`bin/jdc-server.rs`), the desktop app (`../app`) and the `jdc`
//! command (`bin/jdc.rs`), which is also the MCP server (`mcp.rs`), all use it. `tests/answers.test.mjs` compares every
//! answer with a recording.

pub mod build;
pub mod client;
pub mod code;
pub mod code_changes;
pub mod frontmatter;
pub mod guide;
pub mod impact;
pub mod layout;
pub mod mcp;
pub mod pack;
pub mod parts;
pub mod pins;
pub mod review;
pub mod schemas;
pub mod server;
pub mod sql;
pub mod sqlite;
pub mod timeline;
pub mod trace;
pub mod util;
pub mod workspace;
