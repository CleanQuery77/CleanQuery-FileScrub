import React, { useState } from 'react';
import { Plus, Trash2, Sparkles } from 'lucide-react';
import {
  CustomValidationRule,
  DedupPolicy,
  FileSession,
  PkCheckResult,
  RuleCheckResult,
  ValidationRuleType,
} from '../../types';
import { REGEX_PRESETS, proposeRulesFromSession } from '../../engine/governance';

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
  onRunCustomRules: () => void;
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
  onRunCustomRules,
}) => {
  const [newCol, setNewCol] = useState('');
  const [newType, setNewType] = useState<ValidationRuleType>('not_null');
  const [newLabel, setNewLabel] = useState('');
  const [paramA, setParamA] = useState('');
  const [paramB, setParamB] = useState('');
  const [paramC, setParamC] = useState('not_null');
  const [paramD, setParamD] = useState('');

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
    const column = newCol || session.headers[0];
    if (!column) return;

    const pB =
      newType === 'conditional' || newType === 'compare'
        ? paramB || session.headers[1] || session.headers[0]
        : paramB.trim() || undefined;
    const pA = newType === 'compare' ? paramA || '>=' : paramA.trim();

    const defaultLabels: Record<ValidationRuleType, string> = {
      not_null: `${column} must not be null`,
      regex: `${column} matches /${pA}/`,
      min_max: `${column} between ${pA || '-∞'} and ${pB || '∞'}`,
      enum: `${column} in allowed list`,
      length: `${column} length [${pA || 0}, ${pB || '∞'}]`,
      conditional: `If ${column}="${pA}" then ${pB} ${paramC}`,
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
    setParamB('');
    setParamD('');
  };

  return (
    <div className="space-y-6 text-[13px]">
      {/* Composite Primary Key Check + Deduplication Policy */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-semibold text-[#065f46]">01. Composite Primary Key &amp; Deduplication Policy</h3>
            <p className="text-[12px] text-slate-600 mt-0.5">Select key columns and choose how Export Cleaned handles duplicate keys.</p>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handlePropose}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-emerald-200 bg-emerald-50/60 text-emerald-800 text-[12px] font-medium rounded-md hover:bg-emerald-100/70 whitespace-nowrap"
            >
              <Sparkles className="w-3.5 h-3.5 text-[#047857]" />
              Propose Rules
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

        <div className="flex flex-wrap gap-1.5">
          {session.headers.map((col) => {
            const active = pkColumns.includes(col);
            return (
              <button
                key={col}
                type="button"
                onClick={() => togglePkCol(col)}
                className={`px-2.5 py-1 text-[12px] font-mono rounded-md border transition-colors ${
                  active
                    ? 'bg-[#047857] text-white border-[#047857]'
                    : 'bg-white text-slate-700 border-slate-200 hover:border-emerald-400'
                }`}
              >
                {col}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-[12px]">
          <span className="text-slate-600 font-medium">Duplicate Key Action on Export:</span>
          <select
            value={dedupPolicy}
            onChange={(e) => onChangeDedupPolicy(e.target.value as DedupPolicy)}
            className="px-2.5 py-1 border border-slate-300 rounded-md bg-white text-slate-800"
          >
            <option value="none">Keep all rows (report only)</option>
            <option value="keep_first">Keep first occurrence (quarantine extras)</option>
            <option value="keep_last">Keep last occurrence (quarantine older)</option>
            <option value="quarantine_all_dups">Quarantine all duplicate rows</option>
          </select>
        </div>

        {pkResult && (
          <div className="border border-slate-200 rounded-md p-3.5 space-y-3 bg-slate-50/50">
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
            <p className="text-[12px] text-slate-600 mt-0.5">Supports NOT NULL, Regex presets, Range, Enum, When→Then conditions, and Column comparisons.</p>
          </div>
          <button
            type="button"
            disabled={customRules.length === 0}
            onClick={onRunCustomRules}
            className="px-3.5 py-1.5 bg-[#047857] text-white text-[12px] font-medium rounded-md hover:bg-[#065f46] disabled:opacity-40 whitespace-nowrap"
          >
            Run Rules ({customRules.filter((r) => r.enabled).length} active)
          </button>
        </div>

        <form onSubmit={handleCreateRule} className="space-y-2 p-3 bg-slate-50 border border-slate-200 rounded-md">
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
            <label className="sm:col-span-3 block">
              <span className="text-[11px] text-slate-500">Primary Column</span>
              <select
                value={newCol || session.headers[0] || ''}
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
                  setNewType(e.target.value as ValidationRuleType);
                  setParamA('');
                  setParamB('');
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
                className="w-full inline-flex items-center justify-center gap-1 px-3 py-1.5 text-[12px] font-medium bg-white border border-[#047857]/40 rounded-md hover:bg-emerald-50 text-[#047857] transition-colors"
              >
                <Plus className="w-3.5 h-3.5" />
                Add Rule
              </button>
            </div>
          </div>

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
          <div className="divide-y divide-slate-100 border-t border-slate-200">
            {customRules.map((rule) => {
              const res = ruleResults.find((r) => r.ruleId === rule.id);
              return (
                <div key={rule.id} className="py-2.5 flex flex-wrap items-center justify-between gap-3">
                  <label className="flex items-center gap-2.5 cursor-pointer min-w-0">
                    <input
                      type="checkbox"
                      checked={rule.enabled}
                      onChange={() => onToggleRule(rule.id)}
                      className="rounded border-slate-300 accent-[#047857]"
                    />
                    <div className="min-w-0">
                      <div className="font-medium text-slate-900 truncate">{rule.label}</div>
                      <div className="text-[11px] font-mono text-slate-500">
                        {rule.column} · {rule.type}
                        {rule.paramA ? ` (${rule.paramA}${rule.paramB ? ` → ${rule.paramB}` : ''})` : ''}
                      </div>
                    </div>
                  </label>
                  <div className="flex items-center gap-3 shrink-0">
                    {res && (
                      <div className="text-[12px] font-mono tabular-nums">
                        <span className="text-emerald-700">{res.passed.toLocaleString()} ok</span>
                        <span className="text-slate-300 mx-1.5">/</span>
                        <span className={res.failed > 0 ? 'text-red-700 font-medium' : 'text-slate-500'}>
                          {res.failed.toLocaleString()} fail
                        </span>
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={() => onDeleteRule(rule.id)}
                      title="Delete rule"
                      className="p-1 text-slate-400 hover:text-red-700"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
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
      </div>
    </div>
  );
};
