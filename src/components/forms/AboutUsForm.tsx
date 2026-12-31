import React, { useState } from 'react';
import { ShieldCheck, Layers, FileSpreadsheet, HelpCircle, Search } from 'lucide-react';
import { FORMAT_SPECS } from '../../engine/formats';

const BANNER_URL = '/assets/aistudio/CleanQueryBanner_logo_left_-no-metadata_69a080be.jpg';
const HERO_URL = '/assets/aistudio/image_8c1f3dbe-no-metadata_ff3e983f.jpg';
const LOGO_URL = '/assets/aistudio/Logo_Square_-_Cropped-no-metadata_91eea6a4.jpg';

const PLAIN_ENGLISH_FORMAT_DESC: Record<string, string> = {
  parquet:
    'A compressed, column-oriented binary file used by modern analytics tools (Spark, Snowflake, DuckDB, Polars). Reads only needed columns, making it the fastest format for multi-gigabyte datasets.',
  csv:
    'Plain-text table where rows are separated by newlines and columns by commas (or tabs/pipes). Universally supported by spreadsheets, databases, and scripts, though quotes and encodings need validation.',
  json:
    'Structured text using key-value objects. JSON stores one giant list/object; JSONL (Newline-Delimited JSON / NDJSON) stores one JSON record per line so huge files can stream safely without overloading RAM.',
  xlsx:
    'Microsoft Excel workbook stored as a ZIP archive of XML sheets. Best for human-readable reports up to 1,048,576 rows per sheet; CleanQuery auto-splits larger exports across Data_1, Data_2, ... tabs.',
  delta:
    'A directory-based data lakehouse table built on Parquet files plus a _delta_log transaction folder. Gives ACID transactions, version history, and reliable reads across concurrent pipelines.',
  iceberg:
    'An open lakehouse table format built on Parquet with metadata manifests and snapshot tracking. Supports schema evolution, hidden partitioning, and time-travel queries without vendor lock-in.',
  avro:
    'A compact, row-oriented binary file with its schema embedded in the header. Popular for Kafka, event streams, and data interchange where every record shares a strict contract.',
  orc:
    'Optimized Row Columnar format developed for Hadoop/Hive/Spark. Stores data in compressed stripes with built-in indexes for fast scans on wide analytical tables.',
  xml:
    'Tag-based hierarchical text format commonly used in banking, healthcare, SOAP APIs, and ERP feeds. Parsed via event streaming to avoid loading large DOM trees into memory.',
  arrow:
    'Apache Arrow IPC / Feather is an ultra-fast, zero-copy columnar binary format designed for instant disk caching and sharing tables between Python, R, Rust, and analytics engines.',
  compressed:
    'Standard Gzip (.gz), Zstd (.zst), Bzip2 (.bz2), or Zip archives wrapping flat files. Stream-decompressed on the fly to save disk space without extracting massive temp copies.',
  fixed_width:
    'Legacy mainframe/banking flat file (.dat, .txt, .fwf) where columns have no delimiter—each field sits at exact character/byte positions defined in a schema template.',
  sqlite:
    'A self-contained single-file relational SQL database. Ideal for handing off clean, typed, queryable datasets to analysts or desktop tools with zero server setup.',
};

