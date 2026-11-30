const MAX_FILE_BYTES = 256 * 1024 * 1024;
const MAX_ZIP_ENTRY_BYTES = 128 * 1024 * 1024;
const MAX_ZIP_TOTAL_BYTES = 512 * 1024 * 1024;
let sqlPromise;

function canonical(value) {
  return String(value ?? "").replace(/[^a-z0-9]/gi, "").toLowerCase();
}

function lookup(object, candidates) {
  for (const candidate of candidates) {
    const target = canonical(candidate);
    const entry = Object.entries(object).find(([key, value]) =>
      canonical(key) === target && value !== null && value !== undefined && value !== ""
    );
    if (entry) return entry[1];
  }
  return undefined;
}

function valueString(value) {
  if (value === null || value === undefined) return "";
  if (typeof value === "object" && !(value instanceof Uint8Array)) return JSON.stringify(value);
  return String(value);
}

function valueNumber(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string" || !value.trim()) return null;
  const number = Number(value.trim());
  return Number.isFinite(number) ? number : null;
}

function normalizeRecord(object, source, index) {
  const latitude = valueNumber(lookup(object, ["latitude", "lat", "gpsLatitude", "locationLatitude"]));
  const longitude = valueNumber(lookup(object, ["longitude", "lon", "lng", "gpsLongitude", "locationLongitude"]));
  if (latitude === null || longitude === null || latitude < -90 || latitude > 90 || longitude < -180 || longitude > 180) return null;

  const sourceLower = source.toLowerCase();
  const explicitKind = valueString(lookup(object, ["_neo_view_kind"]));
  const hasCell = lookup(object, ["cellId", "mobileCountryCode", "mcc", "locationAreaCode", "lac"]) !== undefined;
  const hasBluetooth = lookup(object, ["beaconType", "id1", "id2", "id3", "bluetoothScanAge"]) !== undefined;
  const hasWifi = lookup(object, ["ssid", "wifiScanAge", "estimatedDistance", "estimatedDistanceType"]) !== undefined;
  const kind = explicitKind || (hasCell ? "cell"
    : hasBluetooth || sourceLower.includes("bluetooth") || sourceLower.includes("beacon") ? "bluetooth"
    : hasWifi || sourceLower.includes("wifi") || sourceLower.includes("wi-fi") ? "wifi"
    : lookup(object, ["bssid"]) !== undefined ? "wifi" : "cell");

  let identifier;
  if (kind === "cell") {
    const radio = valueString(lookup(object, ["radioType", "networkType"]));
    const mcc = valueString(lookup(object, ["mobileCountryCode", "mcc"]));
    const mnc = valueString(lookup(object, ["mobileNetworkCode", "mnc"]));
    const lac = valueString(lookup(object, ["locationAreaCode", "lac", "tac"]));
    const cid = valueString(lookup(object, ["cellId", "cid", "eci", "nci"]));
    const psc = valueString(lookup(object, ["primaryScramblingCode", "psc"]));
    identifier = [radio, mcc || mnc ? `${mcc}-${mnc}` : "", lac ? `LAC/TAC ${lac}` : "",
      cid ? `CID ${cid}` : "", psc ? `PSC ${psc}` : ""].filter(Boolean).join(" · ") || `Cell ${index + 1}`;
  } else if (kind === "wifi") {
    const mac = valueString(lookup(object, ["macAddress", "bssid", "mac"]));
    const ssid = valueString(lookup(object, ["ssid"]));
    identifier = mac || ssid || `Wi-Fi ${index + 1}`;
  } else if (kind === "bluetooth") {
    const mac = valueString(lookup(object, ["macAddress", "mac", "address"]));
    const beacon = ["id1", "id2", "id3"].map(key => valueString(lookup(object, [key]))).filter(Boolean).join("/");
    identifier = mac || beacon || `Bluetooth ${index + 1}`;
  } else {
    identifier = `Record ${index + 1}`;
  }

  const properties = { ...object };
  delete properties._neo_view_kind;
  return {
    kind,
    identifier,
    latitude,
    longitude,
    observed: valueString(lookup(object, ["timestamp", "time", "datetime", "createdAt", "lastSeen"])),
    source,
    properties
  };
}

function parseCsv(bytes, source) {
  let input = new TextDecoder("utf-8").decode(bytes).replace(/^\uFEFF/, "");
  const rows = [];
  let row = [], field = "", quoted = false;
  for (let i = 0; i < input.length; i++) {
    const char = input[i];
    if (quoted) {
      if (char === '"') {
        if (input[i + 1] === '"') { field += '"'; i++; }
        else quoted = false;
      } else field += char;
    } else if (char === '"' && field.length === 0) {
      quoted = true;
    } else if (char === ",") {
      row.push(field.trim()); field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && input[i + 1] === "\n") i++;
      row.push(field.trim()); field = "";
      if (row.some(value => value !== "")) rows.push(row);
      row = [];
    } else {
      field += char;
    }
  }
  row.push(field.trim());
  if (row.some(value => value !== "")) rows.push(row);
  if (!rows.length) throw new Error("CSV-файл пуст или не содержит строки заголовков.");
  const headers = rows[0];
  const records = [];
  for (let index = 1; index < rows.length; index++) {
    const values = rows[index];
    const object = {};
    for (let column = 0; column < headers.length; column++) {
      object[headers[column]] = values[column] ?? "";
    }
    const record = normalizeRecord(object, source, index - 1);
    if (record) records.push(record);
  }
  return records;
}

