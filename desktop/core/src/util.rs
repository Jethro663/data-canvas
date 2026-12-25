//! Small shared helpers: errors, revisions, ids, safe file writes and paths.

use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use std::path::{Component, Path, PathBuf};
use std::sync::LazyLock;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use std::{cmp::Ordering, env, fs, io, io::Write};

/// Error with a stable code for API and CLI callers (the codes are listed in `http_status`).
#[derive(Debug)]
pub struct JdcError {
    pub code: &'static str,
    pub message: String,
    pub extra: Map<String, Value>,
}

pub type Result<T> = std::result::Result<T, JdcError>;

pub fn err(code: &'static str, message: impl Into<String>) -> JdcError {
    JdcError { code, message: message.into(), extra: Map::new() }
}

impl JdcError {
    /// Add a field callers can read, such as `currentRevision`.
    pub fn with(mut self, key: &str, value: impl Into<Value>) -> Self {
        self.extra.insert(key.into(), value.into());
        self
    }
}

impl From<io::Error> for JdcError {
    fn from(e: io::Error) -> Self {
        err("IO_ERROR", e.to_string())
    }
}

pub fn http_status(code: &str) -> u16 {
    match code {
        "PERMISSION_DENIED" | "ACCESS_DISABLED" => 403,
        "NOT_FOUND" => 404,
        "REVISION_CONFLICT" | "ALREADY_EXISTS" | "BROKEN_REFERENCE" => 409,
        "WORKSPACE_NOT_OPEN" => 412,
        "INVALID_FILE" | "UNSUPPORTED_VERSION" => 422,
        "IO_ERROR" => 500,
        _ => 400, // INVALID_INPUT
    }
}

// ------------------------------------------------------------- JSON helpers

static NULL: Value = Value::Null;

/// `v[key]` as text, or "" when it is missing or not text.
pub fn text<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}

/// `v[key]` as text, but None when missing, empty or not text.
pub fn some_text<'a>(v: &'a Value, key: &str) -> Option<&'a str> {
    Some(text(v, key)).filter(|s| !s.is_empty())
}

/// `v[key]` as a list, or an empty one.
pub fn list<'a>(v: &'a Value, key: &str) -> &'a [Value] {
    v.get(key).and_then(Value::as_array).map_or(&[], Vec::as_slice)
}

pub fn is_true(v: &Value, key: &str) -> bool {
    v.get(key).unwrap_or(&NULL) == &Value::Bool(true)
}

/// A value written as plain text: strings without quotes, null as "".
pub fn plain(v: &Value) -> String {
    match v {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        Value::Array(a) => a.iter().map(plain).collect::<Vec<_>>().join(","),
        other => other.to_string(),
    }
}

/// Pretty JSON with a final newline, as every workspace file is written.
/// Whole numbers lose a trailing ".0", so both services write the same bytes.
pub fn file_json(v: &Value) -> Vec<u8> {
    fn whole(v: &mut Value) {
        match v {
            Value::Number(n) if n.is_f64() => {
                let f = n.as_f64().unwrap_or(0.0);
                if f.fract() == 0.0 && f.abs() < 9e15 {
                    *v = json!(f as i64);
                }
            }
            Value::Array(a) => a.iter_mut().for_each(whole),
            Value::Object(o) => o.values_mut().for_each(whole),
            _ => {}
        }
    }
    let mut v = v.clone();
    whole(&mut v);
    let mut out = serde_json::to_vec_pretty(&v).expect("JSON values can always be written");
    out.push(b'\n');
    out
}

// -------------------------------------------------------------------- text

/// Content revision: first 16 hex characters of the SHA-256 of the exact file bytes.
pub fn revision_of(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().take(8).map(|b| format!("{b:02x}")).collect()
}

fn random<const N: usize>() -> [u8; N] {
    let mut buf = [0; N];
    getrandom::fill(&mut buf).expect("the system provides random numbers");
    buf
}

/// A secret for one run of the service.
pub fn new_token() -> String {
    random::<24>().iter().map(|b| format!("{b:02x}")).collect()
}

