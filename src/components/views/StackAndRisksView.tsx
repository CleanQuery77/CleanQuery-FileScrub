import React from 'react';

const EXTRA_CONFIG_SUGGESTIONS = [
  {
    key: 'spill_dir + min_free_disk_gb',
    desc: 'Where temporary Arrow/Parquet caches spill when RAM fills. Refuse to start a 5 GB job if free disk space is below 2.5x file size.',
  },
  {
    key: 'quarantine_dir + max_error_threshold',
    desc: 'Dedicated folder for rejected/malformed rows so bad data is never silently dropped, plus a circuit-breaker cap (e.g. halt after 5,000 bad rows).',
  },
  {
    key: 'worker_threads + io_priority',
    desc: 'Cap CPU cores (e.g. total_cores - 2) so the user’s laptop stays responsive while processing 5 GB in the background.',
  },
  {
    key: 'audit_rotation_mb + retention_days',
    desc: 'Automatic log file rotation and retention so audit folders never fill the disk over months of daily use.',
  },
  {
    key: 'audit_mask_pii',
    desc: 'Auto-redacts emails, tax IDs, phone numbers, and card-like digits before anything hits disk logs or crash reports.',
  },
  {
    key: 'read_only_source',
    desc: 'Hard OS-level guard preventing the engine from ever opening source files with write permissions.',
  },
  {
    key: 'default_encoding + sample_preview_rows',
    desc: 'Controls whether chardetng auto-detects encoding or enforces strict UTF-8, and limits UI table previews to protect GPU/DOM memory.',
  },
  {
    key: 'checkpoint_interval_rows',
    desc: 'Persist byte offset and row progress every N rows so a power cut or crash lets the user resume a 5 GB run instead of starting over.',
  },
];

const PRACTICAL_SUGGESTIONS = [
  {
    title: '01. Schema Drift Detection Against Templates',
    detail: 'When a user applies a saved Rule Template next month, immediately diff expected vs actual columns (missing, renamed, new, or type-shifted) before running checks.',
  },
  {
    title: '02. Fast Dry-Run / Sample Mode Before Full 5 GB Execution',
    detail: 'Let users test rules and casts against the first 10,000 rows (or stratified 1% sample) in under a second before committing to a full 5 GB pass.',
  },
  {
    title: '03. Quarantine Dead-Letter Output',
    detail: 'Never force a binary "drop bad rows" or "abort" choice. Export two clean artifacts: file_cleaned.parquet + file_quarantine.csv (with source row number and exact error code).',
  },
  {
    title: '04. Tamper-Evident Audit Hash Chaining',
    detail: 'Include a rolling SHA-256 hash linking each log entry to the previous one. Regulated teams can prove audit logs were not edited after the fact.',
  },
  {
    title: '05. Deterministic Lineage Manifest (.manifest.json)',
    detail: 'Write a small sidecar JSON next to every exported file containing input SHA-256, output SHA-256, template version, config snapshot, row counts, and timestamp.',
  },
  {
    title: '06. Automatic Encoding & Delimiter Probing',
    detail: 'Use chardetng + BOM stripping before parsing text files. Silently misreading Windows-1252 or UTF-16LE is the most common real-world CSV failure.',
  },
  {
    title: '07. Background Task Cancellation & Cooperative Pause',
    detail: 'Wire a tokio_util::CancellationToken into every chunk loop so clicking Cancel or Pause halts disk/CPU work cleanly within milliseconds and flushes audit state.',
  },
  {
    title: '08. Rule Template Versioning & Team Sharing',
    detail: 'Store templates as plain human-readable JSON with schema_version, author, and updated_at so teams can check them into Git and review changes in PRs.',
  },
  {
    title: '09. Pre-Flight System Resource Check',
    detail: 'Before starting any large file run, compare config RAM cap vs actual OS available memory (via sysinfo crate) and disk space at spill_dir and audit_dir.',
  },
  {
    title: '10. Separate Human-Readable & Machine-Readable Logs',
    detail: 'Write compact plain-text .log for human review and .ndjson for SIEM / Splunk / SQL inspection from the exact same pluggable AuditSink trait.',
  },
];

