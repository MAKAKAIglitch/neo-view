@echo off
setlocal
cd /d "%~dp0"

where cargo >nul 2>nul
if errorlevel 1 (
  echo Rust and Cargo were not found.
  echo Install Rust 1.89 or newer from https://rustup.rs/ and reopen this window.
  pause
  exit /b 1
)

echo Building Neo View in release mode...
cargo build --release
if errorlevel 1 (
  echo Build failed. Review the Cargo error output above.
  pause
  exit /b 1
)

echo Starting the local Rust server...
start "" /b target\release\neo-view.exe
for /L %%i in (1,1,15) do (
  powershell -NoProfile -Command "try { Invoke-WebRequest -UseBasicParsing http://127.0.0.1:8765/api/health -TimeoutSec 1 | Out-Null; exit 0 } catch { exit 1 }" >nul 2>&1
  if not errorlevel 1 goto server_ready
  timeout /t 1 /nobreak >nul
)

echo Server did not respond at 127.0.0.1:8765. Check whether the port is already in use.
pause
exit /b 1

:server_ready
echo Neo View is ready: http://127.0.0.1:8765
start "" http://127.0.0.1:8765
echo Press Ctrl+C to stop the server.
pause >nul