/// Random id with a readable prefix, such as `n-k3x9q2ab`.
pub fn new_id(prefix: &str) -> String {
    const LETTERS: &[u8] = b"abcdefghijklmnopqrstuvwxyz0123456789";
    let id: String = random::<8>().iter().map(|b| LETTERS[*b as usize % LETTERS.len()] as char).collect();
    format!("{prefix}-{id}")
}

/// The first `n` UTF-16 units of a text. JavaScript counts text this way.
pub fn cut(s: &str, n: usize) -> &str {
    let mut units = 0;
    for (i, c) in s.char_indices() {
        units += c.len_utf16();
        if units > n {
            return &s[..i];
        }
    }
    s
}

/// Remove a leading byte-order mark. Some Windows editors add one; JSON does not allow it.
pub fn strip_bom(s: &str) -> &str {
    s.strip_prefix('\u{feff}').unwrap_or(s)
}

/// A file name of at most `max` bytes. A longer one is cut and gets a
/// fingerprint of the whole name, so two long names stay different.
pub fn short_name(name: &str, max: usize) -> String {
    if name.len() <= max {
        return name.into();
    }
    let mut end = max - 17;
    while !name.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}-{}", &name[..end], revision_of(name.as_bytes()))
}

/// Collapse all white space to single spaces.
pub fn one_line(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Compare as people expect (a, B, c), like JavaScript's `localeCompare`.
pub fn compare(a: &str, b: &str) -> Ordering {
    static COLLATOR: LazyLock<icu_collator::CollatorBorrowed<'static>> =
        LazyLock::new(|| icu_collator::Collator::try_new(Default::default(), Default::default()).expect("built-in sorting data"));
    COLLATOR.compare(a, b)
}

/// Device names Windows reserves in every folder, with any extension (con.md, aux.board.json).
fn is_reserved(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or("").to_ascii_lowercase();
    matches!(stem.as_str(), "con" | "prn" | "aux" | "nul")
        || (stem.len() == 4 && (stem.starts_with("com") || stem.starts_with("lpt")) && stem.as_bytes()[3].is_ascii_digit())
}

/// Turn a title into a safe file name stem. A name reserved on Windows gets a
/// "-1" on every system, because workspaces are copied between computers.
pub fn slugify(title: &str) -> String {
    use unicode_normalization::UnicodeNormalization;
    let kept: String = title.to_lowercase().nfkd().filter(|c| c.is_ascii_alphanumeric() || c.is_whitespace() || "_-".contains(*c)).collect();
    let mut out = String::new();
    for c in kept.trim().chars() {
        let c = if c.is_ascii_alphanumeric() { c } else { '-' };
        if c != '-' || !out.ends_with('-') {
            out.push(c);
        }
    }
    out.truncate(60);
    if out.is_empty() {
        out = "untitled".into();
    }
    if is_reserved(&out) { out + "-1" } else { out }
}

/// `encodeURIComponent`.
pub fn encode(s: &str) -> String {
    use percent_encoding::{AsciiSet, NON_ALPHANUMERIC, utf8_percent_encode};
    const SET: &AsciiSet = &NON_ALPHANUMERIC.remove(b'-').remove(b'_').remove(b'.').remove(b'!').remove(b'~').remove(b'*').remove(b'\'').remove(b'(').remove(b')');
    utf8_percent_encode(s, SET).to_string()
}

pub fn decode(s: &str) -> String {
    percent_encoding::percent_decode_str(s).decode_utf8_lossy().into_owned()
}

// -------------------------------------------------------------------- time

/// Now, as `2026-12-25T10:20:30.123Z`.
pub fn iso_now() -> String {
    let ms = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as i64;
    let (days, ms) = (ms.div_euclid(86_400_000), ms.rem_euclid(86_400_000));
    // Civil date from day number (Howard Hinnant's algorithm); years start in March.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}.{:03}Z", ms / 3_600_000, ms / 60_000 % 60, ms / 1000 % 60, ms % 1000)
}

/// Now, usable in a file name: `2026-12-25T10-20-30-123Z`.
pub fn file_stamp() -> String {
    iso_now().replace([':', '.'], "-")
}

/// Modification time in milliseconds, with fractions.
pub fn mtime_ms(meta: &fs::Metadata) -> f64 {
    let d = meta.modified().ok().and_then(|t| t.duration_since(UNIX_EPOCH).ok()).unwrap_or_default();
    d.as_secs() as f64 * 1000.0 + f64::from(d.subsec_nanos()) / 1e6
}

// ------------------------------------------------------------------- files

/// Rename, with patience on Windows. There a rename fails while a virus
/// scanner, indexer or editor has the file open, usually for a few
/// milliseconds. Try again for about 2 seconds, then give up.
pub fn rename_file(from: &Path, to: &Path) -> io::Result<()> {
    let mut attempt = 0;
    loop {
        match fs::rename(from, to) {
            // 5 = access denied, 32 = in use by another process, 33 = locked
            Err(e) if cfg!(windows) && matches!(e.raw_os_error(), Some(5 | 32 | 33)) && attempt < 20 => {
                attempt += 1;
                std::thread::sleep(Duration::from_millis(10 * attempt));
            }
            other => return other,
        }
    }
}

/// Write a file so that a crash leaves either the old bytes or the new ones,
/// never half: write a temporary file next to it, then rename it into place.
pub fn atomic_write(file: &Path, data: &[u8]) -> io::Result<()> {
    replace_file(file, |tmp| {
        let mut f = fs::File::create(tmp)?;
        f.write_all(data)?;
        f.sync_all()
    })
}

/// Let `make` create a temporary file next to `file`, then rename it into place.
pub fn replace_file(file: &Path, make: impl FnOnce(&Path) -> io::Result<()>) -> io::Result<()> {
    let dir = file.parent().unwrap_or(Path::new("."));
    fs::create_dir_all(dir)?;
    let name = file.file_name().unwrap_or_default().to_string_lossy();
    let suffix: String = random::<4>().iter().map(|b| format!("{b:02x}")).collect();
    let name: String = name.chars().take(40).collect(); // the added part must not make a long name too long
    let tmp = dir.join(format!(".{name}.jdc-tmp-{suffix}"));
    let done = make(&tmp).and_then(|()| rename_file(&tmp, file));
    // Still there after an error, or when both names already meant the same file (a hard link).
    let _ = fs::remove_file(&tmp);
    done
}

/// Make a path absolute and remove `.` and `..` without looking at the disk.
pub fn absolute(p: &Path) -> PathBuf {
    let mut out = PathBuf::new();
    for part in env::current_dir().unwrap_or_default().join(p).components() {
        match part {
            Component::CurDir => {}
            Component::ParentDir => drop(out.pop()),
            other => out.push(other),
        }
    }
    out
}

/// Workspace-relative path with forward slashes.
pub fn to_rel(root: &Path, abs: &Path) -> String {
    let rel = abs.strip_prefix(root).unwrap_or(abs);
    rel.components().map(|c| c.as_os_str().to_string_lossy()).collect::<Vec<_>>().join("/")
}

/// Join a workspace-relative path to its root.
pub fn join(root: &Path, rel: &str) -> PathBuf {
    let mut p = root.to_path_buf();
    p.extend(rel.split('/').filter(|s| !s.is_empty()));
    p
}

/// Folder part of a relative path, "" for the top.
pub fn parent_of(rel: &str) -> &str {
    rel.rsplit_once('/').map_or("", |(dir, _)| dir)
}

pub fn base_name(rel: &str) -> &str {
    rel.rsplit('/').next().unwrap_or(rel)
}

/// File extension with its dot, "" for none. A leading dot is not an extension.
pub fn ext_name(rel: &str) -> &str {
    let base = base_name(rel);
    base.rfind('.').filter(|i| *i > 0).map_or("", |i| &base[i..])
}

/// Resolve a workspace-relative path and refuse anything that escapes the root
/// (`../`, absolute paths, symlinks pointing outside). Every path from outside
/// must go through here. Returns the absolute path.
pub fn safe_resolve(root: &Path, rel: &str) -> Result<PathBuf> {
    if rel.is_empty() || rel.contains('\0') {
        return Err(err("INVALID_INPUT", "A relative path is required."));
    }
    let clean = rel.replace('\\', "/");
    let clean = clean.trim_start_matches('/');
    // Windows drops trailing dots and spaces, and Windows and macOS ignore case,
    // so ".JDC" and ".jdc." can both mean J-D-C's private folder.
    if clean.split('/').any(|p| p.trim_end_matches(['.', ' ']).eq_ignore_ascii_case(".jdc")) {
        return Err(err("PERMISSION_DENIED", "J-D-C's own .jdc folder cannot be used through the API."));
    }
    let outside = || err("PERMISSION_DENIED", format!("Path \"{rel}\" is outside the workspace."));
    if cfg!(windows) {
        if clean.as_bytes().get(1) == Some(&b':') && clean.as_bytes()[0].is_ascii_alphabetic() {
            return Err(outside()); // a drive letter
        }
        let bad = |p: &str| p.chars().any(|c| c < ' ' || "<>:\"|?*".contains(c)) || p.ends_with(['.', ' ']) || is_reserved(p);
        if let Some(p) = clean.split('/').find(|p| *p != "." && *p != ".." && bad(p)) {
            return Err(err("INVALID_INPUT", format!("Windows cannot store the name \"{p}\". Avoid < > : \" | ? *, a dot or space at the end, and device names such as con or nul.")));
        }
    }
    let abs = absolute(&root.join(clean));
    if !abs.starts_with(root) {
        return Err(outside());
    }
    // Follow symlinks of the nearest existing ancestor and check it stays inside.
    let mut probe = abs.as_path();
    while !probe.exists() && probe != root {
        probe = probe.parent().unwrap_or(root);
    }
    if !fs::canonicalize(probe)?.starts_with(fs::canonicalize(root)?) {
        return Err(err("PERMISSION_DENIED", format!("Path \"{rel}\" resolves outside the workspace.")));
    }
    Ok(abs)
}

// --------------------------------------------------------------- this machine

/// Folder of the runtime file, which tells `jdc` where the running app is.
/// The Node service and CLI use the same place, so either CLI finds either app.
pub fn runtime_dir() -> PathBuf {
    env::var_os("JDC_RUNTIME_DIR").filter(|v| !v.is_empty()).map_or_else(|| env::temp_dir().join(format!("jdc-{}", whoami::username())), PathBuf::from)
}

/// Platform name as Node spells it; the UI and AGENTS.md use these names.
pub const PLATFORM: &str = if cfg!(windows) { "win32" } else if cfg!(target_os = "macos") { "darwin" } else { "linux" };

/// The command an agent types to run the `jdc` program at `file`. On Windows,
/// forward slashes work in cmd, PowerShell and Git Bash, and a path without
/// quotes needs no "&" in PowerShell, so quotes are used only when necessary.
pub fn cli_command(file: &Path) -> String {
    let path = file.to_string_lossy();
    if !cfg!(windows) {
        return format!("\"{path}\"");
    }
    let path = path.replace('\\', "/");
    if path.chars().all(|c| c.is_ascii_alphanumeric() || "_:./-".contains(c)) { path } else { format!("\"{path}\"") }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn slugs() {
        assert_eq!(slugify("Login flow"), "login-flow");
        assert_eq!(slugify(" Café -- Über_uns! "), "cafe-uber-uns");
        assert_eq!(slugify("設計"), "untitled");
        assert_eq!(slugify("Con"), "con-1");
        assert_eq!(slugify("Console"), "console");
    }

    #[test]
    fn paths_stay_inside_the_workspace() {
        let root = fs::canonicalize(env::temp_dir()).unwrap();
        for p in ["../x", "a/../../x", ".jdc/x", ".JDC./x", ""] {
            assert!(safe_resolve(&root, p).is_err(), "{p}");
        }
        assert_eq!(safe_resolve(&root, "a\\b.md").unwrap(), root.join("a").join("b.md"));
        assert_eq!(safe_resolve(&root, "/a/./b.md").unwrap(), root.join("a").join("b.md"));
    }

    #[test]
    fn cuts_by_utf16_units() {
        assert_eq!(cut("a😀b", 2), "a");
        assert_eq!(cut("a😀b", 3), "a😀");
    }
}
