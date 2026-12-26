//! Parts of a code file: where a function, class or other block starts and
//! ends. A pin can point at one part (pins.rs), so that a change somewhere else
//! in the file does not count, and a pack holds only those lines. Pure: path and
//! text in, lines out.
//!
//! A part is written as `path @ name`, and found in one of two ways:
//!   - by name: `loginUser`, or `Account.login` for a method. The names are the
//!     definitions that `symbols_of` in code.rs finds.
//!   - by text: any piece of one line, such as `const save = (`, for what has no
//!     name there. The part is the block that this line opens. The text must be
//!     on one line only.
//!
//! Never by line number, because those change with every edit above.
//!
//! A part includes the comments and decorators directly above it. Its
//! fingerprint leaves out how far the whole block is indented, so moving a
//! function into a class is not a change.
//!
//! Like the rest of code.rs, this reads lines and does not parse. Which languages
//! end a block with a brace, by indentation or in the SQL way is `blocks` in
//! code-rules.json. When the end is unclear it may take a few lines too many or
//! too few, but always the same ones for the same text.

use crate::code::{blocks_of, fingerprint, lines_of, owners_of, symbols_of};
use crate::util::ext_name;
use regex::Regex;
use std::sync::LazyLock;

#[derive(Clone, Debug, PartialEq)]
pub struct Part {
    /// "loginUser", "Account.login", or the text it was found by.
    pub name: String,
    /// First and last line, from 1.
    pub from: usize,
    pub to: usize,
    /// The line with the definition: after `from` when there are comments above it.
    pub line: usize,
}

/// The name without its class: "Account.login" gives "login".
pub fn bare(name: &str) -> &str {
    name.rsplit('.').next().unwrap_or(name)
}

/// Every named part of a file, in order. Definitions of the same name directly
/// after each other, such as the overloads of a TypeScript function, are one part.
pub fn parts_of(rel: &str, text: &str) -> Vec<Part> {
    let lines: Vec<&str> = lines_of(text).collect();
    let mut out: Vec<Part> = Vec::new();
    // `use(() => {` inside a function looks like the start of a method, but only calls something.
    let is_call = |l: &str| l.starts_with([' ', '\t']) && l.ends_with("=> {");
    for s in symbols_of(rel, text).into_iter().filter(|s| !is_call(&s.text)) {
        let (from, to) = extent(rel, &lines, s.line - 1);
        match out.last_mut() {
            Some(last) if last.name == s.name && last.to + 1 == from => last.to = to,
            _ => out.push(Part { name: s.name, from, to, line: s.line }),
        }
    }
    // Whose is it: the innermost block around it.
    let mut around: Vec<Part> = out.clone();
    for (line, name) in owners_of(rel, text) {
        // One line early, so that the owner in Go's `func (s *Store) Get` counts as around Get.
        around.push(Part { name, from: 0, to: extent(rel, &lines, line - 1).1, line: line - 1 });
    }
    for p in &mut out {
        let owner = around.iter().filter(|o| o.line < p.line && o.to >= p.to).max_by_key(|o| o.line);
        if let Some(o) = owner {
            p.name = format!("{}.{}", o.name, p.name);
        }
    }
    out
}

/// The parts of this full name.
pub fn by_name(rel: &str, text: &str, name: &str) -> Vec<Part> {
    // Most files do not hold the name at all, and this is asked of many files.
    if !text.contains(bare(name)) {
        return Vec::new();
    }
    parts_of(rel, text).into_iter().filter(|p| p.name == name).collect()
}

/// The blocks opened by lines that hold this text.
pub fn by_text(rel: &str, text: &str, piece: &str) -> Vec<Part> {
    if !text.contains(piece) {
        return Vec::new();
    }
    let lines: Vec<&str> = lines_of(text).collect();
    let hits = (0..lines.len()).filter(|i| lines[*i].contains(piece));
    hits.map(|i| {
        let (from, to) = extent(rel, &lines, i);
        Part { name: piece.into(), from, to, line: i + 1 }
    })
    .collect()
}

