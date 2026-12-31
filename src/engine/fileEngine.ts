import {
  CastApplyProgress,
  CastExecutionSummary,
  ColumnProfile,
  CustomValidationRule,
  DataType,
  DateFormatOption,
  DedupPolicy,
  EngineConfig,
  ExportStreamProgress,
  FileSession,
  HealthCheckItem,
  LookupTable,
  PkCheckResult,
  RuleCheckResult,
  TypeCastRule,
} from '../types';
import { computeChunkSizeBytes, formatBytes } from './config';
import { detectFormat } from './formats';
import { IncrementalSha256, parseValueMap } from './governance';

function yieldTick(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, Math.max(0, ms)));
}

export function downloadTextFile(fileName: string, content: string, mime = 'text/plain;charset=utf-8'): void {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

async function computeSha256Hex(buffer: ArrayBuffer): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    try {
      // Hash full buffer up to 64 MB, else head + tail + size fingerprint to avoid stalling browser
      let target = buffer;
      if (buffer.byteLength > 64 * 1024 * 1024) {
        const head = new Uint8Array(buffer.slice(0, 1024 * 1024));
        const tail = new Uint8Array(buffer.slice(buffer.byteLength - 1024 * 1024));
        const combined = new Uint8Array(head.length + tail.length + 16);
        combined.set(head, 0);
        combined.set(tail, head.length);
        new DataView(combined.buffer).setFloat64(head.length + tail.length, buffer.byteLength);
        target = combined.buffer;
      }
      const digest = await crypto.subtle.digest('SHA-256', target);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    } catch {
      return `fallback-${buffer.byteLength.toString(16)}`;
    }
  }
  return `fallback-${buffer.byteLength.toString(16)}`;
}

function bytesToHex(bytes: Uint8Array, count = 16): string {
  return Array.from(bytes.slice(0, count))
    .map((b) => b.toString(16).toUpperCase().padStart(2, '0'))
    .join(' ');
}

/**
 * Generates a realistic 1,200-row order & ledger CSV in memory so users can test
 * every MDI form immediately without uploading a 5GB file.
 * Intentionally includes real data-quality issues: duplicate composite PKs, currency
 * strings, negative parentheses, mixed date formats, trailing spaces, nulls, and bad emails.
 */
export function generateTestCsvString(rowCount = 1200): string {
  const regions = ['NA-EAST', 'NA-WEST', 'EU-CENTRAL', 'APAC-SG', 'APAC-JP'];
  const segments = ['Enterprise', 'Mid-Market', 'Public', 'SMB'];
  const statuses = ['settled', 'pending', 'refunded', 'hold'];
  const boolTokens = ['true', 'false', 'Y', 'N', '1', '0', 'yes', 'no'];
  const headers = [
    'order_id',
    'line_no',
    'customer_code',
    'customer_email',
    'region',
    'segment',
    'order_date',
    'gross_amount',
    'discount_pct',
    'is_expedited',
    'status',
    'warehouse_id',
  ];
  const lines: string[] = [headers.join(',')];

  for (let i = 1; i <= rowCount; i++) {
    // Inject intentional duplicate PK on 8 specific rows
    const orderIdx = i % 150 === 0 ? i - 1 : i;
    const orderId = `ORD-${String(10000 + orderIdx).padStart(6, '0')}`;
    const lineNo = String(i % 150 === 0 ? 1 : (i % 3) + 1);
    // For duplicate PK rows, copy exact line_no from previous row
    const prevLine = i % 150 === 0 ? String(((i - 1) % 3) + 1) : lineNo;
    const custCode = `CUST-${String(100 + (i % 240)).padStart(4, '0')}`;
    const email =
      i % 41 === 0
        ? 'invalid-email-format'
        : i % 53 === 0
        ? ''
        : `buyer${i % 240}@example.org`;
    const region = i % 67 === 0 ? ` ${regions[i % regions.length]} ` : regions[i % regions.length];
    const segment = segments[i % segments.length];

    const month = ((i % 12) + 1).toString().padStart(2, '0');
    const day = ((i % 27) + 1).toString().padStart(2, '0');
    const orderDate =
      i % 19 === 0
        ? `${month}/${day}/2026`
        : i % 31 === 0
        ? `${day}-${month}-2026`
        : `2026-${month}-${day}`;

    const rawAmount = 42 + ((i * 73.19) % 4800);
    const grossAmount =
      i % 29 === 0
        ? `"$${rawAmount.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}"`
        : i % 37 === 0
        ? `(${rawAmount.toFixed(2)})`
        : i % 97 === 0
        ? 'N/A'
        : rawAmount.toFixed(2);

    const discountPct = i % 43 === 0 ? '' : ((i * 3) % 25).toString();
    const isExpedited = boolTokens[i % boolTokens.length];
    const status = i % 88 === 0 ? 'UNKNOWN_STAT' : statuses[i % statuses.length];
    const warehouseId = i % 111 === 0 ? '' : String(101 + (i % 12));

    lines.push(
      [orderId, prevLine, custCode, email, region, segment, orderDate, grossAmount, discountPct, isExpedited, status, warehouseId].join(',')
    );
  }
  return lines.join('\n');
}

function parseDelimitedStrict(
  text: string,
  delimiter: string,
  skipIncompleteTail: boolean
): { headers: string[]; rows: string[][] } {
  if (text.includes('\0')) {
    throw new Error(
      'E-ING-007: Unexpected binary NUL byte detected in delimited text file. File may be corrupt or mislabeled and cannot be ingested.'
    );
  }

  let input = text;
  if (skipIncompleteTail) {
    const lastNl = Math.max(input.lastIndexOf('\n'), input.lastIndexOf('\r'));
    if (lastNl > 0) input = input.slice(0, lastNl + 1);
  }

  const records: string[][] = [];
  let row: string[] = [];
  let current = '';
  let inQuotes = false;
  let justClosedQuote = false;
  let atFieldStart = true;
  let quoteOpenRow = 1;
  let currentRowNum = 1;

  for (let i = 0; i < input.length; i++) {
    const ch = input[i];

    if (inQuotes) {
      if (ch === '"') {
        if (input[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = false;
          justClosedQuote = true;
        }
      } else {
        if (ch === '\n') currentRowNum++;
        current += ch;
      }
      continue;
    }

    if (justClosedQuote) {
      if (ch === delimiter) {
        row.push(current);
        current = '';
        justClosedQuote = false;
        atFieldStart = true;
        continue;
      }
      if (ch === '\r' || ch === '\n') {
        if (ch === '\r' && input[i + 1] === '\n') i++;
        row.push(current);
        records.push(row);
        row = [];
        current = '';
        justClosedQuote = false;
        atFieldStart = true;
        currentRowNum++;
        continue;
      }
      throw new Error(
        `E-ING-006: Unbalanced or malformed quotation mark at row ${currentRowNum} (unexpected character "${ch}" after closing quote). File cannot be ingested.`
      );
    }

    if (ch === '"') {
      if (atFieldStart) {
        inQuotes = true;
        quoteOpenRow = currentRowNum;
        atFieldStart = false;
      } else {
        throw new Error(
          `E-ING-006: Unbalanced quotation mark inside unquoted field at row ${currentRowNum}. File cannot be ingested.`
        );
      }
    } else if (ch === delimiter) {
      row.push(current);
      current = '';
      atFieldStart = true;
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && input[i + 1] === '\n') i++;
      const isBlankLine = row.length === 0 && current === '' && atFieldStart;
      if (!isBlankLine) {
        row.push(current);
        records.push(row);
      }
      row = [];
      current = '';
      atFieldStart = true;
      currentRowNum++;
    } else {
      current += ch;
      atFieldStart = false;
    }
  }

  if (inQuotes) {
    throw new Error(
      `E-ING-006: Unbalanced/unclosed quotation mark starting at row ${quoteOpenRow}. File integrity check failed — cannot be ingested.`
    );
  }

  if (row.length > 0 || current.length > 0 || justClosedQuote) {
    row.push(current);
    records.push(row);
  }

  if (records.length === 0) {
    throw new Error('E-ING-004: File contains zero readable lines and cannot be ingested.');
  }

  const headers = records[0].map((h) => h.trim());
  if (headers.length === 0 || headers.every((h) => h === '')) {
    throw new Error('E-ING-004: Delimited header row is empty. File cannot be ingested.');
  }

  const rows: string[][] = [];
  for (let rIdx = 1; rIdx < records.length; rIdx++) {
    const rec = records[rIdx];
    if (rec.length !== headers.length) {
      throw new Error(
        `E-ING-005: Row ${rIdx + 1} has ${rec.length} field(s), expected ${headers.length} to match header column count. File integrity check failed — cannot be ingested.`
      );
    }
    rows.push(rec);
  }

  return { headers, rows };
}

function detectDelimiter(firstLine: string, fileName: string): string {
  if (fileName.toLowerCase().endsWith('.tsv')) return '\t';
  if (fileName.toLowerCase().endsWith('.psv')) return '|';
  const candidates = [',', '\t', ';', '|'];
  let best = ',';
  let bestCount = -1;
  for (const c of candidates) {
    const count = firstLine.split(c).length - 1;
    if (count > bestCount) {
      bestCount = count;
      best = c;
    }
  }
  return best;
}

function inferColumnType(rows: string[][], colIdx: number): DataType {
  const sample: string[] = [];
  for (let i = 0; i < rows.length && sample.length < 300; i++) {
    const raw = (rows[i][colIdx] ?? '').trim();
    if (raw !== '' && raw.toLowerCase() !== 'null' && raw.toLowerCase() !== 'n/a') {
      sample.push(raw);
    }
  }
  if (sample.length === 0) return 'String';

  const boolSet = new Set(['true', 'false', 'yes', 'no', 'y', 'n', '1', '0']);
  if (sample.every((v) => boolSet.has(v.toLowerCase()))) return 'Boolean';

  const isInt = (v: string) => /^-?\d+$/.test(v);
  if (sample.every(isInt)) return 'Int64';

  const isNum = (v: string) => /^\(?-?\$?[\d,]+(\.\d+)?\)?$/.test(v);
  let numMatches = 0;
  for (let i = 0; i < sample.length; i++) {
    if (isNum(sample[i])) numMatches++;
  }
  if (numMatches / sample.length >= 0.85) return 'Float64';

  const isIsoDate = (v: string) => /^\d{4}-\d{2}-\d{2}$/.test(v) || /^\d{2}[/-]\d{2}[/-]\d{4}$/.test(v);
  let dateMatches = 0;
  for (let i = 0; i < sample.length; i++) {
    if (isIsoDate(sample[i])) dateMatches++;
  }
  if (dateMatches / sample.length >= 0.8) return 'Date';

  const isTs = (v: string) => /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(v);
  let tsMatches = 0;
  for (let i = 0; i < sample.length; i++) {
    if (isTs(sample[i])) tsMatches++;
  }
  if (tsMatches / sample.length >= 0.8) return 'Timestamp';

  return 'String';
}

function detectPii(colName: string, rows: string[][], colIdx: number): ColumnProfile['piiSuspect'] {
  const lower = colName.toLowerCase();
  if (lower.includes('email')) return 'Email';
  if (lower.includes('ssn') || lower.includes('tax_id')) return 'SSN/Tax ID';
  if (lower.includes('phone') || lower.includes('mobile')) return 'Phone';
  if (lower.includes('card') && lower.includes('num')) return 'Card-like';

  const emailRe = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i;
  let checked = 0;
  for (let i = 0; i < rows.length && checked < 100; i++) {
    const v = (rows[i][colIdx] ?? '').trim();
    if (!v) continue;
    checked++;
    if (emailRe.test(v)) return 'Email';
  }
  return undefined;
}

export function buildProfiles(headers: string[], rows: string[][]): ColumnProfile[] {
  const rowCount = rows.length;
  return headers.map((name, colIdx) => {
    let nullCount = 0;
    let emptyStringCount = 0;
    let whitespaceCount = 0;
    let minLen = Infinity;
    let maxLen = 0;
    let minNumeric = Infinity;
    let maxNumeric = -Infinity;
    let sumNumeric = 0;
    let numericCount = 0;
    const distinct = new Set<string>();
    const sampleValues: string[] = [];

    for (let rIdx = 0; rIdx < rowCount; rIdx++) {
      const v = rows[rIdx][colIdx] ?? '';
      if (v === '') {
        emptyStringCount++;
        nullCount++;
        continue;
      }
      const lower = v.length <= 4 ? v.toLowerCase() : '';
      if (lower === 'null' || lower === 'n/a') {
        nullCount++;
        continue;
      }
      if (v !== v.trim()) whitespaceCount++;

      if (!distinct.has(v)) {
        if (distinct.size < 100_000) {
          distinct.add(v);
        }
        if (sampleValues.length < 5) {
          sampleValues.push(v);
        }
      }

      if (v.length < minLen) minLen = v.length;
      if (v.length > maxLen) maxLen = v.length;

      const cleaned = v.replace(/[$,()\s]/g, '');
      if (cleaned !== '') {
        const num = Number(cleaned);
        if (Number.isFinite(num)) {
          if (num < minNumeric) minNumeric = num;
          if (num > maxNumeric) maxNumeric = num;
          sumNumeric += num;
          numericCount++;
        }
      }
    }

    return {
      name,
      index: colIdx,
      inferredType: inferColumnType(rows, colIdx),
      nonNullCount: rowCount - nullCount,
      nullCount,
      emptyStringCount,
      distinctCount: distinct.size,
      minLength: minLen === Infinity ? 0 : minLen,
      maxLength: maxLen,
      minNumeric: numericCount > 0 ? minNumeric : undefined,
      maxNumeric: numericCount > 0 ? maxNumeric : undefined,
      avgNumeric: numericCount > 0 ? sumNumeric / numericCount : undefined,
      leadingTrailingWhitespaceCount: whitespaceCount,
      sampleValues,
      piiSuspect: detectPii(name, rows, colIdx),
    };
  });
}

