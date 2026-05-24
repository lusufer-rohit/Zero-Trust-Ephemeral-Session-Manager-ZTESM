@echo off
title Encrypted Session Manager Server
echo ========================================================
echo    ENCRYPTED SESSION MANAGER SERVER - WINDOWS   
echo ========================================================
echo.
cd /d "%~dp0"

REM ===== STEP 1: Check Node.js =====
echo [1/5] Checking Node.js...
where node >nul 2>&1
IF %ERRORLEVEL% NEQ 0 (
    echo [!] Node.js is not installed!
    echo [*] Downloading Node.js v20 Installer...
    powershell -Command "Invoke-WebRequest -Uri 'https://nodejs.org/dist/v20.11.1/node-v20.11.1-x64.msi' -OutFile 'nodejs.msi'"
    echo [*] Installing Node.js - Please wait...
    msiexec /i nodejs.msi /passive /norestart
    del nodejs.msi
    set "PATH=%PATH%;C:\Program Files\nodejs"
    echo [*] Node.js installed! You may need to restart this script.
) else (
    for /f "tokens=*" %%i in ('node -v') do echo [*] Node.js %%i found.
)

REM ===== STEP 2: Install Dependencies =====
echo.
echo [2/5] Installing dependencies...
if exist "node_modules" (
    echo [*] Cleaning old node_modules...
    rmdir /s /q "node_modules"
)
if exist "package-lock.json" del /q "package-lock.json"

echo [*] Running npm install...
call npm install --no-audit --no-fund 2>&1
IF %ERRORLEVEL% NEQ 0 (
    echo [!] npm install failed with error code %ERRORLEVEL%
    echo [!] Please check the error above and try again.
    pause
    exit /b 1
)
echo [*] Dependencies installed successfully!

REM ===== STEP 3: Start Server =====
echo.
echo [3/5] Starting Node.js Server...
start /B node server.js

echo [*] Waiting for server to initialize...
timeout /t 4 /nobreak >nul

REM ===== STEP 4: Open Dashboard =====
echo.
echo [4/5] Opening Local Dashboard...
start https://api.lusufer.eu.cc/

REM ===== STEP 5: Cloudflare Tunnel =====
echo.
echo [5/5] Starting Cloudflare Tunnel...

if not exist "cloudflared.exe" (
    where cloudflared >nul 2>&1
    IF %ERRORLEVEL% NEQ 0 (
        echo [*] Downloading cloudflared.exe...
        powershell -Command "Invoke-WebRequest -Uri 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe' -OutFile 'cloudflared.exe'"
        echo [*] Download complete!
    )
)

if exist "config.yml" (
    echo [*] Using named tunnel from config.yml...
    if exist "cloudflared.exe" (
        .\cloudflared.exe tunnel --config config.yml run encrypted-session-manager
    ) else (
        cloudflared tunnel --config config.yml run encrypted-session-manager
    )
) else (
    echo [*] Starting Quick Tunnel...
    if exist "cloudflared.exe" (
        .\cloudflared.exe tunnel --url http://localhost:3000
    ) else (
        cloudflared tunnel --url http://localhost:3000
    )
)

pause
