import JSZip from 'jszip';

export interface SampleDataset {
  headers: string[];
  rows: string[][];
}

export function generateSampleDatasetRows(rowCount = 2000, bad = false): SampleDataset {
  const headers = [
    'order_id',
    'line_no',
    'customer_name',
    'customer_email',
    'amount',
    'order_date',
    'status',
    'is_priority',
    'nested_payload',
  ];
  const statuses = ['settled', 'pending', 'refunded', 'hold'];
  const rows: string[][] = [];

  for (let i = 1; i <= rowCount; i++) {
    let orderId = `ORD-${String(i).padStart(5, '0')}`;
    let lineNo = String((i % 3) + 1);
    let name = `Customer ${i}`;
    let email = `user${i}@example.com`;
    let amount = (19.5 + ((i * 37) % 1500) / 3.0).toFixed(2);
    const month = String((i % 12) + 1).padStart(2, '0');
    const day = String((i % 28) + 1).padStart(2, '0');
    let date = `2025-${month}-${day}`;
    let status = statuses[i % statuses.length];
    let priority = i % 4 === 0 ? 'true' : 'false';

    if (bad) {
      switch (i % 10) {
        case 0:
          orderId = `ORD-${String(Math.max(1, i - 1)).padStart(5, '0')}`;
          lineNo = '1';
          break;
        case 1:
          name = `  Customer   ${i}  `;
          email = `not-an-email-${i}`;
          break;
        case 2:
          amount = 'INVALID_AMT';
          break;
        case 3:
          email = '';
          date = '2025-99-45';
          break;
        case 4:
          status = 'UNKNOWN_STATE';
          priority = 'maybe';
          break;
        default:
          break;
      }
    }

    // 5-level nesting: order -> customer -> address -> geo -> precision
    const nested = JSON.stringify({
      order: {
        id: orderId,
        customer: {
          tier: i % 5 === 0 ? 'enterprise' : 'standard',
          address: {
            country: bad && i % 13 === 0 ? '' : 'US',
            city: `City${i % 40}`,
            geo: {
              lat: Number((37.0 + (i % 100) * 0.01).toFixed(4)),
              lng: Number((-122.0 + (i % 100) * 0.01).toFixed(4)),
              precision: {
                source: bad && i % 17 === 0 ? 'corrupt_gps' : 'rooftop',
                confidence: bad && i % 17 === 0 ? -1.0 : 0.98,
              },
            },
          },
        },
      },
    });

    rows.push([orderId, lineNo, name, email, amount, date, status, priority, nested]);
  }

  return { headers, rows };
}

function escapeDelimited(val: string, delim: string): string {
  if (val.includes(delim) || val.includes('"') || val.includes('\n') || val.includes('\r')) {
    return `"${val.replace(/"/g, '""')}"`;
  }
  return val;
}

export function serializeDelimited(headers: string[], rows: string[][], delim: string): string {
  const lines = [headers.map((h) => escapeDelimited(h, delim)).join(delim)];
  for (const r of rows) {
    lines.push(headers.map((_, i) => escapeDelimited(r[i] ?? '', delim)).join(delim));
  }
  return lines.join('\n') + '\n';
}

function parseMaybeNested(cell: string): unknown {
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

export function serializeJson(headers: string[], rows: string[][]): string {
  const objs = rows.map((r) => {
    const obj: Record<string, unknown> = {};
    headers.forEach((h, i) => {
      obj[h] = parseMaybeNested(r[i] ?? '');
    });
    return obj;
  });
  return JSON.stringify(objs, null, 2) + '\n';
}

export function serializeJsonlNested(headers: string[], rows: string[][]): string {
  return (
    rows
      .map((r) => {
        const obj: Record<string, unknown> = {};
        headers.forEach((h, i) => {
          obj[h] = parseMaybeNested(r[i] ?? '');
        });
        return JSON.stringify(obj);
      })
      .join('\n') + '\n'
  );
}

function xmlEscape(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function sanitizeXmlTag(raw: string, idx: number): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_.-]/g, '_');
  if (!cleaned) return `col_${idx + 1}`;
  return /^[a-zA-Z_]/.test(cleaned) ? cleaned : `_${cleaned}`;
}

export function serializeXml(headers: string[], rows: string[][]): string {
  const tags = headers.map((h, i) => sanitizeXmlTag(h, i));
  const parts: string[] = ['<?xml version="1.0" encoding="UTF-8"?>\n<records>\n'];
  for (const r of rows) {
    parts.push('  <record>\n');
    for (let i = 0; i < tags.length; i++) {
      const val = r[i] ?? '';
      if (tags[i] === 'nested_payload') {
        try {
          const parsed = JSON.parse(val);
          const o = parsed.order;
          const c = o.customer;
          const a = c.address;
          const g = a.geo;
          const p = g.precision;
          parts.push(
            `    <order id="${xmlEscape(String(o.id))}">` +
              `<customer tier="${xmlEscape(String(c.tier))}">` +
              `<address country="${xmlEscape(String(a.country))}" city="${xmlEscape(String(a.city))}">` +
              `<geo lat="${g.lat}" lng="${g.lng}">` +
              `<precision source="${xmlEscape(String(p.source))}" confidence="${p.confidence}" />` +
              `</geo></address></customer></order>\n`
          );
          continue;
        } catch {
          // fallback to flat text tag
        }
      }
      parts.push(`    <${tags[i]}>${xmlEscape(val)}</${tags[i]}>\n`);
    }
    parts.push('  </record>\n');
  }
  parts.push('</records>\n');
  return parts.join('');
}

