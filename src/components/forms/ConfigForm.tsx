import React, { useState } from 'react';
import { EngineConfig } from '../../types';
import { DEFAULT_CONFIG, computeChunkSizeBytes, computeRustBatchRows, formatBytes, validateConfig } from '../../engine/config';
import { audit } from '../../engine/audit';

const cfgAudit = audit.forForm('EngineConfig');

interface ConfigFormProps {
  config: EngineConfig;
  onSaveConfig: (next: EngineConfig) => void;
}

export const ConfigForm: React.FC<ConfigFormProps> = ({ config, onSaveConfig }) => {
  const [draft, setDraft] = useState<EngineConfig>({ ...config });
  const [savedNotice, setSavedNotice] = useState<string | null>(null);

  const issues = validateConfig(draft);
  const chunkPreview = computeChunkSizeBytes(draft);
  const batchPreview = computeRustBatchRows(draft);

  const update = <K extends keyof EngineConfig>(key: K, value: EngineConfig[K]) => {
    setDraft((prev) => ({ ...prev, [key]: value }));
    setSavedNotice(null);
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    if (issues.length > 0) {
      cfgAudit.warn(`Blocked config save due to validation issue(s): ${issues.map((i) => `${i.field}: ${i.message}`).join('; ')}`, 'E-CFG-VAL');
      return;
    }
    onSaveConfig(draft);
    setSavedNotice('Saved and enforced immediately for all subsequent reads and audit writes.');
  };

  const handleReset = () => {
    setDraft({ ...DEFAULT_CONFIG });
    setSavedNotice(null);
    cfgAudit.action('Loaded default Engine Config values into editor draft (pending Save).');
  };

  return (
    <form onSubmit={handleSave} className="space-y-5 text-[13px]">
      <div className="border-b border-slate-200 pb-3 flex items-center justify-between gap-4">
        <div>
          <h3 className="font-semibold text-slate-900">Runtime Guardrails &amp; Resource Governance</h3>
          <p className="text-[12px] text-slate-600 mt-0.5">
            Stored persistently. Active ingestion jobs snapshot config at start so mid-run edits never corrupt a running job.
          </p>
        </div>
        <div className="text-right font-mono text-[11px] text-slate-500 tabular-nums shrink-0">
          <div>Slice: {formatBytes(chunkPreview)}</div>
          <div>Rust Batch: {batchPreview.toLocaleString()} rows</div>
        </div>
      </div>

      {/* Display, Font Size & Button Size */}
      <div className="space-y-3 bg-emerald-50/40 border border-[#10B981]/50 rounded-md p-4">
        <div className="text-[13px] font-semibold text-[#065f46]">01. Display, Font Size &amp; Button Size</div>
        <p className="text-[12px] text-slate-600">
          Since child forms open maximized inside the MDI frame, increase font and button sizes here for comfortable full-screen readability. Changes apply immediately on Save (and export to the Rust app).
        </p>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[12px]">
              <span className="font-medium text-slate-700">Form Font Size</span>
              <span className="font-mono font-semibold text-[#047857] tabular-nums">{draft.uiFontSize} px</span>
            </div>
            <input
              type="range"
              min={12}
              max={24}
              step={1}
              value={draft.uiFontSize}
              onChange={(e) => update('uiFontSize', Number(e.target.value))}
              className="w-full accent-[#047857]"
            />
            <div className="flex justify-between text-[11px] text-slate-500 font-mono">
              <span>12 px</span>
              <span>16 px</span>
              <span>20 px</span>
              <span>24 px</span>
            </div>
          </div>

          <div className="space-y-1.5">
            <span className="block text-[12px] font-medium text-slate-700">Button Size Preset</span>
            <div className="flex flex-wrap gap-2">
              {(
                [
                  { id: 'normal', label: 'Normal', font: 13 },
                  { id: 'large', label: 'Large (Default)', font: 15 },
                  { id: 'xlarge', label: 'Extra Large', font: 18 },
                ] as const
              ).map((preset) => {
                const active = draft.uiButtonScale === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => {
                      update('uiButtonScale', preset.id);
                      update('uiFontSize', preset.font);
                      cfgAudit.action(`Selected display preset "${preset.label}" (${preset.font}px font, pending Save).`);
                    }}
                    className={`px-3 py-1.5 rounded-md font-semibold border transition-colors ${
                      active
                        ? 'bg-[#047857] text-white border-[#065f46]'
                        : 'bg-[#ecfdf5] text-[#065f46] border-[#047857]/60 hover:bg-[#10B981] hover:text-white'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
        <div className="pt-1 flex flex-wrap items-center gap-3 text-[12px] text-slate-600">
          <span>Preview:</span>
          <button
            type="button"
            onClick={(e) => e.preventDefault()}
            style={{
              fontSize: `${draft.uiFontSize}px`,
              padding:
                draft.uiButtonScale === 'xlarge'
                  ? '10px 22px'
                  : draft.uiButtonScale === 'large'
                  ? '8px 18px'
                  : '5px 12px',
            }}
            className="bg-[#047857] text-white font-semibold border border-[#065f46] rounded-md"
          >
            Sample Action Button
          </button>
        </div>
      </div>

      {/* Resource Budget */}
      <div className="space-y-3 border-t border-slate-100 pt-4">
        <div className="text-[12px] font-semibold text-[#065f46]">02. Memory, File Limits &amp; Throttling</div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <label className="block space-y-1">
            <span className="text-[12px] font-medium text-slate-800">Max RAM Budget (MB)</span>
            <input
              type="number"
              min={256}
              max={65536}
              step={256}
              value={draft.maxRamMb}
              onChange={(e) => update('maxRamMb', Number(e.target.value))}
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md font-mono tabular-nums"
            />
            <span className="block text-[11px] text-sky-700 font-medium leading-snug">
              [Sets the target memory used to calculate safe reading chunk sizes and processing batch sizes.]
            </span>
          </label>
          <label className="block space-y-1">
            <span className="text-[12px] font-medium text-slate-800">Max File Size Guard (MB)</span>
            <input
              type="number"
              min={10}
              max={5120}
              step={10}
              value={draft.maxFileSizeMb}
              onChange={(e) => update('maxFileSizeMb', Number(e.target.value))}
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md font-mono tabular-nums"
            />
            <span className="block text-[11px] text-sky-700 font-medium leading-snug">
              [Blocks loading any file larger than this limit to protect your system from accidental huge uploads.]
            </span>
          </label>
          <label className="block space-y-1">
            <span className="text-[12px] font-medium text-slate-800">Worker Threads</span>
            <input
              type="number"
              min={1}
              max={32}
              value={draft.workerThreads}
              onChange={(e) => update('workerThreads', Number(e.target.value))}
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md font-mono tabular-nums"
            />
            <span className="block text-[11px] text-sky-700 font-medium leading-snug">
              [Controls how many CPU workers are planned in the Rust configuration for parallel tasks.]
            </span>
          </label>
          <label className="block space-y-1">
            <span className="text-[12px] font-medium text-slate-800">Background Yield (ms)</span>
            <input
              type="number"
              min={0}
              max={500}
              value={draft.yieldMs}
              onChange={(e) => update('yieldMs', Number(e.target.value))}
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md font-mono tabular-nums"
            />
            <span className="block text-[11px] text-sky-700 font-medium leading-snug">
              [Short pause between batches so screens and progress bars stay smooth. Use 0 for max speed.]
            </span>
          </label>
        </div>
      </div>

      {/* Paths & Audit Storage */}
      <div className="space-y-3 border-t border-slate-100 pt-4">
        <div className="text-[12px] font-semibold text-[#065f46]">03. Directories &amp; Audit Format</div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <label className="block space-y-1">
            <span className="text-[12px] font-medium text-slate-800">Templates Directory</span>
            <input
              type="text"
              value={draft.templatesDir}
              onChange={(e) => update('templatesDir', e.target.value)}
              placeholder="./templates"
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md font-mono text-[12px]"
            />
            <span className="block text-[11px] text-sky-700 font-medium leading-snug">
              [Folder where reusable rule templates (columns, renames, defaults, PK &amp; checks) are loaded and saved.]
            </span>
          </label>
          <label className="block space-y-1">
            <span className="text-[12px] font-medium text-slate-800">Audit Log Directory</span>
            <input
              type="text"
              value={draft.auditDir}
              onChange={(e) => update('auditDir', e.target.value)}
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md font-mono text-[12px]"
            />
            <span className="block text-[11px] text-sky-700 font-medium leading-snug">
              [Folder where tamper-evident activity logs (.log or .ndjson) are stored for compliance review.]
            </span>
          </label>
          <label className="block space-y-1">
            <span className="text-[12px] font-medium text-slate-800">Spill-to-Disk Directory</span>
            <input
              type="text"
              value={draft.spillDir}
              onChange={(e) => update('spillDir', e.target.value)}
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md font-mono text-[12px]"
            />
            <span className="block text-[11px] text-amber-700 font-medium leading-snug">
              [Reserved scratch folder for temporary disk overflow when future out-of-core processing exceeds RAM. Today it is validated and saved in config; nothing is written here yet during normal runs.]
            </span>
          </label>
          <label className="block space-y-1">
            <span className="text-[12px] font-medium text-slate-800">Quarantine Dead-Letter Dir</span>
            <input
              type="text"
              value={draft.quarantineDir}
              onChange={(e) => update('quarantineDir', e.target.value)}
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md font-mono text-[12px]"
            />
            <span className="block text-[11px] text-sky-700 font-medium leading-snug">
              [Folder where rejected or duplicate rows are separated out during export for manual review.]
            </span>
          </label>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <label className="block space-y-1">
            <span className="text-[12px] font-medium text-slate-800">Audit File Format</span>
            <select
              value={draft.auditFormat}
              onChange={(e) => update('auditFormat', e.target.value as EngineConfig['auditFormat'])}
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md bg-white"
            >
              <option value="readable">Human-Readable Log (.log)</option>
              <option value="ndjson">Structured NDJSON (.ndjson)</option>
            </select>
            <span className="block text-[11px] text-sky-700 font-medium leading-snug">
              [Pick easy-to-read text (.log) for humans or structured lines (.ndjson) for hash-chain checks and SIEM tools.]
            </span>
          </label>
          <label className="block space-y-1">
            <span className="text-[12px] font-medium text-slate-800">Rotation Size (MB)</span>
            <input
              type="number"
              min={5}
              max={1024}
              value={draft.auditRotationMb}
              onChange={(e) => update('auditRotationMb', Number(e.target.value))}
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md font-mono tabular-nums"
            />
            <span className="block text-[11px] text-sky-700 font-medium leading-snug">
              [Maximum size of a single audit log file before starting a fresh rotated file (used in Rust config).]
            </span>
          </label>
          <label className="block space-y-1">
            <span className="text-[12px] font-medium text-slate-800">Retention Window (Days)</span>
            <input
              type="number"
              min={7}
              max={3650}
              value={draft.auditRetentionDays}
              onChange={(e) => update('auditRetentionDays', Number(e.target.value))}
              className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md font-mono tabular-nums"
            />
            <span className="block text-[11px] text-sky-700 font-medium leading-snug">
              [Target number of days to keep historical audit logs before archiving or pruning.]
            </span>
          </label>
        </div>
      </div>

      {/* Enforcement Policies */}
      <div className="space-y-2.5 border-t border-slate-100 pt-4">
        <div className="text-[12px] font-semibold text-[#065f46]">04. Safety &amp; Enforcement Policies</div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <label className="flex items-start gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={draft.auditMaskPii}
              onChange={(e) => update('auditMaskPii', e.target.checked)}
              className="mt-0.5 rounded border-slate-300 accent-[#047857]"
            />
            <span>
              <span className="font-medium text-slate-900">Mask PII inside audit logs</span>
              <span className="block text-[11.5px] text-sky-700 font-medium">[Redacts emails, tax IDs, and card-like digits before writing to disk.]</span>
            </span>
          </label>
          <label className="flex items-start gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={draft.strictMode}
              onChange={(e) => update('strictMode', e.target.checked)}
              className="mt-0.5 rounded border-slate-300 accent-[#047857]"
            />
            <span>
              <span className="font-medium text-slate-900">Strict mode (abort on first cast error)</span>
              <span className="block text-[11.5px] text-sky-700 font-medium">[Overrides per-column coercion policy during enforcement.]</span>
            </span>
          </label>
          <label className="flex items-start gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={draft.readOnlySource}
              onChange={(e) => update('readOnlySource', e.target.checked)}
              className="mt-0.5 rounded border-slate-300 accent-[#047857]"
            />
            <span>
              <span className="font-medium text-slate-900">Read-only source lock</span>
              <span className="block text-[11.5px] text-sky-700 font-medium">[Prevents overwriting the original input file under any circumstance.]</span>
            </span>
          </label>
          <label className="flex items-start gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              checked={draft.exportChecksumSidecar}
              onChange={(e) => update('exportChecksumSidecar', e.target.checked)}
              className="mt-0.5 rounded border-slate-300 accent-[#047857]"
            />
            <span>
              <span className="font-medium text-slate-900">Write manifest &amp; SHA-256 sidecar</span>
              <span className="block text-[11.5px] text-sky-700 font-medium">[Produces verifiable lineage metadata alongside cleaned exports.]</span>
            </span>
          </label>
        </div>
      </div>

      {issues.length > 0 && (
        <div className="p-3 bg-red-50 border border-red-200 rounded-md text-[12px] text-red-800 space-y-1">
          {issues.map((i) => (
            <div key={i.field}>{i.message}</div>
          ))}
        </div>
      )}

      {savedNotice && (
        <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-md text-[12px] text-emerald-800">
          {savedNotice}
        </div>
      )}

      <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-slate-200">
        <button
          type="button"
          onClick={handleReset}
          className="px-4 py-2 bg-[#ecfdf5] border border-[#047857] text-[#065f46] rounded-md hover:bg-[#10B981] hover:text-white font-semibold transition-colors"
        >
          Reset Defaults
        </button>
        <button
          type="submit"
          disabled={issues.length > 0}
          className="px-5 py-2 bg-[#047857] text-white border border-[#065f46] rounded-md hover:bg-[#10B981] disabled:opacity-50 font-semibold transition-colors"
        >
          Save &amp; Apply Config
        </button>
      </div>
    </form>
  );
};