const ARCH_LAYERS = [
  {
    name: '1. Input Sources',
    crate: 'Local Disk / Network Read-Only',
    summary: 'Opens CSV, Parquet, JSON/JSONL, Excel, XML, Avro, ORC, Arrow/Feather, Delta Lake, Iceberg, FWF, Compressed Streams, and SQLite strictly read-only so source files are never altered.',
  },
  {
    name: '2. Ingestion & Profiling Engine',
    crate: 'cleanquery-formats',
    summary: 'Sniffs magic bytes, verifies file integrity (encoding, BOM, truncation, footer), computes SHA-256 fingerprint, and streams rows in bounded chunks obeying your configured RAM cap.',
  },
  {
    name: '3. Governance & Template Layer',
    crate: 'cleanquery-config',
    summary: 'Loads and validates cleanquery-filescrub.toml (RAM cap, threads, yield, audit dir, templates dir, spill dir, quarantine dir, UI font/button scale) and freezes an immutable snapshot per run.',
  },
  {
    name: '4. Validation, PK & Casting Engine',
    crate: 'cleanquery-rules',
    summary: 'Applies versioned JSON rule templates: composite PK uniqueness & dedup policies, custom regex/range/enum/lookup checks, column renames, whitespace cleanup, typed blank-row defaults, and lossy-safe casting with explicit approval reasons.',
  },
  {
    name: '5. Streaming Atomic Export & Engine',
    crate: 'cleanquery-engine',
    summary: 'Writes clean outputs via buffered temp file + fsync + atomic rename, computes output SHA-256 on the fly, auto-splits Excel >1,048,575 rows across tabs, and emits quarantine CSV + manifest sidecar.',
  },
  {
    name: '6. Audit Hash-Chain & MDI Shell',
    crate: 'cleanquery-audit · cleanquery-desktop',
    summary: 'Records every user action, config change, error, and run result into an append-only SHA-256 hash-chained log with PII masking. Hosted inside a pure-Rust native MDI shell (eframe/egui) with zero WebView/Node runtime.',
  },
];