export function serializeFwf(headers: string[], rows: string[][]): string {
  const widths = headers.map((h) => Math.max(h.length, 4));
  for (const r of rows) {
    for (let i = 0; i < headers.length; i++) {
      const len = (r[i] ?? '').replace(/[\r\n]/g, ' ').length;
      if (len > widths[i]) widths[i] = len;
    }
  }
  const padded = widths.map((w) => w + 2);
  const lines: string[] = [headers.map((h, i) => h.padEnd(padded[i], ' ')).join('')];
  for (const r of rows) {
    lines.push(
      headers
        .map((_, i) => (r[i] ?? '').replace(/[\r\n]/g, ' ').padEnd(padded[i], ' '))
        .join('')
    );
  }
  return lines.join('\n') + '\n';
}

export async function gzipCompressString(text: string): Promise<Uint8Array | null> {
  if (typeof CompressionStream === 'undefined') return null;
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  const ab = await new Response(stream).arrayBuffer();
  return new Uint8Array(ab);
}

/** Builds a minimal valid OOXML .xlsx spreadsheet (using JSZip) directly in the browser. */
export const EXCEL_MAX_ROWS_PER_SHEET = 1_048_575; // 1,048,576 minus 1 header row
export const EXCEL_MAX_COLS = 16_384;
export const EXCEL_MAX_CELL_CHARS = 32_767;

function sanitizeExcelCell(raw: string): string {
  if (raw.length <= EXCEL_MAX_CELL_CHARS) return raw;
  return `${raw.slice(0, EXCEL_MAX_CELL_CHARS - 12)}…[truncated]`;
}

