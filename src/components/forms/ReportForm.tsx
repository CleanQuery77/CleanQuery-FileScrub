import React, { useEffect, useMemo, useState } from 'react';
import { Download, PackageCheck } from 'lucide-react';
import {
  AuditEvent,
  CachedTransformOutput,
  CastExecutionSummary,
  DedupPolicy,
  FileSession,
  PkCheckResult,
  RuleCheckResult,
  TypeCastRule,
} from '../../types';
import {
  buildTransformSignature,
  downloadTextFile,
  executeTransformAsync,
  generateOverallMarkdownReport,
} from '../../engine/fileEngine';
import { formatBytes } from '../../engine/config';
import { audit } from '../../engine/audit';

interface ReportFormProps {
  session: FileSession | null;
  pkResult: PkCheckResult | null;
  ruleResults: RuleCheckResult[];
  castRules: TypeCastRule[];
  pkColumns?: string[];
  dedupPolicy?: DedupPolicy;
  auditEvents?: AuditEvent[];
  appliedTemplateName?: string;
  cachedTransform?: CachedTransformOutput | null;
  onCacheTransform?: (next: CachedTransformOutput) => void;
}

const EMPTY_SUMMARY: CastExecutionSummary = {
  totalRows: 0,
  cleanRows: 0,
  rejectedRows: 0,
  dedupedRows: 0,
  coercedNulls: 0,
  defaultedCells: 0,
  lossyConversions: 0,
  lossyByColumn: {},
  lossyApprovals: [],
  sampleLossyDiffs: [],
  unacknowledgedLossyColumns: [],
  columnErrors: {},
};

const formAudit = audit.forForm('OverallReport');