const SCREEN_HELP_ITEMS = [
  {
    menu: 'File',
    screen: 'Ingest & Queue',
    what: 'The starting hub for loading a single dataset into CleanQuery-FileScrub.',
    usedFor: 'Select a Rule Template option (Use Existing, Create New Template, or No Template), pick or generate a dataset, monitor smooth chunked ingestion progress with SHA-256 verification, and review sequential batch logs.',
    tips: 'Always pick a Rule Template mode first—it unlocks file selection and ensures column renames, defaults, and casts are automatically saved for reuse.',
  },
  {
    menu: 'File',
    screen: 'File Health Check',
    what: 'Automated pre-flight diagnostic checklist for the loaded file.',
    usedFor: 'Detects encoding issues, BOM markers, mixed line endings, ragged rows, duplicate headers, binary NUL bytes, and suspected PII columns (email, phone, SSN/tax ID, card numbers) before you spend time cleaning.',
    tips: 'Resolve any FAIL items (like ragged rows or duplicate column names) before finalizing downstream exports.',
  },
  {
    menu: 'File',
    screen: 'File Summary & Column Profile',
    what: 'Statistical overview and sample preview of every column in the dataset.',
    usedFor: 'Shows inferred data types, null/empty counts, distinct value counts, min/max lengths, numeric min/max/avg ranges, whitespace issues, and PII warnings alongside sample rows.',
    tips: 'Use this screen to spot unexpected nulls or text inside numeric/date columns before configuring casting rules.',
  },
  {
    menu: 'Validation',
    screen: 'Primary Key & Custom Checks',
    what: 'Data integrity and business-rule validation workbench.',
    usedFor: 'Configure composite Primary Key columns, choose a deduplication policy (Keep First, Keep Last, Quarantine All Dups), and build reusable custom rules (Not Null, Regex, Min/Max, Enum, Length, Conditional, Compare, Lookup).',
    tips: 'PK columns and custom rules save straight into your active template so next week’s file runs the exact same checks.',
  },
  {
    menu: 'Validation',
    screen: 'Schema & Type Casting',
    what: 'Per-column schema standardization, renaming, default filling, and type conversion studio.',
    usedFor: 'Rename columns (auto-synced to templates & exports), convert types safely (with explicit consent & reason for lossy casts), strip currency/commas, trim or collapse extra spaces, fill blank rows with strictly validated type-appropriate defaults (integers, decimals, date-only in your preferred format, booleans, etc.), preview live changes, and execute chunked casting with real-time %, batch, and ETA tracking.',
    tips: 'Click "Apply Rules to Data" to pre-compute and cache the transformed buffer so Export stays fast and responsive even on large files.',
  },
  {
    menu: 'Output',
    screen: 'Export Cleaned File',
    what: 'Streaming exporter for clean data, quarantine dead-letters, and masked QA samples.',
    usedFor: 'Choose any output format (CSV, JSON, JSONL, Excel .xlsx, XML, FWF, Gzip, plus Parquet/Delta/Iceberg/Avro/ORC/Feather/Zstd/SQLite in the Rust desktop/CLI), run a quick dry-run estimate, apply renamed headers automatically, monitor high-contrast streaming progress, and download the atomic SHA-256 verified output plus manifest and audit bundle.',
    tips: 'Large Excel exports automatically split across multiple worksheets (Data_1, Data_2, ...) so you never hit Excel’s 1,048,576-row limit.',
  },
  {
    menu: 'Output',
    screen: 'Overall Run Report',
    what: 'Executive summary and compliance scorecard for the active pipeline run.',
    usedFor: 'Aggregates file metadata, input/output SHA-256 hashes, health check outcomes, PK duplicate counts, custom rule pass/fail stats, lossy conversion approvals, and export artifacts into a printable/exportable Markdown/JSON report.',
    tips: 'Attach this report alongside exported datasets to give auditors or downstream teams full data lineage proof.',
  },
  {
    menu: 'Governance',
    screen: 'Audit Log Viewer',
    what: 'Tamper-evident chronological activity and security log.',
    usedFor: 'Displays every action, warning, error, and config update with correlation IDs, severity filters, PII masking, and rolling SHA-256 hash-chain verification to prove the log has not been altered.',
    tips: 'Run chain verification after any critical production batch or before archiving audit logs.',
  },
  {
    menu: 'Governance',
    screen: 'Engine Config',
    what: 'Central runtime configuration editor backed by cleanquery-filescrub.toml.',
    usedFor: 'Control RAM cap, max file size, worker threads, yield throttle, Templates Directory, Audit Log Directory, Spill-to-Disk Directory, Quarantine Directory, audit format/rotation/retention, strict mode, PII masking, read-only source lock, and UI font/button scaling.',
    tips: 'Keep your Templates Directory pointed at a shared/backed-up folder so your team can reuse validated rule templates consistently.',
  },
  {
    menu: 'About',
    screen: 'About CleanQuery-FileScrub & About Us',
    what: 'Product version, core capability summary, and engineering mission.',
    usedFor: 'Quickly verify app version, branding, pure-Rust native runtime details, and governance guarantees.',
    tips: 'Check the About menu anytime for Architecture diagrams, Supported File Types, and this Screen Help Guide.',
  },
];

export const AboutAppForm: React.FC = () => (
  <div className="max-w-4xl space-y-6 text-slate-800">
    <div className="rounded-md overflow-hidden border-2 border-[#10B981] shadow-sm bg-[#06281f]">
      <img
        src={BANNER_URL}
        alt="CleanQuery-FileScrub Banner"
        className="w-full h-40 object-cover object-left"
      />
    </div>

    <div className="flex flex-wrap items-center gap-5">
      <div className="w-24 h-24 rounded-md bg-white border-2 border-[#047857] p-2 shrink-0 flex items-center justify-center shadow-sm">
        <img src={LOGO_URL} alt="CleanQuery Logo" className="w-full h-full object-contain" />
      </div>
      <div className="space-y-1.5 min-w-0">
        <h3 className="text-[24px] font-bold text-[#047857] tracking-tight leading-tight">
          CleanQuery-FileScrub
        </h3>
        <p className="font-semibold text-slate-800">
          Version 0.1.0 · Pure Rust Native Windows MDI Workbench
        </p>
        <p className="text-slate-600">
          Built with <span className="font-mono">eframe / egui / rfd</span> — zero Node.js, WebView, or JavaScript runtime required.
        </p>
        <div className="inline-flex items-center gap-2 font-medium text-[#065f46] pt-1">
          <ShieldCheck className="w-4 h-4 text-[#10B981]" />
          <span>Config-Governed · Tamper-Evident SHA-256 Hash-Chain Audited</span>
        </div>
      </div>
    </div>

    <div className="rounded-md bg-emerald-50/70 border border-[#10B981]/60 p-5 space-y-2.5">
      <h4 className="font-bold text-[#065f46] text-[1.1em]">Core Capabilities</h4>
      <ul className="space-y-1.5 text-slate-700 list-disc pl-5">
        <li>Single-file read &amp; profiling with magic-byte sniffing and SHA-256 fingerprinting.</li>
        <li>Composite Primary Key checks, deduplication policies, and custom validation rules.</li>
        <li>Column renaming, typed blank-row defaults, and lossy-safe type casting with explicit approval reasons.</li>
        <li>Atomic temp-file + fsync + rename exports with manifest sidecars, auto-split Excel tabs, and quarantine CSV.</li>
        <li>Tamper-evident append-only audit logs with rolling SHA-256 hash-chain verification.</li>
      </ul>
    </div>
  </div>
);

