@echo off
cls
echo ==========================================
echo    J.A.R.V.I.S. Quick Start
echo ==========================================
echo.

cd /d "%~dp0\jarvis"

if not exist "node_modules\.bin\next.cmd" goto setup
if not exist ".env.local" goto setup
goto ready
:setup
call "%~dp0setup-windows.bat"
if errorlevel 1 exit /b 1
:ready
echo Starting JARVIS server...
echo.
echo This will open your default browser automatically.
echo.
echo Commands:
echo   - Say "Hey JARVIS" to wake
echo   - Click reactor to toggle sleep/wake
echo   - Enable camera for gesture control
echo.
echo Press Ctrl+C to stop the server
echo.

start /b cmd /c "timeout /t 8 >nul && start http://localhost:3000"

REM ── Composio trigger listener (sibling process). ────────────────────
REM Runs scripts/composio-listener.ts via tsx (Next.js ships with it as
REM a dev dep). Opens in a new window so logs are visible separately
REM from the next dev server. Set COMPOSIO_API_KEY in jarvis/.env.local
REM before starting. If the key is missing, the listener prints an
REM error and exits; the test-fire route still works without it.
node --env-file=.env.local -e "process.exit(process.env.COMPOSIO_API_KEY ? 0 : 1)"
if not errorlevel 1 start "JARVIS-Composio" cmd /c "node_modules\.bin\tsx.cmd scripts/composio-listener.ts"

call npm run dev
exit /b %errorlevel%
