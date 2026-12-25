/**
 * Text of the small `jdc` script the desktop app writes for coding agents.
 *
 * exe:    the running app's executable. ELECTRON_RUN_AS_NODE makes it behave as
 *         plain Node, so no separate Node.js install is needed.
 * script: path of bin/jdc.mjs inside the app.
 *
 * An AppImage runs from a temporary folder that is gone once the app closes, so
 * the script checks for the executable and prints the CLI's usual JSON error
 * (exit code 2: app not running) instead of a shell error.
 */
const CLOSED = JSON.stringify({ error: { code: "APP_UNAVAILABLE", message: "Data Canvas is not running. Open it and try again. While it is closed you may edit the workspace files directly." } });

export function cliWrapper({ exe, script, platform = process.platform, env = process.env }) {
  if (platform === "win32") {
    // cmd.exe misreads non-English letters in a script, and user names have
    // them, so write the user's folder as a variable. A literal % is doubled.
    const quote = (p) => {
      const home = env.LOCALAPPDATA;
      const inHome = home && p.toLowerCase().startsWith(home.toLowerCase() + "\\");
      return `"${inHome ? "%LOCALAPPDATA%" : ""}${(inHome ? p.slice(home.length) : p).replaceAll("%", "%%")}"`;
    };
    return ["@echo off", "setlocal", `if not exist ${quote(exe)} (`, `  echo ${CLOSED}`, "  exit /b 2", ")", "set ELECTRON_RUN_AS_NODE=1", `${quote(exe)} ${quote(script)} %*`, ""].join("\r\n");
  }
  const quote = (p) => `'${p.replaceAll("'", "'\\''")}'`;
  return `#!/bin/sh
if [ ! -x ${quote(exe)} ]; then
  echo '${CLOSED}'
  exit 2
fi
ELECTRON_RUN_AS_NODE=1 exec ${quote(exe)} ${quote(script)} "$@"
`;
}