export const StackAndRisksView: React.FC = () => {
  return (
    <div className="max-w-6xl mx-auto px-6 py-8 space-y-10">
      <div className="space-y-2 max-w-3xl">
        <h1 className="text-[28px] font-bold tracking-tight text-slate-900 leading-tight" style={{ textWrap: 'balance' }}>
          Desktop MDI Options, Extra Config &amp; Practical Recommendations
        </h1>
        <p className="text-[15px] text-slate-600 leading-relaxed">
          Concrete trade-offs for choosing your Rust desktop MDI framework, plus high-value config settings and product capabilities to lock in before writing the first crate.
        </p>
      </div>

      {/* Desktop MDI Framework Comparison */}
      <section className="space-y-3">
        <h2 className="text-[16px] font-semibold text-[#065f46]">01. Choosing the Rust MDI Desktop Shell</h2>
        <div className="bg-white border border-slate-200 rounded-md overflow-x-auto">
          <table className="w-full text-left border-collapse text-[13px]">
            <thead>
              <tr className="bg-emerald-50/50 border-b border-emerald-200/80 text-[12px] text-[#065f46]">
                <th className="py-2.5 px-4 font-medium">Option</th>
                <th className="py-2.5 px-4 font-medium">MDI Ergonomics</th>
                <th className="py-2.5 px-4 font-medium">Memory Footprint</th>
                <th className="py-2.5 px-4 font-medium">Data Grid Speed</th>
                <th className="py-2.5 px-4 font-medium">Verdict</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              <tr className="align-top bg-emerald-50/40">
                <td className="py-3 px-4 font-semibold text-slate-900 whitespace-nowrap">
                  Tauri 2 + Rust + React/TS
                </td>
                <td className="py-3 px-4 text-slate-700">Excellent — full draggable/resizable MDI windows, rich rule editors, easy report printing/HTML export.</td>
                <td className="py-3 px-4 text-slate-700 font-mono text-[12px]">Medium (~80–160 MB UI + Rust core)</td>
                <td className="py-3 px-4 text-slate-700">Very good with virtualized rows; heavy compute stays 100% in Rust.</td>
                <td className="py-3 px-4 text-emerald-700 font-medium">Recommended for business UI + rapid iteration</td>
              </tr>
              <tr className="align-top">
                <td className="py-3 px-4 font-semibold text-slate-900 whitespace-nowrap">
                  eframe / egui (Pure Rust)
                </td>
                <td className="py-3 px-4 text-slate-700">Native floating windows (`egui::Window`) and docking crates (`egui_dock`). True single binary.</td>
                <td className="py-3 px-4 text-slate-700 font-mono text-[12px]">Very Low (~25–50 MB)</td>
                <td className="py-3 px-4 text-slate-700">Instant zero-IPC rendering of massive tables.</td>
                <td className="py-3 px-4 text-slate-700 font-medium">Best for 100% pure Rust, lean binary</td>
              </tr>
              <tr className="align-top">
                <td className="py-3 px-4 font-semibold text-slate-900 whitespace-nowrap">
                  Iced (Pure Rust)
                </td>
                <td className="py-3 px-4 text-slate-700">Clean Elm architecture, but MDI windowing/docking requires significantly more custom code.</td>
                <td className="py-3 px-4 text-slate-700 font-mono text-[12px]">Low (~30–60 MB)</td>
                <td className="py-3 px-4 text-slate-700">Good, though mature data-grid widgets are still evolving.</td>
                <td className="py-3 px-4 text-slate-500">Better for fixed-pane tools than MDI</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>

      {/* Extra Config Suggestions */}
      <section className="space-y-3">
        <h2 className="text-[16px] font-semibold text-[#065f46]">02. Recommended Config Keys Beyond RAM &amp; Audit Path</h2>
        <div className="bg-white border border-slate-200 rounded-md divide-y divide-slate-100">
          {EXTRA_CONFIG_SUGGESTIONS.map((item) => (
            <div key={item.key} className="p-4 grid grid-cols-1 md:grid-cols-12 gap-2 md:gap-4 items-baseline">
              <div className="md:col-span-4 font-mono text-[12.5px] font-medium text-slate-900">{item.key}</div>
              <div className="md:col-span-8 text-[13px] text-slate-600 leading-relaxed">{item.desc}</div>
            </div>
          ))}
        </div>
      </section>

      {/* 10 Practical Suggestions */}
      <section className="space-y-3">
        <h2 className="text-[16px] font-semibold text-[#065f46]">03. Practical Product Suggestions You Should Include</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-6 bg-white border border-slate-200 rounded-md p-6">
          {PRACTICAL_SUGGESTIONS.map((s) => (
            <div key={s.title} className="space-y-1">
              <h3 className="text-[14px] font-semibold text-slate-900">{s.title}</h3>
              <p className="text-[13px] text-slate-600 leading-relaxed">{s.detail}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Suggested Build Order */}
      <section className="space-y-3">
        <h2 className="text-[16px] font-semibold text-[#065f46]">04. Recommended Phase-by-Phase Build Order</h2>
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4 text-[13px]">
          {[
            { phase: 'Phase 1', title: 'Core Guardrails', desc: 'Build strata-core, strata-config, and strata-audit first. Verify crash hooks, rotation, and config bounds with unit tests.' },
            { phase: 'Phase 2', title: 'CSV / Parquet Spine', desc: 'Stream CSV, JSONL, and Parquet into a single Arrow/Parquet SessionCache bounded by MemoryPool + SpillManager.' },
            { phase: 'Phase 3', title: 'MDI Forms & Rules', desc: 'Ship Summary, Health, PK Checks, Type Casting, Quarantine Export, Templates, and Overall Report on the shared cache.' },
            { phase: 'Phase 4', title: 'Extended Formats', desc: 'Add XML (quick-xml), Avro, ORC, Excel (spool to Parquet), Delta Lake, and Iceberg snapshot pinning.' },
          ].map((p) => (
            <div key={p.phase} className="bg-white border border-slate-200 rounded-md p-4 space-y-1.5">
              <div className="text-[11px] font-mono text-[#047857] font-medium">{p.phase}</div>
              <div className="font-semibold text-slate-900">{p.title}</div>
              <p className="text-[12.5px] text-slate-600 leading-relaxed">{p.desc}</p>
            </div>
          ))}
        </div>
      </section>

      {/* Next-Level Ideas */}
      <section className="space-y-3">
        <h2 className="text-[16px] font-semibold text-[#065f46]">05. Next-Level Ideas That Make the Product Stand Out</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-x-8 gap-y-5 bg-white border border-slate-200 rounded-md p-6">
          {[
            {
              title: 'Lossy-Conversion Audit Ledger',
              detail: 'Whenever a user approves Float → Int or Timestamp → Date, record the rounding rule, affected cell count, and top sample before/after diffs directly inside the Run Report and manifest sidecar.',
            },
            {
              title: 'Cross-File Golden Baseline Diff',
              detail: 'Compare this month’s 5 GB drop against last month’s saved summary (row count delta, null-rate spikes, min/max drift, new/dropped headers) to catch upstream ETL breaks immediately.',
            },
            {
              title: 'Cross-Column Expression Checks',
              detail: 'Go beyond single-column checks with simple expressions such as ship_date >= order_date, net_amount <= gross_amount, or conditional required fields (if status == refunded then refund_date NOT NULL).',
            },
            {
              title: 'Read-Only SQL Scratchpad on Cached File',
              detail: 'Because your Rust engine already caches the file in Arrow/DataFusion once, offering a read-only SQL window lets power users investigate anomalies in milliseconds without reloading.',
            },
            {
              title: 'Smart Fuzzy Header Mapping for Templates',
              detail: 'When applying a template where vendor column names shifted slightly (cust_id vs CustomerID), propose auto-mappings with user confirmation instead of rejecting the template.',
            },
            {
              title: 'Headless CLI & Watch-Folder Automation',
              detail: 'Ship a companion CLI using the exact same Rust core (cleanquery-filescrub run --file drop.parquet --template orders.json --config cleanquery-filescrub.toml) for scheduled nightly runs with identical audit logs.',
            },
            {
              title: 'Format-Preserving PII Masking Export',
              detail: 'Add a one-click "Export Masked Copy" mode that deterministically hashes emails, names, and IDs so production datasets can be safely shared with QA and developers.',
            },
            {
              title: 'Rule Undo / Snapshot History Stack',
              detail: 'Keep an in-memory history of cast and validation rule changes linked to correlation IDs so analysts can compare or revert rules cleanly before running a 5 GB export.',
            },
          ].map((idea) => (
            <div key={idea.title} className="space-y-1">
              <h3 className="text-[14px] font-semibold text-slate-900">{idea.title}</h3>
              <p className="text-[13px] text-slate-600 leading-relaxed">{idea.detail}</p>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
};