/// The lines of a part.
pub fn text_of(text: &str, part: &Part) -> String {
    lines_of(text).skip(part.from - 1).take(part.to + 1 - part.from).collect::<Vec<_>>().join("\n")
}

/// Fingerprint of a part. Its indentation as a whole and spaces at the ends of lines do not count.
pub fn print_of(part_text: &str) -> String {
    let lines: Vec<&str> = lines_of(part_text).map(str::trim_end).collect();
    let common = lines.iter().filter(|l| !l.is_empty()).map(|l| indent(l)).min().unwrap_or(0);
    fingerprint(lines.iter().map(|l| l.get(common..).unwrap_or("")).collect::<Vec<_>>().join("\n").as_bytes())
}

/// The text as it would be with another name, to tell a renamed function from a different one.
pub fn renamed(text: &str, from: &str, to: &str) -> String {
    let is_word = |c: Option<char>| c.is_some_and(|c| c.is_alphanumeric() || c == '_' || c == '$');
    let (mut out, mut done) = (String::new(), 0);
    for (at, _) in text.match_indices(from) {
        if !is_word(text[..at].chars().next_back()) && !is_word(text[at + from.len()..].chars().next()) {
            out += &text[done..at];
            out += to;
            done = at + from.len();
        }
    }
    out + &text[done..]
}

// ---------------------------------------------------- where a block starts and ends

fn indent(line: &str) -> usize {
    line.len() - line.trim_start_matches([' ', '\t']).len()
}

/// First and last line, from 1, of the block that starts at line `at`, counted from 0.
fn extent(rel: &str, lines: &[&str], at: usize) -> (usize, usize) {
    let ext = ext_name(rel).to_lowercase();
    let how = blocks_of(rel);
    let end = match how {
        "sql" => sql_end(lines, at),
        "indent" if ext != ".py" => indent_end(&ext, lines, at),
        _ => code_end(&ext, lines, at),
    };
    (start(how, lines, at) + 1, end + 1)
}

/// Up over the comments, decorators and attributes that touch the block.
fn start(how: &str, lines: &[&str], at: usize) -> usize {
    let level = indent(lines[at]);
    let is_above = |i: usize| {
        let t = lines[i].trim();
        // `*` is the inside of a /* comment */, which stands one space deeper.
        (indent(lines[i]) == level && (["//", "/*", "@", "#["].iter().any(|s| t.starts_with(s)) || (how != "braces" && t.starts_with('#') && !t.starts_with("#!")) || (how == "sql" && t.starts_with("--")) || (t.starts_with('[') && t.ends_with(']'))))
            || (how != "indent" && (t.starts_with("* ") || t == "*" || t.starts_with("*/")))
    };
    let mut from = at;
    while from > 0 {
        if is_above(from - 1) {
            from -= 1;
            continue;
        }
        // The end of a decorator of several lines: look for its first line.
        let closes = indent(lines[from - 1]) == level && lines[from - 1].trim_start().starts_with(['}', ')']);
        let first = (0..from - 1).rev().take(40).find(|i| !lines[*i].trim().is_empty() && indent(lines[*i]) == level);
        match first.filter(|i| closes && ["@", "#["].iter().any(|s| lines[*i].trim_start().starts_with(s))) {
            Some(i) => from = i,
            None => break,
        }
    }
    from
}

fn next_line(lines: &[&str], at: usize) -> Option<usize> {
    (at + 1..lines.len()).find(|i| !lines[*i].trim().is_empty())
}

