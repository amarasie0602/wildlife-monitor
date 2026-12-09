@echo off
title Yala Wildlife Command - server
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js is not installed. Get it from https://nodejs.org & pause & exit /b 1)
if not exist node_modules (
  echo Installing packages, first run only...
  call npm install --no-audit --no-fund || (echo npm install failed - see the error above & pause & exit /b 1)
)
node server\index.js --open
pause
