import { useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  FileCheck2,
} from 'lucide-react';
import {
  AuditEvent,
  BatchRunEntry,
  CachedTransformOutput,
  CastApplyProgress,
  CheckpointState,
  CustomValidationRule,
  DedupPolicy,
  EngineConfig,
  FileSession,
  FormId,
  IngestProgress,
  MdiWindowState,
  PkCheckResult,
  RuleCheckResult,
  RuleTemplate,
  TopView,
  TypeCastRule,
} from './types';
import { audit } from './engine/audit';
import { computeChunkSizeBytes, formatBytes, loadConfig, saveConfig } from './engine/config';
import {
  buildDefaultCastRules,
  buildTransformSignature,
  executeTransformAsync,
  formatRejectionBreakdown,
  generateTestCsvString,
  ingestBlobStreaming,
  runCustomRules,
  runPkCheck,
} from './engine/fileEngine';
import { clearCheckpoint, loadCheckpoint, saveCheckpoint } from './engine/governance';
import { loadTemplates, saveTemplates } from './engine/templates';
import { exportRustProjectZip } from './engine/rustExporter';
import { MdiWindow } from './components/MdiWindow';
import { IngestForm, IngestTemplateChoice } from './components/forms/IngestForm';
import { HealthCheckForm } from './components/forms/HealthCheckForm';
import { FileSummaryForm } from './components/forms/FileSummaryForm';
import { PkChecksForm } from './components/forms/PkChecksForm';
import { SchemaCastForm } from './components/forms/SchemaCastForm';
import { ExportForm } from './components/forms/ExportForm';
import { ReportForm } from './components/forms/ReportForm';
import { AuditLogForm } from './components/forms/AuditLogForm';
import { ConfigForm } from './components/forms/ConfigForm';
import {
  AboutAppForm,
  AboutUsForm,
  AboutArchitectureForm,
  AboutFileTypesForm,
  AboutHelpForm,
} from './components/forms/AboutUsForm';
import { TopMdiMenuBar } from './components/TopMdiMenuBar';
import { ArchitectureView } from './components/views/ArchitectureView';
import { FormatsView } from './components/views/FormatsView';
import { StackAndRisksView } from './components/views/StackAndRisksView';

const MDI_BG_URL = '/assets/aistudio/04_CleanQuery_LinkedIn_Article_Header_1920x1080_0d7908ed.png';

const INITIAL_WINDOWS: Record<FormId, Omit<MdiWindowState, 'zIndex'>> = {
  ingest: { id: 'ingest', title: 'Ingest & Queue', shortTitle: 'Ingest', x: 0, y: 0, w: 960, h: 640, minimized: false, maximized: true, isOpen: false },
  health: { id: 'health', title: 'File Health Check', shortTitle: 'Health', x: 0, y: 0, w: 960, h: 640, minimized: false, maximized: true, isOpen: false },
  summary: { id: 'summary', title: 'File Summary & Column Profile', shortTitle: 'Summary', x: 0, y: 0, w: 960, h: 640, minimized: false, maximized: true, isOpen: false },
  pk_checks: { id: 'pk_checks', title: 'Primary Key & Custom Checks', shortTitle: 'PK Checks', x: 0, y: 0, w: 960, h: 640, minimized: false, maximized: true, isOpen: false },
  schema_cast: { id: 'schema_cast', title: 'Schema & Type Casting', shortTitle: 'Schema', x: 0, y: 0, w: 960, h: 640, minimized: false, maximized: true, isOpen: false },
  export: { id: 'export', title: 'Export Cleaned File', shortTitle: 'Export', x: 0, y: 0, w: 960, h: 640, minimized: false, maximized: true, isOpen: false },
  report: { id: 'report', title: 'Overall Run Report', shortTitle: 'Report', x: 0, y: 0, w: 960, h: 640, minimized: false, maximized: true, isOpen: false },
  audit: { id: 'audit', title: 'Audit Log Viewer', shortTitle: 'Audit Log', x: 0, y: 0, w: 960, h: 640, minimized: false, maximized: true, isOpen: false },
  config: { id: 'config', title: 'Engine Config', shortTitle: 'Config', x: 0, y: 0, w: 960, h: 640, minimized: false, maximized: true, isOpen: false },
  about_app: { id: 'about_app', title: 'About CleanQuery-FileScrub', shortTitle: 'About App', x: 0, y: 0, w: 960, h: 640, minimized: false, maximized: true, isOpen: false },
  about_us: { id: 'about_us', title: 'About Us', shortTitle: 'About Us', x: 0, y: 0, w: 960, h: 640, minimized: false, maximized: true, isOpen: false },
  about_architecture: { id: 'about_architecture', title: 'Product Architecture', shortTitle: 'Architecture', x: 0, y: 0, w: 960, h: 640, minimized: false, maximized: true, isOpen: false },
  about_file_types: { id: 'about_file_types', title: 'Supported File Types', shortTitle: 'File Types', x: 0, y: 0, w: 960, h: 640, minimized: false, maximized: true, isOpen: false },
  about_help: { id: 'about_help', title: 'Screen Help Guide', shortTitle: 'Help Guide', x: 0, y: 0, w: 960, h: 640, minimized: false, maximized: true, isOpen: false },
};

const shellAudit = audit.forForm('MdiShell');

