use anyhow::{Context, Result, anyhow};
use rusqlite::{Connection, OpenFlags, types::Value as SqlValue};
use serde_json::{Map, Number, Value};
use std::{
    collections::HashSet,
    fs,
    io::{Cursor, Read},
    path::PathBuf,
};
use uuid::Uuid;
use zip::ZipArchive;

const MAX_ENTRY_BYTES: u64 = 128 * 1024 * 1024;
const MAX_ARCHIVE_TOTAL_BYTES: u64 = 512 * 1024 * 1024;

#[derive(Debug)]
pub struct NewRecord {
    pub kind: String,
    pub identifier: String,
    pub latitude: f64,
    pub longitude: f64,
    pub observed: String,
    pub source: String,
    pub properties: Value,
}

pub fn parse_upload(filename: &str, bytes: &[u8]) -> Result<Vec<NewRecord>> {
    let lower = filename.to_ascii_lowercase();
    if lower.ends_with(".csv") {
        return parse_csv(bytes, filename);
    }
    if lower.ends_with(".db") || lower.ends_with(".sqlite") || lower.ends_with(".sqlite3") {
        return parse_sqlite(bytes, filename);
    }
    if lower.ends_with(".zip") {
        return parse_zip(bytes, filename);
    }
    Err(anyhow!("unsupported file type; use ZIP, CSV, DB or SQLite"))
}

fn parse_zip(bytes: &[u8], source: &str) -> Result<Vec<NewRecord>> {
    let mut archive = ZipArchive::new(Cursor::new(bytes))
        .context("the ZIP archive is damaged or uses an unsupported compression method")?;
    let mut records = Vec::new();
    let mut total_uncompressed = 0u64;
    let mut supported_files = 0usize;

    for index in 0..archive.len() {
        let mut entry = archive.by_index(index)?;
        if entry.is_dir() {
            continue;
        }
        let name = entry.name().to_owned();
        let lower = name.to_ascii_lowercase();
        let supported = lower.ends_with(".csv")
            || lower.ends_with(".db")
            || lower.ends_with(".sqlite")
            || lower.ends_with(".sqlite3");
        if !supported {
            continue;
        }

        let size = entry.size();
        if size > MAX_ENTRY_BYTES {
            return Err(anyhow!("archive entry {name} is larger than the 128 MiB safety limit"));
        }
        total_uncompressed = total_uncompressed.saturating_add(size);
        if total_uncompressed > MAX_ARCHIVE_TOTAL_BYTES {
            return Err(anyhow!("archive expands beyond the 512 MiB safety limit"));
        }

        let mut contents = Vec::with_capacity(size as usize);
        entry
            .take(MAX_ENTRY_BYTES + 1)
            .read_to_end(&mut contents)
            .with_context(|| format!("could not read {name} from the archive"))?;
        if contents.len() as u64 > MAX_ENTRY_BYTES {
            return Err(anyhow!("archive entry {name} expands beyond the 128 MiB safety limit"));
        }
        total_uncompressed = total_uncompressed.saturating_sub(size).saturating_add(contents.len() as u64);
        if total_uncompressed > MAX_ARCHIVE_TOTAL_BYTES {
            return Err(anyhow!("archive expands beyond the 512 MiB safety limit"));
        }
        supported_files += 1;

        let mut parsed = if lower.ends_with(".csv") {
            parse_csv(&contents, &format!("{source} / {name}"))?
        } else {
            parse_sqlite(&contents, &format!("{source} / {name}"))?
        };
        records.append(&mut parsed);
    }

    if supported_files == 0 {
        return Err(anyhow!("no CSV or SQLite files were found inside the ZIP archive"));
    }
    Ok(records)
}

fn parse_csv(bytes: &[u8], source: &str) -> Result<Vec<NewRecord>> {
    let mut reader = csv::ReaderBuilder::new()
        .flexible(true)
        .trim(csv::Trim::All)
        .from_reader(bytes);
    let headers = reader.headers().context("CSV header row is missing or invalid")?.clone();
    let mut records = Vec::new();

    for (index, row) in reader.records().enumerate() {
        let row = match row {
            Ok(row) => row,
            Err(error) => {
                tracing::warn!("Skipping malformed CSV row {} in {source}: {error}", index + 2);
                continue;
            }
        };
        let mut object = Map::new();
        for (column, value) in headers.iter().zip(row.iter()) {
            object.insert(column.to_owned(), Value::String(value.to_owned()));
        }
        if let Some(record) = normalize_record(object, source, index) {
            records.push(record);
        }
    }
    Ok(records)
}

