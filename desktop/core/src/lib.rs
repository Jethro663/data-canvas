//! J-D-C's service in Rust: the same files, rules and HTTP API as `server/`
//! (Node). `desktop/conformance.mjs` runs both and compares every answer, so
//! change the two together.

pub mod code;
pub mod frontmatter;
pub mod guide;
pub mod impact;
pub mod pack;
pub mod pins;
pub mod review;
pub mod schemas;
pub mod server;
pub mod sql;
pub mod timeline;
pub mod trace;
pub mod util;
pub mod workspace;
