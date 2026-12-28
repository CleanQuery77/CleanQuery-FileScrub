import React, { useState } from 'react';
import { Copy, Check, FileArchive } from 'lucide-react';

interface CrateSpec {
  name: string;
  responsibility: string;
  dependsOn: string;
  keyTypes: string;
  enforces: string;
}

const CRATES: CrateSpec[] = [
  {
    name: 'strata-core',
    responsibility: 'Shared domain types, error taxonomy, job IDs, correlation IDs, and cancellation tokens.',
    dependsOn: 'thiserror, serde, uuid, chrono, tokio-util',
    keyTypes: 'AppError, ErrorCode, JobContext, FileHandle, SchemaSpec',
    enforces: 'Strong Error Handling',
  },
  {
    name: 'strata-config',
    responsibility: 'Loads, validates, persists, and snapshots user config (TOML/JSON). Prevents unsafe values before any run.',
    dependsOn: 'strata-core, figment / toml, validator, directories',
    keyTypes: 'RuntimeConfig, ResourceBudget, PathPolicy, ValidatedConfig',
    enforces: 'Abiding by User Config',
  },
  {
    name: 'strata-audit',
    responsibility: 'Pluggable append-only audit sink with lifecycle hooks, async bounded writer, PII masking, and SHA-256 hash chain.',
    dependsOn: 'strata-core, strata-config, tracing, sha2, crossbeam-channel',
    keyTypes: 'AuditSink, FormAudit, HashChainWriter, LifecycleGuard',
    enforces: 'Very Strong Auditing',
  },
  {
    name: 'strata-formats',
    responsibility: 'Format sniffers (magic bytes + extension) and streaming readers/writers for Parquet, CSV, JSONL, Excel, Delta, Iceberg, Avro, ORC, XML, Arrow.',
    dependsOn: 'strata-core, arrow, parquet, deltalake, iceberg, calamine, quick-xml, apache-avro',
    keyTypes: 'FormatAdapter, ReaderStream, BinaryHeaderProbe',
    enforces: 'Read-Once & 5 GB Streaming',
  },
  {
    name: 'strata-rules',
    responsibility: 'Composite PK checks, custom validations, type casting rules with options, and versioned JSON Templates.',
    dependsOn: 'strata-core, regex, rust_decimal, chrono, serde_json',
    keyTypes: 'RuleTemplate, PkCheckSpec, CastRule, FailurePolicy',
    enforces: 'Template Reuse & Schema Safety',
  },
  {
    name: 'strata-engine',
    responsibility: 'Single-read cache coordinator (spills incoming file once to Arrow IPC / Parquet), DataFusion/Polars MemoryPool, and report builder.',
    dependsOn: 'strata-config, strata-audit, strata-formats, strata-rules, datafusion / polars',
    keyTypes: 'ExecutionContext, SessionCache, SpillManager, QuarantineSink',
    enforces: 'RAM Cap & Non-Blocking Jobs',
  },
  {
    name: 'strata-mdi',
    responsibility: 'Desktop MDI shell hosting all forms. Every form receives Arc<SessionCache> and FormAudit::new(sink, form_name).',
    dependsOn: 'strata-engine, tauri (or eframe/egui)',
    keyTypes: 'MdiShell, FormHandle, BackgroundTaskBridge',
    enforces: 'Active File Visibility & UX',
  },
];

