export function getExtraFormatReaderFiles(): Record<string, string> {
  return {
    'crates/cleanquery-formats/src/excel_io.rs': `use calamine::{open_workbook_auto, Data, Reader};
use cleanquery_core::{CleanQueryError, ErrorCode};
use std::path::Path;

fn excel_serial_to_string(serial: f64, fallback: &calamine::ExcelDateTime) -> String {
    if !serial.is_finite() || serial < 0.0 {
        return format!("{fallback}");
    }
    let whole_days = serial.floor() as i64;
    let frac = serial - whole_days as f64;
    let mut total_secs = (frac * 86_400.0).round() as i64;
    let mut extra_days = 0i64;
    if total_secs >= 86_400 {
        total_secs -= 86_400;
        extra_days = 1;
    }
    let day_count = whole_days + extra_days;
    let hh = (total_secs / 3600) as u32;
    let mm = ((total_secs % 3600) / 60) as u32;
    let ss = (total_secs % 60) as u32;

    if serial < 1.0 && extra_days == 0 {
        return format!("{hh:02}:{mm:02}:{ss:02}");
    }
    if day_count == 60 {
        return "1900-02-29".to_string();
    }
    let base = if day_count < 60 {
        chrono::NaiveDate::from_ymd_opt(1899, 12, 31)
    } else {
        chrono::NaiveDate::from_ymd_opt(1899, 12, 30)
    };
    if let Some(date) = base.and_then(|b| b.checked_add_signed(chrono::Duration::days(day_count))) {
        if hh == 0 && mm == 0 && ss == 0 {
            date.format("%Y-%m-%d").to_string()
        } else {
            format!("{} {hh:02}:{mm:02}:{ss:02}", date.format("%Y-%m-%d"))
        }
    } else {
        format!("{fallback}")
    }
}

fn cell_to_string(cell: &Data) -> String {
    match cell {
        Data::Empty => String::new(),
        Data::String(s) => s.clone(),
        Data::Int(i) => i.to_string(),
        Data::Float(f) => {
            if f.fract() == 0.0 && f.abs() < 1e15 {
                format!("{}", *f as i64)
            } else {
                f.to_string()
            }
        }
        Data::Bool(b) => b.to_string(),
        Data::DateTime(dt) => excel_serial_to_string(dt.as_f64(), dt),
        Data::DateTimeIso(s) => s.clone(),
        Data::DurationIso(s) => s.clone(),
        Data::Error(e) => format!("{e:?}"),
    }
}

/// Reads all data worksheets with matching headers from an Excel / ODS workbook (.xlsx, .xlsm, .xlsb, .xls, .ods).
/// Automatically combines split worksheets (e.g. Data_1, Data_2, ...) produced for >1,048,575 row exports.
pub fn read_excel_table(path: &Path) -> Result<(Vec<String>, Vec<Vec<String>>, usize), CleanQueryError> {
    let mut workbook = open_workbook_auto(path).map_err(|e| {
        CleanQueryError::domain(
            ErrorCode::IngestReadFailed,
            "ExcelReader",
            format!("Failed opening workbook {}: {e}", path.display()),
            false,
        )
    })?;

    let sheet_names = workbook.sheet_names().to_vec();
    if sheet_names.is_empty() {
        return Ok((Vec::new(), Vec::new(), 0));
    }

    let mut base_headers: Vec<String> = Vec::new();
    let mut all_rows: Vec<Vec<String>> = Vec::new();

    for sheet_name in sheet_names {
        let range = match workbook.worksheet_range(&sheet_name) {
            Ok(r) => r,
            Err(_) => continue,
        };
        let mut iter = range.rows();
        let header_row = match iter.next() {
            Some(r) => r,
            None => continue,
        };

        let headers: Vec<String> = header_row
            .iter()
            .enumerate()
            .map(|(i, c)| {
                let s = cell_to_string(c).trim().to_string();
                if s.is_empty() {
                    format!("col_{}", i + 1)
                } else {
                    s
                }
            })
            .collect();

        if base_headers.is_empty() {
            base_headers = headers;
        } else if headers != base_headers {
            // Stop combining if another sheet has an unrelated schema (e.g. summary tab)
            continue;
        }

        let col_count = base_headers.len();
        for row in iter {
            let mut vals: Vec<String> = row.iter().map(cell_to_string).collect();
            let all_empty = vals.iter().all(|v| v.trim().is_empty());
            if all_empty {
                continue;
            }
            vals.resize(col_count, String::new());
            all_rows.push(vals);
        }
    }

    let total = all_rows.len();
    Ok((base_headers, all_rows, total))
}

/// Reads Excel workbook bytes (e.g. extracted from a .zip / .gz / .zst stream) via a temp file.
pub fn read_excel_bytes(bytes: &[u8], file_name: &str) -> Result<(Vec<String>, Vec<Vec<String>>, usize), CleanQueryError> {
    let ext = Path::new(file_name)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("xlsx");
    let tmp_path = std::env::temp_dir().join(format!(
        "cleanquery_excel_{}_{}.{}",
        std::process::id(),
        chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0),
        ext
    ));
    std::fs::write(&tmp_path, bytes).map_err(|source| CleanQueryError::Io {
        context: "writing temporary Excel buffer".to_string(),
        source,
    })?;
    let res = read_excel_table(&tmp_path);
    let _ = std::fs::remove_file(&tmp_path);
    res
}
`,

    'crates/cleanquery-formats/src/avro_io.rs': `use apache_avro::types::Value;
use apache_avro::{Reader, Schema};
use cleanquery_core::{CleanQueryError, ErrorCode};
use std::fs::File;
use std::io::{BufReader, Cursor, Read};
use std::path::Path;

fn avro_value_to_string(val: &Value) -> String {
    match val {
        Value::Null => String::new(),
        Value::Boolean(b) => b.to_string(),
        Value::Int(i) => i.to_string(),
        Value::Long(l) => l.to_string(),
        Value::Float(f) => f.to_string(),
        Value::Double(d) => d.to_string(),
        Value::String(s) => s.clone(),
        Value::Enum(_, sym) => sym.clone(),
        Value::Bytes(b) | Value::Fixed(_, b) => hex::encode(b),
        Value::Union(_, inner) => avro_value_to_string(inner),
        Value::Uuid(u) => u.to_string(),
        Value::Date(days) => {
            chrono::NaiveDate::from_ymd_opt(1970, 1, 1)
                .and_then(|epoch| epoch.checked_add_signed(chrono::Duration::days(*days as i64)))
                .map(|d| d.format("%Y-%m-%d").to_string())
                .unwrap_or_else(|| days.to_string())
        }
        Value::TimeMillis(ms) => {
            let total_ms = (*ms).max(0) as u32;
            let secs = total_ms / 1000;
            let millis = total_ms % 1000;
            chrono::NaiveTime::from_num_seconds_from_midnight_opt(secs % 86400, millis * 1_000_000)
                .map(|t| t.format("%H:%M:%S%.3f").to_string())
                .unwrap_or_else(|| format!("{ms}ms"))
        }
        Value::TimeMicros(us) => {
            let total_us = (*us).max(0) as u64;
            let secs = (total_us / 1_000_000) as u32;
            let nanos = ((total_us % 1_000_000) * 1000) as u32;
            chrono::NaiveTime::from_num_seconds_from_midnight_opt(secs % 86400, nanos)
                .map(|t| t.format("%H:%M:%S%.6f").to_string())
                .unwrap_or_else(|| format!("{us}us"))
        }
        Value::TimestampMillis(ms) | Value::LocalTimestampMillis(ms) => {
            chrono::DateTime::from_timestamp_millis(*ms)
                .map(|dt| dt.format("%Y-%m-%d %H:%M:%S%.3f").to_string())
                .unwrap_or_else(|| ms.to_string())
        }
        Value::TimestampMicros(us) | Value::LocalTimestampMicros(us) => {
            chrono::DateTime::from_timestamp_micros(*us)
                .map(|dt| dt.format("%Y-%m-%d %H:%M:%S%.6f").to_string())
                .unwrap_or_else(|| us.to_string())
        }
        Value::TimestampNanos(ns) | Value::LocalTimestampNanos(ns) => {
            let secs = ns.div_euclid(1_000_000_000);
            let nsecs = ns.rem_euclid(1_000_000_000) as u32;
            chrono::DateTime::from_timestamp(secs, nsecs)
                .map(|dt| dt.format("%Y-%m-%d %H:%M:%S%.9f").to_string())
                .unwrap_or_else(|| ns.to_string())
        }
        Value::Array(items) => {
            let rendered: Vec<String> = items.iter().map(avro_value_to_string).collect();
            format!("[{}]", rendered.join(", "))
        }
        Value::Map(map) => {
            let rendered: Vec<String> = map
                .iter()
                .map(|(k, v)| format!("{k}: {}", avro_value_to_string(v)))
                .collect();
            format!("{{{}}}", rendered.join(", "))
        }
        Value::Record(fields) => {
            let rendered: Vec<String> = fields
                .iter()
                .map(|(k, v)| format!("{k}: {}", avro_value_to_string(v)))
                .collect();
            format!("{{{}}}", rendered.join(", "))
        }
        other => format!("{other:?}"),
    }
}

fn read_avro_from_reader<R: Read>(input: R) -> Result<(Vec<String>, Vec<Vec<String>>, usize), CleanQueryError> {
    let reader = Reader::new(input).map_err(|e| {
        CleanQueryError::domain(
            ErrorCode::IngestReadFailed,
            "AvroReader",
            format!("Invalid Avro container: {e}"),
            false,
        )
    })?;

    let mut headers: Vec<String> = match reader.writer_schema() {
        Schema::Record(rec) => rec.fields.iter().map(|f| f.name.clone()).collect(),
        _ => Vec::new(),
    };

    let mut rows = Vec::new();
    for item in reader {
        let value = item.map_err(|e| {
            CleanQueryError::domain(
                ErrorCode::IngestReadFailed,
                "AvroReader",
                format!("Corrupt Avro record: {e}"),
                false,
            )
        })?;
        match value {
            Value::Record(fields) => {
                if headers.is_empty() {
                    headers = fields.iter().map(|(k, _)| k.clone()).collect();
                }
                let mut row = vec![String::new(); headers.len()];
                for (k, v) in fields {
                    if let Some(pos) = headers.iter().position(|h| h == &k) {
                        row[pos] = avro_value_to_string(&v);
                    }
                }
                rows.push(row);
            }
            other => {
                if headers.is_empty() {
                    headers.push("value".to_string());
                }
                rows.push(vec![avro_value_to_string(&other)]);
            }
        }
    }

    let total = rows.len();
    Ok((headers, rows, total))
}

/// Reads an Apache Avro Object Container File (.avro) into headers and string rows.
pub fn read_avro_table(path: &Path) -> Result<(Vec<String>, Vec<Vec<String>>, usize), CleanQueryError> {
    let file = File::open(path).map_err(|source| CleanQueryError::Io {
        context: format!("opening avro {}", path.display()),
        source,
    })?;
    read_avro_from_reader(BufReader::new(file))
}

/// Reads Apache Avro bytes (e.g. extracted from a compressed stream).
pub fn read_avro_bytes(bytes: &[u8]) -> Result<(Vec<String>, Vec<Vec<String>>, usize), CleanQueryError> {
    read_avro_from_reader(Cursor::new(bytes))
}
`,

    'crates/cleanquery-formats/src/arrow_io.rs': `use arrow_array::RecordBatch;
use arrow_cast::display::{ArrayFormatter, FormatOptions};
use arrow_ipc::reader::{FileReader, StreamReader};
use cleanquery_core::{CleanQueryError, ErrorCode};
use std::fs::File;
use std::io::Cursor;
use std::path::Path;

/// Converts a slice of Arrow RecordBatches into headers + string rows using ArrayFormatter.
pub fn batches_to_table(batches: &[RecordBatch]) -> Result<(Vec<String>, Vec<Vec<String>>, usize), CleanQueryError> {
    let first = match batches.first() {
        Some(b) => b,
        None => return Ok((Vec::new(), Vec::new(), 0)),
    };

    let schema = first.schema();
    let headers: Vec<String> = schema.fields().iter().map(|f| f.name().clone()).collect();
    let options = FormatOptions::default();
    let mut rows = Vec::new();

    for batch in batches {
        let formatters: Vec<ArrayFormatter<'_>> = batch
            .columns()
            .iter()
            .map(|col| {
                ArrayFormatter::try_new(col.as_ref(), &options).map_err(|e| {
                    CleanQueryError::domain(
                        ErrorCode::IngestReadFailed,
                        "ArrowFormatter",
                        format!("Failed creating Arrow formatter: {e}"),
                        false,
                    )
                })
            })
            .collect::<Result<_, _>>()?;

        let num_rows = batch.num_rows();
        let num_cols = batch.num_columns();
        for r in 0..num_rows {
            let mut vals = Vec::with_capacity(num_cols);
            for fmt in &formatters {
                let s = format!("{}", fmt.value(r));
                vals.push(s);
            }
            rows.push(vals);
        }
    }

    let total = rows.len();
    Ok((headers, rows, total))
}

/// Reads an Apache Arrow IPC / Feather v2 file (.arrow, .feather, .ipc).
pub fn read_arrow_ipc_table(path: &Path) -> Result<(Vec<String>, Vec<Vec<String>>, usize), CleanQueryError> {
    let file = File::open(path).map_err(|source| CleanQueryError::Io {
        context: format!("opening arrow IPC {}", path.display()),
        source,
    })?;
    if let Ok(reader) = FileReader::try_new(file, None) {
        let batches: Vec<RecordBatch> = reader
            .collect::<Result<_, _>>()
            .map_err(|e| {
                CleanQueryError::domain(
                    ErrorCode::IngestReadFailed,
                    "ArrowReader",
                    format!("Failed reading Arrow IPC file batches: {e}"),
                    false,
                )
            })?;
        return batches_to_table(&batches);
    }

    let stream_file = File::open(path).map_err(|source| CleanQueryError::Io {
        context: format!("re-opening arrow stream {}", path.display()),
        source,
    })?;
    let reader = StreamReader::try_new(stream_file, None).map_err(|e| {
        CleanQueryError::domain(
            ErrorCode::IngestReadFailed,
            "ArrowReader",
            format!("Invalid Arrow IPC / Feather file: {e}"),
            false,
        )
    })?;
    let batches: Vec<RecordBatch> = reader
        .collect::<Result<_, _>>()
        .map_err(|e| {
            CleanQueryError::domain(
                ErrorCode::IngestReadFailed,
                "ArrowReader",
                format!("Failed reading Arrow stream batches: {e}"),
                false,
            )
        })?;
    batches_to_table(&batches)
}

/// Reads Arrow IPC / Feather bytes (e.g. extracted from a compressed archive).
pub fn read_arrow_ipc_bytes(bytes: &[u8]) -> Result<(Vec<String>, Vec<Vec<String>>, usize), CleanQueryError> {
    if let Ok(reader) = FileReader::try_new(Cursor::new(bytes), None) {
        let batches: Vec<RecordBatch> = reader
            .collect::<Result<_, _>>()
            .map_err(|e| {
                CleanQueryError::domain(
                    ErrorCode::IngestReadFailed,
                    "ArrowReader",
                    format!("Failed reading Arrow IPC batches: {e}"),
                    false,
                )
            })?;
        return batches_to_table(&batches);
    }

    let reader = StreamReader::try_new(Cursor::new(bytes), None).map_err(|e| {
        CleanQueryError::domain(
            ErrorCode::IngestReadFailed,
            "ArrowReader",
            format!("Invalid Arrow IPC / Feather bytes: {e}"),
            false,
        )
    })?;
    let batches: Vec<RecordBatch> = reader
        .collect::<Result<_, _>>()
        .map_err(|e| {
            CleanQueryError::domain(
                ErrorCode::IngestReadFailed,
                "ArrowReader",
                format!("Failed reading Arrow stream batches: {e}"),
                false,
            )
        })?;
    batches_to_table(&batches)
}
`,

    'crates/cleanquery-formats/src/orc_io.rs': `use crate::arrow_io::batches_to_table;
use arrow_array::RecordBatch;
use cleanquery_core::{CleanQueryError, ErrorCode};
use orc_rust::arrow_reader::ArrowReaderBuilder;
use std::fs::File;
use std::path::Path;

/// Reads an Apache ORC file (.orc) into headers and string rows via orc-rust + Arrow 53.
pub fn read_orc_table(path: &Path) -> Result<(Vec<String>, Vec<Vec<String>>, usize), CleanQueryError> {
    let file = File::open(path).map_err(|source| CleanQueryError::Io {
        context: format!("opening ORC {}", path.display()),
        source,
    })?;
    let reader = ArrowReaderBuilder::try_new(file)
        .map_err(|e| {
            CleanQueryError::domain(
                ErrorCode::IngestReadFailed,
                "OrcReader",
                format!("Invalid ORC file: {e}"),
                false,
            )
        })?
        .build();

    let batches: Vec<RecordBatch> = reader
        .collect::<Result<_, _>>()
        .map_err(|e| {
            CleanQueryError::domain(
                ErrorCode::IngestReadFailed,
                "OrcReader",
                format!("Failed reading ORC batches: {e}"),
                false,
            )
        })?;

    batches_to_table(&batches)
}

/// Reads ORC bytes (e.g. extracted from a compressed archive) via a temp file.
pub fn read_orc_bytes(bytes: &[u8]) -> Result<(Vec<String>, Vec<Vec<String>>, usize), CleanQueryError> {
    let tmp_path = std::env::temp_dir().join(format!(
        "cleanquery_orc_{}_{}.orc",
        std::process::id(),
        chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
    ));
    std::fs::write(&tmp_path, bytes).map_err(|source| CleanQueryError::Io {
        context: "writing temporary ORC buffer".to_string(),
        source,
    })?;
    let res = read_orc_table(&tmp_path);
    let _ = std::fs::remove_file(&tmp_path);
    res
}
`,

    'crates/cleanquery-formats/src/xml_io.rs': `use cleanquery_core::{CleanQueryError, ErrorCode};
use quick_xml::events::{BytesStart, Event};
use quick_xml::reader::Reader;
use std::collections::HashMap;

fn extract_attrs(e: &BytesStart<'_>, decoder: quick_xml::encoding::Decoder, out: &mut HashMap<String, String>) {
    for attr in e.attributes().flatten() {
        let key = String::from_utf8_lossy(attr.key.local_name().as_ref()).to_string();
        let val = attr
            .decode_and_unescape_value(decoder)
            .map(|c| c.into_owned())
            .unwrap_or_else(|_| String::from_utf8_lossy(&attr.value).to_string());
        if !key.is_empty() {
            out.entry(format!("@{key}")).or_insert(val);
        }
    }
}

/// Streaming pull parser for tabular XML files.
/// Strictly verifies tag balance and rejects truncated or malformed XML before ingestion.
pub fn read_xml_table(text: &str) -> Result<(Vec<String>, Vec<Vec<String>>, usize), CleanQueryError> {
    if text.contains('\\0') {
        return Err(CleanQueryError::domain(
            ErrorCode::IngestReadFailed,
            "XmlReader",
            "E-ING-007: Unexpected binary NUL byte detected in XML document. File cannot be ingested.".to_string(),
            false,
        ));
    }
    if text.trim().is_empty() {
        return Err(CleanQueryError::domain(
            ErrorCode::IngestReadFailed,
            "XmlReader",
            "E-ING-004: Empty XML document cannot be ingested.".to_string(),
            false,
        ));
    }

    let mut reader = Reader::from_str(text);
    reader.config_mut().trim_text(true);
    reader.config_mut().check_end_names = true;

    let mut buf = Vec::new();
    let mut stack: Vec<String> = Vec::new();
    let mut saw_root = false;
    let mut headers: Vec<String> = Vec::new();
    let mut header_seen: HashMap<String, usize> = HashMap::new();
    let mut records: Vec<HashMap<String, String>> = Vec::new();
    let mut current: Option<HashMap<String, String>> = None;

    let mut push_field = |rec: &mut HashMap<String, String>, key: String, val: String| {
        if !header_seen.contains_key(&key) {
            header_seen.insert(key.clone(), headers.len());
            headers.push(key.clone());
        }
        if let Some(existing) = rec.get_mut(&key) {
            if !existing.is_empty() && !val.is_empty() {
                existing.push_str(" | ");
            }
            existing.push_str(&val);
        } else {
            rec.insert(key, val);
        }
    };

    loop {
        match reader.read_event_into(&mut buf) {
            Ok(Event::Start(e)) => {
                let tag = String::from_utf8_lossy(e.name().local_name().as_ref()).to_string();
                let depth = stack.len();
                if depth == 0 {
                    saw_root = true;
                }
                stack.push(tag.clone());
                if depth == 1 {
                    let mut rec = HashMap::new();
                    let mut attrs = HashMap::new();
                    extract_attrs(&e, reader.decoder(), &mut attrs);
                    for (k, v) in attrs {
                        push_field(&mut rec, k, v);
                    }
                    current = Some(rec);
                } else if depth >= 2 {
                    if let Some(ref mut rec) = current {
                        let prefix = stack[2..].join(".");
                        let mut attrs = HashMap::new();
                        extract_attrs(&e, reader.decoder(), &mut attrs);
                        for (k, v) in attrs {
                            push_field(rec, format!("{prefix}.{k}"), v);
                        }
                    }
                }
            }
            Ok(Event::Empty(e)) => {
                let tag = String::from_utf8_lossy(e.name().local_name().as_ref()).to_string();
                let depth = stack.len();
                if depth == 0 {
                    saw_root = true;
                }
                if depth == 1 {
                    let mut rec = HashMap::new();
                    let mut attrs = HashMap::new();
                    extract_attrs(&e, reader.decoder(), &mut attrs);
                    for (k, v) in attrs {
                        push_field(&mut rec, k, v);
                    }
                    if !rec.is_empty() {
                        records.push(rec);
                    }
                } else if depth >= 2 {
                    if let Some(ref mut rec) = current {
                        let field_name = if depth == 2 {
                            tag
                        } else {
                            format!("{}.{tag}", stack[2..].join("."))
                        };
                        let mut attrs = HashMap::new();
                        extract_attrs(&e, reader.decoder(), &mut attrs);
                        if attrs.is_empty() {
                            push_field(rec, field_name, String::new());
                        } else {
                            for (k, v) in attrs {
                                push_field(rec, format!("{field_name}.{k}"), v);
                            }
                        }
                    }
                }
            }
            Ok(Event::Text(e)) => {
                if let Some(ref mut rec) = current {
                    let decoded = e
                        .unescape()
                        .map(|c| c.into_owned())
                        .unwrap_or_else(|_| String::from_utf8_lossy(e.as_ref()).to_string());
                    let trimmed = decoded.trim().to_string();
                    if !trimmed.is_empty() {
                        let key = if stack.len() >= 3 {
                            stack[2..].join(".")
                        } else {
                            "value".to_string()
                        };
                        push_field(rec, key, trimmed);
                    }
                }
            }
            Ok(Event::CData(e)) => {
                if let Some(ref mut rec) = current {
                    let text_val = String::from_utf8_lossy(e.as_ref()).trim().to_string();
                    if !text_val.is_empty() {
                        let key = if stack.len() >= 3 {
                            stack[2..].join(".")
                        } else {
                            "value".to_string()
                        };
                        push_field(rec, key, text_val);
                    }
                }
            }
            Ok(Event::End(e)) => {
                let end_tag = String::from_utf8_lossy(e.name().local_name().as_ref()).to_string();
                let popped = stack.pop().ok_or_else(|| {
                    CleanQueryError::domain(
                        ErrorCode::IngestReadFailed,
                        "XmlReader",
                        format!("E-ING-006: Unexpected closing XML tag </{end_tag}> at byte {}.", reader.error_position()),
                        false,
                    )
                })?;
                if popped != end_tag {
                    return Err(CleanQueryError::domain(
                        ErrorCode::IngestReadFailed,
                        "XmlReader",
                        format!("E-ING-006: Mismatched closing XML tag </{end_tag}> (expected </{popped}>)."),
                        false,
                    ));
                }
                let depth = stack.len();
                if depth == 1 {
                    if let Some(rec) = current.take() {
                        if !rec.is_empty() {
                            records.push(rec);
                        }
                    }
                }
            }
            Ok(Event::Eof) => break,
            Err(e) => {
                return Err(CleanQueryError::domain(
                    ErrorCode::IngestReadFailed,
                    "XmlReader",
                    format!("E-ING-006: XML parse error at byte {}: {e}", reader.error_position()),
                    false,
                ));
            }
            _ => {}
        }
        buf.clear();
    }

    if !saw_root {
        return Err(CleanQueryError::domain(
            ErrorCode::IngestReadFailed,
            "XmlReader",
            "E-ING-006: XML document is missing a valid root element. File cannot be ingested.".to_string(),
            false,
        ));
    }
    if !stack.is_empty() || current.is_some() {
        return Err(CleanQueryError::domain(
            ErrorCode::IngestReadFailed,
            "XmlReader",
            format!(
                "E-ING-006: Truncated or unclosed XML element(s) at end of file: <{}>. File integrity check failed — cannot be ingested.",
                stack.join("> -> <")
            ),
            false,
        ));
    }
    if headers.is_empty() || records.is_empty() {
        return Err(CleanQueryError::domain(
            ErrorCode::IngestReadFailed,
            "XmlReader",
            "E-ING-004: XML document contains zero readable record elements. File cannot be ingested.".to_string(),
            false,
        ));
    }

    let rows: Vec<Vec<String>> = records
        .into_iter()
        .map(|rec| {
            headers
                .iter()
                .map(|h| rec.get(h).cloned().unwrap_or_default())
                .collect()
        })
        .collect();

    Ok((headers, rows, 0))
}
`,

    'crates/cleanquery-formats/src/sqlite_io.rs': `use cleanquery_core::{CleanQueryError, ErrorCode};
use rusqlite::types::ValueRef;
use rusqlite::{Connection, OpenFlags};
use std::path::Path;

fn sqlite_val_to_string(v: ValueRef<'_>) -> String {
    match v {
        ValueRef::Null => String::new(),
        ValueRef::Integer(i) => i.to_string(),
        ValueRef::Real(f) => f.to_string(),
        ValueRef::Text(bytes) => String::from_utf8_lossy(bytes).to_string(),
        ValueRef::Blob(bytes) => format!("0x{}", hex::encode(&bytes[..bytes.len().min(32)])),
    }
}

/// Opens a SQLite database in strict read-only mode and reads the first user table/view.
pub fn read_sqlite_table(path: &Path) -> Result<(Vec<String>, Vec<Vec<String>>, usize, String), CleanQueryError> {
    let conn = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(|e| {
        CleanQueryError::domain(
            ErrorCode::IngestReadFailed,
            "SqliteReader",
            format!("Failed opening SQLite database {}: {e}", path.display()),
            false,
        )
    })?;

    let table_name: String = conn
        .query_row(
            "SELECT name FROM sqlite_master WHERE type IN ('table','view') AND name NOT LIKE 'sqlite_%' ORDER BY CASE type WHEN 'table' THEN 0 ELSE 1 END, name LIMIT 1",
            [],
            |row| row.get(0),
        )
        .map_err(|e| {
            CleanQueryError::domain(
                ErrorCode::IngestReadFailed,
                "SqliteReader",
                format!("No readable tables found in SQLite DB: {e}"),
                false,
            )
        })?;

    let quoted = format!("\\"{}\\"", table_name.replace('"', "\\"\\""));
    let sql = format!("SELECT * FROM {quoted}");
    let mut stmt = conn.prepare(&sql).map_err(|e| {
        CleanQueryError::domain(
            ErrorCode::IngestReadFailed,
            "SqliteReader",
            format!("Failed querying table {table_name}: {e}"),
            false,
        )
    })?;

    let headers: Vec<String> = stmt.column_names().into_iter().map(|s| s.to_string()).collect();
    let col_count = headers.len();

    let mut rows_iter = stmt.query([]).map_err(|e| {
        CleanQueryError::domain(
            ErrorCode::IngestReadFailed,
            "SqliteReader",
            format!("Failed executing SQLite query: {e}"),
            false,
        )
    })?;

    let mut rows = Vec::new();
    while let Some(row) = rows_iter.next().map_err(|e| {
        CleanQueryError::domain(
            ErrorCode::IngestReadFailed,
            "SqliteReader",
            format!("Failed fetching SQLite row: {e}"),
            false,
        )
    })? {
        let mut vals = Vec::with_capacity(col_count);
        for i in 0..col_count {
            let v = row.get_ref(i).map_err(|e| {
                CleanQueryError::domain(
                    ErrorCode::IngestReadFailed,
                    "SqliteReader",
                    format!("Failed reading SQLite column {i}: {e}"),
                    false,
                )
            })?;
            vals.push(sqlite_val_to_string(v));
        }
        rows.push(vals);
    }

    let total = rows.len();
    Ok((headers, rows, total, table_name))
}
`,

    'crates/cleanquery-formats/src/compression_io.rs': `use bzip2_rs::DecoderReader;
use cleanquery_core::{CleanQueryError, ErrorCode};
use ruzstd::StreamingDecoder;
use std::fs::File;
use std::io::{BufReader, Read};
use std::path::Path;
use zip::ZipArchive;

/// Decompresses a Zstandard (.zst) file into memory using pure-Rust ruzstd.
pub fn decompress_zstd(path: &Path) -> Result<(String, Vec<u8>), CleanQueryError> {
    let file = File::open(path).map_err(|source| CleanQueryError::Io {
        context: format!("opening zstd {}", path.display()),
        source,
    })?;
    let mut buf_reader = BufReader::new(file);
    let mut decoder = StreamingDecoder::new(&mut buf_reader).map_err(|e| {
        CleanQueryError::domain(
            ErrorCode::IngestReadFailed,
            "ZstdReader",
            format!("Invalid Zstd stream: {e}"),
            false,
        )
    })?;
    let mut out = Vec::new();
    decoder.read_to_end(&mut out).map_err(|source| CleanQueryError::Io {
        context: format!("decompressing zstd {}", path.display()),
        source,
    })?;
    let inner_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("data.csv")
        .trim_end_matches(".zst")
        .trim_end_matches(".ZST")
        .to_string();
    Ok((inner_name, out))
}

/// Decompresses a BZip2 (.bz2) file into memory using pure-Rust bzip2-rs.
pub fn decompress_bzip2(path: &Path) -> Result<(String, Vec<u8>), CleanQueryError> {
    let file = File::open(path).map_err(|source| CleanQueryError::Io {
        context: format!("opening bzip2 {}", path.display()),
        source,
    })?;
    let mut decoder = DecoderReader::new(BufReader::new(file));
    let mut out = Vec::new();
    decoder.read_to_end(&mut out).map_err(|source| CleanQueryError::Io {
        context: format!("decompressing bzip2 {}", path.display()),
        source,
    })?;
    let inner_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("data.csv")
        .trim_end_matches(".bz2")
        .trim_end_matches(".BZ2")
        .to_string();
    Ok((inner_name, out))
}

/// Extracts the first non-directory data file from a .zip archive.
pub fn extract_first_zip_entry(path: &Path) -> Result<(String, Vec<u8>), CleanQueryError> {
    let file = File::open(path).map_err(|source| CleanQueryError::Io {
        context: format!("opening zip {}", path.display()),
        source,
    })?;
    let mut archive = ZipArchive::new(file).map_err(|e| {
        CleanQueryError::domain(
            ErrorCode::IngestReadFailed,
            "ZipReader",
            format!("Invalid ZIP archive: {e}"),
            false,
        )
    })?;

    for idx in 0..archive.len() {
        let mut entry = archive.by_index(idx).map_err(|e| {
            CleanQueryError::domain(
                ErrorCode::IngestReadFailed,
                "ZipReader",
                format!("Failed reading ZIP entry #{idx}: {e}"),
                false,
            )
        })?;
        let name = entry.name().to_string();
        if entry.is_dir() || name.starts_with("__MACOSX/") || name.ends_with(".DS_Store") {
            continue;
        }
        let mut out = Vec::new();
        entry.read_to_end(&mut out).map_err(|source| CleanQueryError::Io {
            context: format!("extracting ZIP entry {name}"),
            source,
        })?;
        return Ok((name, out));
    }

    Err(CleanQueryError::domain(
        ErrorCode::IngestReadFailed,
        "ZipReader",
        "ZIP archive contains no readable data files.".to_string(),
        false,
    ))
}
`,

    'crates/cleanquery-formats/src/structured_io.rs': `use cleanquery_core::{CleanQueryError, ErrorCode};
use serde_json::Value;
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};

fn json_val_to_cell(v: &Value) -> String {
    match v {
        Value::Null => String::new(),
        Value::String(s) => s.clone(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => n.to_string(),
        other => other.to_string(),
    }
}

/// Parses a standard JSON document: array of objects, wrapper object containing an array of objects,
/// or a single JSON object.
pub fn read_json_table(text: &str) -> Result<(Vec<String>, Vec<Vec<String>>, usize), CleanQueryError> {
    if text.contains('\\0') {
        return Err(CleanQueryError::domain(
            ErrorCode::IngestReadFailed,
            "JsonReader",
            "E-ING-007: Unexpected binary NUL byte detected in JSON document.".to_string(),
            false,
        ));
    }
    let parsed: Value = serde_json::from_str(text).map_err(|e| {
        CleanQueryError::domain(
            ErrorCode::IngestReadFailed,
            "JsonReader",
            format!("E-ING-006: Invalid or truncated JSON document: {e}"),
            false,
        )
    })?;

    let items: Vec<&Value> = match &parsed {
        Value::Array(arr) => arr.iter().collect(),
        Value::Object(map) => {
            if let Some(arr) = map.values().find_map(|v| v.as_array().filter(|a| !a.is_empty() && a[0].is_object())) {
                arr.iter().collect()
            } else {
                vec![&parsed]
            }
        }
        _ => {
            return Err(CleanQueryError::domain(
                ErrorCode::IngestReadFailed,
                "JsonReader",
                "E-ING-006: Expected JSON array of objects or record object.".to_string(),
                false,
            ));
        }
    };

    if items.is_empty() {
        return Err(CleanQueryError::domain(
            ErrorCode::IngestReadFailed,
            "JsonReader",
            "E-ING-004: JSON document contains zero records.".to_string(),
            false,
        ));
    }

    let mut headers: Vec<String> = Vec::new();
    let mut header_set: HashSet<String> = HashSet::new();
    let mut records: Vec<HashMap<String, String>> = Vec::new();

    for (idx, item) in items.into_iter().enumerate() {
        match item {
            Value::Object(obj) => {
                let mut map = HashMap::new();
                for (k, v) in obj {
                    if header_set.insert(k.clone()) {
                        headers.push(k.clone());
                    }
                    map.insert(k.clone(), json_val_to_cell(v));
                }
                records.push(map);
            }
            _ => {
                return Err(CleanQueryError::domain(
                    ErrorCode::IngestReadFailed,
                    "JsonReader",
                    format!("E-ING-006: JSON element #{} is not an object.", idx + 1),
                    false,
                ));
            }
        }
    }

    let rows = records
        .into_iter()
        .map(|rec| headers.iter().map(|h| rec.get(h).cloned().unwrap_or_default()).collect())
        .collect();
    Ok((headers, rows, 0))
}

/// Parses fixed-width / whitespace-aligned flat files (.dat, .fwf, .txt) using header offsets or strict tab/double-space columns.
pub fn read_fixed_width_table(text: &str) -> Result<(Vec<String>, Vec<Vec<String>>, usize), CleanQueryError> {
    if text.contains('\\0') {
        return Err(CleanQueryError::domain(
            ErrorCode::IngestReadFailed,
            "FixedWidthReader",
            "E-ING-007: Unexpected binary NUL byte detected in fixed-width file.".to_string(),
            false,
        ));
    }
    let lines: Vec<&str> = text
        .lines()
        .filter(|l| !l.trim().is_empty())
        .collect();
    if lines.is_empty() {
        return Err(CleanQueryError::domain(
            ErrorCode::IngestReadFailed,
            "FixedWidthReader",
            "E-ING-004: File contains zero readable lines.".to_string(),
            false,
        ));
    }

    // Derive char column start offsets from header alignment
    let header_chars: Vec<char> = lines[0].chars().collect();
    let mut starts: Vec<usize> = Vec::new();
    let mut header_cols: Vec<String> = Vec::new();
    let mut i = 0usize;
    while i < header_chars.len() {
        while i < header_chars.len() && header_chars[i] == ' ' {
            i += 1;
        }
        if i >= header_chars.len() {
            break;
        }
        let col_start = i;
        while i < header_chars.len() {
            if header_chars[i] == ' ' && i + 1 < header_chars.len() && header_chars[i + 1] == ' ' {
                break;
            }
            if header_chars[i] == '\\t' {
                break;
            }
            i += 1;
        }
        let token: String = header_chars[col_start..i].iter().collect::<String>().trim().to_string();
        if !token.is_empty() {
            starts.push(col_start);
            header_cols.push(token);
        }
    }

    if header_cols.len() <= 1 {
        return Err(CleanQueryError::domain(
            ErrorCode::IngestReadFailed,
            "FixedWidthReader",
            "E-ING-004: Fixed-width header row could not resolve distinct columns.".to_string(),
            false,
        ));
    }

    let last_col_start = *starts.last().unwrap_or(&0);
    let mut rows = Vec::with_capacity(lines.len().saturating_sub(1));
    for (idx, line) in lines.iter().skip(1).enumerate() {
        let row_chars: Vec<char> = line.chars().collect();
        if row_chars.len() < last_col_start {
            return Err(CleanQueryError::domain(
                ErrorCode::IngestReadFailed,
                "FixedWidthReader",
                format!(
                    "E-ING-005: Fixed-width row {} is truncated ({} chars < expected column offset {}).",
                    idx + 2,
                    row_chars.len(),
                    last_col_start
                ),
                false,
            ));
        }
        let mut cols = Vec::with_capacity(starts.len());
        for c in 0..starts.len() {
            let s = starts[c];
            let e = if c + 1 < starts.len() { starts[c + 1] } else { row_chars.len() };
            let slice: String = if s < row_chars.len() {
                row_chars[s..e.min(row_chars.len())].iter().collect()
            } else {
                String::new()
            };
            cols.push(slice.trim().to_string());
        }
        rows.push(cols);
    }

    Ok((header_cols, rows, 0))
}

/// Resolves active Parquet files from a Delta Lake table directory or _delta_log JSON commit file.
pub fn collect_delta_parquet_files(path: &Path) -> Result<Vec<PathBuf>, CleanQueryError> {
    let table_root = if path.is_dir() && path.join("_delta_log").is_dir() {
        path.to_path_buf()
    } else if path.is_dir() && path.file_name().and_then(|s| s.to_str()) == Some("_delta_log") {
        path.parent().unwrap_or(path).to_path_buf()
    } else if path.is_file() {
        let parent = path.parent().unwrap_or(path);
        if parent.file_name().and_then(|s| s.to_str()) == Some("_delta_log") {
            parent.parent().unwrap_or(parent).to_path_buf()
        } else {
            parent.to_path_buf()
        }
    } else {
        return Err(CleanQueryError::domain(
            ErrorCode::IngestReadFailed,
            "DeltaReader",
            format!("Path is not a valid Delta Lake table: {}", path.display()),
            false,
        ));
    };

    let log_dir = table_root.join("_delta_log");
    let mut active_files: Vec<String> = Vec::new();
    let mut active_set: HashSet<String> = HashSet::new();

    if log_dir.is_dir() {
        let mut logs: Vec<PathBuf> = std::fs::read_dir(&log_dir)
            .map_err(|source| CleanQueryError::Io {
                context: format!("listing {}", log_dir.display()),
                source,
            })?
            .flatten()
            .map(|e| e.path())
            .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("json"))
            .collect();
        logs.sort();

        for log_file in logs {
            let content = std::fs::read_to_string(&log_file).unwrap_or_default();
            for line in content.lines() {
                if let Ok(val) = serde_json::from_str::<Value>(line) {
                    if let Some(add_path) = val.get("add").and_then(|a| a.get("path")).and_then(|p| p.as_str()) {
                        if active_set.insert(add_path.to_string()) {
                            active_files.push(add_path.to_string());
                        }
                    }
                    if let Some(rem_path) = val.get("remove").and_then(|r| r.get("path")).and_then(|p| p.as_str()) {
                        active_set.remove(rem_path);
                        active_files.retain(|f| f != rem_path);
                    }
                }
            }
        }
    }

    let resolved: Vec<PathBuf> = active_files
        .into_iter()
        .map(|rel| table_root.join(rel))
        .filter(|p| p.is_file())
        .collect();

    Ok(resolved)
}

/// Resolves data Parquet files referenced by an Apache Iceberg metadata JSON / .iceberg file.
pub fn collect_iceberg_parquet_files(path: &Path) -> Result<Vec<PathBuf>, CleanQueryError> {
    let table_root = path
        .parent()
        .and_then(|p| if p.file_name().and_then(|s| s.to_str()) == Some("metadata") { p.parent() } else { Some(p) })
        .unwrap_or_else(|| Path::new("."));

    let mut files = Vec::new();
    let data_dir = table_root.join("data");
    if data_dir.is_dir() {
        for entry in std::fs::read_dir(&data_dir).into_iter().flatten().flatten() {
            let p = entry.path();
            if p.is_file() {
                let ext = p.extension().and_then(|s| s.to_str()).unwrap_or("").to_lowercase();
                if ext == "parquet" || ext == "pq" {
                    files.push(p);
                }
            }
        }
    }
    files.sort();
    Ok(files)
}
`,
  };
}
