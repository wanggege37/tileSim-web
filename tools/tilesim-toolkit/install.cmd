@echo off
where node >nul 2>nul
if errorlevel 1 (
  echo Install Node.js 20.3 or later from https://nodejs.org/ first.
  pause
  exit /b 1
)
node "%~dp0install.mjs" %*
set "INSTALL_EXIT=%errorlevel%"
pause
exit /b %INSTALL_EXIT%
