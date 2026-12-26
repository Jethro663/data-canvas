@echo off
rem jdc CLI wrapper (Windows). AGENTS.md files from before 2026-12-26 name this path.
rem The program itself is in bin\, which the start script fills.
if not exist "%~dp0bin\jdc.exe" (
  echo {"error":{"code":"APP_UNAVAILABLE","message":"Run start.bat once; it installs the jdc command."}}
  exit /b 2
)
"%~dp0bin\jdc.exe" %*
