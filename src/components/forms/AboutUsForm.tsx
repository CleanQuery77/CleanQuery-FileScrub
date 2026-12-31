import React, { useState } from 'react';
import { ShieldCheck, Layers, FileSpreadsheet, HelpCircle, Search, ExternalLink, Mail, CheckCircle2 } from 'lucide-react';
import { FORMAT_SPECS } from '../../engine/formats';

const LOGO_VERTICAL_URL = '/assets/aistudio/01_CleanQuery_Square_Vertical_Logo_300x300_f28bec0c.png';
const LOGO_SQUARE_URL = '/assets/aistudio/02_CleanQuery_LinkedIn_Profile_Logo_Square_300x300_bf7f0cbb.png';
const COVER_BANNER_URL = '/assets/aistudio/03_CleanQuery_LinkedIn_Company_Cover_Banner_1128x191_5a2d19ed.png';
const FOOTER_BANNER_URL = '/assets/aistudio/05_CleanQuery_Website_Footer_or_Personal_Banner_1584x396_fe152cfb.png';
const LINKEDIN_URL = 'https://www.linkedin.com/company/cleanquery/';

const PLAIN_ENGLISH_FORMAT_INFO: Record<string, { simple: string; bestFor: string }> = {
  parquet: {
    simple: 'A compact, column-based file built for fast analytics. It stores each column neatly together so tools can read only what they need.',
    bestFor: 'Large reporting datasets, data warehouses, Snowflake, Databricks, Power BI, and long-term storage.',
  },
  csv: {
    simple: 'A simple plain-text table separated by commas (or tabs/pipes). Almost every business tool and spreadsheet can open it.',
    bestFor: 'Everyday data sharing, vendor drops, Excel imports, and quick database uploads.',
  },
  json: {
    simple: 'A readable text format organized as labeled fields. JSONL puts one record on each line so very large files process smoothly.',
    bestFor: 'Web APIs, app exports, nested business records, and automated feeds.',
  },
  xlsx: {
    simple: 'A standard Microsoft Excel workbook with sheets, rows, and columns. Very large exports automatically split into Data_1, Data_2, and so on.',
    bestFor: 'Executive reports, Finance sign-offs, and sharing cleaned data directly with business teams.',
  },
  delta: {
    simple: 'A smart folder of Parquet files with a built-in change log so teams always read a clean, consistent version of the table.',
    bestFor: 'Enterprise data lakes, Databricks pipelines, and datasets that update regularly.',
  },
  iceberg: {
    simple: 'An open lakehouse table format that tracks file snapshots and allows safe schema changes over time.',
    bestFor: 'Cloud analytics teams, Snowflake/Trino/Spark workflows, and historical reporting.',
  },
  avro: {
    simple: 'A compact binary file that carries its column definitions right inside the file header so structure stays strictly intact.',
    bestFor: 'Streaming platforms (like Kafka), system-to-system messaging, and reliable backups.',
  },
  orc: {
    simple: 'A compressed, stripe-based columnar file designed to scan wide tables quickly.',
    bestFor: 'Big-data platforms (Hive/Spark) and historical enterprise archives.',
  },
  xml: {
    simple: 'A tag-based text file that wraps values in descriptive labels (like <Amount>100</Amount>).',
    bestFor: 'Banking, healthcare, insurance, ERP systems, and legacy vendor integrations.',
  },
  arrow: {
    simple: 'An ultra-fast binary table format built for instant reading and handoff between analytics applications.',
    bestFor: 'High-speed local caching and sharing clean tables between data science tools.',
  },
  compressed: {
    simple: 'A space-saving compressed wrapper (such as .gz, .zst, or .bz2) around a regular text data file.',
    bestFor: 'Sending or archiving huge CSV/JSON files quickly without extracting giant temporary copies.',
  },
  fixed_width: {
    simple: 'A classic text file with no commas—every column occupies an exact character position defined by a layout template.',
    bestFor: 'Mainframe extracts, payroll feeds, and bank settlement files.',
  },
  sqlite: {
    simple: 'A complete, searchable database stored inside a single portable file on your computer.',
    bestFor: 'Handing off clean, typed datasets that analysts can query with SQL anytime.',
  },
};