export function runHealthChecks(params: {
  fileSizeBytes: number;
  maxFileSizeMb: number;
  hasBom: boolean;
  lineEnding: FileSession['lineEnding'];
  headers: string[];
  duplicateHeaders: string[];
  raggedRowCount: number;
  totalRows: number;
  profiles: ColumnProfile[];
  encodingNote: string;
}): HealthCheckItem[] {
  const { fileSizeBytes, maxFileSizeMb, hasBom, lineEnding, headers, duplicateHeaders, raggedRowCount, totalRows, profiles, encodingNote } = params;
  const maxBytes = maxFileSizeMb * 1024 * 1024;
  const emptyCols = profiles.filter((p) => p.nonNullCount === 0);
  const highNullCols = profiles.filter((p) => totalRows > 0 && p.nullCount / totalRows > 0.25);
  const whitespaceCols = profiles.filter((p) => p.leadingTrailingWhitespaceCount > 0);
  const piiCols = profiles.filter((p) => p.piiSuspect);

  return [
    {
      id: 'hc-size',
      name: 'File Size Guard (Config Bound)',
      category: 'Integrity',
      status: fileSizeBytes <= maxBytes ? 'pass' : 'fail',
      metric: `${formatBytes(fileSizeBytes)} / ${maxFileSizeMb} MB max`,
      detail:
        fileSizeBytes <= maxBytes
          ? 'File fits within the configured max file size threshold.'
          : 'File exceeds configured maximum file size guard.',
      remediation: 'Adjust Max File Size in Engine Config (up to 5,120 MB) or split source file.',
    },
    {
      id: 'hc-bom',
      name: 'UTF-8 Byte Order Mark (BOM)',
      category: 'Encoding',
      status: hasBom ? 'warn' : 'pass',
      metric: hasBom ? 'BOM Detected' : 'Clean UTF-8',
      detail: hasBom
        ? 'Leading UTF-8 BOM (EF BB BF) detected; may corrupt the first header name if unstripped.'
        : encodingNote,
      remediation: 'Strip BOM automatically during streaming ingestion.',
    },
    {
      id: 'hc-eol',
      name: 'Line-Ending Consistency',
      category: 'Encoding',
      status: lineEnding === 'Mixed' ? 'warn' : 'pass',
      metric: lineEnding,
      detail:
        lineEnding === 'Mixed'
          ? 'Both LF and CRLF endings appear inside this file.'
          : `Uniform ${lineEnding} line endings detected across rows.`,
      remediation: 'Normalize exported files to LF for cross-platform lakehouse compatibility.',
    },
    {
      id: 'hc-dup-headers',
      name: 'Duplicate Column Headers',
      category: 'Schema',
      status: duplicateHeaders.length === 0 ? 'pass' : 'fail',
      metric: duplicateHeaders.length === 0 ? '0 duplicates' : `${duplicateHeaders.length} duplicates`,
      detail:
        duplicateHeaders.length === 0
          ? `All ${headers.length} column headers are unique.`
          : `Duplicate headers found: ${duplicateHeaders.join(', ')}.`,
      remediation: 'Rename duplicates deterministically (e.g. col, col_2) before Arrow/Parquet export.',
    },
    {
      id: 'hc-ragged',
      name: 'Ragged / Malformed Row Width',
      category: 'Structure',
      status: raggedRowCount === 0 ? 'pass' : 'fail',
      metric: `${raggedRowCount} ragged rows`,
      detail:
        raggedRowCount === 0
          ? 'Every parsed row matches the expected header column count.'
          : `${raggedRowCount} rows contain fewer or more fields than the ${headers.length}-column header.`,
      remediation: 'Fix structural delimiter, quote, or column-count errors in source file before ingesting.',
    },
    {
      id: 'hc-empty-cols',
      name: 'Completely Empty Columns',
      category: 'Quality',
      status: emptyCols.length === 0 ? 'pass' : 'warn',
      metric: `${emptyCols.length} empty`,
      detail:
        emptyCols.length === 0
          ? 'No all-null columns found.'
          : `Columns with zero populated values: ${emptyCols.map((c) => c.name).join(', ')}.`,
      remediation: 'Confirm whether empty columns should be dropped or retained in target schema.',
    },
    {
      id: 'hc-high-null',
      name: 'High Null Density (>25%)',
      category: 'Quality',
      status: highNullCols.length === 0 ? 'pass' : 'warn',
      metric: `${highNullCols.length} columns`,
      detail:
        highNullCols.length === 0
          ? 'All columns have at least 75% fill rate.'
          : `Sparse columns: ${highNullCols.map((c) => c.name).join(', ')}.`,
      remediation: 'Add NOT NULL or default-value rules in Schema & Type Casting if mandatory.',
    },
    {
      id: 'hc-whitespace',
      name: 'Leading / Trailing Whitespace',
      category: 'Quality',
      status: whitespaceCols.length === 0 ? 'pass' : 'warn',
      metric: `${whitespaceCols.length} columns`,
      detail:
        whitespaceCols.length === 0
          ? 'No untrimmed padding detected in cell values.'
          : `Untrimmed values found in: ${whitespaceCols.map((c) => c.name).join(', ')}.`,
      remediation: 'Enable Trim Whitespace inside Schema & Type Casting before PK checks.',
    },
    {
      id: 'hc-pii',
      name: 'Potential PII Columns Detected',
      category: 'Integrity',
      status: piiCols.length === 0 ? 'pass' : 'warn',
      metric: `${piiCols.length} columns`,
      detail:
        piiCols.length === 0
          ? 'No obvious email, phone, or tax-ID columns detected.'
          : `Flagged for audit masking: ${piiCols.map((c) => `${c.name} (${c.piiSuspect})`).join(', ')}.`,
      remediation: 'Keep PII Audit Masking enabled in Engine Config so logs never leak raw values.',
    },
  ];
}

function parseJsonOrJsonl(text: string, truncated: boolean): { headers: string[]; rows: string[][] } {
  if (text.includes('\0')) {
    throw new Error('E-ING-007: Unexpected binary NUL byte detected in JSON stream. File cannot be ingested.');
  }
  const trimmed = text.trim();
  if (!trimmed) {
    throw new Error('E-ING-004: Empty JSON document cannot be ingested.');
  }
  let records: Record<string, unknown>[] = [];
  if (trimmed.startsWith('[')) {
    if (truncated) {
      throw new Error(
        'E-ING-012: Monolithic JSON array exceeds browser preview cap (25 MB). Use JSONL (.jsonl) for browser sampling or stream natively in Rust with serde_json.'
      );
    }
    let arr: unknown;
    try {
      arr = JSON.parse(trimmed);
    } catch (e) {
      throw new Error(
        `E-ING-006: Invalid or truncated JSON document (${e instanceof Error ? e.message : String(e)}). File cannot be ingested.`
      );
    }
    if (!Array.isArray(arr)) {
      throw new Error('E-ING-006: Expected top-level JSON array of objects. File cannot be ingested.');
    }
    for (let i = 0; i < arr.length; i++) {
      const item = arr[i];
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new Error(`E-ING-006: JSON element #${i + 1} is not an object. File cannot be ingested.`);
      }
      records.push(item as Record<string, unknown>);
    }
  } else {
    const rawLines = trimmed.split(/\r?\n/);
    if (truncated && rawLines.length > 1) {
      rawLines.pop(); // Drop partial line at 25 MB boundary
    }
    for (let i = 0; i < rawLines.length; i++) {
      const line = rawLines[i].trim();
      if (!line) continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(line);
      } catch (e) {
        throw new Error(
          `E-ING-006: Invalid or truncated JSONL at line ${i + 1} (${e instanceof Error ? e.message : String(e)}). File cannot be ingested.`
        );
      }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error(`E-ING-006: JSONL line ${i + 1} is not a JSON object. File cannot be ingested.`);
      }
      records.push(parsed as Record<string, unknown>);
    }
  }
  if (records.length === 0) {
    throw new Error('E-ING-004: JSON document contains zero records. File cannot be ingested.');
  }
  const headerSet = new Set<string>();
  for (let i = 0; i < records.length; i++) {
    const keys = Object.keys(records[i]);
    for (let k = 0; k < keys.length; k++) {
      headerSet.add(keys[k]);
    }
  }
  const headers = Array.from(headerSet);
  const rows: string[][] = new Array(records.length);
  for (let i = 0; i < records.length; i++) {
    const rec = records[i];
    const row: string[] = new Array(headers.length);
    for (let c = 0; c < headers.length; c++) {
      const val = rec[headers[c]];
      if (val === null || val === undefined) row[c] = '';
      else if (typeof val === 'object') row[c] = JSON.stringify(val);
      else row[c] = String(val);
    }
    rows[i] = row;
  }
  return { headers, rows };
}

function validateXmlStructureStrict(text: string): void {
  if (text.includes('\0')) {
    throw new Error('E-ING-007: Unexpected binary NUL byte detected in XML document. File cannot be ingested.');
  }
  const trimmed = text.trim();
  if (!trimmed) {
    throw new Error('E-ING-004: Empty XML document cannot be ingested.');
  }

  const stack: string[] = [];
  let sawRoot = false;
  let i = 0;
  const n = text.length;

  while (i < n) {
    const lt = text.indexOf('<', i);
    if (lt === -1) break;

    if (text.startsWith('<!--', lt)) {
      const end = text.indexOf('-->', lt + 4);
      if (end === -1) {
        throw new Error('E-ING-006: Truncated XML comment ("-->" missing before end of file). File cannot be ingested.');
      }
      i = end + 3;
      continue;
    }
    if (text.startsWith('<![CDATA[', lt)) {
      const end = text.indexOf(']]>', lt + 9);
      if (end === -1) {
        throw new Error('E-ING-006: Truncated XML CDATA section ("]]>" missing before end of file). File cannot be ingested.');
      }
      i = end + 3;
      continue;
    }
    if (text.startsWith('<?', lt)) {
      const end = text.indexOf('?>', lt + 2);
      if (end === -1) {
        throw new Error('E-ING-006: Truncated XML processing instruction ("?>" missing). File cannot be ingested.');
      }
      i = end + 2;
      continue;
    }
    if (text.startsWith('<!', lt)) {
      const end = text.indexOf('>', lt + 2);
      if (end === -1) {
        throw new Error('E-ING-006: Truncated XML DOCTYPE/declaration before end of file. File cannot be ingested.');
      }
      i = end + 1;
      continue;
    }

    // Find tag close '>' respecting quotes inside attributes
    let quote: string | null = null;
    let gt = -1;
    for (let j = lt + 1; j < n; j++) {
      const c = text[j];
      if (quote) {
        if (c === quote) quote = null;
      } else {
        if (c === '"' || c === "'") quote = c;
        else if (c === '>') {
          gt = j;
          break;
        }
      }
    }
    if (gt === -1) {
      throw new Error('E-ING-006: Truncated XML tag (missing closing ">") before end of file. File cannot be ingested.');
    }

    const inside = text.slice(lt + 1, gt).trim();
    if (!inside) {
      throw new Error('E-ING-006: Empty XML tag "<>" detected. File cannot be ingested.');
    }

    if (inside.startsWith('/')) {
      const closeName = inside.slice(1).trim().split(/\s+/)[0];
      const expected = stack.pop();
      if (!expected) {
        throw new Error(`E-ING-006: Unexpected closing tag </${closeName}> with no matching open tag. File cannot be ingested.`);
      }
      if (expected !== closeName) {
        throw new Error(
          `E-ING-006: Mismatched XML closing tag </${closeName}> (expected </${expected}>). File cannot be ingested.`
        );
      }
    } else {
      const selfClosing = inside.endsWith('/');
      const rawName = selfClosing ? inside.slice(0, -1).trim() : inside;
      const tagName = rawName.split(/\s+/)[0];
      if (!tagName) {
        throw new Error('E-ING-006: Malformed XML start tag. File cannot be ingested.');
      }
      if (stack.length === 0) sawRoot = true;
      if (!selfClosing) {
        stack.push(tagName);
      }
    }

    i = gt + 1;
  }

  if (!sawRoot) {
    throw new Error('E-ING-006: XML document is missing a root element. File cannot be ingested.');
  }
  if (stack.length > 0) {
    throw new Error(
      `E-ING-006: Truncated or unclosed XML element(s) at end of file: <${stack.join('> -> <')}>. File integrity check failed — cannot be ingested.`
    );
  }
}

function parseSimpleXml(text: string): { headers: string[]; rows: string[][] } {
  validateXmlStructureStrict(text);
  const parser = new DOMParser();
  const doc = parser.parseFromString(text, 'application/xml');
  const root = doc.documentElement;
  if (!root || root.localName === 'parsererror' || doc.getElementsByTagName('parsererror').length > 0) {
    throw new Error('E-ING-006: Malformed or truncated XML document detected by XML parser. File cannot be ingested.');
  }
  const children = Array.from(root.children);
  if (children.length === 0) {
    throw new Error('E-ING-004: XML root element contains zero record elements. File cannot be ingested.');
  }
  const headerSet = new Set<string>();
  for (const node of children) {
    Array.from(node.attributes).forEach((a) => headerSet.add(`@${a.name}`));
    Array.from(node.children).forEach((c) => headerSet.add(c.tagName));
  }
  const headers = Array.from(headerSet);
  const rows = children.map((node) =>
    headers.map((h) => {
      if (h.startsWith('@')) return node.getAttribute(h.slice(1)) ?? '';
      const child = node.getElementsByTagName(h)[0];
      return child?.textContent?.trim() ?? '';
    })
  );
  return { headers, rows };
}

/**
 * Chunked streaming file ingestion obeying the user's EngineConfig RAM cap and throttle interval.
 * Real local files are sliced using File.slice() and parsed incrementally without freezing the UI.
 */
