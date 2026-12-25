#!/usr/bin/env sh
# Start J-D-C on Linux or macOS.
#   ./start.sh [workspace-folder] [--port 4848] [--no-open] [--rebuild]
# Installs dependencies and builds the UI on first run (needs Node.js 20+ and npm),
# then starts the local service on 127.0.0.1 and opens the browser.
# A relative workspace folder is looked up from the folder you are in, so this
# script changes folder only inside the ( ) groups below.
set -e
APP_DIR="$(cd "$(dirname "$0")" && pwd)"

if ! command -v node >/dev/null 2>&1; then
  echo "J-D-C needs Node.js 20 or newer: https://nodejs.org/" >&2
  exit 1
fi
NODE_MAJOR=$(node -p "process.versions.node.split('.')[0]")
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "J-D-C needs Node.js 20 or newer (found $(node -v))." >&2
  exit 1
fi

REBUILD=0
for a in "$@"; do [ "$a" = "--rebuild" ] && REBUILD=1; done

if [ ! -d "$APP_DIR/node_modules" ]; then
  echo "Installing dependencies (first run only)..."
  (cd "$APP_DIR" && { npm ci --no-audit --no-fund || npm install --no-audit --no-fund; })
fi
if [ ! -f "$APP_DIR/dist/index.html" ] || [ "$REBUILD" = "1" ]; then
  echo "Building the J-D-C interface..."
  (cd "$APP_DIR" && npm run build)
fi

# The service ignores --rebuild, so all arguments (including paths with spaces) pass through as-is.
exec node "$APP_DIR/server/main.mjs" "$@"
