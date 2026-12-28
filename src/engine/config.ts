import { EngineConfig } from '../types';

const CONFIG_STORAGE_KEY = 'stratabench_engine_config_v1';

export const DEFAULT_CONFIG: EngineConfig = {
  maxRamMb: 2048,
  maxFileSizeMb: 5120, // 5 GB
  workerThreads: 4,
  yieldMs: 24,
  auditDir: './logs/audit',
  templatesDir: './templates',
  auditFormat: 'readable',
  auditRotationMb: 50,
  auditRetentionDays: 90,
  auditMaskPii: true,
  spillDir: './workspace/spill',
  quarantineDir: './workspace/quarantine',
  strictMode: false,
  samplePreviewRows: 250,
  defaultEncoding: 'auto',
  maxErrorThreshold: 5000,
  readOnlySource: true,
  exportChecksumSidecar: true,
  uiFontSize: 15,
  uiButtonScale: 'large',
};

export interface ConfigValidationIssue {
  field: keyof EngineConfig;
  message: string;
}

export function validateConfig(cfg: EngineConfig): ConfigValidationIssue[] {
  const issues: ConfigValidationIssue[] = [];
  if (cfg.maxRamMb < 256 || cfg.maxRamMb > 65536) {
    issues.push({ field: 'maxRamMb', message: 'RAM budget must be between 256 MB and 65,536 MB (64 GB).' });
  }
  if (cfg.maxFileSizeMb < 10 || cfg.maxFileSizeMb > 5120) {
    issues.push({ field: 'maxFileSizeMb', message: 'Max file size must be between 10 MB and 5,120 MB (5 GB).' });
  }
  if (cfg.workerThreads < 1 || cfg.workerThreads > 32) {
    issues.push({ field: 'workerThreads', message: 'Worker threads must be between 1 and 32.' });
  }
  if (cfg.yieldMs < 0 || cfg.yieldMs > 500) {
    issues.push({ field: 'yieldMs', message: 'Throttle yield must be between 0 ms and 500 ms.' });
  }
  if (!cfg.auditDir.trim()) {
    issues.push({ field: 'auditDir', message: 'Audit directory path is required.' });
  }
  if (!cfg.templatesDir || !cfg.templatesDir.trim()) {
    issues.push({ field: 'templatesDir', message: 'Templates directory path is required.' });
  }
  if (!cfg.spillDir.trim()) {
    issues.push({ field: 'spillDir', message: 'Spill-to-disk directory path is required.' });
  }
  if (!cfg.quarantineDir.trim()) {
    issues.push({ field: 'quarantineDir', message: 'Quarantine directory path is required.' });
  }
  if (cfg.auditRotationMb < 5 || cfg.auditRotationMb > 1024) {
    issues.push({ field: 'auditRotationMb', message: 'Log rotation size must be between 5 MB and 1,024 MB.' });
  }
  if (cfg.auditRetentionDays < 7 || cfg.auditRetentionDays > 3650) {
    issues.push({ field: 'auditRetentionDays', message: 'Audit retention must be between 7 and 3,650 days.' });
  }
  if (cfg.uiFontSize < 12 || cfg.uiFontSize > 24) {
    issues.push({ field: 'uiFontSize', message: 'UI font size must be between 12 and 24 px.' });
  }
  return issues;
}

export function loadConfig(): EngineConfig {
  try {
    const raw = localStorage.getItem(CONFIG_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_CONFIG };
    const parsed = JSON.parse(raw) as Partial<EngineConfig>;
    return { ...DEFAULT_CONFIG, ...parsed };
  } catch {
    return { ...DEFAULT_CONFIG };
  }
}

export function saveConfig(cfg: EngineConfig): void {
  localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(cfg));
}

/**
 * Derives the exact browser streaming slice size directly from the user's RAM cap.
 * In Rust, this same formula governs Arrow RecordBatch sizing and Polars streaming chunk_size.
 */
export function computeChunkSizeBytes(cfg: EngineConfig): number {
  const usableBudgetMb = Math.max(16, Math.floor(cfg.maxRamMb * 0.15));
  // For browser responsiveness, scale cleanly between 16 KB and 512 KB per slice tick
  const kb = Math.min(512, Math.max(16, Math.round(usableBudgetMb / 2)));
  return kb * 1024;
}

export function computeRustBatchRows(cfg: EngineConfig): number {
  // Heuristic used in Rust ExecutionContext: ~1 KB per row average -> keep 20% headroom
  const targetMb = Math.max(8, Math.floor(cfg.maxRamMb * 0.08));
  return Math.min(262_144, Math.max(4_096, Math.floor((targetMb * 1024) / 4) * 4));
}

export function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.min(sizes.length - 1, Math.floor(Math.log(bytes) / Math.log(k)));
  const val = bytes / Math.pow(k, i);
  return `${val >= 100 || i === 0 ? val.toFixed(0) : val.toFixed(2)} ${sizes[i]}`;
}
