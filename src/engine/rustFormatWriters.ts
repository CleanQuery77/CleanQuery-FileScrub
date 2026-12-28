export function getFormatWritersRustFile(): Record<string, string> {
  return {
    'crates/cleanquery-formats/src/writers.rs': `use cleanquery_core::{CleanQueryError, ErrorCode};
use flate2::write::GzEncoder;
use flate2::Compression;
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::{BufReader, BufWriter, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;

fn stream_sha256_path(path: &Path) -> Result<(String, u64), CleanQueryError> {
    let f = File::open(path).map_err(|source| CleanQueryError::Io {
        context: format!("hashing output {}", path.display()),
        source,
    })?;
    let mut reader = BufReader::with_capacity(1024 * 1024, f);
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 64 * 1024];
    let mut total = 0u64;
    loop {
        let n = reader.read(&mut buf).map_err(|source| CleanQueryError::Io {
            context: format!("reading bytes for SHA-256 {}", path.display()),
            source,
        })?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        total += n as u64;
    }
    Ok((hex::encode(hasher.finalize()), total))
}

#[cfg(any(feature = "parquet-io", feature = "arrow-io", feature = "orc-io"))]
fn adaptive_arrow_batch_rows(col_count: usize) -> usize {
    (2_500_000 / col_count.max(1)).clamp(2_000, 50_000)
}

/// Passes all written bytes directly to disk while updating SHA-256 incrementally (O(1) memory).
pub struct HashingWriter<W: Write> {
    inner: W,
    hasher: Sha256,
    bytes_written: u64,
    counter: Option<Arc<AtomicU64>>,
}

impl<W: Write> HashingWriter<W> {
    pub fn new(inner: W) -> Self {
        Self {
            inner,
            hasher: Sha256::new(),
            bytes_written: 0,
            counter: None,
        }
    }

    pub fn with_counter(inner: W, counter: Arc<AtomicU64>) -> Self {
        Self {
            inner,
            hasher: Sha256::new(),
            bytes_written: 0,
            counter: Some(counter),
        }
    }

    pub fn bytes_written(&self) -> u64 {
        self.bytes_written
    }

    pub fn finish(self) -> (W, String, u64) {
        let digest = hex::encode(self.hasher.finalize());
        (self.inner, digest, self.bytes_written)
    }
}

impl<W: Write> Write for HashingWriter<W> {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        let n = self.inner.write(buf)?;
        self.hasher.update(&buf[..n]);
        self.bytes_written += n as u64;
        if let Some(c) = &self.counter {
            c.store(self.bytes_written, Ordering::Relaxed);
        }
        Ok(n)
    }

    fn flush(&mut self) -> std::io::Result<()> {
        self.inner.flush()
    }
}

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

/// Streams cleaned rows directly to a sibling .tmp file via a 1 MB buffered HashingWriter,
/// syncs to disk, verifies incremental SHA-256 without holding the file in RAM, and atomically renames.
/// Returns (final_sha256, total_bytes_written).
pub fn stream_write_text_like_file<F>(
    dest: &Path,
    format: &str,
    headers: &[String],
    rows: &[Vec<String>],
    cancel_flag: &AtomicBool,
    mut on_progress: F,
) -> Result<(String, u64), CleanQueryError>
where
    F: FnMut(usize, u64),
{
    if let Some(parent) = dest.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|source| CleanQueryError::Io {
                context: format!("creating dir {}", parent.display()),
                source,
            })?;
        }
    }
    let tmp = dest.with_extension(format!(
        "{}.tmp",
        dest.extension().and_then(|e| e.to_str()).unwrap_or("out")
    ));
    let total = rows.len();
    let chunk_step = (total / 40).clamp(500, 10_000);

    let file = File::create(&tmp).map_err(|source| CleanQueryError::Io {
        context: format!("creating streaming temp file {}", tmp.display()),
        source,
    })?;
    let mut bw = BufWriter::with_capacity(1024 * 1024, HashingWriter::new(file));

    let check_cancel = |bw: BufWriter<HashingWriter<File>>| -> Result<BufWriter<HashingWriter<File>>, CleanQueryError> {
        if cancel_flag.load(Ordering::Relaxed) {
            drop(bw);
            let _ = fs::remove_file(&tmp);
            return Err(CleanQueryError::domain(
                ErrorCode::ExportWriteFailed,
                "StreamingWriter",
                "Export cancelled by operator.".to_string(),
                false,
            ));
        }
        Ok(bw)
    };

    match format {
        "json" => {
            bw.write_all(if total > 0 { b"[\\n" } else { b"[]\\n" }).map_err(|source| CleanQueryError::Io { context: "writing json header".to_string(), source })?;
            for (idx, row) in rows.iter().enumerate() {
                if idx % chunk_step == 0 {
                    bw = check_cancel(bw)?;
                    on_progress(idx, bw.get_ref().bytes_written());
                }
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
                let line = serde_json::to_string(&map).unwrap_or_else(|_| "{}".to_string());
                let suffix = if idx + 1 < total { ",\\n" } else { "\\n" };
                write!(bw, "  {line}{suffix}").map_err(|source| CleanQueryError::Io { context: "writing json row".to_string(), source })?;
            }
            if total > 0 {
                bw.write_all(b"]\\n").map_err(|source| CleanQueryError::Io { context: "writing json footer".to_string(), source })?;
            }
        }
        "jsonl" => {
            for (idx, row) in rows.iter().enumerate() {
                if idx % chunk_step == 0 {
                    bw = check_cancel(bw)?;
                    on_progress(idx, bw.get_ref().bytes_written());
                }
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
                let line = serde_json::to_string(&map).unwrap_or_else(|_| "{}".to_string());
                writeln!(bw, "{line}").map_err(|source| CleanQueryError::Io { context: "writing jsonl row".to_string(), source })?;
            }
        }
        "xml" => {
            let tags: Vec<String> = headers.iter().enumerate().map(|(i, h)| sanitize_xml_tag(h, i)).collect();
            bw.write_all(b"<?xml version=\\"1.0\\" encoding=\\"UTF-8\\"?>\\n<records>\\n").map_err(|source| CleanQueryError::Io { context: "writing xml header".to_string(), source })?;
            for (idx, row) in rows.iter().enumerate() {
                if idx % chunk_step == 0 {
                    bw = check_cancel(bw)?;
                    on_progress(idx, bw.get_ref().bytes_written());
                }
                bw.write_all(b"  <record>\\n").map_err(|source| CleanQueryError::Io { context: "writing xml record".to_string(), source })?;
                for (i, tag) in tags.iter().enumerate() {
                    let val = row.get(i).map(|s| s.as_str()).unwrap_or("");
                    writeln!(bw, "    <{tag}>{}</{tag}>", xml_escape(val)).map_err(|source| CleanQueryError::Io { context: "writing xml cell".to_string(), source })?;
                }
                bw.write_all(b"  </record>\\n").map_err(|source| CleanQueryError::Io { context: "writing xml record end".to_string(), source })?;
            }
            bw.write_all(b"</records>\\n").map_err(|source| CleanQueryError::Io { context: "writing xml footer".to_string(), source })?;
        }
        "fwf" => {
            let mut widths: Vec<usize> = headers.iter().map(|h| h.chars().count().max(4)).collect();
            for (idx, row) in rows.iter().enumerate() {
                if idx % chunk_step == 0 {
                    bw = check_cancel(bw)?;
                }
                for (i, w) in widths.iter_mut().enumerate() {
                    let len = row.get(i).map(|s| s.chars().count()).unwrap_or(0);
                    if len > *w { *w = len; }
                }
            }
            for w in &mut widths { *w += 2; }
            for (i, h) in headers.iter().enumerate() {
                let pad = widths[i].saturating_sub(h.chars().count());
                write!(bw, "{h}{}", " ".repeat(pad)).map_err(|source| CleanQueryError::Io { context: "writing fwf header".to_string(), source })?;
            }
            bw.write_all(b"\\n").map_err(|source| CleanQueryError::Io { context: "writing fwf newline".to_string(), source })?;
            for (idx, row) in rows.iter().enumerate() {
                if idx % chunk_step == 0 {
                    bw = check_cancel(bw)?;
                    on_progress(idx, bw.get_ref().bytes_written());
                }
                for (i, w) in widths.iter().enumerate() {
                    let val = row.get(i).map(|s| s.replace(['\\r', '\\n'], " ")).unwrap_or_default();
                    let pad = w.saturating_sub(val.chars().count());
                    write!(bw, "{val}{}", " ".repeat(pad)).map_err(|source| CleanQueryError::Io { context: "writing fwf cell".to_string(), source })?;
                }
                bw.write_all(b"\\n").map_err(|source| CleanQueryError::Io { context: "writing fwf row end".to_string(), source })?;
            }
        }
        "csv.gz" => {
            let enc = GzEncoder::new(bw, Compression::default());
            let mut wtr = csv::Writer::from_writer(enc);
            wtr.write_record(headers).map_err(|e| CleanQueryError::domain(ErrorCode::ExportWriteFailed, "CsvGzWriter", format!("Header error: {e}"), false))?;
            for (idx, row) in rows.iter().enumerate() {
                if idx % chunk_step == 0 {
                    if cancel_flag.load(Ordering::Relaxed) {
                        drop(wtr);
                        let _ = fs::remove_file(&tmp);
                        return Err(CleanQueryError::domain(ErrorCode::ExportWriteFailed, "CsvGzWriter", "Export cancelled by operator.".to_string(), false));
                    }
                    on_progress(idx, wtr.get_ref().get_ref().get_ref().bytes_written());
                }
                wtr.write_record(row).map_err(|e| CleanQueryError::domain(ErrorCode::ExportWriteFailed, "CsvGzWriter", format!("Row error: {e}"), false))?;
            }
            let enc = wtr.into_inner().map_err(|e| CleanQueryError::domain(ErrorCode::ExportWriteFailed, "CsvGzWriter", format!("Flush error: {e}"), false))?;
            bw = enc.finish().map_err(|source| CleanQueryError::Io { context: "finalizing csv.gz".to_string(), source })?;
        }
        "csv.zst" => {
            // Stream CSV chunks into RFC 8878 multi-block Zstd stream (Window_Descriptor=0x40 = 512KB)
            bw.write_all(&[0x28, 0xB5, 0x2F, 0xFD, 0x00, 0x40]).map_err(|source| CleanQueryError::Io { context: "writing zstd frame header".to_string(), source })?;
            let mut csv_chunk = Vec::with_capacity(128 * 1024);
            {
                let mut hdr_wtr = csv::Writer::from_writer(&mut csv_chunk);
                hdr_wtr.write_record(headers).map_err(|e| CleanQueryError::domain(ErrorCode::ExportWriteFailed, "CsvZstWriter", format!("Header error: {e}"), false))?;
                let _ = hdr_wtr.flush();
            }
            let flush_zstd_blocks = |bw: &mut BufWriter<HashingWriter<File>>, buf: &mut Vec<u8>, is_final: bool| -> Result<(), CleanQueryError> {
                const MAX_BLOCK: usize = 120 * 1024;
                let mut offset = 0usize;
                while offset < buf.len() {
                    let end = (offset + MAX_BLOCK).min(buf.len());
                    let chunk = &buf[offset..end];
                    let last_bit: u32 = if is_final && end >= buf.len() { 1 } else { 0 };
                    let hdr = last_bit | ((chunk.len() as u32) << 3);
                    bw.write_all(&[(hdr & 0xFF) as u8, ((hdr >> 8) & 0xFF) as u8, ((hdr >> 16) & 0xFF) as u8])
                        .map_err(|source| CleanQueryError::Io { context: "writing zstd block header".to_string(), source })?;
                    bw.write_all(chunk).map_err(|source| CleanQueryError::Io { context: "writing zstd block".to_string(), source })?;
                    offset = end;
                }
                if is_final && buf.is_empty() {
                    bw.write_all(&[0x01, 0x00, 0x00]).map_err(|source| CleanQueryError::Io { context: "writing zstd final block".to_string(), source })?;
                }
                buf.clear();
                Ok(())
            };
            for (idx, row) in rows.iter().enumerate() {
                if idx % chunk_step == 0 {
                    bw = check_cancel(bw)?;
                    on_progress(idx, bw.get_ref().bytes_written());
                }
                {
                    let mut row_wtr = csv::WriterBuilder::new().has_headers(false).from_writer(&mut csv_chunk);
                    row_wtr.write_record(row).map_err(|e| CleanQueryError::domain(ErrorCode::ExportWriteFailed, "CsvZstWriter", format!("Row error: {e}"), false))?;
                    let _ = row_wtr.flush();
                }
                if csv_chunk.len() >= 100 * 1024 {
                    flush_zstd_blocks(&mut bw, &mut csv_chunk, false)?;
                }
            }
            flush_zstd_blocks(&mut bw, &mut csv_chunk, true)?;
        }
        _ => {
            // Default & CSV: stream directly through csv::Writer -> BufWriter -> HashingWriter -> .tmp
            let mut wtr = csv::Writer::from_writer(bw);
            wtr.write_record(headers).map_err(|e| CleanQueryError::domain(ErrorCode::ExportWriteFailed, "CsvWriter", format!("Header write failed: {e}"), false))?;
            for (idx, row) in rows.iter().enumerate() {
                if idx % chunk_step == 0 {
                    if cancel_flag.load(Ordering::Relaxed) {
                        drop(wtr);
                        let _ = fs::remove_file(&tmp);
                        return Err(CleanQueryError::domain(ErrorCode::ExportWriteFailed, "CsvWriter", "Export cancelled by operator.".to_string(), false));
                    }
                    on_progress(idx, wtr.get_ref().get_ref().bytes_written());
                }
                wtr.write_record(row).map_err(|e| CleanQueryError::domain(ErrorCode::ExportWriteFailed, "CsvWriter", format!("Row write failed: {e}"), false))?;
            }
            bw = wtr.into_inner().map_err(|e| CleanQueryError::domain(ErrorCode::ExportWriteFailed, "CsvWriter", format!("Flush failed: {e}"), false))?;
        }
    }

    let hw = bw.into_inner().map_err(|e| {
        CleanQueryError::domain(ErrorCode::ExportWriteFailed, "StreamingWriter", format!("BufWriter flush failed: {e}"), false)
    })?;
    let (file, sha256, bytes_written) = hw.finish();
    file.sync_all().map_err(|source| CleanQueryError::Io {
        context: format!("syncing temp file {}", tmp.display()),
        source,
    })?;
    drop(file);

    if dest.exists() {
        let _ = fs::remove_file(dest);
    }
    fs::rename(&tmp, dest).map_err(|source| CleanQueryError::Io {
        context: format!("renaming {} -> {}", tmp.display(), dest.display()),
        source,
    })?;
    on_progress(total, bytes_written);
    Ok((sha256, bytes_written))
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

#[cfg(feature = "parquet-io")]
pub fn stream_write_parquet_file<F>(
    dest: &Path,
    headers: &[String],
    rows: &[Vec<String>],
    cancel_flag: &AtomicBool,
    mut on_progress: F,
) -> Result<(String, u64), CleanQueryError>
where
    F: FnMut(usize, u64),
{
    use parquet::arrow::ArrowWriter;

    if let Some(parent) = dest.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|source| CleanQueryError::Io {
                context: format!("creating dir {}", parent.display()),
                source,
            })?;
        }
    }
    let tmp = dest.with_extension("parquet.tmp");
    let file = File::create(&tmp).map_err(|source| CleanQueryError::Io {
        context: format!("creating parquet temp file {}", tmp.display()),
        source,
    })?;
    let byte_counter = Arc::new(AtomicU64::new(0));
    let hw = HashingWriter::with_counter(file, byte_counter.clone());
    let empty_batch = build_arrow_batch(headers, &[])?;
    let mut writer = ArrowWriter::try_new(hw, empty_batch.schema(), None).map_err(|e| {
        CleanQueryError::domain(ErrorCode::ExportWriteFailed, "ParquetWriter", format!("Init failed: {e}"), false)
    })?;

    let total = rows.len();
    let row_group = adaptive_arrow_batch_rows(headers.len());
    for (ci, chunk) in rows.chunks(row_group).enumerate() {
        if cancel_flag.load(Ordering::Relaxed) {
            drop(writer);
            let _ = fs::remove_file(&tmp);
            return Err(CleanQueryError::domain(ErrorCode::ExportWriteFailed, "ParquetWriter", "Export cancelled by operator.".to_string(), false));
        }
        let batch = build_arrow_batch(headers, chunk)?;
        writer.write(&batch).map_err(|e| {
            CleanQueryError::domain(ErrorCode::ExportWriteFailed, "ParquetWriter", format!("Write failed: {e}"), false)
        })?;
        on_progress(((ci + 1) * row_group).min(total), byte_counter.load(Ordering::Relaxed));
    }

    let hw = writer.into_inner().map_err(|e| {
        CleanQueryError::domain(ErrorCode::ExportWriteFailed, "ParquetWriter", format!("Close failed: {e}"), false)
    })?;
    let (file, sha256, bytes_written) = hw.finish();
    file.sync_all().map_err(|source| CleanQueryError::Io { context: "syncing parquet temp file".to_string(), source })?;
    drop(file);
    if dest.exists() { let _ = fs::remove_file(dest); }
    fs::rename(&tmp, dest).map_err(|source| CleanQueryError::Io { context: "renaming parquet output".to_string(), source })?;
    on_progress(total, bytes_written);
    Ok((sha256, bytes_written))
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

#[cfg(feature = "arrow-io")]
pub fn stream_write_arrow_ipc_file<F>(
    dest: &Path,
    headers: &[String],
    rows: &[Vec<String>],
    cancel_flag: &AtomicBool,
    mut on_progress: F,
) -> Result<(String, u64), CleanQueryError>
where
    F: FnMut(usize, u64),
{
    use arrow_ipc::writer::FileWriter;

    if let Some(parent) = dest.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|source| CleanQueryError::Io {
                context: format!("creating dir {}", parent.display()),
                source,
            })?;
        }
    }
    let tmp = dest.with_extension("feather.tmp");
    let file = File::create(&tmp).map_err(|source| CleanQueryError::Io {
        context: format!("creating arrow temp file {}", tmp.display()),
        source,
    })?;
    let byte_counter = Arc::new(AtomicU64::new(0));
    let empty_batch = build_arrow_batch(headers, &[])?;
    let mut writer = FileWriter::try_new(HashingWriter::with_counter(file, byte_counter.clone()), &empty_batch.schema()).map_err(|e| {
        CleanQueryError::domain(ErrorCode::ExportWriteFailed, "ArrowWriter", format!("Init failed: {e}"), false)
    })?;

    let total = rows.len();
    let batch_rows = adaptive_arrow_batch_rows(headers.len());
    for (ci, chunk) in rows.chunks(batch_rows).enumerate() {
        if cancel_flag.load(Ordering::Relaxed) {
            drop(writer);
            let _ = fs::remove_file(&tmp);
            return Err(CleanQueryError::domain(ErrorCode::ExportWriteFailed, "ArrowWriter", "Export cancelled by operator.".to_string(), false));
        }
        let batch = build_arrow_batch(headers, chunk)?;
        writer.write(&batch).map_err(|e| {
            CleanQueryError::domain(ErrorCode::ExportWriteFailed, "ArrowWriter", format!("Write failed: {e}"), false)
        })?;
        on_progress(((ci + 1) * batch_rows).min(total), byte_counter.load(Ordering::Relaxed));
    }
    writer.finish().map_err(|e| {
        CleanQueryError::domain(ErrorCode::ExportWriteFailed, "ArrowWriter", format!("Finish failed: {e}"), false)
    })?;
    let hw = writer.into_inner().map_err(|e| {
        CleanQueryError::domain(ErrorCode::ExportWriteFailed, "ArrowWriter", format!("Close failed: {e}"), false)
    })?;
    let (file, sha256, bytes_written) = hw.finish();
    file.sync_all().map_err(|source| CleanQueryError::Io { context: "syncing arrow temp file".to_string(), source })?;
    drop(file);
    if dest.exists() { let _ = fs::remove_file(dest); }
    fs::rename(&tmp, dest).map_err(|source| CleanQueryError::Io { context: "renaming arrow output".to_string(), source })?;
    on_progress(total, bytes_written);
    Ok((sha256, bytes_written))
}

#[cfg(feature = "orc-io")]
pub fn stream_write_orc_file<F>(
    dest: &Path,
    headers: &[String],
    rows: &[Vec<String>],
    cancel_flag: &AtomicBool,
    mut on_progress: F,
) -> Result<(String, u64), CleanQueryError>
where
    F: FnMut(usize, u64),
{
    use orc_rust::ArrowWriterBuilder;

    if let Some(parent) = dest.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|source| CleanQueryError::Io {
                context: format!("creating dir {}", parent.display()),
                source,
            })?;
        }
    }
    let tmp = dest.with_extension("orc.tmp");
    let empty_batch = build_arrow_batch(headers, &[])?;
    let file = File::create(&tmp).map_err(|source| CleanQueryError::Io {
        context: format!("creating ORC temp file {}", tmp.display()),
        source,
    })?;
    let mut writer = ArrowWriterBuilder::new(file, empty_batch.schema())
        .try_build()
        .map_err(|e| {
            CleanQueryError::domain(ErrorCode::ExportWriteFailed, "OrcWriter", format!("Init failed: {e}"), false)
        })?;

    let total = rows.len();
    let batch_rows = adaptive_arrow_batch_rows(headers.len());
    for (ci, chunk) in rows.chunks(batch_rows).enumerate() {
        if cancel_flag.load(Ordering::Relaxed) {
            drop(writer);
            let _ = fs::remove_file(&tmp);
            return Err(CleanQueryError::domain(ErrorCode::ExportWriteFailed, "OrcWriter", "Export cancelled by operator.".to_string(), false));
        }
        let batch = build_arrow_batch(headers, chunk)?;
        writer.write(&batch).map_err(|e| {
            CleanQueryError::domain(ErrorCode::ExportWriteFailed, "OrcWriter", format!("Write failed: {e}"), false)
        })?;
        let approx_bytes = fs::metadata(&tmp).map(|m| m.len()).unwrap_or(0);
        on_progress(((ci + 1) * batch_rows).min(total), approx_bytes);
    }
    writer.close().map_err(|e| {
        CleanQueryError::domain(ErrorCode::ExportWriteFailed, "OrcWriter", format!("Close failed: {e}"), false)
    })?;
    let (sha, bytes_written) = stream_sha256_path(&tmp)?;
    if dest.exists() { let _ = fs::remove_file(dest); }
    fs::rename(&tmp, dest).map_err(|source| CleanQueryError::Io { context: "renaming ORC output".to_string(), source })?;
    on_progress(total, bytes_written);
    Ok((sha, bytes_written))
}

#[cfg(feature = "orc-io")]
pub fn write_orc_file(dest: &Path, headers: &[String], rows: &[Vec<String>]) -> Result<(), CleanQueryError> {
    let cancel = AtomicBool::new(false);
    let _ = stream_write_orc_file(dest, headers, rows, &cancel, |_, _| {})?;
    Ok(())
}

#[cfg(feature = "excel-io")]
const EXCEL_MAX_DATA_ROWS_PER_SHEET: usize = 1_048_575; // 1,048,576 Excel limit minus 1 header row
#[cfg(feature = "excel-io")]
const EXCEL_MAX_COLS: usize = 16_384;
#[cfg(feature = "excel-io")]
const EXCEL_MAX_CELL_CHARS: usize = 32_767;

#[cfg(feature = "excel-io")]
fn clamp_excel_cell(s: &str) -> std::borrow::Cow<'_, str> {
    if s.len() <= EXCEL_MAX_CELL_CHARS {
        return std::borrow::Cow::Borrowed(s);
    }
    if s.chars().count() <= EXCEL_MAX_CELL_CHARS {
        return std::borrow::Cow::Borrowed(s);
    }
    let truncated: String = s.chars().take(EXCEL_MAX_CELL_CHARS - 12).collect();
    std::borrow::Cow::Owned(format!("{truncated}…[truncated]"))
}

/// Streams Excel .xlsx directly to disk using constant_memory worksheets and automatically splits
/// >1,048,575 data rows across Data_1, Data_2, ... tabs with repeated headers.
#[cfg(feature = "excel-io")]
pub fn stream_write_excel_file<F>(
    dest: &Path,
    headers: &[String],
    rows: &[Vec<String>],
    cancel_flag: &AtomicBool,
    mut on_progress: F,
) -> Result<(String, u64), CleanQueryError>
where
    F: FnMut(usize, u64),
{
    use rust_xlsxwriter::Workbook;

    if headers.len() > EXCEL_MAX_COLS {
        return Err(CleanQueryError::domain(
            ErrorCode::ExportWriteFailed,
            "ExcelWriter",
            format!(
                "Schema has {} columns, exceeding Excel's {} column limit. Export as CSV, Parquet, or Feather instead.",
                headers.len(),
                EXCEL_MAX_COLS
            ),
            true,
        ));
    }
    if let Some(parent) = dest.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|source| CleanQueryError::Io {
                context: format!("creating dir {}", parent.display()),
                source,
            })?;
        }
    }
    let tmp = dest.with_extension("xlsx.tmp");
    let mut workbook = Workbook::new();
    let total = rows.len();
    let sheet_count = (total.max(1) + EXCEL_MAX_DATA_ROWS_PER_SHEET - 1) / EXCEL_MAX_DATA_ROWS_PER_SHEET;
    let mut written = 0usize;
    let mut approx_raw_bytes = 0u64;

    let chunks: Vec<&[Vec<String>]> = if rows.is_empty() {
        vec![&[]]
    } else {
        rows.chunks(EXCEL_MAX_DATA_ROWS_PER_SHEET).collect()
    };

    for (s_idx, chunk) in chunks.into_iter().enumerate() {
        let sheet = workbook.add_worksheet_with_constant_memory();
        let tab_name = if sheet_count == 1 {
            "CleanedData".to_string()
        } else {
            format!("Data_{}", s_idx + 1)
        };
        sheet.set_name(&tab_name).map_err(|e| {
            CleanQueryError::domain(ErrorCode::ExportWriteFailed, "ExcelWriter", format!("Sheet name failed: {e}"), false)
        })?;

        for (c, h) in headers.iter().enumerate() {
            let safe_h = clamp_excel_cell(h);
            sheet.write_string(0, c as u16, safe_h.as_ref()).map_err(|e| {
                CleanQueryError::domain(ErrorCode::ExportWriteFailed, "ExcelWriter", format!("Header write failed: {e}"), false)
            })?;
        }

        for (r, row) in chunk.iter().enumerate() {
            if written % 20_000 == 0 && cancel_flag.load(Ordering::Relaxed) {
                let _ = fs::remove_file(&tmp);
                return Err(CleanQueryError::domain(
                    ErrorCode::ExportWriteFailed,
                    "ExcelWriter",
                    "Export cancelled by operator.".to_string(),
                    false,
                ));
            }
            for (c, _) in headers.iter().enumerate() {
                let raw = row.get(c).map(|s| s.as_str()).unwrap_or("");
                approx_raw_bytes += raw.len() as u64 + 2;
                let safe = clamp_excel_cell(raw);
                sheet.write_string((r + 1) as u32, c as u16, safe.as_ref()).map_err(|e| {
                    CleanQueryError::domain(ErrorCode::ExportWriteFailed, "ExcelWriter", format!("Cell write failed: {e}"), false)
                })?;
            }
            written += 1;
            if written % 20_000 == 0 {
                on_progress(written, approx_raw_bytes / 3);
            }
        }
    }

    on_progress(total, approx_raw_bytes / 3);
    workbook.save(&tmp).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        CleanQueryError::domain(ErrorCode::ExportWriteFailed, "ExcelWriter", format!("Workbook save failed: {e}"), false)
    })?;
    let (sha, bytes_written) = stream_sha256_path(&tmp)?;
    if dest.exists() { let _ = fs::remove_file(dest); }
    fs::rename(&tmp, dest).map_err(|source| CleanQueryError::Io {
        context: format!("renaming {} -> {}", tmp.display(), dest.display()),
        source,
    })?;
    on_progress(total, bytes_written);
    Ok((sha, bytes_written))
}

#[cfg(feature = "excel-io")]
pub fn serialize_excel_bytes(headers: &[String], rows: &[Vec<String>]) -> Result<Vec<u8>, CleanQueryError> {
    use rust_xlsxwriter::Workbook;

    if headers.len() > EXCEL_MAX_COLS {
        return Err(CleanQueryError::domain(
            ErrorCode::ExportWriteFailed,
            "ExcelWriter",
            format!("Column count ({}) exceeds Excel max ({}).", headers.len(), EXCEL_MAX_COLS),
            true,
        ));
    }
    let mut workbook = Workbook::new();
    let chunks: Vec<&[Vec<String>]> = if rows.is_empty() {
        vec![&[]]
    } else {
        rows.chunks(EXCEL_MAX_DATA_ROWS_PER_SHEET).collect()
    };
    let sheet_count = chunks.len();
    for (s_idx, chunk) in chunks.into_iter().enumerate() {
        let sheet = workbook.add_worksheet_with_constant_memory();
        let tab_name = if sheet_count == 1 { "CleanedData".to_string() } else { format!("Data_{}", s_idx + 1) };
        let _ = sheet.set_name(&tab_name);
        for (c, h) in headers.iter().enumerate() {
            sheet.write_string(0, c as u16, clamp_excel_cell(h).as_ref()).map_err(|e| {
                CleanQueryError::domain(ErrorCode::ExportWriteFailed, "ExcelWriter", format!("Header write failed: {e}"), false)
            })?;
        }
        for (r, row) in chunk.iter().enumerate() {
            for (c, _) in headers.iter().enumerate() {
                let raw = row.get(c).map(|s| s.as_str()).unwrap_or("");
                sheet.write_string((r + 1) as u32, c as u16, clamp_excel_cell(raw).as_ref()).map_err(|e| {
                    CleanQueryError::domain(ErrorCode::ExportWriteFailed, "ExcelWriter", format!("Cell write failed: {e}"), false)
                })?;
            }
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
pub fn stream_write_avro_file<F>(
    dest: &Path,
    headers: &[String],
    rows: &[Vec<String>],
    cancel_flag: &AtomicBool,
    mut on_progress: F,
) -> Result<(String, u64), CleanQueryError>
where
    F: FnMut(usize, u64),
{
    use apache_avro::types::Record;
    use apache_avro::{Schema, Writer};

    if let Some(parent) = dest.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|source| CleanQueryError::Io {
                context: format!("creating dir {}", parent.display()),
                source,
            })?;
        }
    }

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

    let tmp = dest.with_extension("avro.tmp");
    let file = File::create(&tmp).map_err(|source| CleanQueryError::Io {
        context: format!("creating avro temp file {}", tmp.display()),
        source,
    })?;
    let byte_counter = Arc::new(AtomicU64::new(0));
    let bw = BufWriter::with_capacity(1024 * 1024, HashingWriter::with_counter(file, byte_counter.clone()));
    let mut writer = Writer::new(&schema, bw);

    let total = rows.len();
    for (idx, row) in rows.iter().enumerate() {
        if idx % 20_000 == 0 && cancel_flag.load(Ordering::Relaxed) {
            drop(writer);
            let _ = fs::remove_file(&tmp);
            return Err(CleanQueryError::domain(ErrorCode::ExportWriteFailed, "AvroWriter", "Export cancelled by operator.".to_string(), false));
        }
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
        if (idx + 1) % 25_000 == 0 {
            let _ = writer.flush();
            on_progress(idx + 1, byte_counter.load(Ordering::Relaxed));
        }
    }
    let bw = writer.into_inner().map_err(|e| {
        CleanQueryError::domain(ErrorCode::ExportWriteFailed, "AvroWriter", format!("Flush failed: {e}"), false)
    })?;
    let hw = bw.into_inner().map_err(|e| {
        CleanQueryError::domain(ErrorCode::ExportWriteFailed, "AvroWriter", format!("BufWriter flush failed: {e}"), false)
    })?;
    let (file, sha, bytes_written) = hw.finish();
    file.sync_all().map_err(|source| CleanQueryError::Io { context: "syncing avro temp file".to_string(), source })?;
    drop(file);
    if dest.exists() { let _ = fs::remove_file(dest); }
    fs::rename(&tmp, dest).map_err(|source| CleanQueryError::Io { context: "renaming avro output".to_string(), source })?;
    on_progress(total, bytes_written);
    Ok((sha, bytes_written))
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
    let schema = Schema::parse_str(&serde_json::json!({ "type": "record", "name": "CleanQueryRecord", "fields": fields_json }).to_string())
        .map_err(|e| CleanQueryError::domain(ErrorCode::ExportWriteFailed, "AvroWriter", format!("Schema error: {e}"), false))?;

    let mut writer = Writer::new(&schema, Vec::new());
    for row in rows {
        let mut rec = Record::new(writer.schema()).ok_or_else(|| {
            CleanQueryError::domain(ErrorCode::ExportWriteFailed, "AvroWriter", "Failed creating Avro record".to_string(), false)
        })?;
        for (i, name) in unique_names.iter().enumerate() {
            rec.put(name.as_str(), row.get(i).cloned().unwrap_or_default());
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
pub fn stream_write_sqlite_file<F>(
    dest: &Path,
    table_name: &str,
    headers: &[String],
    rows: &[Vec<String>],
    cancel_flag: &AtomicBool,
    mut on_progress: F,
) -> Result<(String, u64), CleanQueryError>
where
    F: FnMut(usize, u64),
{
    use rusqlite::{params_from_iter, Connection};

    if let Some(parent) = dest.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|source| CleanQueryError::Io {
                context: format!("creating dir {}", parent.display()),
                source,
            })?;
        }
    }
    let tmp = dest.with_extension("sqlite.tmp");
    if tmp.exists() {
        let _ = fs::remove_file(&tmp);
    }
    {
        let mut conn = Connection::open(&tmp).map_err(|e| {
            CleanQueryError::domain(ErrorCode::ExportWriteFailed, "SqliteWriter", format!("Open failed: {e}"), false)
        })?;
        let _ = conn.execute_batch("PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF; PRAGMA temp_store = MEMORY; PRAGMA cache_size = -64000;");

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
        let total = rows.len();
        const TX_CHUNK: usize = 50_000;
        let mut written = 0usize;

        for chunk in rows.chunks(TX_CHUNK) {
            if cancel_flag.load(Ordering::Relaxed) {
                drop(conn);
                let _ = fs::remove_file(&tmp);
                return Err(CleanQueryError::domain(ErrorCode::ExportWriteFailed, "SqliteWriter", "Export cancelled by operator.".to_string(), false));
            }
            let tx = conn.transaction().map_err(|e| {
                CleanQueryError::domain(ErrorCode::ExportWriteFailed, "SqliteWriter", format!("Begin tx failed: {e}"), false)
            })?;
            {
                let mut stmt = tx.prepare(&insert_sql).map_err(|e| {
                    CleanQueryError::domain(ErrorCode::ExportWriteFailed, "SqliteWriter", format!("Prepare insert failed: {e}"), false)
                })?;
                for row in chunk {
                    let vals: Vec<&str> = (0..headers.len())
                        .map(|i| row.get(i).map(|s| s.as_str()).unwrap_or(""))
                        .collect();
                    stmt.execute(params_from_iter(vals)).map_err(|e| {
                        CleanQueryError::domain(ErrorCode::ExportWriteFailed, "SqliteWriter", format!("Insert failed: {e}"), false)
                    })?;
                }
            }
            tx.commit().map_err(|e| {
                CleanQueryError::domain(ErrorCode::ExportWriteFailed, "SqliteWriter", format!("Commit failed: {e}"), false)
            })?;
            written += chunk.len();
            let approx_bytes = fs::metadata(&tmp).map(|m| m.len()).unwrap_or(0);
            on_progress(written, approx_bytes);
        }
    }

    let (sha, bytes_written) = stream_sha256_path(&tmp)?;
    if dest.exists() { let _ = fs::remove_file(dest); }
    fs::rename(&tmp, dest).map_err(|source| CleanQueryError::Io {
        context: format!("renaming {} -> {}", tmp.display(), dest.display()),
        source,
    })?;
    on_progress(rows.len(), bytes_written);
    Ok((sha, bytes_written))
}

#[cfg(feature = "sqlite-io")]
pub fn write_sqlite_file(dest: &Path, table_name: &str, headers: &[String], rows: &[Vec<String>]) -> Result<(), CleanQueryError> {
    let cancel = AtomicBool::new(false);
    let _ = stream_write_sqlite_file(dest, table_name, headers, rows, &cancel, |_, _| {})?;
    Ok(())
}

/// Streams a Delta Lake table directory using chunked row-group Parquet (zero monolithic RAM buffer).
#[cfg(feature = "parquet-io")]
pub fn stream_write_delta_table<F>(
    table_dir: &Path,
    headers: &[String],
    rows: &[Vec<String>],
    cancel_flag: &AtomicBool,
    on_progress: F,
) -> Result<(PathBuf, String, u64), CleanQueryError>
where
    F: FnMut(usize, u64),
{
    let log_dir = table_dir.join("_delta_log");
    fs::create_dir_all(&log_dir).map_err(|source| CleanQueryError::Io {
        context: format!("creating Delta log dir {}", log_dir.display()),
        source,
    })?;
    let part_path = table_dir.join("part-00000.parquet");
    let (sha, bytes_written) = stream_write_parquet_file(&part_path, headers, rows, cancel_flag, on_progress)?;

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
                "size": bytes_written,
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
    Ok((log_file, sha, bytes_written))
}

#[cfg(feature = "parquet-io")]
pub fn write_delta_table(table_dir: &Path, headers: &[String], rows: &[Vec<String>]) -> Result<(PathBuf, Vec<u8>), CleanQueryError> {
    let cancel = AtomicBool::new(false);
    let (log_file, _, _) = stream_write_delta_table(table_dir, headers, rows, &cancel, |_, _| {})?;
    Ok((log_file, Vec::new()))
}

/// Streams an Apache Iceberg table directory using chunked row-group Parquet (zero monolithic RAM buffer).
#[cfg(feature = "parquet-io")]
pub fn stream_write_iceberg_table<F>(
    table_dir: &Path,
    headers: &[String],
    rows: &[Vec<String>],
    cancel_flag: &AtomicBool,
    on_progress: F,
) -> Result<(PathBuf, String, u64), CleanQueryError>
where
    F: FnMut(usize, u64),
{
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
    let part_path = data_dir.join("00000.parquet");
    let (sha, bytes_written) = stream_write_parquet_file(&part_path, headers, rows, cancel_flag, on_progress)?;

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
    Ok((meta_file, sha, bytes_written))
}

#[cfg(feature = "parquet-io")]
pub fn write_iceberg_table(table_dir: &Path, headers: &[String], rows: &[Vec<String>]) -> Result<(PathBuf, Vec<u8>), CleanQueryError> {
    let cancel = AtomicBool::new(false);
    let (meta_file, _, _) = stream_write_iceberg_table(table_dir, headers, rows, &cancel, |_, _| {})?;
    Ok((meta_file, Vec::new()))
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
