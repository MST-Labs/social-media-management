@echo off
title Put back a backup of Social Media Management
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is missing. Double-click Start first. It explains how to install it.
  echo.
  pause
  exit /b 1
)
node server\backup.ts --choose
echo.
pause
