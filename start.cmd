@echo off
cd /d "%~dp0"
if not exist "node_modules" call npm install --no-audit --no-fund
if not exist "bin\SilentPrint.exe" powershell -NoProfile -ExecutionPolicy Bypass -File setup.ps1
node src/server.js
pause