const ARCH_TABLE_ROWS = [
  {
    step: '1. Input Files',
    plainRole: 'Opens your original file safely in read-only mode so your source data stays untouched.',
    component: 'Local Disk / Network Read-Only',
    details: 'Supports 13 formats including CSV, Parquet, JSON/JSONL, Excel, XML, Avro, ORC, Arrow, Delta, Iceberg, FWF, Compressed Streams, and SQLite.',
  },
  {
    step: '2. Ingest & Profile',
    plainRole: 'Reads the file in steady chunks, checks what kind of file it really is, and creates a unique digital fingerprint.',
    component: 'cleanquery-formats',
    details: 'Magic-byte format sniffing, encoding/BOM/truncation checks, SHA-256 fingerprint, and live chunked progress reporting.',
  },
  {
    step: '3. Rules & Config Settings',
    plainRole: 'Applies your team’s reusable settings, folder paths, safety rules, and saved column templates consistently.',
    component: 'cleanquery-config',
    details: 'Validates cleanquery-filescrub.toml (RAM cap, max file size, worker threads, yield, Templates Dir, Audit Dir, Spill Dir, Quarantine Dir, UI sizing).',
  },
  {
    step: '4. Check, Clean & Rename',
    plainRole: 'Finds duplicate keys, runs business rules, renames columns, removes extra spaces, fills blanks safely, and converts data types.',
    component: 'cleanquery-rules',
    details: 'Composite PK & dedup policies, Regex/Range/Enum/Conditional/Compare rules, rename_to mapping, typed blank defaults, and explicit lossy-cast approvals.',
  },
  {
    step: '5. Safe Export & Deliverables',
    plainRole: 'Saves your finished clean file safely—only finalizing once complete—plus a separate file for rejected rows and a summary receipt.',
    component: 'cleanquery-engine',
    details: 'Writes to .tmp, flushes via fsync, atomically renames, auto-splits large Excel exports across tabs, and generates quarantine CSV + .manifest.json.',
  },
  {
    step: '6. Audit Trail & Desktop Shell',
    plainRole: 'Keeps a permanent, tamper-evident history of every action inside a clean, familiar multi-window desktop workspace.',
    component: 'cleanquery-audit · cleanquery-core · cleanquery-desktop',
    details: 'Append-only NDJSON / .log with PII masking, rolling SHA-256 hash-chain verification, panic hook, and native Rust eframe/egui MDI shell.',
  },
];

const ARCH_GUARANTEES = [
  {
    guarantee: 'Original File Protection',
    businessMeaning: 'Your original input file is never changed or overwritten.',
    howItWorks: 'Strict read-only file access enforced by engine configuration.',
  },
  {
    guarantee: 'Reusable Consistency',
    businessMeaning: 'Clean the same weekly or monthly report the exact same way every time.',
    howItWorks: 'Versioned JSON templates store PK keys, custom rules, column renames, defaults, and type casts.',
  },
  {
    guarantee: 'Safe & Complete Outputs',
    businessMeaning: 'You never end up with a half-finished or corrupted export file.',
    howItWorks: 'Atomic temp-file write + fsync + rename with output SHA-256 checksum sidecar.',
  },
  {
    guarantee: 'Audit-Ready Proof',
    businessMeaning: 'Easily prove who changed what, when, and why during compliance reviews.',
    howItWorks: 'Chronological append-only log with PII masking and rolling SHA-256 hash-chain verification.',
  },
  {
    guarantee: 'Desktop + Automation Ready',
    businessMeaning: 'Run interactively with visual screens or automate scheduled jobs using identical logic.',
    howItWorks: 'cleanquery-desktop (GUI) and cleanquery-cli (headless) share the exact same Rust engine crates.',
  },
];

interface HelpScreenSection {
  menu: string;
  screen: string;
  intro: string;
  rows: Array<{ item: string; whatItDoes: string; tip: string }>;
}

