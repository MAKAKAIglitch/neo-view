#!/usr/bin/env sh
set -eu
cd "$(dirname "$0")"

if ! command -v cargo >/dev/null 2>&1; then
  echo "Rust and Cargo were not found. Install Rust 1.89 or newer from https://rustup.rs/."
  exit 1
fi

echo "Building Neo View in release mode..."
cargo build --release

echo "Starting Neo View at http://127.0.0.1:8765"
if command -v xdg-open >/dev/null 2>&1; then
  xdg-open http://127.0.0.1:8765 >/dev/null 2>&1 &
elif command -v open >/dev/null 2>&1; then
  open http://127.0.0.1:8765
fi

exec ./target/release/neo-view