fn parse_sqlite(bytes: &[u8], source: &str) -> Result<Vec<NewRecord>> {
    if bytes.len() < 16 || !bytes.starts_with(b"SQLite format 3\0") {
        return Err(anyhow!("file does not have a valid SQLite 3 header"));
    }

    let path: PathBuf = std::env::temp_dir().join(format!("neo-view-{}.sqlite", Uuid::new_v4()));
    fs::write(&path, bytes).context("could not create a temporary SQLite import file")?;
    let result = (|| -> Result<Vec<NewRecord>> {
        let connection = Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY)
            .context("could not open SQLite database read-only")?;
        import_neostumbler_schema(&connection, source)
    })();
    let _ = fs::remove_file(&path);
    result
}

fn import_neostumbler_schema(connection: &Connection, source: &str) -> Result<Vec<NewRecord>> {
    let tables = list_tables(connection)?;
    let report_table = find_table(&tables, &["Report"]);
    let position_table = find_table(&tables, &["PositionEntity", "Position"]);

    if let (Some(report_table), Some(position_table)) = (report_table, position_table) {
        let report_columns = table_columns(connection, report_table)?;
        let position_columns = table_columns(connection, position_table)?;
        if has(&report_columns, "id")
            && has(&report_columns, "timestamp")
            && has(&position_columns, "reportId")
            && has(&position_columns, "latitude")
            && has(&position_columns, "longitude")
        {
            let mut records = Vec::new();
            for (kind, candidates) in [
                ("cell", &["CellTowerEntity", "CellTower"][..]),
                ("wifi", &["WifiAccessPointEntity", "WifiAccessPoint"][..]),
                ("bluetooth", &["BluetoothBeaconEntity", "BluetoothBeacon"][..]),
            ] {
                if let Some(entity_table) = find_table(&tables, candidates) {
                    let entity_columns = table_columns(connection, entity_table)?;
                    if !has(&entity_columns, "reportId") {
                        continue;
                    }
                    let mut parsed = read_joined_entity(
                        connection,
                        report_table,
                        position_table,
                        entity_table,
                        kind,
                        source,
                    )?;
                    records.append(&mut parsed);
                }
            }
            if !records.is_empty() {
                return Ok(records);
            }
        }
    }

    // Compatibility fallback for third-party SQLite exports that store coordinates
    // directly in each table rather than using NeoStumbler's report relations.
    let mut fallback = Vec::new();
    for table in &tables {
        if ["report", "position", "positionentity"].contains(&canonical(table).as_str()) {
            continue;
        }
        let columns = table_columns(connection, table)?;
        if !contains_any(&columns, &["latitude", "lat"])
            || !contains_any(&columns, &["longitude", "lon", "lng"])
        {
            continue;
        }
        let sql = format!("SELECT * FROM {}", quote_identifier(table));
        let mut statement = connection.prepare(&sql)?;
        let names = statement.column_names().iter().map(|name| (*name).to_owned()).collect::<Vec<_>>();
        let mut rows = statement.query([])?;
        let mut index = 0usize;
        while let Some(row) = rows.next()? {
            let mut object = Map::new();
            for (column_index, name) in names.iter().enumerate() {
                let value: SqlValue = row.get(column_index)?;
                object.insert(name.clone(), sql_value_to_json(value));
            }
            if let Some(record) = normalize_record(object, &format!("{source} / {table}"), index) {
                fallback.push(record);
            }
            index += 1;
        }
    }

    if fallback.is_empty() {
        return Err(anyhow!(
            "SQLite database has no recognized NeoStumbler report tables or direct latitude/longitude records"
        ));
    }
    Ok(fallback)
}

fn read_joined_entity(
    connection: &Connection,
    report_table: &str,
    position_table: &str,
    entity_table: &str,
    kind: &str,
    source: &str,
) -> Result<Vec<NewRecord>> {
    let sql = format!(
        "SELECT r.\"timestamp\" AS \"timestamp\", \
         p.\"latitude\" AS \"latitude\", p.\"longitude\" AS \"longitude\", e.* \
         FROM {} r \
         INNER JOIN {} p ON p.\"reportId\" = r.\"id\" \
         INNER JOIN {} e ON e.\"reportId\" = r.\"id\"",
        quote_identifier(report_table),
        quote_identifier(position_table),
        quote_identifier(entity_table),
    );

    let mut statement = connection.prepare(&sql)?;
    let names = statement.column_names().iter().map(|name| (*name).to_owned()).collect::<Vec<_>>();
    let mut rows = statement.query([])?;
    let mut records = Vec::new();
    let mut index = 0usize;

    while let Some(row) = rows.next()? {
        let mut object = Map::new();
        for (column_index, name) in names.iter().enumerate() {
            let value: SqlValue = row.get(column_index)?;
            object.insert(name.clone(), sql_value_to_json(value));
        }
        // The entity table is authoritative even for rows with ambiguous MAC-only fields.
        object.insert("_neo_view_kind".to_owned(), Value::String(kind.to_owned()));
        if let Some(record) = normalize_record(object, &format!("{source} / {entity_table}"), index) {
            records.push(record);
        }
        index += 1;
    }
    Ok(records)
}