export default function App() {
  const [topView, setTopView] = useState<TopView>('workbench');
  const [config, setConfig] = useState<EngineConfig>(() => {
    const c = loadConfig();
    audit.setMaskPii(c.auditMaskPii);
    return c;
  });
  const [auditEvents, setAuditEvents] = useState<AuditEvent[]>(() => audit.getEvents());
  const [templates, setTemplates] = useState<RuleTemplate[]>(() => loadTemplates());

  const [session, setSession] = useState<FileSession | null>(null);
  const [appliedTemplateId, setAppliedTemplateId] = useState<string | null>(null);
  const [appliedTemplateName, setAppliedTemplateName] = useState<string | undefined>(undefined);
  const [templateChoice, setTemplateChoice] = useState<IngestTemplateChoice>(() => ({
    mode: 'unset',
    existingTemplateId: loadTemplates()[0]?.id ?? '',
    newTemplateName: '',
    newTemplateDescription: '',
  }));
  const [pkColumns, setPkColumns] = useState<string[]>([]);
  const [dedupPolicy, setDedupPolicy] = useState<DedupPolicy>('none');
  const [customRules, setCustomRules] = useState<CustomValidationRule[]>([]);
  const [pkResult, setPkResult] = useState<PkCheckResult | null>(null);
  const [ruleResults, setRuleResults] = useState<RuleCheckResult[]>([]);
  const [castRules, setCastRules] = useState<TypeCastRule[]>([]);
  const [checkpoint, setCheckpoint] = useState<CheckpointState | null>(() => loadCheckpoint());
  const [batchMode, setBatchMode] = useState(false);
  const [batchLog, setBatchLog] = useState<BatchRunEntry[]>([]);
  const [appClosed, setAppClosed] = useState(false);
  const [exportingRust, setExportingRust] = useState(false);
  const [rustExportNote, setRustExportNote] = useState<string | null>(null);
  const [pendingMismatch, setPendingMismatch] = useState<{
    session: FileSession;
    template: RuleTemplate;
    missingFromFile: string[];
    extraInFile: string[];
    defaultCastRules: TypeCastRule[];
    skippedFiles: string[];
  } | null>(null);

  const [castProgress, setCastProgress] = useState<CastApplyProgress | null>(null);
  const [castDirtySinceApply, setCastDirtySinceApply] = useState(false);
  const [cachedTransform, setCachedTransform] = useState<CachedTransformOutput | null>(null);

  const [progress, setProgress] = useState<IngestProgress>({
    status: 'idle',
    fileName: '',
    bytesRead: 0,
    totalBytes: 0,
    rowsParsed: 0,
    percent: 0,
    chunkSizeBytes: computeChunkSizeBytes(config),
    effectiveYieldMs: config.yieldMs,
    elapsedMs: 0,
    skippedFiles: [],
  });

  const cancelSignalRef = useRef<{ cancelled: boolean }>({ cancelled: false });
  const castCancelRef = useRef<{ cancelled: boolean }>({ cancelled: false });
  const zCounterRef = useRef(20);

  const [windows, setWindows] = useState<Record<FormId, MdiWindowState>>(() => {
    const out = {} as Record<FormId, MdiWindowState>;
    (Object.keys(INITIAL_WINDOWS) as FormId[]).forEach((k, idx) => {
      out[k] = { ...INITIAL_WINDOWS[k], zIndex: k === 'ingest' ? 12 : idx + 1 };
    });
    return out;
  });

  useEffect(() => {
    return audit.subscribe((events) => setAuditEvents(events));
  }, []);

  const focusWindow = (id: FormId) => {
    const nextZ = ++zCounterRef.current;
    setWindows((prev) => {
      const next = { ...prev };
      (Object.keys(next) as FormId[]).forEach((k) => {
        next[k] = {
          ...next[k],
          isOpen: k === id,
          minimized: false,
          maximized: true,
          zIndex: k === id ? nextZ : next[k].zIndex,
        };
      });
      return next;
    });
  };

  const openForm = (id: FormId) => {
    const wasOpen = windows[id].isOpen;
    setTopView('workbench');
    focusWindow(id);
    if (!wasOpen) {
      shellAudit.action(`Opened maximized form "${windows[id].title}".`);
    }
  };

  const closeWindow = (id: FormId) => {
    setWindows((prev) => ({
      ...prev,
      [id]: { ...prev[id], isOpen: false, minimized: false, maximized: true },
    }));
    shellAudit.action(`Closed form "${windows[id].title}".`);
  };

  const handleSaveConfig = (next: EngineConfig) => {
    const changes: string[] = [];
    (Object.keys(next) as Array<keyof EngineConfig>).forEach((key) => {
      if (config[key] !== next[key]) {
        changes.push(`${String(key)}: "${String(config[key])}" → "${String(next[key])}"`);
      }
    });
    setConfig(next);
    saveConfig(next);
    audit.setMaskPii(next.auditMaskPii);
    audit.forForm('EngineConfig').action(
      changes.length > 0
        ? `Saved config changes — ${changes.join('; ')}`
        : `Saved config (no field values changed): RAM ${next.maxRamMb} MB, max file ${next.maxFileSizeMb} MB, templates=${next.templatesDir}.`
    );
  };

  const startIngestion = async (params: {
    blob: Blob;
    fileName: string;
    sourceLabel: FileSession['sourceLabel'];
    skippedFiles?: string[];
    seedSampleRules?: boolean;
  }) => {
    const ingestAudit = audit.forForm('IngestEngine');
    const cid = audit.newCorrelationId('ing');
    cancelSignalRef.current = { cancelled: false };
    castCancelRef.current.cancelled = true;
    setCastProgress(null);
    setCastDirtySinceApply(false);
    setCachedTransform(null);

    const filePathLabel =
      (params.blob as File & { webkitRelativePath?: string }).webkitRelativePath?.trim() ||
      (params.sourceLabel === 'Generated Test Dataset' ? 'Generated in memory' : 'Browser selected file');
    audit.setActiveFile(params.fileName, filePathLabel);

    const skipped = params.skippedFiles ?? [];
    if (skipped.length > 0) {
      ingestAudit.warn(
        `Multiple files selected; single-file policy selected last file "${params.fileName}" and skipped: ${skipped.join(', ')}.`,
        'E-ING-010'
      );
    }

    const maxAllowedBytes = config.maxFileSizeMb * 1024 * 1024;
    if (params.blob.size > maxAllowedBytes) {
      const msg = `File "${params.fileName}" (${formatBytes(params.blob.size)}) exceeds Max File Size Guard (${config.maxFileSizeMb.toLocaleString()} MB) set in Engine Config.`;
      ingestAudit.error(msg, 'E-CFG-SIZE');
      setProgress({
        status: 'error',
        fileName: params.fileName,
        bytesRead: 0,
        totalBytes: params.blob.size,
        rowsParsed: 0,
        percent: 0,
        chunkSizeBytes: computeChunkSizeBytes(config),
        effectiveYieldMs: config.yieldMs,
        elapsedMs: 0,
        errorMessage: msg,
        skippedFiles: skipped,
      });
      return null;
    }

    const tplDir = (config.templatesDir?.trim() || './templates').replace(/[\\/]+$/, '');
    const slugifyTpl = (s: string) =>
      s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'template';

    if (templateChoice.mode === 'none') {
      ingestAudit.info(
        `Pre-ingest template check for "${params.fileName}": No Template selected (ad-hoc run using auto-inferred column types).`,
        cid
      );
    } else if (templateChoice.mode === 'existing') {
      const tpl =
        templates.find((t) => t.id === templateChoice.existingTemplateId) ?? templates[0];
      if (tpl) {
        const tplPath = `${tplDir}/${slugifyTpl(tpl.name)}.template.json`;
        ingestAudit.info(
          `Pre-ingest template check for "${params.fileName}": Existing Template — name="${tpl.name}" (v${tpl.version}), path="${tplPath}" (${tpl.pkColumns.length} PK, ${tpl.customRules.length} rules, ${tpl.castRules.length} casts).`,
          cid
        );
      } else {
        ingestAudit.warn(
          `Pre-ingest template check for "${params.fileName}": Existing Template mode selected, but no template found in "${tplDir}".`,
          'E-TPL-001'
        );
      }
    } else if (templateChoice.mode === 'new') {
      const newName = templateChoice.newTemplateName.trim();
      const tplPath = `${tplDir}/${slugifyTpl(newName)}.template.json`;
      const descPart = templateChoice.newTemplateDescription.trim()
        ? `, description="${templateChoice.newTemplateDescription.trim()}"`
        : '';
      ingestAudit.info(
        `Pre-ingest template check for "${params.fileName}": Create New Template — name="${newName}", path="${tplPath}"${descPart}.`,
        cid
      );
    }

    ingestAudit.info(
      `Starting chunked ingestion for "${params.fileName}" (${formatBytes(params.blob.size)}), RAM cap ${config.maxRamMb} MB, slice ${formatBytes(computeChunkSizeBytes(config))}.`,
      cid
    );

    setProgress({
      status: 'reading',
      fileName: params.fileName,
      bytesRead: 0,
      totalBytes: params.blob.size,
      rowsParsed: 0,
      percent: 0,
      chunkSizeBytes: computeChunkSizeBytes(config),
      effectiveYieldMs: config.yieldMs,
      elapsedMs: 0,
      skippedFiles: skipped,
    });

    let lastBytes = 0;
    let lastRows = 0;

    try {
      const nextSession = await ingestBlobStreaming({
        file: params.blob,
        fileName: params.fileName,
        config,
        sourceLabel: params.sourceLabel,
        skippedFiles: skipped,
        signal: cancelSignalRef.current,
        onProgress: (info) => {
          lastBytes = info.bytesRead;
          lastRows = info.rowsParsed;
          setProgress({
            status: 'reading',
            fileName: params.fileName,
            stage: info.stage,
            bytesRead: info.bytesRead,
            totalBytes: info.totalBytes,
            rowsParsed: info.rowsParsed,
            percent:
              typeof info.percentOverride === 'number'
                ? info.percentOverride
                : info.totalBytes > 0
                ? Math.round((info.bytesRead / info.totalBytes) * 100)
                : 100,
            chunkSizeBytes: info.chunkSizeBytes,
            effectiveYieldMs: info.effectiveYieldMs,
            elapsedMs: info.elapsedMs,
            skippedFiles: skipped,
          });
        },
        onCheckpoint: (bytesRead, rowsParsed) => {
          lastBytes = bytesRead;
          lastRows = rowsParsed;
          const cp: CheckpointState = {
            fileName: params.fileName,
            fileSizeBytes: params.blob.size,
            lastByteOffset: bytesRead,
            rowsProcessed: rowsParsed,
            savedAt: new Date().toISOString(),
            reason: 'in_progress',
          };
          saveCheckpoint(cp);
          setCheckpoint(cp);
        },
      });

      const defaultCastRules = buildDefaultCastRules(nextSession);
      let nextPkCols = nextSession.headers.slice(0, 1);
      let nextDedupPolicy: DedupPolicy = 'none';
      let nextCustomRules: CustomValidationRule[] = [];
      let nextCastRules = defaultCastRules;
      let nextAppliedId: string | null = null;
      let nextAppliedName: string | undefined = undefined;

      if (params.seedSampleRules && nextSession.isTextParsed) {
        nextPkCols = ['order_id', 'line_no'].filter((c) => nextSession.headers.includes(c));
        nextCustomRules = [
          {
            id: 'seed-email',
            column: 'customer_email',
            type: 'regex',
            label: 'Valid customer email format',
            paramA: '^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$',
            enabled: true,
          },
          {
            id: 'seed-status',
            column: 'status',
            type: 'enum',
            label: 'Allowed order statuses',
            paramA: 'settled,pending,refunded,hold',
            enabled: true,
          },
          {
            id: 'seed-wh',
            column: 'warehouse_id',
            type: 'not_null',
            label: 'Warehouse ID required',
            paramA: '',
            enabled: true,
          },
        ];
      }

      // Check existing template column compatibility BEFORE committing session
      if (nextSession.isTextParsed && templateChoice.mode === 'existing') {
        const tpl =
          templates.find((t) => t.id === templateChoice.existingTemplateId) ?? templates[0];
        if (tpl) {
          const tplCols = tpl.castRules.map((c) => c.column);
          const fileColSet = new Set(nextSession.headers);
          const tplColSet = new Set(tplCols);
          const missingFromFile = tplCols.filter((c) => !fileColSet.has(c));
          const extraInFile = nextSession.headers.filter((c) => !tplColSet.has(c));

          if (missingFromFile.length > 0 || extraInFile.length > 0) {
            ingestAudit.warn(
              `Column mismatch between template "${tpl.name}" v${tpl.version} and file "${nextSession.fileName}". Missing: [${missingFromFile.join(', ') || 'none'}], New: [${extraInFile.join(', ') || 'none'}]. Awaiting user decision (Continue/Overwrite or Abort/Close).`,
              'E-TPL-002'
            );
            setPendingMismatch({
              session: nextSession,
              template: tpl,
              missingFromFile,
              extraInFile,
              defaultCastRules,
              skippedFiles: skipped,
            });
            setProgress((prev) => ({
              ...prev,
              status: 'paused',
              bytesRead: nextSession.fileSizeBytes,
              totalBytes: nextSession.fileSizeBytes,
              rowsParsed: nextSession.totalRows,
              percent: 100,
              elapsedMs: nextSession.elapsedMs,
            }));
            return null;
          }

          const matchedPk = tpl.pkColumns.filter((c) => nextSession.headers.includes(c));
          nextPkCols = matchedPk;
          nextDedupPolicy = tpl.dedupPolicy ?? 'none';
          nextCustomRules = tpl.customRules.map((r) => ({ ...r }));
          nextCastRules = defaultCastRules.map((current) => {
            const match = tpl.castRules.find((c) => c.column === current.column);
            return match ? { ...current, ...match, sourceType: current.sourceType } : current;
          });
          nextAppliedId = tpl.id;
          nextAppliedName = `${tpl.name} v${tpl.version}`;
          ingestAudit.info(
            `Auto-applied template "${tpl.name}" v${tpl.version} during ingestion (${matchedPk.length} PK cols matched).`
          );
        }
      } else if (nextSession.isTextParsed && templateChoice.mode === 'new') {
        const tplName = templateChoice.newTemplateName.trim();
        if (tplName) {
          const now = new Date().toISOString();
          const existing = templates.find((t) => t.name.toLowerCase() === tplName.toLowerCase());
          const newTpl: RuleTemplate = {
            id: existing ? existing.id : `tpl-${Date.now().toString(36)}`,
            name: tplName,
            version: existing ? existing.version + 1 : 1,
            description: templateChoice.newTemplateDescription.trim(),
            createdAt: existing ? existing.createdAt : now,
            updatedAt: now,
            pkColumns: [...nextPkCols],
            dedupPolicy: nextDedupPolicy,
            customRules: nextCustomRules.map((r) => ({ ...r })),
            castRules: nextCastRules.map((r) => ({ ...r })),
          };
          const updatedTemplates = existing
            ? templates.map((t) => (t.id === existing.id ? newTpl : t))
            : [newTpl, ...templates];
          setTemplates(updatedTemplates);
          saveTemplates(updatedTemplates);
          nextAppliedId = newTpl.id;
          nextAppliedName = `${newTpl.name} v${newTpl.version}`;
          setTemplateChoice((prev) => ({
            ...prev,
            mode: 'existing',
            existingTemplateId: newTpl.id,
            newTemplateName: '',
            newTemplateDescription: '',
          }));
          ingestAudit.action(`Created new rule template "${newTpl.name}" v${newTpl.version} on ingest.`);
        }
      } else if (templateChoice.mode === 'none') {
        ingestAudit.info(`User chose to ingest "${nextSession.fileName}" with no rule template.`);
      }

      setSession(nextSession);
      setCastRules(nextCastRules);
      setPkColumns(nextPkCols);
      setDedupPolicy(nextDedupPolicy);
      setCustomRules(nextCustomRules);
      setAppliedTemplateId(nextAppliedId);
      setAppliedTemplateName(nextAppliedName);

      if (nextSession.isTextParsed && nextPkCols.length > 0 && (params.seedSampleRules || nextAppliedName)) {
        setPkResult(runPkCheck(nextSession, nextPkCols));
      } else {
        setPkResult(null);
      }
      if (nextSession.isTextParsed && nextCustomRules.length > 0) {
        setRuleResults(runCustomRules(nextSession, nextCustomRules));
      } else {
        setRuleResults([]);
      }

      clearCheckpoint();
      setCheckpoint(null);

      setProgress({
        status: nextSession.isTextParsed ? 'completed' : 'metadata_only',
        fileName: nextSession.fileName,
        bytesRead: nextSession.fileSizeBytes,
        totalBytes: nextSession.fileSizeBytes,
        rowsParsed: nextSession.totalRows,
        percent: 100,
        chunkSizeBytes: computeChunkSizeBytes(config),
        effectiveYieldMs: config.yieldMs,
        elapsedMs: nextSession.elapsedMs,
        skippedFiles: skipped,
      });

      const warnCount = nextSession.healthChecks.filter((h) => h.status === 'warn').length;
      const failCount = nextSession.healthChecks.filter((h) => h.status === 'fail').length;
      ingestAudit.info(
        `Ingestion complete for "${nextSession.fileName}" (${nextSession.totalRows.toLocaleString()} rows, ${nextSession.totalColumns} cols, ${nextSession.elapsedMs} ms). Health checks: ${warnCount} warn, ${failCount} fail.`
      );
      return nextSession;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isCancelled = cancelSignalRef.current.cancelled;

      // Rejecting corrupt / structurally invalid files: ensure nothing remains ingested
      setSession(null);
      setPkResult(null);
      setRuleResults([]);
      setPendingMismatch(null);
      setAppliedTemplateId(null);
      setAppliedTemplateName(undefined);

      if (isCancelled) {
        const savedCp: CheckpointState = {
          fileName: params.fileName,
          fileSizeBytes: params.blob.size,
          lastByteOffset: lastBytes,
          rowsProcessed: lastRows,
          savedAt: new Date().toISOString(),
          reason: 'cancelled',
        };
        saveCheckpoint(savedCp);
        setCheckpoint(savedCp);
      } else {
        clearCheckpoint();
        setCheckpoint(null);
      }

      setProgress((prev) => ({
        ...prev,
        status: isCancelled ? 'cancelled' : 'error',
        percent: isCancelled ? prev.percent : 0,
        rowsParsed: isCancelled ? prev.rowsParsed : 0,
        errorMessage: isCancelled ? undefined : msg,
      }));
      if (isCancelled) {
        ingestAudit.warn(`Ingestion cancelled by user for "${params.fileName}".`, 'E-ING-099');
      } else {
        ingestAudit.error(`Ingestion rejected for "${params.fileName}": ${msg}`, 'E-ING-001');
      }
      return null;
    }
  };

  const isTemplateChoiceValid =
    templateChoice.mode === 'none' ||
    (templateChoice.mode === 'existing' &&
      templates.some((t) => t.id === (templateChoice.existingTemplateId || templates[0]?.id))) ||
    (templateChoice.mode === 'new' && templateChoice.newTemplateName.trim().length > 0);

  const handleConfirmOverwriteTemplate = () => {
    if (!pendingMismatch) return;
    const { session: nextSession, template: tpl, defaultCastRules, skippedFiles } = pendingMismatch;
    const fileColSet = new Set(nextSession.headers);
    const nextPkCols = tpl.pkColumns.filter((c) => fileColSet.has(c));
    const resolvedPkCols = nextPkCols.length > 0 ? nextPkCols : nextSession.headers.slice(0, 1);
    const nextDedupPolicy: DedupPolicy = tpl.dedupPolicy ?? 'none';
    const nextCustomRules = tpl.customRules
      .filter((r) => fileColSet.has(r.column) && (!r.paramB || r.type === 'min_max' || r.type === 'length' || fileColSet.has(r.paramB)))
      .map((r) => ({ ...r }));
    const nextCastRules = defaultCastRules.map((current) => {
      const match = tpl.castRules.find((c) => c.column === current.column);
      return match ? { ...current, ...match } : current;
    });

    const overwritten: RuleTemplate = {
      ...tpl,
      version: tpl.version + 1,
      updatedAt: new Date().toISOString(),
      pkColumns: [...resolvedPkCols],
      dedupPolicy: nextDedupPolicy,
      customRules: nextCustomRules.map((r) => ({ ...r })),
      castRules: nextCastRules.map((r) => ({ ...r })),
    };

    const updatedTemplates = templates.map((t) => (t.id === tpl.id ? overwritten : t));
    setTemplates(updatedTemplates);
    saveTemplates(updatedTemplates);

    setSession(nextSession);
    setCastRules(nextCastRules);
    setPkColumns(resolvedPkCols);
    setDedupPolicy(nextDedupPolicy);
    setCustomRules(nextCustomRules);
    setAppliedTemplateId(overwritten.id);
    setAppliedTemplateName(`${overwritten.name} v${overwritten.version}`);
    setPkResult(resolvedPkCols.length > 0 ? runPkCheck(nextSession, resolvedPkCols) : null);
    setRuleResults(nextCustomRules.length > 0 ? runCustomRules(nextSession, nextCustomRules) : []);

    clearCheckpoint();
    setCheckpoint(null);
    setPendingMismatch(null);

    setProgress({
      status: 'completed',
      fileName: nextSession.fileName,
      bytesRead: nextSession.fileSizeBytes,
      totalBytes: nextSession.fileSizeBytes,
      rowsParsed: nextSession.totalRows,
      percent: 100,
      chunkSizeBytes: computeChunkSizeBytes(config),
      effectiveYieldMs: config.yieldMs,
      elapsedMs: nextSession.elapsedMs,
      skippedFiles,
    });

    audit.forForm('RuleTemplates').action(
      `User chose Continue on column mismatch: overwrote template "${overwritten.name}" to v${overwritten.version} using schema from "${nextSession.fileName}" (${nextSession.totalColumns} columns).`
    );
  };

  const handleSelectAnotherFileOnMismatch = () => {
    const tplName = pendingMismatch?.template.name ?? 'template';
    const fileName = pendingMismatch?.session.fileName ?? 'file';
    audit.forForm('RuleTemplates').action(
      `Column mismatch between "${tplName}" and "${fileName}": user chose to select another file without modifying the template.`
    );
    setPendingMismatch(null);
    setProgress((prev) => ({ ...prev, status: 'idle', errorMessage: undefined }));
    setTopView('workbench');
    openForm('ingest');
  };

  const handleAbortMismatchAndClose = () => {
    const tplName = pendingMismatch?.template.name ?? 'template';
    const fileName = pendingMismatch?.session.fileName ?? 'file';
    audit.forForm('AppLifecycle').warn(
      `APP_SHUTDOWN: User aborted due to column mismatch between "${tplName}" and "${fileName}". Closing CleanQuery-FileScrub.`,
      'E-TPL-099'
    );
    setPendingMismatch(null);
    setSession(null);
    audit.setActiveFile(undefined, undefined);
    setProgress((prev) => ({ ...prev, status: 'cancelled' }));
    setAppClosed(true);
    try {
      window.close();
    } catch {
      // Browsers may block closing tabs not opened by script; closed view acts as fallback
    }
  };

  const handleSelectFiles = (files: File[]) => {
    if (files.length === 0) return;
    if (!isTemplateChoiceValid) {
      setTopView('workbench');
      focusWindow('ingest');
      audit.forForm('IngestEngine').warn('Blocked file selection: user must select a Rule Template option first.', 'E-TPL-001');
      return;
    }
    setTopView('workbench');
    focusWindow('ingest');

    if (batchMode && files.length > 1) {
      void (async () => {
        const entries: BatchRunEntry[] = [];
        audit.forForm('IngestEngine').info(`Starting sequential batch queue of ${files.length} files (one at a time).`);
        for (const f of files) {
          const res = await startIngestion({
            blob: f,
            fileName: f.name,
            sourceLabel: 'Uploaded File',
          });
          if (res) {
            entries.push({
              id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
              fileName: res.fileName,
              sizeBytes: res.fileSizeBytes,
              rows: res.totalRows,
              cols: res.totalColumns,
              healthWarnings: res.healthChecks.filter((h) => h.status === 'warn').length,
              healthFails: res.healthChecks.filter((h) => h.status === 'fail').length,
              elapsedMs: res.elapsedMs,
              status: 'ok',
              message: res.isTextParsed ? 'Parsed' : 'Header only',
            });
          } else {
            entries.push({
              id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
              fileName: f.name,
              sizeBytes: f.size,
              rows: 0,
              cols: 0,
              healthWarnings: 0,
              healthFails: 0,
              elapsedMs: 0,
              status: 'error',
              message: 'Stopped / Paused',
            });
          }
          setBatchLog([...entries]);
          if (cancelSignalRef.current.cancelled) break;
        }
      })();
      return;
    }

    // Requirement #5 default: if multiple files selected, process the LAST one
    const chosen = files[files.length - 1];
    const skipped = files.slice(0, -1).map((f) => f.name);
    void startIngestion({
      blob: chosen,
      fileName: chosen.name,
      sourceLabel: 'Uploaded File',
      skippedFiles: skipped,
    });
  };

  const handleGenerateTestDataset = (rows: number) => {
    if (!isTemplateChoiceValid) {
      setTopView('workbench');
      focusWindow('ingest');
      audit.forForm('IngestEngine').warn('Blocked test dataset generation: user must select a Rule Template option first.', 'E-TPL-001');
      return;
    }
    const csv = generateTestCsvString(rows);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    void startIngestion({
      blob,
      fileName: `orders_ledger_${rows}rows.csv`,
      sourceLabel: 'Generated Test Dataset',
      seedSampleRules: true,
    });
  };

  const handleCancelIngest = () => {
    cancelSignalRef.current.cancelled = true;
    audit.forForm('IngestEngine').warn('User requested cancellation of active ingestion.', 'E-ING-099');
  };

  const DEDUP_POLICY_DESCRIPTIONS: Record<DedupPolicy, string> = {
    none: 'Keep All Rows (Report Only — duplicates remain in export)',
    keep_first: 'Keep First Occurrence (earliest row kept; extras quarantined)',
    keep_last: 'Keep Last Occurrence (latest row kept; earlier copies quarantined)',
    quarantine_all_dups: 'Quarantine All Duplicates (every copy of duplicated keys moved to quarantine)',
  };

  const logPkCheckDetails = (res: PkCheckResult, activePolicy: DedupPolicy) => {
    const pkAudit = audit.forForm('PkChecks');
    const policyLabel = DEDUP_POLICY_DESCRIPTIONS[activePolicy];
    const sampleDupTxt =
      res.sampleDuplicates.length > 0
        ? ` Sample duplicate keys: ${res.sampleDuplicates
            .slice(0, 8)
            .map((d) => `"${d.key}" (${d.count}x, rows ${d.rows.join(',')})`)
            .join('; ')}.`
        : '';
    const baseMsg = `PK Check on [${res.columns.join(' + ')}] | Policy: ${activePolicy} (${policyLabel}) | Total: ${res.totalRows.toLocaleString()}, Unique: ${res.uniqueKeys.toLocaleString()}, Dup Groups: ${res.duplicateKeyGroups.toLocaleString()}, Extra Dup Rows: ${res.duplicateRowCount.toLocaleString()}, Blank/Null Key Rows: ${res.nullKeyRows.toLocaleString()}.${sampleDupTxt}`;

    if (res.duplicateRowCount > 0 && activePolicy === 'none') {
      pkAudit.warn(`${baseMsg} ACTION REQUIRED: Duplicates are unresolved because policy is 'none'.`, 'E-PK-DUP');
    } else if (res.duplicateRowCount > 0) {
      pkAudit.info(`${baseMsg} Resolution active: duplicates will be handled using '${activePolicy}' during transform/export.`);
    } else if (res.nullKeyRows > 0) {
      pkAudit.warn(`${baseMsg} Note: ${res.nullKeyRows.toLocaleString()} row(s) have blank/null PK values.`, 'E-PK-NULL');
    } else {
      pkAudit.info(`${baseMsg} PASS: Every key is unique and non-null.`);
    }
  };

  const logCustomRuleDetails = (rulesSnapshot: CustomValidationRule[], results: RuleCheckResult[]) => {
    const pkAudit = audit.forForm('PkChecks');
    const totalFail = results.reduce((acc, r) => acc + r.failed, 0);
    const totalRules = rulesSnapshot.filter((r) => r.enabled).length;
    pkAudit.info(
      `Evaluated ${results.length}/${totalRules} active validation rule(s) — ${totalFail.toLocaleString()} total failing row check(s).`
    );
    results.forEach((r) => {
      const ruleDef = rulesSnapshot.find((def) => def.id === r.ruleId);
      const spec = ruleDef
        ? `type=${ruleDef.type}, col="${ruleDef.column}"${ruleDef.paramA ? `, paramA="${ruleDef.paramA}"` : ''}${ruleDef.paramB ? `, paramB="${ruleDef.paramB}"` : ''}${ruleDef.paramC ? `, op="${ruleDef.paramC}"` : ''}${ruleDef.paramD ? `, expected="${ruleDef.paramD}"` : ''}`
        : `col="${r.column}"`;
      if (r.failed > 0) {
        const samples = r.sampleFailures
          .slice(0, 5)
          .map((f) => `Row ${f.rowNum}: "${f.value}" (${f.reason})`)
          .join('; ');
        pkAudit.warn(
          `Rule "${r.label}" [${spec}] — PASS: ${r.passed.toLocaleString()}, FAIL: ${r.failed.toLocaleString()}. Samples: ${samples}`,
          'E-VAL-FAIL'
        );
      } else {
        pkAudit.info(
          `Rule "${r.label}" [${spec}] — PASS: ${r.passed.toLocaleString()}, FAIL: 0.`
        );
      }
    });
  };

  const handleRunPkCheck = () => {
    if (!session || pkColumns.length === 0) return;
    const res = runPkCheck(session, pkColumns);
    setPkResult(res);
    logPkCheckDetails(res, dedupPolicy);
  };

  const syncActiveTemplate = (
    patch: Partial<Pick<RuleTemplate, 'pkColumns' | 'dedupPolicy' | 'customRules' | 'castRules'>>
  ) => {
    if (!appliedTemplateId) return;
    setTemplates((prev) => {
      const next = prev.map((t) => {
        if (t.id !== appliedTemplateId) return t;
        return {
          ...t,
          updatedAt: new Date().toISOString(),
          ...(patch.pkColumns !== undefined ? { pkColumns: [...patch.pkColumns] } : {}),
          ...(patch.dedupPolicy !== undefined ? { dedupPolicy: patch.dedupPolicy } : {}),
          ...(patch.customRules !== undefined ? { customRules: patch.customRules.map((r) => ({ ...r })) } : {}),
          ...(patch.castRules !== undefined ? { castRules: patch.castRules.map((r) => ({ ...r })) } : {}),
        };
      });
      saveTemplates(next);
      return next;
    });
  };

  const handleUpdateCastRule = (column: string, patch: Partial<TypeCastRule>) => {
    const prevRule = castRules.find((r) => r.column === column);
    const changes: string[] = [];
    if (prevRule) {
      (Object.keys(patch) as Array<keyof TypeCastRule>).forEach((key) => {
        const oldVal = prevRule[key];
        const newVal = patch[key];
        if (oldVal !== newVal) {
          const fmt = (v: unknown) =>
            v === undefined || v === null || v === '' ? '(empty)' : String(v);
          changes.push(`${String(key)}: "${fmt(oldVal)}" → "${fmt(newVal)}"`);
        }
      });
    } else {
      Object.entries(patch).forEach(([k, v]) => changes.push(`${k}="${String(v)}"`));
    }

    setCastRules((prev) => {
      const next = prev.map((r) => (r.column === column ? { ...r, ...patch } : r));
      syncActiveTemplate({ castRules: next });
      return next;
    });
    setCastDirtySinceApply(true);

    if (changes.length > 0) {
      const tplNote = appliedTemplateId ? ` [template: ${appliedTemplateName ?? appliedTemplateId}]` : '';
      audit.forForm('SchemaCast').action(
        `Column "${column}" updated — ${changes.join('; ')}${tplNote}`
      );
    }
  };

  const handleUpdateAllCastRules = (patch: Partial<TypeCastRule>) => {
    const affectedCols: string[] = [];
    castRules.forEach((r) => {
      const changed = (Object.keys(patch) as Array<keyof TypeCastRule>).some(
        (key) => r[key] !== patch[key]
      );
      if (changed) affectedCols.push(r.column);
    });

    setCastRules((prev) => {
      const next = prev.map((r) => ({ ...r, ...patch }));
      syncActiveTemplate({ castRules: next });
      return next;
    });
    setCastDirtySinceApply(true);

    const summary = Object.entries(patch)
      .map(([k, v]) => `${k}="${String(v)}"`)
      .join(', ');
    const tplNote = appliedTemplateId ? ` [template: ${appliedTemplateName ?? appliedTemplateId}]` : '';
    audit.forForm('SchemaCast').action(
      `Bulk ALL-COLUMNS update — ${summary} (${affectedCols.length}/${castRules.length} cols changed: ${affectedCols.join(', ') || 'none'})${tplNote}`
    );
  };

  const handleApplyCastRules = async () => {
    if (!session || !session.isTextParsed) return;
    castCancelRef.current = { cancelled: false };
    setCastDirtySinceApply(false);
    const castAudit = audit.forForm('SchemaCast');
    const ruleHighlights = castRules
      .filter((r) => r.enabled)
      .map((r) => {
        const parts: string[] = [`${r.sourceType}→${r.targetType}`];
        if (r.renameTo?.trim() && r.renameTo.trim() !== r.column) parts.push(`rename="${r.renameTo.trim()}"`);
        if (r.fillBlanks) parts.push(`fillBlanks="${r.defaultValue}"`);
        if (r.onFailure !== 'coerce_null') parts.push(`onFail=${r.onFailure}`);
        if (r.collapseWhitespace) parts.push('collapseSpaces=true');
        if (r.trimWhitespace) parts.push('trim=true');
        if (r.allowLossy && r.lossyReason?.trim()) parts.push(`lossyOk="${r.lossyReason.trim()}"`);
        return `${r.column}(${parts.join(', ')})`;
      })
      .join(' | ');
    castAudit.info(
      `Applying ${castRules.filter((r) => r.enabled).length} schema/cast rule(s) across ${session.rows.length.toLocaleString()} rows. Rules: ${ruleHighlights}`
    );
    const signature = buildTransformSignature({
      session,
      castRules,
      strictMode: config.strictMode,
      pkColumns,
      dedupPolicy,
    });
    try {
      const result = await executeTransformAsync({
        session,
        castRules,
        strictMode: config.strictMode,
        yieldMs: config.yieldMs,
        maxRamMb: config.maxRamMb,
        dedupOptions: { pkColumns, policy: dedupPolicy },
        signal: castCancelRef.current,
        onProgress: (p) => setCastProgress(p),
      });
      if (result.cancelled) {
        castAudit.warn(`Schema/cast apply cancelled after ${result.elapsedMs} ms.`, 'E-CST-099');
      } else {
        setCachedTransform({
          signature,
          cleanRows: result.cleanRows,
          rejectedRows: result.rejectedRows,
          summary: result.summary,
          elapsedMs: result.elapsedMs,
        });
        if (result.summary.abortedAtRow !== undefined) {
          castAudit.error(
            `Schema/cast aborted at row ${result.summary.abortedAtRow}: ${result.summary.abortReason}`,
            'E-CST-002'
          );
        } else {
          castAudit.info(
            `Schema/cast run finished in ${result.elapsedMs} ms — Clean: ${result.summary.cleanRows.toLocaleString()}, Rejected: ${result.summary.rejectedRows.toLocaleString()}, Deduped: ${result.summary.dedupedRows.toLocaleString()}, Coerced nulls: ${result.summary.coercedNulls.toLocaleString()}, Lossy: ${result.summary.lossyConversions.toLocaleString()}.`
          );
          if (result.rejectedRows.length > 0) {
            const breakdown = formatRejectionBreakdown(result.rejectedRows);
            castAudit.warn(
              `Rejected rows grouped by reason (${result.rejectedRows.length.toLocaleString()} total): ${breakdown}`,
              'E-REJ-GRP'
            );
          }
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setCastProgress((prev) =>
        prev
          ? { ...prev, status: 'error', stage: 'Execution Failed', detail: msg, estimatedRemainingMs: 0 }
          : null
      );
      castAudit.error(`Schema/cast run failed: ${msg}`, 'E-CST-001');
    }
  };

  const handleCancelCastApply = () => {
    castCancelRef.current.cancelled = true;
  };

  const handleSaveTemplate = (name: string, description: string) => {
    const now = new Date().toISOString();
    const existing = templates.find((t) => t.name.toLowerCase() === name.toLowerCase());
    const tpl: RuleTemplate = {
      id: existing ? existing.id : `tpl-${Date.now().toString(36)}`,
      name,
      version: existing ? existing.version + 1 : 1,
      description,
      createdAt: existing ? existing.createdAt : now,
      updatedAt: now,
      pkColumns: [...pkColumns],
      dedupPolicy,
      customRules: customRules.map((r) => ({ ...r })),
      castRules: castRules.map((r) => ({ ...r })),
    };
    const next = existing ? templates.map((t) => (t.id === existing.id ? tpl : t)) : [tpl, ...templates];
    setTemplates(next);
    saveTemplates(next);
    setAppliedTemplateId(tpl.id);
    setAppliedTemplateName(`${tpl.name} v${tpl.version}`);
    audit.forForm('RuleTemplates').action(`Saved rule template "${tpl.name}" v${tpl.version}.`);
  };

  const handleApplyTemplate = (tpl: RuleTemplate) => {
    if (!session) return;
    const matchedPk = tpl.pkColumns.filter((c) => session.headers.includes(c));
    setPkColumns(matchedPk);
    setDedupPolicy(tpl.dedupPolicy ?? 'none');
    setCustomRules(tpl.customRules.map((r) => ({ ...r })));
    setCastRules((prev) =>
      prev.map((current) => {
        const match = tpl.castRules.find((c) => c.column === current.column);
        return match
          ? { ...current, ...match, collapseWhitespace: match.collapseWhitespace ?? false, sourceType: current.sourceType }
          : current;
      })
    );
    setAppliedTemplateId(tpl.id);
    setAppliedTemplateName(`${tpl.name} v${tpl.version}`);
    if (matchedPk.length > 0) setPkResult(runPkCheck(session, matchedPk));
    setRuleResults(runCustomRules(session, tpl.customRules));
    audit.forForm('RuleTemplates').action(
      `Applied template "${tpl.name}" v${tpl.version} to "${session.fileName}" (${matchedPk.length} PK cols matched).`
    );
  };

  const handleDeleteTemplate = (id: string) => {
    const target = templates.find((t) => t.id === id);
    const next = templates.filter((t) => t.id !== id);
    setTemplates(next);
    saveTemplates(next);
    if (appliedTemplateId === id) {
      setAppliedTemplateId(null);
      setAppliedTemplateName(undefined);
    }
    if (target) audit.forForm('RuleTemplates').action(`Deleted rule template "${target.name}".`);
  };

  const handleImportTemplate = (tpl: RuleTemplate) => {
    const next = [tpl, ...templates];
    setTemplates(next);
    saveTemplates(next);
    audit.forForm('RuleTemplates').action(`Imported rule template "${tpl.name}" from JSON.`);
  };

  const handleExportRustProject = async () => {
    setExportingRust(true);
    setRustExportNote(null);
    try {
      const res = await exportRustProjectZip({ config, templates });
      setRustExportNote(`Downloaded ${res.fileName} (${res.fileCount} files). Run: cargo build --release`);
      audit.forForm('RustExport').action(
        `Exported runnable Rust Cargo workspace "${res.fileName}" (${res.fileCount} files, ${templates.length} template(s), current cleanquery-filescrub.toml).`
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setRustExportNote(`Export failed: ${msg}`);
      audit.forForm('RustExport').error(`Failed to export Rust project: ${msg}`, 'E-EXP-001');
    } finally {
      setExportingRust(false);
    }
  };

  const openCount = (Object.values(windows) as MdiWindowState[]).filter((w) => w.isOpen).length;
  const buttonPadX = config.uiButtonScale === 'xlarge' ? '22px' : config.uiButtonScale === 'large' ? '16px' : '12px';
  const buttonPadY = config.uiButtonScale === 'xlarge' ? '10px' : config.uiButtonScale === 'large' ? '8px' : '5px';
  const uiSizingVars = {
    '--cq-font-size': `${config.uiFontSize}px`,
    '--cq-btn-px': buttonPadX,
    '--cq-btn-py': buttonPadY,
  } as React.CSSProperties;

  const renderFormBody = (id: FormId) => {
    switch (id) {
      case 'ingest':
        return (
          <IngestForm
            config={config}
            session={session}
            progress={progress}
            templates={templates}
            appliedTemplateName={appliedTemplateName}
            templateChoice={templateChoice}
            onChangeTemplateChoice={setTemplateChoice}
            onApplyExistingTemplate={(tpl) => {
              handleApplyTemplate(tpl);
              setTemplateChoice((prev) => ({ ...prev, mode: 'existing', existingTemplateId: tpl.id }));
            }}
            onCreateNewTemplateNow={(name, description) => {
              handleSaveTemplate(name, description);
              setTemplateChoice((prev) => ({
                ...prev,
                mode: 'existing',
                newTemplateName: '',
                newTemplateDescription: '',
              }));
            }}
            onUpdateActiveTemplate={(tpl) => {
              handleSaveTemplate(tpl.name, tpl.description);
            }}
            onDeleteTemplate={handleDeleteTemplate}
            onImportTemplate={handleImportTemplate}
            onSkipTemplateNow={() => {
              setAppliedTemplateId(null);
              setAppliedTemplateName(undefined);
              audit.forForm('IngestEngine').action('Detached active rule template (running ad-hoc).');
            }}
            onSelectFiles={handleSelectFiles}
            onGenerateTestDataset={handleGenerateTestDataset}
            onCancelIngest={handleCancelIngest}
            checkpoint={checkpoint}
            onClearCheckpoint={() => {
              clearCheckpoint();
              setCheckpoint(null);
              audit.forForm('IngestEngine').action('Dismissed saved resumable checkpoint.');
            }}
            batchMode={batchMode}
            onToggleBatchMode={(enabled) => {
              setBatchMode(enabled);
              audit.forForm('IngestEngine').action(`Sequential batch queue mode set to ${enabled ? 'ON' : 'OFF (last-file-wins)'}.`);
            }}
            batchLog={batchLog}
          />
        );
      case 'health':
        return <HealthCheckForm session={session} />;
      case 'summary':
        return <FileSummaryForm session={session} />;
      case 'pk_checks':
        return (
          <PkChecksForm
            session={session}
            pkColumns={pkColumns}
            dedupPolicy={dedupPolicy}
            customRules={customRules}
            pkResult={pkResult}
            ruleResults={ruleResults}
            onChangePkColumns={(cols) => {
              const added = cols.filter((c) => !pkColumns.includes(c));
              const removed = pkColumns.filter((c) => !cols.includes(c));
              setPkColumns(cols);
              syncActiveTemplate({ pkColumns: cols });
              const diffNote = [
                added.length > 0 ? `added [${added.join(', ')}]` : '',
                removed.length > 0 ? `removed [${removed.join(', ')}]` : '',
              ]
                .filter(Boolean)
                .join(', ');
              audit.forForm('PkChecks').action(
                `Updated Primary Key columns (${diffNote || 'changed'}) → active PK: [${cols.join(' + ') || 'none'}].`
              );
              if (session && cols.length > 0) {
                const res = runPkCheck(session, cols);
                setPkResult(res);
                logPkCheckDetails(res, dedupPolicy);
              } else {
                setPkResult(null);
              }
            }}
            onChangeDedupPolicy={(policy) => {
              const prev = dedupPolicy;
              setDedupPolicy(policy);
              syncActiveTemplate({ dedupPolicy: policy });
              audit.forForm('PkChecks').action(
                `Changed Deduplication Policy: "${prev}" → "${policy}" (${DEDUP_POLICY_DESCRIPTIONS[policy]}).`
              );
            }}
            onRunPkCheck={handleRunPkCheck}
            onAddRule={(rule) => {
              const next = [...customRules, rule];
              setCustomRules(next);
              syncActiveTemplate({ customRules: next });
              audit.forForm('PkChecks').action(
                `Added validation rule "${rule.label}" [type=${rule.type}, col="${rule.column}"${rule.paramA ? `, paramA="${rule.paramA}"` : ''}${rule.paramB ? `, paramB="${rule.paramB}"` : ''}${rule.paramC ? `, op="${rule.paramC}"` : ''}${rule.paramD ? `, expected="${rule.paramD}"` : ''}].`
              );
              if (session) {
                const res = runCustomRules(session, next);
                setRuleResults(res);
                logCustomRuleDetails(next, res);
              }
            }}
            onApplyProposedRules={(pkCandidates, rules) => {
              const nextPk = pkCandidates.length > 0 ? pkCandidates : pkColumns;
              const nextRules = [...customRules, ...rules];
              if (pkCandidates.length > 0) setPkColumns(pkCandidates);
              setCustomRules(nextRules);
              syncActiveTemplate({ pkColumns: nextPk, customRules: nextRules });
              audit.forForm('PkChecks').action(
                `Auto-suggested ${rules.length} validation rule(s) and ${pkCandidates.length} PK candidate column(s): [${nextPk.join(' + ') || 'none'}].`
              );
              if (session && nextPk.length > 0) {
                const pkRes = runPkCheck(session, nextPk);
                setPkResult(pkRes);
                logPkCheckDetails(pkRes, dedupPolicy);
              }
              if (session) {
                const ruleRes = runCustomRules(session, nextRules);
                setRuleResults(ruleRes);
                logCustomRuleDetails(nextRules, ruleRes);
              }
            }}
            onToggleRule={(idToToggle) => {
              const target = customRules.find((r) => r.id === idToToggle);
              const next = customRules.map((r) => (r.id === idToToggle ? { ...r, enabled: !r.enabled } : r));
              setCustomRules(next);
              syncActiveTemplate({ customRules: next });
              if (target) {
                audit.forForm('PkChecks').action(
                  `Toggled rule "${target.label}" (col="${target.column}"): enabled ${String(target.enabled)} → ${String(!target.enabled)}.`
                );
              }
              if (session) {
                const res = runCustomRules(session, next);
                setRuleResults(res);
                logCustomRuleDetails(next, res);
              }
            }}
            onDeleteRule={(idToDelete) => {
              const target = customRules.find((r) => r.id === idToDelete);
              const next = customRules.filter((r) => r.id !== idToDelete);
              setCustomRules(next);
              syncActiveTemplate({ customRules: next });
              audit.forForm('PkChecks').action(
                target
                  ? `Deleted validation rule "${target.label}" [type=${target.type}, col="${target.column}"].`
                  : `Deleted validation rule ${idToDelete}.`
              );
              if (session) {
                setRuleResults(runCustomRules(session, next));
              }
            }}
          />
        );
      case 'schema_cast':
        return (
          <SchemaCastForm
            session={session}
            castRules={castRules}
            strictMode={config.strictMode}
            appliedTemplateName={appliedTemplateName}
            castProgress={castProgress}
            rulesDirtyAfterApply={castDirtySinceApply}
            onUpdateCastRule={handleUpdateCastRule}
            onUpdateAllCastRules={handleUpdateAllCastRules}
            onApplyCastRules={handleApplyCastRules}
            onCancelCastApply={handleCancelCastApply}
          />
        );
      case 'export':
        return (
          <ExportForm
            session={session}
            config={config}
            castRules={castRules}
            pkColumns={pkColumns}
            dedupPolicy={dedupPolicy}
            auditEvents={auditEvents}
            appliedTemplateName={appliedTemplateName}
            pkResult={pkResult}
            ruleResults={ruleResults}
            cachedTransform={cachedTransform}
            onCacheTransform={setCachedTransform}
          />
        );
      case 'report':
        return (
          <ReportForm
            session={session}
            pkResult={pkResult}
            ruleResults={ruleResults}
            castRules={castRules}
            pkColumns={pkColumns}
            dedupPolicy={dedupPolicy}
            auditEvents={auditEvents}
            appliedTemplateName={appliedTemplateName}
            cachedTransform={cachedTransform}
            onCacheTransform={setCachedTransform}
          />
        );
      case 'audit':
        return <AuditLogForm events={auditEvents} config={config} />;
      case 'config':
        return <ConfigForm config={config} onSaveConfig={handleSaveConfig} />;
      case 'about_app':
        return <AboutAppForm />;
      case 'about_us':
        return <AboutUsForm />;
      case 'about_architecture':
        return <AboutArchitectureForm />;
      case 'about_file_types':
        return <AboutFileTypesForm />;
      case 'about_help':
        return <AboutHelpForm />;
    }
  };

  if (appClosed) {
    return (
      <div className="min-h-screen bg-slate-950 flex flex-col items-center justify-center p-6">
        <div className="w-full max-w-xl bg-white rounded-md border border-slate-200 overflow-hidden shadow-lg">
          <img
            src="/assets/aistudio/04_CleanQuery_LinkedIn_Article_Header_1920x1080_0d7908ed.png"
            alt="CleanQuery-FileScrub"
            className="w-full h-44 object-cover object-center"
          />
          <div className="p-6 text-center space-y-3">
            <h1 className="text-[20px] font-bold text-slate-900">CleanQuery-FileScrub Closed</h1>
            <p className="text-[13px] text-slate-600 leading-relaxed">
              The run was aborted due to a column mismatch with the selected template. Shutdown has been recorded in the audit log.
              You may safely close this browser tab or reopen CleanQuery-FileScrub below.
            </p>
            <div className="pt-2">
              <button
                type="button"
                onClick={() => {
                  setAppClosed(false);
                  audit.forForm('AppLifecycle').info('APP_BOOT: User reopened CleanQuery-FileScrub session.');
                }}
                className="px-5 py-2 bg-[#047857] hover:bg-[#065f46] text-white text-[13px] font-medium rounded-md transition-colors"
              >
                Reopen CleanQuery-FileScrub
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className={topView === 'workbench' ? 'h-screen overflow-hidden flex flex-col bg-slate-50 text-slate-900' : 'min-h-screen flex flex-col bg-slate-50 text-slate-900'}>
      {/* Template Column Mismatch Modal */}
      {pendingMismatch && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 bg-slate-950/55 flex items-center justify-center p-4"
        >
          <div className="w-full max-w-lg bg-white border border-slate-200 rounded-md shadow-xl overflow-hidden">
            <div className="px-5 py-4 bg-amber-50 border-b border-amber-200 flex items-start gap-3">
              <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
              <div>
                <h2 className="text-[15px] font-semibold text-slate-900">
                  Template Column Mismatch Detected
                </h2>
                <p className="text-[12.5px] text-amber-950 mt-0.5">
                  The columns in <strong>{pendingMismatch.session.fileName}</strong> do not match template{' '}
                  <strong>{pendingMismatch.template.name} v{pendingMismatch.template.version}</strong>.
                </p>
              </div>
            </div>

            <div className="p-5 space-y-4 text-[13px]">
              {pendingMismatch.missingFromFile.length > 0 && (
                <div>
                  <div className="text-[12px] font-semibold text-red-700 mb-1">
                    Missing from ingested file ({pendingMismatch.missingFromFile.length})
                  </div>
                  <div className="p-2.5 bg-red-50 border border-red-200 rounded font-mono text-[11.5px] text-red-900 break-words">
                    {pendingMismatch.missingFromFile.join(', ')}
                  </div>
                </div>
              )}

              {pendingMismatch.extraInFile.length > 0 && (
                <div>
                  <div className="text-[12px] font-semibold text-[#047857] mb-1">
                    New / unexpected columns in file ({pendingMismatch.extraInFile.length})
                  </div>
                  <div className="p-2.5 bg-emerald-50 border border-emerald-200 rounded font-mono text-[11.5px] text-emerald-950 break-words">
                    {pendingMismatch.extraInFile.join(', ')}
                  </div>
                </div>
              )}

              <p className="text-[12.5px] text-slate-600 leading-relaxed">
                Choose <strong>Select Another File</strong> to pick a matching file without touching your template,{' '}
                <strong>Continue &amp; Overwrite Template</strong> to update{' '}
                <span className="font-medium text-slate-900">{pendingMismatch.template.name}</span> to v
                {pendingMismatch.template.version + 1} with this file&rsquo;s columns, or{' '}
                <strong>Abort &amp; Close App</strong> to stop and exit CleanQuery-FileScrub.
              </p>

              <div className="flex flex-wrap items-center justify-end gap-2.5 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={handleSelectAnotherFileOnMismatch}
                  className="px-4 py-2 bg-white hover:bg-emerald-50 text-[#047857] border-2 border-[#047857] text-[12.5px] font-semibold rounded-md transition-colors"
                >
                  Select Another File
                </button>
                <button
                  type="button"
                  onClick={handleConfirmOverwriteTemplate}
                  className="px-4 py-2 bg-[#047857] hover:bg-[#065f46] text-white text-[12.5px] font-medium rounded-md transition-colors"
                >
                  Continue &amp; Overwrite Template
                </button>
                <button
                  type="button"
                  onClick={handleAbortMismatchAndClose}
                  className="px-4 py-2 bg-red-700 hover:bg-red-800 text-white text-[12.5px] font-medium rounded-md transition-colors"
                >
                  Abort &amp; Close App
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Top MDI Menu Bar — replaces left sidebar completely (no Window menu, no user branding upload) */}
      <TopMdiMenuBar
        topView={topView}
        auditCount={auditEvents.length}
        logoUrl="/assets/aistudio/01_CleanQuery_Square_Vertical_Logo_300x300_f28bec0c.png"
        exportingRust={exportingRust}
        onSelectTopView={setTopView}
        onOpenForm={(id) => openForm(id)}
        onExportRustProject={() => void handleExportRustProject()}
      />

      {/* Main Content */}
      {topView === 'workbench' ? (
        <main className="flex-1 flex flex-col min-h-0 min-w-0 overflow-hidden">
          {/* Compact Emerald Status / Action Strip */}
          <div className="h-9 px-4 bg-white border-b border-emerald-200 flex items-center justify-between gap-4 text-[12px] shrink-0">
            <div className="flex items-center gap-2 min-w-0 truncate text-slate-600">
              <FileCheck2 className="w-3.5 h-3.5 text-[#10B981] shrink-0" />
              {session ? (
                <span className="truncate font-mono text-slate-900 tabular-nums">
                  {session.fileName}
                  <span className="text-slate-400 font-sans">
                    {' '}· {formatBytes(session.fileSizeBytes)} ·{' '}
                    {session.isTextParsed ? `${session.totalRows.toLocaleString()} rows × ${session.totalColumns} cols` : 'Binary container'}
                  </span>
                </span>
              ) : (
                <span className="text-slate-500 truncate">
                  No active file loaded — select a Rule Template option in Ingest &amp; Queue, then open a file
                </span>
              )}
              {rustExportNote && (
                <span className="hidden lg:inline text-[11px] font-medium text-[#047857] bg-emerald-50 border border-[#10B981]/50 rounded px-2 py-0.5 truncate">
                  {rustExportNote}
                </span>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                disabled={exportingRust}
                onClick={() => void handleExportRustProject()}
                className="inline-flex items-center gap-1 px-3 py-1 text-[12px] font-semibold text-white bg-[#047857] hover:bg-[#10B981] border border-[#065f46] rounded transition-colors disabled:opacity-50 whitespace-nowrap"
              >
                {exportingRust ? 'Packaging ZIP...' : 'Export Rust ZIP'}
              </button>
            </div>
          </div>

          {/* Branded Parent MDI Canvas — active child form always opens maximized inside */}
          <div
            style={uiSizingVars}
            className="relative flex-1 overflow-hidden bg-[#06241d]"
          >
            <img
              src={MDI_BG_URL}
              alt=""
              aria-hidden="true"
              className="absolute inset-0 w-full h-full object-cover pointer-events-none select-none"
            />
            <div
              aria-hidden="true"
              className="absolute inset-0 bg-[#04221a]/25 pointer-events-none"
            />

            {openCount === 0 ? (
              <div className="relative z-10 h-full flex flex-col items-center justify-end pb-12 px-8 text-center">
                <div className="bg-[#04221a]/85 border border-[#10B981] rounded-md px-5 py-3 shadow-lg">
                  <span className="text-[14px] text-white font-medium">
                    No form is open. Select a form from the top MDI menus (File, Validation, Output, Governance, About).
                  </span>
                </div>
                <div className="absolute bottom-4 right-4 w-32 h-32 rounded-lg bg-white border-2 border-[#047857] p-1.5 shadow-2xl flex items-center justify-center">
                  <img
                    src="/assets/aistudio/01_CleanQuery_Square_Vertical_Logo_300x300_f28bec0c.png"
                    alt="CleanQuery Square Branding"
                    className="w-full h-full object-contain"
                  />
                </div>
              </div>
            ) : (
              (Object.values(windows) as MdiWindowState[]).map((win) => (
                <MdiWindow
                  key={win.id}
                  win={win}
                  session={session}
                  onClose={closeWindow}
                >
                  {renderFormBody(win.id)}
                </MdiWindow>
              ))
            )}
          </div>

          {/* Bottom Status Bar */}
          <footer className="h-7 px-4 bg-white border-t border-emerald-200 flex items-center justify-between text-[11.5px] text-slate-600 shrink-0">
            <div className="flex items-center gap-3">
              <span className="font-semibold text-[#047857]">CleanQuery-FileScrub</span>
              <span className="text-slate-300">|</span>
              <span>RAM Cap: {config.maxRamMb} MB</span>
              <span className="text-slate-300">|</span>
              <span>Template: {appliedTemplateName ?? 'None'}</span>
              <span className="text-slate-300">|</span>
              <span>Audit Events: {auditEvents.length}</span>
              <span className="text-slate-300 hidden md:inline">|</span>
              <span className="hidden md:inline font-mono">
                Font: {config.uiFontSize}px · Buttons: {config.uiButtonScale}
              </span>
            </div>
            <span className="hidden sm:inline text-[#065f46] font-medium">
              MDI Workspace · Maximized · Menu-Only Nav
            </span>
          </footer>
        </main>
      ) : (
        <main className="relative flex-1 overflow-hidden bg-slate-50 flex flex-col">
          <div className="flex-1 overflow-y-auto pb-32">
            {topView === 'architecture' && (
              <ArchitectureView
                onExportRustProject={() => void handleExportRustProject()}
                exportingRust={exportingRust}
                exportNote={rustExportNote}
              />
            )}
            {topView === 'formats' && <FormatsView />}
            {topView === 'stack' && <StackAndRisksView />}
          </div>
          <footer className="h-9 px-4 bg-white border-t border-emerald-200 flex items-center justify-between gap-3 shrink-0 pr-36">
            <div className="flex items-center gap-2 min-w-0">
              <img
                src="/assets/aistudio/02_CleanQuery_LinkedIn_Profile_Logo_Square_300x300_bf7f0cbb.png"
                alt="CleanQuery"
                className="w-5 h-5 object-contain rounded-sm bg-white border border-slate-200 shrink-0"
              />
              <span className="text-[11.5px] font-semibold text-[#065f46]">CleanQuery-FileScrub</span>
              <span className="text-[11px] text-slate-400">·</span>
              <span className="text-[11px] text-slate-500">Clean Data. Clear Answers.</span>
            </div>
            <a
              href="https://www.linkedin.com/company/cleanquery/"
              target="_blank"
              rel="noopener noreferrer"
              className="text-[11px] font-medium text-[#047857] hover:underline whitespace-nowrap"
            >
              LinkedIn
            </a>
          </footer>
          <div className="pointer-events-none select-none absolute bottom-2 right-3 z-30 w-[124px] h-[124px] rounded-lg bg-white border-2 border-[#047857] p-1.5 shadow-xl flex items-center justify-center">
            <img
              src="/assets/aistudio/01_CleanQuery_Square_Vertical_Logo_300x300_f28bec0c.png"
              alt="CleanQuery Square Branding"
              className="w-full h-full object-contain"
            />
          </div>
        </main>
      )}
    </div>
  );
}
