@echo off
title KUTIS Chat Bridge
cd /d "%~dp0"
set "NODE=%~dp0node\node.exe"
if not exist "%NODE%" set "NODE=node"
"%NODE%" -e "process.exit(+process.versions.node.split('.')[0]>=24?0:1)" 2>nul
if errorlevel 1 (echo Node.js 24 or newer is required: https://nodejs.org & pause & exit /b 1)
if not exist node_modules (echo Installing, one time only... & call npm ci --omit=dev --no-audit --no-fund || (pause & exit /b 1))
if not defined OPEN_BROWSER set OPEN_BROWSER=1
echo Keep this window open while the bridge is working.
"%NODE%" --disable-warning=ExperimentalWarning src/server.js
if errorlevel 1 pause
