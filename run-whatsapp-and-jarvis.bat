@echo off
setlocal
cd /d "%~dp0"
if not exist "node_modules\whatsapp-web.js" goto setup
if not exist "jarvis\node_modules\.bin\next.cmd" goto setup
if not exist "jarvis\.env.local" goto setup
goto ready
:setup
call "%~dp0setup-windows.bat"
if errorlevel 1 exit /b 1
:ready
start "WhatsApp Server" node --env-file=jarvis/.env.local whatsapp-server.js
call "%~dp0start-jarvis.bat"
exit /b %errorlevel%
