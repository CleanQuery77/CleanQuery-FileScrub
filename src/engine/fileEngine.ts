import {
  CastApplyProgress,
  CastExecutionSummary,
  ColumnProfile,
  CustomValidationRule,
  DataType,
  DedupPolicy,
  EngineConfig,
  FileSession,
  HealthCheckItem,
  LookupTable,
  PkCheckResult,
  RuleCheckResult,
  TypeCastRule,
} from '../types';
import { computeChunkSizeBytes, formatBytes } from './config';
import { detectFormat } from './formats';
import { parseValueMap } from './governance';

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
  onProgress: (info: { bytesRead: number; totalBytes: number; rowsParsed: number; chunkSizeBytes: number; effectiveYieldMs: number; elapsedMs: number }) => void;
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
    const headBuf = await file.slice(0, Math.min(4096, totalBytes)).arrayBuffer();
    const headBytes = new Uint8Array(headBuf);
    const magicBytesHex = bytesToHex(headBytes, 16);
    const sha256 = await computeSha256Hex(headBuf);
    const elapsedMs = Math.round(performance.now() - start);
    onProgress({ bytesRead: headBuf.byteLength, totalBytes, rowsParsed: 0, chunkSizeBytes, effectiveYieldMs: config.yieldMs, elapsedMs });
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
          onProgress({
            bytesRead: Math.min(totalBytes, decompressedBytes),
            totalBytes,
            rowsParsed: Math.floor(decompressedBytes / 80),
            chunkSizeBytes,
            effectiveYieldMs: config.yieldMs,
            elapsedMs: Math.round(performance.now() - start),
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

  // Chunked streaming text read using File.slice() with adaptive backpressure
  const decoder = new TextDecoder('utf-8', { fatal: false });
  const readableBytes = sourceBlob.size;
  let offset = 0;
  let fullText = '';
  let hasBom = false;
  let rowsEstimate = 0;
  let chunkCounter = 0;
  let effectiveYieldMs = config.yieldMs;
  const maxBrowserTextBytes = 25 * 1024 * 1024;

  while (offset < readableBytes && offset < maxBrowserTextBytes) {
    if (signal.cancelled) {
      onCheckpoint?.(offset, rowsEstimate);
      throw new Error('Ingestion cancelled by user.');
    }
    const tickStart = performance.now();
    const end = Math.min(readableBytes, offset + chunkSizeBytes);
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

    // Adaptive backpressure: slow yield gently if a single slice took > 18ms
    const sliceMs = performance.now() - tickStart;
    if (sliceMs > 18) effectiveYieldMs = Math.min(200, Math.round(config.yieldMs + sliceMs));
    else effectiveYieldMs = config.yieldMs;

    if (chunkCounter % 8 === 0) {
      onCheckpoint?.(offset, rowsEstimate);
    }

    onProgress({
      bytesRead: isGzip ? Math.min(totalBytes, Math.round((offset / Math.max(1, readableBytes)) * totalBytes)) : offset,
      totalBytes,
      rowsParsed: rowsEstimate,
      chunkSizeBytes,
      effectiveYieldMs,
      elapsedMs: Math.round(performance.now() - start),
    });

    await yieldTick(effectiveYieldMs);
  }

  if (hasBom && fullText.charCodeAt(0) === 0xfeff) {
    fullText = fullText.slice(1);
  }

  const truncatedForBrowser = readableBytes > maxBrowserTextBytes || (isGzip && readableBytes >= maxBrowserTextBytes);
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

  const hashBuf = await file.slice(0, Math.min(totalBytes, 8 * 1024 * 1024)).arrayBuffer();
  const sha256 = await computeSha256Hex(hashBuf);
  const profiles = buildProfiles(headers, rows);
  const encodingNote = truncatedForBrowser
    ? `Sampled first 25 MB (${rows.length.toLocaleString()} rows) in browser safely; native Rust engine streams all ${formatBytes(totalBytes)} via ${format.rustCrate}.`
    : 'Valid UTF-8 text stream parsed cleanly in configured slices.';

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
    const parts = indices.map((i) => (row[i] ?? '').trim());
    if (parts.some((p) => p === '')) {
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

export function runCustomRules(
  session: FileSession,
  rules: CustomValidationRule[],
  lookupTables: LookupTable[] = []
): RuleCheckResult[] {
  const lookupMap = new Map(
    lookupTables.map((t) => [t.id, new Set(t.values.map((v) => v.trim().toLowerCase()))])
  );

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
          sampleFailures: [{ rowNum: 0, value: '', reason: `Column "${rule.column}" not found in active file.` }],
        };
      }

      let compiledRegex: RegExp | null = null;
      if (rule.type === 'regex') {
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
                .map((x) => x.trim().toLowerCase())
                .filter(Boolean)
            )
          : null;

      const thenColIdx = rule.type === 'conditional' && rule.paramB ? session.headers.indexOf(rule.paramB) : -1;
      const compareColIdx = rule.type === 'compare' && rule.paramB ? session.headers.indexOf(rule.paramB) : -1;
      const lookupSet = rule.type === 'lookup' ? lookupMap.get(rule.paramA) : undefined;

      const parseNumeric = (s: string): number => {
        const cleaned = s.trim().replace(/[$,()\s]/g, '');
        if (cleaned === '') return NaN;
        const neg = s.trim().startsWith('(') && s.trim().endsWith(')');
        const n = Number(cleaned);
        return Number.isNaN(n) ? NaN : neg ? -Math.abs(n) : n;
      };

      session.rows.forEach((row, idx) => {
        const raw = row[colIdx] ?? '';
        const val = raw.trim();
        let ok = true;
        let reason = '';

        if (rule.type === 'not_null') {
          ok = val !== '' && val.toLowerCase() !== 'null' && val.toLowerCase() !== 'n/a';
          reason = 'Empty or null value';
        } else if (rule.type === 'regex' && compiledRegex) {
          ok = val === '' || compiledRegex.test(val);
          reason = `Did not match /${rule.paramA}/`;
        } else if (rule.type === 'min_max') {
          const num = parseNumeric(val);
          const min = rule.paramA !== '' ? Number(rule.paramA) : -Infinity;
          const max = rule.paramB && rule.paramB !== '' ? Number(rule.paramB) : Infinity;
          ok = val !== '' && !Number.isNaN(num) && num >= min && num <= max;
          reason = `Outside range [${rule.paramA || '-∞'}, ${rule.paramB || '∞'}]`;
        } else if (rule.type === 'enum' && enumSet) {
          ok = enumSet.has(val.toLowerCase());
          reason = `Not in allowed set (${rule.paramA})`;
        } else if (rule.type === 'length') {
          const min = rule.paramA !== '' ? Number(rule.paramA) : 0;
          const max = rule.paramB && rule.paramB !== '' ? Number(rule.paramB) : Infinity;
          ok = val.length >= min && val.length <= max;
          reason = `Length ${val.length} outside [${min}, ${max === Infinity ? '∞' : max}]`;
        } else if (rule.type === 'conditional') {
          // WHEN column == paramA THEN paramB(col) satisfies paramC (not_null | gt0 | lt0 | eq)
          if (val.toLowerCase() === rule.paramA.trim().toLowerCase()) {
            const targetVal = thenColIdx >= 0 ? (row[thenColIdx] ?? '').trim() : '';
            const op = rule.paramC || 'not_null';
            if (op === 'not_null') {
              ok = targetVal !== '' && targetVal.toLowerCase() !== 'null' && targetVal.toLowerCase() !== 'n/a';
              reason = `When ${rule.column}="${rule.paramA}", ${rule.paramB} must not be null`;
            } else if (op === 'gt0') {
              const n = parseNumeric(targetVal);
              ok = !Number.isNaN(n) && n > 0;
              reason = `When ${rule.column}="${rule.paramA}", ${rule.paramB} must be > 0`;
            } else if (op === 'lt0') {
              const n = parseNumeric(targetVal);
              ok = !Number.isNaN(n) && n < 0;
              reason = `When ${rule.column}="${rule.paramA}", ${rule.paramB} must be < 0`;
            } else if (op === 'eq') {
              ok = targetVal.toLowerCase() === (rule.paramD ?? '').trim().toLowerCase();
              reason = `When ${rule.column}="${rule.paramA}", ${rule.paramB} must equal "${rule.paramD ?? ''}"`;
            }
          }
        } else if (rule.type === 'compare') {
          // Cross-column comparison: column (op: paramA) paramB
          const rhs = compareColIdx >= 0 ? (row[compareColIdx] ?? '').trim() : '';
          const op = rule.paramA || '>=';
          const nA = parseNumeric(val);
          const nB = parseNumeric(rhs);
          const useNum = !Number.isNaN(nA) && !Number.isNaN(nB);
          if (op === '>=') ok = useNum ? nA >= nB : val >= rhs;
          else if (op === '<=') ok = useNum ? nA <= nB : val <= rhs;
          else if (op === '>') ok = useNum ? nA > nB : val > rhs;
          else if (op === '<') ok = useNum ? nA < nB : val < rhs;
          else if (op === '==') ok = useNum ? nA === nB : val.toLowerCase() === rhs.toLowerCase();
          else if (op === '!=') ok = useNum ? nA !== nB : val.toLowerCase() !== rhs.toLowerCase();
          reason = `Failed ${rule.column} (${val || '∅'}) ${op} ${rule.paramB} (${rhs || '∅'})`;
        } else if (rule.type === 'lookup') {
          if (!lookupSet) {
            ok = false;
            reason = 'Referenced lookup table not loaded';
          } else {
            ok = val !== '' && lookupSet.has(val.toLowerCase());
            reason = `"${val || '∅'}" not found in lookup table`;
          }
        }

        if (ok) passed++;
        else {
          failed++;
          if (sampleFailures.length < 8) {
            sampleFailures.push({ rowNum: idx + 2, value: raw || '(empty)', reason });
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
    trueTokens: 'true,1,yes,y',
    falseTokens: 'false,0,no,n',
  }));
}

export function collapseMultiSpaces(value: string): string {
  return value.replace(/[ \t\u00A0]{2,}/g, ' ');
}

export function applyCastToCell(
  rawValue: string,
  rule: TypeCastRule
): { value: string; ok: boolean; lossy?: boolean; reason?: string } {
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
  if (val === '' || val.toLowerCase() === 'null' || val.toLowerCase() === 'n/a') {
    if (rule.targetType === 'String' && val === '') return { value: '', ok: true };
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
    const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(val);
    if (iso) {
      const droppedTime = rule.targetType === 'Date' && val.length > 10;
      return {
        value: rule.targetType === 'Date' ? `${iso[1]}-${iso[2]}-${iso[3]}` : `${iso[1]}-${iso[2]}-${iso[3]}T00:00:00Z`,
        ok: true,
        lossy: droppedTime,
      };
    }
    const slash = /^(\d{2})[/-](\d{2})[/-](\d{4})$/.exec(val);
    if (slash) {
      const a = Number(slash[1]);
      const b = Number(slash[2]);
      const y = slash[3];
      let m = a;
      let d = b;
      if (rule.dateFormat === 'DD/MM/YYYY' || (rule.dateFormat === 'auto' && a > 12)) {
        d = a;
        m = b;
      }
      if (m >= 1 && m <= 12 && d >= 1 && d <= 31) {
        const out = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
        return { value: rule.targetType === 'Date' ? out : `${out}T00:00:00Z`, ok: true };
      }
    }
    return { value: rawValue, ok: false, reason: `Invalid date "${rawValue}"` };
  }

  return { value: val, ok: true };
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

  for (let rIdx = 0; rIdx < limitRows; rIdx++) {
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
          defaultedCells++;
          outRow.push(rule.defaultValue);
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
            defaultedCells++;
            outRow.push(rule.defaultValue);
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