export const AboutUsForm: React.FC = () => (
  <div className="max-w-4xl space-y-6 text-slate-800">
    <div className="rounded-md overflow-hidden border-2 border-[#10B981] shadow-sm bg-[#06281f]">
      <img src={HERO_URL} alt="CleanQuery-FileScrub Hero" className="w-full h-44 object-cover" />
    </div>

    <div className="flex flex-wrap items-center gap-5">
      <div className="w-24 h-24 rounded-md bg-white border-2 border-[#047857] p-2 shrink-0 flex items-center justify-center shadow-sm">
        <img src={LOGO_URL} alt="CleanQuery Logo" className="w-full h-full object-contain" />
      </div>
      <div className="space-y-1.5 min-w-0">
        <h3 className="text-[24px] font-bold text-[#047857] tracking-tight leading-tight">
          About Us
        </h3>
        <p className="font-semibold text-slate-800">CleanQuery-FileScrub Engineering Team</p>
        <p className="text-slate-600">
          Reliable, auditable, local-first data quality tooling built for Windows enterprises.
        </p>
      </div>
    </div>

    <div className="rounded-md bg-emerald-50/70 border border-[#10B981]/60 p-5 space-y-2">
      <h4 className="font-bold text-[#065f46] text-[1.1em]">Our Mission</h4>
      <p className="text-slate-700 leading-relaxed">
        CleanQuery-FileScrub empowers analysts and data engineers to inspect, validate, standardize,
        and export critical datasets locally — with full schema governance, explicit lossy-cast
        approvals, and verifiable SHA-256 audit trails.
      </p>
    </div>
  </div>
);

