import { AuditEvent, AuditSeverity } from '../types';

const AUDIT_STORAGE_KEY = 'stratabench_audit_buffer_v1';
const MAX_IN_MEMORY_EVENTS = 1500;

type Listener = (events: AuditEvent[]) => void;

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}

function maskPii(text: string): string {
  return text
    .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[MASKED_EMAIL]')
    .replace(/\b\d{3}-\d{2}-\d{4}\b/g, '[MASKED_TAX_ID]')
    .replace(/\b(?:\d[ -]*?){13,16}\b/g, '[MASKED_NUMBER]');
}

/**
 * Pluggable, tamper-evident AuditLogger mirroring the Rust `strata-audit` crate design.
 * Any MDI form attaches via `audit.forForm('FormName')` with zero boilerplate.
 */
class AuditEngine {
  private events: AuditEvent[] = [];
  private listeners = new Set<Listener>();
  private seq = 0;
  private lastHash = '00000000';
  private started = false;
  private maskPiiEnabled = true;
  private currentCorrelationId = '';
  private activeFileName?: string;
  private activeFilePath?: string;

  constructor() {
    this.hydratePreviousSession();
    this.startSession();
  }

  private hydratePreviousSession(): void {
    try {
      const raw = localStorage.getItem(AUDIT_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as AuditEvent[];
      if (Array.isArray(parsed) && parsed.length > 0) {
        this.events = parsed.slice(-300);
        const tail = this.events[this.events.length - 1];
        this.seq = tail.seq;
        this.lastHash = tail.hash;
      }
    } catch {
      // Ignore corrupt prior storage; record a clean start below
    }
  }

  public startSession(): void {
    if (this.started) return;
    this.started = true;
    this.currentCorrelationId = `ses-${Date.now().toString(36)}`;
    this.log('INFO', 'AppLifecycle', 'System', 'APP_BOOT: CleanQuery-FileScrub audit session started on application load.');

    if (typeof window !== 'undefined') {
      let flushedShutdown = false;
      const onClose = (reason: string) => {
        if (flushedShutdown) return;
        flushedShutdown = true;
        this.log('INFO', 'AppLifecycle', 'System', `APP_SHUTDOWN: Audit session flushing and closing (${reason}).`);
        this.persist();
      };
      window.addEventListener('beforeunload', () => onClose('beforeunload'));
      window.addEventListener('pagehide', () => onClose('pagehide'));
      window.addEventListener('error', (ev) => {
        this.log(
          'CRITICAL',
          'GlobalErrorHandler',
          'System',
          `Unhandled runtime error: ${ev.message || 'Unknown error'}`,
          { errorCode: 'E-SYS-001', context: ev.filename ? `${ev.filename}:${ev.lineno}` : undefined }
        );
        this.persist();
      });
      window.addEventListener('unhandledrejection', (ev) => {
        const msg = ev.reason instanceof Error ? ev.reason.message : String(ev.reason);
        this.log('ERROR', 'GlobalErrorHandler', 'System', `Unhandled promise rejection: ${msg}`, {
          errorCode: 'E-SYS-002',
        });
        this.persist();
      });
    }
  }

  public setMaskPii(enabled: boolean): void {
    this.maskPiiEnabled = enabled;
  }

  public setActiveFile(fileName?: string, filePath?: string): void {
    this.activeFileName = fileName?.trim() || undefined;
    this.activeFilePath = filePath?.trim() || undefined;
  }

  public newCorrelationId(prefix = 'job'): string {
    this.currentCorrelationId = `${prefix}-${Math.random().toString(36).slice(2, 8)}`;
    return this.currentCorrelationId;
  }

  public log(
    severity: AuditSeverity,
    producer: string,
    actor: 'User' | 'System' | 'Engine',
    message: string,
    opts?: { errorCode?: string; context?: string; correlationId?: string; fileName?: string; filePath?: string }
  ): AuditEvent {
    const cleanMessage = this.maskPiiEnabled ? maskPii(message) : message;
    const cleanContext = opts?.context && this.maskPiiEnabled ? maskPii(opts.context) : opts?.context;
    const fileName = opts?.fileName ?? this.activeFileName;
    const filePath = opts?.filePath ?? this.activeFilePath;
    const timestamp = new Date().toISOString();
    const seq = ++this.seq;
    const correlationId = opts?.correlationId ?? this.currentCorrelationId;
    const payload = `${seq}|${timestamp}|${severity}|${producer}|${actor}|${correlationId}|${fileName ?? ''}|${filePath ?? ''}|${cleanMessage}|${this.lastHash}`;
    const hash = fnv1aHex(payload);

    const event: AuditEvent = {
      seq,
      timestamp,
      severity,
      producer,
      actor,
      correlationId,
      errorCode: opts?.errorCode,
      fileName,
      filePath,
      message: cleanMessage,
      context: cleanContext,
      prevHash: this.lastHash,
      hash,
    };

    this.lastHash = hash;
    this.events.push(event);
    if (this.events.length > MAX_IN_MEMORY_EVENTS) {
      this.events = this.events.slice(-MAX_IN_MEMORY_EVENTS);
    }

    this.persist();
    this.notify();
    return event;
  }

  /**
   * Pluggable form logger factory — mirrors Rust `FormAudit::new(sink, "FormName")`.
   * Any newly added MDI form calls this once to get automatic producer tagging.
   */
  public forForm(producerName: string) {
    return {
      action: (message: string, context?: string) =>
        this.log('ACTION', producerName, 'User', message, { context }),
      info: (message: string, context?: string) =>
        this.log('INFO', producerName, 'Engine', message, { context }),
      warn: (message: string, errorCode?: string, context?: string) =>
        this.log('WARN', producerName, 'Engine', message, { errorCode, context }),
      error: (message: string, errorCode?: string, context?: string) =>
        this.log('ERROR', producerName, 'Engine', message, { errorCode, context }),
    };
  }

  public getEvents(): AuditEvent[] {
    return this.events;
  }

  public subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    listener([...this.events]);
    return () => this.listeners.delete(listener);
  }

  public clearBuffer(): void {
    const prevCount = this.events.length;
    this.events = [];
    this.log('ACTION', 'AuditLogViewer', 'User', `Cleared viewer buffer (${prevCount} prior entries archived out).`);
  }

  public exportAsReadableLog(): string {
    return this.events
      .map((e) => {
        const code = e.errorCode ? ` [${e.errorCode}]` : '';
        const ctx = e.context ? ` (${e.context})` : '';
        const fileCol = e.fileName ? ` | file:${e.fileName}` : ' | file:-';
        const pathCol = e.filePath ? ` | path:${e.filePath}` : ' | path:-';
        return `${e.timestamp} | ${e.severity.padEnd(8)} | ${e.actor.padEnd(6)} | ${e.producer.padEnd(18)} | ${e.correlationId}${fileCol}${pathCol}${code} | ${e.message}${ctx} | chain:${e.prevHash}->${e.hash}`;
      })
      .join('\n');
  }

  public exportAsNdjson(): string {
    return this.events.map((e) => JSON.stringify(e)).join('\n');
  }

  private persist(): void {
    try {
      localStorage.setItem(AUDIT_STORAGE_KEY, JSON.stringify(this.events.slice(-400)));
    } catch {
      // Storage quota fallback — keep running in memory
    }
  }

  private notify(): void {
    const snapshot = [...this.events];
    this.listeners.forEach((cb) => cb(snapshot));
  }
}

export const audit = new AuditEngine();
