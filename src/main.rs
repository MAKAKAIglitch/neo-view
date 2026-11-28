mod importer;

use axum::{
    body::Body,
    extract::{DefaultBodyLimit, Multipart, Path, State},
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    routing::{delete, get, post},
    Json, Router,
};
use chrono::Utc;
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::HashSet,
    net::SocketAddr,
    path::PathBuf,
    sync::{Arc, Mutex},
};
use tower_http::{services::ServeDir, trace::TraceLayer};
use tracing::{error, info};
use uuid::Uuid;

const MAX_UPLOAD_BYTES: usize = 256 * 1024 * 1024;

#[derive(Clone)]
struct AppState {
    db: Arc<Mutex<Connection>>,
}

#[derive(Serialize)]
struct Record {
    id: String,
    import_id: String,
    kind: String,
    identifier: String,
    lat: f64,
    lon: f64,
    observed: String,
    source: String,
    properties: Value,
    deleted: bool,
}

#[derive(Serialize)]
struct ImportSummary {
    id: String,
    name: String,
    created_at: String,
    count: usize,
}

#[derive(Serialize)]
struct HistoryEvent {
    id: i64,
    import_id: String,
    record_id: Option<String>,
    action: String,
    created_at: String,
    details: String,
}

#[derive(Serialize)]
struct HistoryResponse {
    imports: Vec<ImportSummary>,
    events: Vec<HistoryEvent>,
}

#[derive(Serialize)]
struct ImportResponse {
    imported: Vec<ImportSummary>,
    total_records: usize,
}

#[derive(Deserialize)]
struct BulkRecordRequest {
    #[serde(default)]
    ids: Vec<String>,
    #[serde(default)]
    batch_id: Option<String>,
    #[serde(default)]
    polygon: Option<Vec<[f64; 2]>>,
}

#[derive(Serialize)]
struct BulkRecordResponse {
    affected: usize,
    batch_id: Option<String>,
}

type ApiResult<T> = Result<T, (StatusCode, String)>;

fn api_error(status: StatusCode, message: impl Into<String>) -> (StatusCode, String) {
    (status, message.into())
}

fn database_path() -> anyhow::Result<PathBuf> {
    let root = std::env::current_dir()?;
    let data_dir = root.join("data");
    std::fs::create_dir_all(&data_dir)?;
    Ok(data_dir.join("neo-view.sqlite3"))
}

fn point_in_polygon(longitude: f64, latitude: f64, ring: &[[f64; 2]]) -> bool {
    let mut inside = false;
    let mut previous = ring.len() - 1;

    for current in 0..ring.len() {
        let xi = ring[current][0];
        let yi = ring[current][1];
        let xj = ring[previous][0];
        let yj = ring[previous][1];

        let crosses = (yi > latitude) != (yj > latitude)
            && longitude < (xj - xi) * (latitude - yi) / (yj - yi) + xi;
        if crosses {
            inside = !inside;
        }
        previous = current;
    }

    inside
}

fn initialize_database(connection: &Connection) -> anyhow::Result<()> {
    connection.execute_batch(
        "
        PRAGMA foreign_keys = ON;
        PRAGMA journal_mode = WAL;
        PRAGMA synchronous = NORMAL;

        CREATE TABLE IF NOT EXISTS imports (
            id TEXT PRIMARY KEY,
            name TEXT NOT NULL,
            created_at TEXT NOT NULL,
            record_count INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS records (
            id TEXT PRIMARY KEY,
            import_id TEXT NOT NULL REFERENCES imports(id) ON DELETE CASCADE,
            kind TEXT NOT NULL,
            identifier TEXT NOT NULL,
            latitude REAL NOT NULL,
            longitude REAL NOT NULL,
            observed TEXT NOT NULL DEFAULT '',
            source TEXT NOT NULL DEFAULT '',
            properties_json TEXT NOT NULL DEFAULT '{}',
            deleted INTEGER NOT NULL DEFAULT 0
        );

        CREATE INDEX IF NOT EXISTS idx_records_import ON records(import_id);
        CREATE INDEX IF NOT EXISTS idx_records_kind ON records(kind);
        CREATE INDEX IF NOT EXISTS idx_records_coords ON records(latitude, longitude);

        CREATE TABLE IF NOT EXISTS history (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            import_id TEXT NOT NULL REFERENCES imports(id) ON DELETE CASCADE,
            record_id TEXT,
            action TEXT NOT NULL,
            created_at TEXT NOT NULL,
            details TEXT NOT NULL DEFAULT ''
        );

        CREATE INDEX IF NOT EXISTS idx_history_import ON history(import_id);
        ",
    )?;
    Ok(())
}

async fn index() -> Response {
    match tokio::fs::read("web/index.html").await {
        Ok(contents) => (
            [(header::CONTENT_TYPE, "text/html; charset=utf-8")],
            Body::from(contents),
        )
            .into_response(),
        Err(error) => {
            error!("Could not read web/index.html: {error}");
            (StatusCode::INTERNAL_SERVER_ERROR, "Web interface is missing").into_response()
        }
    }
}

async fn health() -> &'static str {
    "ok"
}