/** Builds a valid OOXML .xlsx spreadsheet (using JSZip), auto-splitting >1,048,575 rows across multiple sheets. */
export async function buildMinimalXlsxBlob(
  headers: string[],
  rows: string[][],
  opts?: {
    signal?: { cancelled: boolean };
    onProgress?: (percent: number, rowsWritten: number, stage: string) => void;
  }
): Promise<Blob> {
  if (headers.length > EXCEL_MAX_COLS) {
    throw new Error(
      `Excel allows at most ${EXCEL_MAX_COLS.toLocaleString()} columns per sheet (file has ${headers.length.toLocaleString()}). Export CSV or Parquet for ultra-wide schemas.`
    );
  }
  const zip = new JSZip();
  const totalRows = rows.length;
  const sheetCount = Math.max(1, Math.ceil(totalRows / EXCEL_MAX_ROWS_PER_SHEET));

  const overrides: string[] = [
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
  ];
  const sheetXmlTags: string[] = [];
  const wbRels: string[] = [];

  for (let s = 0; s < sheetCount; s++) {
    const num = s + 1;
    const sheetName = sheetCount === 1 ? 'CleanedData' : `Data_${num}`;
    overrides.push(
      `<Override PartName="/xl/worksheets/sheet${num}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
    );
    sheetXmlTags.push(`<sheet name="${sheetName}" sheetId="${num}" r:id="rId${num}"/>`);
    wbRels.push(
      `<Relationship Id="rId${num}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${num}.xml"/>`
    );
  }

  zip.file(
    '[Content_Types].xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  ${overrides.join('\n  ')}
</Types>`
  );
  zip.file(
    '_rels/.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`
  );
  zip.file(
    'xl/workbook.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets>${sheetXmlTags.join('')}</sheets>
</workbook>`
  );
  zip.file(
    'xl/_rels/workbook.xml.rels',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  ${wbRels.join('\n  ')}
</Relationships>`
  );

  const colLetters = headers.map((_, idx) => {
    let n = idx + 1;
    let s = '';
    while (n > 0) {
      const rem = (n - 1) % 26;
      s = String.fromCharCode(65 + rem) + s;
      n = Math.floor((n - 1) / 26);
    }
    return s;
  });

  const escapedHeaders = headers.map((h) => xmlEscape(sanitizeExcelCell(h)));
  let writtenGlobal = 0;

  for (let s = 0; s < sheetCount; s++) {
    const startIdx = s * EXCEL_MAX_ROWS_PER_SHEET;
    const endIdx = Math.min(totalRows, startIdx + EXCEL_MAX_ROWS_PER_SHEET);
    const sheetParts: string[] = [
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>\n',
    ];

    sheetParts.push('<row r="1">');
    for (let c = 0; c < headers.length; c++) {
      sheetParts.push(`<c r="${colLetters[c]}1" t="inlineStr"><is><t xml:space="preserve">${escapedHeaders[c]}</t></is></c>`);
    }
    sheetParts.push('</row>\n');

    for (let r = startIdx; r < endIdx; r++) {
      if (opts?.signal?.cancelled) {
        throw new Error('Export cancelled by operator.');
      }
      const excelRowNum = r - startIdx + 2;
      sheetParts.push(`<row r="${excelRowNum}">`);
      const row = rows[r];
      for (let c = 0; c < headers.length; c++) {
        const val = xmlEscape(sanitizeExcelCell(row[c] ?? ''));
        sheetParts.push(
          `<c r="${colLetters[c]}${excelRowNum}" t="inlineStr"><is><t xml:space="preserve">${val}</t></is></c>`
        );
      }
      sheetParts.push('</row>\n');
      writtenGlobal++;
      if (writtenGlobal % 5000 === 0) {
        const pct = Math.min(82, Math.max(5, Math.round((writtenGlobal / Math.max(1, totalRows)) * 82)));
        opts?.onProgress?.(
          pct,
          writtenGlobal,
          `Writing Worksheet ${s + 1}/${sheetCount} (${writtenGlobal.toLocaleString()} rows)...`
        );
        await new Promise((res) => setTimeout(res, 0));
      }
    }

    sheetParts.push('</sheetData></worksheet>');
    zip.file(`xl/worksheets/sheet${s + 1}.xml`, sheetParts.join(''));
  }

  opts?.onProgress?.(85, totalRows, `Compressing .xlsx OOXML archive (${sheetCount} sheet${sheetCount > 1 ? 's' : ''})...`);
  return zip.generateAsync({
    type: 'blob',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    compression: 'DEFLATE',
  });
}

export async function addSampleDataFolder(root: JSZip, rowCount = 2000): Promise<number> {
  let count = 0;
  for (const [tag, isBad] of [
    ['good', false],
    ['bad', true],
  ] as const) {
    const { headers, rows } = generateSampleDatasetRows(rowCount, isBad);

    const csv = serializeDelimited(headers, rows, ',');
    root.file(`sample_data/sample_${tag}.csv`, csv);
    count++;

    root.file(`sample_data/sample_${tag}.tsv`, serializeDelimited(headers, rows, '\t'));
    count++;

    root.file(`sample_data/sample_${tag}.psv`, serializeDelimited(headers, rows, '|'));
    count++;

    root.file(`sample_data/sample_${tag}.json`, serializeJson(headers, rows));
    count++;

    root.file(`sample_data/sample_${tag}.jsonl`, serializeJsonlNested(headers, rows));
    count++;

    root.file(`sample_data/sample_${tag}.xml`, serializeXml(headers, rows));
    count++;

    root.file(`sample_data/sample_${tag}.fwf`, serializeFwf(headers, rows));
    count++;

    const xlsxBlob = await buildMinimalXlsxBlob(headers, rows);
    root.file(`sample_data/sample_${tag}.xlsx`, await xlsxBlob.arrayBuffer());
    count++;

    const gz = await gzipCompressString(csv);
    if (gz) {
      root.file(`sample_data/sample_${tag}.csv.gz`, gz);
      count++;
    }

    const innerZip = new JSZip();
    innerZip.file(`sample_${tag}.csv`, csv);
    const zipBuf = await innerZip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' });
    root.file(`sample_data/sample_${tag}.zip`, zipBuf);
    count++;
  }

  root.file(
    'sample_data/README.txt',
    [
      'CleanQuery-FileScrub Sample Data Suite (2,000 rows, Good & Bad, 5-level nested)',
      '===============================================================================',
      'Included right here (ready to test immediately):',
      '  - orders_sample.csv (250-row starter ledger for Load Sample Dataset)',
      '  - sample_good.csv / sample_bad.csv',
      '  - sample_good.tsv / sample_bad.tsv',
      '  - sample_good.psv / sample_bad.psv',
      '  - sample_good.json / sample_bad.json (5-level nested: order -> customer -> address -> geo -> precision)',
      '  - sample_good.jsonl / sample_bad.jsonl (5-level nested)',
      '  - sample_good.xml / sample_bad.xml (5-level nested XML hierarchy)',
      '  - sample_good.fwf / sample_bad.fwf (Fixed-Width / Mainframe Flat File)',
      '  - sample_good.xlsx / sample_bad.xlsx (Microsoft Excel)',
      '  - sample_good.csv.gz / sample_bad.csv.gz (Gzip compressed stream)',
      '  - sample_good.zip / sample_bad.zip (ZIP compressed archive)',
      '',
      'To generate the remaining native binary formats (2,000 rows each, good & bad):',
      '  .parquet, .avro, .orc, .feather, .csv.zst, .sqlite, delta_good/delta_bad, iceberg_good/iceberg_bad',
      '',
      'Run EITHER:',
      '  1) Click "Generate All Sample Files (2,000 rows, Good & Bad)" inside the desktop app Ingest form, OR',
      '  2) Run in terminal:',
      '     cargo run --release -p cleanquery-cli -- generate-samples --out sample_data --rows 2000',
    ].join('\n')
  );
  count++;

  return count;
}
