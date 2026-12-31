import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Upload, FileSpreadsheet, XCircle, Database, Download, Trash2, RefreshCw } from 'lucide-react';
import {
  BatchRunEntry,
  CheckpointState,
  EngineConfig,
  FileSession,
  IngestProgress,
  PreFlightItem,
  RuleTemplate,
} from '../../types';
import { computeChunkSizeBytes, computeRustBatchRows, formatBytes } from '../../engine/config';
import { downloadTextFile } from '../../engine/fileEngine';
import { getMemorySnapshot, runPreFlightChecks } from '../../engine/governance';
import { audit } from '../../engine/audit';

export type IngestTemplateMode = 'unset' | 'none' | 'existing' | 'new';

export interface IngestTemplateChoice {
  mode: IngestTemplateMode;
  existingTemplateId: string;
  newTemplateName: string;
  newTemplateDescription: string;
}

const ACCEPTED_EXTENSIONS =
  '.csv,.tsv,.psv,.json,.jsonl,.ndjson,.xml,.parquet,.pq,.xlsx,.xlsm,.xlsb,.xls,.ods,.avro,.orc,.feather,.arrow,.ipc,.gz,.zst,.bz2,.zip,.dat,.txt,.fwf,.sqlite,.db';

interface IngestFormProps {
  config: EngineConfig;
  session: FileSession | null;
  progress: IngestProgress;
  templates: RuleTemplate[];
  appliedTemplateName?: string;
  templateChoice: IngestTemplateChoice;
  onChangeTemplateChoice: (next: IngestTemplateChoice) => void;
  onApplyExistingTemplate: (tpl: RuleTemplate) => void;
  onCreateNewTemplateNow: (name: string, description: string) => void;
  onUpdateActiveTemplate: (tpl: RuleTemplate) => void;
  onDeleteTemplate: (id: string) => void;
  onImportTemplate: (tpl: RuleTemplate) => void;
  onSkipTemplateNow: () => void;
  onSelectFiles: (files: File[]) => void;
  onGenerateTestDataset: (rows: number) => void;
  onCancelIngest: () => void;
  checkpoint: CheckpointState | null;
  onClearCheckpoint: () => void;
  batchMode: boolean;
  onToggleBatchMode: (enabled: boolean) => void;
  batchLog: BatchRunEntry[];
}