async fn list_records(State(state): State<AppState>) -> ApiResult<Json<Vec<Record>>> {
    let db = state.db.lock().map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Database lock failed"))?;
    let mut statement = db
        .prepare(
            "SELECT id, import_id, kind, identifier, latitude, longitude, observed, source, properties_json, deleted
             FROM records WHERE deleted = 0 ORDER BY rowid DESC",
        )
        .map_err(internal_error)?;
    let rows = statement
        .query_map([], |row| {
            let properties: String = row.get(8)?;
            Ok(Record {
                id: row.get(0)?,
                import_id: row.get(1)?,
                kind: row.get(2)?,
                identifier: row.get(3)?,
                lat: row.get(4)?,
                lon: row.get(5)?,
                observed: row.get(6)?,
                source: row.get(7)?,
                properties: serde_json::from_str(&properties).unwrap_or(Value::Null),
                deleted: row.get::<_, i64>(9)? != 0,
            })
        })
        .map_err(internal_error)?;

    let mut records = Vec::new();
    for row in rows {
        records.push(row.map_err(internal_error)?);
    }
    Ok(Json(records))
}

async fn list_history(State(state): State<AppState>) -> ApiResult<Json<HistoryResponse>> {
    let db = state.db.lock().map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Database lock failed"))?;

    let mut import_statement = db
        .prepare("SELECT id, name, created_at, record_count FROM imports ORDER BY created_at DESC")
        .map_err(internal_error)?;
    let import_rows = import_statement
        .query_map([], |row| {
            Ok(ImportSummary {
                id: row.get(0)?,
                name: row.get(1)?,
                created_at: row.get(2)?,
                count: row.get::<_, i64>(3)?.max(0) as usize,
            })
        })
        .map_err(internal_error)?;
    let mut imports = Vec::new();
    for row in import_rows {
        imports.push(row.map_err(internal_error)?);
    }

    let mut event_statement = db
        .prepare("SELECT id, import_id, record_id, action, created_at, details FROM history ORDER BY id DESC LIMIT 300")
        .map_err(internal_error)?;
    let event_rows = event_statement
        .query_map([], |row| {
            Ok(HistoryEvent {
                id: row.get(0)?,
                import_id: row.get(1)?,
                record_id: row.get(2)?,
                action: row.get(3)?,
                created_at: row.get(4)?,
                details: row.get(5)?,
            })
        })
        .map_err(internal_error)?;
    let mut events = Vec::new();
    for row in event_rows {
        events.push(row.map_err(internal_error)?);
    }

    Ok(Json(HistoryResponse { imports, events }))
}

