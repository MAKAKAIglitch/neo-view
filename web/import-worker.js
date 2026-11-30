importScripts(
  "https://cdn.jsdelivr.net/npm/sql.js@1.17.0/dist/sql-wasm.js",
  "https://cdn.jsdelivr.net/npm/jszip@3.10.2/dist/jszip.min.js"
);

const importerModule = import("./importer.js");

self.addEventListener("message", async event => {
  const { id, file } = event.data || {};
  if (!id || !file) return;
  try {
    const { parseUploadDirect } = await importerModule;
    const records = await parseUploadDirect(file);
    self.postMessage({ id, records });
  } catch (error) {
    self.postMessage({ id, error: error?.message || String(error) });
  }
});
