@echo off
setlocal
cd /d "%~dp0"
set "url=http://127.0.0.1:5196/"
curl.exe -fsS --max-time 2 "%url%" 2>nul | findstr /c:"data-lab-loading" >nul
if not errorlevel 1 (
  start "" "%url%"
  exit /b
)
node serve.mjs 5196 --open
if errorlevel 1 pause