export async function ingestBlobStreaming(opts: {
  file: Blob;
  fileName: string;
  config: EngineConfig;
  sourceLabel: FileSession['sourceLabel'];
  skippedFiles?: string[];
  signal: { cancelled: boolean };
  onCheckpoint?: (bytesRead: number, rowsParsed: number) => void;
  onProgress: (info: {
    bytesRead: number;
    totalBytes: number;
    rowsParsed: number;
    chunkSizeBytes: number;
    effectiveYieldMs: number;
    elapsedMs: number;
    percentOverride?: number;
    stage?: string;
  }) => void;
}): Promise<FileSession> {
  const start = performance.now();
  const { file, fileName, config, sourceLabel, skippedFiles = [], signal, onCheckpoint, onProgress } = opts;
  const format = detectFormat(fileName);
  const chunkSizeBytes = computeChunkSizeBytes(config);
  const totalBytes = file.size;

  // Guard file size against config before reading
  if (totalBytes > config.maxFileSizeMb * 1024 * 1024) {
    throw new Error(
      `E-CFG-002: File size (${formatBytes(totalBytes)}) exceeds configured limit (${config.maxFileSizeMb} MB).`
    );
  }

  const lowerName = fileName.toLowerCase();
  const isGzip = lowerName.endsWith('.gz');
  const isNonGzCompressed =
    format.id === 'compressed' && !isGzip;

  // Binary / Lakehouse / Non-gzip archive inspection (shows real header bytes + Rust crate mapping)
  if (!format.browserParse || isNonGzCompressed) {
    onProgress({
      bytesRead: 0,
      totalBytes,
      rowsParsed: 0,
      chunkSizeBytes,
      effectiveYieldMs: config.yieldMs,
      elapsedMs: Math.round(performance.now() - start),
      percentOverride: 20,
      stage: `Inspecting ${format.name} container header...`,
    });
    await yieldTick(Math.min(16, Math.max(4, config.yieldMs)));
    const headBuf = await file.slice(0, Math.min(4096, totalBytes)).arrayBuffer();
    const headBytes = new Uint8Array(headBuf);
    const magicBytesHex = bytesToHex(headBytes, 16);
    onProgress({
      bytesRead: headBuf.byteLength,
      totalBytes,
      rowsParsed: 0,
      chunkSizeBytes,
      effectiveYieldMs: config.yieldMs,
      elapsedMs: Math.round(performance.now() - start),
      percentOverride: 65,
      stage: `Computing SHA-256 container fingerprint...`,
    });
    await yieldTick(Math.min(16, Math.max(4, config.yieldMs)));
    const sha256 = await computeSha256Hex(headBuf);
    const elapsedMs = Math.round(performance.now() - start);
    onProgress({
      bytesRead: headBuf.byteLength,
      totalBytes,
      rowsParsed: 0,
      chunkSizeBytes,
      effectiveYieldMs: config.yieldMs,
      elapsedMs,
      percentOverride: 96,
      stage: `Finalizing metadata inspection...`,
    });
    return {
      id: `ses-${Date.now().toString(36)}`,
      fileName,
      fileSizeBytes: totalBytes,
      formatId: format.id,
      formatLabel: format.name,
      rustCrate: format.rustCrate,
      isTextParsed: false,
      loadedAt: new Date().toISOString(),
      sha256,
      delimiter: 'N/A',
      lineEnding: 'Binary/NA',
      hasBom: false,
      encodingNote: `Binary container detected. Native parsing runs in Rust via ${format.rustCrate}.`,
      totalRows: 0,
      totalColumns: 0,
      headers: [],
      duplicateHeaders: [],
      raggedRowCount: 0,
      rows: [],
      profiles: [],
      healthChecks: [
        {
          id: 'hc-binary',
          name: 'Binary Container Header Check',
          category: 'Integrity',
          status: 'pass',
          metric: `${formatBytes(totalBytes)}`,
          detail: `Detected ${format.name}. Expected magic signature: ${format.magicBytes ?? 'Directory/Container'}. Observed head bytes: ${magicBytesHex}.`,
          remediation: `In the desktop Rust build, this file streams natively through ${format.rustCrate} with bounded Arrow RecordBatches.`,
        },
      ],
      elapsedMs,
      configSnapshot: { ...config },
      sourceLabel,
      skippedFiles,
      magicBytesHex,
    };
  }

  // Handle .gz decompression directly in browser using DecompressionStream('gzip')
  let sourceBlob: Blob = file;
  let effectiveParseName = fileName;
  let effectiveFormatId = format.id;
  if (isGzip) {
    if (typeof DecompressionStream !== 'undefined') {
      const ds = new DecompressionStream('gzip');
      const reader = file.stream().pipeThrough(ds).getReader();
      const chunks: BlobPart[] = [];
      let decompressedBytes = 0;
      const maxDecompressed = 25 * 1024 * 1024;
      while (decompressedBytes < maxDecompressed) {
        if (signal.cancelled) {
          await reader.cancel();
          throw new Error('Ingestion cancelled by user.');
        }
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          chunks.push(value);
          decompressedBytes += value.byteLength;
          const gzPct = Math.min(45, Math.max(4, Math.round((decompressedBytes / maxDecompressed) * 45)));
          onProgress({
            bytesRead: Math.min(totalBytes, decompressedBytes),
            totalBytes,
            rowsParsed: Math.floor(decompressedBytes / 80),
            chunkSizeBytes,
            effectiveYieldMs: config.yieldMs,
            elapsedMs: Math.round(performance.now() - start),
            percentOverride: gzPct,
            stage: `Decompressing Gzip stream (${formatBytes(decompressedBytes)})...`,
          });
        }
      }
      await reader.cancel();
      sourceBlob = new Blob(chunks);
      effectiveParseName = fileName.replace(/\.gz$/i, '');
      effectiveFormatId = detectFormat(effectiveParseName).id;
    } else {
      throw new Error('E-ING-014: Browser does not support DecompressionStream for .gz. Use Rust flate2 natively.');
    }
  }

  // Chunked streaming text read using File.slice() with adaptive slice granularity so UI progress is always smooth
  const decoder = new TextDecoder('utf-8', { fatal: false });
  const readableBytes = sourceBlob.size;
  const maxBrowserTextBytes = 25 * 1024 * 1024;
  const targetReadBytes = Math.min(readableBytes, maxBrowserTextBytes);
  const adaptiveSliceBytes = Math.min(
    chunkSizeBytes,
    Math.max(8 * 1024, Math.ceil(Math.max(1, targetReadBytes) / 20))
  );
  const uiYieldMs = Math.min(config.yieldMs, Math.max(4, Math.floor(240 / Math.max(1, Math.ceil(targetReadBytes / adaptiveSliceBytes)))));

  let offset = 0;
  let fullText = '';
  let hasBom = false;
  let rowsEstimate = 0;
  let chunkCounter = 0;
  let effectiveYieldMs = uiYieldMs;

  while (offset < targetReadBytes) {
    if (signal.cancelled) {
      onCheckpoint?.(offset, rowsEstimate);
      throw new Error('Ingestion cancelled by user.');
    }
    const tickStart = performance.now();
    const end = Math.min(targetReadBytes, offset + adaptiveSliceBytes);
    const sliceBuf = await sourceBlob.slice(offset, end).arrayBuffer();
    if (offset === 0) {
      const b = new Uint8Array(sliceBuf);
      if (b.length >= 3 && b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf) {
        hasBom = true;
      }
    }
    const chunkText = decoder.decode(sliceBuf, { stream: end < readableBytes });
    fullText += chunkText;
    rowsEstimate += (chunkText.match(/\n/g) || []).length;
    offset = end;
    chunkCounter++;

    const sliceMs = performance.now() - tickStart;
    if (sliceMs > 18) effectiveYieldMs = Math.min(120, Math.round(uiYieldMs + sliceMs));
    else effectiveYieldMs = uiYieldMs;

    if (chunkCounter % 8 === 0) {
      onCheckpoint?.(offset, rowsEstimate);
    }

    const readFrac = targetReadBytes > 0 ? offset / targetReadBytes : 1;
    const basePct = isGzip ? 45 : 0;
    const readSpan = isGzip ? 25 : 65;
    onProgress({
      bytesRead: isGzip ? Math.min(totalBytes, Math.round((offset / Math.max(1, readableBytes)) * totalBytes)) : offset,
      totalBytes,
      rowsParsed: rowsEstimate,
      chunkSizeBytes: adaptiveSliceBytes,
      effectiveYieldMs,
      elapsedMs: Math.round(performance.now() - start),
      percentOverride: Math.min(70, Math.max(3, Math.round(basePct + readFrac * readSpan))),
      stage: `Reading UTF-8 slices (${formatBytes(offset)} / ${formatBytes(targetReadBytes)})...`,
    });

    await yieldTick(effectiveYieldMs);
  }

  if (hasBom && fullText.charCodeAt(0) === 0xfeff) {
    fullText = fullText.slice(1);
  }

  const truncatedForBrowser = readableBytes > maxBrowserTextBytes || (isGzip && readableBytes >= maxBrowserTextBytes);
  onProgress({
    bytesRead: offset,
    totalBytes,
    rowsParsed: rowsEstimate,
    chunkSizeBytes: adaptiveSliceBytes,
    effectiveYieldMs,
    elapsedMs: Math.round(performance.now() - start),
    percentOverride: 74,
    stage: `Validating structure & line endings...`,
  });
  await yieldTick(2);

  let hasCrlf = false;
  let hasBareLf = false;
  const sampleEnd = Math.min(fullText.length, 512 * 1024);
  for (let i = 0; i < sampleEnd; i++) {
    if (fullText.charCodeAt(i) === 10) {
      if (i > 0 && fullText.charCodeAt(i - 1) === 13) hasCrlf = true;
      else hasBareLf = true;
      if (hasCrlf && hasBareLf) break;
    }
  }
  const lineEnding: FileSession['lineEnding'] =
    hasCrlf && hasBareLf ? 'Mixed' : hasCrlf ? 'CRLF' : 'LF';

  if (totalBytes === 0) {
    throw new Error('E-ING-004: File is empty (0 bytes) and cannot be ingested.');
  }

  onProgress({
    bytesRead: offset,
    totalBytes,
    rowsParsed: rowsEstimate,
    chunkSizeBytes: adaptiveSliceBytes,
    effectiveYieldMs,
    elapsedMs: Math.round(performance.now() - start),
    percentOverride: 80,
    stage: `Parsing columns & validating delimiter quotes...`,
  });
  await yieldTick(2);

  let headers: string[] = [];
  let rows: string[][] = [];
  let delimiter = ',';
  const raggedRowCount = 0;

  if (effectiveFormatId === 'json') {
    const parsed = parseJsonOrJsonl(fullText, truncatedForBrowser);
    headers = parsed.headers;
    rows = parsed.rows;
    delimiter = 'JSON';
  } else if (effectiveFormatId === 'xml') {
    const parsed = parseSimpleXml(fullText);
    headers = parsed.headers;
    rows = parsed.rows;
    delimiter = 'XML';
  } else if (effectiveFormatId === 'fixed_width') {
    if (fullText.includes('\0')) {
      throw new Error('E-ING-007: Unexpected binary NUL byte detected in fixed-width file. File cannot be ingested.');
    }
    const rawLines = fullText.split(/\r?\n/);
    if (truncatedForBrowser && rawLines.length > 1) rawLines.pop();
    const lines = rawLines.filter((l) => l.trim().length > 0);
    if (lines.length === 0) {
      throw new Error('E-ING-004: File contains zero readable lines.');
    }
    delimiter = 'FWF';
    // Derive column start offsets from header alignment (e.g. from sample_good.fwf / mainframe exports)
    const headerLine = lines[0];
    const starts: number[] = [];
    const headerNames: string[] = [];
    const re = /\S+(?: \S+)*/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(headerLine)) !== null) {
      starts.push(m.index);
      headerNames.push(m[0].trim());
    }
    if (starts.length <= 1) {
      throw new Error('E-ING-004: Fixed-width header row could not resolve distinct columns. File cannot be ingested.');
    }
    headers = headerNames.map((h, idx) => h || `col_${idx + 1}`);
    const lastColStart = starts[starts.length - 1];
    for (let i = 1; i < lines.length; i++) {
      const line = lines[i];
      if (line.length < lastColStart) {
        throw new Error(
          `E-ING-005: Fixed-width row ${i + 1} is truncated (${line.length} chars < expected column offset ${lastColStart}). File cannot be ingested.`
        );
      }
      const row = starts.map((s, idx) => {
        const e = idx + 1 < starts.length ? starts[idx + 1] : line.length;
        return line.slice(s, e).trim();
      });
      rows.push(row);
    }
  } else {
    const firstNonEmpty = fullText.split(/\r?\n/).find((l) => l.trim().length > 0);
    if (!firstNonEmpty) {
      throw new Error('E-ING-004: File contains zero readable lines.');
    }
    delimiter = detectDelimiter(firstNonEmpty, effectiveParseName);
    const parsed = parseDelimitedStrict(fullText, delimiter, truncatedForBrowser);
    headers = parsed.headers;
    rows = parsed.rows;
  }

  const seenHeaders = new Set<string>();
  const duplicateHeaders: string[] = [];
  for (const h of headers) {
    if (seenHeaders.has(h)) duplicateHeaders.push(h);
    seenHeaders.add(h);
  }
  if (duplicateHeaders.length > 0) {
    throw new Error(
      `E-ING-008: Duplicate column header(s) detected: ${duplicateHeaders.join(', ')}. Schema integrity error — file cannot be ingested.`
    );
  }

  onProgress({
    bytesRead: offset,
    totalBytes,
    rowsParsed: rows.length,
    chunkSizeBytes: adaptiveSliceBytes,
    effectiveYieldMs,
    elapsedMs: Math.round(performance.now() - start),
    percentOverride: 90,
    stage: `Computing SHA-256 fingerprint & profiling ${headers.length} columns...`,
  });
  await yieldTick(2);

  const hashBuf = await file.slice(0, Math.min(totalBytes, 8 * 1024 * 1024)).arrayBuffer();
  const sha256 = await computeSha256Hex(hashBuf);
  const profiles = buildProfiles(headers, rows);
  const encodingNote = truncatedForBrowser
    ? `Sampled first 25 MB (${rows.length.toLocaleString()} rows) in browser safely; native Rust engine streams all ${formatBytes(totalBytes)} via ${format.rustCrate}.`
    : 'Valid UTF-8 text stream parsed cleanly in configured slices.';

  onProgress({
    bytesRead: offset,
    totalBytes,
    rowsParsed: rows.length,
    chunkSizeBytes: adaptiveSliceBytes,
    effectiveYieldMs,
    elapsedMs: Math.round(performance.now() - start),
    percentOverride: 97,
    stage: `Running file integrity & PII health checks...`,
  });
  await yieldTick(2);

  const healthChecks = runHealthChecks({
    fileSizeBytes: totalBytes,
    maxFileSizeMb: config.maxFileSizeMb,
    hasBom,
    lineEnding,
    headers,
    duplicateHeaders,
    raggedRowCount,
    totalRows: rows.length,
    profiles,
    encodingNote,
  });

  const elapsedMs = Math.round(performance.now() - start);
  return {
    id: `ses-${Date.now().toString(36)}`,
    fileName,
    fileSizeBytes: totalBytes,
    formatId: format.id,
    formatLabel: format.name,
    rustCrate: format.rustCrate,
    isTextParsed: true,
    loadedAt: new Date().toISOString(),
    sha256,
    delimiter: delimiter === '\t' ? 'TAB' : delimiter,
    lineEnding,
    hasBom,
    encodingNote,
    totalRows: rows.length,
    totalColumns: headers.length,
    headers,
    duplicateHeaders,
    raggedRowCount,
    rows,
    profiles,
    healthChecks,
    elapsedMs,
    configSnapshot: { ...config },
    sourceLabel,
    skippedFiles,
  };
}

export function runPkCheck(session: FileSession, selectedColumns: string[]): PkCheckResult {
  const indices = selectedColumns.map((c) => session.headers.indexOf(c)).filter((i) => i >= 0);
  const counts = new Map<string, number[]>();
  let nullKeyRows = 0;

  session.rows.forEach((row, idx) => {
    const parts = indices.map((i) => normalizeCellText(row[i] ?? ''));
    if (parts.some((p) => isNullLike(p))) {
      nullKeyRows++;
    }
    const composite = parts.join(' | ');
    const list = counts.get(composite);
    if (list) list.push(idx + 2);
    else counts.set(composite, [idx + 2]);
  });

  const dupGroups: Array<{ key: string; count: number; rows: number[] }> = [];
  let duplicateRowCount = 0;
  counts.forEach((rows, key) => {
    if (rows.length > 1) {
      dupGroups.push({ key, count: rows.length, rows: rows.slice(0, 6) });
      duplicateRowCount += rows.length - 1;
    }
  });

  dupGroups.sort((a, b) => b.count - a.count);

  return {
    columns: selectedColumns,
    totalRows: session.rows.length,
    uniqueKeys: counts.size,
    duplicateKeyGroups: dupGroups.length,
    duplicateRowCount,
    nullKeyRows,
    sampleDuplicates: dupGroups.slice(0, 12),
  };
}

const NULL_TOKENS = new Set(['', 'null', 'n/a', '#n/a', 'na', 'none', 'nan', 'nil', 'undefined']);

export function normalizeCellText(raw: string): string {
  return (raw ?? '').replace(/[\u00A0\u200B\uFEFF]/g, ' ').trim();
}

export function isNullLike(raw: string): boolean {
  const cleaned = normalizeCellText(raw);
  return NULL_TOKENS.has(cleaned.toLowerCase());
}

/**
 * Normalizes a per-row rejection reason into a stable group bucket key so
 * Audit Logs show grouped root causes with exact counts and sample rows.
 */