/// Languages without braces, and files that are not code: everything deeper than the first line, and the word that closes it.
fn indent_end(ext: &str, lines: &[&str], at: usize) -> usize {
    let first = lines[at].trim();
    let level = indent(lines[at]);
    let table = ext == ".toml" && first.starts_with('[');
    // A shell function ends at its brace, whatever a text inside it looks like.
    let braces = first.ends_with('{') || lines.get(at + 1).is_some_and(|l| l.trim() == "{");
    if braces && let Some(end) = (at + 1..lines.len()).find(|i| indent(lines[*i]) <= level && lines[*i].trim_start().starts_with('}')) {
        return end;
    }
    let mut end = at;
    while let Some(next) = next_line(lines, end) {
        let t = lines[next].trim();
        let word = t.split(|c: char| !c.is_alphanumeric()).next().unwrap_or("");
        let same = indent(lines[next]) == level;
        let goes_on = if table { !t.starts_with('[') } else { indent(lines[next]) > level || (same && t.starts_with("- ") && !first.starts_with("- ") && matches!(ext, ".yaml" | ".yml")) || (same && ext == ".rb" && matches!(word, "rescue" | "ensure" | "else" | "elsif" | "when")) };
        if goes_on {
            end = next;
            continue;
        }
        let closes = matches!(word, "end" | "fi" | "done" | "esac") || t.starts_with("</") || t.starts_with(['}', ')', ']']);
        return if same && closes { next } else { end };
    }
    end
}

/// A statement up to its semicolon, or a procedure up to its END.
fn sql_end(lines: &[&str], at: usize) -> usize {
    static ROUTINE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)\b(function|procedure|trigger)\b").unwrap());
    static MARK: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\$[A-Za-z_]*\$").unwrap());
    static BEGIN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^\s*begin\b|\bbegin\s*$").unwrap());
    static END: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^\s*end\b").unwrap());
    static INNER: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?i)^\s*end\s+(if|loop|case|while|repeat|for)\b").unwrap());
    if !ROUTINE.is_match(lines[at]) {
        return code_end(".sql", lines, at);
    }
    let (level, mut marks, mut begun) = (indent(lines[at]), 0, false);
    for (i, line) in lines.iter().enumerate().skip(at) {
        marks += MARK.find_iter(line).count();
        begun |= BEGIN.is_match(line);
        let ends = if marks > 0 { marks % 2 == 0 && line.contains(';') } else if begun { indent(line) <= level && END.is_match(line) && !INNER.is_match(line) } else { line.trim_end().ends_with(';') };
        if ends {
            return i;
        }
    }
    lines.len() - 1
}

/// What the reader is inside of. A bracket waits for its partner; in a text, brackets do not count.
#[derive(PartialEq)]
enum In {
    Bracket,
    /// `${` in a JavaScript template: its `}` goes back into the text.
    Hole,
    Comment,
    /// A text over several lines, with what ends it, and whether `\` protects a character.
    Text(String, bool),
}

