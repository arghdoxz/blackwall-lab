@echo off
setlocal EnableExtensions
cd /d "%~dp0" || (echo [ERROR] Cannot open the Blackwall Lab folder. Move it to a normal folder such as Documents and try again. & pause & exit /b 1)
title Blackwall Lab

rem Blackwall Lab launcher. Offline simulation; localhost only; makes no global changes.
rem Usage: START-LAB.bat [--no-open] [--check] [--repair] [--desktop] [--help]
rem Env:   BLACKWALL_PORT (default 5317), BLACKWALL_NO_OPEN=1

set "OPEN=1"
set "MODE=browser"
set "REPAIR=0"
set "PROBLEM=0"
if "%BLACKWALL_NO_OPEN%"=="1" set "OPEN=0"

:parse
if "%~1"=="" goto :parsed
if /i "%~1"=="--no-open" (set "OPEN=0") & shift & goto :parse
if /i "%~1"=="--check" (set "MODE=check") & shift & goto :parse
if /i "%~1"=="--repair" (set "REPAIR=1") & shift & goto :parse
if /i "%~1"=="--desktop" (set "MODE=desktop") & shift & goto :parse
if /i "%~1"=="--help" goto :help
if /i "%~1"=="-h" goto :help
if /i "%~1"=="/?" goto :help
echo [ERROR] Unknown option: %~1
echo Run START-LAB.bat --help for the list of options.
goto :fail
:parsed
if "%MODE%"=="check" set "OPEN=0"

rem --- Wrong place? (zip preview, or not the project folder) ---
echo "%~dp0" | findstr /i /c:".zip\\" >nul 2>nul
if not errorlevel 1 goto :notextracted
if not exist "package.json" goto :notextracted
if not exist "apps\server\src\index.ts" goto :notextracted
goto :prereq

:notextracted
echo.
echo [ERROR] This does not look like an extracted Blackwall Lab folder.
echo Running from inside a .zip does not work.
echo Recovery: right-click the zip, choose Extract All..., open the extracted
echo folder, then double-click START-LAB.bat there.
goto :fail

:prereq
where node >nul 2>nul
if errorlevel 1 goto :nonode
set "NODEVER="
set "NODEMAJOR="
for /f "delims=" %%v in ('node -p "process.versions.node"') do set "NODEVER=%%v"
for /f "delims=" %%v in ('node -p "process.versions.node.split('.')[0]"') do set "NODEMAJOR=%%v"
if not defined NODEMAJOR goto :badnode
if %NODEMAJOR% LSS 22 goto :oldnode
where npm >nul 2>nul
if errorlevel 1 goto :nonpm
set "NPMVER="
for /f "delims=" %%v in ('npm -v') do set "NPMVER=%%v"
goto :prereqok

:nonode
echo.
echo [ERROR] Node.js was not found on PATH.
echo Blackwall Lab needs Node.js 22 or newer ^(LTS is fine^).
echo Recovery: install it from https://nodejs.org/ ^(the zip/portable build needs no admin^),
echo then close this window, open a new one and run this file again.
goto :fail
:badnode
echo [ERROR] Could not read the Node.js version. Reinstall Node.js 22 or newer from https://nodejs.org/
goto :fail
:oldnode
echo.
echo [ERROR] Node.js %NODEVER% is too old. Blackwall Lab needs Node.js 22 or newer.
echo Recovery: install a current LTS from https://nodejs.org/ ^(it can sit beside the old one;
echo nothing is changed globally by this launcher^), open a new window and run this file again.
goto :fail
:nonpm
echo.
echo [ERROR] npm was not found on PATH. It normally ships with Node.js.
echo Recovery: reinstall Node.js 22 or newer from https://nodejs.org/ and open a new window.
goto :fail

:prereqok
if "%MODE%"=="check" goto :check
if "%REPAIR%"=="1" goto :repair
goto :ensure

rem --- --check: report only ---
:check
echo Blackwall Lab - environment check
echo   Node.js : %NODEVER% ^(need 22 or newer^) - OK
echo   npm     : %NPMVER% - OK
call :depsstate
if "%DEPS%"=="ok" (echo   Deps    : installed, up to date) else (echo   Deps    : %DEPS% - run START-LAB.bat to install ^(needs internet once^) & set "PROBLEM=1")
call :buildstate
if "%BUILD%"=="fresh" (echo   Web UI  : build is fresh) else (echo   Web UI  : build %BUILD% - run START-LAB.bat to build & set "PROBLEM=1")
set "ZIPS=none"
for %%f in ("release\*.zip") do set "ZIPS=found"
if "%ZIPS%"=="found" (echo   Release : release\*.zip present) else (echo   Release : no release\*.zip ^(only needed for the portable desktop build^))
if exist "release\.pack\Blackwall Lab-win32-x64\BlackwallLab.exe" (echo   Desktop : packaged app extracted) else (echo   Desktop : packaged app not built ^(npm run package:win^))
if "%PROBLEM%"=="1" (echo Result: action needed. & endlocal & exit /b 1)
echo Result: ready.
endlocal
exit /b 0

