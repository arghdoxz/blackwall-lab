@echo off
setlocal EnableExtensions
cd /d "%~dp0"
title Blackwall Lab

rem Options: --no-open (do not open the browser). Env: BLACKWALL_PORT (default 5317), BLACKWALL_NO_OPEN=1.
set "OPEN=1"
if /i "%~1"=="--no-open" set "OPEN=0"
if "%BLACKWALL_NO_OPEN%"=="1" set "OPEN=0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo [ERROR] Node.js was not found on PATH.
  echo Blackwall Lab needs Node.js 22 or newer ^(LTS is fine^).
  echo Get it from https://nodejs.org/ ^(no admin needed with the zip/portable build^), then run this file again.
  goto :fail
)
for /f "delims=" %%v in ('node -p "process.versions.node.split('.')[0]"') do set "NODEMAJOR=%%v"
if not defined NODEMAJOR (
  echo [ERROR] Could not read the Node.js version. Reinstall Node.js 22 or newer from https://nodejs.org/
  goto :fail
)
if %NODEMAJOR% LSS 22 (
  echo.
  echo [ERROR] Node.js %NODEMAJOR% is too old. Blackwall Lab needs Node.js 22 or newer.
  echo Get a current LTS from https://nodejs.org/ and run this file again.
  goto :fail
)

set "NEEDINSTALL=0"
if not exist "node_modules\.package-lock.json" set "NEEDINSTALL=1"
if "%NEEDINSTALL%"=="0" (
  rem package-lock.json newer than the installed marker -> reinstall
  powershell -NoProfile -Command "if ((Get-Item 'package-lock.json').LastWriteTime -gt (Get-Item 'node_modules\.package-lock.json').LastWriteTime) { exit 1 } else { exit 0 }" >nul 2>nul
  if errorlevel 1 set "NEEDINSTALL=1"
)
if "%NEEDINSTALL%"=="1" (
  echo Installing dependencies ^(npm ci, one time, needs internet once^)...
  call npm ci --no-audit --no-fund
  if errorlevel 1 (
    echo.
    echo [ERROR] "npm ci" failed.
    echo Recovery: check your internet connection, close anything using this folder, delete the "node_modules" folder, then run this file again.
    goto :fail
  )
)

if not exist "apps\web\dist\index.html" (
  echo Building the web UI...
  call npm run build
  if errorlevel 1 (
    echo.
    echo [ERROR] Build failed. Delete "apps\web\dist" and "node_modules", then run this file again. If it keeps failing, see docs\verification.md.
    goto :fail
  )
)

if "%OPEN%"=="1" (set "BLACKWALL_OPEN=1") else (set "BLACKWALL_OPEN=0")
echo Starting Blackwall Lab ^(Ctrl+C to stop; answer N if asked "Terminate batch job"^)...
call npm run start
set "RC=%ERRORLEVEL%"
if not "%RC%"=="0" (
  echo.
  echo Blackwall Lab stopped with exit code %RC%.
  goto :fail
)
endlocal
exit /b 0

:fail
echo.
if "%OPEN%"=="1" pause
endlocal
exit /b 1
