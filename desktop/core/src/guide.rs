//! Text of the AGENTS.md written into a new workspace. It tells coding agents
//! how to work in the folder. The text is in `agents-guide.md`. An existing AGENTS.md is never changed.

/// `cli` is the full command that runs this install's `jdc`.
/// `home` is the start of the paths of J-D-C's files (`Workspace::home`).
pub fn agents_guide(name: &str, cli: &str, home: &str) -> String {
    let windows = if cfg!(windows) {
        let powershell = if cli.starts_with('"') { format!("in PowerShell put `&` before the command (`& {cli} status`). ") } else { String::new() };
        format!("\nOn Windows: {powershell}PowerShell\nand cmd can strip the quotes inside JSON, so write JSON to a file and pass it with\n`--ops-file` or `--data-file` instead of `--ops` or `--data`.\n")
    } else {
        String::new()
    };
    include_str!("agents-guide.md").replace("\r\n", "\n").replace("{{windows}}\n", &(windows + "\n")).replace("{{jdc}}", cli).replace("{{home}}", home).replace("{{name}}", name)
}