rem --- --repair ---
:repair
echo This removes the "node_modules" and "apps\web\dist" folders inside:
echo   %CD%
echo and then reinstalls dependencies ^(npm ci^) and rebuilds the web UI.
choice /c YN /n /m "Delete node_modules and apps\web\dist and reinstall? [y/N] "
if errorlevel 2 (echo Repair cancelled. & goto :cancelled)
if exist "node_modules" rmdir /s /q "node_modules"
if exist "apps\web\dist" rmdir /s /q "apps\web\dist"
if exist "node_modules" (
  echo [ERROR] Could not delete node_modules. Close editors/terminals using this folder and try again.
  goto :fail
)
goto :ensure

:cancelled
endlocal
exit /b 0

rem --- install + build as needed ---
:ensure
call :depsstate
if "%DEPS%"=="ok" goto :built
echo Installing dependencies ^(npm ci, one time, needs internet once^)...
call npm ci --no-audit --no-fund
if errorlevel 1 goto :ciFailed

:built
call :buildstate
if "%BUILD%"=="fresh" goto :launch
echo Building the web UI ^(%BUILD%^)...
call npm run build
if errorlevel 1 goto :buildFailed
goto :launch

:ciFailed
echo.
echo [ERROR] "npm ci" failed.
echo Recovery:
echo   1. Check your internet connection ^(this step downloads packages once^).
echo   2. On a corporate network a proxy may block the registry; configure npm for it
echo      yourself ^(this launcher never changes npm or system settings^).
echo   3. Close anything using this folder, delete the "node_modules" folder, run again,
echo      or run START-LAB.bat --repair.
goto :fail

:buildFailed
echo.
echo [ERROR] The web UI build failed.
echo Recovery: run START-LAB.bat --repair ^(clean reinstall and rebuild^). If it keeps
echo failing, see docs\verification.md and RUNBOOK.md ^(Troubleshooting^).
goto :fail

rem --- start ---
:launch
if "%MODE%"=="desktop" goto :desktop
if "%OPEN%"=="1" (set "BLACKWALL_OPEN=1") else (set "BLACKWALL_OPEN=0")
echo Starting Blackwall Lab ^(Ctrl+C to stop^)...
rem node runs directly ^(not via npm^) so Ctrl+C is not intercepted by npm.cmd; it is the last command.
node --import tsx apps\server\src\index.ts & goto :stopped

:stopped
set "RC=%ERRORLEVEL%"
if "%RC%"=="0" (endlocal & exit /b 0)
echo.
echo Blackwall Lab stopped with exit code %RC%.
echo If the port was busy, set BLACKWALL_PORT to another number and run again.
goto :fail

rem --- --desktop ---
:desktop
if exist "release\.pack\Blackwall Lab-win32-x64\BlackwallLab.exe" (
  echo Starting the packaged desktop app...
  start "" "%CD%\release\.pack\Blackwall Lab-win32-x64\BlackwallLab.exe"
  endlocal
  exit /b 0
)
if exist "node_modules\electron\dist\electron.exe" if exist "dist-app\desktop\main.mjs" (
  echo Starting the desktop app in development mode...
  call npm run desktop:dev
  if errorlevel 1 goto :fail
  endlocal
  exit /b 0
)
echo.
echo [ERROR] The desktop app is not built yet.
echo Recovery: run "npm run package:win" in this folder ^(builds release\ with the portable app^),
echo then run START-LAB.bat --desktop again. Or just run START-LAB.bat for browser mode.
goto :fail

rem --- helpers ---
:depsstate
set "DEPS=ok"
if not exist "node_modules\.package-lock.json" (set "DEPS=missing") & goto :eof
node -e "const f=require('fs');process.exit(f.statSync('package-lock.json').mtimeMs>f.statSync('node_modules/.package-lock.json').mtimeMs+2000?1:0)" >nul 2>nul
if errorlevel 1 set "DEPS=outdated"
goto :eof

:buildstate
set "BUILD=fresh"
if not exist "apps\web\dist\index.html" (set "BUILD=missing") & goto :eof
node -e "const fs=require('fs'),p=require('path');let t=fs.statSync('apps/web/dist/index.html').mtimeMs;function w(d){for(const e of fs.readdirSync(d,{withFileTypes:true})){const f=p.join(d,e.name);if(e.isDirectory()){if(w(f))return 1}else if(fs.statSync(f).mtimeMs>t)return 1}return 0}let s=0;for(const f of ['apps/web/index.html','apps/web/vite.config.ts']){try{if(fs.statSync(f).mtimeMs>t)s=1}catch(e){}}try{if(w('apps/web/src'))s=1}catch(e){}process.exit(s)" >nul 2>nul
if errorlevel 1 set "BUILD=stale"
goto :eof

:help
echo Blackwall Lab launcher ^(offline simulation, localhost only^)
echo.
echo   START-LAB.bat              install if needed, build if needed, start, open the browser
echo   START-LAB.bat --no-open    same, but do not open the browser
echo   START-LAB.bat --check      report Node/npm/deps/build state only ^(exit 0 ok, 1 problem^)
echo   START-LAB.bat --repair     delete node_modules and apps\web\dist ^(asks first^), reinstall, rebuild
echo   START-LAB.bat --desktop    start the packaged desktop app ^(or dev mode^) instead of the browser
echo   START-LAB.bat --help       this text
echo.
echo Environment: BLACKWALL_PORT ^(default 5317^), BLACKWALL_NO_OPEN=1
echo Options may be combined, e.g. --repair --no-open.
endlocal
exit /b 0

:fail
echo.
if "%OPEN%"=="1" pause
endlocal
exit /b 1
