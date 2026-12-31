import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Download, FlaskConical, PackageCheck, ShieldCheck, XCircle } from 'lucide-react';
import {
  AuditEvent,
  CachedTransformOutput,
  CastApplyProgress,
  DedupPolicy,
  EngineConfig,
  ExportStreamProgress,
  FileSession,
  PkCheckResult,
  RuleCheckResult,
  TypeCastRule,
} from '../../types';
import {
  buildTransformSignature,
  downloadTextFile,
  executeExportStreamAsync,
  executeTransform,
  executeTransformAsync,
  formatRejectionBreakdown,
  serializeCsv,
} from '../../engine/fileEngine';
import { buildMinimalXlsxBlob } from '../../engine/sampleDataGenerator';
import { IncrementalSha256, tokenizeCellValue } from '../../engine/governance';
import { formatBytes } from '../../engine/config';
import { audit } from '../../engine/audit';

type ExportFormatId =
  | 'csv'
  | 'parquet'
  | 'json'
  | 'jsonl'
  | 'xlsx'
  | 'delta'
  | 'iceberg'
  | 'avro'
  | 'orc'
  | 'xml'
  | 'feather'
  | 'gz'
  | 'zst'
  | 'fwf'
  | 'sqlite';

const EXPORT_FORMAT_OPTIONS: Array<{ id: ExportFormatId; label: string; browserNative: boolean }> = [
  { id: 'csv', label: 'CSV (.csv)', browserNative: true },
  { id: 'json', label: 'JSON (.json)', browserNative: true },
  { id: 'jsonl', label: 'JSONL / NDJSON (.jsonl)', browserNative: true },
  { id: 'xlsx', label: 'Microsoft Excel (.xlsx)', browserNative: true },
  { id: 'xml', label: 'XML (.xml)', browserNative: true },
  { id: 'fwf', label: 'Fixed-Width / Mainframe Flat File (.fwf)', browserNative: true },
  { id: 'gz', label: 'Compressed Stream — Gzip (.csv.gz)', browserNative: true },
  { id: 'parquet', label: 'Apache Parquet (.parquet — Rust Desktop/CLI)', browserNative: false },
  { id: 'delta', label: 'Delta Lake (folder — Rust Desktop/CLI)', browserNative: false },
  { id: 'iceberg', label: 'Apache Iceberg (folder — Rust Desktop/CLI)', browserNative: false },
  { id: 'avro', label: 'Apache Avro (.avro — Rust Desktop/CLI)', browserNative: false },
  { id: 'orc', label: 'Apache ORC (.orc — Rust Desktop/CLI)', browserNative: false },
  { id: 'feather', label: 'Feather / Apache Arrow (.feather — Rust Desktop/CLI)', browserNative: false },
  { id: 'zst', label: 'Compressed Stream — Zstd (.csv.zst — Rust Desktop/CLI)', browserNative: false },
  { id: 'sqlite', label: 'SQLite Database (.sqlite — Rust Desktop/CLI)', browserNative: false },
];

async function computeBytesSha256Streamed(bytes: Uint8Array): Promise<string> {
  const hasher = new IncrementalSha256();
  const CHUNK = 512 * 1024;
  for (let off = 0; off < bytes.length; off += CHUNK) {
    hasher.update(bytes.subarray(off, Math.min(bytes.length, off + CHUNK)));
    if (off + CHUNK < bytes.length) {
      await new Promise((r) => setTimeout(r, 0));
    }
  }
  return hasher.digestHex();
}

