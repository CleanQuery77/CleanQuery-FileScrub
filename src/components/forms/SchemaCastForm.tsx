import React, { useState } from 'react';
import { CastApplyProgress, DataType, DateFormatOption, FileSession, OnCastFailure, RoundingMode, TypeCastRule } from '../../types';
import {
  formatDateFromParts,
  getDefaultValueHint,
  getLossyCastWarning,
  previewCastCell,
  validateAllRuleDefaults,
  validateDefaultValueForRule,
} from '../../engine/fileEngine';

interface SchemaCastFormProps {
  session: FileSession | null;
  castRules: TypeCastRule[];
  strictMode: boolean;
  appliedTemplateName?: string;
  castProgress: CastApplyProgress | null;
  rulesDirtyAfterApply: boolean;
  onUpdateCastRule: (column: string, patch: Partial<TypeCastRule>) => void;
  onUpdateAllCastRules: (patch: Partial<TypeCastRule>) => void;
  onApplyCastRules: () => void;
  onCancelCastApply: () => void;
}

function formatDurationMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return 'Calculating...';
  if (ms < 1000) return `${Math.max(1, Math.round(ms))} ms`;
  const secs = ms / 1000;
  if (secs < 60) return `${secs.toFixed(1)}s`;
  const mins = Math.floor(secs / 60);
  const rem = Math.round(secs % 60);
  return `${mins}m ${rem}s`;
}

const DATA_TYPES: DataType[] = ['String', 'Int64', 'Float64', 'Decimal', 'Boolean', 'Date', 'Timestamp'];

const FAILURE_POLICIES: Array<{ value: OnCastFailure; label: string }> = [
  { value: 'coerce_null', label: 'Coerce to Null' },
  { value: 'reject_row', label: 'Reject Row (Quarantine)' },
  { value: 'default_value', label: 'Use Default Value' },
  { value: 'keep_raw', label: 'Keep Raw & Flag' },
  { value: 'abort_run', label: 'Abort Run' },
];

const ROUNDING_MODES: Array<{ value: RoundingMode; label: string }> = [
  { value: 'round', label: 'Round nearest (42.6 → 43)' },
  { value: 'truncate', label: 'Truncate toward 0 (42.9 → 42)' },
  { value: 'floor', label: 'Floor down (-42.1 → -43)' },
  { value: 'ceil', label: 'Ceiling up (42.1 → 43)' },
];

const DATE_FORMATS: Array<{ value: DateFormatOption; label: string }> = [
  { value: 'auto', label: 'Auto (Output YYYY-MM-DD, accept all formats)' },
  { value: 'YYYY-MM-DD', label: 'YYYY-MM-DD (e.g. 2026-01-15)' },
  { value: 'MM/DD/YYYY', label: 'MM/DD/YYYY (e.g. 01/15/2026)' },
  { value: 'DD/MM/YYYY', label: 'DD/MM/YYYY (e.g. 15/01/2026)' },
  { value: 'DD-MM-YYYY', label: 'DD-MM-YYYY (e.g. 15-01-2026)' },
  { value: 'MM-DD-YYYY', label: 'MM-DD-YYYY (e.g. 01-15-2026)' },
  { value: 'YYYY/MM/DD', label: 'YYYY/MM/DD (e.g. 2026/01/15)' },
  { value: 'YYYY.MM.DD', label: 'YYYY.MM.DD (e.g. 2026.01.15)' },
  { value: 'DD.MM.YYYY', label: 'DD.MM.YYYY (e.g. 15.01.2026)' },
  { value: 'MM/DD/YY', label: 'MM/DD/YY (e.g. 01/15/26)' },
  { value: 'DD/MM/YY', label: 'DD/MM/YY (e.g. 15/01/26)' },
  { value: 'DD MMM YYYY', label: 'DD MMM YYYY (e.g. 15 Jan 2026)' },
  { value: 'DD MMM YY', label: 'DD MMM YY (e.g. 15 Jan 26)' },
  { value: 'MMM DD, YYYY', label: 'MMM DD, YYYY (e.g. Jan 15, 2026)' },
  { value: 'YYYYMMDD', label: 'YYYYMMDD (e.g. 20260115)' },
  { value: 'custom', label: 'Custom Format Pattern...' },
];

