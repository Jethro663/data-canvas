//! Reads how the tables of a SQLite database file are defined, for the code
//! scan (`src/scan/`). It never reads a row.
//!
//! SQLite keeps its definitions, the `CREATE TABLE` texts, in a table of its
//! own that starts on the first page of the file. This reads that one table and
//! nothing else: a page that holds anyone's data is never loaded. That is why
//! it is written here and not done with a database library, which could read it
//! all. It also takes no lock, so a running app is not disturbed. The file
//! format: https://www.sqlite.org/fileformat2.html
//!
//! A running app can write while this reads, and any file can call itself
//! `.sqlite`, so every number from the file is checked and a file that makes no
//! sense ends in an error, never in a panic or an endless loop.

use regex::Regex;
use std::fs::{self, File};
use std::io::{self, ErrorKind, Read, Seek, SeekFrom};
use std::path::Path;
use std::sync::LazyLock;

/// Most pages read from one file. The definitions of 1,000 tables take a few hundred.
const MAX_PAGES: usize = 5_000;
/// Longest single definition, in bytes.
const MAX_ROW: usize = 1024 * 1024;
/// Longest text of all definitions of one file, in bytes.
const MAX_TEXT: usize = 8 * 1024 * 1024;

const MAGIC: &[u8; 16] = b"SQLite format 3\0";

/// Does the name look like a SQLite file? What is in it decides (`read_schema`).
pub fn is_database(rel: &str) -> bool {
    static RE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)\.(sqlite3?|db3?|s3db)$").unwrap());
    RE.is_match(rel)
}

pub struct Schema {
    /// `CREATE TABLE` and `CREATE INDEX` statements, as SQLite stored them.
    pub sql: Vec<String>,
    /// A log next to the file (`-wal`) holds changes that are not in it yet, maybe also to tables.
    pub behind: bool,
}

/// The definitions in a database file, or None when it is not a SQLite file.
pub fn read_schema(path: &Path) -> io::Result<Option<Schema>> {
    let mut file = File::open(path)?;
    let mut head = [0; 100];
    match file.read_exact(&mut head) {
        Err(e) if e.kind() == ErrorKind::UnexpectedEof => return Ok(None), // an empty file is a database without tables
        other => other?,
    }
    if &head[..16] != MAGIC {
        return Ok(None);
    }
    let page_size = match u16::from_be_bytes([head[16], head[17]]) {
        1 => 65_536,
        n if n >= 512 && n.is_power_of_two() => usize::from(n),
        _ => return Err(broken()),
    };
    let usable = page_size - usize::from(head[20]);
    if usable < 480 {
        return Err(broken());
    }
    let mut pages = Pages { file, page_size, usable, read: 0 };
    let (mut sql, mut length) = (Vec::new(), 0);
    let mut todo = vec![1];
    while let Some(number) = todo.pop() {
        let page = pages.get(number)?;
        let start = if number == 1 { 100 } else { 0 }; // the first page begins with the file's header
        let count = usize::from(u16_at(&page, start + 3)?);
        match page.get(start) {
            // Points at more pages of the same table.
            Some(5) => {
                todo.push(u32_at(&page, start + 8)?);
                for i in (0..count).rev() {
                    todo.push(u32_at(&page, usize::from(u16_at(&page, start + 12 + 2 * i)?))?);
                }
            }
            // Holds definitions.
            Some(13) => {
                for i in 0..count {
                    let at = usize::from(u16_at(&page, start + 8 + 2 * i)?);
                    let row = pages.row(&page, at)?;
                    length += row.len();
                    if length > MAX_TEXT {
                        return Err(broken());
                    }
                    sql.extend(definition(&row, head[59])?);
                }
            }
            _ => return Err(broken()),
        }
    }
    let mut log = path.as_os_str().to_owned();
    log.push("-wal");
    Ok(Some(Schema { sql, behind: fs::metadata(log).is_ok_and(|m| m.len() > 0) }))
}

struct Pages {
    file: File,
    page_size: usize,
    /// Bytes of a page that SQLite uses; an extension may reserve some at the end.
    usable: usize,
    read: usize,
}