function downloadBlob(fileName: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function formatDurationMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return 'Calculating...';
  if (ms < 1000) return `${Math.max(1, Math.round(ms))} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const m = Math.floor(ms / 60_000);
  const s = Math.round((ms % 60_000) / 1000);
  return `${m}m ${s}s`;
}

interface ExportFormProps {
  session: FileSession | null;
  config: EngineConfig;
  castRules: TypeCastRule[];
  pkColumns: string[];
  dedupPolicy: DedupPolicy;
  auditEvents: AuditEvent[];
  appliedTemplateName?: string;
  pkResult: PkCheckResult | null;
  ruleResults: RuleCheckResult[];
  cachedTransform: CachedTransformOutput | null;
  onCacheTransform: (next: CachedTransformOutput) => void;
}

interface DryRunEstimate {
  sampleRows: number;
  sampleMs: number;
  projectedTotalMs: number;
  projectedRejected: number;
  projectedDeduped: number;
  projectedLossy: number;
}

const formAudit = audit.forForm('ExportCleaned');

export const ExportForm: React.FC<ExportFormProps> = ({
  session,
  config,
  castRules,
  pkColumns,
  dedupPolicy,
  auditEvents,
  appliedTemplateName,
  pkResult,
  ruleResults,
  cachedTransform,
  onCacheTransform,
}) => {
  const [format, setFormat] = useState<ExportFormatId>('csv');
  const [exportedNote, setExportedNote] = useState<string | null>(null);
  const [verifiedHash, setVerifiedHash] = useState<{ fileName: string; sha256: string; rows: number } | null>(null);
  const [dryRun, setDryRun] = useState<DryRunEstimate | null>(null);
  const [prepProgress, setPrepProgress] = useState<CastApplyProgress | null>(null);
  const [exportProgress, setExportProgress] = useState<ExportStreamProgress | null>(null);
  const [localResult, setLocalResult] = useState<CachedTransformOutput | null>(null);

  const prepCancelRef = useRef<{ cancelled: boolean }>({ cancelled: false });
  const exportCancelRef = useRef<{ cancelled: boolean }>({ cancelled: false });

  const signature = useMemo(() => {
    if (!session || !session.isTextParsed) return '';
    return buildTransformSignature({
      session,
      castRules,
      strictMode: config.strictMode,
      pkColumns,
      dedupPolicy,
    });
  }, [session, castRules, config.strictMode, pkColumns, dedupPolicy]);

  const activeResult = useMemo(() => {
    if (!signature) return null;
    if (cachedTransform && cachedTransform.signature === signature) return cachedTransform;
    if (localResult && localResult.signature === signature) return localResult;
    return null;
  }, [signature, cachedTransform, localResult]);

  // If schema/cast wasn't applied yet (or rules changed), run async chunked prep without blocking UI
  useEffect(() => {
    if (!session || !session.isTextParsed || !signature) return;
    if (cachedTransform && cachedTransform.signature === signature) {
      setPrepProgress(null);
      return;
    }
    if (localResult && localResult.signature === signature) {
      setPrepProgress(null);
      return;
    }

    const cancelToken = { cancelled: false };
    prepCancelRef.current = cancelToken;

    void executeTransformAsync({
      session,
      castRules,
      strictMode: config.strictMode,
      yieldMs: config.yieldMs,
      maxRamMb: config.maxRamMb,
      dedupOptions: { pkColumns, policy: dedupPolicy },
      signal: cancelToken,
      onProgress: (p) => {
        if (!cancelToken.cancelled) setPrepProgress(p);
      },
    }).then((res) => {
      if (cancelToken.cancelled || res.cancelled) return;
      const cached: CachedTransformOutput = {
        signature,
        cleanRows: res.cleanRows,
        rejectedRows: res.rejectedRows,
        summary: res.summary,
        elapsedMs: res.elapsedMs,
      };
      setLocalResult(cached);
      onCacheTransform(cached);
      setPrepProgress(null);
    });

    return () => {
      cancelToken.cancelled = true;
    };
  }, [session, signature, castRules, config.strictMode, config.yieldMs, config.maxRamMb, pkColumns, dedupPolicy, cachedTransform, localResult, onCacheTransform]);

  if (!session || !session.isTextParsed) {
    return (
      <div className="py-12 text-center space-y-2">
        <p className="text-slate-700 font-medium">Load a parsed file to run casting enforcement and download the cleaned output.</p>
        {!session && (
          <p className="text-slate-500 italic">Open <strong>File → Ingest &amp; Queue</strong> from the top MDI menu bar to load a dataset.</p>
        )}
      </div>
    );
  }

  if (!activeResult) {
    const pct = Math.min(100, Math.max(2, prepProgress?.percent ?? 5));
    return (
      <div className="py-8 max-w-2xl mx-auto space-y-4">
        <div className="p-4 border border-[#10B981]/50 bg-emerald-50/40 rounded-md space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h3 className="text-[14px] font-semibold text-slate-900">
                Preparing Clean Export Buffer (Non-Blocking Chunked Pass)
              </h3>
              <p className="text-[12px] text-slate-600">
                {prepProgress?.stage ?? 'Initializing chunked transformation...'}
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                prepCancelRef.current.cancelled = true;
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 bg-white text-slate-700 text-[12px] font-medium rounded-md hover:bg-slate-50"
            >
              <XCircle className="w-3.5 h-3.5" />
              Cancel
            </button>
          </div>
          <div className="relative w-full h-7 bg-slate-700 border border-slate-600 rounded-md overflow-hidden shadow-inner">
            <div className="h-full bg-[#047857] transition-all duration-150" style={{ width: `${pct}%` }} />
            <div className="absolute inset-0 flex items-center justify-center px-3 text-[13px] font-bold text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)] tracking-wide pointer-events-none truncate">
              {pct}% — {(prepProgress?.rowsProcessed ?? 0).toLocaleString()} / {session.totalRows.toLocaleString()} rows
            </div>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] font-mono text-slate-700 tabular-nums">
            <span>{pct}% · {(prepProgress?.rowsProcessed ?? 0).toLocaleString()} / {session.totalRows.toLocaleString()} rows</span>
            <span>Elapsed: {formatDurationMs(prepProgress?.elapsedMs)} · ETA: {formatDurationMs(prepProgress?.estimatedRemainingMs)}</span>
          </div>
        </div>
      </div>
    );
  }

  const baseName = session.fileName.replace(/\.[^.]+$/, '');
  const { summary, cleanRows, rejectedRows } = activeResult;
  const blockedByLossyConsent = summary.unacknowledgedLossyColumns.length > 0;
  const piiColumns = session.profiles.filter((p) => Boolean(p.piiSuspect));
  const isExporting = exportProgress?.status === 'running';
  const renameMap = new Map(
    castRules
      .filter((r) => r.renameTo && r.renameTo.trim() && r.renameTo.trim() !== r.column)
      .map((r) => [r.column, r.renameTo!.trim()])
  );
  const outputHeaders = session.headers.map((h) => renameMap.get(h) ?? h);

  const handleDryRun = () => {
    const sampleRows = Math.min(session.rows.length, Math.max(50, Math.min(5000, Math.floor(session.rows.length * 0.1))));
    const t0 = performance.now();
    const est = executeTransform(session, castRules, config.strictMode, {
      pkColumns,
      policy: dedupPolicy,
      maxRows: sampleRows,
    });
    const sampleMs = Math.max(1, Math.round(performance.now() - t0));
    const factor = session.rows.length / Math.max(1, sampleRows);
    const next: DryRunEstimate = {
      sampleRows,
      sampleMs,
      projectedTotalMs: Math.round(sampleMs * factor),
      projectedRejected: Math.round(est.summary.rejectedRows * factor),
      projectedDeduped: Math.round(est.summary.dedupedRows * factor),
      projectedLossy: Math.round(est.summary.lossyConversions * factor),
    };
    setDryRun(next);
    formAudit.info(
      `Dry-run estimate on ${sampleRows} sample rows (${sampleMs} ms): projected ~${next.projectedTotalMs} ms, ${next.projectedRejected} rejected, ${next.projectedDeduped} deduped, ${next.projectedLossy} lossy.`
    );
  };

  const selectedOption = EXPORT_FORMAT_OPTIONS.find((o) => o.id === format) ?? EXPORT_FORMAT_OPTIONS[0];

  const handleDownloadCleaned = async () => {
    if (summary.abortedAtRow !== undefined || blockedByLossyConsent || isExporting) return;
    if (!selectedOption.browserNative) {
      setExportedNote(
        `${selectedOption.label} is written natively by the Rust Desktop App / CLI (run Export Rust ZIP and select "${format}" on the Export form, or pass --format ${format}).`
      );
      return;
    }

    exportCancelRef.current = { cancelled: false };
    setExportedNote(null);

    try {
      let outName = format === 'gz' ? `${baseName}_cleaned.csv.gz` : `${baseName}_cleaned.${format}`;
      let outputSha256 = '';

      if (format === 'xlsx') {
        setExportProgress({
          status: 'running',
          stage: 'Building OOXML Workbook (.xlsx)',
          detail: `Packaging ${cleanRows.length.toLocaleString()} rows into spreadsheet XML...`,
          percent: 35,
          rowsWritten: 0,
          totalRows: cleanRows.length,
          bytesWritten: 0,
          elapsedMs: 1,
          estimatedRemainingMs: null,
          rowsPerSec: 0,
          streamingToDisk: false,
        });
        const t0 = performance.now();
        const blob = await buildMinimalXlsxBlob(outputHeaders, cleanRows, {
          signal: exportCancelRef.current,
          onProgress: (percent, rowsWritten, stage) => {
            const elapsedMs = Math.max(1, Math.round(performance.now() - t0));
            const rps = Math.round((rowsWritten / elapsedMs) * 1000);
            const eta =
              rowsWritten > 0 && rowsWritten < cleanRows.length
                ? Math.round(((cleanRows.length - rowsWritten) / Math.max(1, rowsWritten)) * elapsedMs)
                : null;
            setExportProgress({
              status: 'running',
              stage,
              detail: `${rowsWritten.toLocaleString()} / ${cleanRows.length.toLocaleString()} rows serialized...`,
              percent,
              rowsWritten,
              totalRows: cleanRows.length,
              bytesWritten: 0,
              elapsedMs,
              estimatedRemainingMs: eta,
              rowsPerSec: rps,
              streamingToDisk: false,
            });
          },
        });
        const bytes = new Uint8Array(await blob.arrayBuffer());
        outputSha256 = await computeBytesSha256Streamed(bytes);
        downloadBlob(outName, blob);
        const elapsedMs = Math.max(1, Math.round(performance.now() - t0));
        setExportProgress({
          status: 'completed',
          stage: 'Completed · Export & SHA-256 Verified',
          detail: `${cleanRows.length.toLocaleString()} rows (${formatBytes(bytes.byteLength)}) packaged and verified.`,
          percent: 100,
          rowsWritten: cleanRows.length,
          totalRows: cleanRows.length,
          bytesWritten: bytes.byteLength,
          elapsedMs,
          estimatedRemainingMs: 0,
          rowsPerSec: Math.round((cleanRows.length / elapsedMs) * 1000),
          streamingToDisk: false,
        });
      } else {
        const streamFormat = (
          format === 'json' ||
          format === 'jsonl' ||
          format === 'xml' ||
          format === 'fwf' ||
          format === 'gz'
            ? format
            : 'csv'
        ) as 'csv' | 'json' | 'jsonl' | 'xml' | 'fwf' | 'gz';
        const res = await executeExportStreamAsync({
          format: streamFormat,
          headers: outputHeaders,
          rows: cleanRows,
          yieldMs: config.yieldMs,
          writableStream: null,
          signal: exportCancelRef.current,
          onProgress: (p) => setExportProgress(p),
        });
        if (res.cancelled || !res.blob) {
          setExportedNote('Export cancelled by operator.');
          return;
        }
        outputSha256 = res.sha256;
        downloadBlob(outName, res.blob);
      }

      setVerifiedHash({ fileName: outName, sha256: outputSha256, rows: cleanRows.length });
      formAudit.action(
        `Exported & verified "${outName}" (${cleanRows.length} rows, ${rejectedRows.length} rejected, ${summary.dedupedRows} deduped, ${summary.lossyConversions} lossy, output SHA-256 ${outputSha256.slice(0, 16)}...).`
      );
      if (rejectedRows.length > 0) {
        formAudit.warn(
          `Export excluded ${rejectedRows.length.toLocaleString()} rejected row(s) grouped by reason: ${formatRejectionBreakdown(rejectedRows)}`,
          'E-REJ-GRP'
        );
      }

      if (config.exportChecksumSidecar) {
        const manifest = {
          outputFile: outName,
          outputSha256,
          outputRows: cleanRows.length,
          sourceFile: session.fileName,
          sourceSha256: session.sha256,
          dedupPolicy,
          dedupColumns: pkColumns,
          cleanRows: summary.cleanRows,
          rejectedRows: summary.rejectedRows,
          dedupedRows: summary.dedupedRows,
          lossyConversions: summary.lossyConversions,
          lossyByColumn: summary.lossyByColumn,
          lossyApprovals: summary.lossyApprovals,
          exportedAt: new Date().toISOString(),
          configSnapshot: config,
        };
        downloadTextFile(`${outName}.manifest.json`, JSON.stringify(manifest, null, 2), 'application/json');
        formAudit.info(`Wrote lineage manifest sidecar "${outName}.manifest.json".`);
      }
      setExportedNote(
        `Downloaded & SHA-256 verified ${outName}${config.exportChecksumSidecar ? ' + manifest sidecar' : ''}.`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setExportProgress((prev) =>
        prev
          ? { ...prev, status: 'error', stage: 'Export Failed', detail: msg, estimatedRemainingMs: 0 }
          : null
      );
      setExportedNote(`Export failed: ${msg}`);
    }
  };

  const handleDownloadQuarantine = async () => {
    const headers = ['source_row_num', 'rejection_reason', ...outputHeaders];
    const rows = rejectedRows.map((r) => [String(r.rowNum), r.reason, ...r.row]);
    const outName = `${baseName}_quarantine.csv`;
    if (rows.length > 5000) {
      exportCancelRef.current = { cancelled: false };
      const res = await executeExportStreamAsync({
        format: 'csv',
        headers,
        rows,
        yieldMs: config.yieldMs,
        signal: exportCancelRef.current,
        onProgress: (p) => setExportProgress(p),
      });
      if (!res.cancelled && res.blob) downloadBlob(outName, res.blob);
    } else {
      downloadTextFile(outName, serializeCsv(headers, rows), 'text/csv;charset=utf-8');
    }
    formAudit.action(
      `Exported quarantine dead-letter file "${outName}" (${rejectedRows.length} rows). Reasons: ${formatRejectionBreakdown(rejectedRows)}`
    );
    setExportedNote(`Downloaded ${outName} (${rejectedRows.length} rejected rows).`);
  };

  const handleDownloadMaskedSample = () => {
    const maxSample = Math.min(500, cleanRows.length);
    const piiMap = new Map<number, (typeof session.profiles)[number]['piiSuspect']>();
    session.profiles.forEach((p) => {
      if (p.piiSuspect) piiMap.set(p.index, p.piiSuspect);
    });
    const maskedRows = cleanRows.slice(0, maxSample).map((row) =>
      row.map((cell, idx) => {
        const pii = piiMap.get(idx);
        return pii ? tokenizeCellValue(cell, pii) : cell;
      })
    );
    const outName = `${baseName}_qa_masked_sample.csv`;
    downloadTextFile(outName, serializeCsv(outputHeaders, maskedRows), 'text/csv;charset=utf-8');
    formAudit.action(
      `Exported masked QA sample "${outName}" (${maskedRows.length} rows, ${piiMap.size} PII column(s) tokenized).`
    );
    setExportedNote(`Downloaded masked QA sample ${outName} (${maskedRows.length} rows).`);
  };

  const handleDownloadAuditBundle = () => {
    const bundle = {
      bundleFormat: 'cleanquery-filescrub-audit-bundle-v1',
      generatedAt: new Date().toISOString(),
      source: {
        fileName: session.fileName,
        sizeBytes: session.fileSizeBytes,
        sha256: session.sha256,
        formatLabel: session.formatLabel,
        rustCrate: session.rustCrate,
        totalRows: session.totalRows,
        totalColumns: session.totalColumns,
      },
      appliedTemplate: appliedTemplateName ?? null,
      configSnapshot: session.configSnapshot,
      deduplication: { policy: dedupPolicy, columns: pkColumns, dedupedRows: summary.dedupedRows },
      healthChecks: session.healthChecks,
      primaryKeyCheck: pkResult,
      customRuleResults: ruleResults,
      castSummary: summary,
      lossyApprovals: summary.lossyApprovals,
      verifiedExport: verifiedHash,
      auditTrail: auditEvents,
      rustNote: 'Desktop Rust builds package this as a tamper-evident signed .zip archive (Ed25519 signature + hash chain).',
    };
    const outName = `${baseName}_audit_bundle.json`;
    downloadTextFile(outName, JSON.stringify(bundle, null, 2), 'application/json');
    formAudit.action(`Exported governance audit bundle "${outName}" (${auditEvents.length} events).`);
    setExportedNote(`Downloaded audit bundle ${outName} (${auditEvents.length} logged events).`);
  };

  return (
    <div className="space-y-5 text-[13px]">
      {summary.abortedAtRow !== undefined && (
        <div className="p-3.5 bg-red-50 border border-red-200 rounded-md text-red-900 space-y-1">
          <div className="font-semibold">Run Aborted at Row {summary.abortedAtRow} (Strict / Abort Policy)</div>
          <div className="font-mono text-[12px]">{summary.abortReason}</div>
          <div className="text-[12px]">Adjust the column failure policy or disable Strict Mode in Engine Config to continue exporting.</div>
        </div>
      )}

      {blockedByLossyConsent && (
        <div className="p-3.5 bg-amber-50 border border-amber-200 rounded-md text-amber-950 space-y-1">
          <div className="font-semibold">Approval Sign-Off Required for Lossy Conversions</div>
          <p className="text-[12px]">
            Open <strong>Schema &amp; Cast</strong>, check &ldquo;I am OK with potential data loss&rdquo;, AND enter a non-empty approval reason for:{' '}
            <span className="font-mono">{summary.unacknowledgedLossyColumns.join(', ')}</span>.
          </p>
        </div>
      )}

      <div className="grid grid-cols-2 sm:grid-cols-6 gap-4 pb-4 border-b border-slate-200">
        <div>
          <div className="text-[11px] text-slate-500">Clean Rows Ready</div>
          <div className="font-mono text-[18px] font-semibold text-emerald-700 tabular-nums">{summary.cleanRows.toLocaleString()}</div>
        </div>
        <div>
          <div className="text-[11px] text-slate-500">Rejected</div>
          <div className={`font-mono text-[18px] font-semibold tabular-nums ${summary.rejectedRows > 0 ? 'text-red-700' : 'text-slate-900'}`}>
            {summary.rejectedRows.toLocaleString()}
          </div>
        </div>
        <div>
          <div className="text-[11px] text-slate-500">Deduped ({dedupPolicy})</div>
          <div className={`font-mono text-[18px] font-semibold tabular-nums ${summary.dedupedRows > 0 ? 'text-[#047857]' : 'text-slate-900'}`}>
            {summary.dedupedRows.toLocaleString()}
          </div>
        </div>
        <div>
          <div className="text-[11px] text-slate-500">Lossy Cells</div>
          <div className={`font-mono text-[18px] font-semibold tabular-nums ${summary.lossyConversions > 0 ? 'text-amber-700' : 'text-slate-900'}`}>
            {summary.lossyConversions.toLocaleString()}
          </div>
        </div>
        <div>
          <div className="text-[11px] text-slate-500">Coerced Null</div>
          <div className="font-mono text-[18px] font-semibold text-amber-700 tabular-nums">{summary.coercedNulls.toLocaleString()}</div>
        </div>
        <div>
          <div className="text-[11px] text-slate-500">Defaulted</div>
          <div className="font-mono text-[18px] font-semibold text-slate-900 tabular-nums">{summary.defaultedCells.toLocaleString()}</div>
        </div>
      </div>

      {/* Streaming Export Progress Panel */}
      {exportProgress && exportProgress.status !== 'idle' && (
        <div
          className={`border rounded-md p-3.5 space-y-2 ${
            exportProgress.status === 'error'
              ? 'bg-red-50/70 border-red-300'
              : exportProgress.status === 'cancelled'
                ? 'bg-amber-50/70 border-amber-300'
                : 'bg-emerald-50/50 border-emerald-200'
          }`}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-slate-900">{exportProgress.stage}</span>
            <span className="font-mono text-[12px] font-semibold text-[#047857] tabular-nums">
              {exportProgress.percent}% ({exportProgress.rowsWritten.toLocaleString()} / {exportProgress.totalRows.toLocaleString()} rows)
            </span>
          </div>
          <div className="relative w-full h-7 bg-slate-700 border border-slate-600 rounded-md overflow-hidden shadow-inner">
            <div
              className={`h-full transition-all duration-150 ${
                exportProgress.status === 'error'
                  ? 'bg-red-600'
                  : exportProgress.status === 'cancelled'
                    ? 'bg-amber-600'
                    : 'bg-[#047857]'
              }`}
              style={{ width: `${Math.min(100, Math.max(0, exportProgress.percent))}%` }}
            />
            <div className="absolute inset-0 flex items-center justify-center px-3 text-[13px] font-bold text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)] tracking-wide pointer-events-none truncate">
              {Math.round(exportProgress.percent)}% — {exportProgress.rowsWritten.toLocaleString()} / {exportProgress.totalRows.toLocaleString()} rows ({formatBytes(exportProgress.bytesWritten)})
            </div>
          </div>
          <div className="text-[12px] text-slate-700">{exportProgress.detail}</div>
          <div className="flex flex-wrap items-center gap-4 text-[11.5px] font-mono text-slate-700 tabular-nums">
            <span>Size: {formatBytes(exportProgress.bytesWritten)}</span>
            <span>Elapsed: {formatDurationMs(exportProgress.elapsedMs)}</span>
            <span>
              {exportProgress.status === 'running' ? 'Approx Remaining' : 'Total Time'}:{' '}
              {exportProgress.status === 'running'
                ? formatDurationMs(exportProgress.estimatedRemainingMs)
                : formatDurationMs(exportProgress.elapsedMs)}
            </span>
            <span>Speed: {exportProgress.rowsPerSec.toLocaleString()} rows/s</span>
          </div>
        </div>
      )}

      {/* Dry-Run Estimate Panel */}
      {dryRun && (
        <div className="border border-slate-200 rounded-md p-3 bg-slate-50 flex flex-wrap items-center justify-between gap-3 text-[12px]">
          <div className="font-medium text-slate-900">
            Dry-Run Estimate (sampled {dryRun.sampleRows.toLocaleString()} rows in {dryRun.sampleMs} ms)
          </div>
          <div className="font-mono tabular-nums text-slate-700">
            ~{dryRun.projectedTotalMs} ms full · ~{dryRun.projectedRejected} rej · ~{dryRun.projectedDeduped} dedup · ~{dryRun.projectedLossy} lossy
          </div>
        </div>
      )}

      {/* Lossy Approvals Audit Table */}
      {summary.lossyApprovals.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-[12px] font-semibold text-[#065f46]">Signed-Off Lossy Conversions</div>
          <div className="border border-emerald-200/80 rounded overflow-hidden">
            <table className="w-full text-left border-collapse text-[12px]">
              <thead>
                <tr className="bg-emerald-50/50 border-b border-emerald-200/80 text-[#065f46]">
                  <th className="py-1.5 px-3 font-medium">Column</th>
                  <th className="py-1.5 px-3 font-medium">Transition</th>
                  <th className="py-1.5 px-3 font-medium">Approval Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {summary.lossyApprovals.map((a) => (
                  <tr key={a.column}>
                    <td className="py-1.5 px-3 font-mono text-slate-900">{a.column}</td>
                    <td className="py-1.5 px-3 font-mono text-amber-700">{a.transition}</td>
                    <td className="py-1.5 px-3 text-slate-700">{a.reason}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {summary.sampleLossyDiffs.length > 0 && (
        <div className="space-y-1.5">
          <div className="text-[12px] font-semibold text-slate-800">Sample Lossy Conversion Diffs</div>
          <div className="border border-slate-200 rounded divide-y divide-slate-100 text-[11.5px] font-mono tabular-nums">
            {summary.sampleLossyDiffs.slice(0, 6).map((d, i) => (
              <div key={i} className="px-2.5 py-1 flex items-center justify-between gap-3">
                <span className="text-slate-500">Row {d.rowNum} · {d.column}</span>
                <span>
                  <span className="text-slate-600">{d.before}</span>
                  <span className="text-slate-400 mx-1.5">→</span>
                  <span className="text-amber-700 font-medium">{d.after}</span>
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {Object.keys(summary.columnErrors).length > 0 && (
        <div className="space-y-1.5">
          <div className="text-[12px] font-semibold text-slate-800">Cast Issues by Column</div>
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-1 text-[12px] font-mono tabular-nums">
            {Object.entries(summary.columnErrors).map(([col, cnt]) => (
              <div key={col} className="flex items-center justify-between border-b border-slate-100 py-1">
                <span className="text-slate-700 truncate">{col}</span>
                <span className="text-amber-700 font-medium">{cnt}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Format + Primary Export Actions */}
      <div className="flex flex-wrap items-center justify-between gap-4 pt-2">
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="export-format-select" className="text-[12px] font-medium text-slate-700">
            Output Format (any input → any output):
          </label>
          <select
            id="export-format-select"
            value={format}
            onChange={(e) => {
              setFormat(e.target.value as ExportFormatId);
              setExportedNote(null);
            }}
            className="px-3 py-1.5 text-[12px] font-medium bg-white border border-slate-300 rounded-md text-slate-800 focus:outline-none focus:ring-2 focus:ring-[#047857]/40"
          >
            {EXPORT_FORMAT_OPTIONS.map((opt) => (
              <option key={opt.id} value={opt.id}>
                {opt.label}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleDryRun}
            className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 text-slate-700 text-[12px] font-medium rounded-md hover:bg-slate-50"
          >
            <FlaskConical className="w-3.5 h-3.5" />
            Dry-Run Estimate (10%)
          </button>
          {rejectedRows.length > 0 && (
            <button
              type="button"
              onClick={() => void handleDownloadQuarantine()}
              className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 text-slate-800 text-[12px] font-medium rounded-md hover:bg-slate-50"
            >
              <Download className="w-3.5 h-3.5" />
              Quarantine ({rejectedRows.length.toLocaleString()})
            </button>
          )}
          {isExporting && (
            <button
              type="button"
              onClick={() => {
                exportCancelRef.current.cancelled = true;
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 border border-amber-300 bg-amber-50 text-amber-900 text-[12px] font-medium rounded-md hover:bg-amber-100"
            >
              <XCircle className="w-3.5 h-3.5" />
              Cancel Export
            </button>
          )}
          <button
            type="button"
            disabled={summary.abortedAtRow !== undefined || blockedByLossyConsent || isExporting}
            onClick={() => void handleDownloadCleaned()}
            className="inline-flex items-center gap-1.5 px-4 py-2 bg-[#047857] text-white text-[12px] font-medium rounded-md hover:bg-[#065f46] disabled:opacity-40 transition-colors"
          >
            <Download className="w-3.5 h-3.5" />
            {isExporting ? 'Streaming & Hashing...' : 'Download Cleaned File'}
          </button>
        </div>
      </div>

      {/* Governance & Safe Sharing Exports */}
      <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-200">
        <div className="text-[12px] text-slate-500">
          Safe sharing &amp; compliance exports ({piiColumns.length} PII column{piiColumns.length === 1 ? '' : 's'} detected):
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleDownloadMaskedSample}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 text-slate-700 text-[12px] font-medium rounded-md hover:bg-slate-50"
          >
            <ShieldCheck className="w-3.5 h-3.5" />
            Masked QA Sample (500 rows)
          </button>
          <button
            type="button"
            onClick={handleDownloadAuditBundle}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 text-slate-700 text-[12px] font-medium rounded-md hover:bg-slate-50"
          >
            <PackageCheck className="w-3.5 h-3.5" />
            Audit Bundle (.json)
          </button>
        </div>
      </div>

      {verifiedHash && (
        <div className="p-2.5 bg-emerald-50/50 border border-[#10B981]/40 rounded text-[11.5px] font-mono text-slate-800 space-y-0.5 break-all">
          <div className="font-sans font-semibold text-[#065f46]">
            Atomic Output Verified — {verifiedHash.fileName} ({verifiedHash.rows.toLocaleString()} rows)
          </div>
          <div>Output SHA-256: {verifiedHash.sha256}</div>
          <div className="font-sans text-[11px] text-slate-500">
            Desktop Rust streams to <span className="font-mono">.tmp</span> via a 1 MB buffer + incremental SHA-256, fsyncs, and atomically renames into place.
          </div>
        </div>
      )}

      {config.exportChecksumSidecar && (
        <p className="text-[12px] text-slate-500">
          Config enforces writing a companion <span className="font-mono">.manifest.json</span> sidecar with source/output SHA-256 lineage, dedup policy, lossy approvals, and config snapshot. Original file stays untouched (read-only lock: {config.readOnlySource ? 'ON' : 'OFF'}).
        </p>
      )}

      {exportedNote && (
        <div className="p-2.5 bg-emerald-50 border border-emerald-200 rounded text-[12px] text-emerald-800">{exportedNote}</div>
      )}
    </div>
  );
};
