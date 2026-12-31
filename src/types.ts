export type TopView = 'workbench' | 'architecture' | 'formats' | 'stack';

export type FormId =
  | 'ingest'
  | 'health'
  | 'summary'
  | 'pk_checks'
  | 'schema_cast'
  | 'export'
  | 'report'
  | 'audit'
  | 'config'
  | 'about_app'
  | 'about_us'
  | 'about_architecture'
  | 'about_file_types'
  | 'about_help';

export type AuditSeverity = 'INFO' | 'WARN' | 'ERROR' | 'CRITICAL' | 'ACTION';

export interface AuditEvent {
  seq: number;
  timestamp: string;
  severity: AuditSeverity;
  producer: string;
  actor: string;
  correlationId: string;
  errorCode?: string;
  fileName?: string;
  filePath?: string;
  message: string;
  context?: string;
  prevHash: string;
  hash: string;
}

export interface EngineConfig {
  maxRamMb: number;
  maxFileSizeMb: number;
  workerThreads: number;
  yieldMs: number;
  auditDir: string;
  templatesDir: string;
  auditFormat: 'readable' | 'ndjson';
  auditRotationMb: number;
  auditRetentionDays: number;
  auditMaskPii: boolean;
  spillDir: string;
  quarantineDir: string;
  strictMode: boolean;
  samplePreviewRows: number;
  defaultEncoding: 'auto' | 'utf-8' | 'utf-8-bom' | 'latin1';
  maxErrorThreshold: number;
  readOnlySource: boolean;
  exportChecksumSidecar: boolean;
  uiFontSize: number;
  uiButtonScale: 'normal' | 'large' | 'xlarge';
}

export type IngestStatus = 'idle' | 'reading' | 'paused' | 'completed' | 'cancelled' | 'error' | 'metadata_only';

export type DataType = 'String' | 'Int64' | 'Float64' | 'Decimal' | 'Boolean' | 'Date' | 'Timestamp';

export type OnCastFailure = 'reject_row' | 'coerce_null' | 'default_value' | 'keep_raw' | 'abort_run';

export interface ColumnProfile {
  name: string;
  index: number;
  inferredType: DataType;
  nonNullCount: number;
  nullCount: number;
  emptyStringCount: number;
  distinctCount: number;
  minLength: number;
  maxLength: number;
  minNumeric?: number;
  maxNumeric?: number;
  avgNumeric?: number;
  leadingTrailingWhitespaceCount: number;
  sampleValues: string[];
  piiSuspect?: 'Email' | 'Phone' | 'SSN/Tax ID' | 'Card-like';
}

export interface HealthCheckItem {
  id: string;
  name: string;
  category: 'Encoding' | 'Structure' | 'Schema' | 'Integrity' | 'Quality';
  status: 'pass' | 'warn' | 'fail';
  detail: string;
  metric: string;
  remediation: string;
}

export interface FileSession {
  id: string;
  fileName: string;
  fileSizeBytes: number;
  formatId: string;
  formatLabel: string;
  rustCrate: string;
  isTextParsed: boolean;
  loadedAt: string;
  sha256: string;
  delimiter: string;
  lineEnding: 'LF' | 'CRLF' | 'Mixed' | 'Binary/NA';
  hasBom: boolean;
  encodingNote: string;
  totalRows: number;
  totalColumns: number;
  headers: string[];
  duplicateHeaders: string[];
  raggedRowCount: number;
  rows: string[][];
  profiles: ColumnProfile[];
  healthChecks: HealthCheckItem[];
  elapsedMs: number;
  configSnapshot: EngineConfig;
  sourceLabel: 'Uploaded File' | 'Generated Test Dataset';
  skippedFiles?: string[];
  magicBytesHex?: string;
}

export interface IngestProgress {
  status: IngestStatus;
  fileName: string;
  stage?: string;
  bytesRead: number;
  totalBytes: number;
  rowsParsed: number;
  percent: number;
  chunkSizeBytes: number;
  effectiveYieldMs: number;
  elapsedMs: number;
  errorMessage?: string;
  skippedFiles: string[];
}

export type DedupPolicy = 'none' | 'keep_first' | 'keep_last' | 'quarantine_all_dups';

export interface LookupTable {
  id: string;
  name: string;
  fileName: string;
  column: string;
  values: string[];
}

export interface CheckpointState {
  fileName: string;
  fileSizeBytes: number;
  lastByteOffset: number;
  rowsProcessed: number;
  savedAt: string;
  reason: 'in_progress' | 'cancelled' | 'error';
}

export interface BatchRunEntry {
  id: string;
  fileName: string;
  sizeBytes: number;
  rows: number;
  cols: number;
  healthWarnings: number;
  healthFails: number;
  elapsedMs: number;
  status: 'ok' | 'error';
  message: string;
}

export interface PreFlightItem {
  id: string;
  label: string;
  status: 'pass' | 'warn' | 'fail';
  detail: string;
}

export type ValidationRuleType = 'not_null' | 'regex' | 'min_max' | 'enum' | 'length' | 'conditional' | 'compare' | 'lookup';

export interface CustomValidationRule {
  id: string;
  column: string;
  type: ValidationRuleType;
  label: string;
  paramA: string;
  paramB?: string;
  paramC?: string;
  paramD?: string;
  enabled: boolean;
}

export interface RuleCheckResult {
  ruleId: string;
  label: string;
  column: string;
  passed: number;
  failed: number;
  sampleFailures: Array<{ rowNum: number; value: string; reason: string }>;
}