const HELP_SCREEN_TABLES: HelpScreenSection[] = [
  {
    menu: 'File',
    screen: 'Ingest & Queue',
    intro: 'Your starting screen for choosing a reusable template and loading a data file into the workspace.',
    rows: [
      { item: 'Use Existing Template', whatItDoes: 'Applies a previously saved set of cleaning, renaming, and validation rules to the new file.', tip: 'Ideal for recurring weekly or monthly vendor reports.' },
      { item: 'Create New Template', whatItDoes: 'Starts a fresh rule template named by you; edits you make later save automatically into it.', tip: 'Use a clear name like "Monthly_Sales_v1" so your team can reuse it.' },
      { item: 'No Template', whatItDoes: 'Loads the file for quick one-time inspection and cleaning without saving rules to disk.', tip: 'Best for ad-hoc checks or unfamiliar files.' },
      { item: 'File Picker / Sample Generator', whatItDoes: 'Opens a data file from your computer or generates test data to try out features.', tip: 'Files are always opened read-only.' },
      { item: 'Ingest Progress Bar & Log', whatItDoes: 'Shows live reading percentage, rows loaded, elapsed time, and digital fingerprint.', tip: 'Wait for 100% completion before moving to Health or Validation.' },
    ],
  },
  {
    menu: 'File',
    screen: 'File Health Check',
    intro: 'An automatic checkup that spots structural or privacy issues before you start cleaning.',
    rows: [
      { item: 'Format & Encoding Checks', whatItDoes: 'Confirms file type, character encoding (UTF-8), invisible BOM markers, and line endings.', tip: 'Fix encoding mismatches early to avoid garbled text.' },
      { item: 'Structure Integrity Checks', whatItDoes: 'Flags inconsistent column counts (ragged rows), duplicate header names, or corrupted bytes.', tip: 'Review any FAIL status before exporting downstream.' },
      { item: 'Privacy / PII Detection', whatItDoes: 'Highlights columns that may contain sensitive info like emails, phone numbers, SSNs, or cards.', tip: 'Enable PII masking in Engine Config for audit logs.' },
    ],
  },
  {
    menu: 'File',
    screen: 'File Summary & Column Profile',
    intro: 'A clear snapshot of your dataset—how big it is, what each column contains, and sample rows.',
    rows: [
      { item: 'Dataset Overview Metrics', whatItDoes: 'Displays total rows, columns, file size, format, and fingerprint at a glance.', tip: 'Compare row counts here against your final Export & Run Report.' },
      { item: 'Column Profile Table', whatItDoes: 'Shows detected data type, blank count, unique values, min/max values, and extra-space counts per column.', tip: 'Spot unexpected blanks or messy numbers before casting types.' },
      { item: 'Sample Rows Preview', whatItDoes: 'Displays a quick preview of real records straight from the file.', tip: 'Helpful for understanding column formats at a glance.' },
    ],
  },
  {
    menu: 'Validation',
    screen: 'Primary Key & Custom Checks',
    intro: 'Checks that every row is uniquely identifiable and follows your business rules.',
    rows: [
      { item: 'Step 1 — Select Primary Key', whatItDoes: 'Click one or more column buttons that uniquely identify a row (e.g., Order_ID).', tip: 'Use "Auto-Suggest Key & Rules" to get a quick head start.' },
      { item: 'Duplicate Warning Banner', whatItDoes: 'Automatically warns you if your chosen Primary Key contains duplicate rows.', tip: 'If duplicates appear, choose a Deduplication Policy in Step 2.' },
      { item: 'Step 2 — Deduplication Policy', whatItDoes: 'Choose whether to keep all rows, keep first, keep last, or quarantine all duplicates on export.', tip: 'Extra/duplicate rows are safely saved to a separate quarantine file.' },
      { item: 'Custom Validation Rules', whatItDoes: 'Add checks like Not Null, Regex pattern, Min/Max range, Allowed list, Length, When→Then, or Compare columns.', tip: 'Click "+ Evaluate Rule" to add and immediately evaluate pass/fail counts, review the Column Profile table, or check the Rule Reference Guide below.' },
    ],
  },
  {
    menu: 'Validation',
    screen: 'Schema & Type Casting',
    intro: 'Your main studio for renaming columns, cleaning spaces, filling blank cells, and standardizing data types.',
    rows: [
      { item: 'Apply Rules to Data', whatItDoes: 'Runs all column rules across the dataset with a live progress bar, batch count, and time remaining.', tip: 'Run this once so Export stays super fast.' },
      { item: 'Remove Extra Spaces (All Columns)', whatItDoes: 'One-click toggle to turn double/triple spaces into single spaces across every column.', tip: 'Great for cleaning messy customer names and addresses.' },
      { item: 'Column Name Button (Click to Edit)', whatItDoes: 'Opens that column’s detailed settings and live before/after preview on the right side.', tip: 'Highlighted in solid green when currently selected for editing.' },
      { item: 'Rename Column to', whatItDoes: 'Changes the column header used in your saved template and all exported files.', tip: 'Click "Reset" anytime to restore the original column name.' },
      { item: 'Target Type & On Failure', whatItDoes: 'Sets the desired type (Number, Decimal, Date, Boolean, Text) and what to do if a value cannot convert.', tip: 'Lossy conversions require your explicit confirmation and reason.' },
      { item: 'Fill Blanks & Default Value', whatItDoes: 'Replaces empty cells with a validated default value matching that column’s data type.', tip: 'For Date columns, enter date only (no time) in your chosen format.' },
      { item: 'Live Preview (First 8 Rows)', whatItDoes: 'Immediately shows raw vs. cleaned values so you can verify your rule before running it.', tip: 'Watch for green "(blank filled)" or red "ERR" indicators.' },
    ],
  },
  {
    menu: 'Output',
    screen: 'Export Cleaned File',
    intro: 'Saves your cleaned dataset in the format you need—along with rejected rows and verification receipts.',
    rows: [
      { item: 'Output Format Selector', whatItDoes: 'Pick CSV, JSON, JSONL, Excel (.xlsx), XML, Fixed-Width, Gzip, and lakehouse/columnar formats in Rust desktop.', tip: 'Excel exports larger than 1,048,575 rows auto-split into Data_1, Data_2, etc.' },
      { item: 'Pre-Export Preparation Bar', whatItDoes: 'Confirms your transformed dataset is ready and displays high-contrast progress.', tip: 'Uses renamed headers automatically.' },
      { item: 'Export Cleaned File Button', whatItDoes: 'Streams the finished clean file safely with live progress and checksum verification.', tip: 'Original source files are never touched.' },
      { item: 'Quarantine & Sample Downloads', whatItDoes: 'Exports rejected/duplicate rows for manual review, plus a masked sample if needed.', tip: 'Share quarantine CSVs with source teams to fix root causes.' },
    ],
  },
  {
    menu: 'Output',
    screen: 'Overall Run Report',
    intro: 'A clean executive scorecard summarizing everything checked, changed, and exported in the current run.',
    rows: [
      { item: 'Run Scorecard & Checksums', whatItDoes: 'Shows input/output fingerprints, row counts, duplicates, rule pass/fail totals, and approvals.', tip: 'Attach with exported data for manager or auditor sign-off.' },
      { item: 'Download Report (MD / JSON)', whatItDoes: 'Saves a formatted Markdown summary or structured JSON record of the entire run.', tip: 'Great for compliance folders and ticketing systems.' },
    ],
  },
  {
    menu: 'Governance',
    screen: 'Audit Log Viewer',
    intro: 'A chronological, tamper-evident history of every action, warning, and configuration update.',
    rows: [
      { item: 'Filter & Search Events', whatItDoes: 'Narrow entries by severity (Info, Warning, Error) or screen name.', tip: 'Useful for tracing exactly when a rule or file changed.' },
      { item: 'Verify Hash Chain', whatItDoes: 'Mathematically confirms no audit log entry was edited, inserted, or deleted.', tip: 'Run after important production batches.' },
      { item: 'Export Audit Log', whatItDoes: 'Downloads the log as readable text or structured NDJSON with sensitive PII masked.', tip: 'Keep archives according to your retention setting.' },
    ],
  },
  {
    menu: 'Governance',
    screen: 'Engine Config',
    intro: 'Controls workspace folders, performance limits, safety rules, and screen readability.',
    rows: [
      { item: '01. Display & Accessibility', whatItDoes: 'Adjusts UI font size and button size across every screen.', tip: 'Increase scale for high-resolution monitors or presentations.' },
      { item: '02. Memory & Limits', whatItDoes: 'Sets target RAM budget, max file size guard, worker threads, and UI pause/yield interval.', tip: 'Lower yield (ms) for faster processing; raise it for smoother responsiveness.' },
      { item: '03. Directories & Audit Format', whatItDoes: 'Sets folders for Templates, Audit Logs, Spill Storage, and Quarantine files plus log format.', tip: 'Point Templates Dir to a shared backed-up folder for team consistency.' },
      { item: '04. Enforcement Policies', whatItDoes: 'Toggles PII masking, strict abort mode, read-only source lock, and checksum sidecar files.', tip: 'Keep Read-Only Source Lock ON to protect original data.' },
    ],
  },
  {
    menu: 'About',
    screen: 'About, Architecture, File Types & Help',
    intro: 'Reference screens explaining the product, team, architecture, supported formats, and every screen.',
    rows: [
      { item: 'About CleanQuery-FileScrub', whatItDoes: 'Simple overview of what the product does and its standout business & technical features.', tip: 'Great quick intro for new users and stakeholders.' },
      { item: 'About Us', whatItDoes: 'Who builds CleanQuery-FileScrub, our mission, contact email, and LinkedIn company page.', tip: 'Connect with us on LinkedIn for updates and releases.' },
      { item: 'Architecture', whatItDoes: 'Visual diagram and simple table showing how data moves safely from start to finish.', tip: 'Share with IT/Security reviewers during approval.' },
      { item: 'Supported File Types', whatItDoes: 'Searchable table explaining every supported file format in plain English.', tip: 'Check 5 GB readiness before scheduling huge jobs.' },
      { item: 'Screen Help Guide', whatItDoes: 'These screen-by-screen reference tables describing every control in simple words.', tip: 'Use the search box above to jump to any button or topic.' },
    ],
  },
];

