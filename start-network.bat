@echo off
title Hospital Ops Desk
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js is not installed on this computer.
  echo Install the LTS version from https://nodejs.org and then open this file again.
  pause
  exit /b 1
)
rem Other computers on the hospital network
start "" /min cmd /c "timeout /t 2 /nobreak >nul & start msedge --app=http://localhost:4870"
node server.js --network
pause