export interface PkCheckResult {
  columns: string[];
  totalRows: number;
  uniqueKeys: number;
  duplicateKeyGroups: number;
  duplicateRowCount: number;
  nullKeyRows: number;
  sampleDuplicates: Array<{ key: string; count: number; rows: number[] }>;
}

export type RoundingMode = 'round' | 'floor' | 'ceil' | 'truncate';

export type DateFormatOption =
  | 'auto'
  | 'YYYY-MM-DD'
  | 'MM/DD/YYYY'
  | 'DD/MM/YYYY'
  | 'DD-MM-YYYY'
  | 'MM-DD-YYYY'
  | 'YYYY/MM/DD'
  | 'YYYY.MM.DD'
  | 'DD.MM.YYYY'
  | 'MM/DD/YY'
  | 'DD/MM/YY'
  | 'DD MMM YYYY'
  | 'DD MMM YY'
  | 'MMM DD, YYYY'
  | 'YYYYMMDD'
  | 'custom';

export type ExcelDateEpoch = '1900' | '1904';

export interface TypeCastRule {
  column: string;
  renameTo?: string;
  sourceType: DataType;
  targetType: DataType;
  enabled: boolean;
  onFailure: OnCastFailure;
  fillBlanks: boolean;
  defaultValue: string;
  allowLossy: boolean;
  lossyReason: string;
  roundingMode: RoundingMode;
  valueMap: string; // e.g. "US=USA, U.S.A.=USA"
  // String -> Number options
  trimWhitespace: boolean;
  collapseWhitespace: boolean;
  stripCurrencyAndCommas: boolean;
  decimalSeparator: '.' | ',';
  parenAsNegative: boolean;
  // Number -> String options
  padWidth: number;
  decimalPlaces: number;
  thousandsSeparator: boolean;
  prefix: string;
  suffix: string;
  // Date options
  dateFormat: DateFormatOption;
  customDateFormat?: string; // e.g. "DD/MMM/YY" or "MMMM DD, YYYY"
  excelDateEpoch?: ExcelDateEpoch; // '1900' (Windows/Standard Excel) or '1904' (Legacy Mac Excel)
  // Boolean options
  trueTokens: string;
  falseTokens: string;
}

export interface CastExecutionSummary {
  totalRows: number;
  cleanRows: number;
  rejectedRows: number;
  dedupedRows: number;
  coercedNulls: number;
  defaultedCells: number;
  lossyConversions: number;
  lossyByColumn: Record<string, number>;
  lossyApprovals: Array<{ column: string; transition: string; reason: string }>;
  sampleLossyDiffs: Array<{ rowNum: number; column: string; before: string; after: string }>;
  unacknowledgedLossyColumns: string[];
  abortedAtRow?: number;
  abortReason?: string;
  columnErrors: Record<string, number>;
}

export interface CastApplyProgress {
  status: 'idle' | 'running' | 'completed' | 'aborted' | 'cancelled' | 'error';
  stage: string;
  detail: string;
  percent: number;
  rowsProcessed: number;
  totalRows: number;
  currentBatch: number;
  totalBatches: number;
  activeColumn?: string;
  cellsProcessed: number;
  totalCells: number;
  elapsedMs: number;
  estimatedRemainingMs: number | null;
  rowsPerSec: number;
  cleanRowsCount: number;
  rejectedRowsCount: number;
  coercedNulls: number;
  defaultedCells: number;
  lossyConversions: number;
  dedupedRows: number;
  isMemoryExpensive: boolean;
  abortReason?: string;
}

export interface CachedTransformOutput {
  signature: string;
  cleanRows: string[][];
  rejectedRows: Array<{ rowNum: number; reason: string; row: string[] }>;
  summary: CastExecutionSummary;
  elapsedMs: number;
}

export interface ExportStreamProgress {
  status: 'idle' | 'running' | 'completed' | 'cancelled' | 'error';
  stage: string;
  detail: string;
  percent: number;
  rowsWritten: number;
  totalRows: number;
  bytesWritten: number;
  elapsedMs: number;
  estimatedRemainingMs: number | null;
  rowsPerSec: number;
  streamingToDisk: boolean;
}

export interface RuleTemplate {
  id: string;
  name: string;
  version: number;
  description: string;
  createdAt: string;
  updatedAt: string;
  pkColumns: string[];
  dedupPolicy?: DedupPolicy;
  dedupTieBreaker?: string;
  customRules: CustomValidationRule[];
  castRules: TypeCastRule[];
}

export interface MdiWindowState {
  id: FormId;
  title: string;
  shortTitle: string;
  x: number;
  y: number;
  w: number;
  h: number;
  zIndex: number;
  minimized: boolean;
  maximized: boolean;
  isOpen: boolean;
}

export interface FormatSpec {
  id: string;
  name: string;
  extensions: string[];
  category: 'Columnar' | 'Row / Text' | 'Lakehouse Table' | 'Spreadsheet' | 'Embedded DB';
  requestedByUser: boolean;
  browserParse: boolean;
  rustCrate: string;
  streaming: 'Full streaming' | 'Row-group streaming' | 'Chunked / DOM-avoid' | 'Snapshot + Parquet' | 'Partial / High RAM';
  memoryProfile: 'Low' | 'Low–Medium' | 'Medium' | 'High';
  fiveGbReady: 'Yes' | 'With caveats' | 'Convert first';
  notes: string;
  gotchas: string;
  magicBytes?: string;
}