export const AboutAppForm: React.FC = () => (
  <div className="max-w-5xl space-y-6 text-slate-800">
    <div className="rounded-md overflow-hidden border-2 border-[#10B981] shadow-sm bg-[#06241d]">
      <img
        src={COVER_BANNER_URL}
        alt="CleanQuery — Clean Data. Clear Answers."
        className="w-full h-auto block"
      />
    </div>

    <div className="flex flex-wrap items-center gap-5">
      <div className="w-48 h-48 rounded-lg bg-white border-2 border-[#047857] p-2 shrink-0 flex items-center justify-center shadow-md">
        <img src={LOGO_VERTICAL_URL} alt="CleanQuery Logo" className="w-full h-full object-contain" />
      </div>
      <div className="space-y-1.5 min-w-0 flex-1">
        <h3 className="text-[24px] font-bold text-[#047857] tracking-tight leading-tight">
          CleanQuery-FileScrub
        </h3>
        <p className="font-semibold text-slate-800">
          Clean Data. Clear Answers. — Simple, Reliable File Quality &amp; Standardization Workbench (v0.1.0)
        </p>
        <p className="text-[13px] text-slate-600 leading-relaxed">
          CleanQuery-FileScrub helps business teams and analysts turn messy data files into clean,
          trusted, ready-to-use deliverables—in a few guided steps, right on your desktop.
        </p>
        <div className="inline-flex items-center gap-2 font-medium text-[#065f46] text-[12.5px] pt-1">
          <ShieldCheck className="w-4 h-4 text-[#10B981]" />
          <span>Original-File Safe · Reusable Templates · Audit-Ready SHA-256 Trails</span>
        </div>
      </div>
    </div>

    <div className="rounded-md bg-emerald-50/70 border border-[#10B981]/60 p-5 space-y-2.5">
      <h4 className="font-bold text-[#065f46] text-[15px]">Why Teams Love CleanQuery-FileScrub</h4>
      <p className="text-[13px] text-slate-700 leading-relaxed">
        Whether you prepare monthly financial spreadsheets, validate vendor CSV drops, standardize dates and currency
        amounts, or convert large analytical files, CleanQuery-FileScrub keeps every step visual, predictable, and
        easy to repeat. Save your rules once in a template, apply them confidently next time, and hand off clean files
        alongside a clear summary report and audit receipt.
      </p>
    </div>

    {/* Business-to-Technical Feature Table */}
    <div className="overflow-x-auto rounded-md border border-slate-200 bg-white">
      <table className="w-full text-left border-collapse text-[12.5px]">
        <thead>
          <tr className="bg-emerald-50/70 border-b border-emerald-200 text-[#065f46]">
            <th className="py-2.5 pl-3 pr-3 font-semibold whitespace-nowrap">Feature Area</th>
            <th className="py-2.5 pr-3 font-semibold">What It Gives Business Users (Simple)</th>
            <th className="py-2.5 pr-3 font-semibold">How Technical Teams Benefit</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 align-top">
          {[
            ['Guided File Loading', 'Open files safely in seconds while protecting originals and tracking progress clearly.', 'Magic-byte sniffing, chunked reads, read-only source locking, and input SHA-256 fingerprinting.'],
            ['Instant File Checkups', 'Spot blank columns, extra spaces, broken rows, and sensitive fields before cleaning.', 'Automated encoding/BOM/CRLF checks, ragged-row diagnostics, and PII regex scanning.'],
            ['Duplicate & Rule Checks', 'Catch duplicate IDs immediately and pick simple rules for which rows to keep.', 'Composite primary keys, dedup policies, regex presets, conditional (When→Then), and cross-column rules.'],
            ['Easy Column Cleanup', 'Click any column to rename it, remove extra spaces, fill blanks, and format numbers or dates.', 'Type-safe casting, explicit lossy-cast approvals, live preview, rename_to mapping, and chunked execution.'],
            ['Reusable Templates', 'Set up rules once and reuse the exact same checklist every week or month.', 'Versioned JSON templates synced automatically and stored in your configured Templates Directory.'],
            ['Clean Multi-Format Export', 'Export to Excel, CSV, JSON, and analytics formats; big Excel files split cleanly across tabs.', 'Atomic .tmp + fsync + rename writes, auto-split XLSX sheets, quarantine CSV, and .manifest.json sidecars.'],
            ['Built-In Proof & Audit', 'Share a clear run report and tamper-evident history with managers or auditors.', 'Append-only NDJSON / .log audit trail, PII masking, correlation IDs, and SHA-256 hash-chain verification.'],
          ].map(([area, biz, tech]) => (
            <tr key={area} className="hover:bg-emerald-50/30">
              <td className="py-2.5 pl-3 pr-3 font-semibold text-[#065f46] whitespace-nowrap">{area}</td>
              <td className="py-2.5 pr-3 text-slate-800">{biz}</td>
              <td className="py-2.5 pr-3 text-slate-600">{tech}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>

    <div className="rounded-md overflow-hidden border border-slate-200 bg-white">
      <img src={FOOTER_BANNER_URL} alt="CleanQuery Banner" className="w-full h-auto block" />
    </div>
  </div>
);

export const AboutUsForm: React.FC = () => (
  <div className="max-w-5xl space-y-6 text-slate-800">
    <div className="rounded-md overflow-hidden border-2 border-[#10B981] shadow-sm bg-[#06241d]">
      <img
        src={COVER_BANNER_URL}
        alt="CleanQuery — Clean Data. Clear Answers."
        className="w-full h-auto block"
      />
    </div>

    <div className="flex flex-wrap items-center justify-between gap-5">
      <div className="flex flex-wrap items-center gap-5 min-w-0">
        <div className="w-48 h-48 rounded-lg bg-white border-2 border-[#047857] p-2 shrink-0 flex items-center justify-center shadow-md">
          <img src={LOGO_SQUARE_URL} alt="CleanQuery Logo" className="w-full h-full object-contain" />
        </div>
        <div className="space-y-1 min-w-0">
          <h3 className="text-[24px] font-bold text-[#047857] tracking-tight leading-tight">
            About CleanQuery
          </h3>
          <p className="font-semibold text-slate-800">Clean Data. Clear Answers.</p>
          <p className="text-[13px] text-slate-600">
            Practical, dependable data-quality software built for everyday business teams and data professionals.
          </p>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2.5 shrink-0">
        <a
          href={LINKEDIN_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-[#0A66C2] hover:bg-[#004182] text-white text-[13px] font-semibold shadow-sm transition-colors whitespace-nowrap"
        >
          <span>Follow on LinkedIn</span>
          <ExternalLink className="w-4 h-4" />
        </a>
        <a
          href="mailto:cleanquery77@protonmail.com"
          className="inline-flex items-center gap-2 px-4 py-2 rounded-md bg-emerald-50 hover:bg-emerald-100 text-[#065f46] border border-[#10B981] text-[13px] font-semibold transition-colors whitespace-nowrap"
        >
          <Mail className="w-4 h-4" />
          <span>cleanquery77@protonmail.com</span>
        </a>
      </div>
    </div>

    <div className="rounded-md bg-emerald-50/70 border border-[#10B981]/60 p-5 space-y-2.5">
      <h4 className="font-bold text-[#065f46] text-[15px]">Our Mission</h4>
      <p className="text-[13px] text-slate-700 leading-relaxed">
        Great decisions start with trustworthy data—but checking, cleaning, and formatting large files shouldn’t
        require complex scripts or hours of manual spreadsheet work. CleanQuery builds straightforward, reliable tools
        that help organizations clean data quickly, catch mistakes early, and document every step with confidence.
      </p>
    </div>

    <div className="overflow-x-auto rounded-md border border-slate-200 bg-white">
      <table className="w-full text-left border-collapse text-[12.5px]">
        <thead>
          <tr className="bg-emerald-50/70 border-b border-emerald-200 text-[#065f46]">
            <th className="py-2.5 pl-3 pr-3 font-semibold whitespace-nowrap">At a Glance</th>
            <th className="py-2.5 pr-3 font-semibold">For Business Users</th>
            <th className="py-2.5 pr-3 font-semibold">For Technical Teams</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-100 align-top">
          <tr>
            <td className="py-2.5 pl-3 pr-3 font-semibold text-[#065f46] whitespace-nowrap">Product Focus</td>
            <td className="py-2.5 pr-3">Guided, visual file cleanup anyone on the team can follow.</td>
            <td className="py-2.5 pr-3">Local-first Rust workspace (eframe/egui MDI desktop + headless CLI) sharing one core engine.</td>
          </tr>
          <tr>
            <td className="py-2.5 pl-3 pr-3 font-semibold text-[#065f46] whitespace-nowrap">Data Trust &amp; Safety</td>
            <td className="py-2.5 pr-3">Source files stay untouched, bad rows are separated neatly, and every run is recorded.</td>
            <td className="py-2.5 pr-3">Read-only source lock, atomic temp+fsync+rename outputs, PII masking, and SHA-256 hash-chain logs.</td>
          </tr>
          <tr>
            <td className="py-2.5 pl-3 pr-3 font-semibold text-[#065f46] whitespace-nowrap">Connect &amp; Support</td>
            <td className="py-2.5 pr-3">Reach out anytime for demos, feedback, or custom format guidance.</td>
            <td className="py-2.5 pr-3 space-y-1">
              <div>
                LinkedIn:{' '}
                <a href={LINKEDIN_URL} target="_blank" rel="noopener noreferrer" className="text-[#047857] font-medium hover:underline">
                  linkedin.com/company/cleanquery
                </a>
              </div>
              <div>
                Email: <span className="font-mono text-slate-800">cleanquery77@protonmail.com</span>
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <div className="rounded-md overflow-hidden border border-slate-200 bg-white">
      <img src={FOOTER_BANNER_URL} alt="CleanQuery Footer Banner" className="w-full h-auto block" />
    </div>
  </div>
);

export const AboutArchitectureForm: React.FC = () => (
  <div className="max-w-6xl space-y-6 text-slate-800">
    <div className="rounded-md overflow-hidden border border-[#10B981]/60 bg-[#06241d]">
      <img src={COVER_BANNER_URL} alt="CleanQuery Architecture" className="w-full h-auto block" />
    </div>

    <div className="flex items-start gap-3">
      <div className="p-2.5 rounded-md bg-emerald-50 border border-[#10B981]/60 text-[#047857] shrink-0">
        <Layers className="w-6 h-6" />
      </div>
      <div>
        <h3 className="text-[22px] font-bold text-[#047857] leading-tight">Product Architecture</h3>
        <p className="text-[13px] text-slate-600 mt-1 leading-relaxed">
          CleanQuery-FileScrub processes every file through six clear, dependable stages—from opening your file safely
          to delivering a verified clean output and audit receipt. Below is the visual flow followed by simple
          summary tables for both business readers and technical reviewers.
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

        <rect x="20" y="14" width="880" height="48" rx="6" fill="#ecfdf5" stroke="#059669" strokeWidth="1.5" />
        <text x="460" y="35" textAnchor="middle" fontSize="13" fontWeight="700" fill="#065f46">
          Configuration &amp; Template Governance (cleanquery-config · cleanquery-filescrub.toml)
        </text>
        <text x="460" y="52" textAnchor="middle" fontSize="11" fill="#334155">
          RAM Cap · Worker Threads · Yield ms · Templates Dir · Spill Dir · Quarantine Dir · Audit Dir · Read-Only Source Lock
        </text>

        <line x1="255" y1="62" x2="255" y2="96" stroke="#059669" strokeWidth="1.5" strokeDasharray="4 3" markerEnd="url(#cq-arrow)" />
        <line x1="460" y1="62" x2="460" y2="96" stroke="#059669" strokeWidth="1.5" strokeDasharray="4 3" markerEnd="url(#cq-arrow)" />
        <line x1="665" y1="62" x2="665" y2="96" stroke="#059669" strokeWidth="1.5" strokeDasharray="4 3" markerEnd="url(#cq-arrow)" />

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

        <line x1="267" y1="192" x2="267" y2="222" stroke="#059669" strokeWidth="1.5" strokeDasharray="4 3" markerEnd="url(#cq-arrow)" />
        <line x1="460" y1="192" x2="460" y2="222" stroke="#059669" strokeWidth="1.5" strokeDasharray="4 3" markerEnd="url(#cq-arrow)" />
        <line x1="655" y1="192" x2="655" y2="222" stroke="#059669" strokeWidth="1.5" strokeDasharray="4 3" markerEnd="url(#cq-arrow)" />

        <rect x="20" y="224" width="880" height="50" rx="6" fill="#0f172a" stroke="#047857" strokeWidth="1.5" />
        <text x="460" y="246" textAnchor="middle" fontSize="13" fontWeight="700" fill="#ffffff">
          Tamper-Evident Audit Sink &amp; Native Rust MDI Shell (cleanquery-audit · cleanquery-core · cleanquery-desktop)
        </text>
        <text x="460" y="263" textAnchor="middle" fontSize="11" fill="#a7f3d0">
          Append-Only NDJSON / .log · Rolling SHA-256 Hash-Chain · PII Masking · Panic Crash Hook · Correlation IDs
        </text>
      </svg>
    </div>

    {/* Architecture Layers Table */}
    <div className="space-y-2">
      <h4 className="font-bold text-[#065f46] text-[15px]">System Layers &amp; Components</h4>
      <div className="overflow-x-auto rounded-md border border-slate-200 bg-white">
        <table className="w-full text-left border-collapse text-[12.5px]">
          <thead>
            <tr className="bg-emerald-50/70 border-b border-emerald-200 text-[#065f46]">
              <th className="py-2.5 pl-3 pr-3 font-semibold whitespace-nowrap">Stage / Layer</th>
              <th className="py-2.5 pr-3 font-semibold">Plain-English Role</th>
              <th className="py-2.5 pr-3 font-semibold whitespace-nowrap">Rust Component</th>
              <th className="py-2.5 pr-3 font-semibold">Technical Details</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 align-top">
            {ARCH_TABLE_ROWS.map((row) => (
              <tr key={row.step} className="hover:bg-emerald-50/30">
                <td className="py-2.5 pl-3 pr-3 font-semibold text-[#065f46] whitespace-nowrap">{row.step}</td>
                <td className="py-2.5 pr-3 text-slate-800">{row.plainRole}</td>
                <td className="py-2.5 pr-3 font-mono text-[11.5px] text-[#047857] whitespace-nowrap">{row.component}</td>
                <td className="py-2.5 pr-3 text-slate-600">{row.details}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>

    {/* Guarantees Table */}
    <div className="space-y-2">
      <h4 className="font-bold text-[#065f46] text-[15px]">Built-In Safety &amp; Quality Guarantees</h4>
      <div className="overflow-x-auto rounded-md border border-slate-200 bg-white">
        <table className="w-full text-left border-collapse text-[12.5px]">
          <thead>
            <tr className="bg-emerald-50/70 border-b border-emerald-200 text-[#065f46]">
              <th className="py-2.5 pl-3 pr-3 font-semibold whitespace-nowrap">Guarantee</th>
              <th className="py-2.5 pr-3 font-semibold">What It Means for You</th>
              <th className="py-2.5 pr-3 font-semibold">How It Works Under the Hood</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 align-top">
            {ARCH_GUARANTEES.map((g) => (
              <tr key={g.guarantee} className="hover:bg-emerald-50/30">
                <td className="py-2.5 pl-3 pr-3 font-semibold text-slate-900 whitespace-nowrap flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 text-[#10B981] shrink-0" />
                  <span>{g.guarantee}</span>
                </td>
                <td className="py-2.5 pr-3 text-slate-800">{g.businessMeaning}</td>
                <td className="py-2.5 pr-3 text-slate-600">{g.howItWorks}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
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
    const info = PLAIN_ENGLISH_FORMAT_INFO[f.id];
    const matchesQ =
      !q ||
      f.name.toLowerCase().includes(q) ||
      f.extensions.some((e) => e.toLowerCase().includes(q)) ||
      (info?.simple ?? '').toLowerCase().includes(q) ||
      (info?.bestFor ?? '').toLowerCase().includes(q) ||
      f.rustCrate.toLowerCase().includes(q);
    return matchesCat && matchesQ;
  });

  return (
    <div className="max-w-6xl space-y-4 text-slate-800">
      <div className="rounded-md overflow-hidden border border-[#10B981]/60 bg-[#06241d]">
        <img src={COVER_BANNER_URL} alt="CleanQuery Supported Formats" className="w-full h-auto block" />
      </div>

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="p-2.5 rounded-md bg-emerald-50 border border-[#10B981]/60 text-[#047857] shrink-0">
            <FileSpreadsheet className="w-6 h-6" />
          </div>
          <div>
            <h3 className="text-[22px] font-bold text-[#047857] leading-tight">Supported File Types</h3>
            <p className="text-[13px] text-slate-600 mt-1">
              Simple tabular guide to every file format supported by CleanQuery-FileScrub—what it is, when to use it, and how well it handles very large files.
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
              <th className="py-2.5 pr-3 font-semibold whitespace-nowrap">Type</th>
              <th className="py-2.5 pr-3 font-semibold">What It Is (Simple Words)</th>
              <th className="py-2.5 pr-3 font-semibold">Best Used For</th>
              <th className="py-2.5 pr-3 font-semibold whitespace-nowrap">Large File (5 GB)</th>
              <th className="py-2.5 pr-3 font-semibold">Key Note / Watch Out</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 align-top">
            {filtered.map((f) => {
              const info = PLAIN_ENGLISH_FORMAT_INFO[f.id];
              return (
                <tr key={f.id} className="hover:bg-emerald-50/30">
                  <td className="py-2.5 pl-3 pr-3 whitespace-nowrap">
                    <div className="font-bold text-slate-900">{f.name}</div>
                    <div className="font-mono text-[11px] text-[#047857] mt-0.5">{f.extensions.join(', ')}</div>
                  </td>
                  <td className="py-2.5 pr-3 whitespace-nowrap text-slate-700">{f.category}</td>
                  <td className="py-2.5 pr-3 text-slate-800 leading-relaxed min-w-[230px]">
                    {info?.simple ?? f.notes}
                  </td>
                  <td className="py-2.5 pr-3 text-slate-700 leading-relaxed min-w-[200px]">
                    {info?.bestFor ?? f.notes}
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
                    <div className="text-[11px] font-normal text-slate-500 mt-0.5">{f.streaming}</div>
                  </td>
                  <td className="py-2.5 pr-3 text-[12px] text-slate-600 min-w-[180px]">
                    {f.gotchas}
                    <div className="font-mono text-[10.5px] text-slate-400 mt-1">{f.rustCrate}</div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
};

export const AboutHelpForm: React.FC = () => {
  const [query, setQuery] = useState('');
  const q = query.trim().toLowerCase();

  const filteredSections = HELP_SCREEN_TABLES.map((sec) => {
    if (!q) return sec;
    const secMatches =
      sec.screen.toLowerCase().includes(q) ||
      sec.menu.toLowerCase().includes(q) ||
      sec.intro.toLowerCase().includes(q);
    if (secMatches) return sec;
    const matchedRows = sec.rows.filter(
      (r) =>
        r.item.toLowerCase().includes(q) ||
        r.whatItDoes.toLowerCase().includes(q) ||
        r.tip.toLowerCase().includes(q)
    );
    return matchedRows.length > 0 ? { ...sec, rows: matchedRows } : null;
  }).filter((s): s is HelpScreenSection => s !== null);

  const MENU_ORDER = ['File', 'Validation', 'Output', 'Governance', 'About'];
  const MENU_THEME: Record<string, { border: string; bg: string; headerBg: string; headerText: string; badge: string }> = {
    File: {
      border: 'border-emerald-700',
      bg: 'bg-emerald-50/40',
      headerBg: 'bg-emerald-700',
      headerText: 'text-white',
      badge: 'bg-emerald-100 text-emerald-900',
    },
    Validation: {
      border: 'border-sky-700',
      bg: 'bg-sky-50/40',
      headerBg: 'bg-sky-700',
      headerText: 'text-white',
      badge: 'bg-sky-100 text-sky-900',
    },
    Output: {
      border: 'border-amber-700',
      bg: 'bg-amber-50/40',
      headerBg: 'bg-amber-700',
      headerText: 'text-white',
      badge: 'bg-amber-100 text-amber-900',
    },
    Governance: {
      border: 'border-indigo-700',
      bg: 'bg-indigo-50/40',
      headerBg: 'bg-indigo-700',
      headerText: 'text-white',
      badge: 'bg-indigo-100 text-indigo-900',
    },
    About: {
      border: 'border-teal-700',
      bg: 'bg-teal-50/40',
      headerBg: 'bg-teal-700',
      headerText: 'text-white',
      badge: 'bg-teal-100 text-teal-900',
    },
  };

  const groupedSections = MENU_ORDER.map((menuName) => ({
    menu: menuName,
    screens: filteredSections.filter((s) => s.menu === menuName),
  })).filter((g) => g.screens.length > 0);

  return (
    <div className="w-full space-y-2.5 text-slate-800">
      <div className="flex flex-wrap items-center justify-between gap-2 pb-1.5 border-b border-emerald-200">
        <div className="flex items-center gap-2">
          <HelpCircle className="w-5 h-5 text-[#047857] shrink-0" />
          <h3 className="text-[16px] font-bold text-[#047857] leading-tight">Screen Help Guide</h3>
          <span className="hidden md:inline text-[11.5px] text-slate-500">
            All parent menus arranged in one screen view
          </span>
        </div>
        <div className="relative w-full sm:w-60">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter menu or option..."
            className="w-full pl-8 pr-2.5 py-1 text-[11.5px] border border-slate-300 rounded bg-white"
          />
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2.5 items-start">
        {groupedSections.map((group) => {
          const theme = MENU_THEME[group.menu] ?? MENU_THEME.File;
          return (
            <section
              key={group.menu}
              className={`rounded-md border-2 ${theme.border} ${theme.bg} overflow-hidden shadow-xs`}
            >
              <div className={`flex items-center justify-between gap-2 px-2.5 py-1.5 ${theme.headerBg} ${theme.headerText}`}>
                <h4 className="text-[12.5px] font-bold tracking-tight">{group.menu} Menu</h4>
                <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${theme.badge}`}>
                  {group.screens.length}
                </span>
              </div>

              <div className="p-2 space-y-2">
                {group.screens.map((sec) => (
                  <div key={sec.screen} className="rounded border border-slate-200 bg-white overflow-hidden">
                    <div className="px-2 py-1 bg-slate-50 border-b border-slate-200 text-[11px] font-bold text-slate-800">
                      {sec.screen}
                    </div>
                    <table className="w-full text-left border-collapse text-[10.5px] leading-snug">
                      <tbody className="divide-y divide-slate-100 align-top">
                        {sec.rows.map((r) => (
                          <tr key={r.item} className="hover:bg-slate-50">
                            <td className="py-1 pl-2 pr-1.5 font-semibold text-slate-900 w-[34%]">
                              {r.item}
                            </td>
                            <td className="py-1 pr-2 text-slate-600">
                              {r.whatItDoes}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </div>
  );
};