const CODE_SNIPPETS: Record<'error' | 'audit' | 'config', { title: string; subtitle: string; code: string }> = {
  error: {
    title: 'Typed Error Taxonomy & Quarantine Separation',
    subtitle: 'Library crates never panic or call unwrap(). Errors carry stable codes, producer context, and recoverability.',
    code: `// crates/strata-core/src/error.rs
#[derive(Debug, Clone, Copy, serde::Serialize)]
pub enum ErrorCode {
    CfgOutOfBounds,   // E-CFG-001
    CfgFileTooLarge,  // E-CFG-002
    IngestReadFailed, // E-ING-001
    IngestBadEncoding,// E-ING-002
    RulePkDuplicate,  // E-RUL-001
    CastTypeFailed,   // E-CST-001
    AuditWriteFailed, // E-AUD-001
}

#[derive(thiserror::Error, Debug)]
pub enum StrataError {
    #[error("[{code:?}] {producer}: {message}")]
    Domain {
        code: ErrorCode,
        producer: &'static str,
        message: String,
        recoverable: bool,
        #[source]
        source: Option<Box<dyn std::error::Error + Send + Sync>>,
    },
    #[error("Job cancelled by user")]
    Cancelled,
}

// Install once in main() so even unexpected panics flush audit logs:
pub fn install_crash_hook(audit: Arc<dyn AuditSink>) {
    let prev = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        audit.log_blocking(Severity::Critical, "PanicHook", &format!("Crash: {info}"));
        let _ = audit.flush();
        prev(info);
    }));
}`,
  },
  audit: {
    title: 'Pluggable FormAudit Trait & Hash-Chained Writer',
    subtitle: 'Any new MDI form plugs into auditing in 1 line. Bounded channels keep UI and 5 GB readers unblocked.',
    code: `// crates/strata-audit/src/lib.rs
pub trait AuditSink: Send + Sync {
    fn emit(&self, event: AuditEvent);
    fn log_blocking(&self, sev: Severity, producer: &str, msg: &str);
    fn flush(&self) -> Result<(), StrataError>;
}

// Zero-fuss pluggable wrapper for every MDI form:
#[derive(Clone)]
pub struct FormAudit {
    sink: Arc<dyn AuditSink>,
    producer: &'static str,
    correlation_id: CorrelationId,
}

impl FormAudit {
    pub fn new(sink: Arc<dyn AuditSink>, producer: &'static str, cid: CorrelationId) -> Self {
        Self { sink, producer, correlation_id: cid }
    }
    pub fn action(&self, msg: impl Into<String>) { /* tags User + timestamp + producer */ }
    pub fn warn(&self, code: ErrorCode, msg: impl Into<String>) { /* PII-masked */ }
    pub fn error(&self, code: ErrorCode, msg: impl Into<String>) { /* writes hash chain */ }
}

// Drop guard guarantees APP_SHUTDOWN is logged cleanly when the app exits:
pub struct LifecycleGuard(pub Arc<dyn AuditSink>);
impl Drop for LifecycleGuard {
    fn drop(&mut self) {
        self.0.log_blocking(Severity::Info, "AppLifecycle", "Application stopping; flushing audit log.");
        let _ = self.0.flush();
    }
}`,
  },
  config: {
    title: 'Immutable Config Snapshot & Hard Memory Pool Enforcement',
    subtitle: 'Every job receives an Arc<RuntimeConfig> snapshot and a DataFusion/Polars MemoryPool capped at max_ram_mb.',
    code: `// crates/strata-engine/src/context.rs
pub struct ExecutionContext {
    pub job_id: JobId,
    /// Frozen copy taken when the job starts — mid-run UI edits never mutate this!
    pub config: Arc<RuntimeConfig>,
    pub audit: FormAudit,
    pub cancel: CancellationToken,
    pub session_ctx: datafusion::prelude::SessionContext,
}

impl ExecutionContext {
    pub fn build(cfg: Arc<RuntimeConfig>, audit: Arc<dyn AuditSink>) -> Result<Self, StrataError> {
        cfg.validate()?; // Rejects invalid paths, 0 RAM, or > 5 GB file limits

        // Enforce exact RAM cap + automatic spill-to-disk in user's spill_dir
        let ram_bytes = cfg.max_ram_mb * 1024 * 1024;
        let runtime = RuntimeEnvBuilder::new()
            .with_memory_limit(ram_bytes, 0.85) // 15% safety headroom for UI/OS
            .with_disk_manager(DiskManagerConfig::new_specified(vec![cfg.spill_dir.clone()]))
            .build_arc()?;

        let session_cfg = SessionConfig::new()
            .with_target_partitions(cfg.worker_threads)
            .with_batch_size(cfg.derive_batch_rows());

        Ok(Self {
            job_id: JobId::new(),
            config: cfg,
            audit: FormAudit::new(audit, "Engine", CorrelationId::new()),
            cancel: CancellationToken::new(),
            session_ctx: SessionContext::new_with_config_rt(session_cfg, runtime),
        })
    }
}`,
  },
};

interface ArchitectureViewProps {
  onExportRustProject?: () => void;
  exportingRust?: boolean;
  exportNote?: string | null;
}