export const SchemaCastForm: React.FC<SchemaCastFormProps> = ({
  session,
  castRules,
  strictMode,
  appliedTemplateName,
  castProgress,
  rulesDirtyAfterApply,
  onUpdateCastRule,
  onUpdateAllCastRules,
  onApplyCastRules,
  onCancelCastApply,
}) => {
  const [selectedCol, setSelectedCol] = useState<string>('');

  if (!session || !session.isTextParsed) {
    return (
      <div className="py-12 text-center space-y-2">
        <p className="text-slate-700 font-medium">Load a file to configure column data types, casting options, and enforcement policies.</p>
        {!session && (
          <p className="text-slate-500 italic">Open <strong>File → Ingest &amp; Queue</strong> from the top MDI menu bar to load a dataset.</p>
        )}
      </div>
    );
  }

  const activeCol = selectedCol && castRules.some((r) => r.column === selectedCol)
    ? selectedCol
    : castRules[0]?.column ?? '';
  const activeRule = castRules.find((r) => r.column === activeCol);
  const colIdx = activeRule ? session.headers.indexOf(activeRule.column) : -1;
  const activeLossy = activeRule ? getLossyCastWarning(activeRule.sourceType, activeRule.targetType) : { lossy: false };
  const needsDefault = Boolean(activeRule && (activeRule.fillBlanks || activeRule.onFailure === 'default_value'));
  const activeDefaultCheck = activeRule && needsDefault
    ? validateDefaultValueForRule(activeRule.defaultValue ?? '', activeRule)
    : null;
  const allDefaultIssues = validateAllRuleDefaults(castRules);

  const previewRows =
    activeRule && colIdx >= 0
      ? session.rows.slice(0, 8).map((row, idx) => {
          const raw = row[colIdx] ?? '';
          return { rowNum: idx + 2, raw, result: previewCastCell(raw, activeRule) };
        })
      : [];

  const handleTargetChange = (rule: TypeCastRule, targetType: DataType) => {
    const lossCheck = getLossyCastWarning(rule.sourceType, targetType);
    // When switching to a lossy cast, prompt explicit user consent before exporting
    onUpdateCastRule(rule.column, {
      targetType,
      allowLossy: lossCheck.lossy ? false : true,
    });
  };

  const totalCells = session.rows.length * Math.max(1, session.headers.length);
  const activeRulesCount = castRules.filter((r) => r.enabled).length;
  const isMemoryIntensive =
    totalCells >= 25_000 ||
    session.rows.length >= 3_000 ||
    session.fileSizeBytes >= 2 * 1024 * 1024 ||
    castRules.some((r) => r.enabled && (r.collapseWhitespace || Boolean(r.valueMap?.trim())));
  const isRunning = castProgress?.status === 'running';

  return (
    <div className="space-y-4 text-[13px]">
      {appliedTemplateName ? (
        <div className="px-3 py-2 bg-emerald-50/70 border border-[#10B981]/50 rounded-md text-[12px] text-[#065f46]">
          Auto-saving schema &amp; cast edits directly to template <span className="font-mono font-semibold">{appliedTemplateName}</span>.
        </div>
      ) : (
        <div className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-md text-[12px] text-slate-600">
          No template attached — edits apply to this session only.
        </div>
      )}

      {strictMode && (
        <div className="px-3 py-2 bg-amber-50 border border-amber-200 rounded-md text-[12px] text-amber-900">
          Strict mode is ON in Engine Config: export will abort on the first casting error regardless of per-column policy.
        </div>
      )}

      {/* Full-Dataset Apply Rules & Live Progress Panel */}
      <div className="p-3.5 bg-white border-2 border-[#10B981]/60 rounded-lg shadow-xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold text-slate-900">Apply Schema &amp; Type Casting Rules to Dataset</span>
              <span
                className={`px-2 py-0.5 text-[11px] font-semibold rounded border ${
                  isMemoryIntensive
                    ? 'bg-amber-50 text-amber-900 border-amber-300'
                    : 'bg-emerald-50 text-[#065f46] border-[#10B981]/50'
                }`}
              >
                {isMemoryIntensive ? 'Memory-Intensive Pass (Chunked)' : 'Lightweight Pass'}
              </span>
            </div>
            <div className="text-[12px] text-slate-600 font-mono tabular-nums">
              {session.rows.length.toLocaleString()} rows × {session.headers.length} cols = {totalCells.toLocaleString()} cells · {activeRulesCount} active column rule(s)
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={isRunning || allDefaultIssues.length > 0}
              onClick={onApplyCastRules}
              className={`font-semibold rounded-md border transition-colors whitespace-nowrap ${
                isRunning || allDefaultIssues.length > 0
                  ? 'bg-slate-200 text-slate-500 border-slate-300 cursor-not-allowed'
                  : 'bg-[#047857] hover:bg-[#10B981] text-white border-[#065f46]'
              }`}
            >
              {isRunning ? 'Applying Rules...' : 'Apply Rules to Data'}
            </button>
            {isRunning && (
              <button
                type="button"
                onClick={onCancelCastApply}
                className="bg-red-50 hover:bg-red-100 text-red-800 font-semibold border border-red-300 rounded-md transition-colors whitespace-nowrap"
              >
                Cancel
              </button>
            )}
          </div>
        </div>

        {allDefaultIssues.length > 0 && (
          <div className="px-2.5 py-1.5 bg-red-50 border border-red-200 rounded text-[12px] text-red-800">
            Fix invalid default value on <strong>{allDefaultIssues[0].column}</strong> ({allDefaultIssues[0].targetType}): {allDefaultIssues[0].error}
          </div>
        )}

        {rulesDirtyAfterApply && castProgress && castProgress.status !== 'running' && (
          <div className="px-2.5 py-1.5 bg-amber-50 border border-amber-200 rounded text-[12px] text-amber-900">
            Schema or cast rules changed since the last run — click <strong>Apply Rules to Data</strong> to refresh timings and cell counts.
          </div>
        )}

        {castProgress && (
          <div
            className={`p-3 rounded-md border space-y-2 ${
              castProgress.status === 'aborted' || castProgress.status === 'error'
                ? 'bg-red-50/70 border-red-300'
                : castProgress.status === 'cancelled'
                ? 'bg-amber-50/70 border-amber-300'
                : 'bg-emerald-50/40 border-[#10B981]/50'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
              <div className="font-semibold text-slate-900">{castProgress.stage}</div>
              <div className="font-mono font-bold tabular-nums text-[#065f46]">
                {castProgress.percent}% ({castProgress.rowsProcessed.toLocaleString()} / {castProgress.totalRows.toLocaleString()} rows)
              </div>
            </div>

            <div className="relative w-full h-7 bg-slate-700 rounded-md overflow-hidden border border-slate-600 shadow-inner">
              <div
                className={`h-full transition-all duration-150 ${
                  castProgress.status === 'aborted' || castProgress.status === 'error'
                    ? 'bg-red-600'
                    : castProgress.status === 'cancelled'
                    ? 'bg-amber-600'
                    : 'bg-[#047857]'
                }`}
                style={{ width: `${Math.min(100, Math.max(0, castProgress.percent))}%` }}
              />
              <div className="absolute inset-0 flex items-center justify-center px-3 text-[13px] font-bold text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)] tracking-wide pointer-events-none truncate">
                {Math.round(castProgress.percent)}% — Batch {castProgress.currentBatch}/{castProgress.totalBatches}
                {castProgress.activeColumn ? ` · Col: ${castProgress.activeColumn}` : ''}
              </div>
            </div>

            <div className="text-[12px] text-slate-800">{castProgress.detail}</div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-1 text-[11.5px] font-mono tabular-nums">
              <div className="px-2 py-1 bg-white/80 border border-slate-200 rounded">
                <span className="text-slate-500 block font-sans text-[10.5px]">Elapsed Time</span>
                <span className="font-semibold text-slate-900">{formatDurationMs(castProgress.elapsedMs)}</span>
              </div>
              <div className="px-2 py-1 bg-white/80 border border-slate-200 rounded">
                <span className="text-slate-500 block font-sans text-[10.5px]">
                  {castProgress.status === 'running' ? 'Approx. Remaining' : 'Total Duration'}
                </span>
                <span className="font-semibold text-slate-900">
                  {castProgress.status === 'running'
                    ? formatDurationMs(castProgress.estimatedRemainingMs)
                    : formatDurationMs(castProgress.elapsedMs)}
                </span>
              </div>
              <div className="px-2 py-1 bg-white/80 border border-slate-200 rounded">
                <span className="text-slate-500 block font-sans text-[10.5px]">Throughput</span>
                <span className="font-semibold text-slate-900">{castProgress.rowsPerSec.toLocaleString()} rows/s</span>
              </div>
              <div className="px-2 py-1 bg-white/80 border border-slate-200 rounded">
                <span className="text-slate-500 block font-sans text-[10.5px]">Batch &amp; Active Column</span>
                <span className="font-semibold text-slate-900 truncate block">
                  {castProgress.currentBatch}/{castProgress.totalBatches} · {castProgress.activeColumn || '—'}
                </span>
              </div>
            </div>

            <div className="flex flex-wrap gap-x-4 gap-y-1 text-[11.5px] font-mono tabular-nums text-slate-700 pt-0.5">
              <span>Clean: <strong className="text-emerald-800">{castProgress.cleanRowsCount.toLocaleString()}</strong></span>
              <span>Rejected: <strong className="text-red-700">{castProgress.rejectedRowsCount.toLocaleString()}</strong></span>
              <span>Coerced Nulls: <strong>{castProgress.coercedNulls.toLocaleString()}</strong></span>
              <span>Defaulted: <strong>{castProgress.defaultedCells.toLocaleString()}</strong></span>
              <span>Lossy: <strong className="text-amber-700">{castProgress.lossyConversions.toLocaleString()}</strong></span>
              {castProgress.dedupedRows > 0 && (
                <span>Deduped: <strong>{castProgress.dedupedRows.toLocaleString()}</strong></span>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Bulk Whitespace Normalization Toolbar (All Columns) */}
      {(() => {
        const collapseCount = castRules.filter((r) => Boolean(r.collapseWhitespace)).length;
        const allCollapsed = castRules.length > 0 && collapseCount === castRules.length;
        return (
          <div className="flex flex-wrap items-center justify-between gap-3 px-3.5 py-2.5 bg-emerald-50/60 border border-[#10B981]/50 rounded-md">
            <label className="flex items-center gap-2.5 cursor-pointer font-medium text-slate-900">
              <input
                type="checkbox"
                checked={allCollapsed}
                onChange={(e) => onUpdateAllCastRules({ collapseWhitespace: e.target.checked })}
                className="rounded border-[#047857] accent-[#047857] w-4 h-4"
              />
              <span>
                Remove extra spaces for <strong>all columns</strong>{' '}
                <span className="text-slate-600 font-normal">
                  (double, triple, or more spaces → single space)
                </span>
              </span>
            </label>
            <div className="flex items-center gap-2 shrink-0">
              <span className="font-mono text-[#065f46] font-semibold tabular-nums">
                {collapseCount}/{castRules.length} cols
              </span>
              <button
                type="button"
                onClick={() => onUpdateAllCastRules({ collapseWhitespace: true })}
                className="bg-[#047857] hover:bg-[#10B981] text-white font-semibold border border-[#065f46] rounded-md transition-colors whitespace-nowrap"
              >
                Enable All
              </button>
              <button
                type="button"
                onClick={() => onUpdateAllCastRules({ collapseWhitespace: false })}
                className="bg-[#ecfdf5] hover:bg-[#10B981] hover:text-white text-[#065f46] font-semibold border border-[#047857] rounded-md transition-colors whitespace-nowrap"
              >
                Disable All
              </button>
            </div>
          </div>
        );
      })()}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
        {/* Column table */}
        <div className="lg:col-span-7 space-y-2 overflow-x-auto">
          <div className="px-3 py-1.5 bg-emerald-50 border border-emerald-200 rounded-md text-[12px] text-[#065f46]">
            <strong>Tip:</strong> Click any <strong>column button</strong> below to open its rename, default value, formatting, and live preview options on the right.
          </div>
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-emerald-50/50 border-b border-emerald-200/80 text-[12px] text-[#065f46]">
                <th className="py-2 pl-2 pr-2 font-medium">Column (Click to Edit)</th>
                <th className="py-2 pr-2 font-medium">Detected</th>
                <th className="py-2 pr-2 font-medium">Target Type</th>
                <th className="py-2 pr-2 font-medium">On Failure</th>
                <th className="py-2 pr-2 font-medium">Fill Blanks</th>
                <th className="py-2 pr-2 font-medium text-center">Collapse Spaces</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {castRules.map((rule) => {
                const isSel = rule.column === activeCol;
                const lossy = getLossyCastWarning(rule.sourceType, rule.targetType).lossy;
                const rowNeedsDef = Boolean(rule.fillBlanks || rule.onFailure === 'default_value');
                const rowDefCheck = rowNeedsDef ? validateDefaultValueForRule(rule.defaultValue ?? '', rule) : null;
                return (
                  <tr
                    key={rule.column}
                    onClick={() => setSelectedCol(rule.column)}
                    className={`cursor-pointer ${isSel ? 'bg-emerald-50/70' : 'hover:bg-emerald-50/30'}`}
                  >
                    <td className="py-2 pl-1 pr-2">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setSelectedCol(rule.column);
                        }}
                        className={`w-full text-left px-3 py-2 rounded-md border-2 transition-all flex items-center justify-between gap-2 ${
                          isSel
                            ? 'bg-[#047857] border-[#065f46] text-white shadow-sm ring-2 ring-[#10B981]/50'
                            : 'bg-white border-emerald-300 text-slate-900 hover:bg-emerald-50 hover:border-[#047857] shadow-xs'
                        }`}
                      >
                        <div className="min-w-0 font-mono text-[12px] font-bold">
                          <div className="truncate">
                            {rule.column}
                            {lossy && (
                              <span
                                className={`ml-1.5 text-[10.5px] font-sans font-semibold ${
                                  isSel
                                    ? 'text-amber-200'
                                    : rule.allowLossy
                                    ? 'text-amber-700'
                                    : 'text-red-700'
                                }`}
                              >
                                {rule.allowLossy ? '(lossy ok)' : '(confirm loss)'}
                              </span>
                            )}
                          </div>
                          {rule.renameTo?.trim() && rule.renameTo.trim() !== rule.column && (
                            <div className={`text-[11px] font-semibold truncate ${isSel ? 'text-emerald-100' : 'text-[#047857]'}`}>
                              → {rule.renameTo.trim()}
                            </div>
                          )}
                        </div>
                        <span
                          className={`text-[10.5px] font-sans font-semibold shrink-0 whitespace-nowrap ${
                            isSel ? 'text-emerald-100' : 'text-[#047857]'
                          }`}
                        >
                          {isSel ? 'Editing ✓' : 'Edit →'}
                        </span>
                      </button>
                    </td>
                    <td className="py-2 pr-2 font-mono text-[11px] text-slate-500">{rule.sourceType}</td>
                    <td className="py-2 pr-2">
                      <select
                        value={rule.targetType}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => handleTargetChange(rule, e.target.value as DataType)}
                        className="px-2 py-1 text-[12px] border border-slate-300 rounded bg-white font-mono"
                      >
                        {DATA_TYPES.map((t) => (
                          <option key={t} value={t}>{t}</option>
                        ))}
                      </select>
                    </td>
                    <td className="py-2 pr-2">
                      <select
                        value={rule.onFailure}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => onUpdateCastRule(rule.column, { onFailure: e.target.value as OnCastFailure })}
                        className="px-2 py-1 text-[12px] border border-slate-300 rounded bg-white"
                      >
                        {FAILURE_POLICIES.map((p) => (
                          <option key={p.value} value={p.value}>{p.label}</option>
                        ))}
                      </select>
                    </td>
                    <td className="py-2 pr-2" onClick={(e) => { e.stopPropagation(); setSelectedCol(rule.column); }}>
                      <div className="flex items-center gap-1.5">
                        <input
                          type="checkbox"
                          checked={Boolean(rule.fillBlanks)}
                          aria-label={`Fill blank rows in ${rule.column}`}
                          title="Fill empty / blank cells with a validated default value"
                          onChange={(e) => onUpdateCastRule(rule.column, { fillBlanks: e.target.checked })}
                          className="rounded border-slate-300 accent-[#047857] w-4 h-4 cursor-pointer shrink-0"
                        />
                        {rowNeedsDef && (
                          <span
                            className={`font-mono text-[11px] truncate max-w-[90px] ${
                              rowDefCheck?.ok ? 'text-[#065f46] font-medium' : 'text-red-700 font-semibold'
                            }`}
                            title={rowDefCheck?.ok ? rowDefCheck.normalized : rowDefCheck?.error}
                          >
                            {rowDefCheck?.ok ? rowDefCheck.normalized : 'set value!'}
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-2 pr-2 text-center" onClick={(e) => e.stopPropagation()}>
                      <input
                        type="checkbox"
                        checked={Boolean(rule.collapseWhitespace)}
                        aria-label={`Collapse multiple spaces in ${rule.column}`}
                        title="Replace double, triple, or more spaces with a single space"
                        onChange={(e) => onUpdateCastRule(rule.column, { collapseWhitespace: e.target.checked })}
                        className="rounded border-slate-300 accent-[#047857] w-4 h-4 cursor-pointer"
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Column Casting Options + Live Before/After Preview */}
        {activeRule && (
          <div className="lg:col-span-5 space-y-4 border-t lg:border-t-0 lg:border-l border-slate-200 pt-4 lg:pt-0 lg:pl-5">
            <div>
              <div className="text-[12px] text-[#065f46] font-medium">Casting Options for</div>
              <div className="text-[15px] font-mono font-semibold text-slate-900 mb-2">
                {activeRule.column} ({activeRule.sourceType} → {activeRule.targetType})
              </div>
              <div className="p-2.5 bg-emerald-50/50 border border-[#10B981]/50 rounded-md space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11.5px] text-[#065f46] font-semibold">Rename Column to (optional)</span>
                  {activeRule.renameTo?.trim() && (
                    <button
                      type="button"
                      onClick={() => onUpdateCastRule(activeRule.column, { renameTo: '' })}
                      className="text-[11px] text-slate-600 hover:text-red-700 underline"
                    >
                      Reset
                    </button>
                  )}
                </div>
                <input
                  type="text"
                  value={activeRule.renameTo || ''}
                  onChange={(e) => onUpdateCastRule(activeRule.column, { renameTo: e.target.value })}
                  placeholder={activeRule.column}
                  className="w-full px-2.5 py-1.5 text-[12px] font-mono border border-slate-300 rounded bg-white text-slate-900"
                />
                <div className="text-[11px] text-slate-600">
                  Saved to the active template (with defaults &amp; cast rules) and applied to all exported files.
                </div>
              </div>
            </div>

            {/* Lossy Conversion Warning + Explicit User Consent + Approval Reason */}
            {activeLossy.lossy && (
              <div className="p-3 bg-amber-50 border border-amber-200 rounded-md space-y-2 text-[12px] text-amber-950">
                <div className="font-semibold">Potential Data Loss Detected</div>
                <p className="leading-relaxed text-amber-900">{activeLossy.warning}</p>
                <label className="flex items-center gap-2 cursor-pointer font-medium text-slate-900">
                  <input
                    type="checkbox"
                    checked={activeRule.allowLossy}
                    onChange={(e) => onUpdateCastRule(activeRule.column, { allowLossy: e.target.checked })}
                    className="rounded border-amber-400"
                  />
                  <span>I am OK with potential data loss on this column</span>
                </label>
                {activeRule.allowLossy && (
                  <label className="block">
                    <span className="text-[11px] text-amber-900 font-medium">Approval reason (stamped into Audit Log &amp; Report)</span>
                    <input
                      type="text"
                      value={activeRule.lossyReason || ''}
                      onChange={(e) => onUpdateCastRule(activeRule.column, { lossyReason: e.target.value })}
                      placeholder="e.g. Whole-dollar reporting approved by Finance"
                      className="mt-1 w-full px-2 py-1.5 text-[12px] bg-white border border-amber-300 rounded text-slate-900"
                    />
                  </label>
                )}
              </div>
            )}

            <div className="space-y-2.5 text-[12px]">
              <label className="block">
                <span className="text-slate-600">Value Mapping / Normalization (optional)</span>
                <input
                  type="text"
                  value={activeRule.valueMap || ''}
                  onChange={(e) => onUpdateCastRule(activeRule.column, { valueMap: e.target.value })}
                  placeholder="e.g. NA-EAST=USE, NA-WEST=USW, settled=SETTLED"
                  className="mt-0.5 w-full px-2 py-1.5 border border-slate-300 rounded font-mono text-[11.5px]"
                />
              </label>

              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={activeRule.trimWhitespace}
                  onChange={(e) => onUpdateCastRule(activeRule.column, { trimWhitespace: e.target.checked })}
                  className="rounded border-slate-300 accent-[#047857]"
                />
                <span>Trim leading &amp; trailing whitespace</span>
              </label>

              <label className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={Boolean(activeRule.collapseWhitespace)}
                  onChange={(e) => onUpdateCastRule(activeRule.column, { collapseWhitespace: e.target.checked })}
                  className="rounded border-slate-300 accent-[#047857]"
                />
                <span>Remove extra spaces (double, triple+ → single space)</span>
              </label>

              <div className="p-2.5 bg-emerald-50/50 border border-[#10B981]/50 rounded-md space-y-2">
                <label className="flex items-center gap-2 cursor-pointer font-medium text-slate-900">
                  <input
                    type="checkbox"
                    checked={Boolean(activeRule.fillBlanks)}
                    onChange={(e) => onUpdateCastRule(activeRule.column, { fillBlanks: e.target.checked })}
                    className="rounded border-slate-300 accent-[#047857]"
                  />
                  <span>Fill blank / empty rows with a default value</span>
                </label>

                {needsDefault && (
                  <label className="block space-y-1">
                    <span className="text-slate-700 font-medium block">
                      Default Value ({activeRule.targetType})
                    </span>
                    <span className="text-[11px] text-slate-500 block">
                      {getDefaultValueHint(activeRule.targetType, activeRule.dateFormat, activeRule.customDateFormat)}
                    </span>
                    <input
                      type="text"
                      inputMode={
                        activeRule.targetType === 'Int64'
                          ? 'numeric'
                          : activeRule.targetType === 'Float64' || activeRule.targetType === 'Decimal'
                          ? 'decimal'
                          : 'text'
                      }
                      value={activeRule.defaultValue}
                      onChange={(e) => onUpdateCastRule(activeRule.column, { defaultValue: e.target.value })}
                      placeholder={
                        activeRule.targetType === 'Int64'
                          ? '0'
                          : activeRule.targetType === 'Float64' || activeRule.targetType === 'Decimal'
                          ? '0.00 or 10'
                          : activeRule.targetType === 'Date'
                          ? '2026-01-15 or 01/15/2026'
                          : activeRule.targetType === 'Timestamp'
                          ? '2026-01-15 00:00:00'
                          : activeRule.targetType === 'Boolean'
                          ? 'false'
                          : 'UNKNOWN'
                      }
                      className={`w-full px-2 py-1.5 border rounded font-mono bg-white ${
                        activeDefaultCheck && !activeDefaultCheck.ok
                          ? 'border-red-400 focus:outline-red-500'
                          : 'border-slate-300'
                      }`}
                    />
                    {activeDefaultCheck && (
                      <div
                        className={`text-[11px] ${
                          activeDefaultCheck.ok ? 'text-[#065f46]' : 'text-red-700 font-medium'
                        }`}
                      >
                        {activeDefaultCheck.ok
                          ? `Valid ${activeRule.targetType} default → "${activeDefaultCheck.normalized}"`
                          : activeDefaultCheck.error}
                      </div>
                    )}
                  </label>
                )}
              </div>

              {(activeRule.targetType === 'Int64' || activeRule.targetType === 'Float64' || activeRule.targetType === 'Decimal') && (
                <div className="space-y-2 pt-2 border-t border-slate-100">
                  <div className="font-medium text-slate-800">Numeric Casting Options</div>
                  {activeRule.targetType === 'Int64' && (
                    <label className="block">
                      <span className="text-slate-600">Float / Decimal → Int Rounding Mode</span>
                      <select
                        value={activeRule.roundingMode}
                        onChange={(e) => onUpdateCastRule(activeRule.column, { roundingMode: e.target.value as RoundingMode })}
                        className="mt-0.5 w-full px-2 py-1.5 border border-slate-300 rounded bg-white"
                      >
                        {ROUNDING_MODES.map((m) => (
                          <option key={m.value} value={m.value}>{m.label}</option>
                        ))}
                      </select>
                    </label>
                  )}
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={activeRule.stripCurrencyAndCommas}
                      onChange={(e) => onUpdateCastRule(activeRule.column, { stripCurrencyAndCommas: e.target.checked })}
                      className="rounded border-slate-300 accent-[#047857]"
                    />
                    <span>Strip currency symbols ($ € £ ¥) &amp; thousands commas</span>
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={activeRule.parenAsNegative}
                      onChange={(e) => onUpdateCastRule(activeRule.column, { parenAsNegative: e.target.checked })}
                      className="rounded border-slate-300 accent-[#047857]"
                    />
                    <span>Treat accounting parentheses (123.45) as negative</span>
                  </label>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="block">
                      <span className="text-slate-600">Decimal Separator</span>
                      <select
                        value={activeRule.decimalSeparator}
                        onChange={(e) => onUpdateCastRule(activeRule.column, { decimalSeparator: e.target.value as '.' | ',' })}
                        className="mt-0.5 w-full px-2 py-1 border border-slate-300 rounded bg-white font-mono"
                      >
                        <option value=".">Dot (1,234.56)</option>
                        <option value=",">Comma (1.234,56)</option>
                      </select>
                    </label>
                    {activeRule.targetType !== 'Int64' && (
                      <label className="block">
                        <span className="text-slate-600">Decimal Places</span>
                        <input
                          type="number"
                          min={0}
                          max={8}
                          value={activeRule.decimalPlaces}
                          onChange={(e) => onUpdateCastRule(activeRule.column, { decimalPlaces: Number(e.target.value) })}
                          className="mt-0.5 w-full px-2 py-1 border border-slate-300 rounded font-mono tabular-nums"
                        />
                      </label>
                    )}
                  </div>
                </div>
              )}

              {activeRule.targetType === 'String' && (
                <div className="space-y-2 pt-2 border-t border-slate-100">
                  <div className="font-medium text-slate-800">Int / Float → String Formatting Options</div>
                  <div className="grid grid-cols-2 gap-2">
                    <label className="block">
                      <span className="text-slate-600">Zero-Pad Width</span>
                      <input
                        type="number"
                        min={0}
                        max={24}
                        value={activeRule.padWidth}
                        onChange={(e) => onUpdateCastRule(activeRule.column, { padWidth: Number(e.target.value) })}
                        className="mt-0.5 w-full px-2 py-1 border border-slate-300 rounded font-mono tabular-nums"
                      />
                    </label>
                    <label className="block">
                      <span className="text-slate-600">Decimal Places</span>
                      <input
                        type="number"
                        min={0}
                        max={8}
                        value={activeRule.decimalPlaces}
                        onChange={(e) => onUpdateCastRule(activeRule.column, { decimalPlaces: Number(e.target.value) })}
                        className="mt-0.5 w-full px-2 py-1 border border-slate-300 rounded font-mono tabular-nums"
                      />
                    </label>
                    <label className="block">
                      <span className="text-slate-600">Prefix</span>
                      <input
                        type="text"
                        value={activeRule.prefix}
                        onChange={(e) => onUpdateCastRule(activeRule.column, { prefix: e.target.value })}
                        placeholder="e.g. WH-"
                        className="mt-0.5 w-full px-2 py-1 border border-slate-300 rounded font-mono"
                      />
                    </label>
                    <label className="block">
                      <span className="text-slate-600">Suffix</span>
                      <input
                        type="text"
                        value={activeRule.suffix}
                        onChange={(e) => onUpdateCastRule(activeRule.column, { suffix: e.target.value })}
                        className="mt-0.5 w-full px-2 py-1 border border-slate-300 rounded font-mono"
                      />
                    </label>
                  </div>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={activeRule.thousandsSeparator}
                      onChange={(e) => onUpdateCastRule(activeRule.column, { thousandsSeparator: e.target.checked })}
                      className="rounded border-slate-300 accent-[#047857]"
                    />
                    <span>Insert thousands separator (1,000)</span>
                  </label>
                </div>
              )}

              {activeRule.targetType === 'Boolean' && (
                <div className="space-y-2 pt-2 border-t border-slate-100">
                  <div className="font-medium text-slate-800">Boolean Token Mapping</div>
                  <label className="block">
                    <span className="text-slate-600">True Tokens (comma-separated)</span>
                    <input
                      type="text"
                      value={activeRule.trueTokens}
                      onChange={(e) => onUpdateCastRule(activeRule.column, { trueTokens: e.target.value })}
                      className="mt-0.5 w-full px-2 py-1 border border-slate-300 rounded font-mono"
                    />
                  </label>
                  <label className="block">
                    <span className="text-slate-600">False Tokens (comma-separated)</span>
                    <input
                      type="text"
                      value={activeRule.falseTokens}
                      onChange={(e) => onUpdateCastRule(activeRule.column, { falseTokens: e.target.value })}
                      className="mt-0.5 w-full px-2 py-1 border border-slate-300 rounded font-mono"
                    />
                  </label>
                </div>
              )}

              {(activeRule.targetType === 'Date' || activeRule.targetType === 'Timestamp') && (
                <div className="space-y-2.5 pt-2 border-t border-slate-100">
                  <div className="font-medium text-slate-800">Date &amp; Excel Serial Options</div>
                  <label className="block space-y-1">
                    <span className="text-slate-600">Output Date Format</span>
                    <select
                      value={activeRule.dateFormat}
                      onChange={(e) => onUpdateCastRule(activeRule.column, { dateFormat: e.target.value as TypeCastRule['dateFormat'] })}
                      className="w-full px-2 py-1.5 border border-slate-300 rounded bg-white font-mono"
                    >
                      {DATE_FORMATS.map((f) => (
                        <option key={f.value} value={f.value}>{f.label}</option>
                      ))}
                    </select>
                  </label>

                  {activeRule.dateFormat === 'custom' && (
                    <label className="block space-y-1">
                      <span className="text-slate-600">Custom Format Pattern</span>
                      <input
                        type="text"
                        value={activeRule.customDateFormat ?? ''}
                        onChange={(e) => onUpdateCastRule(activeRule.column, { customDateFormat: e.target.value })}
                        placeholder="e.g. DD/MMM/YY or MMMM DD, YYYY"
                        className="w-full px-2 py-1.5 border border-slate-300 rounded bg-white font-mono"
                      />
                      <span className="text-[11px] text-slate-500 block">
                        Tokens: <code className="font-mono">YYYY YY MMMM MMM MM M DD D</code> — Preview:{' '}
                        <strong className="font-mono text-[#047857]">
                          {formatDateFromParts(2026, 1, 15, 'custom', activeRule.customDateFormat || 'YYYY-MM-DD')}
                        </strong>
                      </span>
                    </label>
                  )}

                  <label className="block space-y-1">
                    <span className="text-slate-600">Excel Numeric Serial Epoch</span>
                    <select
                      value={activeRule.excelDateEpoch ?? '1900'}
                      onChange={(e) => onUpdateCastRule(activeRule.column, { excelDateEpoch: e.target.value as '1900' | '1904' })}
                      className="w-full px-2 py-1.5 border border-slate-300 rounded bg-white font-mono"
                    >
                      <option value="1900">1900 System (Windows / Standard Excel — handles leap bug)</option>
                      <option value="1904">1904 System (Legacy Mac Excel workbooks)</option>
                    </select>
                  </label>

                  <p className="text-[11px] text-[#065f46] bg-emerald-50 border border-emerald-200 rounded px-2 py-1.5 leading-snug">
                    Auto-converts numeric dates from <strong>Excel serials</strong> (e.g. <code className="font-mono">45292</code> → <code className="font-mono">2024-01-01</code>),{' '}
                    <strong>YYYYMMDD</strong> ints (<code className="font-mono">20261231</code>), <strong>SQLite Julian days</strong> (<code className="font-mono">2460310.5</code>), and{' '}
                    <strong>Unix epochs</strong> (s / ms / µs / ns) into your chosen format.
                  </p>
                </div>
              )}
            </div>

            {/* Live Before -> After Preview */}
            <div className="border-t border-slate-200 pt-3">
              <div className="text-[11px] font-medium text-slate-500 mb-1.5">Live Preview (first 8 rows)</div>
              <div className="border border-slate-200 rounded divide-y divide-slate-100 text-[11px] font-mono tabular-nums">
                {previewRows.map((p) => (
                  <div key={p.rowNum} className="grid grid-cols-12 px-2 py-1 items-center gap-1">
                    <span className="col-span-2 text-slate-400">#{p.rowNum}</span>
                    <span className="col-span-4 truncate text-slate-600">{p.raw || '∅'}</span>
                    <span className="col-span-1 text-slate-300">→</span>
                    <span
                      className={`col-span-5 truncate ${
                        !p.result.ok
                          ? 'text-red-700'
                          : p.result.blankFilled || p.result.defaulted
                          ? 'text-[#047857] font-medium'
                          : p.result.lossy
                          ? 'text-amber-700 font-medium'
                          : 'text-slate-900 font-medium'
                      }`}
                    >
                      {p.result.ok ? (
                        <>
                          {p.result.value || '∅'}
                          {p.result.blankFilled && <span className="font-sans text-[10px] ml-1">(blank filled)</span>}
                          {!p.result.blankFilled && p.result.defaulted && <span className="font-sans text-[10px] ml-1">(default)</span>}
                          {p.result.lossy && <span className="font-sans text-[10px] ml-1">(lossy)</span>}
                        </>
                      ) : (
                        `ERR (${p.result.reason})`
                      )}
                    </span>
                  </div>
                ))}
              </div>
            </div>

            {/* Active File Column Profile Table (boxed on right-hand side) */}
            <div className="border-2 border-[#10B981]/50 rounded-md bg-white overflow-hidden shadow-xs">
              <div className="px-3 py-2 bg-emerald-50/80 border-b border-emerald-200 flex flex-wrap items-center justify-between gap-2">
                <div className="text-[12px] font-semibold text-[#065f46]">
                  Column Profile — {session.fileName}
                </div>
                <span className="text-[11px] font-mono text-slate-600">
                  {session.totalRows.toLocaleString()} rows · {session.profiles.length} cols
                </span>
              </div>
              <div className="max-h-72 overflow-auto">
                <table className="w-full text-left text-[11.5px] border-collapse">
                  <thead className="sticky top-0 bg-slate-50 border-b border-slate-200 text-slate-600 text-[10.5px]">
                    <tr>
                      <th className="py-1.5 px-2 font-semibold">#</th>
                      <th className="py-1.5 px-2 font-semibold">Column</th>
                      <th className="py-1.5 px-2 font-semibold">Type</th>
                      <th className="py-1.5 px-2 font-semibold text-right">Non-Null</th>
                      <th className="py-1.5 px-2 font-semibold text-right">Null</th>
                      <th className="py-1.5 px-2 font-semibold text-right">Distinct</th>
                      <th className="py-1.5 px-2 font-semibold">Range / Len</th>
                      <th className="py-1.5 px-2 font-semibold">PII</th>
                      <th className="py-1.5 px-2 font-semibold">Samples</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-mono text-[11px] tabular-nums">
                    {session.profiles.map((p) => {
                      const isSel = p.name === activeCol;
                      const rangeLabel =
                        p.minNumeric !== undefined && p.maxNumeric !== undefined
                          ? `${p.minNumeric}..${p.maxNumeric}`
                          : `${p.minLength}–${p.maxLength}ch`;
                      return (
                        <tr
                          key={p.name}
                          onClick={() => setSelectedCol(p.name)}
                          className={`cursor-pointer transition-colors ${
                            isSel ? 'bg-emerald-50 font-semibold' : 'hover:bg-slate-50'
                          }`}
                        >
                          <td className="py-1.5 px-2 text-slate-500">{p.index + 1}</td>
                          <td className={`py-1.5 px-2 ${isSel ? 'text-[#065f46]' : 'text-slate-900'}`}>{p.name}</td>
                          <td className="py-1.5 px-2 text-[#047857]">{p.inferredType}</td>
                          <td className="py-1.5 px-2 text-right text-slate-700">{p.nonNullCount.toLocaleString()}</td>
                          <td className={`py-1.5 px-2 text-right ${p.nullCount > 0 ? 'text-red-700 font-bold' : 'text-slate-500'}`}>
                            {p.nullCount.toLocaleString()}
                          </td>
                          <td className="py-1.5 px-2 text-right text-slate-700">{p.distinctCount.toLocaleString()}</td>
                          <td className="py-1.5 px-2 font-sans text-[10.5px] text-slate-600 whitespace-nowrap">{rangeLabel}</td>
                          <td className="py-1.5 px-2 font-sans text-[10.5px]">
                            {p.piiSuspect ? <span className="text-amber-700 font-semibold">{p.piiSuspect}</span> : <span className="text-slate-400">—</span>}
                          </td>
                          <td className="py-1.5 px-2 text-slate-600 max-w-[160px] truncate" title={p.sampleValues.join(', ')}>
                            {p.sampleValues.slice(0, 2).join(', ') || '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <div className="px-3 py-1 bg-slate-50 border-t border-slate-200 text-[10.5px] text-slate-500">
                Click any row to edit that column&apos;s casting options.
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
