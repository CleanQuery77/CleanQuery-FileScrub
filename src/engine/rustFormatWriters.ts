export function getFormatWritersRustFile(): Record<string, string> {
  return {
    'crates/cleanquery-formats/src/writers.rs': `use cleanquery_core::{CleanQueryError, ErrorCode};
use flate2::write::GzEncoder;
use flate2::Compression;
use std::fs;
#[cfg(feature = "orc-io")]
use std::fs::File;
use std::io::Write;
use std::path::{Path, PathBuf};
#[cfg(any(feature = "parquet-io", feature = "arrow-io", feature = "orc-io"))]
use std::sync::Arc;

#[cfg(any(feature = "parquet-io", feature = "arrow-io", feature = "orc-io"))]
fn build_arrow_batch(
    headers: &[String],
    rows: &[Vec<String>],
) -> Result<arrow_array::RecordBatch, CleanQueryError> {
    use arrow_array::{ArrayRef, RecordBatch, StringArray};
    use arrow_schema::{DataType as ArrowDataType, Field, Schema};

    let fields: Vec<Field> = headers
        .iter()
        .enumerate()
        .map(|(i, h)| {
            let name = if h.trim().is_empty() {
                format!("col_{}", i + 1)
            } else {
                h.clone()
            };
            Field::new(name, ArrowDataType::Utf8, true)
        })
        .collect();
    let schema = Arc::new(Schema::new(fields));

    let columns: Vec<ArrayRef> = (0..headers.len())
        .map(|col_idx| {
            let vals: Vec<Option<&str>> = rows
                .iter()
                .map(|r| {
                    r.get(col_idx)
                        .map(|s| s.as_str())
                        .filter(|s| !s.is_empty())
                })
                .collect();
            Arc::new(StringArray::from(vals)) as ArrayRef
        })
        .collect();

    RecordBatch::try_new(schema, columns).map_err(|e| {
        CleanQueryError::domain(
            ErrorCode::ExportWriteFailed,
            "ArrowBatch",
            format!("Failed constructing Arrow RecordBatch: {e}"),
            false,
        )
    })
}

pub fn serialize_csv_bytes(headers: &[String], rows: &[Vec<String>]) -> Result<Vec<u8>, CleanQueryError> {
    let mut wtr = csv::Writer::from_writer(Vec::new());
    wtr.write_record(headers).map_err(|e| {
        CleanQueryError::domain(ErrorCode::ExportWriteFailed, "CsvWriter", format!("Header write failed: {e}"), false)
    })?;
    for row in rows {
        wtr.write_record(row).map_err(|e| {
            CleanQueryError::domain(ErrorCode::ExportWriteFailed, "CsvWriter", format!("Row write failed: {e}"), false)
        })?;
    }
    wtr.into_inner().map_err(|e| {
        CleanQueryError::domain(ErrorCode::ExportWriteFailed, "CsvWriter", format!("Flush failed: {e}"), false)
    })
}

pub fn serialize_json_bytes(headers: &[String], rows: &[Vec<String>]) -> Vec<u8> {
    let mut arr = Vec::with_capacity(rows.len());
    for row in rows {
        let mut map = serde_json::Map::new();
        for (i, h) in headers.iter().enumerate() {
            let cell = row.get(i).cloned().unwrap_or_default();
            let trimmed = cell.trim();
            if (trimmed.starts_with('{') && trimmed.ends_with('}'))
                || (trimmed.starts_with('[') && trimmed.ends_with(']'))
            {
                if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(trimmed) {
                    map.insert(h.clone(), parsed);
                    continue;
                }
            }
            map.insert(h.clone(), serde_json::Value::String(cell));
        }
        arr.push(serde_json::Value::Object(map));
    }
    serde_json::to_vec_pretty(&arr).unwrap_or_else(|_| b"[]".to_vec())
}

pub fn serialize_jsonl_bytes(headers: &[String], rows: &[Vec<String>]) -> Vec<u8> {
    let mut out = String::new();
    for row in rows {
        let mut map = serde_json::Map::new();
        for (i, h) in headers.iter().enumerate() {
            let cell = row.get(i).cloned().unwrap_or_default();
            let trimmed = cell.trim();
            if (trimmed.starts_with('{') && trimmed.ends_with('}'))
                || (trimmed.starts_with('[') && trimmed.ends_with(']'))
            {
                if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(trimmed) {
                    map.insert(h.clone(), parsed);
                    continue;
                }
            }
            map.insert(h.clone(), serde_json::Value::String(cell));
        }
        out.push_str(&serde_json::to_string(&map).unwrap_or_default());
        out.push('\\n');
    }
    out.into_bytes()
}

fn xml_escape(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\\'', "&apos;")
}

fn sanitize_xml_tag(raw: &str, idx: usize) -> String {
    let mut tag = String::new();
    for (i, ch) in raw.chars().enumerate() {
        if i == 0 {
            if ch.is_ascii_alphabetic() || ch == '_' {
                tag.push(ch);
            } else {
                tag.push('_');
                if ch.is_ascii_alphanumeric() {
                    tag.push(ch);
                }
            }
        } else if ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' || ch == '.' {
            tag.push(ch);
        } else {
            tag.push('_');
        }
    }
    if tag.is_empty() {
        format!("col_{}", idx + 1)
    } else {
        tag
    }
}

pub fn serialize_xml_bytes(headers: &[String], rows: &[Vec<String>]) -> Vec<u8> {
    let tags: Vec<String> = headers
        .iter()
        .enumerate()
        .map(|(i, h)| sanitize_xml_tag(h, i))
        .collect();
    let mut out = String::from("<?xml version=\\"1.0\\" encoding=\\"UTF-8\\"?>\\n<records>\\n");
    for row in rows {
        out.push_str("  <record>\\n");
        for (i, tag) in tags.iter().enumerate() {
            let val = row.get(i).map(|s| s.as_str()).unwrap_or("");
            out.push_str(&format!("    <{tag}>{}</{tag}>\\n", xml_escape(val)));
        }
        out.push_str("  </record>\\n");
    }
    out.push_str("</records>\\n");
    out.into_bytes()
}

pub fn serialize_fwf_bytes(headers: &[String], rows: &[Vec<String>]) -> Vec<u8> {
    let mut widths: Vec<usize> = headers.iter().map(|h| h.chars().count().max(4)).collect();
    for row in rows {
        for (i, w) in widths.iter_mut().enumerate() {
            let len = row.get(i).map(|s| s.chars().count()).unwrap_or(0);
            if len > *w {
                *w = len;
            }
        }
    }
    for w in &mut widths {
        *w += 2;
    }

    let mut out = String::new();
    for (i, h) in headers.iter().enumerate() {
        let pad = widths[i].saturating_sub(h.chars().count());
        out.push_str(h);
        for _ in 0..pad {
            out.push(' ');
        }
    }
    out.push('\\n');

    for row in rows {
        for (i, w) in widths.iter().enumerate() {
            let val = row.get(i).map(|s| s.replace(['\\r', '\\n'], " ")).unwrap_or_default();
            let pad = w.saturating_sub(val.chars().count());
            out.push_str(&val);
            for _ in 0..pad {
                out.push(' ');
            }
        }
        out.push('\\n');
    }
    out.into_bytes()
}

pub fn compress_gzip_bytes(data: &[u8]) -> Result<Vec<u8>, CleanQueryError> {
    let mut enc = GzEncoder::new(Vec::new(), Compression::default());
    enc.write_all(data).map_err(|source| CleanQueryError::Io {
        context: "gzip compressing export".to_string(),
        source,
    })?;
    enc.finish().map_err(|source| CleanQueryError::Io {
        context: "finalizing gzip export".to_string(),
        source,
    })
}

/// Pure-Rust RFC 8878 Zstandard frame encoder using Raw_Block segments (decodable by ruzstd, zstd CLI, Spark, Polars).
pub fn compress_zstd_bytes(data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(data.len() + 32);
    // Magic Number (LE 0xFD2FB528)
    out.extend_from_slice(&[0x28, 0xB5, 0x2F, 0xFD]);
    // Frame_Header_Descriptor: FCS_Field_Size=2 (4 bytes), Single_Segment_Flag=1 -> 0xA0
    out.push(0xA0);
    // Frame_Content_Size (4 bytes LE)
    out.extend_from_slice(&(data.len() as u32).to_le_bytes());

    if data.is_empty() {
        out.extend_from_slice(&[0x01, 0x00, 0x00]);
        return out;
    }

    const MAX_BLOCK: usize = 128 * 1024;
    let mut offset = 0usize;
    while offset < data.len() {
        let end = (offset + MAX_BLOCK).min(data.len());
        let chunk = &data[offset..end];
        let is_last: u32 = if end >= data.len() { 1 } else { 0 };
        let block_type: u32 = 0; // Raw_Block
        let block_size: u32 = chunk.len() as u32;
        let hdr = is_last | (block_type << 1) | (block_size << 3);
        out.push((hdr & 0xFF) as u8);
        out.push(((hdr >> 8) & 0xFF) as u8);
        out.push(((hdr >> 16) & 0xFF) as u8);
        out.extend_from_slice(chunk);
        offset = end;
    }
    out
}

#[cfg(feature = "parquet-io")]
pub fn serialize_parquet_bytes(headers: &[String], rows: &[Vec<String>]) -> Result<Vec<u8>, CleanQueryError> {
    use parquet::arrow::ArrowWriter;

    let batch = build_arrow_batch(headers, rows)?;
    let mut buf = Vec::new();
    let mut writer = ArrowWriter::try_new(&mut buf, batch.schema(), None).map_err(|e| {
        CleanQueryError::domain(ErrorCode::ExportWriteFailed, "ParquetWriter", format!("Init failed: {e}"), false)
    })?;
    writer.write(&batch).map_err(|e| {
        CleanQueryError::domain(ErrorCode::ExportWriteFailed, "ParquetWriter", format!("Write failed: {e}"), false)
    })?;
    writer.close().map_err(|e| {
        CleanQueryError::domain(ErrorCode::ExportWriteFailed, "ParquetWriter", format!("Close failed: {e}"), false)
    })?;
    Ok(buf)
}

#[cfg(feature = "arrow-io")]
pub fn serialize_arrow_ipc_bytes(headers: &[String], rows: &[Vec<String>]) -> Result<Vec<u8>, CleanQueryError> {
    use arrow_ipc::writer::FileWriter;

    let batch = build_arrow_batch(headers, rows)?;
    let mut buf = Vec::new();
    {
        let mut writer = FileWriter::try_new(&mut buf, &batch.schema()).map_err(|e| {
            CleanQueryError::domain(ErrorCode::ExportWriteFailed, "ArrowWriter", format!("Init failed: {e}"), false)
        })?;
        writer.write(&batch).map_err(|e| {
            CleanQueryError::domain(ErrorCode::ExportWriteFailed, "ArrowWriter", format!("Write failed: {e}"), false)
        })?;
        writer.finish().map_err(|e| {
            CleanQueryError::domain(ErrorCode::ExportWriteFailed, "ArrowWriter", format!("Finish failed: {e}"), false)
        })?;
    }
    Ok(buf)
}

#[cfg(feature = "orc-io")]
pub fn write_orc_file(dest: &Path, headers: &[String], rows: &[Vec<String>]) -> Result<(), CleanQueryError> {
    use orc_rust::ArrowWriterBuilder;

    let batch = build_arrow_batch(headers, rows)?;
    let file = File::create(dest).map_err(|source| CleanQueryError::Io {
        context: format!("creating ORC file {}", dest.display()),
        source,
    })?;
    let mut writer = ArrowWriterBuilder::new(file, batch.schema())
        .try_build()
        .map_err(|e| {
            CleanQueryError::domain(ErrorCode::ExportWriteFailed, "OrcWriter", format!("Init failed: {e}"), false)
        })?;
    writer.write(&batch).map_err(|e| {
        CleanQueryError::domain(ErrorCode::ExportWriteFailed, "OrcWriter", format!("Write failed: {e}"), false)
    })?;
    writer.close().map_err(|e| {
        CleanQueryError::domain(ErrorCode::ExportWriteFailed, "OrcWriter", format!("Close failed: {e}"), false)
    })?;
    Ok(())
}

#[cfg(feature = "excel-io")]
pub fn serialize_excel_bytes(headers: &[String], rows: &[Vec<String>]) -> Result<Vec<u8>, CleanQueryError> {
    use rust_xlsxwriter::Workbook;

    let mut workbook = Workbook::new();
    let sheet = workbook.add_worksheet();
    for (c, h) in headers.iter().enumerate() {
        sheet.write_string(0, c as u16, h).map_err(|e| {
            CleanQueryError::domain(ErrorCode::ExportWriteFailed, "ExcelWriter", format!("Header write failed: {e}"), false)
        })?;
    }
    for (r, row) in rows.iter().enumerate() {
        for (c, _) in headers.iter().enumerate() {
            let val = row.get(c).map(|s| s.as_str()).unwrap_or("");
            sheet.write_string((r + 1) as u32, c as u16, val).map_err(|e| {
                CleanQueryError::domain(ErrorCode::ExportWriteFailed, "ExcelWriter", format!("Cell write failed: {e}"), false)
            })?;
        }
    }
    workbook.save_to_buffer().map_err(|e| {
        CleanQueryError::domain(ErrorCode::ExportWriteFailed, "ExcelWriter", format!("Save buffer failed: {e}"), false)
    })
}

fn sanitize_avro_name(raw: &str, idx: usize) -> String {
    let mut s = String::new();
    for (i, ch) in raw.chars().enumerate() {
        if i == 0 {
            if ch.is_ascii_alphabetic() || ch == '_' {
                s.push(ch);
            } else {
                s.push('_');
                if ch.is_ascii_alphanumeric() {
                    s.push(ch);
                }
            }
        } else if ch.is_ascii_alphanumeric() || ch == '_' {
            s.push(ch);
        } else {
            s.push('_');
        }
    }
    if s.is_empty() {
        format!("col_{}", idx + 1)
    } else {
        s
    }
}

#[cfg(feature = "avro-io")]
pub fn serialize_avro_bytes(headers: &[String], rows: &[Vec<String>]) -> Result<Vec<u8>, CleanQueryError> {
    use apache_avro::types::Record;
    use apache_avro::{Schema, Writer};

    let mut unique_names: Vec<String> = Vec::with_capacity(headers.len());
    for (i, h) in headers.iter().enumerate() {
        let base = sanitize_avro_name(h, i);
        let mut candidate = base.clone();
        let mut suffix = 2usize;
        while unique_names.contains(&candidate) {
            candidate = format!("{base}_{suffix}");
            suffix += 1;
        }
        unique_names.push(candidate);
    }

    let fields_json: Vec<serde_json::Value> = unique_names
        .iter()
        .map(|n| serde_json::json!({ "name": n, "type": "string" }))
        .collect();
    let schema_json = serde_json::json!({
        "type": "record",
        "name": "CleanQueryRecord",
        "fields": fields_json,
    });
    let schema = Schema::parse_str(&schema_json.to_string()).map_err(|e| {
        CleanQueryError::domain(ErrorCode::ExportWriteFailed, "AvroWriter", format!("Schema error: {e}"), false)
    })?;

    let mut writer = Writer::new(&schema, Vec::new());
    for row in rows {
        let mut rec = Record::new(writer.schema()).ok_or_else(|| {
            CleanQueryError::domain(ErrorCode::ExportWriteFailed, "AvroWriter", "Failed creating Avro record".to_string(), false)
        })?;
        for (i, name) in unique_names.iter().enumerate() {
            let val = row.get(i).cloned().unwrap_or_default();
            rec.put(name.as_str(), val);
        }
        writer.append(rec).map_err(|e| {
            CleanQueryError::domain(ErrorCode::ExportWriteFailed, "AvroWriter", format!("Append failed: {e}"), false)
        })?;
    }
    writer.into_inner().map_err(|e| {
        CleanQueryError::domain(ErrorCode::ExportWriteFailed, "AvroWriter", format!("Flush failed: {e}"), false)
    })
}

#[cfg(feature = "sqlite-io")]
pub fn write_sqlite_file(dest: &Path, table_name: &str, headers: &[String], rows: &[Vec<String>]) -> Result<(), CleanQueryError> {
    use rusqlite::{params_from_iter, Connection};

    if dest.exists() {
        let _ = fs::remove_file(dest);
    }
    let mut conn = Connection::open(dest).map_err(|e| {
        CleanQueryError::domain(ErrorCode::ExportWriteFailed, "SqliteWriter", format!("Open failed: {e}"), false)
    })?;
    let safe_table = format!("\\"{}\\"", table_name.replace('"', "\\"\\""));
    let col_defs: Vec<String> = headers
        .iter()
        .enumerate()
        .map(|(i, h)| {
            let name = if h.trim().is_empty() { format!("col_{}", i + 1) } else { h.clone() };
            format!("\\"{}\\" TEXT", name.replace('"', "\\"\\""))
        })
        .collect();
    let create_sql = format!("CREATE TABLE {safe_table} ({})", col_defs.join(", "));
    conn.execute(&create_sql, []).map_err(|e| {
        CleanQueryError::domain(ErrorCode::ExportWriteFailed, "SqliteWriter", format!("CREATE TABLE failed: {e}"), false)
    })?;

    let placeholders: Vec<&str> = headers.iter().map(|_| "?").collect();
    let insert_sql = format!("INSERT INTO {safe_table} VALUES ({})", placeholders.join(", "));

    let tx = conn.transaction().map_err(|e| {
        CleanQueryError::domain(ErrorCode::ExportWriteFailed, "SqliteWriter", format!("Begin tx failed: {e}"), false)
    })?;
    {
        let mut stmt = tx.prepare(&insert_sql).map_err(|e| {
            CleanQueryError::domain(ErrorCode::ExportWriteFailed, "SqliteWriter", format!("Prepare insert failed: {e}"), false)
        })?;
        for row in rows {
            let vals: Vec<String> = (0..headers.len())
                .map(|i| row.get(i).cloned().unwrap_or_default())
                .collect();
            stmt.execute(params_from_iter(vals.iter())).map_err(|e| {
                CleanQueryError::domain(ErrorCode::ExportWriteFailed, "SqliteWriter", format!("Insert failed: {e}"), false)
            })?;
        }
    }
    tx.commit().map_err(|e| {
        CleanQueryError::domain(ErrorCode::ExportWriteFailed, "SqliteWriter", format!("Commit failed: {e}"), false)
    })?;
    Ok(())
}

/// Writes a Delta Lake table directory: part-00000.parquet + _delta_log/00000000000000000000.json
#[cfg(feature = "parquet-io")]
pub fn write_delta_table(table_dir: &Path, headers: &[String], rows: &[Vec<String>]) -> Result<(PathBuf, Vec<u8>), CleanQueryError> {
    let log_dir = table_dir.join("_delta_log");
    fs::create_dir_all(&log_dir).map_err(|source| CleanQueryError::Io {
        context: format!("creating Delta log dir {}", log_dir.display()),
        source,
    })?;
    let parquet_bytes = serialize_parquet_bytes(headers, rows)?;
    let part_path = table_dir.join("part-00000.parquet");
    fs::write(&part_path, &parquet_bytes).map_err(|source| CleanQueryError::Io {
        context: format!("writing Delta part {}", part_path.display()),
        source,
    })?;

    let fields: Vec<serde_json::Value> = headers
        .iter()
        .map(|h| serde_json::json!({ "name": h, "type": "string", "nullable": true, "metadata": {} }))
        .collect();
    let schema_str = serde_json::json!({ "type": "struct", "fields": fields }).to_string();
    let now_ms = chrono::Utc::now().timestamp_millis();
    let commit = format!(
        "{}\\n{}\\n{}\\n",
        serde_json::json!({ "protocol": { "minReaderVersion": 1, "minWriterVersion": 2 } }),
        serde_json::json!({
            "metaData": {
                "id": uuid::Uuid::new_v4().to_string(),
                "format": { "provider": "parquet", "options": {} },
                "schemaString": schema_str,
                "partitionColumns": [],
                "createdTime": now_ms,
                "configuration": {}
            }
        }),
        serde_json::json!({
            "add": {
                "path": "part-00000.parquet",
                "partitionValues": {},
                "size": parquet_bytes.len(),
                "modificationTime": now_ms,
                "dataChange": true
            }
        })
    );
    let log_file = log_dir.join("00000000000000000000.json");
    fs::write(&log_file, commit.as_bytes()).map_err(|source| CleanQueryError::Io {
        context: format!("writing Delta log {}", log_file.display()),
        source,
    })?;
    Ok((log_file, parquet_bytes))
}

/// Writes an Apache Iceberg table directory: data/00000.parquet + metadata/metadata.json
#[cfg(feature = "parquet-io")]
pub fn write_iceberg_table(table_dir: &Path, headers: &[String], rows: &[Vec<String>]) -> Result<(PathBuf, Vec<u8>), CleanQueryError> {
    let data_dir = table_dir.join("data");
    let meta_dir = table_dir.join("metadata");
    fs::create_dir_all(&data_dir).map_err(|source| CleanQueryError::Io {
        context: format!("creating Iceberg data dir {}", data_dir.display()),
        source,
    })?;
    fs::create_dir_all(&meta_dir).map_err(|source| CleanQueryError::Io {
        context: format!("creating Iceberg metadata dir {}", meta_dir.display()),
        source,
    })?;
    let parquet_bytes = serialize_parquet_bytes(headers, rows)?;
    let part_path = data_dir.join("00000.parquet");
    fs::write(&part_path, &parquet_bytes).map_err(|source| CleanQueryError::Io {
        context: format!("writing Iceberg data file {}", part_path.display()),
        source,
    })?;

    let fields: Vec<serde_json::Value> = headers
        .iter()
        .enumerate()
        .map(|(i, h)| serde_json::json!({ "id": i + 1, "required": false, "name": h, "type": "string" }))
        .collect();
    let metadata = serde_json::json!({
        "format-version": 2,
        "table-uuid": uuid::Uuid::new_v4().to_string(),
        "location": table_dir.display().to_string(),
        "last-sequence-number": 1,
        "last-updated-ms": chrono::Utc::now().timestamp_millis(),
        "last-column-id": headers.len(),
        "current-schema-id": 0,
        "schemas": [{ "type": "struct", "schema-id": 0, "fields": fields }],
        "default-spec-id": 0,
        "partition-specs": [{ "spec-id": 0, "fields": [] }],
        "last-partition-id": 999,
        "current-snapshot-id": 1,
        "snapshots": [{
            "snapshot-id": 1,
            "sequence-number": 1,
            "timestamp-ms": chrono::Utc::now().timestamp_millis(),
            "summary": { "operation": "append", "added-records": rows.len().to_string(), "added-data-files": "1" },
            "data-files": ["data/00000.parquet"]
        }]
    });
    let meta_file = meta_dir.join("metadata.json");
    fs::write(&meta_file, serde_json::to_string_pretty(&metadata).unwrap_or_default().as_bytes()).map_err(|source| CleanQueryError::Io {
        context: format!("writing Iceberg metadata {}", meta_file.display()),
        source,
    })?;
    Ok((meta_file, parquet_bytes))
}

/// Builds a 2,000-row sample dataset (good or bad) with 5-level nested JSON payload inside \`nested_payload\`.
pub fn generate_sample_rows(row_count: usize, bad: bool) -> (Vec<String>, Vec<Vec<String>>) {
    let headers = vec![
        "order_id".to_string(),
        "line_no".to_string(),
        "customer_name".to_string(),
        "customer_email".to_string(),
        "amount".to_string(),
        "order_date".to_string(),
        "status".to_string(),
        "is_priority".to_string(),
        "nested_payload".to_string(),
    ];
    let statuses = ["settled", "pending", "refunded", "hold"];
    let mut rows = Vec::with_capacity(row_count);
    for i in 1..=row_count {
        let mut order_id = format!("ORD-{:05}", i);
        let mut line_no = ((i % 3) + 1).to_string();
        let mut name = format!("Customer {i}");
        let mut email = format!("user{i}@example.com");
        let mut amount = format!("{:.2}", 19.50 + ((i * 37) % 1500) as f64 / 3.0);
        let month = (i % 12) + 1;
        let day = (i % 28) + 1;
        let mut date = format!("2025-{month:02}-{day:02}");
        let mut status = statuses[i % statuses.len()].to_string();
        let mut priority = if i % 4 == 0 { "true" } else { "false" }.to_string();

        if bad {
            match i % 10 {
                0 => {
                    // Duplicate PK
                    order_id = format!("ORD-{:05}", (i - 1).max(1));
                    line_no = "1".to_string();
                }
                1 => {
                    // Extra spaces + bad email
                    name = format!("  Customer   {i}  ");
                    email = format!("not-an-email-{i}");
                }
                2 => {
                    // Non-numeric amount
                    amount = "INVALID_AMT".to_string();
                }
                3 => {
                    // Null / empty required fields
                    email.clear();
                    date = "2025-99-45".to_string();
                }
                4 => {
                    // Out-of-enum status + invalid bool
                    status = "UNKNOWN_STATE".to_string();
                    priority = "maybe".to_string();
                }
                _ => {}
            }
        }

        // 5-level nested structure (level1: order -> level2: customer -> level3: address -> level4: geo -> level5: precision)
        let nested = serde_json::json!({
            "order": {
                "id": order_id,
                "customer": {
                    "tier": if i % 5 == 0 { "enterprise" } else { "standard" },
                    "address": {
                        "country": if bad && i % 13 == 0 { "" } else { "US" },
                        "city": format!("City{}", i % 40),
                        "geo": {
                            "lat": 37.0 + (i % 100) as f64 * 0.01,
                            "lng": -122.0 + (i % 100) as f64 * 0.01,
                            "precision": {
                                "source": if bad && i % 17 == 0 { "corrupt_gps" } else { "rooftop" },
                                "confidence": if bad && i % 17 == 0 { -1.0 } else { 0.98 }
                            }
                        }
                    }
                }
            }
        })
        .to_string();

        rows.push(vec![
            order_id,
            line_no,
            name,
            email,
            amount,
            date,
            status,
            priority,
            nested,
        ]);
    }
    (headers, rows)
}

/// Generates 2,000-row GOOD and BAD sample files for ALL supported formats in \`out_dir\`.
pub fn generate_all_sample_files(out_dir: &Path, row_count: usize) -> Result<Vec<PathBuf>, CleanQueryError> {
    fs::create_dir_all(out_dir).map_err(|source| CleanQueryError::Io {
        context: format!("creating sample dir {}", out_dir.display()),
        source,
    })?;
    let mut created = Vec::new();

    for (tag, is_bad) in [("good", false), ("bad", true)] {
        let (headers, rows) = generate_sample_rows(row_count, is_bad);

        let csv_bytes = serialize_csv_bytes(&headers, &rows)?;
        let csv_path = out_dir.join(format!("sample_{tag}.csv"));
        fs::write(&csv_path, &csv_bytes).map_err(|source| CleanQueryError::Io { context: "writing sample csv".to_string(), source })?;
        created.push(csv_path);

        let json_bytes = serialize_json_bytes(&headers, &rows);
        let json_path = out_dir.join(format!("sample_{tag}.json"));
        fs::write(&json_path, &json_bytes).map_err(|source| CleanQueryError::Io { context: "writing sample json".to_string(), source })?;
        created.push(json_path);

        let jsonl_bytes = serialize_jsonl_bytes(&headers, &rows);
        let jsonl_path = out_dir.join(format!("sample_{tag}.jsonl"));
        fs::write(&jsonl_path, &jsonl_bytes).map_err(|source| CleanQueryError::Io { context: "writing sample jsonl".to_string(), source })?;
        created.push(jsonl_path);

        let xml_bytes = serialize_xml_bytes(&headers, &rows);
        let xml_path = out_dir.join(format!("sample_{tag}.xml"));
        fs::write(&xml_path, &xml_bytes).map_err(|source| CleanQueryError::Io { context: "writing sample xml".to_string(), source })?;
        created.push(xml_path);

        let fwf_bytes = serialize_fwf_bytes(&headers, &rows);
        let fwf_path = out_dir.join(format!("sample_{tag}.fwf"));
        fs::write(&fwf_path, &fwf_bytes).map_err(|source| CleanQueryError::Io { context: "writing sample fwf".to_string(), source })?;
        created.push(fwf_path);

        let gz_bytes = compress_gzip_bytes(&csv_bytes)?;
        let gz_path = out_dir.join(format!("sample_{tag}.csv.gz"));
        fs::write(&gz_path, &gz_bytes).map_err(|source| CleanQueryError::Io { context: "writing sample gz".to_string(), source })?;
        created.push(gz_path);

        let zst_bytes = compress_zstd_bytes(&csv_bytes);
        let zst_path = out_dir.join(format!("sample_{tag}.csv.zst"));
        fs::write(&zst_path, &zst_bytes).map_err(|source| CleanQueryError::Io { context: "writing sample zst".to_string(), source })?;
        created.push(zst_path);

        #[cfg(feature = "parquet-io")]
        {
            let pq_bytes = serialize_parquet_bytes(&headers, &rows)?;
            let pq_path = out_dir.join(format!("sample_{tag}.parquet"));
            fs::write(&pq_path, &pq_bytes).map_err(|source| CleanQueryError::Io { context: "writing sample parquet".to_string(), source })?;
            created.push(pq_path);

            let (delta_log, _) = write_delta_table(&out_dir.join(format!("delta_{tag}")), &headers, &rows)?;
            created.push(delta_log);

            let (ice_meta, _) = write_iceberg_table(&out_dir.join(format!("iceberg_{tag}")), &headers, &rows)?;
            created.push(ice_meta);
        }

        #[cfg(feature = "excel-io")]
        {
            let xlsx_bytes = serialize_excel_bytes(&headers, &rows)?;
            let xlsx_path = out_dir.join(format!("sample_{tag}.xlsx"));
            fs::write(&xlsx_path, &xlsx_bytes).map_err(|source| CleanQueryError::Io { context: "writing sample xlsx".to_string(), source })?;
            created.push(xlsx_path);
        }

        #[cfg(feature = "avro-io")]
        {
            let avro_bytes = serialize_avro_bytes(&headers, &rows)?;
            let avro_path = out_dir.join(format!("sample_{tag}.avro"));
            fs::write(&avro_path, &avro_bytes).map_err(|source| CleanQueryError::Io { context: "writing sample avro".to_string(), source })?;
            created.push(avro_path);
        }

        #[cfg(feature = "arrow-io")]
        {
            let arrow_bytes = serialize_arrow_ipc_bytes(&headers, &rows)?;
            let arrow_path = out_dir.join(format!("sample_{tag}.feather"));
            fs::write(&arrow_path, &arrow_bytes).map_err(|source| CleanQueryError::Io { context: "writing sample feather".to_string(), source })?;
            created.push(arrow_path);
        }

        #[cfg(feature = "orc-io")]
        {
            let orc_path = out_dir.join(format!("sample_{tag}.orc"));
            write_orc_file(&orc_path, &headers, &rows)?;
            created.push(orc_path);
        }

        #[cfg(feature = "sqlite-io")]
        {
            let sqlite_path = out_dir.join(format!("sample_{tag}.sqlite"));
            write_sqlite_file(&sqlite_path, "orders_sample", &headers, &rows)?;
            created.push(sqlite_path);
        }
    }
    Ok(created)
}
`,
  };
}