fn list_tables(connection: &Connection) -> Result<Vec<String>> {
    let mut statement = connection.prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
    )?;
    let rows = statement.query_map([], |row| row.get::<_, String>(0))?;
    let mut tables = Vec::new();
    for row in rows {
        tables.push(row?);
    }
    Ok(tables)
}

fn table_columns(connection: &Connection, table: &str) -> Result<HashSet<String>> {
    let sql = format!("PRAGMA table_info({})", quote_identifier(table));
    let mut statement = connection.prepare(&sql)?;
    let rows = statement.query_map([], |row| row.get::<_, String>(1))?;
    let mut columns = HashSet::new();
    for row in rows {
        columns.insert(canonical(&row?));
    }
    Ok(columns)
}

fn find_table<'a>(tables: &'a [String], candidates: &[&str]) -> Option<&'a str> {
    candidates.iter().find_map(|candidate| {
        tables
            .iter()
            .find(|table| table.eq_ignore_ascii_case(candidate))
            .map(String::as_str)
    })
}

fn quote_identifier(value: &str) -> String {
    format!("\"{}\"", value.replace('"', "\"\""))
}

fn canonical(value: &str) -> String {
    value.chars().filter(|character| character.is_ascii_alphanumeric()).flat_map(char::to_lowercase).collect()
}

fn has(columns: &HashSet<String>, column: &str) -> bool {
    columns.contains(&canonical(column))
}

fn contains_any(columns: &HashSet<String>, candidates: &[&str]) -> bool {
    candidates.iter().any(|candidate| has(columns, candidate))
}

fn sql_value_to_json(value: SqlValue) -> Value {
    match value {
        SqlValue::Null => Value::Null,
        SqlValue::Integer(value) => Value::Number(value.into()),
        SqlValue::Real(value) => Number::from_f64(value).map(Value::Number).unwrap_or(Value::Null),
        SqlValue::Text(value) => Value::String(value),
        SqlValue::Blob(value) => Value::String(value.iter().map(|byte| format!("{byte:02x}")).collect()),
    }
}

fn lookup<'a>(object: &'a Map<String, Value>, candidates: &[&str]) -> Option<&'a Value> {
    candidates.iter().find_map(|candidate| {
        let target = canonical(candidate);
        object.iter().find(|(key, value)| canonical(key) == target && !value.is_null() && value.as_str() != Some(""))
            .map(|(_, value)| value)
    })
}

fn value_string(value: Option<&Value>) -> String {
    match value {
        Some(Value::String(value)) => value.clone(),
        Some(Value::Number(value)) => value.to_string(),
        Some(Value::Bool(value)) => value.to_string(),
        Some(other) => other.to_string(),
        None => String::new(),
    }
}

fn value_number(value: Option<&Value>) -> Option<f64> {
    match value? {
        Value::Number(number) => number.as_f64(),
        Value::String(string) => string.trim().parse::<f64>().ok(),
        _ => None,
    }
}

