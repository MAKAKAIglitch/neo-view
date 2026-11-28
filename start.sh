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
./target/release/neo-view &
server_pid=$!
cleanup() {
  kill "$server_pid" 2>/dev/null || true
}
trap cleanup INT TERM EXIT

ready=0
for _ in $(seq 1 15); do
  if curl --silent --fail http://127.0.0.1:8765/api/health >/dev/null; then
    ready=1
    break
  fi
  sleep 1
done

if [ "$ready" -ne 1 ]; then
  echo "Neo View did not respond on 127.0.0.1:8765. Check whether the port is already in use."
  exit 1
fi

if command -v xdg-open >/dev/null 2>&1; then
  xdg-open http://127.0.0.1:8765 >/dev/null 2>&1 &
elif command -v open >/dev/null 2>&1; then
  open http://127.0.0.1:8765
fi

wait "$server_pid"
