@echo off
chcp 65001 >nul
cd /d "%~dp0"
where node >nul 2>nul
if %errorlevel%==0 (
  node serve.mjs
  goto :eof
)
where python >nul 2>nul
if %errorlevel%==0 (
  start "" "http://127.0.0.1:5175/"
  echo Mecam: http://127.0.0.1:5175/   close this window to stop
  python -m http.server 5175 --bind 127.0.0.1 --directory app
  goto :eof
)
echo.
echo Mecam needs Node.js (free): https://nodejs.org
echo China mirror: https://npmmirror.com/mirrors/node/
echo Install it, then double-click this file again.
pause