/// Code with brackets, and Python: up to where every bracket is closed and the next line starts something new.
fn code_end(ext: &str, lines: &[&str], at: usize) -> usize {
    let level = indent(lines[at]);
    let python = ext == ".py";
    let js = matches!(ext, ".js" | ".mjs" | ".cjs" | ".ts" | ".mts" | ".cts" | ".tsx" | ".jsx" | ".vue" | ".svelte");
    let mut inside: Vec<In> = Vec::new();
    // The last character that is not a space or comment, to tell a division from a regular expression.
    let mut before = ' ';
    let mut end = at;
    for (i, line) in lines.iter().enumerate().skip(at) {
        let mut last = ' ';
        let mut rest = *line;
        while let Some(c) = rest.chars().next() {
            let skip = |n: usize| rest.get(n..).unwrap_or("");
            match inside.last() {
                Some(In::Comment) => {
                    let Some(n) = rest.find("*/") else { break };
                    inside.pop();
                    rest = skip(n + 2);
                    continue;
                }
                Some(In::Text(close, escapes)) => {
                    if *escapes && c == '\\' {
                        rest = skip(1 + rest[1..].chars().next().map_or(0, char::len_utf8));
                    } else if rest.starts_with(close.as_str()) {
                        rest = skip(close.len());
                        inside.pop();
                        last = '"';
                    } else if js && rest.starts_with("${") {
                        inside.push(In::Hole);
                        rest = skip(2);
                    } else {
                        rest = skip(c.len_utf8());
                    }
                    continue;
                }
                _ => {}
            }
            let comment = match ext {
                ".py" => c == '#',
                ".sql" => rest.starts_with("--"),
                ".php" => rest.starts_with("//") || (c == '#' && !rest.starts_with("#[")),
                ".graphql" => c == '#',
                ".css" => false,
                _ => rest.starts_with("//"),
            };
            if comment {
                break;
            }
            if !python && rest.starts_with("/*") {
                inside.push(In::Comment);
                rest = skip(2);
                continue;
            }
            if c.is_whitespace() {
                rest = skip(c.len_utf8());
                continue;
            }
            let previous = if last == ' ' { before } else { last };
            last = c;
            before = c;
            // Texts that may go over several lines.
            let raw = if ext == ".rs" && c == 'r' && !previous.is_alphanumeric() { raw_start(rest) } else { None };
            let long = match c {
                _ if raw.is_some() => raw,
                '"' | '\'' if rest.starts_with(&c.to_string().repeat(3)) && !js => Some((3, c.to_string().repeat(3), true)),
                '`' if js => Some((1, "`".into(), true)),
                '`' if ext == ".go" => Some((1, "`".into(), false)),
                '"' if matches!(ext, ".rs" | ".php") => Some((1, "\"".into(), true)),
                '\'' if ext == ".php" => Some((1, "'".into(), true)),
                '\'' if ext == ".sql" => Some((1, "'".into(), false)),
                _ => None,
            };
            if let Some((n, close, escapes)) = long {
                inside.push(In::Text(close, escapes));
                rest = skip(n);
                continue;
            }
            // Texts on one line. Without an end it is an apostrophe, as in the text of a page or a Rust lifetime.
            let regex = js && c == '/' && !rest.starts_with("/>") && (matches!(previous, ' ' | '(' | ',' | '=' | ':' | '[' | '!' | '&' | '|' | '?' | '{' | ';' | '>') || line[..line.len() - rest.len()].trim_end().ends_with("return"));
            let length = match c {
                '\'' if ext == ".rs" => rust_char(rest),
                '"' | '\'' => closing(rest, c, false),
                '/' if regex => closing(rest, '/', true),
                _ => None,
            };
            if let Some(n) = length {
                last = '"';
                before = '"';
                rest = skip(n);
                continue;
            }
            match c {
                '{' | '(' | '[' => inside.push(In::Bracket),
                // One more than was opened: the first line began with it, as in `} else {`.
                '}' | ')' | ']' => drop(inside.pop()),
                _ => {}
            }
            rest = skip(c.len_utf8());
        }
        if line.trim().is_empty() {
            continue;
        }
        end = i;
        if !inside.is_empty() {
            continue;
        }
        let Some(mut next) = next_line(lines, i) else { break };
        // A comment at the edge does not end a Python block when more of the block follows.
        while python && lines[next].trim_start().starts_with('#') && indent(lines[next]) <= level && let Some(n) = next_line(lines, next) {
            next = n;
        }
        let (deeper, t) = (indent(lines[next]) > level, lines[next].trim_start());
        let touches = next == i + 1;
        let goes_on = if python {
            deeper
        } else if ext == ".sql" {
            last != ';'
        } else {
            let css = matches!(ext, ".css" | ".scss" | ".less");
            match last {
                ' ' => touches, // only a comment so far
                ';' => false,
                '}' => touches && !css && (t.starts_with(['.', '?', ':', '|', '&', '>']) || ["else", "catch", "finally"].iter().any(|w| t.starts_with(w))),
                ',' if css => touches,
                _ => t.starts_with('{') || (touches && (deeper || t.starts_with(['.', '?', ':', '|', '&', '>']) || t.starts_with("where "))),
            }
        };
        if !goes_on {
            break;
        }
    }
    end
}

/// `r"` or `r#"` in Rust: its length, what ends it, and that `\` means nothing in it.
fn raw_start(rest: &str) -> Option<(usize, String, bool)> {
    let marks = rest[1..].bytes().take_while(|b| *b == b'#').count();
    rest[1 + marks..].starts_with('"').then(|| (marks + 2, format!("\"{}", "#".repeat(marks)), false))
}