async fn import_files(
    State(state): State<AppState>,
    mut multipart: Multipart,
) -> ApiResult<Json<ImportResponse>> {
    let mut imported = Vec::new();
    let mut total_records = 0usize;

    while let Some(field) = multipart
        .next_field()
        .await
        .map_err(|error| api_error(StatusCode::BAD_REQUEST, format!("Invalid upload: {error}")))?
    {
        let filename = field
            .file_name()
            .map(str::to_owned)
            .unwrap_or_else(|| "uploaded-export".to_owned());
        let safe_name = std::path::Path::new(&filename)
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("uploaded-export")
            .to_owned();
        let bytes = field
            .bytes()
            .await
            .map_err(|error| api_error(StatusCode::BAD_REQUEST, format!("Could not read {safe_name}: {error}")))?;
        if bytes.len() > MAX_UPLOAD_BYTES {
            return Err(api_error(StatusCode::PAYLOAD_TOO_LARGE, format!("{safe_name} exceeds the 256 MiB upload limit")));
        }

        let parsed = tokio::task::spawn_blocking({
            let name = safe_name.clone();
            let data = bytes.to_vec();
            move || importer::parse_upload(&name, &data)
        })
        .await
        .map_err(|error| api_error(StatusCode::INTERNAL_SERVER_ERROR, format!("Import worker failed: {error}")))?
        .map_err(|error| api_error(StatusCode::UNPROCESSABLE_ENTITY, format!("{safe_name}: {error}")))?;

        if parsed.is_empty() {
            return Err(api_error(StatusCode::UNPROCESSABLE_ENTITY, format!("{safe_name}: no supported records with valid coordinates were found")));
        }

        let import_id = Uuid::new_v4().to_string();
        let created_at = Utc::now().to_rfc3339();
        let count = parsed.len();
        let mut db = state.db.lock().map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Database lock failed"))?;
        let transaction = db.transaction().map_err(internal_error)?;

        transaction
            .execute(
                "INSERT INTO imports (id, name, created_at, record_count) VALUES (?1, ?2, ?3, ?4)",
                params![import_id, safe_name, created_at, count as i64],
            )
            .map_err(internal_error)?;

        {
            let mut insert = transaction
                .prepare(
                    "INSERT INTO records
                     (id, import_id, kind, identifier, latitude, longitude, observed, source, properties_json)
                     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)",
                )
                .map_err(internal_error)?;
            for record in parsed {
                let properties = serde_json::to_string(&record.properties).unwrap_or_else(|_| "{}".to_owned());
                insert
                    .execute(params![
                        Uuid::new_v4().to_string(),
                        import_id,
                        record.kind,
                        record.identifier,
                        record.latitude,
                        record.longitude,
                        record.observed,
                        record.source,
                        properties
                    ])
                    .map_err(internal_error)?;
            }
        }

        transaction
            .execute(
                "INSERT INTO history (import_id, action, created_at, details) VALUES (?1, 'imported', ?2, ?3)",
                params![import_id, created_at, format!("Imported {count} records from {safe_name}")],
            )
            .map_err(internal_error)?;
        transaction.commit().map_err(internal_error)?;

        imported.push(ImportSummary {
            id: import_id,
            name: safe_name,
            created_at,
            count,
        });
        total_records += count;
    }

    if imported.is_empty() {
        return Err(api_error(StatusCode::BAD_REQUEST, "No files were attached"));
    }

    Ok(Json(ImportResponse { imported, total_records }))
}

