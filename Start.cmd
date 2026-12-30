@echo off
title Social Media Management - keep this window open
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo Node.js is missing. This free program runs the app.
  echo 1. Press a key. The page https://nodejs.org opens.
  echo 2. Download the version marked LTS and install it with all standard choices.
  echo 3. Double-click Start again.
  echo.
  pause
  start "" https://nodejs.org/en/download
  exit /b 1
)
node scripts\start.mjs
if errorlevel 1 pause
