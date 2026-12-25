@echo off
rem Start J-D-C on Windows.
rem   start.bat [workspace-folder] [--port 4848] [--no-open] [--rebuild]
rem Installs dependencies and builds the UI on first run (needs Node.js 20+ and npm),
rem then starts the local service on 127.0.0.1 and opens the browser.
rem A relative workspace folder is looked up from the folder you are in, so this
rem script returns there (popd) before it starts the service.
setlocal

where node >nul 2>nul
if errorlevel 1 (
  echo J-D-C needs Node.js 20 or newer: https://nodejs.org/
  pause
  exit /b 1
)
for /f %%v in ('node -p "process.versions.node.split('.')[0]"') do set NODE_MAJOR=%%v
if %NODE_MAJOR% LSS 20 (
  echo J-D-C needs Node.js 20 or newer.
  pause
  exit /b 1
)

set REBUILD=0
for %%a in (%*) do if "%%~a"=="--rebuild" set REBUILD=1

pushd "%~dp0"
if not exist node_modules (
  echo Installing dependencies ^(first run only^)...
  call npm ci --no-audit --no-fund || call npm install --no-audit --no-fund
)
if not exist dist\index.html set REBUILD=1
if "%REBUILD%"=="1" (
  echo Building the J-D-C interface...
  call npm run build || (pause & exit /b 1)
)
popd

rem The service ignores --rebuild, so all arguments pass through as they were typed.
node "%~dp0server\main.mjs" %*