function loadSqlJs() {
  if (sqlPromise) return sqlPromise;
  sqlPromise = new Promise((resolve, reject) => {
    if (typeof globalThis.initSqlJs !== "function") {
      reject(new Error("SQLite WebAssembly не загрузился. Обновите страницу и проверьте доступ к CDN."));
      return;
    }
    globalThis.initSqlJs({
      locateFile: file => `https://cdn.jsdelivr.net/npm/sql.js@1.17.0/dist/${file}`
    }).then(resolve, reject);
  });
  return sqlPromise;
}

function quoteIdentifier(identifier) {
  return '"' + String(identifier).replace(/"/g, '""') + '"';
}

function sqlValue(value) {
  if (value instanceof Uint8Array) {
    return Array.from(value, byte => byte.toString(16).padStart(2, "0")).join("");
  }
  return value;
}

function rowsAsObjects(result) {
  if (!result?.length) return [];
  const { columns, values } = result[0];
  return values.map(row => {
    const object = {};
    columns.forEach((column, index) => { object[column] = sqlValue(row[index]); });
    return object;
  });
}

function parseSqlite(bytes, source) {
  if (bytes.length < 16 || new TextDecoder().decode(bytes.subarray(0, 16)) !== "SQLite format 3\0") {
    throw new Error("Файл не имеет корректного заголовка SQLite 3.");
  }
  return loadSqlJs().then(SQL => {
    const database = new SQL.Database(bytes);
    try {
      const tables = rowsAsObjects(database.exec(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
      )).map(row => row.name);
      const findTable = candidates => candidates.map(candidate =>
        tables.find(table => table.toLowerCase() === candidate.toLowerCase())
      ).find(Boolean);
      const columnsFor = table => new Set(rowsAsObjects(database.exec(
        `PRAGMA table_info(${quoteIdentifier(table)})`
      )).map(row => canonical(row.name)));
      const has = (columns, name) => columns.has(canonical(name));

      // Compatibility with databases created by Neo View 0.3.x (Rust/SQLite).
      const legacyRecordsTable = findTable(["records"]);
      if (legacyRecordsTable) {
        const legacyColumns = columnsFor(legacyRecordsTable);
        if (has(legacyColumns, "latitude") && has(legacyColumns, "longitude")
          && has(legacyColumns, "identifier") && has(legacyColumns, "kind")) {
          const activeOnly = has(legacyColumns, "deleted") ? ' WHERE COALESCE("deleted", 0)=0' : "";
          const legacyRows = rowsAsObjects(database.exec(
            `SELECT * FROM ${quoteIdentifier(legacyRecordsTable)}${activeOnly}`
          ));
          const migrated = [];
          for (const row of legacyRows) {
            const latitude = valueNumber(row.latitude);
            const longitude = valueNumber(row.longitude);
            if (latitude === null || longitude === null || latitude < -90 || latitude > 90
              || longitude < -180 || longitude > 180) continue;
            const kind = ["cell", "wifi", "bluetooth"].includes(String(row.kind).toLowerCase())
              ? String(row.kind).toLowerCase() : "cell";
            let properties = {};
            try {
              const parsed = JSON.parse(row.properties_json || "{}");
              if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) properties = parsed;
            } catch { /* Keep malformed legacy properties empty. */ }
            migrated.push({
              kind,
              identifier: valueString(row.identifier) || `Record ${migrated.length + 1}`,
              latitude,
              longitude,
              observed: valueString(row.observed),
              source: valueString(row.source) || source,
              properties
            });
          }
          if (migrated.length) return migrated;
        }
      }

      const report = findTable(["Report"]);
      const position = findTable(["PositionEntity", "Position"]);
      if (report && position) {
        const reportColumns = columnsFor(report);
        const positionColumns = columnsFor(position);
        if (has(reportColumns, "id") && has(reportColumns, "timestamp")
          && has(positionColumns, "reportId") && has(positionColumns, "latitude")
          && has(positionColumns, "longitude")) {
          const joined = [];
          for (const [kind, candidates] of [
            ["cell", ["CellTowerEntity", "CellTower"]],
            ["wifi", ["WifiAccessPointEntity", "WifiAccessPoint"]],
            ["bluetooth", ["BluetoothBeaconEntity", "BluetoothBeacon"]]
          ]) {
            const entity = findTable(candidates);
            if (!entity || !has(columnsFor(entity), "reportId")) continue;
            const sql = `SELECT r."timestamp" AS "timestamp", p."latitude" AS "latitude", p."longitude" AS "longitude", e.*
              FROM ${quoteIdentifier(report)} r
              INNER JOIN ${quoteIdentifier(position)} p ON p."reportId"=r."id"
              INNER JOIN ${quoteIdentifier(entity)} e ON e."reportId"=r."id"`;
            for (const object of rowsAsObjects(database.exec(sql))) {
              object._neo_view_kind = kind;
              const record = normalizeRecord(object, `${source} / ${entity}`, joined.length);
              if (record) joined.push(record);
            }
          }
          if (joined.length) return joined;
        }
      }

      const fallback = [];
      for (const table of tables) {
        if (["report", "position", "positionentity"].includes(canonical(table))) continue;
        const columns = columnsFor(table);
        if (!["latitude", "lat"].some(name => has(columns, name))
          || !["longitude", "lon", "lng"].some(name => has(columns, name))) continue;
        const result = database.exec(`SELECT * FROM ${quoteIdentifier(table)}`);
        for (const object of rowsAsObjects(result)) {
          const record = normalizeRecord(object, `${source} / ${table}`, fallback.length);
          if (record) fallback.push(record);
        }
      }
      if (!fallback.length) {
        throw new Error("В SQLite не найдены таблицы NeoStumbler или записи с координатами latitude/longitude.");
      }
      return fallback;
    } finally {
      database.close();
    }
  });
}

