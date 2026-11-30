const DB_NAME = "neo-view";
const DB_VERSION = 1;
let databasePromise;

function openDatabase() {
  if (databasePromise) return databasePromise;
  databasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      const records = db.createObjectStore("records", { keyPath: "id" });
      records.createIndex("import_id", "import_id", { unique: false });
      records.createIndex("kind", "kind", { unique: false });
      records.createIndex("deleted", "deleted", { unique: false });
      const imports = db.createObjectStore("imports", { keyPath: "id" });
      imports.createIndex("created_at", "created_at", { unique: false });
      const history = db.createObjectStore("history", { keyPath: "id", autoIncrement: true });
      history.createIndex("import_id", "import_id", { unique: false });
      history.createIndex("record_id", "record_id", { unique: false });
      history.createIndex("action", "action", { unique: false });
    };
    request.onsuccess = async () => {
      try { await navigator.storage?.persist?.(); } catch { /* Browser persistence policy is advisory. */ }
      resolve(request.result);
    };
    request.onerror = () => reject(request.error || new Error("Не удалось открыть локальное хранилище."));
    request.onblocked = () => reject(new Error("Локальное хранилище занято другой вкладкой. Закройте другие вкладки Neo View."));
  });
  return databasePromise;
}

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error || new Error("Ошибка локального хранилища."));
  });
}

function transactionDone(transaction) {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(transaction.error || new Error("Операция с локальным хранилищем отменена."));
    transaction.onerror = () => reject(transaction.error || new Error("Ошибка локального хранилища."));
  });
}

function makeId() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID();
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, c => {
    const r = Math.random() * 16 | 0;
    return (c === "x" ? r : (r & 3 | 8)).toString(16);
  });
}

function nowIso() {
  return new Date().toISOString();
}

export async function getRecords() {
  const db = await openDatabase();
  const tx = db.transaction("records", "readonly");
  const done = transactionDone(tx);
  const result = await requestResult(tx.objectStore("records").getAll());
  await done;
  return result;
}

export async function getHistory() {
  const db = await openDatabase();
  const tx = db.transaction(["imports", "history"], "readonly");
  const done = transactionDone(tx);
  const [imports, events] = await Promise.all([
    requestResult(tx.objectStore("imports").getAll()),
    requestResult(tx.objectStore("history").getAll())
  ]);
  await done;
  imports.sort((a, b) => b.created_at.localeCompare(a.created_at));
  events.sort((a, b) => b.id - a.id);
  return { imports, events: events.slice(0, 300) };
}

export async function importRecordSet(name, parsedRecords) {
  if (!parsedRecords.length) throw new Error("Не найдено записей с корректными координатами.");
  const db = await openDatabase();
  const id = makeId();
  const created_at = nowIso();
  const summary = { id, name, created_at, count: parsedRecords.length };
  const tx = db.transaction(["imports", "records", "history"], "readwrite");
  tx.objectStore("imports").put(summary);
  const records = tx.objectStore("records");
  for (const record of parsedRecords) {
    records.put({
      id: makeId(),
      import_id: id,
      kind: record.kind,
      identifier: record.identifier,
      lat: record.latitude,
      lon: record.longitude,
      observed: record.observed || "",
      source: record.source || name,
      properties: record.properties || {},
      deleted: false
    });
  }
  tx.objectStore("history").add({
    import_id: id,
    record_id: null,
    action: "imported",
    created_at,
    details: `Imported ${parsedRecords.length} records from ${name}`
  });
  await transactionDone(tx);
  return summary;
}

async function changeRecord(id, deleted) {
  const db = await openDatabase();
  const read = db.transaction("records", "readonly");
  const readDone = transactionDone(read);
  const record = await requestResult(read.objectStore("records").get(id));
  await readDone;
  if (!record || record.deleted === deleted) {
    throw new Error(deleted ? "Запись не найдена или уже удалена." : "Удалённая запись не найдена.");
  }
  const created_at = nowIso();
  const tx = db.transaction(["records", "history"], "readwrite");
  record.deleted = deleted;
  tx.objectStore("records").put(record);
  tx.objectStore("history").add({
    import_id: record.import_id,
    record_id: record.id,
    action: deleted ? "deleted" : "restored",
    created_at,
    details: `${deleted ? "Deleted" : "Restored"} ${record.identifier}`
  });
  await transactionDone(tx);
}

export async function deleteRecord(id) {
  return changeRecord(id, true);
}

export async function restoreRecord(id) {
  return changeRecord(id, false);
}

export async function clearAllData() {
  const db = await openDatabase();
  const tx = db.transaction(["records", "imports", "history"], "readwrite");
  tx.objectStore("records").clear();
  tx.objectStore("imports").clear();
  tx.objectStore("history").clear();
  await transactionDone(tx);
}

function pointInPolygon(longitude, latitude, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1];
    const xj = ring[j][0], yj = ring[j][1];
    const crosses = (yi > latitude) !== (yj > latitude)
      && longitude < (xj - xi) * (latitude - yi) / (yj - yi) + xi;
    if (crosses) inside = !inside;
  }
  return inside;
}

export async function bulkDeletePolygon(ring) {
  if (!Array.isArray(ring) || ring.length < 4) throw new Error("Некорректная геометрия области.");
  const db = await openDatabase();
  const read = db.transaction("records", "readonly");
  const readDone = transactionDone(read);
  const allRecords = await requestResult(read.objectStore("records").getAll());
  await readDone;
  const selected = allRecords.filter(record =>
    !record.deleted && pointInPolygon(record.lon, record.lat, ring)
  );
  if (!selected.length) return { affected: 0, batch_id: null };
  if (selected.length > 100000) throw new Error("За одну операцию можно изменить не более 100 000 записей.");
  const batch_id = makeId();
  const created_at = nowIso();
  const tx = db.transaction(["records", "history"], "readwrite");
  const records = tx.objectStore("records");
  const history = tx.objectStore("history");
  for (const record of selected) {
    record.deleted = true;
    records.put(record);
    history.add({
      import_id: record.import_id,
      record_id: record.id,
      action: "deleted",
      created_at,
      details: `area-batch:${batch_id} | Deleted ${record.identifier} from area selection`
    });
  }
  await transactionDone(tx);
  return { affected: selected.length, batch_id };
}

export async function bulkRestoreBatch(batchId) {
  if (!batchId) throw new Error("Не указана операция восстановления.");
  const db = await openDatabase();
  const read = db.transaction(["history", "records"], "readonly");
  const readDone = transactionDone(read);
  const [historyRows, allRecords] = await Promise.all([
    requestResult(read.objectStore("history").getAll()),
    requestResult(read.objectStore("records").getAll())
  ]);
  const ids = new Set(historyRows
    .filter(event => event.action === "deleted" && event.record_id
      && event.details.startsWith(`area-batch:${batchId} |`))
    .map(event => event.record_id));
  const selected = allRecords.filter(record => record.deleted && ids.has(record.id));
  await readDone;
  if (!selected.length) return { affected: 0 };
  if (selected.length > 100000) throw new Error("За одну операцию можно изменить не более 100 000 записей.");
  const created_at = nowIso();
  const tx = db.transaction(["records", "history"], "readwrite");
  const records = tx.objectStore("records");
  const history = tx.objectStore("history");
  for (const record of selected) {
    record.deleted = false;
    records.put(record);
    history.add({
      import_id: record.import_id,
      record_id: record.id,
      action: "restored",
      created_at,
      details: `Restored ${record.identifier} from area selection`
    });
  }
  await transactionDone(tx);
  return { affected: selected.length };
}
