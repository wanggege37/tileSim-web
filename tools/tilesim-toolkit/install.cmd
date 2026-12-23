@echo off
setlocal
chcp 65001 >nul
set "ENGINE=%~dp0tilesim-cli\runtime\node.exe"
if exist "%ENGINE%" goto run
where node.exe >nul 2>nul
if errorlevel 1 (
  echo 请在站点选择 Windows x64 免装版，或先从 https://nodejs.org/ 安装 Node.js 20.3 及以上版本。
  pause
  exit /b 1
)
set "ENGINE=node.exe"
:run
"%ENGINE%" "%~dp0install.mjs" %*
set "INSTALL_EXIT=%errorlevel%"
if "%~1"=="" pause
exit /b %INSTALL_EXIT%