impl Pages {
    fn get(&mut self, number: u32) -> io::Result<Vec<u8>> {
        self.read += 1;
        if number == 0 || self.read > MAX_PAGES {
            return Err(broken());
        }
        let mut page = vec![0; self.page_size];
        self.file.seek(SeekFrom::Start(u64::from(number - 1) * self.page_size as u64))?;
        self.file.read_exact(&mut page)?;
        page.truncate(self.usable);
        Ok(page)
    }

    /// The content of the row at `at`. What does not fit on its page goes on in a chain of other pages.
    fn row(&mut self, page: &[u8], at: usize) -> io::Result<Vec<u8>> {
        let mut at = at;
        let size = usize::try_from(varint(page, &mut at)?).ok().filter(|n| *n <= MAX_ROW).ok_or_else(broken)?;
        varint(page, &mut at)?; // the row's number
        let most = self.usable - 35;
        let here = if size <= most {
            size
        } else {
            let least = (self.usable - 12) * 32 / 255 - 23;
            let fits = least + (size - least) % (self.usable - 4);
            if fits <= most { fits } else { least }
        };
        let mut row = page.get(at..at + here).ok_or_else(broken)?.to_vec();
        let mut next = if here < size { u32_at(page, at + here)? } else { 0 };
        while row.len() < size {
            let more = self.get(next)?;
            next = u32_at(&more, 0)?;
            row.extend_from_slice(&more[4..more.len().min(4 + size - row.len())]);
        }
        Ok(row)
    }
}

/// The SQL of one row of SQLite's own table, whose columns are type, name, table, page and SQL.
/// None for what an ERD does not show: views, triggers and SQLite's own things.
fn definition(row: &[u8], encoding: u8) -> io::Result<Option<String>> {
    let mut at = 0;
    let mut data = usize::try_from(varint(row, &mut at)?).map_err(|_| broken())?;
    let mut columns = Vec::with_capacity(5);
    for _ in 0..5 {
        let kind = varint(row, &mut at)?;
        let size = match kind {
            0 | 8 | 9 => 0,
            1..=4 => kind as usize,
            5 => 6,
            6 | 7 => 8,
            _ => usize::try_from((kind.max(12) - 12) / 2).map_err(|_| broken())?,
        };
        let end = data.checked_add(size).ok_or_else(broken)?;
        columns.push(row.get(data..end).ok_or_else(broken)?);
        data = end;
    }
    let text = |bytes: &[u8]| match encoding {
        2 => String::from_utf16_lossy(&bytes.as_chunks::<2>().0.iter().map(|b| u16::from_le_bytes(*b)).collect::<Vec<_>>()),
        3 => String::from_utf16_lossy(&bytes.as_chunks::<2>().0.iter().map(|b| u16::from_be_bytes(*b)).collect::<Vec<_>>()),
        _ => String::from_utf8_lossy(bytes).into_owned(),
    };
    let wanted = matches!(text(columns[0]).as_str(), "table" | "index") && !text(columns[1]).starts_with("sqlite_") && !columns[4].is_empty();
    Ok(wanted.then(|| text(columns[4])))
}

/// SQLite's number of 1 to 9 bytes: seven bits in each byte, and eight in the ninth.
fn varint(bytes: &[u8], at: &mut usize) -> io::Result<u64> {
    let mut n = 0;
    for i in 0..9 {
        let b = *bytes.get(*at).ok_or_else(broken)?;
        *at += 1;
        if i == 8 {
            return Ok(n << 8 | u64::from(b));
        }
        n = n << 7 | u64::from(b & 0x7f);
        if b < 0x80 {
            break;
        }
    }
    Ok(n)
}

fn u16_at(bytes: &[u8], at: usize) -> io::Result<u16> {
    bytes.get(at..at + 2).map(|b| u16::from_be_bytes([b[0], b[1]])).ok_or_else(broken)
}

fn u32_at(bytes: &[u8], at: usize) -> io::Result<u32> {
    bytes.get(at..at + 4).map(|b| u32::from_be_bytes([b[0], b[1], b[2], b[3]])).ok_or_else(broken)
}

fn broken() -> io::Error {
    io::Error::new(ErrorKind::InvalidData, "This is not a complete SQLite database.")
}
