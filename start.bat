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

echo Starting Neo View at http://127.0.0.1:8765
start "" http://127.0.0.1:8765
target\release\neo-view.exe
if errorlevel 1 (
  echo Neo View stopped with an error.
  pause
)
