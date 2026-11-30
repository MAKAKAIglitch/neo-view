import test from "node:test";
import assert from "node:assert/strict";
import { parseUploadDirect } from "../web/importer.js";

function csvFile(name, contents) {
  return new File([contents], name, { type: "text/csv" });
}

test("imports a cell CSV row and builds the expected identifier", async () => {
  const file = csvFile("cells.csv",
    "timestamp,latitude,longitude,radioType,mcc,mnc,lac,cellId,signalStrength\n" +
    "1760000000000,55.75,37.61,LTE,250,01,123,456,-91\n"
  );
  const records = await parseUploadDirect(file);
  assert.equal(records.length, 1);
  assert.equal(records[0].kind, "cell");
  assert.equal(records[0].latitude, 55.75);
  assert.equal(records[0].longitude, 37.61);
  assert.match(records[0].identifier, /250-01/);
  assert.equal(records[0].properties.signalStrength, "-91");
});

test("supports quoted CSV fields containing commas and escaped quotes", async () => {
  const file = csvFile("wifi.csv",
    'latitude,longitude,bssid,ssid\n55.75,37.61,AA:BB:CC:DD:EE:FF,"Cafe, ""Guest"""\n'
  );
  const records = await parseUploadDirect(file);
  assert.equal(records.length, 1);
  assert.equal(records[0].kind, "wifi");
  assert.equal(records[0].identifier, "AA:BB:CC:DD:EE:FF");
  assert.equal(records[0].properties.ssid, 'Cafe, "Guest"');
});

test("skips rows with invalid geographic coordinates", async () => {
  const file = csvFile("bad.csv", "latitude,longitude,cellId\n999,37,12\n");
  assert.deepEqual(await parseUploadDirect(file), []);
});

test("rejects unsupported file types", async () => {
  await assert.rejects(
    parseUploadDirect(new File(["x"], "notes.txt")),
    /поддерживаются ZIP, CSV, DB и SQLite/
  );
});

test("rejects SQLite files without a valid SQLite header", async () => {
  await assert.rejects(
    parseUploadDirect(new File(["not a database"], "broken.sqlite")),
    /заголовка SQLite/
  );
});
