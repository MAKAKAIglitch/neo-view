# Neo View

Local-first viewer for NeoStumbler exports.

## Run locally

Requirements: Python 3.10+ and a modern browser.

1. Clone the repository.
2. Run `start.bat` on Windows, or `./start.sh` on Linux/macOS.
3. Open http://127.0.0.1:8765.

No account, backend, telemetry, or upload service is used. Imported exports, edits, deletion history, and map preferences are stored in this browser's IndexedDB/local storage on this device.

## Imports

- ZIP archives containing CSV exports.
- Individual CSV files with cellular, Wi-Fi, or Bluetooth records.
- SQLite support will be added after validating the exact schema against real NeoStumbler export samples.

## Privacy

The local HTTP server only serves the static application. Import files are parsed in the browser and are not sent to the server. Map tiles are fetched from the selected map provider, so that provider can see tile requests and approximate viewed areas.

## License

MIT.