export function summarizeRejectionsByReason(
  rejectedRows: Array<{ rowNum: number; reason: string }>
): Array<{ group: string; count: number; sampleRows: number[]; sampleDetails: string[] }> {
  const buckets = new Map<string, { count: number; sampleRows: number[]; sampleDetails: string[] }>();

  const toGroupKey = (rawReason: string): string => {
    const r = rawReason.trim();
    if (/^Duplicate PK kept first\s*\(/i.test(r)) return 'Duplicate PK (kept first occurrence)';
    if (/^Duplicate PK kept last\s*\(/i.test(r)) return 'Duplicate PK (kept last occurrence)';
    if (/^Duplicate PK\s*\(/i.test(r)) return 'Duplicate PK (quarantined all copies)';
    // Strip quoted sample values like ("abc") or 'abc' so identical failure reasons group cleanly
    return r
      .replace(/\s*\("[^"]*"\)/g, '')
      .replace(/\s*'[^']*'/g, '')
      .replace(/\s+"[^"]*"/g, '')
      .trim() || 'Unspecified rejection';
  };

  for (const item of rejectedRows) {
    const key = toGroupKey(item.reason);
    const existing = buckets.get(key);
    if (existing) {
      existing.count++;
      if (existing.sampleRows.length < 5) existing.sampleRows.push(item.rowNum);
      if (existing.sampleDetails.length < 3 && !existing.sampleDetails.includes(item.reason)) {
        existing.sampleDetails.push(item.reason);
      }
    } else {
      buckets.set(key, {
        count: 1,
        sampleRows: [item.rowNum],
        sampleDetails: [item.reason],
      });
    }
  }

  return Array.from(buckets.entries())
    .map(([group, data]) => ({ group, ...data }))
    .sort((a, b) => b.count - a.count);
}

export function formatRejectionBreakdown(
  rejectedRows: Array<{ rowNum: number; reason: string }>
): string {
  const groups = summarizeRejectionsByReason(rejectedRows);
  if (groups.length === 0) return 'none';
  return groups
    .map((g) => {
      const sampleTxt = g.sampleRows.length > 0 ? ` [rows: ${g.sampleRows.join(', ')}]` : '';
      return `${g.group}: ${g.count.toLocaleString()} row(s)${sampleTxt}`;
    })
    .join(' | ');
}

export function runCustomRules(
  session: FileSession,
  rules: CustomValidationRule[],
  lookupTables: LookupTable[] = []
): RuleCheckResult[] {
  const lookupMap = new Map(
    lookupTables.map((t) => [t.id, new Set(t.values.map((v) => normalizeCellText(v).toLowerCase()))])
  );

  const parseNumeric = (s: string): number => {
    const trimmed = normalizeCellText(s);
    if (trimmed === '') return NaN;
    const neg = trimmed.startsWith('(') && trimmed.endsWith(')');
    const cleaned = trimmed.replace(/[$€£¥,()\s]/g, '');
    if (cleaned === '') return NaN;
    const n = Number(cleaned);
    return Number.isNaN(n) ? NaN : neg ? -Math.abs(n) : n;
  };

  const isIsoDateLike = (s: string): boolean => /^\d{4}-\d{2}-\d{2}/.test(s);

  return rules
    .filter((r) => r.enabled)
    .map((rule) => {
      const colIdx = session.headers.indexOf(rule.column);
      let passed = 0;
      let failed = 0;
      const sampleFailures: RuleCheckResult['sampleFailures'] = [];

      if (colIdx < 0) {
        return {
          ruleId: rule.id,
          label: rule.label,
          column: rule.column,
          passed: 0,
          failed: session.rows.length,
          sampleFailures: [
            {
              rowNum: 0,
              value: '',
              reason: `Column "${rule.column}" not found in active file (available: ${session.headers.slice(0, 6).join(', ')}).`,
            },
          ],
        };
      }

      let compiledRegex: RegExp | null = null;
      if (rule.type === 'regex') {
        if (!rule.paramA || !rule.paramA.trim()) {
          return {
            ruleId: rule.id,
            label: rule.label,
            column: rule.column,
            passed: 0,
            failed: session.rows.length,
            sampleFailures: [{ rowNum: 0, value: '', reason: 'Regex pattern is empty — pick a preset or enter a pattern.' }],
          };
        }
        try {
          compiledRegex = new RegExp(rule.paramA);
        } catch {
          return {
            ruleId: rule.id,
            label: rule.label,
            column: rule.column,
            passed: 0,
            failed: session.rows.length,
            sampleFailures: [{ rowNum: 0, value: rule.paramA, reason: 'Invalid regex pattern.' }],
          };
        }
      }

      const enumSet =
        rule.type === 'enum'
          ? new Set(
              rule.paramA
                .split(',')
                .map((x) => normalizeCellText(x).toLowerCase())
                .filter(Boolean)
            )
          : null;

      if (rule.type === 'enum' && (!enumSet || enumSet.size === 0)) {
        return {
          ruleId: rule.id,
          label: rule.label,
          column: rule.column,
          passed: 0,
          failed: session.rows.length,
          sampleFailures: [{ rowNum: 0, value: '', reason: 'Allowed enum list is empty — enter comma-separated values.' }],
        };
      }

      const thenColIdx = rule.type === 'conditional' && rule.paramB ? session.headers.indexOf(rule.paramB) : -1;
      if (rule.type === 'conditional' && (!rule.paramB || thenColIdx < 0)) {
        return {
          ruleId: rule.id,
          label: rule.label,
          column: rule.column,
          passed: 0,
          failed: session.rows.length,
          sampleFailures: [{ rowNum: 0, value: rule.paramB ?? '', reason: `Target THEN column "${rule.paramB || '(blank)'}" not found in active file.` }],
        };
      }

      const compareColIdx = rule.type === 'compare' && rule.paramB ? session.headers.indexOf(rule.paramB) : -1;
      if (rule.type === 'compare' && (!rule.paramB || compareColIdx < 0)) {
        return {
          ruleId: rule.id,
          label: rule.label,
          column: rule.column,
          passed: 0,
          failed: session.rows.length,
          sampleFailures: [{ rowNum: 0, value: rule.paramB ?? '', reason: `Comparison column "${rule.paramB || '(blank)'}" not found in active file.` }],
        };
      }

      const lookupSet = rule.type === 'lookup' ? lookupMap.get(rule.paramA) : undefined;

      session.rows.forEach((row, idx) => {
        const raw = row[colIdx] ?? '';
        const val = normalizeCellText(raw);
        let ok = true;
        let reason = '';

        if (rule.type === 'not_null') {
          ok = !isNullLike(raw);
          reason = val === '' ? 'Blank / empty value' : `Null-like placeholder value ("${val}")`;
        } else if (rule.type === 'regex' && compiledRegex) {
          ok = isNullLike(raw) || compiledRegex.test(val);
          reason = `Did not match /${rule.paramA}/`;
        } else if (rule.type === 'min_max') {
          const num = parseNumeric(val);
          const hasMin = rule.paramA !== undefined && rule.paramA.trim() !== '';
          const hasMax = rule.paramB !== undefined && rule.paramB.trim() !== '';
          const min = hasMin ? Number(rule.paramA) : -Infinity;
          const max = hasMax ? Number(rule.paramB) : Infinity;
          if (isNullLike(raw)) {
            ok = false;
            reason = `Blank/null value outside numeric range [${hasMin ? rule.paramA : '-∞'}, ${hasMax ? rule.paramB : '∞'}]`;
          } else if (Number.isNaN(num)) {
            ok = false;
            reason = `Not a valid number ("${val}")`;
          } else {
            ok = num >= min && num <= max;
            reason = `Value ${num} outside range [${hasMin ? min : '-∞'}, ${hasMax ? max : '∞'}]`;
          }
        } else if (rule.type === 'enum' && enumSet) {
          ok = enumSet.has(val.toLowerCase());
          reason = `"${val || '(empty)'}" not in allowed set (${rule.paramA})`;
        } else if (rule.type === 'length') {
          const charLen = Array.from(val).length;
          const hasMin = rule.paramA !== undefined && rule.paramA.trim() !== '';
          const hasMax = rule.paramB !== undefined && rule.paramB.trim() !== '';
          const min = hasMin ? Number(rule.paramA) : 0;
          const max = hasMax ? Number(rule.paramB) : Infinity;
          ok = charLen >= min && charLen <= max;
          reason = `Length ${charLen} outside [${min}, ${max === Infinity ? '∞' : max}]`;
        } else if (rule.type === 'conditional') {
          // WHEN column matches paramA THEN paramB satisfies paramC (not_null | gt0 | lt0 | eq)
          const condTrigger = normalizeCellText(rule.paramA);
          const triggered =
            condTrigger === ''
              ? isNullLike(raw)
              : val.toLowerCase() === condTrigger.toLowerCase();
          if (triggered) {
            const targetRaw = row[thenColIdx] ?? '';
            const targetVal = normalizeCellText(targetRaw);
            const op = rule.paramC || 'not_null';
            if (op === 'not_null') {
              ok = !isNullLike(targetRaw);
              reason = `When ${rule.column}="${condTrigger || '(empty)'}", ${rule.paramB} must not be null (found "${targetVal || '(empty)'}")`;
            } else if (op === 'gt0') {
              const n = parseNumeric(targetVal);
              ok = !Number.isNaN(n) && n > 0;
              reason = `When ${rule.column}="${condTrigger || '(empty)'}", ${rule.paramB} must be > 0 (found "${targetVal || '(empty)'}")`;
            } else if (op === 'lt0') {
              const n = parseNumeric(targetVal);
              ok = !Number.isNaN(n) && n < 0;
              reason = `When ${rule.column}="${condTrigger || '(empty)'}", ${rule.paramB} must be < 0 (found "${targetVal || '(empty)'}")`;
            } else if (op === 'eq') {
              const expected = normalizeCellText(rule.paramD ?? '');
              ok = targetVal.toLowerCase() === expected.toLowerCase();
              reason = `When ${rule.column}="${condTrigger || '(empty)'}", ${rule.paramB} must equal "${expected}" (found "${targetVal || '(empty)'}")`;
            }
          }
        } else if (rule.type === 'compare') {
          // Cross-column comparison: column (op: paramA) paramB
          const rhsRaw = row[compareColIdx] ?? '';
          const rhs = normalizeCellText(rhsRaw);
          const op = rule.paramA || '>=';
          const nA = parseNumeric(val);
          const nB = parseNumeric(rhs);
          const useNum = !Number.isNaN(nA) && !Number.isNaN(nB);
          const useDate = !useNum && isIsoDateLike(val) && isIsoDateLike(rhs);
          const lhsCmp = useDate ? val.slice(0, 10) : val.toLowerCase();
          const rhsCmp = useDate ? rhs.slice(0, 10) : rhs.toLowerCase();
          if (op === '>=') ok = useNum ? nA >= nB : lhsCmp >= rhsCmp;
          else if (op === '<=') ok = useNum ? nA <= nB : lhsCmp <= rhsCmp;
          else if (op === '>') ok = useNum ? nA > nB : lhsCmp > rhsCmp;
          else if (op === '<') ok = useNum ? nA < nB : lhsCmp < rhsCmp;
          else if (op === '==') ok = useNum ? nA === nB : lhsCmp === rhsCmp;
          else if (op === '!=') ok = useNum ? nA !== nB : lhsCmp !== rhsCmp;
          reason = `Failed ${rule.column} (${val || '∅'}) ${op} ${rule.paramB} (${rhs || '∅'})`;
        } else if (rule.type === 'lookup') {
          if (!lookupSet) {
            ok = false;
            reason = 'Referenced lookup table not loaded';
          } else {
            ok = !isNullLike(raw) && lookupSet.has(val.toLowerCase());
            reason = `"${val || '∅'}" not found in lookup table`;
          }
        }

        if (ok) passed++;
        else {
          failed++;
          if (sampleFailures.length < 8) {
            sampleFailures.push({ rowNum: idx + 2, value: raw === '' ? '(empty)' : raw, reason });
          }
        }
      });

      return { ruleId: rule.id, label: rule.label, column: rule.column, passed, failed, sampleFailures };
    });
}

export function getLossyCastWarning(sourceType: DataType, targetType: DataType): { lossy: boolean; warning?: string } {
  if ((sourceType === 'Float64' || sourceType === 'Decimal') && targetType === 'Int64') {
    return {
      lossy: true,
      warning: 'Drops fractional decimals (e.g. 42.87 → 42 or 43). Confirm rounding/truncation mode and acknowledge data loss if acceptable.',
    };
  }
  if (sourceType === 'Int64' && targetType === 'Float64') {
    return {
      lossy: true,
      warning: 'IEEE-754 Float64 can lose exact precision for integers beyond ±9,007,199,254,740,991 (2^53).',
    };
  }
  if (sourceType === 'Timestamp' && targetType === 'Date') {
    return {
      lossy: true,
      warning: 'Drops time-of-day and timezone components from timestamps.',
    };
  }
  if (sourceType === 'String' && targetType === 'Int64') {
    return {
      lossy: true,
      warning: 'Strings with decimal digits will be rounded/truncated to integers based on your rounding mode.',
    };
  }
  return { lossy: false };
}

export function buildDefaultCastRules(session: FileSession): TypeCastRule[] {
  return session.profiles.map((p) => ({
    column: p.name,
    sourceType: p.inferredType,
    targetType: p.inferredType,
    enabled: true,
    onFailure: 'coerce_null',
    fillBlanks: false,
    defaultValue: '',
    allowLossy: true,
    lossyReason: '',
    roundingMode: 'round',
    valueMap: '',
    trimWhitespace: true,
    collapseWhitespace: false,
    stripCurrencyAndCommas: true,
    decimalSeparator: '.',
    parenAsNegative: true,
    padWidth: 0,
    decimalPlaces: 2,
    thousandsSeparator: false,
    prefix: '',
    suffix: '',
    dateFormat: 'auto',
    customDateFormat: '',
    excelDateEpoch: '1900',
    trueTokens: 'true,1,yes,y',
    falseTokens: 'false,0,no,n',
  }));
}

export function collapseMultiSpaces(value: string): string {
  return value.replace(/[ \t\u00A0]{2,}/g, ' ');
}

const MONTH_ABBRS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
] as const;

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (year < 1 || year > 9999 || month < 1 || month > 12 || day < 1 || day > 31) return false;
  const d = new Date(Date.UTC(year, month - 1, day));
  return d.getUTCFullYear() === year && d.getUTCMonth() === month - 1 && d.getUTCDate() === day;
}

export function formatDateFromParts(
  year: number,
  month: number,
  day: number,
  fmt: DateFormatOption,
  customPattern?: string
): string {
  const yyyy = String(year).padStart(4, '0');
  const yy = yyyy.slice(-2);
  const mm = String(month).padStart(2, '0');
  const m = String(month);
  const dd = String(day).padStart(2, '0');
  const d = String(day);
  const mmm = MONTH_ABBRS[month - 1] ?? mm;
  const mmmm = MONTH_NAMES[month - 1] ?? mm;

  switch (fmt) {
    case 'MM/DD/YYYY':
      return `${mm}/${dd}/${yyyy}`;
    case 'DD/MM/YYYY':
      return `${dd}/${mm}/${yyyy}`;
    case 'DD-MM-YYYY':
      return `${dd}-${mm}-${yyyy}`;
    case 'MM-DD-YYYY':
      return `${mm}-${dd}-${yyyy}`;
    case 'YYYY/MM/DD':
      return `${yyyy}/${mm}/${dd}`;
    case 'YYYY.MM.DD':
      return `${yyyy}.${mm}.${dd}`;
    case 'DD.MM.YYYY':
      return `${dd}.${mm}.${yyyy}`;
    case 'MM/DD/YY':
      return `${mm}/${dd}/${yy}`;
    case 'DD/MM/YY':
      return `${dd}/${mm}/${yy}`;
    case 'DD MMM YYYY':
      return `${dd} ${mmm} ${yyyy}`;
    case 'DD MMM YY':
      return `${dd} ${mmm} ${yy}`;
    case 'MMM DD, YYYY':
      return `${mmm} ${dd}, ${yyyy}`;
    case 'YYYYMMDD':
      return `${yyyy}${mm}${dd}`;
    case 'custom': {
      const pattern = (customPattern ?? '').trim() || 'YYYY-MM-DD';
      return pattern.replace(/YYYY|YY|MMMM|MMM|MM|M|DD|D/g, (tok) => {
        switch (tok) {
          case 'YYYY': return yyyy;
          case 'YY': return yy;
          case 'MMMM': return mmmm;
          case 'MMM': return mmm;
          case 'MM': return mm;
          case 'M': return m;
          case 'DD': return dd;
          case 'D': return d;
          default: return tok;
        }
      });
    }
    case 'YYYY-MM-DD':
    case 'auto':
    default:
      return `${yyyy}-${mm}-${dd}`;
  }
}

interface DecodedNumericDate {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  hasTime: boolean;
  sourceKind: string;
}

function dateFromEpochMs(ms: number, sourceKind: string, forceHasTime?: boolean): DecodedNumericDate | null {
  if (!Number.isFinite(ms)) return null;
  const dt = new Date(ms);
  if (Number.isNaN(dt.getTime())) return null;
  const year = dt.getUTCFullYear();
  if (year < 1800 || year > 2300) return null;
  const hour = dt.getUTCHours();
  const minute = dt.getUTCMinutes();
  const second = dt.getUTCSeconds();
  return {
    year,
    month: dt.getUTCMonth() + 1,
    day: dt.getUTCDate(),
    hour,
    minute,
    second,
    hasTime: forceHasTime ?? (hour !== 0 || minute !== 0 || second !== 0),
    sourceKind,
  };
}

/**
 * Converts numeric date/time representations used across Excel, SQLite, Parquet, Avro, ORC, JSON, and CSV:
 * - Compact YYYYMMDD integers (e.g. 20261231)
 * - Excel serial dates (1900 Windows epoch w/ leap bug, or 1904 legacy Mac epoch) including fractional time
 * - SQLite Julian Day numbers (e.g. 2460310.5)
 * - Unix epoch seconds / milliseconds / microseconds / nanoseconds
 */
export function parseNumericDateTime(
  raw: string,
  excelEpoch: '1900' | '1904' = '1900'
): DecodedNumericDate | null {
  const s = raw.trim();
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(s)) return null;
  const num = Number(s);
  if (!Number.isFinite(num)) return null;
  const abs = Math.abs(num);

  // 1. Compact 8-digit integer YYYYMMDD (e.g. 20261231)
  if (/^\d{8}$/.test(s)) {
    const year = Number(s.slice(0, 4));
    const month = Number(s.slice(4, 6));
    const day = Number(s.slice(6, 8));
    if (year >= 1800 && year <= 2200 && isValidCalendarDate(year, month, day)) {
      return { year, month, day, hour: 0, minute: 0, second: 0, hasTime: false, sourceKind: 'YYYYMMDD' };
    }
  }

  // 2. Unix epoch nanoseconds (18-19 digits)
  if (abs >= 1e17 && abs <= 9.2e18) {
    return dateFromEpochMs(num / 1e6, 'Unix epoch ns');
  }
  // 3. Unix epoch microseconds (15-16 digits)
  if (abs >= 1e14 && abs < 1e17) {
    return dateFromEpochMs(num / 1e3, 'Unix epoch us');
  }
  // 4. Unix epoch milliseconds (12-14 digits)
  if (abs >= 1e11 && abs < 1e14) {
    return dateFromEpochMs(num, 'Unix epoch ms');
  }
  // 5. Unix epoch seconds (9-11 digits: ~1973..2286)
  if (abs >= 1e8 && abs < 1e11) {
    return dateFromEpochMs(num * 1000, 'Unix epoch s');
  }

  // 6. SQLite Julian Day number (e.g. 2460310.5 = 2024-01-01 00:00:00 UTC)
  if (num >= 2299160.0 && num <= 2600000.0) {
    const unixMs = (num - 2440587.5) * 86400000;
    const hasFrac = Math.abs(num - Math.floor(num) - 0.5) > 1e-6;
    return dateFromEpochMs(Math.round(unixMs / 1000) * 1000, 'Julian Day', hasFrac);
  }

  // 7. Excel serial date (1..=109574 covers 1900..2200)
  if (num >= 1 && num <= 109574) {
    const wholeDays = Math.floor(num);
    const fracDay = num - wholeDays;
    let totalSecs = Math.round(fracDay * 86400);
    let extraDays = 0;
    if (totalSecs >= 86400) {
      totalSecs -= 86400;
      extraDays = 1;
    }
    const dayCount = wholeDays + extraDays;
    let baseMs: number;
    if (excelEpoch === '1904') {
      baseMs = Date.UTC(1904, 0, 1) + dayCount * 86400000;
    } else {
      // Excel 1900 system has the famous Lotus 1-2-3 leap-year bug (serial 60 = bogus 1900-02-29)
      if (dayCount === 60) {
        return null;
      }
      baseMs =
        dayCount < 60
          ? Date.UTC(1899, 11, 31) + dayCount * 86400000
          : Date.UTC(1899, 11, 30) + dayCount * 86400000;
    }
    const d = new Date(baseMs);
    const hour = Math.floor(totalSecs / 3600);
    const minute = Math.floor((totalSecs % 3600) / 60);
    const second = totalSecs % 60;
    return {
      year: d.getUTCFullYear(),
      month: d.getUTCMonth() + 1,
      day: d.getUTCDate(),
      hour,
      minute,
      second,
      hasTime: totalSecs > 0,
      sourceKind: `Excel serial (${excelEpoch})`,
    };
  }

  return null;
}

function expandTwoDigitYear(yy: number): number {
  return yy >= 70 ? 1900 + yy : 2000 + yy;
}

function parseDateOnlyParts(
  raw: string,
  preferredFormat: DateFormatOption,
  excelEpoch: '1900' | '1904' = '1900'
): { ok: true; year: number; month: number; day: number } | { ok: false; error: string } {
  const val = raw.trim();
  if (!val) return { ok: false, error: 'Date value is empty.' };
  // Strict date-only check: reject time components like HH:MM or ISO T00:00
  if (val.includes(':') || /^\d{4}-\d{2}-\d{2}[T\s]/.test(val)) {
    return {
      ok: false,
      error: 'Date column accepts date-only values without time-of-day (e.g. 2026-01-15 or 01/15/2026).',
    };
  }

  // 0. Numeric date formats: Excel serials, YYYYMMDD, SQLite Julian days, Unix epochs
  const numeric = parseNumericDateTime(val, excelEpoch);
  if (numeric) {
    return { ok: true, year: numeric.year, month: numeric.month, day: numeric.day };
  }

  // 1. YYYY-MM-DD, YYYY/MM/DD, or YYYY.MM.DD
  const ymdMatch = /^(\d{4})([/.-])(\d{1,2})\2(\d{1,2})$/.exec(val);
  if (ymdMatch) {
    const year = Number(ymdMatch[1]);
    const month = Number(ymdMatch[3]);
    const day = Number(ymdMatch[4]);
    if (!isValidCalendarDate(year, month, day)) {
      return { ok: false, error: `"${val}" is not a real calendar date.` };
    }
    return { ok: true, year, month, day };
  }

  // 2. DD MMM YYYY / DD MMM YY / DD-MMM-YYYY / DD/MMM/YY
  const monMatch = /^(\d{1,2})[\s/-]+([A-Za-z]+)[\s/-]+(\d{2}|\d{4})$/.exec(val);
  if (monMatch) {
    const day = Number(monMatch[1]);
    const mStr = monMatch[2].toLowerCase();
    let mIdx = MONTH_ABBRS.findIndex((m) => m.toLowerCase() === mStr);
    if (mIdx < 0) mIdx = MONTH_NAMES.findIndex((m) => m.toLowerCase() === mStr);
    const rawYear = Number(monMatch[3]);
    const year = monMatch[3].length === 2 ? expandTwoDigitYear(rawYear) : rawYear;
    if (mIdx < 0) {
      return { ok: false, error: `Unknown month name "${monMatch[2]}".` };
    }
    if (!isValidCalendarDate(year, mIdx + 1, day)) {
      return { ok: false, error: `"${val}" is not a real calendar date.` };
    }
    return { ok: true, year, month: mIdx + 1, day };
  }

  // 2b. MMM DD, YYYY / MMMM DD, YYYY
  const mdyTextMatch = /^([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})$/.exec(val);
  if (mdyTextMatch) {
    const mStr = mdyTextMatch[1].toLowerCase();
    let mIdx = MONTH_ABBRS.findIndex((m) => m.toLowerCase() === mStr);
    if (mIdx < 0) mIdx = MONTH_NAMES.findIndex((m) => m.toLowerCase() === mStr);
    const day = Number(mdyTextMatch[2]);
    const year = Number(mdyTextMatch[3]);
    if (mIdx >= 0 && isValidCalendarDate(year, mIdx + 1, day)) {
      return { ok: true, year, month: mIdx + 1, day };
    }
  }

  // 3. Numeric D/M/Y or M/D/Y with '/', '-', or '.' and 2- or 4-digit year
  const dmyMatch = /^(\d{1,2})([/.-])(\d{1,2})\2(\d{2}|\d{4})$/.exec(val);
  if (dmyMatch) {
    const first = Number(dmyMatch[1]);
    const sep = dmyMatch[2];
    const second = Number(dmyMatch[3]);
    const year = dmyMatch[4].length === 2 ? expandTwoDigitYear(Number(dmyMatch[4])) : Number(dmyMatch[4]);
    const preferDayFirst =
      preferredFormat === 'DD/MM/YYYY' ||
      preferredFormat === 'DD-MM-YYYY' ||
      preferredFormat === 'DD.MM.YYYY' ||
      preferredFormat === 'DD/MM/YY' ||
      sep === '.' ||
      (preferredFormat === 'auto' && first > 12);
    const preferMonthFirst =
      preferredFormat === 'MM/DD/YYYY' ||
      preferredFormat === 'MM-DD-YYYY' ||
      preferredFormat === 'MM/DD/YY';

    let month: number;
    let day: number;
    if (preferDayFirst) {
      day = first;
      month = second;
    } else if (preferMonthFirst) {
      month = first;
      day = second;
    } else {
      month = first;
      day = second;
    }

    if (preferMonthFirst && month > 12 && second <= 12) {
      return {
        ok: false,
        error: `Month "${first}" exceeds 12 for format ${preferredFormat}. Switch Date Format to ${sep === '/' ? 'DD/MM/YYYY' : 'DD-MM-YYYY'} or enter ${preferredFormat}.`,
      };
    }
    if (preferDayFirst && month > 12 && first <= 12) {
      return {
        ok: false,
        error: `Month "${second}" exceeds 12 for format ${preferredFormat}. Switch Date Format to ${sep === '/' ? 'MM/DD/YYYY' : 'MM-DD-YYYY'} or enter ${preferredFormat}.`,
      };
    }
    if (!isValidCalendarDate(year, month, day)) {
      return { ok: false, error: `"${val}" is not a real calendar date.` };
    }
    return { ok: true, year, month, day };
  }

  return {
    ok: false,
    error: `Invalid date "${val}". Accepts calendar dates, Excel serials (e.g. 45292), YYYYMMDD ints, SQLite Julian days, or Unix epochs.`,
  };
}

export function getDefaultValueHint(
  targetType: DataType,
  dateFormat: DateFormatOption = 'auto',
  customDateFormat?: string
): string {
  switch (targetType) {
    case 'Int64':
      return 'Whole integer only (e.g. 0, -1, 100)';
    case 'Float64':
    case 'Decimal':
      return 'Whole number or decimal (e.g. 0, 0.00, 12.5, -3.25)';
    case 'Date':
      if (dateFormat !== 'auto') {
        const label = dateFormat === 'custom' ? (customDateFormat || 'custom') : dateFormat;
        return `Date only — e.g. ${formatDateFromParts(2026, 1, 15, dateFormat, customDateFormat)} (${label})`;
      }
      return 'Date only (e.g. 2026-01-15, 01/15/2026, 15 Jan 2026, or Excel serial 45292)';
    case 'Timestamp':
      return 'Date & time (e.g. 2026-01-15 00:00:00, ISO 8601, Excel serial 45292.5, or Unix epoch)';
    case 'Boolean':
      return 'Boolean value (e.g. true, false, 1, 0, yes, no)';
    case 'String':
    default:
      return 'Default text (e.g. UNKNOWN, N/A, Not Provided)';
  }
}

export function validateDefaultValueForRule(
  rawDefault: string,
  rule: Pick<TypeCastRule, 'targetType' | 'dateFormat' | 'customDateFormat' | 'excelDateEpoch' | 'trueTokens' | 'falseTokens'>
): { ok: true; normalized: string } | { ok: false; error: string } {
  const trimmed = rawDefault.trim();
  if (!trimmed) {
    return {
      ok: false,
      error: `Enter a default ${rule.targetType} value (${getDefaultValueHint(rule.targetType, rule.dateFormat, rule.customDateFormat)}).`,
    };
  }

  switch (rule.targetType) {
    case 'String':
      return { ok: true, normalized: rawDefault };

    case 'Int64': {
      if (!/^[+-]?\d+$/.test(trimmed)) {
        return {
          ok: false,
          error: `"${trimmed}" is not a whole integer. Int64 allows whole numbers only (e.g. 0, -1, 42).`,
        };
      }
      try {
        const bi = BigInt(trimmed);
        const minI64 = -9223372036854775808n;
        const maxI64 = 9223372036854775807n;
        if (bi < minI64 || bi > maxI64) {
          return { ok: false, error: `"${trimmed}" overflows signed 64-bit integer range.` };
        }
        return { ok: true, normalized: bi.toString() };
      } catch {
        return { ok: false, error: `"${trimmed}" is not a valid whole integer.` };
      }
    }

    case 'Float64':
    case 'Decimal': {
      if (!/^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(trimmed)) {
        return {
          ok: false,
          error: `"${trimmed}" is not numeric. ${rule.targetType} accepts whole numbers or decimals (e.g. 0, 10, 12.50).`,
        };
      }
      const num = Number(trimmed);
      if (!Number.isFinite(num)) {
        return { ok: false, error: `"${trimmed}" is not a finite number.` };
      }
      let clean = trimmed.startsWith('+') ? trimmed.slice(1) : trimmed;
      if (clean.startsWith('.')) clean = `0${clean}`;
      if (clean.startsWith('-.')) clean = `-0${clean.slice(1)}`;
      return { ok: true, normalized: clean };
    }

    case 'Boolean': {
      const low = trimmed.toLowerCase();
      const trues = rule.trueTokens.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean);
      const falses = rule.falseTokens.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean);
      if (low === 'true' || trues.includes(low)) return { ok: true, normalized: 'true' };
      if (low === 'false' || falses.includes(low)) return { ok: true, normalized: 'false' };
      return {
        ok: false,
        error: `"${trimmed}" is not a valid Boolean (use true/false or configured tokens: ${rule.trueTokens} / ${rule.falseTokens}).`,
      };
    }

    case 'Date': {
      const parsed = parseDateOnlyParts(trimmed, rule.dateFormat, rule.excelDateEpoch ?? '1900');
      if (!parsed.ok) return parsed;
      const normalized =
        rule.dateFormat === 'auto'
          ? formatDateFromParts(parsed.year, parsed.month, parsed.day, 'YYYY-MM-DD')
          : formatDateFromParts(parsed.year, parsed.month, parsed.day, rule.dateFormat, rule.customDateFormat);
      return { ok: true, normalized };
    }

    case 'Timestamp': {
      const numeric = parseNumericDateTime(trimmed, rule.excelDateEpoch ?? '1900');
      if (numeric) {
        const isoDate = formatDateFromParts(numeric.year, numeric.month, numeric.day, 'YYYY-MM-DD');
        const hh = String(numeric.hour).padStart(2, '0');
        const mm = String(numeric.minute).padStart(2, '0');
        const ss = String(numeric.second).padStart(2, '0');
        return { ok: true, normalized: `${isoDate}T${hh}:${mm}:${ss}Z` };
      }
      const tsMatch = /^(.+?)[T\s](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/i.exec(trimmed);
      if (!tsMatch) {
        return {
          ok: false,
          error: `"${trimmed}" is not a valid Timestamp (expected date + HH:MM:SS, Excel serial float, or Unix epoch).`,
        };
      }
      const dateCheck = parseDateOnlyParts(tsMatch[1], rule.dateFormat, rule.excelDateEpoch ?? '1900');
      if (!dateCheck.ok) {
        return { ok: false, error: `Invalid date part in Timestamp: ${dateCheck.error}` };
      }
      const hh = Number(tsMatch[2]);
      const mm = Number(tsMatch[3]);
      const ss = tsMatch[4] !== undefined ? Number(tsMatch[4]) : 0;
      if (hh > 23 || mm > 59 || ss > 59) {
        return { ok: false, error: `Invalid time-of-day in "${trimmed}" (hours 00-23, min/sec 00-59).` };
      }
      return { ok: true, normalized: trimmed };
    }
  }
}