export const AboutArchitectureForm: React.FC = () => (
  <div className="max-w-5xl space-y-6 text-slate-800">
    <div className="flex items-start gap-3">
      <div className="p-2.5 rounded-md bg-emerald-50 border border-[#10B981]/60 text-[#047857] shrink-0">
        <Layers className="w-6 h-6" />
      </div>
      <div>
        <h3 className="text-[22px] font-bold text-[#047857] leading-tight">Product Architecture</h3>
        <p className="text-[13px] text-slate-600 mt-1">
          CleanQuery-FileScrub is organized into a modular 7-crate pure-Rust workspace (mirrored directly in this interactive workbench). Every layer obeys strict RAM budgets, read-only source locking, and tamper-evident SHA-256 auditing.
        </p>
      </div>
    </div>

    {/* Visual SVG Pipeline & Architecture Diagram */}
    <div className="rounded-md border border-[#10B981]/60 bg-white p-4 shadow-sm overflow-x-auto">
      <div className="text-[12px] font-semibold text-[#065f46] mb-3">
        End-to-End Streaming Data &amp; Governance Flow
      </div>
      <svg viewBox="0 0 920 290" className="w-full min-w-[740px] h-auto" role="img" aria-label="CleanQuery-FileScrub Architecture Diagram">
        <defs>
          <marker id="cq-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
            <path d="M 0 1 L 10 5 L 0 9 z" fill="#047857" />
          </marker>
        </defs>

        {/* Governance Banner Top */}
        <rect x="20" y="14" width="880" height="48" rx="6" fill="#ecfdf5" stroke="#059669" strokeWidth="1.5" />
        <text x="460" y="35" textAnchor="middle" fontSize="13" fontWeight="700" fill="#065f46">
          Configuration &amp; Template Governance (cleanquery-config · cleanquery-filescrub.toml)
        </text>
        <text x="460" y="52" textAnchor="middle" fontSize="11" fill="#334155">
          RAM Cap · Worker Threads · Yield ms · Templates Dir · Spill Dir · Quarantine Dir · Audit Dir · Read-Only Source Lock · Strict Mode
        </text>

        {/* Vertical control arrows */}
        <line x1="255" y1="62" x2="255" y2="96" stroke="#059669" strokeWidth="1.5" strokeDasharray="4 3" markerEnd="url(#cq-arrow)" />
        <line x1="460" y1="62" x2="460" y2="96" stroke="#059669" strokeWidth="1.5" strokeDasharray="4 3" markerEnd="url(#cq-arrow)" />
        <line x1="665" y1="62" x2="665" y2="96" stroke="#059669" strokeWidth="1.5" strokeDasharray="4 3" markerEnd="url(#cq-arrow)" />

        {/* Stage Boxes */}
        <rect x="20" y="98" width="145" height="94" rx="6" fill="#ffffff" stroke="#047857" strokeWidth="1.8" />
        <text x="92" y="122" textAnchor="middle" fontSize="12" fontWeight="700" fill="#047857">1. Input File</text>
        <text x="92" y="140" textAnchor="middle" fontSize="10.5" fill="#334155">CSV, Parquet, JSONL,</text>
        <text x="92" y="155" textAnchor="middle" fontSize="10.5" fill="#334155">Excel, XML, Avro, ORC,</text>
        <text x="92" y="170" textAnchor="middle" fontSize="10.5" fill="#334155">Delta, Iceberg, SQLite</text>

        <line x1="165" y1="145" x2="188" y2="145" stroke="#047857" strokeWidth="2" markerEnd="url(#cq-arrow)" />

        <rect x="190" y="98" width="155" height="94" rx="6" fill="#047857" stroke="#065f46" strokeWidth="1.8" />
        <text x="267" y="122" textAnchor="middle" fontSize="12" fontWeight="700" fill="#ffffff">2. Ingest &amp; Profile</text>
        <text x="267" y="140" textAnchor="middle" fontSize="10.5" fill="#d1fae5">cleanquery-formats</text>
        <text x="267" y="156" textAnchor="middle" fontSize="10.5" fill="#ecfdf5">Magic-Byte Sniffing</text>
        <text x="267" y="171" textAnchor="middle" fontSize="10.5" fill="#ecfdf5">Chunked Read + SHA-256</text>

        <line x1="345" y1="145" x2="368" y2="145" stroke="#047857" strokeWidth="2" markerEnd="url(#cq-arrow)" />

        <rect x="370" y="98" width="180" height="94" rx="6" fill="#047857" stroke="#065f46" strokeWidth="1.8" />
        <text x="460" y="122" textAnchor="middle" fontSize="12" fontWeight="700" fill="#ffffff">3. Validate &amp; Cast</text>
        <text x="460" y="140" textAnchor="middle" fontSize="10.5" fill="#d1fae5">cleanquery-rules</text>
        <text x="460" y="156" textAnchor="middle" fontSize="10.5" fill="#ecfdf5">PK Checks · Custom Rules</text>
        <text x="460" y="171" textAnchor="middle" fontSize="10.5" fill="#ecfdf5">Rename · Defaults · Casting</text>

        <line x1="550" y1="145" x2="573" y2="145" stroke="#047857" strokeWidth="2" markerEnd="url(#cq-arrow)" />

        <rect x="575" y="98" width="160" height="94" rx="6" fill="#047857" stroke="#065f46" strokeWidth="1.8" />
        <text x="655" y="122" textAnchor="middle" fontSize="12" fontWeight="700" fill="#ffffff">4. Atomic Export</text>
        <text x="655" y="140" textAnchor="middle" fontSize="10.5" fill="#d1fae5">cleanquery-engine</text>
        <text x="655" y="156" textAnchor="middle" fontSize="10.5" fill="#ecfdf5">.tmp + fsync + rename</text>
        <text x="655" y="171" textAnchor="middle" fontSize="10.5" fill="#ecfdf5">Streaming + Output SHA-256</text>

        <line x1="735" y1="145" x2="758" y2="145" stroke="#047857" strokeWidth="2" markerEnd="url(#cq-arrow)" />

        <rect x="760" y="98" width="140" height="94" rx="6" fill="#ffffff" stroke="#047857" strokeWidth="1.8" />
        <text x="830" y="122" textAnchor="middle" fontSize="12" fontWeight="700" fill="#047857">5. Deliverables</text>
        <text x="830" y="140" textAnchor="middle" fontSize="10.5" fill="#334155">Cleaned File (Any Fmt)</text>
        <text x="830" y="155" textAnchor="middle" fontSize="10.5" fill="#334155">Quarantine CSV</text>
        <text x="830" y="170" textAnchor="middle" fontSize="10.5" fill="#334155">Manifest + Report MD</text>

        {/* Downward Audit arrows */}
        <line x1="267" y1="192" x2="267" y2="222" stroke="#059669" strokeWidth="1.5" strokeDasharray="4 3" markerEnd="url(#cq-arrow)" />
        <line x1="460" y1="192" x2="460" y2="222" stroke="#059669" strokeWidth="1.5" strokeDasharray="4 3" markerEnd="url(#cq-arrow)" />
        <line x1="655" y1="192" x2="655" y2="222" stroke="#059669" strokeWidth="1.5" strokeDasharray="4 3" markerEnd="url(#cq-arrow)" />

        {/* Audit Bar Bottom */}
        <rect x="20" y="224" width="880" height="50" rx="6" fill="#0f172a" stroke="#047857" strokeWidth="1.5" />
        <text x="460" y="246" textAnchor="middle" fontSize="13" fontWeight="700" fill="#ffffff">
          Tamper-Evident Audit Sink &amp; Pure-Rust MDI Shell (cleanquery-audit · cleanquery-core · cleanquery-desktop)
        </text>
        <text x="460" y="263" textAnchor="middle" fontSize="11" fill="#a7f3d0">
          Append-Only NDJSON / .log · Rolling SHA-256 Hash-Chain · PII Masking · Panic Crash Hook · Correlation IDs · Zero Node/WebView Runtime
        </text>
      </svg>
    </div>

    {/* Layer Breakdown Cards */}
    <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
      {ARCH_LAYERS.map((layer) => (
        <div key={layer.name} className="rounded-md border border-slate-200 bg-white p-4 space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="font-bold text-[#065f46] text-[14px]">{layer.name}</h4>
            <span className="font-mono text-[11px] px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[#047857]">
              {layer.crate}
            </span>
          </div>
          <p className="text-[12.5px] text-slate-700 leading-relaxed">{layer.summary}</p>
        </div>
      ))}
    </div>

    <div className="rounded-md bg-emerald-50/70 border border-[#10B981]/60 p-4 space-y-1.5 text-[12.5px] text-slate-700">
      <div className="font-bold text-[#065f46]">Key Engineering Guarantees</div>
      <ul className="list-disc pl-5 space-y-1">
        <li><strong>Non-Destructive Source Handling:</strong> Source datasets are opened read-only and never overwritten.</li>
        <li><strong>Cached Transform Reuse:</strong> Schema casting runs once in a chunked background thread and caches the clean result by rule signature so Export never hangs on large files.</li>
        <li><strong>Atomic Delivery:</strong> Every exported file writes to a temporary file, flushes via fsync, and renames atomically—preventing half-written deliverables on failure or cancellation.</li>
        <li><strong>Shared Core:</strong> Both the native Windows MDI desktop app (<span className="font-mono">cleanquery-desktop</span>) and headless automation CLI (<span className="font-mono">cleanquery-cli</span>) share the exact same core crates.</li>
      </ul>
    </div>
  </div>
);

export const AboutFileTypesForm: React.FC = () => {
  const [query, setQuery] = useState('');
  const [cat, setCat] = useState<string>('All');
  const categories = ['All', 'Columnar', 'Row / Text', 'Spreadsheet', 'Lakehouse Table', 'Embedded DB'];

  const filtered = FORMAT_SPECS.filter((f) => {
    const matchesCat = cat === 'All' || f.category === cat;
    const q = query.trim().toLowerCase();
    const desc = (PLAIN_ENGLISH_FORMAT_DESC[f.id] ?? '').toLowerCase();
    const matchesQ =
      !q ||
      f.name.toLowerCase().includes(q) ||
      f.extensions.some((e) => e.toLowerCase().includes(q)) ||
      desc.includes(q) ||
      f.rustCrate.toLowerCase().includes(q);
    return matchesCat && matchesQ;
  });

  return (
    <div className="max-w-6xl space-y-4 text-slate-800">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="p-2.5 rounded-md bg-emerald-50 border border-[#10B981]/60 text-[#047857] shrink-0">
            <FileSpreadsheet className="w-6 h-6" />
          </div>
          <div>
            <h3 className="text-[22px] font-bold text-[#047857] leading-tight">Supported File Types</h3>
            <p className="text-[13px] text-slate-600 mt-1">
              Plain-English guide to every format CleanQuery-FileScrub reads and writes, what each format means, and how it handles large files.
            </p>
          </div>
        </div>
        <div className="relative w-full sm:w-64">
          <Search className="w-4 h-4 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search format or extension..."
            className="w-full pl-8 pr-3 py-1.5 text-[12.5px] border border-slate-300 rounded-md bg-white"
          />
        </div>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {categories.map((c) => (
          <button
            key={c}
            type="button"
            onClick={() => setCat(c)}
            className={`px-3 py-1 rounded text-[12px] font-medium border transition-colors ${
              cat === c
                ? 'bg-[#047857] text-white border-[#065f46]'
                : 'bg-white text-slate-700 border-slate-300 hover:bg-emerald-50'
            }`}
          >
            {c}
          </button>
        ))}
      </div>

      <div className="overflow-x-auto rounded-md border border-slate-200 bg-white">
        <table className="w-full text-left border-collapse text-[12.5px]">
          <thead>
            <tr className="bg-emerald-50/70 border-b border-emerald-200 text-[#065f46]">
              <th className="py-2.5 pl-3 pr-3 font-semibold whitespace-nowrap">Format &amp; Extensions</th>
              <th className="py-2.5 pr-3 font-semibold whitespace-nowrap">Category</th>
              <th className="py-2.5 pr-3 font-semibold">What It Means / Summary</th>
              <th className="py-2.5 pr-3 font-semibold whitespace-nowrap">Streaming / RAM</th>
              <th className="py-2.5 pr-3 font-semibold whitespace-nowrap">5 GB Ready</th>
              <th className="py-2.5 pr-3 font-semibold whitespace-nowrap">Rust Crate</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 align-top">
            {filtered.map((f) => (
              <tr key={f.id} className="hover:bg-emerald-50/30">
                <td className="py-2.5 pl-3 pr-3 whitespace-nowrap">
                  <div className="font-bold text-slate-900">{f.name}</div>
                  <div className="font-mono text-[11px] text-[#047857] mt-0.5">{f.extensions.join(', ')}</div>
                  {f.magicBytes && (
                    <div className="font-mono text-[10.5px] text-slate-500 mt-0.5">Magic: {f.magicBytes}</div>
                  )}
                </td>
                <td className="py-2.5 pr-3 whitespace-nowrap text-slate-700">{f.category}</td>
                <td className="py-2.5 pr-3 text-slate-700 leading-relaxed min-w-[260px]">
                  <p>{PLAIN_ENGLISH_FORMAT_DESC[f.id] ?? f.notes}</p>
                  <p className="text-[11.5px] text-slate-500 mt-1">
                    <strong>Watch out for:</strong> {f.gotchas}
                  </p>
                </td>
                <td className="py-2.5 pr-3 whitespace-nowrap">
                  <div className="text-slate-800">{f.streaming}</div>
                  <div className="text-[11px] text-slate-500">RAM: {f.memoryProfile}</div>
                </td>
                <td className="py-2.5 pr-3 whitespace-nowrap font-semibold">
                  <span
                    className={
                      f.fiveGbReady === 'Yes'
                        ? 'text-emerald-700'
                        : f.fiveGbReady === 'With caveats'
                        ? 'text-amber-700'
                        : 'text-red-700'
                    }
                  >
                    {f.fiveGbReady}
                  </span>
                </td>
                <td className="py-2.5 pr-3 font-mono text-[11px] text-slate-600">{f.rustCrate}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};

export const AboutHelpForm: React.FC = () => {
  const [query, setQuery] = useState('');
  const filtered = SCREEN_HELP_ITEMS.filter((item) => {
    const q = query.trim().toLowerCase();
    return (
      !q ||
      item.screen.toLowerCase().includes(q) ||
      item.menu.toLowerCase().includes(q) ||
      item.what.toLowerCase().includes(q) ||
      item.usedFor.toLowerCase().includes(q) ||
      item.tips.toLowerCase().includes(q)
    );
  });

  return (
    <div className="max-w-5xl space-y-5 text-slate-800">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="p-2.5 rounded-md bg-emerald-50 border border-[#10B981]/60 text-[#047857] shrink-0">
            <HelpCircle className="w-6 h-6" />
          </div>
          <div>
            <h3 className="text-[22px] font-bold text-[#047857] leading-tight">Screen Help Guide</h3>
            <p className="text-[13px] text-slate-600 mt-1">
              Complete guide to every screen in CleanQuery-FileScrub—what it is, what it is used for, and tips for getting clean, auditable results.
            </p>
          </div>
        </div>
        <div className="relative w-full sm:w-64">
          <Search className="w-4 h-4 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Search screens or topics..."
            className="w-full pl-8 pr-3 py-1.5 text-[12.5px] border border-slate-300 rounded-md bg-white"
          />
        </div>
      </div>

      <div className="space-y-3">
        {filtered.map((item) => (
          <div key={item.screen} className="rounded-md border border-slate-200 bg-white p-4 space-y-2 shadow-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-[15px] font-bold text-[#065f46]">{item.screen}</h4>
              <span className="text-[11px] font-semibold px-2 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-[#047857]">
                Menu: {item.menu}
              </span>
            </div>
            <div className="text-[13px] text-slate-900">
              <strong className="text-slate-700">What it is:</strong> {item.what}
            </div>
            <div className="text-[12.5px] text-slate-700 leading-relaxed">
              <strong className="text-slate-800">What it is used for:</strong> {item.usedFor}
            </div>
            <div className="text-[12px] text-[#065f46] bg-emerald-50/70 border border-emerald-200/80 rounded px-3 py-1.5">
              <strong>Tip:</strong> {item.tips}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
};