/// Length of `'x'` or `'\n'`, None for a lifetime such as `'a`.
fn rust_char(rest: &str) -> Option<usize> {
    let mut chars = rest.char_indices().skip(1);
    if chars.next()?.1 == '\\' {
        return closing(rest, '\'', false);
    }
    chars.next().filter(|(_, c)| *c == '\'').map(|(n, _)| n + 1)
}

/// Length of a text that ends on this line, both quotes included. In a regular expression a `/` inside [ ] does not end it.
fn closing(rest: &str, quote: char, regex: bool) -> Option<usize> {
    let (mut escaped, mut set) = (false, false);
    for (n, c) in rest.char_indices().skip(1) {
        if escaped {
            escaped = false;
        } else if c == '\\' {
            escaped = true;
        } else if regex && matches!(c, '[' | ']') {
            set = c == '[';
        } else if c == quote && !set {
            return Some(n + c.len_utf8());
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Name, first and last line of each part.
    fn all(rel: &str, text: &str) -> Vec<(String, usize, usize)> {
        parts_of(rel, text).into_iter().map(|p| (p.name, p.from, p.to)).collect()
    }
    fn is(rel: &str, text: &str, want: &[(&str, usize, usize)]) {
        assert_eq!(all(rel, text), want.iter().map(|(n, a, b)| (n.to_string(), *a, *b)).collect::<Vec<_>>(), "{rel}");
    }

    #[test]
    fn javascript() {
        is("a.ts", "const RATE = 5\nconst next = 6\n\n/**\n * Signs in.\n */\nexport async function login(\n  user: string,\n): Promise<{ ok: boolean }>\n{\n  const re = /[\"'{/]/, t = `a } ${user + `{`} '`; // }\n  return { ok: re.test(t) }\n}\nexport const out = () =>\n  1;\ntype A =\n  | { a: 1 }\n  | { b: 2 }\ntype B = {}\n",
            &[("RATE", 1, 1), ("next", 2, 2), ("login", 4, 13), ("out", 14, 15), ("A", 16, 18), ("B", 19, 19)]);
        is("a.tsx", "function Hint() {\n  useEffect(() => {\n    go()\n  })\n  return <p>Don't {name</p>}\n    it's {fine}\n}\nfunction After() {}\n", &[("Hint", 1, 7), ("After", 8, 8)]);
        is("a.ts", "export function f(a: string): string;\nexport function f(a: number): string;\nexport function f(a: any) {\n  return a;\n}\n", &[("f", 1, 5)]);
        is("a.ts", "export interface A<\n  T = any,\n> {\n  a: T;\n}\ntype B = Pick<\n  A,\n  'a'\n> & {\n  b: 1;\n};\nconst c = 1;\n", &[("A", 1, 5), ("B", 6, 11), ("c", 12, 12)]);
        is("a.ts", "@Component({\n  selector: 'x',\n})\nclass A {\n  @Input() a = 1;\n\n  load(id) {\n    return id;\n  }\n}\nclass B {\n  load(id) {\n  }\n}\n", &[("A", 1, 10), ("A.load", 7, 9), ("B", 11, 14), ("B.load", 12, 13)]);
    }

    #[test]
    fn other_languages_with_braces() {
        is("a.rs", "impl<'a> Store<'a> {\n    /// Reads '{'.\n    #[inline]\n    fn get(&'a self) -> char {\n        let _ = r#\"}\"{\"#;\n        '{'\n    }\n}\nimpl fmt::Display for Other {\n    fn fmt(&self) {}\n}\nstruct Unit;\nfn last() {}\n",
            &[("Store.get", 2, 7), ("Other.fmt", 10, 10), ("Unit", 12, 12), ("last", 13, 13)]);
        is("a.go", "// Get reads.\nfunc (s *Store) Get(id int) string {\n\treturn `}` + s.a\n}\n\nfunc main() {\n}\n", &[("Store.Get", 1, 4), ("main", 6, 7)]);
        is("A.cs", "[Table(\"a\")]\npublic class A\n{\n    /// <summary>x</summary>\n    [HttpGet(\"/a\")]\n    public async Task<int> Load(int id)\n    {\n        return 1;\n    }\n}\n", &[("A", 1, 10), ("A.Load", 4, 9)]);
        is("a.php", "<?php\nclass A extends B\n{\n    public function up(): void\n    {\n        $a = 'it\\'s {';\n    }\n}\n", &[("A", 2, 8), ("A.up", 4, 7)]);
        is("a.cpp", "int get(int id) {\n  return '{';\n}\nint b;\n", &[("get", 1, 3)]);
    }

    #[test]
    fn languages_without_braces() {
        is("a.py", "@app.get(\"/a\")\ndef a(\n    x,\n):\n    \"\"\"Text\nat the edge.\n    \"\"\"\n    return x  # (\n\nclass B:\n    def c(self):\n        pass\n\n    # Next.\n# Old.\n    async def d(self): pass\n# Next.\nX = 1\n",
            &[("a", 1, 8), ("B", 10, 16), ("B.c", 11, 12), ("B.d", 16, 16)]);
        is("a.rb", "class A\n  def b\n    1\n  rescue X\n    2\n  end\n\n  def c = 1\nend\n", &[("A", 1, 9), ("A.b", 2, 6), ("A.c", 8, 8)]);
        is("a.sh", "go() {\n  cat <<E\nit's\nE\n}\nstop() { :; }\n", &[("go", 1, 5), ("stop", 6, 6)]);
        is("a.sql", "-- People.\nCREATE TABLE users (\n  id int, -- ; it's\n  n text DEFAULT ';'\n)\nENGINE=InnoDB;\nCREATE FUNCTION f() RETURNS int AS $$\nBEGIN\n  RETURN 1;\nEND;\n$$ LANGUAGE plpgsql;\nCREATE TRIGGER t AFTER INSERT ON users\nBEGIN\n  IF 1 THEN\n    SELECT 1;\n  END IF;\nEND;\nCREATE INDEX i ON users (id);\n",
            &[("users", 1, 6), ("f", 7, 11), ("t", 12, 17), ("i", 18, 18)]);
    }

    #[test]
    fn finds_a_part_by_text() {
        let at = |rel: &str, text: &str, piece: &str| by_text(rel, text, piece).iter().map(|p| (p.from, p.to)).collect::<Vec<_>>();
        assert_eq!(at("a.ts", "function f() {\n  const save = () => {\n    go()\n  }\n  // save\n  save()\n}\n", "const save ="), [(2, 4)]);
        assert_eq!(at("a.ts", "on('x', () => {\n  a()\n})\nb()\n", "on('x'"), [(1, 3)]);
        assert_eq!(at("a.ts", "if (a) {\n  b()\n} else {\n  c()\n}\nd()\n", "} else"), [(3, 5)]);
        assert_eq!(at("a.yml", "jobs:\n  build:\n    steps:\n    - a\n    - b\n  test:\n    x: 1\n", "build:"), [(2, 5)]);
        assert_eq!(at("a.css", ".a,\n.b {\n  c: url(http://x);\n}\n.c {}\n", ".a,"), [(1, 4)]);
        assert_eq!(at("Makefile", "all: a\n\tgo\nb:\n\tstop\n", "all:"), [(1, 2)]);
        assert_eq!(at("a.json", "{\n  \"a\": {\n    \"b\": 1\n  },\n  \"c\": 2\n}\n", "\"a\""), [(2, 4)]);
        assert!(at("a.ts", "x\n", "y").is_empty());
    }

    #[test]
    fn a_fingerprint_follows_the_code_and_not_its_place() {
        assert_eq!(print_of("  a() {\r\n    b\r\n  }"), print_of("a() {\n  b  \n}"));
        assert_ne!(print_of("a() {\n  b\n}"), print_of("a() {\n  c\n}"));
        assert_eq!(renamed("function a() { a(ab, $a, x.a) }", "a", "b"), "function b() { b(ab, $a, x.b) }");
    }
}