async fn bulk_delete_records(
    State(state): State<AppState>,
    Json(payload): Json<BulkRecordRequest>,
) -> ApiResult<Json<BulkRecordResponse>> {
    let ids = if let Some(polygon) = payload.polygon {
        if polygon.len() < 4
            || polygon.len() > 10_000
            || polygon.first() != polygon.last()
            || polygon.iter().any(|point| {
                !point[0].is_finite()
                    || !point[1].is_finite()
                    || !(-180.0..=180.0).contains(&point[0])
                    || !(-90.0..=90.0).contains(&point[1])
            })
        {
            return Err(api_error(StatusCode::BAD_REQUEST, "Invalid area polygon"));
        }

        let mut selected = Vec::new();
        {
            let db = state
                .db
                .lock()
                .map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Database lock failed"))?;
            let mut statement = db
                .prepare("SELECT id, longitude, latitude FROM records WHERE deleted = 0")
                .map_err(internal_error)?;
            let rows = statement
                .query_map([], |row| {
                    Ok((
                        row.get::<_, String>(0)?,
                        row.get::<_, f64>(1)?,
                        row.get::<_, f64>(2)?,
                    ))
                })
                .map_err(internal_error)?;

            for row in rows {
                let (id, longitude, latitude) = row.map_err(internal_error)?;
                if point_in_polygon(longitude, latitude, &polygon) {
                    selected.push(id);
                    if selected.len() > 100_000 {
                        return Err(api_error(
                            StatusCode::PAYLOAD_TOO_LARGE,
                            "At most 100,000 records can be changed at once",
                        ));
                    }
                }
            }
        }
        selected
    } else {
        payload.ids
    };

    if ids.is_empty() {
        return Err(api_error(StatusCode::BAD_REQUEST, "No records were selected"));
    }
    if ids.len() > 100_000 {
        return Err(api_error(StatusCode::PAYLOAD_TOO_LARGE, "At most 100,000 records can be changed at once"));
    }

    let mut db = state.db.lock().map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Database lock failed"))?;
    let transaction = db.transaction().map_err(internal_error)?;
    let now = Utc::now().to_rfc3339();
    let batch_id = Uuid::new_v4().to_string();
    let mut affected = 0usize;
    let ids: HashSet<String> = ids.into_iter().collect();

    for id in ids {
        let row: Option<(String, String)> = transaction
            .query_row(
                "SELECT import_id, identifier FROM records WHERE id = ?1 AND deleted = 0",
                [&id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(internal_error)?;

        if let Some((import_id, identifier)) = row {
            transaction
                .execute("UPDATE records SET deleted = 1 WHERE id = ?1", [&id])
                .map_err(internal_error)?;
            transaction
                .execute(
                    "INSERT INTO history (import_id, record_id, action, created_at, details) VALUES (?1, ?2, 'deleted', ?3, ?4)",
                    params![import_id, id, now, format!("area-batch:{batch_id} | Deleted {identifier} from area selection")],
                )
                .map_err(internal_error)?;
            affected += 1;
        }
    }

    transaction.commit().map_err(internal_error)?;
    Ok(Json(BulkRecordResponse { affected, batch_id: Some(batch_id) }))
}

async fn bulk_restore_records(
    State(state): State<AppState>,
    Json(payload): Json<BulkRecordRequest>,
) -> ApiResult<Json<BulkRecordResponse>> {
    if payload.batch_id.is_none() && payload.ids.is_empty() {
        return Err(api_error(StatusCode::BAD_REQUEST, "No records or deletion batch were supplied"));
    }

    let mut db = state.db.lock().map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Database lock failed"))?;
    let transaction = db.transaction().map_err(internal_error)?;
    let ids = if let Some(batch_id) = payload.batch_id {
        let prefix = format!("area-batch:{batch_id} |");
        let mut statement = transaction
            .prepare("SELECT record_id FROM history WHERE action = 'deleted' AND record_id IS NOT NULL AND substr(details, 1, length(?1)) = ?1")
            .map_err(internal_error)?;
        let rows = statement
            .query_map([prefix], |row| row.get::<_, String>(0))
            .map_err(internal_error)?;
        let mut batch_ids = Vec::new();
        for row in rows {
            batch_ids.push(row.map_err(internal_error)?);
        }
        batch_ids
    } else {
        payload.ids
    };
    if ids.is_empty() {
        return Err(api_error(StatusCode::NOT_FOUND, "No deleted records were found for this operation"));
    }
    if ids.len() > 100_000 {
        return Err(api_error(StatusCode::PAYLOAD_TOO_LARGE, "At most 100,000 records can be changed at once"));
    }

    let ids: HashSet<String> = ids.into_iter().collect();
    let now = Utc::now().to_rfc3339();
    let mut affected = 0usize;

    for id in ids {
        let row: Option<(String, String)> = transaction
            .query_row(
                "SELECT import_id, identifier FROM records WHERE id = ?1 AND deleted = 1",
                [&id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(internal_error)?;

        if let Some((import_id, identifier)) = row {
            transaction
                .execute("UPDATE records SET deleted = 0 WHERE id = ?1", [&id])
                .map_err(internal_error)?;
            transaction
                .execute(
                    "INSERT INTO history (import_id, record_id, action, created_at, details) VALUES (?1, ?2, 'restored', ?3, ?4)",
                    params![import_id, id, now, format!("Restored {identifier} from area selection")],
                )
                .map_err(internal_error)?;
            affected += 1;
        }
    }

    transaction.commit().map_err(internal_error)?;
    Ok(Json(BulkRecordResponse { affected, batch_id: None }))
}

async fn delete_record(
    State(state): State<AppState>,
    Path(record_id): Path<String>,
) -> ApiResult<StatusCode> {
    let db = state.db.lock().map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Database lock failed"))?;
    let row: Option<(String, String)> = db
        .query_row(
            "SELECT import_id, identifier FROM records WHERE id = ?1 AND deleted = 0",
            [&record_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(internal_error)?;
    let Some((import_id, identifier)) = row else {
        return Err(api_error(StatusCode::NOT_FOUND, "Record not found"));
    };
    let now = Utc::now().to_rfc3339();
    db.execute("UPDATE records SET deleted = 1 WHERE id = ?1", [&record_id])
        .map_err(internal_error)?;
    db.execute(
        "INSERT INTO history (import_id, record_id, action, created_at, details) VALUES (?1, ?2, 'deleted', ?3, ?4)",
        params![import_id, record_id, now, format!("Deleted {identifier}")],
    )
    .map_err(internal_error)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn restore_record(
    State(state): State<AppState>,
    Path(record_id): Path<String>,
) -> ApiResult<StatusCode> {
    let db = state.db.lock().map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Database lock failed"))?;
    let row: Option<(String, String)> = db
        .query_row(
            "SELECT import_id, identifier FROM records WHERE id = ?1 AND deleted = 1",
            [&record_id],
            |row| Ok((row.get(0)?, row.get(1)?)),
        )
        .optional()
        .map_err(internal_error)?;
    let Some((import_id, identifier)) = row else {
        return Err(api_error(StatusCode::NOT_FOUND, "Deleted record not found"));
    };
    let now = Utc::now().to_rfc3339();
    db.execute("UPDATE records SET deleted = 0 WHERE id = ?1", [&record_id])
        .map_err(internal_error)?;
    db.execute(
        "INSERT INTO history (import_id, record_id, action, created_at, details) VALUES (?1, ?2, 'restored', ?3, ?4)",
        params![import_id, record_id, now, format!("Restored {identifier}")],
    )
    .map_err(internal_error)?;
    Ok(StatusCode::NO_CONTENT)
}

async fn clear_imports(State(state): State<AppState>) -> ApiResult<StatusCode> {
    let db = state.db.lock().map_err(|_| api_error(StatusCode::INTERNAL_SERVER_ERROR, "Database lock failed"))?;
    db.execute("DELETE FROM imports", []).map_err(internal_error)?;
    Ok(StatusCode::NO_CONTENT)
}

fn internal_error(error: rusqlite::Error) -> (StatusCode, String) {
    error!("Database error: {error}");
    api_error(StatusCode::INTERNAL_SERVER_ERROR, "A local database operation failed")
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt()
        .with_env_filter(
            tracing_subscriber::EnvFilter::try_from_default_env()
                .unwrap_or_else(|_| tracing_subscriber::EnvFilter::new("neo_view=info,tower_http=info")),
        )
        .init();

    let db_path = database_path()?;
    let connection = Connection::open(&db_path)?;
    initialize_database(&connection)?;
    let state = AppState {
        db: Arc::new(Mutex::new(connection)),
    };

    let app = Router::new()
        .route("/", get(index))
        .route("/api/health", get(health))
        .route("/api/records", get(list_records))
        .route("/api/records/bulk-delete", post(bulk_delete_records))
        .route("/api/records/bulk-restore", post(bulk_restore_records))
        .route("/api/history", get(list_history))
        .route("/api/import", post(import_files))
        .route("/api/records/{id}", delete(delete_record))
        .route("/api/records/{id}/restore", post(restore_record))
        .route("/api/imports", delete(clear_imports))
        .fallback_service(ServeDir::new("web"))
        .layer(DefaultBodyLimit::max(MAX_UPLOAD_BYTES))
        .layer(TraceLayer::new_for_http())
        .with_state(state);

    let address = SocketAddr::from(([127, 0, 0, 1], 8765));
    let listener = tokio::net::TcpListener::bind(address).await?;
    info!("Neo View is listening at http://{address}");
    info!("Local database: {}", db_path.display());
    axum::serve(listener, app).await?;
    Ok(())
}