async function parseZip(bytes, source) {
  if (typeof globalThis.JSZip !== "function") {
    throw new Error("Модуль ZIP не загрузился. Обновите страницу и проверьте доступ к CDN.");
  }
  const archive = await globalThis.JSZip.loadAsync(bytes, { checkCRC32: false, createFolders: false });
  const entries = Object.entries(archive.files).filter(([, entry]) => {
    if (entry.dir) return false;
    return /\.(csv|db|sqlite|sqlite3)$/i.test(entry.name);
  });
  if (!entries.length) throw new Error("В ZIP не найдены CSV или SQLite файлы.");
  const parsed = [];
  let totalUncompressed = 0;
  for (const [name, entry] of entries) {
    const declaredSize = entry._data?.uncompressedSize;
    if (Number.isFinite(declaredSize) && declaredSize > MAX_ZIP_ENTRY_BYTES) {
      throw new Error(`Файл ${name} внутри ZIP превышает лимит 128 MiB.`);
    }
    if (Number.isFinite(declaredSize)) {
      totalUncompressed += declaredSize;
      if (totalUncompressed > MAX_ZIP_TOTAL_BYTES) throw new Error("Распакованный ZIP превышает лимит 512 MiB.");
    }
    const contents = await entry.async("uint8array");
    if (contents.byteLength > MAX_ZIP_ENTRY_BYTES) throw new Error(`Файл ${name} внутри ZIP превышает лимит 128 MiB.`);
    if (!Number.isFinite(declaredSize)) totalUncompressed += contents.byteLength;
    if (totalUncompressed > MAX_ZIP_TOTAL_BYTES) throw new Error("Распакованный ZIP превышает лимит 512 MiB.");
    const lower = name.toLowerCase();
    const records = lower.endsWith(".csv")
      ? parseCsv(contents, `${source} / ${name}`)
      : await parseSqlite(contents, `${source} / ${name}`);
    parsed.push(...records);
  }
  return parsed;
}

export async function parseUploadDirect(file) {
  if (file.size > MAX_FILE_BYTES) throw new Error(`${file.name}: файл превышает лимит 256 MiB.`);
  const lower = file.name.toLowerCase();
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (lower.endsWith(".csv")) return parseCsv(bytes, file.name);
  if (lower.endsWith(".db") || lower.endsWith(".sqlite") || lower.endsWith(".sqlite3")) {
    return parseSqlite(bytes, file.name);
  }
  if (lower.endsWith(".zip")) return parseZip(bytes, file.name);
  throw new Error(`${file.name}: поддерживаются ZIP, CSV, DB и SQLite.`);
}

let parserWorker;
let nextRequestId = 0;
const pendingImports = new Map();

function getParserWorker() {
  if (parserWorker) return parserWorker;
  parserWorker = new Worker(new URL("./import-worker.js", import.meta.url));
  parserWorker.addEventListener("message", event => {
    const { id, records, error } = event.data || {};
    const pending = pendingImports.get(id);
    if (!pending) return;
    pendingImports.delete(id);
    if (error) pending.reject(new Error(error));
    else pending.resolve(records || []);
  });
  parserWorker.addEventListener("error", event => {
    const error = new Error(event.message || "Ошибка фонового импортёра.");
    for (const pending of pendingImports.values()) pending.reject(error);
    pendingImports.clear();
    parserWorker?.terminate();
    parserWorker = null;
  });
  return parserWorker;
}

export function parseUpload(file) {
  return new Promise((resolve, reject) => {
    const id = ++nextRequestId;
    pendingImports.set(id, { resolve, reject });
    try {
      getParserWorker().postMessage({ id, file });
    } catch (error) {
      pendingImports.delete(id);
      reject(error);
    }
  });
}