export function validateAllRuleDefaults(
  castRules: TypeCastRule[]
): Array<{ column: string; targetType: DataType; error: string }> {
  const issues: Array<{ column: string; targetType: DataType; error: string }> = [];
  for (const r of castRules) {
    if (!r.enabled) continue;
    if (r.fillBlanks || r.onFailure === 'default_value') {
      const res = validateDefaultValueForRule(r.defaultValue ?? '', r);
      if (!res.ok) {
        issues.push({ column: r.column, targetType: r.targetType, error: res.error });
      }
    }
  }
  return issues;
}

export function applyCastToCell(
  rawValue: string,
  rule: TypeCastRule
): { value: string; ok: boolean; lossy?: boolean; blankFilled?: boolean; reason?: string } {
  let val = rule.trimWhitespace ? rawValue.trim() : rawValue;
  if (rule.collapseWhitespace) {
    val = collapseMultiSpaces(val);
  }
  if (val !== '' && rule.valueMap && rule.valueMap.trim()) {
    const vmap = parseValueMap(rule.valueMap);
    const mapped = vmap.get(val.toLowerCase());
    if (mapped !== undefined) {
      val = mapped;
    }
  }
  const lowerBlankCheck = val.trim().toLowerCase();
  const isBlankCell =
    val.trim() === '' ||
    (rule.targetType !== 'String' &&
      (lowerBlankCheck === 'null' || lowerBlankCheck === 'n/a' || lowerBlankCheck === 'na' || lowerBlankCheck === 'none'));

  if (isBlankCell) {
    if (rule.fillBlanks) {
      const defCheck = validateDefaultValueForRule(rule.defaultValue ?? '', rule);
      if (defCheck.ok) {
        return { value: defCheck.normalized, ok: true, blankFilled: true };
      }
      return { value: rawValue, ok: false, reason: `Invalid blank default: ${defCheck.error}` };
    }
    if (rule.targetType === 'String' && val.trim() === '') return { value: '', ok: true };
    return { value: '', ok: false, reason: 'Null/empty token' };
  }

  if (rule.targetType === 'String') {
    const cleanedNum = val.replace(/[$,\s]/g, '');
    if (rule.sourceType === 'Int64' || rule.sourceType === 'Float64' || rule.sourceType === 'Decimal') {
      const n = Number(cleanedNum);
      if (!Number.isNaN(n)) {
        let out =
          rule.sourceType === 'Int64'
            ? Math.trunc(n).toString()
            : n.toFixed(Math.max(0, rule.decimalPlaces));
        if (rule.thousandsSeparator) {
          const [intPart, decPart] = out.split('.');
          const fmtInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
          out = decPart !== undefined ? `${fmtInt}.${decPart}` : fmtInt;
        }
        if (rule.padWidth > 0 && out.length < rule.padWidth) {
          out = out.padStart(rule.padWidth, '0');
        }
        return { value: `${rule.prefix}${out}${rule.suffix}`, ok: true };
      }
    }
    if (rule.padWidth > 0 && val.length < rule.padWidth) {
      val = val.padStart(rule.padWidth, '0');
    }
    return { value: `${rule.prefix}${val}${rule.suffix}`, ok: true };
  }

  if (rule.targetType === 'Int64' || rule.targetType === 'Float64' || rule.targetType === 'Decimal') {
    let s = val;
    let isNegParen = false;
    if (rule.parenAsNegative && s.startsWith('(') && s.endsWith(')')) {
      isNegParen = true;
      s = s.slice(1, -1);
    }
    if (rule.stripCurrencyAndCommas) {
      s = s.replace(/[$€£¥₹\s]/g, '');
      if (rule.decimalSeparator === ',') {
        s = s.replace(/\./g, '').replace(/,/g, '.');
      } else {
        s = s.replace(/,/g, '');
      }
    }
    const num = Number(s);
    if (Number.isNaN(num)) {
      return { value: rawValue, ok: false, reason: `Cannot parse "${rawValue}" as ${rule.targetType}` };
    }
    const finalNum = isNegParen ? -Math.abs(num) : num;
    if (rule.targetType === 'Int64') {
      const hasFraction = !Number.isInteger(finalNum);
      let intVal: number;
      if (rule.roundingMode === 'floor') intVal = Math.floor(finalNum);
      else if (rule.roundingMode === 'ceil') intVal = Math.ceil(finalNum);
      else if (rule.roundingMode === 'truncate') intVal = Math.trunc(finalNum);
      else intVal = Math.round(finalNum);
      return { value: String(intVal), ok: true, lossy: hasFraction };
    }
    const precisionLoss =
      rule.sourceType === 'Int64' && Math.abs(finalNum) > Number.MAX_SAFE_INTEGER;
    return {
      value: finalNum.toFixed(Math.max(0, rule.decimalPlaces)),
      ok: true,
      lossy: precisionLoss,
    };
  }

  if (rule.targetType === 'Boolean') {
    const lower = val.toLowerCase();
    const trues = rule.trueTokens.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean);
    const falses = rule.falseTokens.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean);
    if (trues.includes(lower)) return { value: 'true', ok: true };
    if (falses.includes(lower)) return { value: 'false', ok: true };
    return { value: rawValue, ok: false, reason: `Token "${rawValue}" not in boolean map` };
  }

  if (rule.targetType === 'Date' || rule.targetType === 'Timestamp') {
    const excelEpoch = rule.excelDateEpoch ?? '1900';

    if (rule.targetType === 'Timestamp') {
      const numeric = parseNumericDateTime(val, excelEpoch);
      if (numeric) {
        const isoDate = formatDateFromParts(numeric.year, numeric.month, numeric.day, 'YYYY-MM-DD');
        const hhStr = String(numeric.hour).padStart(2, '0');
        const mmStr = String(numeric.minute).padStart(2, '0');
        const ssStr = String(numeric.second).padStart(2, '0');
        return { value: `${isoDate}T${hhStr}:${mmStr}:${ssStr}Z`, ok: true };
      }
      const tsMatch = /^(.+?)[T\s](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/i.exec(val);
      if (tsMatch) {
        const dp = parseDateOnlyParts(tsMatch[1], rule.dateFormat, excelEpoch);
        if (dp.ok) {
          const hh = Number(tsMatch[2]);
          const mm = Number(tsMatch[3]);
          const ss = tsMatch[4] !== undefined ? Number(tsMatch[4]) : 0;
          if (hh <= 23 && mm <= 59 && ss <= 59) {
            const isoDate = formatDateFromParts(dp.year, dp.month, dp.day, 'YYYY-MM-DD');
            const hhStr = String(hh).padStart(2, '0');
            const mmStr = String(mm).padStart(2, '0');
            const ssStr = String(ss).padStart(2, '0');
            const tz = tsMatch[5] || 'Z';
            return { value: `${isoDate}T${hhStr}:${mmStr}:${ssStr}${tz}`, ok: true };
          }
        }
      }
      const dateOnly = parseDateOnlyParts(val, rule.dateFormat, excelEpoch);
      if (dateOnly.ok) {
        const isoDate = formatDateFromParts(dateOnly.year, dateOnly.month, dateOnly.day, 'YYYY-MM-DD');
        return { value: `${isoDate}T00:00:00Z`, ok: true };
      }
      return { value: rawValue, ok: false, reason: `Invalid timestamp "${rawValue}"` };
    }

    const outFmt = rule.dateFormat === 'auto' ? 'YYYY-MM-DD' : rule.dateFormat;
    const numeric = parseNumericDateTime(val, excelEpoch);
    if (numeric) {
      return {
        value: formatDateFromParts(numeric.year, numeric.month, numeric.day, outFmt, rule.customDateFormat),
        ok: true,
        lossy: numeric.hasTime,
      };
    }

    const tsPrefix = /^(.+?)[T\s]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?$/i.exec(val);
    const dateInput = tsPrefix ? tsPrefix[1] : val;
    const dp = parseDateOnlyParts(dateInput, rule.dateFormat, excelEpoch);
    if (dp.ok) {
      return {
        value: formatDateFromParts(dp.year, dp.month, dp.day, outFmt, rule.customDateFormat),
        ok: true,
        lossy: Boolean(tsPrefix),
      };
    }
    return { value: rawValue, ok: false, reason: dp.error };
  }

  return { value: val, ok: true };
}

