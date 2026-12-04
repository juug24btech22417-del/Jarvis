@echo off
setlocal
cd /d "%~dp0"
node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 24 ? 0 : 1)"
if errorlevel 1 (
  echo Install Node.js 24 LTS with npm, reopen your terminal, and run setup again.
  exit /b 1
)
if not exist "jarvis\.env.local" (
  copy /-Y ".env.example" "jarvis\.env.local" >nul
  if errorlevel 1 exit /b 1
)
rem Playwright installs Chromium below for both the app and WhatsApp.
set "PUPPETEER_SKIP_DOWNLOAD=true"
call npm ci
if errorlevel 1 exit /b 1
cd jarvis
call npm ci
if errorlevel 1 exit /b 1
call node_modules\.bin\playwright.cmd install chromium
if errorlevel 1 exit /b 1
call npm run db:setup
if errorlevel 1 exit /b 1
echo Setup complete. Add your credentials to jarvis\.env.local, then run start-jarvis.bat.