export const ArchitectureView: React.FC<ArchitectureViewProps> = ({
  onExportRustProject,
  exportingRust = false,
  exportNote = null,
}) => {
  const [activeTab, setActiveTab] = useState<'error' | 'audit' | 'config'>('error');
  const [copied, setCopied] = useState(false);

  const snippet = CODE_SNIPPETS[activeTab];

  const handleCopy = () => {
    navigator.clipboard?.writeText(snippet.code);
    setCopied(true);
    setTimeout(() => setCopied(false), 1800);
  };

  return (
    <div className="max-w-6xl mx-auto px-6 py-8 space-y-10">
      {/* Intro */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-2 max-w-3xl">
          <h1 className="text-[28px] font-bold tracking-tight text-slate-900 leading-tight" style={{ textWrap: 'balance' }}>
            Rust Workspace Architecture for a 5 GB Single-Read MDI Workbench
          </h1>
          <p className="text-[15px] text-slate-600 leading-relaxed">
            The cleanest way to guarantee <strong>strong error handling</strong>, <strong>tamper-evident auditing</strong>, and <strong>strict config enforcement</strong> is to isolate them into independent Rust crates underneath the MDI UI so no form can accidentally bypass RAM limits, swallow errors, or forget to log.
          </p>
        </div>
        {onExportRustProject && (
          <div className="space-y-2 shrink-0">
            <button
              type="button"
              disabled={exportingRust}
              onClick={onExportRustProject}
              className="inline-flex items-center gap-2 px-4 py-2.5 bg-[#047857] hover:bg-[#065f46] text-white text-[13px] font-medium rounded-md transition-colors disabled:opacity-50 whitespace-nowrap"
            >
              <FileArchive className="w-4 h-4" />
              {exportingRust ? 'Packaging ZIP...' : 'Export Rust Project (.zip)'}
            </button>
            {exportNote && (
              <div className="text-[11.5px] text-[#065f46] font-medium max-w-[240px]">
                {exportNote}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Single-Read Dataflow Diagram */}
      <section className="space-y-3">
        <h2 className="text-[16px] font-semibold text-[#065f46]">01. Read-Once, Reuse-Everywhere Pipeline</h2>
        <div className="bg-white border border-slate-200 rounded-md p-6 overflow-x-auto">
          <div className="flex items-center gap-3 min-w-[760px] text-[12px]">
            <div className="flex-1 border border-slate-200 rounded-md p-3.5 bg-slate-50">
              <div className="font-semibold text-slate-900">1. Source File (up to 5 GB)</div>
              <div className="text-slate-600 mt-1">Read-only lock + magic-byte sniff + SHA-256 checksum. Multi-drop keeps last file only.</div>
            </div>
            <span className="text-slate-400 font-mono shrink-0">→</span>
            <div className="flex-1 border border-slate-300 rounded-md p-3.5 bg-white">
              <div className="font-semibold text-slate-900">2. Streaming Adapter</div>
              <div className="text-slate-600 mt-1">Reads in bounded chunks derived from <span className="font-mono">max_ram_mb</span>. Reports progress over channel.</div>
            </div>
            <span className="text-slate-400 font-mono shrink-0">→</span>
            <div className="flex-1 border border-[#10B981]/60 rounded-md p-3.5 bg-emerald-50/60">
              <div className="font-semibold text-slate-900">3. SessionCache (Arrow / Parquet)</div>
              <div className="text-slate-700 mt-1">Spilled once into <span className="font-mono">spill_dir</span>. Immutable handle shared across every MDI form.</div>
            </div>
            <span className="text-slate-400 font-mono shrink-0">→</span>
            <div className="flex-1 border border-slate-200 rounded-md p-3.5 bg-slate-50">
              <div className="font-semibold text-slate-900">4. MDI Forms &amp; Outputs</div>
              <div className="text-slate-600 mt-1">Summary, Health, PK Checks, Casts, Templates, Cleaned File, Quarantine &amp; Run Report.</div>
            </div>
          </div>
          <div className="mt-4 pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-3 text-[12px] text-slate-600">
            <span>Cross-cutting guarantees attached to every stage via <span className="font-mono text-slate-900">ExecutionContext</span>:</span>
            <span className="font-mono text-slate-800">Arc&lt;RuntimeConfig&gt; · FormAudit (Hash Chain) · CancellationToken · QuarantineSink</span>
          </div>
        </div>
      </section>

      {/* Workspace Crate Table */}
      <section className="space-y-3">
        <h2 className="text-[16px] font-semibold text-[#065f46]">02. Recommended Cargo Workspace Crates</h2>
        <div className="bg-white border border-slate-200 rounded-md overflow-x-auto">
          <table className="w-full text-left border-collapse text-[13px]">
            <thead>
              <tr className="bg-emerald-50/50 border-b border-emerald-200/80 text-[12px] text-[#065f46]">
                <th className="py-2.5 px-4 font-medium">Crate</th>
                <th className="py-2.5 px-4 font-medium">Responsibility</th>
                <th className="py-2.5 px-4 font-medium">Key Crates / Deps</th>
                <th className="py-2.5 px-4 font-medium">Non-Negotiable Enforced</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {CRATES.map((c) => (
                <tr key={c.name} className="hover:bg-emerald-50/40 align-top">
                  <td className="py-3 px-4 font-mono font-medium text-slate-900 whitespace-nowrap">{c.name}</td>
                  <td className="py-3 px-4 text-slate-700 leading-relaxed max-w-sm">{c.responsibility}</td>
                  <td className="py-3 px-4 font-mono text-[11.5px] text-slate-600 max-w-xs">{c.dependsOn}</td>
                  <td className="py-3 px-4 text-slate-900 font-medium whitespace-nowrap text-[12px]">{c.enforces}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* The 3 Non-Negotiables Deep Dive */}
      <section className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-[16px] font-semibold text-[#065f46]">03. Blueprint Code for the 3 Non-Negotiables</h2>
          <div className="flex items-center gap-1 p-0.5 bg-slate-200/70 rounded-md">
            <button
              type="button"
              onClick={() => setActiveTab('error')}
              className={`px-3 py-1.5 text-[12px] font-medium rounded transition-colors ${
                activeTab === 'error' ? 'bg-white text-[#047857] font-semibold shadow-sm' : 'text-slate-600 hover:text-[#065f46]'
              }`}
            >
              1. Error Handling
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('audit')}
              className={`px-3 py-1.5 text-[12px] font-medium rounded transition-colors ${
                activeTab === 'audit' ? 'bg-white text-[#047857] font-semibold shadow-sm' : 'text-slate-600 hover:text-[#065f46]'
              }`}
            >
              2. Pluggable Auditing
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('config')}
              className={`px-3 py-1.5 text-[12px] font-medium rounded transition-colors ${
                activeTab === 'config' ? 'bg-white text-[#047857] font-semibold shadow-sm' : 'text-slate-600 hover:text-[#065f46]'
              }`}
            >
              3. Config Enforcement
            </button>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-md overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 bg-slate-50 flex items-start justify-between gap-4">
            <div>
              <h3 className="text-[14px] font-semibold text-slate-900">{snippet.title}</h3>
              <p className="text-[12px] text-slate-600 mt-0.5">{snippet.subtitle}</p>
            </div>
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px] font-medium bg-white border border-slate-300 rounded hover:bg-slate-50 text-slate-700 shrink-0"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-700" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
          <pre className="p-4 bg-slate-950 text-slate-100 text-[12px] leading-relaxed font-mono overflow-x-auto">
            <code>{snippet.code}</code>
          </pre>
        </div>
      </section>

      {/* Section 04: Resilience & Governance Extensions */}
      <section className="space-y-3">
        <h2 className="text-[16px] font-semibold text-[#065f46]">04. Production Resilience &amp; Governance Extensions</h2>
        <div className="bg-white border border-slate-200 rounded-md overflow-x-auto">
          <table className="w-full text-left border-collapse text-[13px]">
            <thead>
              <tr className="bg-emerald-50/50 border-b border-emerald-200/80 text-[12px] text-[#065f46]">
                <th className="py-2.5 px-4 font-medium">Capability</th>
                <th className="py-2.5 px-4 font-medium">Rust Crate / Mechanism</th>
                <th className="py-2.5 px-4 font-medium">Guarantee in Desktop Build</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              <tr>
                <td className="py-3 px-4 font-medium text-slate-900 whitespace-nowrap">Resumable Checkpoints</td>
                <td className="py-3 px-4 font-mono text-[11.5px] text-slate-700">&lt;job&gt;.checkpoint (JSON + byte offset)</td>
                <td className="py-3 px-4 text-slate-600">Flushed after every chunk/row-group so interrupted 5 GB runs resume from the last committed offset instead of restarting from byte 0.</td>
              </tr>
              <tr>
                <td className="py-3 px-4 font-medium text-slate-900 whitespace-nowrap">Crash-Safe Atomic Exports</td>
                <td className="py-3 px-4 font-mono text-[11.5px] text-slate-700">tempfile + fsync + std::fs::rename</td>
                <td className="py-3 px-4 text-slate-600">Writes cleaned output to a sibling <span className="font-mono">.tmp</span> file, verifies output SHA-256 and row counts, then atomically swaps into the target path.</td>
              </tr>
              <tr>
                <td className="py-3 px-4 font-medium text-slate-900 whitespace-nowrap">Adaptive Backpressure</td>
                <td className="py-3 px-4 font-mono text-[11.5px] text-slate-700">sysinfo + bounded tokio::mpsc</td>
                <td className="py-3 px-4 text-slate-600">Monitors real host RAM/CPU pressure and dynamically widens worker yield delays to keep the desktop responsive during multi-GB ingest.</td>
              </tr>
              <tr>
                <td className="py-3 px-4 font-medium text-slate-900 whitespace-nowrap">Sandboxed Rule Plugins</td>
                <td className="py-3 px-4 font-mono text-[11.5px] text-slate-700">rhai (or wasmtime)</td>
                <td className="py-3 px-4 text-slate-600">Evaluates conditional and cross-column business rules safely without arbitrary OS access or <span className="font-mono">eval()</span> exposure.</td>
              </tr>
              <tr>
                <td className="py-3 px-4 font-medium text-slate-900 whitespace-nowrap">Signed Audit Bundles</td>
                <td className="py-3 px-4 font-mono text-[11.5px] text-slate-700">zip + ed25519-dalek + sha2</td>
                <td className="py-3 px-4 text-slate-600">Packages source/output hashes, config snapshot, template version, lossy approval sign-offs, and hash-chained audit logs into a single verifiable <span className="font-mono">.zip</span>.</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
};
