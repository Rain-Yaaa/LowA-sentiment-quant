@echo off
setlocal
cd /d "%~dp0"

if not exist "config.js" (
  echo First run: creating config.js from config.example.js
  copy /Y "config.example.js" "config.js" >nul
  echo Please edit config.js, then run this script again.
  notepad "config.js"
  exit /b 0
)

where python >nul 2>nul
if not errorlevel 1 goto PY
where node >nul 2>nul
if not errorlevel 1 goto NODE
echo Python or Node.js is required.
pause
exit /b 1

:PY
echo Open http://localhost:8080 in your browser.
start "" "http://localhost:8080"
python -m http.server 8080
exit /b 0

:NODE
echo Open http://localhost:3000 in your browser.
start "" "http://localhost:3000"
npx --yes serve -l 3000 .
exit /b 0