export function previewCastCell(
  rawValue: string,
  rule: TypeCastRule
): { value: string; ok: boolean; lossy?: boolean; blankFilled?: boolean; defaulted?: boolean; reason?: string } {
  const res = applyCastToCell(rawValue, rule);
  if (res.ok) return res;
  if (rule.onFailure === 'default_value') {
    const def = validateDefaultValueForRule(rule.defaultValue ?? '', rule);
    if (def.ok) {
      return { value: def.normalized, ok: true, defaulted: true };
    }
    return { value: rawValue, ok: false, reason: def.error };
  }
  if (rule.onFailure === 'coerce_null') {
    return { value: '', ok: true, reason: res.reason };
  }
  if (rule.onFailure === 'keep_raw') {
    return { value: rawValue, ok: true, reason: res.reason };
  }
  return res;
}

export function executeTransform(
  session: FileSession,
  castRules: TypeCastRule[],
  strictMode: boolean,
  dedupOptions?: { pkColumns: string[]; policy: DedupPolicy; tieBreakerCol?: string; maxRows?: number }
): {
  cleanRows: string[][];
  rejectedRows: Array<{ rowNum: number; reason: string; row: string[] }>;
  summary: CastExecutionSummary;
} {
  const ruleByCol = new Map(castRules.filter((r) => r.enabled).map((r) => [r.column, r]));
  const unacknowledgedLossyColumns = castRules
    .filter(
      (r) =>
        r.enabled &&
        getLossyCastWarning(r.sourceType, r.targetType).lossy &&
        (!r.allowLossy || !(r.lossyReason || '').trim())
    )
    .map((r) => `${r.column} (${r.sourceType} → ${r.targetType})`);

  const lossyApprovals = castRules
    .filter((r) => r.enabled && getLossyCastWarning(r.sourceType, r.targetType).lossy && r.allowLossy)
    .map((r) => ({
      column: r.column,
      transition: `${r.sourceType} → ${r.targetType} (${r.targetType === 'Int64' ? r.roundingMode : 'cast'})`,
      reason: r.lossyReason || 'Approved by operator',
    }));

  const cleanRows: string[][] = [];
  const rejectedRows: Array<{ rowNum: number; reason: string; row: string[] }> = [];
  const columnErrors: Record<string, number> = {};
  const lossyByColumn: Record<string, number> = {};
  const sampleLossyDiffs: Array<{ rowNum: number; column: string; before: string; after: string }> = [];
  let coercedNulls = 0;
  let defaultedCells = 0;
  let lossyConversions = 0;
  let dedupedRows = 0;
  let abortedAtRow: number | undefined;
  let abortReason: string | undefined;

  const limitRows = dedupOptions?.maxRows ? Math.min(session.rows.length, dedupOptions.maxRows) : session.rows.length;
  const defaultIssues = validateAllRuleDefaults(castRules);
  if (defaultIssues.length > 0) {
    abortedAtRow = 1;
    abortReason = `Invalid default value on "${defaultIssues[0].column}" (${defaultIssues[0].targetType}): ${defaultIssues[0].error}`;
  }

  for (let rIdx = 0; rIdx < limitRows && abortedAtRow === undefined; rIdx++) {
    const row = session.rows[rIdx];
    const outRow: string[] = [];
    let rejectReason: string | null = null;

    for (let cIdx = 0; cIdx < session.headers.length; cIdx++) {
      const header = session.headers[cIdx];
      const raw = row[cIdx] ?? '';
      const rule = ruleByCol.get(header);
      if (!rule) {
        outRow.push(raw);
        continue;
      }
      const res = applyCastToCell(raw, rule);
      if (res.ok) {
        if (res.blankFilled) {
          defaultedCells++;
        }
        if (res.lossy) {
          lossyConversions++;
          lossyByColumn[header] = (lossyByColumn[header] ?? 0) + 1;
          if (sampleLossyDiffs.length < 12) {
            sampleLossyDiffs.push({ rowNum: rIdx + 2, column: header, before: raw, after: res.value });
          }
        }
        outRow.push(res.value);
      } else {
        columnErrors[header] = (columnErrors[header] ?? 0) + 1;
        if (rule.onFailure === 'abort_run' || strictMode) {
          abortedAtRow = rIdx + 2;
          abortReason = `Column "${header}" at row ${rIdx + 2}: ${res.reason}`;
          break;
        } else if (rule.onFailure === 'reject_row') {
          rejectReason = `${header}: ${res.reason}`;
          outRow.push(raw);
        } else if (rule.onFailure === 'default_value') {
          const defCheck = validateDefaultValueForRule(rule.defaultValue ?? '', rule);
          if (!defCheck.ok) {
            abortedAtRow = rIdx + 2;
            abortReason = `Column "${header}" invalid default: ${defCheck.error}`;
            break;
          }
          defaultedCells++;
          outRow.push(defCheck.normalized);
        } else if (rule.onFailure === 'keep_raw') {
          outRow.push(raw);
        } else {
          coercedNulls++;
          outRow.push('');
        }
      }
    }

    if (abortedAtRow !== undefined) break;
    if (rejectReason) {
      rejectedRows.push({ rowNum: rIdx + 2, reason: rejectReason, row });
    } else {
      cleanRows.push(outRow);
    }
  }

  // Apply optional Primary Key Deduplication Policy
  let finalCleanRows = cleanRows;
  if (
    abortedAtRow === undefined &&
    dedupOptions &&
    dedupOptions.policy !== 'none' &&
    dedupOptions.pkColumns.length > 0
  ) {
    const pkIndices = dedupOptions.pkColumns
      .map((c) => session.headers.indexOf(c))
      .filter((i) => i >= 0);
    if (pkIndices.length > 0) {
      const counts = new Map<string, number>();
      const makeKey = (r: string[]) => pkIndices.map((i) => (r[i] ?? '').trim()).join(' | ');
      for (const r of cleanRows) {
        const k = makeKey(r);
        counts.set(k, (counts.get(k) ?? 0) + 1);
      }

      if (dedupOptions.policy === 'quarantine_all_dups') {
        const nextClean: string[][] = [];
        cleanRows.forEach((r, idx) => {
          const k = makeKey(r);
          if ((counts.get(k) ?? 0) > 1) {
            dedupedRows++;
            rejectedRows.push({ rowNum: idx + 2, reason: `Duplicate PK (${k})`, row: r });
          } else {
            nextClean.push(r);
          }
        });
        finalCleanRows = nextClean;
      } else if (dedupOptions.policy === 'keep_first') {
        const seen = new Set<string>();
        const nextClean: string[][] = [];
        cleanRows.forEach((r, idx) => {
          const k = makeKey(r);
          if (seen.has(k)) {
            dedupedRows++;
            rejectedRows.push({ rowNum: idx + 2, reason: `Duplicate PK kept first (${k})`, row: r });
          } else {
            seen.add(k);
            nextClean.push(r);
          }
        });
        finalCleanRows = nextClean;
      } else if (dedupOptions.policy === 'keep_last') {
        const lastIdx = new Map<string, number>();
        cleanRows.forEach((r, idx) => lastIdx.set(makeKey(r), idx));
        const nextClean: string[][] = [];
        cleanRows.forEach((r, idx) => {
          const k = makeKey(r);
          if (lastIdx.get(k) !== idx) {
            dedupedRows++;
            rejectedRows.push({ rowNum: idx + 2, reason: `Duplicate PK kept last (${k})`, row: r });
          } else {
            nextClean.push(r);
          }
        });
        finalCleanRows = nextClean;
      }
    }
  }

  return {
    cleanRows: finalCleanRows,
    rejectedRows,
    summary: {
      totalRows: limitRows,
      cleanRows: finalCleanRows.length,
      rejectedRows: rejectedRows.length,
      dedupedRows,
      coercedNulls,
      defaultedCells,
      lossyConversions,
      lossyByColumn,
      lossyApprovals,
      sampleLossyDiffs,
      unacknowledgedLossyColumns,
      abortedAtRow,
      abortReason,
      columnErrors,
    },
  };
}