fn normalize_record(mut object: Map<String, Value>, source: &str, index: usize) -> Option<NewRecord> {
    let latitude = value_number(lookup(&object, &["latitude", "lat", "gpsLatitude", "locationLatitude"]))?;
    let longitude = value_number(lookup(&object, &["longitude", "lon", "lng", "gpsLongitude", "locationLongitude"]))?;
    if !latitude.is_finite()
        || !longitude.is_finite()
        || !(-90.0..=90.0).contains(&latitude)
        || !(-180.0..=180.0).contains(&longitude)
    {
        return None;
    }

    let source_lower = source.to_ascii_lowercase();
    let explicit_kind = value_string(lookup(&object, &["_neo_view_kind"]));
    let has_cell_fields = lookup(&object, &["cellId", "mobileCountryCode", "mcc", "locationAreaCode", "lac"]).is_some();
    let has_bluetooth_fields = lookup(&object, &["beaconType", "id1", "id2", "id3", "bluetoothScanAge"]).is_some();
    let has_wifi_fields = lookup(&object, &["ssid", "wifiScanAge", "estimatedDistance", "estimatedDistanceType"]).is_some();

    let kind = if !explicit_kind.is_empty() {
        explicit_kind
    } else if has_cell_fields {
        "cell".to_owned()
    } else if has_bluetooth_fields || source_lower.contains("bluetooth") || source_lower.contains("beacon") {
        "bluetooth".to_owned()
    } else if has_wifi_fields || source_lower.contains("wifi") || source_lower.contains("wi-fi") {
        "wifi".to_owned()
    } else if lookup(&object, &["bssid"]).is_some() {
        "wifi".to_owned()
    } else {
        "cell".to_owned()
    };

    let identifier = match kind.as_str() {
        "cell" => {
            let radio = value_string(lookup(&object, &["radioType", "networkType"]));
            let mcc = value_string(lookup(&object, &["mobileCountryCode", "mcc"]));
            let mnc = value_string(lookup(&object, &["mobileNetworkCode", "mnc"]));
            let lac = value_string(lookup(&object, &["locationAreaCode", "lac", "tac"]));
            let cid = value_string(lookup(&object, &["cellId", "cid", "eci", "nci"]));
            let psc = value_string(lookup(&object, &["primaryScramblingCode", "psc"]));
            let parts = [
                radio,
                if mcc.is_empty() && mnc.is_empty() { String::new() } else { format!("{mcc}-{mnc}") },
                if lac.is_empty() { String::new() } else { format!("LAC/TAC {lac}") },
                if cid.is_empty() { String::new() } else { format!("CID {cid}") },
                if psc.is_empty() { String::new() } else { format!("PSC {psc}") },
            ];
            let joined = parts.into_iter().filter(|part| !part.is_empty()).collect::<Vec<_>>().join(" · ");
            if joined.is_empty() { format!("Cell {}", index + 1) } else { joined }
        }
        "wifi" => {
            let mac = value_string(lookup(&object, &["macAddress", "bssid", "mac"]));
            let ssid = value_string(lookup(&object, &["ssid"]));
            if mac.is_empty() { if ssid.is_empty() { format!("Wi-Fi {}", index + 1) } else { ssid } } else { mac }
        }
        "bluetooth" => {
            let mac = value_string(lookup(&object, &["macAddress", "mac", "address"]));
            let beacon = ["id1", "id2", "id3"]
                .iter()
                .map(|key| value_string(lookup(&object, &[*key])))
                .filter(|value| !value.is_empty())
                .collect::<Vec<_>>()
                .join("/");
            if !mac.is_empty() { mac } else if !beacon.is_empty() { beacon } else { format!("Bluetooth {}", index + 1) }
        }
        _ => format!("Record {}", index + 1),
    };

    let observed = value_string(lookup(&object, &["timestamp", "time", "datetime", "createdAt", "lastSeen"]));
    object.remove("_neo_view_kind");

    Some(NewRecord {
        kind,
        identifier,
        latitude,
        longitude,
        observed,
        source: source.to_owned(),
        properties: Value::Object(object),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_cell_csv_export_shape() {
        let csv = b"timestamp,latitude,longitude,radioType,mcc,mnc,lac,cellId,signalStrength\n1760000000000,55.75,37.61,LTE,250,01,123,456,-91\n";
        let records = parse_csv(csv, "cells.csv").unwrap();
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].kind, "cell");
        assert!(records[0].identifier.contains("250-01"));
        assert_eq!(records[0].latitude, 55.75);
    }

    #[test]
    fn joins_neostumbler_room_report_positions_and_cells() {
        let connection = Connection::open_in_memory().unwrap();
        connection.execute_batch(
            "CREATE TABLE Report (id INTEGER PRIMARY KEY, timestamp INTEGER NOT NULL);
             CREATE TABLE PositionEntity (id INTEGER PRIMARY KEY, latitude REAL NOT NULL, longitude REAL NOT NULL, reportId INTEGER NOT NULL);
             CREATE TABLE CellTowerEntity (
               id INTEGER PRIMARY KEY, radioType TEXT, mobileCountryCode TEXT,
               mobileNetworkCode TEXT, cellId INTEGER, locationAreaCode INTEGER,
               asu INTEGER, primaryScramblingCode INTEGER, serving INTEGER,
               signalStrength INTEGER, timingAdvance INTEGER, arfcn INTEGER,
               age INTEGER, reportId INTEGER
             );
             INSERT INTO Report (id, timestamp) VALUES (7, 1760000000000);
             INSERT INTO PositionEntity (id, latitude, longitude, reportId) VALUES (11, 55.75, 37.61, 7);
             INSERT INTO CellTowerEntity (id, radioType, mobileCountryCode, mobileNetworkCode, cellId, locationAreaCode, signalStrength, reportId)
             VALUES (21, 'lte', '250', '01', 456, 123, -91, 7);"
        ).unwrap();

        let records = import_neostumbler_schema(&connection, "sample.db").unwrap();
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].kind, "cell");
        assert_eq!(records[0].latitude, 55.75);
        assert_eq!(records[0].longitude, 37.61);
        assert!(records[0].identifier.contains("250-01"));
        assert_eq!(records[0].observed, "1760000000000");
    }

    #[test]
    fn rejects_invalid_coordinates() {
        let csv = b"latitude,longitude,cellId\n999,37.0,12\n";
        assert!(parse_csv(csv, "cells.csv").unwrap().is_empty());
    }
}