export const IngestForm: React.FC<IngestFormProps> = ({
  config,
  session,
  progress,
  templates,
  appliedTemplateName,
  templateChoice,
  onChangeTemplateChoice,
  onApplyExistingTemplate,
  onCreateNewTemplateNow,
  onUpdateActiveTemplate,
  onDeleteTemplate,
  onImportTemplate,
  onSkipTemplateNow,
  onSelectFiles,
  onGenerateTestDataset,
  onCancelIngest,
  checkpoint,
  onClearCheckpoint,
  batchMode,
  onToggleBatchMode,
  batchLog,
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const tplImportRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [preFlight, setPreFlight] = useState<PreFlightItem[]>([]);

  const chunkBytes = computeChunkSizeBytes(config);
  const rustBatch = computeRustBatchRows(config);
  const isBusy = progress.status === 'reading';
  const memSnap = getMemorySnapshot(session, config);

  const refreshPreFlight = useCallback(() => {
    void runPreFlightChecks(config, session?.fileSizeBytes).then(setPreFlight);
  }, [config, session?.fileSizeBytes]);

  useEffect(() => {
    refreshPreFlight();
  }, [refreshPreFlight]);

  const selectedTemplate =
    templates.find((t) => t.id === templateChoice.existingTemplateId) ?? templates[0] ?? null;

  const isTemplateReady =
    templateChoice.mode === 'none' ||
    (templateChoice.mode === 'existing' && Boolean(selectedTemplate)) ||
    (templateChoice.mode === 'new' && templateChoice.newTemplateName.trim().length > 0);

  const templateRequirementMessage =
    templateChoice.mode === 'unset'
      ? 'Select a Rule Template option in Step 1 (Use Existing, Create New, or No Template) before choosing a file.'
      : templateChoice.mode === 'existing' && !selectedTemplate
      ? 'No existing template is selected. Import a JSON template, create a new one, or choose No Template.'
      : templateChoice.mode === 'new' && !templateChoice.newTemplateName.trim()
      ? 'Enter a template name in Step 1 before choosing a file.'
      : '';

  const computeMatch = (tpl: RuleTemplate | null) => {
    if (!tpl || !session || !session.isTextParsed) return null;
    const activeCols = new Set(session.headers);
    const tplCols = tpl.castRules.map((c) => c.column);
    const matched = tplCols.filter((c) => activeCols.has(c)).length;
    const missing = tplCols.filter((c) => !activeCols.has(c));
    return { matched, total: tplCols.length, missing };
  };

  const matchInfo = computeMatch(selectedTemplate);

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    if (!isTemplateReady) return;
    const files = Array.from(e.dataTransfer.files);
    if (files.length > 0) onSelectFiles(files);
  };

  const getTemplatePath = (name: string) => {
    const dir = (config.templatesDir?.trim() || './templates').replace(/[\\/]+$/, '');
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'template';
    return `${dir}/${slug}.template.json`;
  };

  const handleModeChange = (mode: IngestTemplateMode) => {
    const nextId =
      mode === 'existing'
        ? templateChoice.existingTemplateId || templates[0]?.id || ''
        : templateChoice.existingTemplateId;
    const nextTpl = templates.find((t) => t.id === nextId) ?? templates[0] ?? null;
    const detail =
      mode === 'none'
        ? 'No Template (ad-hoc run)'
        : mode === 'existing' && nextTpl
        ? `Existing Template — name="${nextTpl.name}" (v${nextTpl.version}), path="${getTemplatePath(nextTpl.name)}"`
        : mode === 'new'
        ? `Create New Template — name="${templateChoice.newTemplateName.trim() || '(pending)'}"${templateChoice.newTemplateName.trim() ? `, path="${getTemplatePath(templateChoice.newTemplateName.trim())}"` : ''}`
        : mode;
    audit.forForm('IngestEngine').action(`Selected Rule Template mode: "${templateChoice.mode}" → "${mode}" [${detail}].`);
    onChangeTemplateChoice({ ...templateChoice, mode, existingTemplateId: nextId });
  };

  const handleImportJson = async (file: File) => {
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as RuleTemplate;
      if (!parsed.name || !Array.isArray(parsed.castRules)) {
        throw new Error('Missing required template fields (name, castRules).');
      }
      const imported = { ...parsed, id: `tpl-${Date.now().toString(36)}` };
      onImportTemplate(imported);
      onChangeTemplateChoice({ ...templateChoice, mode: 'existing', existingTemplateId: imported.id });
      setImportError(null);
      audit.forForm('RuleTemplates').action(`Imported rule template "${imported.name}" v${imported.version} from "${file.name}".`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Invalid template JSON.';
      setImportError(msg);
      audit.forForm('RuleTemplates').error(`Failed to import template JSON "${file.name}": ${msg}`, 'E-TPL-004');
    }
  };

  return (
    <div className="space-y-5 text-[13px]">
      {/* CleanQuery-FileScrub Brand Banner */}
      <div className="border border-[#10B981]/60 rounded-md overflow-hidden bg-[#06241d] shadow-xs">
        <img
          src="/assets/aistudio/03_CleanQuery_LinkedIn_Company_Cover_Banner_1128x191_5a2d19ed.png"
          alt="CleanQuery — Clean Data. Clear Answers."
          className="w-full h-20 sm:h-24 object-cover object-center"
        />
      </div>

      {/* Resumable Checkpoint Banner */}
      {checkpoint && (
        <div className="border border-amber-300 bg-amber-50 rounded-md p-3 flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5 text-[12px] text-amber-950 min-w-0">
            <div className="font-semibold">
              Saved Checkpoint Available ({checkpoint.reason === 'cancelled' ? 'Cancelled' : checkpoint.reason === 'error' ? 'Interrupted by Error' : 'In Progress'})
            </div>
            <div className="font-mono tabular-nums text-amber-900 break-all">
              {checkpoint.fileName} · {formatBytes(checkpoint.lastByteOffset)} / {formatBytes(checkpoint.fileSizeBytes)} · {checkpoint.rowsProcessed.toLocaleString()} rows · {new Date(checkpoint.savedAt).toLocaleTimeString()}
            </div>
            <div className="text-[11.5px] text-amber-800">
              Desktop Rust resumes directly from this byte offset via <span className="font-mono">.checkpoint</span> state without re-reading earlier chunks.
            </div>
          </div>
          <button
            type="button"
            onClick={onClearCheckpoint}
            className="px-3 py-1.5 text-[12px] font-medium bg-white border border-amber-300 rounded-md text-amber-950 hover:bg-amber-100 shrink-0 whitespace-nowrap"
          >
            Dismiss Checkpoint
          </button>
        </div>
      )}

      {/* Step 1: Mandatory Unified Rule Template Control */}
      <div
        className={`rounded-md p-4 bg-white space-y-3 border ${
          isTemplateReady ? 'border-slate-200' : 'border-[#10B981]'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-[13px] font-semibold text-slate-900">
              1. Rule Template for This File <span className="text-[#047857]">*</span>
            </h3>
            <p className="text-[12px] text-slate-500 mt-0.5">
              Required before choosing a file. Use an existing template, create a new one, import JSON, or run without a template.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {appliedTemplateName ? (
              <span className="text-[12px] font-mono text-[#047857] font-medium">
                Active: {appliedTemplateName}
              </span>
            ) : !isTemplateReady ? (
              <span className="text-[12px] font-medium text-[#047857]">Selection required</span>
            ) : (
              <span className="text-[12px] text-slate-400">No template attached</span>
            )}
            <input
              ref={tplImportRef}
              type="file"
              accept=".json"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handleImportJson(f);
                e.target.value = '';
              }}
            />
            <button
              type="button"
              onClick={() => tplImportRef.current?.click()}
              className="px-2.5 py-1 text-[11.5px] font-medium border border-slate-200 rounded text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              Import JSON
            </button>
          </div>
        </div>

        {importError && (
          <div className="p-2 bg-red-50 border border-red-200 rounded text-[12px] text-red-700">{importError}</div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {(
            [
              {
                mode: 'existing' as const,
                title: `Use Existing (${templates.length})`,
                desc: 'Apply a saved JSON rule template to enforce consistent schemas & defaults.',
              },
              {
                mode: 'new' as const,
                title: 'Create New Template',
                desc: 'Build a reusable template from this file’s detected columns & settings.',
              },
              {
                mode: 'none' as const,
                title: 'No Template',
                desc: 'Run ad-hoc using auto-detected types without attaching a template.',
              },
            ]
          ).map((opt) => {
            const active = templateChoice.mode === opt.mode;
            return (
              <button
                key={opt.mode}
                type="button"
                aria-pressed={active}
                onClick={() => handleModeChange(opt.mode)}
                className={`text-left px-4 py-3 rounded-md border-2 transition-all cursor-pointer shadow-sm ${
                  active
                    ? 'bg-[#047857] text-white border-[#065f46] ring-2 ring-[#10B981]/60'
                    : 'bg-white text-slate-900 border-[#047857]/50 hover:bg-emerald-50 hover:border-[#047857]'
                }`}
              >
                <div className={`text-[13.5px] font-bold flex items-center justify-between gap-2 ${active ? 'text-white' : 'text-[#065f46]'}`}>
                  <span>{opt.title}</span>
                  <span
                    className={`w-2.5 h-2.5 rounded-full shrink-0 border ${
                      active ? 'bg-white border-white' : 'bg-transparent border-[#047857]'
                    }`}
                  />
                </div>
                <div className={`text-[11.5px] mt-1 leading-snug ${active ? 'text-emerald-50' : 'text-slate-600'}`}>
                  {opt.desc}
                </div>
              </button>
            );
          })}
        </div>

        {templateChoice.mode === 'existing' && (
          <div className="space-y-2 pt-1">
            {templates.length === 0 ? (
              <div className="text-[12px] text-slate-600 flex flex-wrap items-center gap-2">
                <span>No saved templates yet. Switch to &ldquo;Create New Template&rdquo;, import a JSON file, or run with &ldquo;No Template&rdquo;.</span>
                <button
                  type="button"
                  onClick={() => handleModeChange('new')}
                  className="text-[#047857] font-medium hover:underline"
                >
                  Create one now
                </button>
              </div>
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                <select
                  value={selectedTemplate?.id ?? ''}
                  onChange={(e) => {
                    const picked = templates.find((t) => t.id === e.target.value);
                    if (picked) {
                      audit.forForm('IngestEngine').action(
                        `Selected Existing Template: name="${picked.name}" (v${picked.version}), path="${getTemplatePath(picked.name)}".`
                      );
                    }
                    onChangeTemplateChoice({ ...templateChoice, existingTemplateId: e.target.value });
                  }}
                  className="flex-1 min-w-[210px] px-2.5 py-1.5 text-[12px] border border-slate-300 rounded-md bg-white text-slate-900"
                >
                  {templates.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} v{t.version} ({t.pkColumns.length} PK · {t.customRules.length} rules · {t.castRules.length} casts)
                    </option>
                  ))}
                </select>
                {session && session.isTextParsed && selectedTemplate && (
                  <>
                    <button
                      type="button"
                      onClick={() => onApplyExistingTemplate(selectedTemplate)}
                      className="px-3 py-1.5 bg-[#047857] hover:bg-[#10B981] text-white text-[12px] font-semibold border border-[#065f46] rounded-md whitespace-nowrap transition-colors"
                    >
                      Apply
                    </button>
                    <button
                      type="button"
                      onClick={() => onUpdateActiveTemplate(selectedTemplate)}
                      title="Save current PK checks, rules, and casts into this template as a new version"
                      className="px-3 py-1.5 border border-slate-300 text-slate-700 text-[12px] font-medium rounded-md hover:bg-slate-50 whitespace-nowrap"
                    >
                      Update v{selectedTemplate.version + 1}
                    </button>
                  </>
                )}
                {selectedTemplate && (
                  <>
                    <button
                      type="button"
                      title="Export template JSON"
                      onClick={() =>
                        downloadTextFile(
                          `${selectedTemplate.name.toLowerCase().replace(/[^a-z0-9]+/g, '_')}.template.json`,
                          JSON.stringify(selectedTemplate, null, 2),
                          'application/json'
                        )
                      }
                      className="p-1.5 border border-slate-200 rounded-md text-slate-600 hover:bg-slate-50"
                    >
                      <Download className="w-3.5 h-3.5" />
                    </button>
                    <button
                      type="button"
                      title="Delete template"
                      onClick={() => onDeleteTemplate(selectedTemplate.id)}
                      className="p-1.5 border border-slate-200 rounded-md text-slate-500 hover:text-red-700 hover:bg-red-50"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </>
                )}
              </div>
            )}

            {selectedTemplate && matchInfo && (
              <div className="text-[12px] font-mono tabular-nums text-slate-600">
                Column match on active file:{' '}
                <span className={matchInfo.missing.length === 0 ? 'text-emerald-700 font-medium' : 'text-amber-700 font-medium'}>
                  {matchInfo.matched}/{matchInfo.total} matched
                </span>
                {matchInfo.missing.length > 0 && (
                  <span className="font-sans text-amber-800 ml-1">
                    — missing: {matchInfo.missing.join(', ')}
                  </span>
                )}
              </div>
            )}
            {selectedTemplate && !session && (
              <div className="text-[11.5px] text-slate-500">
                Will apply automatically once your file finishes ingesting.
              </div>
            )}
          </div>
        )}

        {templateChoice.mode === 'new' && (
          <div className="space-y-2.5 pt-1">
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
              <input
                type="text"
                value={templateChoice.newTemplateName}
                onChange={(e) =>
                  onChangeTemplateChoice({ ...templateChoice, newTemplateName: e.target.value })
                }
                placeholder="Template name (e.g. Monthly Orders Ledger)"
                className="sm:col-span-5 px-2.5 py-1.5 text-[12px] border border-slate-300 rounded-md"
              />
              <input
                type="text"
                value={templateChoice.newTemplateDescription}
                onChange={(e) =>
                  onChangeTemplateChoice({ ...templateChoice, newTemplateDescription: e.target.value })
                }
                placeholder="Description (optional)"
                className="sm:col-span-5 px-2.5 py-1.5 text-[12px] border border-slate-300 rounded-md"
              />
              {session && session.isTextParsed ? (
                <button
                  type="button"
                  disabled={!templateChoice.newTemplateName.trim()}
                  onClick={() =>
                    onCreateNewTemplateNow(
                      templateChoice.newTemplateName.trim(),
                      templateChoice.newTemplateDescription.trim()
                    )
                  }
                  className="sm:col-span-2 px-3 py-1.5 bg-[#047857] hover:bg-[#10B981] text-white text-[12px] font-semibold border border-[#065f46] rounded-md disabled:opacity-40 whitespace-nowrap transition-colors"
                >
                  Save Now
                </button>
              ) : (
                <div className="sm:col-span-2 flex items-center text-[11px] text-slate-500 px-1">
                  Auto-saves on load
                </div>
              )}
            </div>
            <div className="text-[11.5px] text-slate-500">
              {session
                ? 'Saves the active file’s schema, PK checks, custom rules, and cast settings as a reusable template.'
                : 'When your file loads, a new template will be created and saved from its detected columns automatically.'}
            </div>
          </div>
        )}

        {templateChoice.mode === 'none' && (
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[12px] text-slate-600">
            <span>File will be processed ad-hoc using auto-inferred column types only.</span>
            {session && appliedTemplateName && (
              <button
                type="button"
                onClick={onSkipTemplateNow}
                className="px-3 py-1 border border-slate-300 rounded text-[12px] font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
              >
                Detach Active Template
              </button>
            )}
          </div>
        )}
        {templateChoice.mode === 'unset' && (
          <div className="pt-1 text-[12px] font-medium text-[#047857]">
            Choose one of the three options above to unlock file ingestion in Step 2.
          </div>
        )}
      </div>

      {/* Step 2: Dropzone (locked until Step 1 choice is completed) */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          if (isTemplateReady) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        className={`border border-dashed rounded-md p-6 text-center transition-colors ${
          !isTemplateReady
            ? 'border-slate-300 bg-slate-100/80 opacity-80'
            : dragging
            ? 'border-[#10B981] bg-emerald-50/60'
            : 'border-slate-300 bg-slate-50/60'
        }`}
      >
        <input
          ref={inputRef}
          type="file"
          multiple
          disabled={!isTemplateReady}
          className="hidden"
          accept={ACCEPTED_EXTENSIONS}
          onChange={(e) => {
            const list = e.target.files ? Array.from(e.target.files) : [];
            if (list.length > 0 && isTemplateReady) onSelectFiles(list);
            e.target.value = '';
          }}
        />
        <div className="mx-auto mb-3 w-10 h-10 rounded-md bg-white border border-slate-200 flex items-center justify-center text-[#047857]">
          <Upload className="w-5 h-5" />
        </div>
        <h3 className="text-[15px] font-semibold text-slate-900">
          2. Drop a file to start chunked single-read ingestion
        </h3>
        {!isTemplateReady && (
          <div className="mt-2 mx-auto max-w-lg px-3 py-2 bg-emerald-50 border border-[#10B981]/50 rounded-md text-[12px] font-medium text-[#065f46]">
            {templateRequirementMessage}
          </div>
        )}
        <p className="text-[13px] text-slate-600 mt-1.5 max-w-lg mx-auto leading-relaxed">
          Supports CSV, TSV, PSV, JSON/JSONL, XML, <strong>.gz</strong> streams, and fixed-width flat files live in browser — plus Parquet, Avro, ORC, Arrow/Feather, Excel, Delta Lake, Iceberg, <strong>.zst/.bz2/.zip</strong>, and <strong>SQLite</strong> in the Rust desktop app. Multi-file drops keep the <strong>last file</strong>.
        </p>

        <div className="mt-4 flex flex-wrap items-center justify-center gap-2.5">
          <button
            type="button"
            disabled={isBusy || !isTemplateReady}
            onClick={() => inputRef.current?.click()}
            className="px-4 py-2 bg-[#047857] hover:bg-[#10B981] text-white text-[13px] font-semibold border border-[#065f46] rounded-md disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
          >
            Choose File
          </button>
          <button
            type="button"
            disabled={isBusy || !isTemplateReady}
            onClick={() => onGenerateTestDataset(1200)}
            className="px-4 py-2 bg-[#ecfdf5] hover:bg-[#10B981] hover:text-white border border-[#047857] text-[#065f46] text-[13px] font-semibold rounded-md disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
          >
            Generate test dataset (1,200 rows)
          </button>
          <button
            type="button"
            disabled={isBusy || !isTemplateReady}
            onClick={() => onGenerateTestDataset(10000)}
            className="px-3.5 py-2 bg-[#ecfdf5] hover:bg-[#10B981] hover:text-white border border-[#047857] text-[#065f46] text-[13px] font-semibold rounded-md disabled:opacity-40 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
          >
            Stress test (10,000 rows)
          </button>
        </div>

        <label className="mt-4 pt-3 border-t border-slate-200 inline-flex items-center gap-2 text-[12px] text-slate-700 cursor-pointer">
          <input
            type="checkbox"
            checked={batchMode}
            onChange={(e) => onToggleBatchMode(e.target.checked)}
            className="rounded border-slate-300 accent-[#047857]"
          />
          <span>
            Sequential Batch Queue Mode <span className="text-slate-500">(default OFF = keep last file only; when ON, runs multi-file drops one at a time)</span>
          </span>
        </label>
      </div>

      {/* Live streaming progress bar (always visible on Ingest screen) */}
      <div className="border border-slate-200 rounded-md p-4 bg-white space-y-2.5">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="font-medium text-slate-900 truncate">
              {progress.status === 'idle' && 'Ingestion Progress — Ready (waiting for file selection)'}
              {progress.status === 'reading' && (progress.stage || `Streaming ${progress.fileName}...`)}
              {progress.status === 'completed' && `Loaded ${progress.fileName} (cached for all MDI forms)`}
              {progress.status === 'metadata_only' && `Header inspected for ${progress.fileName}`}
              {progress.status === 'cancelled' && `Cancelled reading ${progress.fileName}`}
              {progress.status === 'error' && `Ingestion failed: ${progress.fileName}`}
            </div>
            <div className="text-[12px] text-slate-500 font-mono tabular-nums mt-0.5">
              {progress.status === 'idle'
                ? `0 B / 0 B · 0 rows · Slice ${formatBytes(chunkBytes)} · Yield ${config.yieldMs} ms`
                : (
                  <>
                    {formatBytes(progress.bytesRead)} / {formatBytes(progress.totalBytes)}
                    <span aria-hidden="true"> · </span>
                    {progress.rowsParsed.toLocaleString()} rows
                    <span aria-hidden="true"> · </span>
                    Slice {formatBytes(progress.chunkSizeBytes)}
                    <span aria-hidden="true"> · </span>
                    Yield {progress.effectiveYieldMs} ms
                    <span aria-hidden="true"> · </span>
                    {progress.elapsedMs} ms
                  </>
                )}
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {progress.status !== 'idle' && (
              <span className="font-mono text-[12px] font-semibold text-[#047857]">
                {Math.min(100, Math.round(progress.percent))}%
              </span>
            )}
            {isBusy && (
              <button
                type="button"
                onClick={onCancelIngest}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium text-red-700 border border-red-200 rounded-md hover:bg-red-50"
              >
                <XCircle className="w-3.5 h-3.5" />
                Cancel
              </button>
            )}
          </div>
        </div>

        <div className="relative w-full h-7 bg-slate-700 border border-slate-600 rounded-md overflow-hidden shadow-inner">
          <div
            className={`h-full transition-all duration-150 ${
              progress.status === 'idle'
                ? 'bg-slate-600'
                : progress.status === 'error'
                ? 'bg-red-600'
                : progress.status === 'cancelled'
                ? 'bg-amber-600'
                : 'bg-[#047857]'
            }`}
            style={{ width: `${progress.status === 'idle' ? 0 : Math.min(100, Math.max(progress.status === 'reading' ? 2 : 0, progress.percent))}%` }}
          />
          <div className="absolute inset-0 flex items-center justify-center px-3 text-[13px] font-bold text-white drop-shadow-[0_1px_2px_rgba(0,0,0,0.9)] tracking-wide pointer-events-none truncate">
            {progress.status === 'idle'
              ? '0% — Ready to ingest'
              : `${Math.min(100, Math.round(progress.percent))}% — ${progress.rowsParsed.toLocaleString()} rows`}
          </div>
        </div>

        {progress.status === 'error' && progress.errorMessage && (
          <div className="mt-2 p-3 bg-red-50 border border-red-300 rounded-md text-[12px] text-red-900 space-y-1">
            <div className="font-semibold text-red-800">
              File Integrity Error — Ingestion Rejected (File Not Ingested)
            </div>
            <p className="font-mono text-red-800 break-words">{progress.errorMessage}</p>
          </div>
        )}
        {progress.skippedFiles.length > 0 && (
          <p className="text-[12px] text-amber-800">
            Single-file policy applied — skipped earlier selection(s): {progress.skippedFiles.join(', ')}. Logged to audit trail.
          </p>
        )}
      </div>

      {/* Batch Run Log (visible only when sequential batch runs have executed) */}
      {batchLog.length > 0 && (
        <div className="border border-slate-200 rounded-md bg-white overflow-hidden">
          <div className="px-3.5 py-2 bg-emerald-50/60 border-b border-emerald-200/80 flex items-center justify-between text-[12px]">
            <span className="font-semibold text-[#065f46]">Sequential Batch Run Log ({batchLog.length} files)</span>
            <span className="text-slate-600">Last successful file remains active in MDI cache</span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-[12px]">
              <thead>
                <tr className="border-b border-emerald-200/70 text-[#065f46] bg-emerald-50/30">
                  <th className="py-1.5 px-3 font-medium">File</th>
                  <th className="py-1.5 px-3 font-medium">Size</th>
                  <th className="py-1.5 px-3 font-medium">Dimensions</th>
                  <th className="py-1.5 px-3 font-medium">Health</th>
                  <th className="py-1.5 px-3 font-medium">Elapsed</th>
                  <th className="py-1.5 px-3 font-medium">Outcome</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                {batchLog.map((b) => (
                  <tr key={b.id}>
                    <td className="py-1.5 px-3 font-sans text-slate-900">{b.fileName}</td>
                    <td className="py-1.5 px-3 text-slate-600">{formatBytes(b.sizeBytes)}</td>
                    <td className="py-1.5 px-3 text-slate-700">{b.rows.toLocaleString()} × {b.cols}</td>
                    <td className="py-1.5 px-3 text-slate-700">{b.healthWarnings}w / {b.healthFails}f</td>
                    <td className="py-1.5 px-3 text-slate-600">{b.elapsedMs} ms</td>
                    <td className={`py-1.5 px-3 font-sans font-medium ${b.status === 'ok' ? 'text-emerald-700' : 'text-red-700'}`}>
                      {b.message}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Live Memory Gauge + Pre-Flight Checks */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-200">
        <div className="border border-slate-200 rounded-md p-3 bg-white space-y-2">
          <div className="flex items-center justify-between text-[12px]">
            <span className="font-semibold text-slate-900">Live Memory &amp; Cap Gauge</span>
            <span className="font-mono text-slate-500">{memSnap.source}</span>
          </div>
          <div className="flex items-baseline justify-between font-mono tabular-nums text-[13px]">
            <span className="font-semibold text-slate-900">{memSnap.usedMb.toLocaleString()} MB</span>
            <span className="text-slate-500">/ {memSnap.capMb.toLocaleString()} MB cap ({memSnap.percent}%)</span>
          </div>
          <div className="w-full h-2 bg-slate-100 rounded overflow-hidden">
            <div
              className={`h-full transition-all ${
                memSnap.percent >= 85 ? 'bg-red-600' : memSnap.percent >= 65 ? 'bg-amber-500' : 'bg-[#10B981]'
              }`}
              style={{ width: `${Math.max(2, memSnap.percent)}%` }}
            />
          </div>
          <div className="text-[11px] text-slate-500">
            Adaptive backpressure automatically raises yield throttle whenever a slice exceeds 18 ms processing time.
          </div>
        </div>

        <div className="border border-slate-200 rounded-md p-3 bg-white space-y-2">
          <div className="flex items-center justify-between text-[12px]">
            <span className="font-semibold text-slate-900">Pre-Flight System Checks</span>
            <button
              type="button"
              onClick={refreshPreFlight}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 hover:text-slate-900"
            >
              <RefreshCw className="w-3 h-3" />
              Re-check
            </button>
          </div>
          <div className="divide-y divide-slate-100 text-[11.5px]">
            {preFlight.map((pf) => (
              <div key={pf.id} className="py-1 flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-medium text-slate-800">{pf.label}</div>
                  <div className="text-slate-500 truncate">{pf.detail}</div>
                </div>
                <span
                  className={`font-mono font-medium shrink-0 ${
                    pf.status === 'pass' ? 'text-emerald-700' : pf.status === 'warn' ? 'text-amber-700' : 'text-red-700'
                  }`}
                >
                  {pf.status.toUpperCase()}
                </span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Active Config Governance Snapshot */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-x-6 gap-y-3 pt-2 border-t border-slate-200">
        <div>
          <div className="text-[11px] text-slate-500">Configured RAM Cap</div>
          <div className="text-[14px] font-mono font-medium text-slate-900 tabular-nums mt-0.5">
            {config.maxRamMb.toLocaleString()} MB
          </div>
        </div>
        <div>
          <div className="text-[11px] text-slate-500">Derived Slice / Rust Batch</div>
          <div className="text-[14px] font-mono font-medium text-slate-900 tabular-nums mt-0.5">
            {formatBytes(chunkBytes)} / {rustBatch.toLocaleString()} r
          </div>
        </div>
        <div>
          <div className="text-[11px] text-slate-500">Max File Guard</div>
          <div className="text-[14px] font-mono font-medium text-slate-900 tabular-nums mt-0.5">
            {(config.maxFileSizeMb / 1024).toFixed(2)} GB
          </div>
        </div>
        <div>
          <div className="text-[11px] text-slate-500">Base Yield / Workers</div>
          <div className="text-[14px] font-mono font-medium text-slate-900 tabular-nums mt-0.5">
            {config.yieldMs} ms · {config.workerThreads} threads
          </div>
        </div>
      </div>

      {/* Current Session Summary + Quick Jump */}
      {session && (
        <div className="border-t border-slate-200 pt-4 space-y-3">
          <div className="flex items-start justify-between gap-4">
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-slate-900 font-semibold">
                {session.isTextParsed ? (
                  <FileSpreadsheet className="w-4 h-4 text-slate-600 shrink-0" />
                ) : (
                  <Database className="w-4 h-4 text-slate-600 shrink-0" />
                )}
                <span className="truncate">{session.fileName}</span>
              </div>
              <div className="text-[12px] text-slate-600 mt-1 font-mono tabular-nums break-all">
                SHA-256: {session.sha256}
              </div>
              <div className="text-[12px] text-slate-500 mt-1">
                {session.formatLabel} · Rust adapter: <span className="font-mono text-slate-700">{session.rustCrate}</span> · {session.sourceLabel}
              </div>
              {session.magicBytesHex && (
                <div className="text-[12px] font-mono text-slate-600 mt-1">
                  Header magic bytes: {session.magicBytesHex}
                </div>
              )}
            </div>
          </div>

          <p className="text-slate-500 italic pt-1">
            Use the top MDI menus (File, Validation, Output, Governance) to switch to other forms.
          </p>
        </div>
      )}
    </div>
  );
};