export async function executeTransformAsync(params: {
  session: FileSession;
  castRules: TypeCastRule[];
  strictMode: boolean;
  yieldMs: number;
  maxRamMb: number;
  dedupOptions?: { pkColumns: string[]; policy: DedupPolicy; tieBreakerCol?: string; maxRows?: number };
  signal: { cancelled: boolean };
  onProgress: (progress: CastApplyProgress) => void;
}): Promise<{
  cleanRows: string[][];
  rejectedRows: Array<{ rowNum: number; reason: string; row: string[] }>;
  summary: CastExecutionSummary;
  elapsedMs: number;
  cancelled: boolean;
}> {
  const { session, castRules, strictMode, yieldMs, maxRamMb, dedupOptions, signal, onProgress } = params;
  const start = performance.now();

  const limitRows = dedupOptions?.maxRows ? Math.min(session.rows.length, dedupOptions.maxRows) : session.rows.length;
  const totalCols = session.headers.length;
  const totalCells = limitRows * Math.max(1, totalCols);
  const enabledRules = castRules.filter((r) => r.enabled);
  const ruleByCol = new Map(enabledRules.map((r) => [r.column, r]));
  const hasDedup = Boolean(dedupOptions && dedupOptions.policy !== 'none' && dedupOptions.pkColumns.length > 0);

  const isMemoryExpensive =
    totalCells >= 25_000 ||
    limitRows >= 3_000 ||
    session.fileSizeBytes >= 2 * 1024 * 1024 ||
    enabledRules.some((r) => r.collapseWhitespace || Boolean(r.valueMap?.trim()));

  // Adaptive batch sizing: enough chunks to show smooth live feedback on small files,
  // bounded memory batches on large datasets obeying RAM config.
  const targetChunks = isMemoryExpensive ? 24 : 8;
  const ramBoundedMax = Math.max(250, Math.min(2000, Math.floor((maxRamMb * 1024) / Math.max(1, totalCols * 4))));
  const batchSize =
    limitRows === 0
      ? 1
      : Math.max(25, Math.min(ramBoundedMax, Math.ceil(limitRows / targetChunks)));
  const totalBatches = Math.max(1, Math.ceil(limitRows / batchSize));
  const effectiveYield = isMemoryExpensive ? Math.max(8, Math.min(yieldMs, 35)) : Math.max(6, Math.min(yieldMs, 14));

  const unacknowledgedLossyColumns = castRules
    .filter(
      (r) =>
        r.enabled &&
        getLossyCastWarning(r.sourceType, r.targetType).lossy &&
        (!r.allowLossy || !(r.lossyReason || '').trim())
    )
    .map((r) => `${r.column} (${r.sourceType} → ${r.targetType})`);

  const lossyApprovals = castRules
    .filter((r) => r.enabled && getLossyCastWarning(r.sourceType, r.targetType).lossy && r.allowLossy)
    .map((r) => ({
      column: r.column,
      transition: `${r.sourceType} → ${r.targetType} (${r.targetType === 'Int64' ? r.roundingMode : 'cast'})`,
      reason: r.lossyReason || 'Approved by operator',
    }));

  const emitProgress = (patch: Partial<CastApplyProgress> & Pick<CastApplyProgress, 'status' | 'stage' | 'detail' | 'percent'>) => {
    const elapsedMs = Math.max(1, Math.round(performance.now() - start));
    const rowsProcessed = patch.rowsProcessed ?? 0;
    const rowsPerSec = elapsedMs > 0 ? Math.round((rowsProcessed / elapsedMs) * 1000) : 0;
    let estimatedRemainingMs = patch.estimatedRemainingMs ?? null;
    if (estimatedRemainingMs === null && patch.status === 'running' && rowsProcessed > 0 && rowsProcessed < limitRows) {
      const rate = rowsProcessed / elapsedMs;
      const remainingCastMs = (limitRows - rowsProcessed) / Math.max(0.001, rate);
      const dedupOverheadMs = hasDedup ? Math.max(40, elapsedMs * 0.12) : 0;
      estimatedRemainingMs = Math.max(0, Math.round(remainingCastMs + dedupOverheadMs));
    }
    onProgress({
      currentBatch: 0,
      totalBatches,
      rowsProcessed: 0,
      totalRows: limitRows,
      cellsProcessed: rowsProcessed * Math.max(1, totalCols),
      totalCells,
      elapsedMs,
      estimatedRemainingMs,
      rowsPerSec,
      cleanRowsCount: 0,
      rejectedRowsCount: 0,
      coercedNulls: 0,
      defaultedCells: 0,
      lossyConversions: 0,
      dedupedRows: 0,
      isMemoryExpensive,
      ...patch,
    });
  };

  emitProgress({
    status: 'running',
    stage: 'Stage 1/3 · Initializing Rule Index',
    detail: `Compiling ${enabledRules.length} column rule(s) across ${limitRows.toLocaleString()} rows (${totalCells.toLocaleString()} cells) · Batch size ${batchSize.toLocaleString()} rows.`,
    percent: 2,
    rowsProcessed: 0,
    estimatedRemainingMs: null,
  });
  await yieldTick(effectiveYield);

  const cleanRows: string[][] = [];
  const rejectedRows: Array<{ rowNum: number; reason: string; row: string[] }> = [];
  const columnErrors: Record<string, number> = {};
  const lossyByColumn: Record<string, number> = {};
  const sampleLossyDiffs: Array<{ rowNum: number; column: string; before: string; after: string }> = [];
  let coercedNulls = 0;
  let defaultedCells = 0;
  let lossyConversions = 0;
  let dedupedRows = 0;
  let abortedAtRow: number | undefined;
  let abortReason: string | undefined;

  const castEndPercent = hasDedup ? 88 : 98;
  const activeColSummary =
    enabledRules
      .filter((r) => r.collapseWhitespace || r.targetType !== r.sourceType || Boolean(r.valueMap?.trim()))
      .map((r) => r.column)
      .slice(0, 3)
      .join(', ') || session.headers[0] || 'all columns';

  const defaultIssues = validateAllRuleDefaults(castRules);
  if (defaultIssues.length > 0) {
    const first = defaultIssues[0];
    const msg = `Invalid default value on "${first.column}" (${first.targetType}): ${first.error}`;
    emitProgress({
      status: 'aborted',
      stage: 'Blocked · Invalid Typed Default Value',
      detail: msg,
      percent: 0,
      currentBatch: 0,
      rowsProcessed: 0,
      activeColumn: first.column,
      cleanRowsCount: 0,
      rejectedRowsCount: 0,
      coercedNulls: 0,
      defaultedCells: 0,
      lossyConversions: 0,
      estimatedRemainingMs: 0,
      abortReason: msg,
    });
    return {
      cleanRows: [],
      rejectedRows: [],
      elapsedMs: Math.max(1, Math.round(performance.now() - start)),
      cancelled: false,
      summary: {
        totalRows: limitRows,
        cleanRows: 0,
        rejectedRows: 0,
        dedupedRows: 0,
        coercedNulls: 0,
        defaultedCells: 0,
        lossyConversions: 0,
        lossyByColumn: {},
        lossyApprovals,
        sampleLossyDiffs: [],
        unacknowledgedLossyColumns,
        abortedAtRow: 1,
        abortReason: msg,
        columnErrors: {},
      },
    };
  }

  for (let batchIdx = 0; batchIdx < totalBatches; batchIdx++) {
    if (signal.cancelled) {
      const processed = Math.min(limitRows, batchIdx * batchSize);
      emitProgress({
        status: 'cancelled',
        stage: 'Cancelled by Operator',
        detail: `Stopped at Batch ${batchIdx + 1}/${totalBatches} (row ${processed.toLocaleString()} of ${limitRows.toLocaleString()}).`,
        percent: limitRows > 0 ? Math.round((processed / limitRows) * castEndPercent) : 0,
        currentBatch: batchIdx + 1,
        rowsProcessed: processed,
        activeColumn: activeColSummary,
        cleanRowsCount: cleanRows.length,
        rejectedRowsCount: rejectedRows.length,
        coercedNulls,
        defaultedCells,
        lossyConversions,
        estimatedRemainingMs: 0,
      });
      return {
        cleanRows,
        rejectedRows,
        elapsedMs: Math.round(performance.now() - start),
        cancelled: true,
        summary: {
          totalRows: processed,
          cleanRows: cleanRows.length,
          rejectedRows: rejectedRows.length,
          dedupedRows: 0,
          coercedNulls,
          defaultedCells,
          lossyConversions,
          lossyByColumn,
          lossyApprovals,
          sampleLossyDiffs,
          unacknowledgedLossyColumns,
          columnErrors,
        },
      };
    }

    const batchStart = batchIdx * batchSize;
    const batchEnd = Math.min(limitRows, batchStart + batchSize);
    let lastActiveCol = activeColSummary;

    for (let rIdx = batchStart; rIdx < batchEnd; rIdx++) {
      const row = session.rows[rIdx];
      const outRow: string[] = [];
      let rejectReason: string | null = null;

      for (let cIdx = 0; cIdx < totalCols; cIdx++) {
        const header = session.headers[cIdx];
        const raw = row[cIdx] ?? '';
        const rule = ruleByCol.get(header);
        if (!rule) {
          outRow.push(raw);
          continue;
        }
        lastActiveCol = header;
        const res = applyCastToCell(raw, rule);
        if (res.ok) {
          if (res.blankFilled) {
            defaultedCells++;
          }
          if (res.lossy) {
            lossyConversions++;
            lossyByColumn[header] = (lossyByColumn[header] ?? 0) + 1;
            if (sampleLossyDiffs.length < 12) {
              sampleLossyDiffs.push({ rowNum: rIdx + 2, column: header, before: raw, after: res.value });
            }
          }
          outRow.push(res.value);
        } else {
          columnErrors[header] = (columnErrors[header] ?? 0) + 1;
          if (rule.onFailure === 'abort_run' || strictMode) {
            abortedAtRow = rIdx + 2;
            abortReason = `Column "${header}" at row ${rIdx + 2}: ${res.reason}`;
            break;
          } else if (rule.onFailure === 'reject_row') {
            rejectReason = `${header}: ${res.reason}`;
            outRow.push(raw);
          } else if (rule.onFailure === 'default_value') {
            const defCheck = validateDefaultValueForRule(rule.defaultValue ?? '', rule);
            if (!defCheck.ok) {
              abortedAtRow = rIdx + 2;
              abortReason = `Column "${header}" invalid default: ${defCheck.error}`;
              break;
            }
            defaultedCells++;
            outRow.push(defCheck.normalized);
          } else if (rule.onFailure === 'keep_raw') {
            outRow.push(raw);
          } else {
            coercedNulls++;
            outRow.push('');
          }
        }
      }

      if (abortedAtRow !== undefined) break;
      if (rejectReason) {
        rejectedRows.push({ rowNum: rIdx + 2, reason: rejectReason, row });
      } else {
        cleanRows.push(outRow);
      }
    }

    const processedNow = abortedAtRow !== undefined ? Math.max(0, abortedAtRow - 2) : batchEnd;
    const pct =
      limitRows > 0
        ? Math.min(castEndPercent, Math.max(4, Math.round(4 + (processedNow / limitRows) * (castEndPercent - 4))))
        : castEndPercent;

    if (abortedAtRow !== undefined) {
      emitProgress({
        status: 'aborted',
        stage: `Aborted at Row ${abortedAtRow}`,
        detail: abortReason || 'Casting aborted due to strict/abort policy.',
        percent: pct,
        currentBatch: batchIdx + 1,
        rowsProcessed: processedNow,
        activeColumn: lastActiveCol,
        cleanRowsCount: cleanRows.length,
        rejectedRowsCount: rejectedRows.length,
        coercedNulls,
        defaultedCells,
        lossyConversions,
        estimatedRemainingMs: 0,
        abortReason,
      });
      break;
    }

    emitProgress({
      status: 'running',
      stage: `Stage ${hasDedup ? '2/3' : '2/2'} · Casting & Normalizing Columns`,
      detail: `Batch ${batchIdx + 1}/${totalBatches} · Rows ${(batchStart + 1).toLocaleString()}–${batchEnd.toLocaleString()} of ${limitRows.toLocaleString()} (Column focus: ${lastActiveCol})`,
      percent: pct,
      currentBatch: batchIdx + 1,
      rowsProcessed: processedNow,
      activeColumn: lastActiveCol,
      cleanRowsCount: cleanRows.length,
      rejectedRowsCount: rejectedRows.length,
      coercedNulls,
      defaultedCells,
      lossyConversions,
    });

    await yieldTick(effectiveYield);
  }

  let finalCleanRows = cleanRows;
  if (
    abortedAtRow === undefined &&
    hasDedup &&
    dedupOptions
  ) {
    emitProgress({
      status: 'running',
      stage: 'Stage 3/3 · Primary Key Deduplication',
      detail: `Evaluating ${dedupOptions.policy} across ${cleanRows.length.toLocaleString()} clean rows on [${dedupOptions.pkColumns.join(', ')}]...`,
      percent: 93,
      currentBatch: totalBatches,
      rowsProcessed: limitRows,
      activeColumn: dedupOptions.pkColumns.join(', '),
      cleanRowsCount: cleanRows.length,
      rejectedRowsCount: rejectedRows.length,
      coercedNulls,
      defaultedCells,
      lossyConversions,
      estimatedRemainingMs: 40,
    });
    await yieldTick(Math.max(4, effectiveYield));

    const pkIndices = dedupOptions.pkColumns
      .map((c) => session.headers.indexOf(c))
      .filter((i) => i >= 0);
    if (pkIndices.length > 0) {
      const counts = new Map<string, number>();
      const makeKey = (r: string[]) => pkIndices.map((i) => (r[i] ?? '').trim()).join(' | ');
      for (const r of cleanRows) {
        const k = makeKey(r);
        counts.set(k, (counts.get(k) ?? 0) + 1);
      }

      if (dedupOptions.policy === 'quarantine_all_dups') {
        const nextClean: string[][] = [];
        cleanRows.forEach((r, idx) => {
          const k = makeKey(r);
          if ((counts.get(k) ?? 0) > 1) {
            dedupedRows++;
            rejectedRows.push({ rowNum: idx + 2, reason: `Duplicate PK (${k})`, row: r });
          } else {
            nextClean.push(r);
          }
        });
        finalCleanRows = nextClean;
      } else if (dedupOptions.policy === 'keep_first') {
        const seen = new Set<string>();
        const nextClean: string[][] = [];
        cleanRows.forEach((r, idx) => {
          const k = makeKey(r);
          if (seen.has(k)) {
            dedupedRows++;
            rejectedRows.push({ rowNum: idx + 2, reason: `Duplicate PK kept first (${k})`, row: r });
          } else {
            seen.add(k);
            nextClean.push(r);
          }
        });
        finalCleanRows = nextClean;
      } else if (dedupOptions.policy === 'keep_last') {
        const lastIdx = new Map<string, number>();
        cleanRows.forEach((r, idx) => lastIdx.set(makeKey(r), idx));
        const nextClean: string[][] = [];
        cleanRows.forEach((r, idx) => {
          const k = makeKey(r);
          if (lastIdx.get(k) !== idx) {
            dedupedRows++;
            rejectedRows.push({ rowNum: idx + 2, reason: `Duplicate PK kept last (${k})`, row: r });
          } else {
            nextClean.push(r);
          }
        });
        finalCleanRows = nextClean;
      }
    }
  }

  const totalElapsedMs = Math.max(1, Math.round(performance.now() - start));
  if (abortedAtRow === undefined) {
    emitProgress({
      status: 'completed',
      stage: 'Completed · Schema & Casting Applied',
      detail: `Processed ${limitRows.toLocaleString()} rows (${totalCells.toLocaleString()} cells) across ${totalBatches} batch(es). Clean: ${finalCleanRows.length.toLocaleString()} · Rejected: ${rejectedRows.length.toLocaleString()}.`,
      percent: 100,
      currentBatch: totalBatches,
      rowsProcessed: limitRows,
      activeColumn: 'All columns complete',
      elapsedMs: totalElapsedMs,
      estimatedRemainingMs: 0,
      cleanRowsCount: finalCleanRows.length,
      rejectedRowsCount: rejectedRows.length,
      coercedNulls,
      defaultedCells,
      lossyConversions,
      dedupedRows,
    });
  }

  return {
    cleanRows: finalCleanRows,
    rejectedRows,
    elapsedMs: totalElapsedMs,
    cancelled: false,
    summary: {
      totalRows: limitRows,
      cleanRows: finalCleanRows.length,
      rejectedRows: rejectedRows.length,
      dedupedRows,
      coercedNulls,
      defaultedCells,
      lossyConversions,
      lossyByColumn,
      lossyApprovals,
      sampleLossyDiffs,
      unacknowledgedLossyColumns,
      abortedAtRow,
      abortReason,
      columnErrors,
    },
  };
}

export function serializeCsv(headers: string[], rows: string[][]): string {
  const esc = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  return [headers.map(esc).join(','), ...rows.map((r) => r.map(esc).join(','))].join('\n');
}

export function serializeJsonl(headers: string[], rows: string[][]): string {
  return rows
    .map((r) => {
      const obj: Record<string, string> = {};
      headers.forEach((h, i) => {
        obj[h] = r[i] ?? '';
      });
      return JSON.stringify(obj);
    })
    .join('\n');
}

