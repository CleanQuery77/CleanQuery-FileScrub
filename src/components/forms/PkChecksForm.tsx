import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, CheckCircle2, Plus, Trash2, Sparkles } from 'lucide-react';
import {
  CustomValidationRule,
  DedupPolicy,
  FileSession,
  PkCheckResult,
  RuleCheckResult,
  ValidationRuleType,
} from '../../types';
import { REGEX_PRESETS, proposeRulesFromSession } from '../../engine/governance';
import { isNullLike } from '../../engine/fileEngine';

interface PkChecksFormProps {
  session: FileSession | null;
  pkColumns: string[];
  dedupPolicy: DedupPolicy;
  customRules: CustomValidationRule[];
  pkResult: PkCheckResult | null;
  ruleResults: RuleCheckResult[];
  onChangePkColumns: (cols: string[]) => void;
  onChangeDedupPolicy: (policy: DedupPolicy) => void;
  onRunPkCheck: () => void;
  onAddRule: (rule: CustomValidationRule) => void;
  onApplyProposedRules: (pkCandidates: string[], rules: CustomValidationRule[]) => void;
  onToggleRule: (id: string) => void;
  onDeleteRule: (id: string) => void;
}

export const PkChecksForm: React.FC<PkChecksFormProps> = ({
  session,
  pkColumns,
  dedupPolicy,
  customRules,
  pkResult,
  ruleResults,
  onChangePkColumns,
  onChangeDedupPolicy,
  onRunPkCheck,
  onAddRule,
  onApplyProposedRules,
  onToggleRule,
  onDeleteRule,
}) => {
  const [newCol, setNewCol] = useState('');
  const [newType, setNewType] = useState<ValidationRuleType>('not_null');
  const [newLabel, setNewLabel] = useState('');
  const [paramA, setParamA] = useState('');
  const [paramB, setParamB] = useState('');
  const [paramC, setParamC] = useState('not_null');
  const [paramD, setParamD] = useState('');

  // Keep selected column & comparison/THEN column synchronized when the active file changes
  useEffect(() => {
    if (!session || session.headers.length === 0) return;
    setNewCol((prev) => (session.headers.includes(prev) ? prev : session.headers[0]));
    setParamB((prev) => {
      if (newType === 'conditional' || newType === 'compare') {
        return session.headers.includes(prev) ? prev : session.headers[1] || session.headers[0];
      }
      return prev;
    });
  }, [session?.fileName, session?.headers, newType]);

  if (!session || !session.isTextParsed) {
    return (
      <div className="py-12 text-center space-y-2">
        <p className="text-slate-700 font-medium">
          {!session
            ? 'Load a file first to run primary key, deduplication, conditional, and cross-column checks.'
            : 'This binary container uses native Rust inspection for row-level PK checks.'}
        </p>
        {!session && (
          <p className="text-slate-500 italic">Open <strong>File → Ingest &amp; Queue</strong> from the top MDI menu bar to load a dataset.</p>
        )}
      </div>
    );
  }

  const togglePkCol = (col: string) => {
    if (pkColumns.includes(col)) onChangePkColumns(pkColumns.filter((c) => c !== col));
    else onChangePkColumns([...pkColumns, col]);
  };

  const handlePropose = () => {
    const proposed = proposeRulesFromSession(session);
    onApplyProposedRules(proposed.pkCandidates, proposed.rules);
  };

  const handleCreateRule = (e: React.FormEvent) => {
    e.preventDefault();
    const column = session.headers.includes(newCol) ? newCol : session.headers[0];
    if (!column) return;

    const pB =
      newType === 'conditional' || newType === 'compare'
        ? session.headers.includes(paramB)
          ? paramB
          : session.headers[1] || session.headers[0]
        : paramB.trim() || undefined;
    const pA = newType === 'compare' ? paramA || '>=' : paramA.trim();

    const defaultLabels: Record<ValidationRuleType, string> = {
      not_null: `${column} must not be null`,
      regex: `${column} matches /${pA}/`,
      min_max: `${column} between ${pA || '-∞'} and ${pB || '∞'}`,
      enum: `${column} in allowed list`,
      length: `${column} length [${pA || 0}, ${pB || '∞'}]`,
      conditional: `If ${column}="${pA}" then ${pB} ${paramC}${paramC === 'eq' ? ` "${paramD}"` : ''}`,
      compare: `${column} ${pA} ${pB}`,
      lookup: `${column} exists in lookup`,
    };

    onAddRule({
      id: `rule-${Date.now().toString(36)}`,
      column,
      type: newType,
      label: newLabel.trim() || defaultLabels[newType],
      paramA: pA,
      paramB: pB,
      paramC: newType === 'conditional' ? paramC : undefined,
      paramD: newType === 'conditional' && paramC === 'eq' ? paramD : undefined,
      enabled: true,
    });
    setNewLabel('');
    setParamA('');
    if (newType !== 'conditional' && newType !== 'compare') setParamB('');
    setParamD('');
  };

  const livePkStats = useMemo(() => {
    if (!session || !session.isTextParsed || pkColumns.length === 0) return null;
    const indices = pkColumns.map((col) => session.headers.indexOf(col)).filter((i) => i >= 0);
    if (indices.length === 0) return null;
    const counts = new Map<string, number>();
    let nullKeyRows = 0;
    for (const row of session.rows) {
      const parts = indices.map((i) => (row[i] ?? '').trim());
      if (parts.some((p) => isNullLike(p))) {
        nullKeyRows++;
        continue;
      }
      const key = parts.join(' || ');
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    let duplicateKeyGroups = 0;
    let duplicateRowCount = 0;
    for (const cnt of counts.values()) {
      if (cnt > 1) {
        duplicateKeyGroups++;
        duplicateRowCount += cnt - 1;
      }
    }
    return {
      uniqueKeys: counts.size,
      duplicateKeyGroups,
      duplicateRowCount,
      nullKeyRows,
    };
  }, [session, pkColumns]);

  const activeDupCount = pkResult?.duplicateRowCount ?? livePkStats?.duplicateRowCount ?? 0;
  const activeDupGroups = pkResult?.duplicateKeyGroups ?? livePkStats?.duplicateKeyGroups ?? 0;
  const activeNullKeys = pkResult?.nullKeyRows ?? livePkStats?.nullKeyRows ?? 0;
  const hasDuplicates = pkColumns.length > 0 && activeDupCount > 0;
  const dupResolved = hasDuplicates && dedupPolicy !== 'none';

  const DEDUP_OPTIONS: Array<{ value: DedupPolicy; title: string; desc: string }> = [
    { value: 'none', title: 'Keep All Rows (Report Only)', desc: 'Leaves duplicates in the exported file and reports them.' },
    { value: 'keep_first', title: 'Keep First Occurrence', desc: 'Keeps the earliest matching row; moves extras to quarantine.' },
    { value: 'keep_last', title: 'Keep Last Occurrence', desc: 'Keeps the newest matching row; moves older ones to quarantine.' },
    { value: 'quarantine_all_dups', title: 'Quarantine All Duplicates', desc: 'Removes every copy of duplicated keys for manual review.' },
  ];

  return (
    <div className="space-y-6 text-[13px]">
      {/* Simplified 2-Step Composite Primary Key & Deduplication Policy */}
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-semibold text-[#065f46]">01. Composite Primary Key &amp; Deduplication Policy</h3>
            <p className="text-[12px] text-slate-600 mt-0.5">
              Pick the column(s) that uniquely identify each row, check for duplicates, and choose how to handle them.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handlePropose}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-emerald-200 bg-emerald-50/60 text-emerald-800 text-[12px] font-medium rounded-md hover:bg-emerald-100/70 whitespace-nowrap"
            >
              <Sparkles className="w-3.5 h-3.5 text-[#047857]" />
              Auto-Suggest Key &amp; Rules
            </button>
            <button
              type="button"
              disabled={pkColumns.length === 0}
              onClick={onRunPkCheck}
              className="px-3.5 py-1.5 bg-[#047857] text-white text-[12px] font-medium rounded-md hover:bg-[#065f46] disabled:opacity-40 whitespace-nowrap"
            >
              Run Key Check ({pkColumns.length})
            </button>
          </div>
        </div>

        {/* Step A: Pick Key Columns */}
        <div className="rounded-md border border-slate-200 bg-slate-50/60 p-3.5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[12px] font-semibold text-slate-800">
              Step 1 — Select Primary Key column(s)
              {pkColumns.length > 0 && (
                <span className="ml-2 font-mono font-normal text-[#047857]">
                  [{pkColumns.join(' + ')}]
                </span>
              )}
            </span>
            {pkColumns.length > 0 && (
              <button
                type="button"
                onClick={() => onChangePkColumns([])}
                className="text-[11.5px] text-slate-500 hover:text-red-700 underline"
              >
                Clear selection
              </button>
            )}
          </div>
          <div className="flex flex-wrap gap-1.5">
            {session.headers.map((col) => {
              const active = pkColumns.includes(col);
              return (
                <button
                  key={col}
                  type="button"
                  onClick={() => togglePkCol(col)}
                  className={`px-3 py-1.5 text-[12px] font-mono rounded-md border transition-colors ${
                    active
                      ? 'bg-[#047857] text-white border-[#065f46] shadow-xs font-semibold'
                      : 'bg-white text-slate-700 border-slate-300 hover:border-[#047857] hover:bg-emerald-50'
                  }`}
                >
                  {active ? `✓ ${col}` : col}
                </button>
              );
            })}
          </div>
        </div>

        {/* Live Duplicate Warning / Status Banner */}
        {pkColumns.length > 0 && (
          hasDuplicates ? (
            <div
              role="alert"
              className={`rounded-md border-2 p-3.5 flex items-start gap-3 ${
                dupResolved
                  ? 'bg-amber-50/70 border-amber-400 text-amber-950'
                  : 'bg-red-50 border-red-400 text-red-950'
              }`}
            >
              <AlertTriangle className={`w-5 h-5 shrink-0 mt-0.5 ${dupResolved ? 'text-amber-700' : 'text-red-600'}`} />
              <div className="space-y-1 text-[12.5px]">
                <div className="font-bold">
                  Warning: Selected Primary Key has {activeDupCount.toLocaleString()} duplicate row(s) across {activeDupGroups.toLocaleString()} key group(s)
                  {activeNullKeys > 0 ? ` (plus ${activeNullKeys.toLocaleString()} blank/null key row(s))` : ''}.
                </div>
                <p className="leading-snug">
                  {dupResolved ? (
                    <>
                      Deduplication policy is set to <strong>{DEDUP_OPTIONS.find((o) => o.value === dedupPolicy)?.title}</strong> — duplicates will be handled automatically during export.
                    </>
                  ) : (
                    <>
                      Please select a <strong>Deduplication Policy</strong> in Step 2 below (for example, <em>Keep First Occurrence</em> or <em>Keep Last Occurrence</em>) to resolve these duplicates before exporting.
                    </>
                  )}
                </p>
              </div>
            </div>
          ) : (
            <div className="rounded-md border border-emerald-300 bg-emerald-50/70 px-3.5 py-2.5 flex items-center gap-2.5 text-[12.5px] text-[#065f46]">
              <CheckCircle2 className="w-4 h-4 text-[#047857] shrink-0" />
              <span>
                <strong>No duplicate keys found</strong> for <span className="font-mono">{pkColumns.join(' + ')}</span>
                {activeNullKeys > 0 ? ` (${activeNullKeys.toLocaleString()} row(s) have a blank key value).` : ' — every non-blank key is unique.'}
              </span>
            </div>
          )
        )}

        {/* Step B: Simple Deduplication Policy Cards */}
        <div className="rounded-md border border-slate-200 bg-slate-50/60 p-3.5 space-y-2.5">
          <div className="text-[12px] font-semibold text-slate-800">
            Step 2 — Choose what to do if duplicate keys exist
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
            {DEDUP_OPTIONS.map((opt) => {
              const selected = dedupPolicy === opt.value;
              const recommendHighlight = hasDuplicates && !dupResolved && opt.value !== 'none';
              return (
                <button
                  key={opt.value}
                  type="button"
                  onClick={() => onChangeDedupPolicy(opt.value)}
                  className={`text-left p-3 rounded-md border-2 transition-all ${
                    selected
                      ? 'bg-[#047857] border-[#065f46] text-white shadow-sm'
                      : recommendHighlight
                      ? 'bg-white border-amber-400 text-slate-900 hover:bg-amber-50'
                      : 'bg-white border-slate-300 text-slate-800 hover:border-[#047857] hover:bg-emerald-50/60'
                  }`}
                >
                  <div className="font-bold text-[12.5px] flex items-center justify-between gap-2">
                    <span>{opt.title}</span>
                    {selected && <span className="text-[11px] font-semibold">✓</span>}
                  </div>
                  <div className={`text-[11.5px] mt-1 leading-snug ${selected ? 'text-emerald-100' : 'text-slate-600'}`}>
                    {opt.desc}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {pkResult && (
          <div className="border border-slate-200 rounded-md p-3.5 space-y-3 bg-white">
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-[12px]">
              <div>
                <div className="text-slate-500">Unique Keys</div>
                <div className="font-mono font-semibold text-slate-900 tabular-nums text-[14px]">{pkResult.uniqueKeys.toLocaleString()}</div>
              </div>
              <div>
                <div className="text-slate-500">Duplicate Groups</div>
                <div className={`font-mono font-semibold tabular-nums text-[14px] ${pkResult.duplicateKeyGroups > 0 ? 'text-red-700' : 'text-emerald-700'}`}>
                  {pkResult.duplicateKeyGroups}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Extra Duplicate Rows</div>
                <div className={`font-mono font-semibold tabular-nums text-[14px] ${pkResult.duplicateRowCount > 0 ? 'text-red-700' : 'text-emerald-700'}`}>
                  {pkResult.duplicateRowCount}
                </div>
              </div>
              <div>
                <div className="text-slate-500">Null Key Rows</div>
                <div className={`font-mono font-semibold tabular-nums text-[14px] ${pkResult.nullKeyRows > 0 ? 'text-amber-700' : 'text-emerald-700'}`}>
                  {pkResult.nullKeyRows}
                </div>
              </div>
            </div>

            {pkResult.sampleDuplicates.length > 0 && (
              <div className="overflow-x-auto border-t border-slate-200 pt-2">
                <div className="text-[11px] font-medium text-slate-600 mb-1.5">Sample Duplicate Keys</div>
                <table className="w-full text-left text-[12px] font-mono tabular-nums">
                  <thead>
                    <tr className="text-slate-500">
                      <th className="py-1 pr-3 font-medium">Key Value</th>
                      <th className="py-1 pr-3 font-medium text-right">Count</th>
                      <th className="py-1 font-medium">Row Numbers</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/70">
                    {pkResult.sampleDuplicates.map((d) => (
                      <tr key={d.key}>
                        <td className="py-1 pr-3 text-slate-900">{d.key}</td>
                        <td className="py-1 pr-3 text-right text-red-700 font-medium">{d.count}</td>
                        <td className="py-1 text-slate-600">{d.rows.join(', ')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Custom Validation Rules (with Conditional, Compare & Regex Presets) */}
      <div className="space-y-3 border-t border-slate-200 pt-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-semibold text-[#065f46]">02. Validation, Conditional &amp; Cross-Column Rules</h3>
            <p className="text-[12px] text-slate-600 mt-0.5">Supports NOT NULL, Regex presets, Range, Enum, Length, When→Then conditions, and Column comparisons. Clicking <strong>+ Evaluate Rule</strong> adds and immediately evaluates the rule.</p>
          </div>
          <div className="text-[12px] font-mono text-slate-600">
            {customRules.filter((r) => r.enabled).length} active rule(s)
          </div>
        </div>

        <form onSubmit={handleCreateRule} className="space-y-2 p-3 bg-slate-50 border border-slate-200 rounded-md">
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
            <label className="sm:col-span-3 block">
              <span className="text-[11px] text-slate-500">Primary Column</span>
              <select
                value={session.headers.includes(newCol) ? newCol : session.headers[0] || ''}
                onChange={(e) => setNewCol(e.target.value)}
                className="mt-0.5 w-full px-2 py-1.5 text-[12px] border border-slate-300 rounded-md bg-white font-mono"
              >
                {session.headers.map((h) => (
                  <option key={h} value={h}>{h}</option>
                ))}
              </select>
            </label>
            <label className="sm:col-span-3 block">
              <span className="text-[11px] text-slate-500">Check Type</span>
              <select
                value={newType}
                onChange={(e) => {
                  const nextType = e.target.value as ValidationRuleType;
                  setNewType(nextType);
                  setParamA(nextType === 'compare' ? '>=' : '');
                  setParamB(
                    nextType === 'conditional' || nextType === 'compare'
                      ? session.headers[1] || session.headers[0] || ''
                      : ''
                  );
                  setParamC('not_null');
                  setParamD('');
                }}
                className="mt-0.5 w-full px-2 py-1.5 text-[12px] border border-slate-300 rounded-md bg-white"
              >
                <option value="not_null">Not Null</option>
                <option value="regex">Regex (+ Presets)</option>
                <option value="min_max">Min / Max Range</option>
                <option value="enum">Allowed Enum List</option>
                <option value="length">Length Bounds</option>
                <option value="conditional">When → Then (Conditional)</option>
                <option value="compare">Cross-Column Compare</option>
              </select>
            </label>

            {newType === 'regex' && (
              <label className="sm:col-span-4 block">
                <span className="text-[11px] text-slate-500">Preset Library</span>
                <select
                  value=""
                  onChange={(e) => {
                    const preset = REGEX_PRESETS.find((p) => p.label === e.target.value);
                    if (preset) {
                      setParamA(preset.pattern);
                      setNewLabel(`${newCol || session.headers[0]} (${preset.label})`);
                    }
                  }}
                  className="mt-0.5 w-full px-2 py-1.5 text-[12px] border border-slate-300 rounded-md bg-white"
                >
                  <option value="">Pick preset pattern...</option>
                  {REGEX_PRESETS.map((p) => (
                    <option key={p.label} value={p.label}>{p.label} ({p.hint})</option>
                  ))}
                </select>
              </label>
            )}

            {newType === 'compare' && (
              <>
                <label className="sm:col-span-2 block">
                  <span className="text-[11px] text-slate-500">Operator</span>
                  <select
                    value={paramA || '>='}
                    onChange={(e) => setParamA(e.target.value)}
                    className="mt-0.5 w-full px-2 py-1.5 text-[12px] border border-slate-300 rounded-md bg-white font-mono"
                  >
                    <option value=">=">&gt;=</option>
                    <option value="<=">&lt;=</option>
                    <option value=">">&gt;</option>
                    <option value="<">&lt;</option>
                    <option value="==">==</option>
                    <option value="!=">!=</option>
                  </select>
                </label>
                <label className="sm:col-span-2 block">
                  <span className="text-[11px] text-slate-500">Other Column</span>
                  <select
                    value={paramB || session.headers[1] || session.headers[0]}
                    onChange={(e) => setParamB(e.target.value)}
                    className="mt-0.5 w-full px-2 py-1.5 text-[12px] border border-slate-300 rounded-md bg-white font-mono"
                  >
                    {session.headers.map((h) => (
                      <option key={h} value={h}>{h}</option>
                    ))}
                  </select>
                </label>
              </>
            )}

            {(newType === 'min_max' || newType === 'length' || newType === 'enum' || newType === 'not_null') && (
              <label className="sm:col-span-4 block">
                <span className="text-[11px] text-slate-500">
                  {newType === 'not_null' && 'Label (optional)'}
                  {newType === 'min_max' && 'Min Value'}
                  {newType === 'enum' && 'Comma-separated allowed values'}
                  {newType === 'length' && 'Min Length'}
                </span>
                <input
                  type="text"
                  value={newType === 'not_null' ? newLabel : paramA}
                  onChange={(e) => (newType === 'not_null' ? setNewLabel(e.target.value) : setParamA(e.target.value))}
                  placeholder={newType === 'enum' ? 'settled,pending,refunded' : ''}
                  className="mt-0.5 w-full px-2 py-1.5 text-[12px] border border-slate-300 rounded-md bg-white font-mono"
                />
              </label>
            )}

            <div className="sm:col-span-2">
              <button
                type="submit"
                className="w-full inline-flex items-center justify-center gap-1 px-3 py-1.5 text-[12px] font-semibold bg-[#047857] border border-[#065f46] rounded-md hover:bg-[#065f46] text-white transition-colors whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                Evaluate Rule
              </button>
            </div>
          </div>

          {newType === 'not_null' && (
            <p className="text-[11px] text-sky-700 font-medium">
              [Detects blanks, whitespace-only cells, NULL, N/A, #N/A, NA, None, NaN, nil, and undefined (case-insensitive). Rules run immediately when added.]
            </p>
          )}

          {newType === 'regex' && (
            <input
              type="text"
              value={paramA}
              onChange={(e) => setParamA(e.target.value)}
              placeholder="Regex pattern (e.g. ^[^\s@]+@[^\s@]+\.[^\s@]+$)"
              className="w-full px-2.5 py-1.5 text-[12px] border border-slate-300 rounded-md bg-white font-mono"
            />
          )}

          {(newType === 'min_max' || newType === 'length') && (
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                value={paramB}
                onChange={(e) => setParamB(e.target.value)}
                placeholder={newType === 'min_max' ? 'Max value' : 'Max length'}
                className="px-2 py-1.5 text-[12px] border border-slate-300 rounded-md bg-white font-mono"
              />
              <input
                type="text"
                value={newLabel}
                onChange={(e) => setNewLabel(e.target.value)}
                placeholder="Rule label (optional)"
                className="px-2 py-1.5 text-[12px] border border-slate-300 rounded-md bg-white"
              />
            </div>
          )}

          {newType === 'conditional' && (
            <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
              <input
                type="text"
                value={paramA}
                onChange={(e) => setParamA(e.target.value)}
                placeholder="WHEN column equals..."
                className="px-2 py-1.5 text-[12px] border border-slate-300 rounded-md bg-white font-mono"
              />
              <select
                value={paramB || session.headers[1] || session.headers[0]}
                onChange={(e) => setParamB(e.target.value)}
                className="px-2 py-1.5 text-[12px] border border-slate-300 rounded-md bg-white font-mono"
              >
                {session.headers.map((h) => (
                  <option key={h} value={h}>THEN {h}</option>
                ))}
              </select>
              <select
                value={paramC}
                onChange={(e) => setParamC(e.target.value)}
                className="px-2 py-1.5 text-[12px] border border-slate-300 rounded-md bg-white"
              >
                <option value="not_null">Must not be null</option>
                <option value="gt0">Must be &gt; 0</option>
                <option value="lt0">Must be &lt; 0</option>
                <option value="eq">Must equal value</option>
              </select>
              {paramC === 'eq' ? (
                <input
                  type="text"
                  value={paramD}
                  onChange={(e) => setParamD(e.target.value)}
                  placeholder="Expected value"
                  className="px-2 py-1.5 text-[12px] border border-slate-300 rounded-md bg-white font-mono"
                />
              ) : (
                <input
                  type="text"
                  value={newLabel}
                  onChange={(e) => setNewLabel(e.target.value)}
                  placeholder="Rule label (optional)"
                  className="px-2 py-1.5 text-[12px] border border-slate-300 rounded-md bg-white"
                />
              )}
            </div>
          )}
        </form>

        {customRules.length > 0 && (
          <div className="border border-slate-200 rounded-md bg-white overflow-x-auto">
            <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-slate-800">
              Active Rules &amp; Evaluation Results ({customRules.length})
            </div>
            <table className="w-full text-left text-[12px] border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-600 text-[11px]">
                  <th className="py-1.5 px-3 font-semibold w-10">On</th>
                  <th className="py-1.5 px-3 font-semibold">Rule Label</th>
                  <th className="py-1.5 px-3 font-semibold">Column</th>
                  <th className="py-1.5 px-3 font-semibold">Check Type</th>
                  <th className="py-1.5 px-3 font-semibold">Options / Criteria</th>
                  <th className="py-1.5 px-3 font-semibold text-right">Passed</th>
                  <th className="py-1.5 px-3 font-semibold text-right">Failed</th>
                  <th className="py-1.5 px-3 font-semibold text-right w-14">Del</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {customRules.map((rule) => {
                  const res = ruleResults.find((r) => r.ruleId === rule.id);
                  const criteria =
                    rule.type === 'not_null'
                      ? 'Not blank / null token'
                      : rule.type === 'conditional'
                      ? `WHEN "${rule.paramA}" → THEN ${rule.paramB || ''} ${rule.paramC || 'not_null'}${rule.paramD ? ` "${rule.paramD}"` : ''}`
                      : rule.type === 'compare'
                      ? `${rule.paramA || '>='} ${rule.paramB || ''}`
                      : rule.type === 'min_max' || rule.type === 'length'
                      ? `[${rule.paramA || '-∞'}, ${rule.paramB || '∞'}]`
                      : rule.paramA || '—';
                  return (
                    <tr key={rule.id} className={!rule.enabled ? 'opacity-60 bg-slate-50/40' : 'hover:bg-emerald-50/30'}>
                      <td className="py-2 px-3">
                        <input
                          type="checkbox"
                          checked={rule.enabled}
                          onChange={() => onToggleRule(rule.id)}
                          className="rounded border-slate-300 accent-[#047857] cursor-pointer"
                        />
                      </td>
                      <td className="py-2 px-3 font-medium text-slate-900">{rule.label}</td>
                      <td className="py-2 px-3 font-mono text-slate-800">{rule.column}</td>
                      <td className="py-2 px-3 font-mono text-[11px] text-[#065f46]">{rule.type}</td>
                      <td className="py-2 px-3 font-mono text-[11px] text-slate-600 max-w-[260px] truncate" title={criteria}>
                        {criteria}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-emerald-700">
                        {!rule.enabled ? '—' : res ? res.passed.toLocaleString() : '…'}
                      </td>
                      <td className={`py-2 px-3 text-right font-mono tabular-nums ${res && res.failed > 0 ? 'text-red-700 font-bold' : 'text-slate-500'}`}>
                        {!rule.enabled ? 'Disabled' : res ? res.failed.toLocaleString() : 'Pending'}
                      </td>
                      <td className="py-2 px-3 text-right">
                        <button
                          type="button"
                          onClick={() => onDeleteRule(rule.id)}
                          title="Delete rule"
                          className="p-1 text-slate-400 hover:text-red-700"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {ruleResults.some((r) => r.failed > 0) && (
          <div className="border-t border-slate-200 pt-3 space-y-2">
            <div className="text-[12px] font-semibold text-slate-800">Sample Failed Rows</div>
            <div className="space-y-2">
              {ruleResults
                .filter((r) => r.failed > 0)
                .map((r) => (
                  <div key={r.ruleId} className="text-[12px] bg-slate-50 border border-slate-200 rounded-md p-2.5">
                    <div className="font-medium text-slate-900 mb-1">
                      {r.label} <span className="text-red-700 font-mono tabular-nums">({r.failed} failing)</span>
                    </div>
                    <div className="space-y-0.5 font-mono text-[11px] text-slate-600 tabular-nums">
                      {r.sampleFailures.slice(0, 4).map((f, idx) => (
                        <div key={idx}>
                          Row {f.rowNum}: &ldquo;{f.value}&rdquo; — {f.reason}
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
            </div>
          </div>
        )}

        {/* Active File Column Profile Table */}
        <div className="border border-slate-200 rounded-md bg-white overflow-x-auto">
          <div className="px-3 py-2 bg-emerald-50/70 border-b border-emerald-200 flex flex-wrap items-center justify-between gap-2">
            <span className="text-[12px] font-semibold text-[#065f46]">
              Column Profile — Active File ({session.fileName} · {session.totalRows.toLocaleString()} rows · {session.profiles.length} cols)
            </span>
            <span className="text-[11px] text-slate-600">
              Click any column row to select it as Primary Column above.
            </span>
          </div>
          <table className="w-full text-left text-[12px] border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 text-[11px]">
                <th className="py-1.5 px-2.5 font-semibold">#</th>
                <th className="py-1.5 px-2.5 font-semibold">Column</th>
                <th className="py-1.5 px-2.5 font-semibold">Inferred Type</th>
                <th className="py-1.5 px-2.5 font-semibold text-right">Non-Null</th>
                <th className="py-1.5 px-2.5 font-semibold text-right">Null / Blank</th>
                <th className="py-1.5 px-2.5 font-semibold text-right">Distinct</th>
                <th className="py-1.5 px-2.5 font-semibold">Range / Length</th>
                <th className="py-1.5 px-2.5 font-semibold">PII</th>
                <th className="py-1.5 px-2.5 font-semibold">Sample Values</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-mono text-[11.5px] tabular-nums">
              {session.profiles.map((p) => {
                const isSelected = (session.headers.includes(newCol) ? newCol : session.headers[0]) === p.name;
                const rangeLabel =
                  p.minNumeric !== undefined && p.maxNumeric !== undefined
                    ? `${p.minNumeric} .. ${p.maxNumeric}`
                    : `${p.minLength}–${p.maxLength} chars`;
                return (
                  <tr
                    key={p.name}
                    onClick={() => setNewCol(p.name)}
                    className={`cursor-pointer transition-colors ${
                      isSelected ? 'bg-emerald-50 ring-1 ring-inset ring-[#047857]/40' : 'hover:bg-slate-50'
                    }`}
                  >
                    <td className="py-1.5 px-2.5 text-slate-500">{p.index + 1}</td>
                    <td className="py-1.5 px-2.5 font-semibold text-slate-900">{p.name}</td>
                    <td className="py-1.5 px-2.5 text-[#047857]">{p.inferredType}</td>
                    <td className="py-1.5 px-2.5 text-right text-slate-700">{p.nonNullCount.toLocaleString()}</td>
                    <td className={`py-1.5 px-2.5 text-right ${p.nullCount > 0 ? 'text-red-700 font-bold' : 'text-slate-500'}`}>
                      {p.nullCount.toLocaleString()}
                    </td>
                    <td className="py-1.5 px-2.5 text-right text-slate-700">{p.distinctCount.toLocaleString()}</td>
                    <td className="py-1.5 px-2.5 text-slate-600 font-sans text-[11px]">{rangeLabel}</td>
                    <td className="py-1.5 px-2.5 font-sans text-[11px]">
                      {p.piiSuspect ? <span className="text-amber-700 font-semibold">{p.piiSuspect}</span> : <span className="text-slate-400">—</span>}
                    </td>
                    <td className="py-1.5 px-2.5 text-slate-600 max-w-[260px] truncate" title={p.sampleValues.join(', ')}>
                      {p.sampleValues.slice(0, 3).join(', ') || '—'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Validation Rule Reference Guide Table */}
        <div className="border border-slate-200 rounded-md bg-white overflow-x-auto">
          <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 text-[12px] font-semibold text-[#065f46]">
            Validation Rule Reference Guide — How Each Check Works
          </div>
          <table className="w-full text-left text-[12px] border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-600 text-[11px]">
                <th className="py-1.5 px-3 font-semibold w-40">Rule Type</th>
                <th className="py-1.5 px-3 font-semibold">What It Does</th>
                <th className="py-1.5 px-3 font-semibold w-44">Applicable Data Types</th>
                <th className="py-1.5 px-3 font-semibold w-52">Sample Option / Input Values</th>
                <th className="py-1.5 px-3 font-semibold w-56">Example</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 align-top">
              {[
                {
                  name: 'Not Null',
                  code: 'not_null',
                  desc: 'Flags empty cells, whitespace-only text, and null tokens (null, N/A, #N/A, NA, None, NaN, nil, undefined — case-insensitive).',
                  types: 'All types (String, Int64, Float64, Decimal, Boolean, Date, Timestamp)',
                  sample: 'No parameters required (optional Label only).',
                  example: 'order_id → fails "", "   ", "NULL", "N/A".',
                },
                {
                  name: 'Regex (+ Presets)',
                  code: 'regex',
                  desc: 'Tests every non-blank cell against a regular expression or built-in preset. Blank cells pass (pair with Not Null if required).',
                  types: 'String (codes, emails, phones, IDs, dates stored as text)',
                  sample: 'Preset (Email, Phone, UUID, ISO Date) or ^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$',
                  example: 'email → passes "a@b.com", fails "not-an-email".',
                },
                {
                  name: 'Min / Max Range',
                  code: 'min_max',
                  desc: 'Checks that values are valid numbers inside [Min, Max]. Strips $, €, £, ¥, commas, and (123) negatives. Leave either bound blank for one-sided checks.',
                  types: 'Int64, Float64, Decimal (or numeric strings)',
                  sample: 'Min: 0, Max: 50000 (or Min: 1, Max: blank).',
                  example: 'amount with [0, 50000] → fails "-5" and "75000".',
                },
                {
                  name: 'Allowed Enum List',
                  code: 'enum',
                  desc: 'Verifies each cell matches one of the approved comma-separated values (case-insensitive, trimmed).',
                  types: 'String, Boolean, status/category/code columns',
                  sample: 'settled,pending,refunded  or  USD,EUR,GBP',
                  example: 'currency → passes "USD"/"usd", fails "XYZ".',
                },
                {
                  name: 'Length Bounds',
                  code: 'length',
                  desc: 'Checks that the character count of each cell falls within [Min Length, Max Length]. Leave either blank for one-sided checks.',
                  types: 'String, fixed codes (ISO country, ZIP, SKU, account ID)',
                  sample: 'Min Length: 2, Max Length: 2 (or Min: 5, Max: 10).',
                  example: 'country_code [2, 2] → passes "US", fails "USA".',
                },
                {
                  name: 'When → Then (Conditional)',
                  code: 'conditional',
                  desc: 'When the Primary Column matches a trigger value (blank trigger matches nulls), enforces a check on the THEN column.',
                  types: 'Any trigger type; THEN supports Not Null (all), >0 / <0 (numeric), Equals (all)',
                  sample: 'WHEN: refunded, THEN: refund_amt, Check: > 0 (or Equals + expected text).',
                  example: 'If status="refunded" then refund_amt must be > 0.',
                },
                {
                  name: 'Cross-Column Compare',
                  code: 'compare',
                  desc: 'Compares Primary Column against Other Column row-by-row using numeric, ISO date, or case-insensitive text ordering.',
                  types: 'Int64, Float64, Decimal, Date, Timestamp, or comparable String',
                  sample: 'Operator: >=, <=, >, <, ==, !=  +  Other Column.',
                  example: 'ship_date >= order_date or net_amt <= gross_amt.',
                },
              ].map((row) => (
                <tr key={row.code} className="hover:bg-slate-50/70">
                  <td className="py-2 px-3">
                    <div className="font-semibold text-slate-900">{row.name}</div>
                    <div className="font-mono text-[10.5px] text-[#047857]">{row.code}</div>
                  </td>
                  <td className="py-2 px-3 text-slate-700 leading-snug">{row.desc}</td>
                  <td className="py-2 px-3 text-slate-700 text-[11.5px] leading-snug">{row.types}</td>
                  <td className="py-2 px-3 font-mono text-[11px] text-slate-700 leading-snug">{row.sample}</td>
                  <td className="py-2 px-3 font-mono text-[11px] text-slate-600 leading-snug">{row.example}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