export const ReportForm: React.FC<ReportFormProps> = ({
  session,
  pkResult,
  ruleResults,
  castRules,
  pkColumns = [],
  dedupPolicy = 'none',
  auditEvents = [],
  appliedTemplateName,
  cachedTransform = null,
  onCacheTransform,
}) => {
  const [localCache, setLocalCache] = useState<CachedTransformOutput | null>(null);
  const [computingPct, setComputingPct] = useState<number | null>(null);

  const signature = useMemo(() => {
    if (!session || !session.isTextParsed) return '';
    return buildTransformSignature({
      session,
      castRules,
      strictMode: session.configSnapshot.strictMode,
      pkColumns,
      dedupPolicy,
    });
  }, [session, castRules, pkColumns, dedupPolicy]);

  const activeCache = useMemo(() => {
    if (!signature) return null;
    if (cachedTransform && cachedTransform.signature === signature) return cachedTransform;
    if (localCache && localCache.signature === signature) return localCache;
    return null;
  }, [signature, cachedTransform, localCache]);

  useEffect(() => {
    if (!session || !session.isTextParsed || !signature || activeCache) {
      setComputingPct(null);
      return;
    }
    const signal = { cancelled: false };
    setComputingPct(5);
    void executeTransformAsync({
      session,
      castRules,
      strictMode: session.configSnapshot.strictMode,
      yieldMs: session.configSnapshot.yieldMs,
      maxRamMb: session.configSnapshot.maxRamMb,
      dedupOptions: { pkColumns, policy: dedupPolicy },
      signal,
      onProgress: (p) => {
        if (!signal.cancelled) setComputingPct(p.percent);
      },
    }).then((res) => {
      if (signal.cancelled || res.cancelled) return;
      const entry: CachedTransformOutput = {
        signature,
        cleanRows: res.cleanRows,
        rejectedRows: res.rejectedRows,
        summary: res.summary,
        elapsedMs: res.elapsedMs,
      };
      setLocalCache(entry);
      onCacheTransform?.(entry);
      setComputingPct(null);
    });
    return () => {
      signal.cancelled = true;
    };
  }, [session, signature, activeCache, castRules, pkColumns, dedupPolicy, onCacheTransform]);

  const castSummary = activeCache?.summary ?? EMPTY_SUMMARY;

  if (!session) {
    return (
      <div className="py-12 text-center space-y-2">
        <p className="text-slate-700 font-medium">Load a file to compile the end-to-end lineage, health, validation, and export report.</p>
        <p className="text-slate-500 italic">Open <strong>File → Ingest &amp; Queue</strong> from the top MDI menu bar to load a dataset.</p>
      </div>
    );
  }

  const baseName = session.fileName.replace(/\.[^.]+$/, '');
  const hcPass = session.healthChecks.filter((h) => h.status === 'pass').length;
  const hcWarn = session.healthChecks.filter((h) => h.status === 'warn').length;
  const hcFail = session.healthChecks.filter((h) => h.status === 'fail').length;

  const handleDownloadMd = () => {
    const md = generateOverallMarkdownReport({ session, pkResult, ruleResults, castSummary, appliedTemplateName });
    downloadTextFile(`${baseName}_report.md`, md, 'text/markdown;charset=utf-8');
    formAudit.action(`Downloaded overall Markdown report for "${session.fileName}".`);
  };

  const handleDownloadJson = () => {
    const payload = {
      generatedAt: new Date().toISOString(),
      file: {
        name: session.fileName,
        sizeBytes: session.fileSizeBytes,
        sha256: session.sha256,
        format: session.formatLabel,
        rustCrate: session.rustCrate,
        rows: session.totalRows,
        columns: session.totalColumns,
      },
      appliedTemplate: appliedTemplateName ?? null,
      configSnapshot: session.configSnapshot,
      deduplication: { policy: dedupPolicy, columns: pkColumns, dedupedRows: castSummary.dedupedRows },
      healthChecks: session.healthChecks,
      primaryKeyCheck: pkResult,
      customRuleResults: ruleResults,
      castSummary,
    };
    downloadTextFile(`${baseName}_report.json`, JSON.stringify(payload, null, 2), 'application/json');
    formAudit.action(`Downloaded overall JSON report for "${session.fileName}".`);
  };

  const handleDownloadBundle = () => {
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
      deduplication: { policy: dedupPolicy, columns: pkColumns, dedupedRows: castSummary.dedupedRows },
      healthChecks: session.healthChecks,
      primaryKeyCheck: pkResult,
      customRuleResults: ruleResults,
      castSummary,
      lossyApprovals: castSummary.lossyApprovals,
      auditTrail: auditEvents,
      rustNote: 'Desktop Rust builds package this as a tamper-evident signed .zip archive (Ed25519 signature + hash chain).',
    };
    downloadTextFile(`${baseName}_audit_bundle.json`, JSON.stringify(bundle, null, 2), 'application/json');
    formAudit.action(`Downloaded audit bundle for "${session.fileName}" (${auditEvents.length} events).`);
  };

  return (
    <div className="space-y-5 text-[13px]">
      {computingPct !== null && (
        <div className="p-3 bg-emerald-50/50 border border-emerald-200 rounded-md flex items-center justify-between gap-3 text-[12px] text-[#065f46]">
          <span>Compiling transformation metrics asynchronously...</span>
          <span className="font-mono font-semibold tabular-nums">{computingPct}%</span>
        </div>
      )}

      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-3">
        <div>
          <h3 className="text-[15px] font-semibold text-slate-900">End-to-End File Run Report</h3>
          <div className="text-[12px] text-slate-500 font-mono tabular-nums mt-0.5 break-all">
            {session.fileName} · {formatBytes(session.fileSizeBytes)} · SHA-256: {session.sha256.slice(0, 20)}...
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleDownloadMd}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 rounded-md text-[12px] font-medium text-slate-800 hover:bg-slate-50"
          >
            <Download className="w-3.5 h-3.5" />
            Markdown
          </button>
          <button
            type="button"
            onClick={handleDownloadBundle}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 rounded-md text-[12px] font-medium text-slate-800 hover:bg-slate-50"
          >
            <PackageCheck className="w-3.5 h-3.5" />
            Audit Bundle
          </button>
          <button
            type="button"
            onClick={handleDownloadJson}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#047857] text-white rounded-md text-[12px] font-medium hover:bg-[#065f46] transition-colors"
          >
            <Download className="w-3.5 h-3.5" />
            JSON Report
          </button>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="space-y-2">
          <div className="text-[12px] font-semibold text-[#065f46]">01. Ingestion &amp; Config Snapshot</div>
          <dl className="text-[12px] divide-y divide-slate-100">
            <div className="py-1.5 flex justify-between gap-3">
              <dt className="text-slate-500">Format Adapter</dt>
              <dd className="font-mono text-slate-900 text-right">{session.rustCrate}</dd>
            </div>
            <div className="py-1.5 flex justify-between gap-3">
              <dt className="text-slate-500">Dimensions</dt>
              <dd className="font-mono tabular-nums text-slate-900">{session.totalRows.toLocaleString()} rows × {session.totalColumns} cols</dd>
            </div>
            <div className="py-1.5 flex justify-between gap-3">
              <dt className="text-slate-500">RAM Budget Cap</dt>
              <dd className="font-mono tabular-nums text-slate-900">{session.configSnapshot.maxRamMb.toLocaleString()} MB</dd>
            </div>
            <div className="py-1.5 flex justify-between gap-3">
              <dt className="text-slate-500">Audit Dir</dt>
              <dd className="font-mono text-slate-900">{session.configSnapshot.auditDir}</dd>
            </div>
            <div className="py-1.5 flex justify-between gap-3">
              <dt className="text-slate-500">Applied Template</dt>
              <dd className="text-slate-900">{appliedTemplateName || 'None (Ad-hoc)'}</dd>
            </div>
          </dl>
        </div>

        <div className="space-y-2">
          <div className="text-[12px] font-semibold text-[#065f46]">02. Verification &amp; Transformation Outcome</div>
          <dl className="text-[12px] divide-y divide-slate-100">
            <div className="py-1.5 flex justify-between gap-3">
              <dt className="text-slate-500">Health Checks</dt>
              <dd className="font-mono tabular-nums text-slate-900">
                <span className="text-emerald-700">{hcPass} pass</span> · <span className="text-amber-700">{hcWarn} warn</span> · <span className="text-red-700">{hcFail} fail</span>
              </dd>
            </div>
            <div className="py-1.5 flex justify-between gap-3">
              <dt className="text-slate-500">Primary Key Check</dt>
              <dd className="font-mono tabular-nums text-slate-900">
                {pkResult ? `${pkResult.duplicateRowCount} dup rows / ${pkResult.nullKeyRows} nulls` : 'Not run'}
              </dd>
            </div>
            <div className="py-1.5 flex justify-between gap-3">
              <dt className="text-slate-500">Deduplication Policy</dt>
              <dd className="font-mono tabular-nums text-slate-900">
                {dedupPolicy} ({castSummary.dedupedRows.toLocaleString()} dropped)
              </dd>
            </div>
            <div className="py-1.5 flex justify-between gap-3">
              <dt className="text-slate-500">Custom Rules</dt>
              <dd className="font-mono tabular-nums text-slate-900">{ruleResults.length} evaluated</dd>
            </div>
            <div className="py-1.5 flex justify-between gap-3">
              <dt className="text-slate-500">Clean Exportable Rows</dt>
              <dd className="font-mono tabular-nums text-emerald-700 font-medium">{castSummary.cleanRows.toLocaleString()}</dd>
            </div>
            <div className="py-1.5 flex justify-between gap-3">
              <dt className="text-slate-500">Quarantined / Coerced</dt>
              <dd className="font-mono tabular-nums text-slate-900">{castSummary.rejectedRows.toLocaleString()} rej / {castSummary.coercedNulls.toLocaleString()} null</dd>
            </div>
          </dl>
        </div>
      </div>

      {castSummary.lossyApprovals.length > 0 && (
        <div className="border-t border-slate-200 pt-3 space-y-1.5">
          <div className="text-[12px] font-semibold text-slate-800">Lossy Conversion Sign-Offs</div>
          <div className="text-[12px] divide-y divide-slate-100">
            {castSummary.lossyApprovals.map((a) => (
              <div key={a.column} className="py-1.5 flex flex-wrap justify-between gap-2">
                <span className="font-mono text-slate-900">{a.column} ({a.transition})</span>
                <span className="text-slate-600">{a.reason}</span>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="border-t border-slate-200 pt-3">
        <div className="text-[12px] font-semibold text-[#065f46] mb-2">Full SHA-256 Lineage Fingerprint</div>
        <div className="p-2.5 bg-emerald-50/40 border border-emerald-200/80 rounded font-mono text-[11px] text-slate-800 break-all">
          {session.sha256}
        </div>
      </div>
    </div>
  );
};