export function buildTransformSignature(params: {
  session: FileSession;
  castRules: TypeCastRule[];
  strictMode: boolean;
  pkColumns: string[];
  dedupPolicy: DedupPolicy;
}): string {
  const { session, castRules, strictMode, pkColumns, dedupPolicy } = params;
  return JSON.stringify({
    file: session.fileName,
    sha256: session.sha256,
    rows: session.totalRows,
    strictMode,
    dedupPolicy,
    pkColumns,
    castRules,
  });
}

function escapeCsvCell(v: string): string {
  return /[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
}

function escapeXmlCell(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function sanitizeXmlTagName(raw: string, idx: number): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_.-]/g, '_');
  if (!cleaned) return `col_${idx + 1}`;
  return /^[a-zA-Z_]/.test(cleaned) ? cleaned : `_${cleaned}`;
}

function parseMaybeNestedJson(cell: string): unknown {
  const t = cell.trim();
  if ((t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'))) {
    try {
      return JSON.parse(t);
    } catch {
      return cell;
    }
  }
  return cell;
}

export async function executeExportStreamAsync(params: {
  format: 'csv' | 'json' | 'jsonl' | 'xml' | 'fwf' | 'gz';
  headers: string[];
  rows: string[][];
  yieldMs?: number;
  writableStream?: {
    write: (data: Uint8Array) => Promise<void>;
    close: () => Promise<void>;
    abort?: () => Promise<void>;
  } | null;
  signal: { cancelled: boolean };
  onProgress: (p: ExportStreamProgress) => void;
}): Promise<{
  blob: Blob | null;
  sha256: string;
  bytesWritten: number;
  elapsedMs: number;
  cancelled: boolean;
}> {
  const { format, headers, rows, yieldMs = 2, writableStream = null, signal, onProgress } = params;
  const start = performance.now();
  const totalRows = rows.length;
  const colCount = Math.max(1, headers.length);
  const chunkRows = Math.max(250, Math.min(8000, Math.floor(64000 / colCount)));
  const enc = new TextEncoder();
  const hasher = new IncrementalSha256();
  const parts: BlobPart[] = [];
  let bytesWritten = 0;
  const streamingToDisk = Boolean(writableStream);

  // Optional gzip stream pipeline for .csv.gz
  let gzipWriter: WritableStreamDefaultWriter<BufferSource> | null = null;
  let gzipDonePromise: Promise<void> | null = null;
  if (format === 'gz') {
    if (typeof CompressionStream === 'undefined') {
      throw new Error('This browser does not support CompressionStream("gzip"). Export CSV or use the Rust desktop app.');
    }
    const cs = new CompressionStream('gzip');
    gzipWriter = cs.writable.getWriter();
    const reader = cs.readable.getReader();
    gzipDonePromise = (async () => {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value && value.byteLength > 0) {
          hasher.update(value);
          bytesWritten += value.byteLength;
          if (writableStream) {
            await writableStream.write(value);
          } else {
            parts.push(new Uint8Array(value).buffer);
          }
        }
      }
    })();
  }

  const pushRawBytes = async (chunk: Uint8Array) => {
    if (chunk.byteLength === 0) return;
    if (gzipWriter) {
      const buf: Uint8Array<ArrayBuffer> =
        chunk.buffer instanceof ArrayBuffer
          ? (chunk as Uint8Array<ArrayBuffer>)
          : new Uint8Array(chunk);
      await gzipWriter.write(buf);
    } else {
      hasher.update(chunk);
      bytesWritten += chunk.byteLength;
      if (writableStream) {
        await writableStream.write(chunk);
      } else {
        parts.push(new Uint8Array(chunk).buffer);
      }
    }
  };

  const emit = (
    patch: Partial<ExportStreamProgress> & Pick<ExportStreamProgress, 'status' | 'stage' | 'detail' | 'percent'>
  ) => {
    const elapsedMs = Math.max(1, Math.round(performance.now() - start));
    const rowsWritten = patch.rowsWritten ?? 0;
    const rowsPerSec = elapsedMs > 0 ? Math.round((rowsWritten / elapsedMs) * 1000) : 0;
    let estimatedRemainingMs = patch.estimatedRemainingMs ?? null;
    if (estimatedRemainingMs === null && patch.status === 'running' && rowsWritten > 0 && rowsWritten < totalRows) {
      const rate = rowsWritten / elapsedMs;
      estimatedRemainingMs = Math.max(0, Math.round((totalRows - rowsWritten) / Math.max(0.001, rate)));
    }
    onProgress({
      rowsWritten,
      totalRows,
      bytesWritten,
      elapsedMs,
      estimatedRemainingMs,
      rowsPerSec,
      streamingToDisk,
      ...patch,
    });
  };

  try {
    // For FWF we need column widths across rows, computed in non-blocking chunks
    let fwfWidths: number[] = [];
    if (format === 'fwf') {
      fwfWidths = headers.map((h) => Math.max(h.length, 4));
      for (let i = 0; i < totalRows; i += chunkRows) {
        if (signal.cancelled) {
          if (writableStream?.abort) await writableStream.abort();
          emit({
            status: 'cancelled',
            stage: 'Export Cancelled',
            detail: `Cancelled during width scan at row ${i.toLocaleString()} of ${totalRows.toLocaleString()}.`,
            percent: 5,
            rowsWritten: 0,
            estimatedRemainingMs: 0,
          });
          return { blob: null, sha256: '', bytesWritten: 0, elapsedMs: Math.round(performance.now() - start), cancelled: true };
        }
        const end = Math.min(totalRows, i + chunkRows);
        for (let r = i; r < end; r++) {
          const row = rows[r];
          for (let c = 0; c < headers.length; c++) {
            const len = (row[c] ?? '').replace(/[\r\n]/g, ' ').length;
            if (len > fwfWidths[c]) fwfWidths[c] = len;
          }
        }
        emit({
          status: 'running',
          stage: 'Stage 1/2 · Measuring Fixed-Width Columns',
          detail: `Scanned ${end.toLocaleString()} / ${totalRows.toLocaleString()} rows for max column padding...`,
          percent: Math.round((end / Math.max(1, totalRows)) * 20),
          rowsWritten: 0,
        });
        await yieldTick(yieldMs);
      }
      fwfWidths = fwfWidths.map((w) => w + 2);
    }

    // Write file header / preamble
    const xmlTags = format === 'xml' ? headers.map((h, i) => sanitizeXmlTagName(h, i)) : [];
    if (format === 'csv' || format === 'gz') {
      await pushRawBytes(enc.encode(headers.map(escapeCsvCell).join(',') + (totalRows > 0 ? '\n' : '')));
    } else if (format === 'json') {
      await pushRawBytes(enc.encode(totalRows > 0 ? '[\n' : '[]\n'));
    } else if (format === 'xml') {
      await pushRawBytes(enc.encode('<?xml version="1.0" encoding="UTF-8"?>\n<records>\n'));
    } else if (format === 'fwf') {
      const hdrLine = headers.map((h, i) => h.padEnd(fwfWidths[i], ' ')).join('') + '\n';
      await pushRawBytes(enc.encode(hdrLine));
    }

    const startPct = format === 'fwf' ? 20 : 2;
    for (let i = 0; i < totalRows; i += chunkRows) {
      if (signal.cancelled) {
        if (gzipWriter) {
          try { await gzipWriter.abort(); } catch { /* ignore */ }
        }
        if (writableStream?.abort) {
          try { await writableStream.abort(); } catch { /* ignore */ }
        }
        emit({
          status: 'cancelled',
          stage: 'Export Cancelled by Operator',
          detail: `Stopped at row ${i.toLocaleString()} of ${totalRows.toLocaleString()} (${formatBytes(bytesWritten)} written).`,
          percent: Math.round((i / Math.max(1, totalRows)) * 95),
          rowsWritten: i,
          estimatedRemainingMs: 0,
        });
        return { blob: null, sha256: '', bytesWritten, elapsedMs: Math.round(performance.now() - start), cancelled: true };
      }

      const end = Math.min(totalRows, i + chunkRows);
      const textChunks: string[] = [];

      if (format === 'csv' || format === 'gz') {
        for (let r = i; r < end; r++) {
          const row = rows[r];
          const line = headers.map((_, ci) => escapeCsvCell(row[ci] ?? '')).join(',');
          textChunks.push(r + 1 < totalRows ? `${line}\n` : line);
        }
      } else if (format === 'jsonl') {
        for (let r = i; r < end; r++) {
          const row = rows[r];
          const obj: Record<string, string> = {};
          for (let ci = 0; ci < headers.length; ci++) obj[headers[ci]] = row[ci] ?? '';
          textChunks.push(r + 1 < totalRows ? `${JSON.stringify(obj)}\n` : JSON.stringify(obj));
        }
      } else if (format === 'json') {
        for (let r = i; r < end; r++) {
          const row = rows[r];
          const obj: Record<string, unknown> = {};
          for (let ci = 0; ci < headers.length; ci++) obj[headers[ci]] = parseMaybeNestedJson(row[ci] ?? '');
          const serialized = JSON.stringify(obj);
          textChunks.push(r + 1 < totalRows ? `  ${serialized},\n` : `  ${serialized}\n`);
        }
      } else if (format === 'xml') {
        for (let r = i; r < end; r++) {
          const row = rows[r];
          let block = '  <record>\n';
          for (let ci = 0; ci < xmlTags.length; ci++) {
            block += `    <${xmlTags[ci]}>${escapeXmlCell(row[ci] ?? '')}</${xmlTags[ci]}>\n`;
          }
          block += '  </record>\n';
          textChunks.push(block);
        }
      } else if (format === 'fwf') {
        for (let r = i; r < end; r++) {
          const row = rows[r];
          const line = headers
            .map((_, ci) => (row[ci] ?? '').replace(/[\r\n]/g, ' ').padEnd(fwfWidths[ci], ' '))
            .join('');
          textChunks.push(`${line}\n`);
        }
      }

      await pushRawBytes(enc.encode(textChunks.join('')));

      const pct = Math.min(97, Math.round(startPct + (end / Math.max(1, totalRows)) * (97 - startPct)));
      emit({
        status: 'running',
        stage: streamingToDisk ? 'Streaming Directly to Disk + Hashing SHA-256' : 'Streaming Chunked Serialization + Hashing SHA-256',
        detail: `Written ${end.toLocaleString()} / ${totalRows.toLocaleString()} rows (${formatBytes(bytesWritten)} emitted)`,
        percent: pct,
        rowsWritten: end,
      });
      await yieldTick(yieldMs);
    }

    // Write trailing wrapper
    if (format === 'json' && totalRows > 0) {
      await pushRawBytes(enc.encode(']\n'));
    } else if (format === 'xml') {
      await pushRawBytes(enc.encode('</records>\n'));
    }

    if (gzipWriter && gzipDonePromise) {
      await gzipWriter.close();
      await gzipDonePromise;
    }

    if (writableStream) {
      await writableStream.close();
    }

    const sha256 = hasher.digestHex();
    const totalElapsedMs = Math.max(1, Math.round(performance.now() - start));
    const mimeMap: Record<typeof format, string> = {
      csv: 'text/csv;charset=utf-8',
      json: 'application/json;charset=utf-8',
      jsonl: 'application/x-ndjson;charset=utf-8',
      xml: 'application/xml;charset=utf-8',
      fwf: 'text/plain;charset=utf-8',
      gz: 'application/gzip',
    };
    const blob = writableStream ? null : new Blob(parts, { type: mimeMap[format] });

    emit({
      status: 'completed',
      stage: 'Completed · Export & SHA-256 Verified',
      detail: `${totalRows.toLocaleString()} rows (${formatBytes(bytesWritten)}) written and verified.`,
      percent: 100,
      rowsWritten: totalRows,
      elapsedMs: totalElapsedMs,
      estimatedRemainingMs: 0,
    });

    return { blob, sha256, bytesWritten, elapsedMs: totalElapsedMs, cancelled: false };
  } catch (err) {
    if (writableStream?.abort) {
      try { await writableStream.abort(); } catch { /* ignore */ }
    }
    throw err;
  }
}

export function generateOverallMarkdownReport(params: {
  session: FileSession;
  pkResult: PkCheckResult | null;
  ruleResults: RuleCheckResult[];
  castSummary: CastExecutionSummary;
  appliedTemplateName?: string;
}): string {
  const { session, pkResult, ruleResults, castSummary, appliedTemplateName } = params;
  const hcPass = session.healthChecks.filter((h) => h.status === 'pass').length;
  const hcWarn = session.healthChecks.filter((h) => h.status === 'warn').length;
  const hcFail = session.healthChecks.filter((h) => h.status === 'fail').length;

  return [
    `# CleanQuery-FileScrub Run Report — ${session.fileName}`,
    ``,
    `- **Generated:** ${new Date().toISOString()}`,
    `- **Source Size:** ${formatBytes(session.fileSizeBytes)}`,
    `- **Format:** ${session.formatLabel} (\`${session.rustCrate}\`)`,
    `- **Rows / Columns:** ${session.totalRows.toLocaleString()} / ${session.totalColumns}`,
    `- **SHA-256 Lineage:** \`${session.sha256}\``,
    `- **Applied Template:** ${appliedTemplateName || 'None (Ad-hoc session rules)'}`,
    ``,
    `## 1. Engine Config Snapshot`,
    `- Max RAM Cap: ${session.configSnapshot.maxRamMb} MB`,
    `- Max File Size Guard: ${session.configSnapshot.maxFileSizeMb} MB`,
    `- Worker Threads: ${session.configSnapshot.workerThreads}`,
    `- Audit Directory: \`${session.configSnapshot.auditDir}\``,
    `- Spill Directory: \`${session.configSnapshot.spillDir}\``,
    `- Quarantine Directory: \`${session.configSnapshot.quarantineDir}\``,
    `- Strict Mode: ${session.configSnapshot.strictMode ? 'Enabled' : 'Disabled'}`,
    `- PII Audit Masking: ${session.configSnapshot.auditMaskPii ? 'Enabled' : 'Disabled'}`,
    ``,
    `## 2. Health Checks (${hcPass} Pass / ${hcWarn} Warn / ${hcFail} Fail)`,
    ...session.healthChecks.map((h) => `- **[${h.status.toUpperCase()}]** ${h.name} — ${h.metric} (${h.detail})`),
    ``,
    `## 3. Primary Key Check`,
    pkResult
      ? `- Columns: ${pkResult.columns.join(', ')}\n- Unique Keys: ${pkResult.uniqueKeys.toLocaleString()}\n- Duplicate Key Groups: ${pkResult.duplicateKeyGroups}\n- Duplicate Rows: ${pkResult.duplicateRowCount}\n- Null Key Rows: ${pkResult.nullKeyRows}`
      : `- Not executed yet.`,
    ``,
    `## 4. Custom Validation Rules`,
    ...(ruleResults.length > 0
      ? ruleResults.map((r) => `- **${r.label}** (\`${r.column}\`): ${r.passed.toLocaleString()} passed, ${r.failed.toLocaleString()} failed`)
      : ['- No custom rules executed.']),
    ``,
    `## 5. Type Casting & Enforcement Output`,
    `- Clean Rows Exportable: ${castSummary.cleanRows.toLocaleString()}`,
    `- Rejected Rows (Quarantine): ${castSummary.rejectedRows.toLocaleString()}`,
    `- Coerced to Null: ${castSummary.coercedNulls.toLocaleString()}`,
    `- Defaulted Cells: ${castSummary.defaultedCells.toLocaleString()}`,
    castSummary.abortedAtRow ? `- **Aborted at Row ${castSummary.abortedAtRow}:** ${castSummary.abortReason}` : `- Status: Completed without abort`,
    ``,
    `## 6. Column Summary`,
    `| Column | Inferred Type | Nulls | Distinct | Sample |`,
    `| --- | --- | --- | --- | --- |`,
    ...session.profiles.map(
      (p) => `| ${p.name} | ${p.inferredType} | ${p.nullCount} | ${p.distinctCount} | ${p.sampleValues.slice(0, 2).join(', ')} |`
    ),
  ].join('\n');
}
