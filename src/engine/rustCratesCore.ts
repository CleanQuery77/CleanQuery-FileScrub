import { getExtraFormatReaderFiles } from './rustFormatReaders';
import { getFormatWritersRustFile } from './rustFormatWriters';

export function getRootCargoToml(): string {
  return `[workspace]
resolver = "2"
members = [
    "crates/cleanquery-core",
    "crates/cleanquery-config",
    "crates/cleanquery-audit",
    "crates/cleanquery-formats",
    "crates/cleanquery-rules",
    "crates/cleanquery-engine",
    "crates/cleanquery-cli",
    "crates/cleanquery-desktop",
]
default-members = ["crates/cleanquery-desktop"]

[workspace.package]
version = "0.1.0"
edition = "2021"
license = "MIT"
authors = ["CleanQuery-FileScrub Team"]

[workspace.dependencies]
apache-avro = "0.17"
arrow-array = "53"
arrow-cast = "53"
arrow-ipc = "53"
arrow-schema = "53"
bzip2-rs = "0.1"
calamine = "0.27"
chrono = { version = "0.4", features = ["serde"] }
clap = { version = "4", features = ["derive"] }
csv = "1"
eframe = "0.29"
egui = "0.29"
flate2 = "1"
hex = "0.4"
image = { version = "0.25", default-features = false, features = ["png", "jpeg", "bmp"] }
orc-rust = "0.5"
parquet = "53"
quick-xml = "0.37"
regex = "1"
rfd = "0.15"
rusqlite = { version = "0.32", features = ["bundled"] }
rust_xlsxwriter = { version = "0.79", features = ["constant_memory"] }
ruzstd = { version = "0.7", features = ["std"] }
serde = { version = "1", features = ["derive"] }
serde_json = "1"
sha2 = "0.10"
thiserror = "1"
toml = "0.8"
uuid = { version = "1", features = ["v4", "serde"] }
zip = { version = "~2.5", default-features = false, features = ["deflate"] }
`;
}

export function getReadmeMd(): string {
  return `# CleanQuery-FileScrub — Pure Rust Windows MDI Workbench

A local-first, config-enforced, hash-chain-audited data profiling, validation, casting, and cleaning engine with a **pure Rust native Windows MDI desktop app** (\`eframe\`/\`egui\`/\`rfd\` — zero Node.js, Electron, WebView, or JavaScript).

## Requirements

- Rust 1.78+ (install via [rustup](https://rustup.rs/))
- On Windows, the native desktop app builds straight to a standalone GUI executable with no console popup in release mode.

## Quick Start — Windows MDI Desktop App (Pure Rust)

\`\`\`bash
# Build & launch the CleanQuery-FileScrub MDI Desktop App (default member)
cargo run --release
\`\`\`

Or build the standalone executable once and double-click it:

\`\`\`bash
cargo build --release
# Output: target\\release\\cleanquery-filescrub-desktop.exe
\`\`\`

Native Apache Parquet row-by-row decoding is **enabled by default** — no extra \`--features\` flag needed.

The desktop app includes classic **top menus** (**File**, **Validation**, **Output**, **Governance**, **About**) with no left sidebar and no Window menu. Every child form opens **maximized inside the parent MDI window** with large, readable fonts and controls configurable right inside **Engine Config**. Navigation between child forms is strictly via the top MDI menus.

Developer branding images live in \`crates/cleanquery-desktop/assets/\` (replace them inside RustRover and rebuild — end users cannot upload images). The **About** menu contains **About CleanQuery-FileScrub** and **About Us**.

1. Ingest & Queue (mandatory Step 1 Rule Template selector + column mismatch modal)
2. File Health Check
3. File Summary & Column Profile (with PII masking toggle)
4. Primary Key & Custom Checks
5. Schema & Type Casting (lossy approval + live 6-row preview + template auto-save)
6. Export Cleaned File (atomic \`.tmp\` + \`fsync\` + rename + SHA-256 manifest)
7. Overall Run Report
8. Audit Log Viewer (with SHA-256 hash-chain verifier)
9. Engine Config (\`cleanquery-filescrub.toml\` editor + UI font & button size controls)
10. About CleanQuery-FileScrub & About Us (developer-managed branding)

## CLI & Local Web Console Commands

You can also run the headless CLI crate (\`cleanquery-cli\`) against the exact same engine:

\`\`\`bash
# Inspect a file
cargo run --release -p cleanquery-cli -- inspect sample_data/orders_sample.csv

# Run the full pipeline
cargo run --release -p cleanquery-cli -- run \\
  --file sample_data/orders_sample.csv \\
  --config cleanquery-filescrub.toml \\
  --out ./output \\
  --format csv

# Run with a rule template (warns on column mismatch; continue/overwrite or abort)
cargo run --release -p cleanquery-cli -- run \\
  --file sample_data/orders_sample.csv \\
  --template templates/orders_sample_template.json \\
  --config cleanquery-filescrub.toml \\
  --out ./output

# Generate 2,000-row GOOD & BAD sample files (with 5-level nesting) for ALL supported formats
cargo run --release -p cleanquery-cli -- generate-samples --out sample_data --rows 2000

# Verify tamper-evident SHA-256 hash chain in your audit log
cargo run --release -p cleanquery-cli -- audit-verify --log ./logs/cleanquery_filescrub_audit.ndjson

# Optional: launch the embedded HTTP workbench
cargo run --release -p cleanquery-cli -- serve --port 8787 --config cleanquery-filescrub.toml
\`\`\`

## Native Multi-Format Read & Cross-Format Export (Enabled by Default)

Full row-by-row decoding **and cross-format export** (import any format, export to any other format) are **enabled by default** via \`all-formats\` in both the Windows MDI desktop app and the CLI:
- **Delimited & Flat Files:** CSV, TSV, PSV, Fixed-Width / Mainframe Flat File (\`.dat\`, \`.fwf\`, \`.txt\`)
- **Semi-Structured:** JSON (\`.json\`), JSONL/NDJSON (\`.jsonl\`, \`.ndjson\`), XML (\`.xml\`)
- **Spreadsheets:** Excel & OpenDocument (\`.xlsx\`, \`.xlsm\`, \`.xlsb\`, \`.xls\`, \`.ods\` read via \`calamine\`, \`.xlsx\` write via \`rust_xlsxwriter\`)
- **Columnar & Lakehouse:** Parquet (\`.parquet\`, \`.pq\`), Avro (\`.avro\`), ORC (\`.orc\`), Arrow IPC / Feather (\`.arrow\`, \`.feather\`, \`.ipc\`), Delta Lake (\`_delta_log\`), Iceberg (\`metadata.json\`, \`.iceberg\`)
- **Embedded DB:** SQLite (\`.sqlite\`, \`.db\`, read & write via bundled \`rusqlite\`)
- **Compressed Streams:** Gzip (\`.gz\`), Zstd (\`.zst\`), BZip2 (\`.bz2\`), ZIP (\`.zip\`)

To disable optional binary readers/writers for a minimal text-only build, pass \`--no-default-features\`:

\`\`\`bash
cargo run --release --no-default-features
\`\`\`

## Workspace Architecture

| Crate | Responsibility |
|---|---|
| \`cleanquery-desktop\` | **Pure Rust Windows MDI desktop app** (\`eframe\`/\`egui\`/\`rfd\`) with File/Validation/Output/Governance/About menus and maximized child forms |
| \`cleanquery-core\` | Error taxonomy (\`ErrorCode\`, \`CleanQueryError\`), domain types, template schema, crash hook |
| \`cleanquery-config\` | \`cleanquery-filescrub.toml\` loading, bounds validation, immutable snapshot, RAM/batch derivation |
| \`cleanquery-audit\` | Pluggable \`AuditSink\`, producer-scoped \`FormAudit\`, PII masking, SHA-256 hash chain, \`LifecycleGuard\` |
| \`cleanquery-formats\` | Magic-byte sniffer, streaming SHA-256, CSV/TSV/PSV/Fixed-Width/JSON/JSONL/XML/Excel/Parquet/Avro/ORC/Arrow/Delta/Iceberg/SQLite/\`.gz\`/\`.zst\`/\`.bz2\`/\`.zip\` readers |
| \`cleanquery-rules\` | Composite PK checks, dedup policies, conditional/compare/regex/enum/length rules, lossy-safe type casting |
| \`cleanquery-engine\` | Single-read pipeline coordinator, atomic \`.tmp\` + \`fsync\` + rename exports, quarantine CSV, manifest sidecar, audit bundle |
| \`cleanquery-cli\` | Runnable \`cleanquery-filescrub\` CLI + embedded local CleanQuery-FileScrub HTTP workbench (\`serve\`) |

## Packaging & Distribution (Windows & macOS Installers)

The exported workspace includes \`Packager.toml\`, \`[package.metadata.packager]\` in \`crates/cleanquery-desktop/Cargo.toml\`, \`crates/cleanquery-desktop/assets/icon.png\`, and \`.github/workflows/release.yml\` so you can build end-user installers directly:

\`\`\`bash
cargo install cargo-packager --locked

# On Windows (produces .exe setup wizard + .msi installer in dist/)
cargo packager --config Packager.toml --release --formats nsis --formats wix

# On macOS (produces .app bundle + .dmg disk image in dist/)
cargo packager --config Packager.toml --release --formats app --formats dmg
\`\`\`

Or push this folder to GitHub and create a \`v*\` tag (or trigger **Release Installers** manually in Actions) to automatically build Windows and macOS installers on GitHub Releases.

## Core Non-Negotiables Preserved

1. **Strong Error Handling**: Typed \`thiserror\` errors with stable codes (\`E-CFG-*\`, \`E-ING-*\`, \`E-TPL-*\`, \`E-RUL-*\`, \`E-CST-*\`, \`E-AUD-*\`), quarantine dead-letter CSV, and panic crash hook flushing audit logs.
2. **Tamper-Evident Auditing**: Append-only \`.log\` and \`.ndjson\` sinks with rolling SHA-256 hash chain, PII masking, and \`APP_BOOT\` / \`APP_SHUTDOWN\` lifecycle entries.
3. **Config Governance**: \`cleanquery-filescrub.toml\` is validated before execution and frozen per run; source files are never modified; lossy conversions require explicit approval with a reason.
4. **Mandatory Template Guard**: Opening a file requires choosing a template option first. On column mismatch, CleanQuery-FileScrub warns and asks to continue/overwrite (bumping template version) or abort and exit cleanly.
`;
}

export function getCoreCrateFiles(): Record<string, string> {
  return {
    'crates/cleanquery-core/Cargo.toml': `[package]
name = "cleanquery-core"
version.workspace = true
edition.workspace = true
license.workspace = true

[dependencies]
serde.workspace = true
thiserror.workspace = true
uuid.workspace = true
`,
    'crates/cleanquery-core/src/lib.rs': `use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::sync::Arc;
use thiserror::Error;
use uuid::Uuid;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum ErrorCode {
    #[serde(rename = "E-CFG-001")]
    CfgOutOfBounds,
    #[serde(rename = "E-CFG-002")]
    CfgFileTooLarge,
    #[serde(rename = "E-CFG-003")]
    CfgInvalidFile,
    #[serde(rename = "E-ING-001")]
    IngestReadFailed,
    #[serde(rename = "E-ING-002")]
    IngestUnsupportedFormat,
    #[serde(rename = "E-ING-010")]
    IngestMultiFileSkipped,
    #[serde(rename = "E-TPL-001")]
    TemplateInvalid,
    #[serde(rename = "E-TPL-002")]
    TemplateColumnMismatch,
    #[serde(rename = "E-TPL-099")]
    TemplateAbortShutdown,
    #[serde(rename = "E-RUL-001")]
    RuleInvalidRegex,
    #[serde(rename = "E-RUL-002")]
    RulePkDuplicate,
    #[serde(rename = "E-CST-001")]
    CastTypeFailed,
    #[serde(rename = "E-CST-002")]
    CastLossyUnapproved,
    #[serde(rename = "E-EXP-001")]
    ExportWriteFailed,
    #[serde(rename = "E-AUD-001")]
    AuditWriteFailed,
}

impl ErrorCode {
    pub fn as_str(&self) -> &'static str {
        match self {
            ErrorCode::CfgOutOfBounds => "E-CFG-001",
            ErrorCode::CfgFileTooLarge => "E-CFG-002",
            ErrorCode::CfgInvalidFile => "E-CFG-003",
            ErrorCode::IngestReadFailed => "E-ING-001",
            ErrorCode::IngestUnsupportedFormat => "E-ING-002",
            ErrorCode::IngestMultiFileSkipped => "E-ING-010",
            ErrorCode::TemplateInvalid => "E-TPL-001",
            ErrorCode::TemplateColumnMismatch => "E-TPL-002",
            ErrorCode::TemplateAbortShutdown => "E-TPL-099",
            ErrorCode::RuleInvalidRegex => "E-RUL-001",
            ErrorCode::RulePkDuplicate => "E-RUL-002",
            ErrorCode::CastTypeFailed => "E-CST-001",
            ErrorCode::CastLossyUnapproved => "E-CST-002",
            ErrorCode::ExportWriteFailed => "E-EXP-001",
            ErrorCode::AuditWriteFailed => "E-AUD-001",
        }
    }
}

#[derive(Error, Debug)]
pub enum CleanQueryError {
    #[error("[{code:?}] {producer}: {message}")]
    Domain {
        code: ErrorCode,
        producer: String,
        message: String,
        recoverable: bool,
    },
    #[error("I/O error in {context}: {source}")]
    Io {
        context: String,
        #[source]
        source: std::io::Error,
    },
    #[error("Run cancelled or aborted by user: {0}")]
    Aborted(String),
}

impl CleanQueryError {
    pub fn domain(
        code: ErrorCode,
        producer: impl Into<String>,
        message: impl Into<String>,
        recoverable: bool,
    ) -> Self {
        Self::Domain {
            code,
            producer: producer.into(),
            message: message.into(),
            recoverable,
        }
    }

    pub fn code(&self) -> ErrorCode {
        match self {
            CleanQueryError::Domain { code, .. } => *code,
            CleanQueryError::Io { .. } => ErrorCode::IngestReadFailed,
            CleanQueryError::Aborted(_) => ErrorCode::TemplateAbortShutdown,
        }
    }
}

pub fn new_correlation_id(prefix: &str) -> String {
    let short = Uuid::new_v4().simple().to_string();
    format!("{prefix}-{}", &short[..8])
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
pub enum DataType {
    String,
    Int64,
    Float64,
    Decimal,
    Boolean,
    Date,
    Timestamp,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum OnCastFailure {
    RejectRow,
    CoerceNull,
    DefaultValue,
    KeepRaw,
    AbortRun,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RoundingMode {
    Round,
    Floor,
    Ceil,
    Truncate,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum DedupPolicy {
    #[default]
    None,
    KeepFirst,
    KeepLast,
    QuarantineAllDups,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ValidationRuleType {
    NotNull,
    Regex,
    MinMax,
    Enum,
    Length,
    Conditional,
    Compare,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomValidationRule {
    pub id: String,
    pub column: String,
    #[serde(rename = "type")]
    pub rule_type: ValidationRuleType,
    pub label: String,
    #[serde(default)]
    pub param_a: String,
    #[serde(default)]
    pub param_b: Option<String>,
    #[serde(default)]
    pub param_c: Option<String>,
    #[serde(default)]
    pub param_d: Option<String>,
    #[serde(default = "default_true")]
    pub enabled: bool,
}

fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TypeCastRule {
    pub column: String,
    #[serde(default)]
    pub rename_to: String,
    pub source_type: DataType,
    pub target_type: DataType,
    #[serde(default = "default_true")]
    pub enabled: bool,
    pub on_failure: OnCastFailure,
    #[serde(default)]
    pub fill_blanks: bool,
    #[serde(default)]
    pub default_value: String,
    #[serde(default = "default_true")]
    pub allow_lossy: bool,
    #[serde(default)]
    pub lossy_reason: String,
    #[serde(default = "default_rounding")]
    pub rounding_mode: RoundingMode,
    #[serde(default)]
    pub value_map: String,
    #[serde(default = "default_true")]
    pub trim_whitespace: bool,
    #[serde(default)]
    pub collapse_whitespace: bool,
    #[serde(default = "default_true")]
    pub strip_currency_and_commas: bool,
    #[serde(default = "default_dot")]
    pub decimal_separator: String,
    #[serde(default = "default_true")]
    pub paren_as_negative: bool,
    #[serde(default)]
    pub pad_width: usize,
    #[serde(default = "default_dec_places")]
    pub decimal_places: usize,
    #[serde(default)]
    pub thousands_separator: bool,
    #[serde(default)]
    pub prefix: String,
    #[serde(default)]
    pub suffix: String,
    #[serde(default = "default_auto")]
    pub date_format: String,
    #[serde(default)]
    pub custom_date_format: String,
    #[serde(default = "default_excel_epoch")]
    pub excel_date_epoch: String,
    #[serde(default = "default_true_tokens")]
    pub true_tokens: String,
    #[serde(default = "default_false_tokens")]
    pub false_tokens: String,
}

fn default_rounding() -> RoundingMode { RoundingMode::Round }
fn default_dot() -> String { ".".to_string() }
fn default_dec_places() -> usize { 2 }
fn default_auto() -> String { "auto".to_string() }
fn default_excel_epoch() -> String { "1900".to_string() }
fn default_true_tokens() -> String { "true,1,yes,y,t".to_string() }
fn default_false_tokens() -> String { "false,0,no,n,f".to_string() }

impl TypeCastRule {
    pub fn default_for(column: String, source_type: DataType) -> Self {
        Self {
            column,
            rename_to: String::new(),
            source_type,
            target_type: source_type,
            enabled: true,
            on_failure: OnCastFailure::CoerceNull,
            fill_blanks: false,
            default_value: String::new(),
            allow_lossy: true,
            lossy_reason: String::new(),
            rounding_mode: RoundingMode::Round,
            value_map: String::new(),
            trim_whitespace: true,
            collapse_whitespace: false,
            strip_currency_and_commas: true,
            decimal_separator: ".".to_string(),
            paren_as_negative: true,
            pad_width: 0,
            decimal_places: 2,
            thousands_separator: false,
            prefix: String::new(),
            suffix: String::new(),
            date_format: "auto".to_string(),
            custom_date_format: String::new(),
            excel_date_epoch: default_excel_epoch(),
            true_tokens: default_true_tokens(),
            false_tokens: default_false_tokens(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RuleTemplate {
    pub id: String,
    pub name: String,
    pub version: u32,
    #[serde(default)]
    pub description: String,
    pub created_at: String,
    pub updated_at: String,
    #[serde(default)]
    pub pk_columns: Vec<String>,
    #[serde(default)]
    pub dedup_policy: DedupPolicy,
    #[serde(default)]
    pub custom_rules: Vec<CustomValidationRule>,
    #[serde(default)]
    pub cast_rules: Vec<TypeCastRule>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CastSummary {
    pub total_rows: usize,
    pub clean_rows: usize,
    pub rejected_rows: usize,
    pub deduped_rows: usize,
    pub coerced_nulls: usize,
    pub defaulted_cells: usize,
    pub lossy_conversions: usize,
    pub lossy_by_column: BTreeMap<String, usize>,
    pub unacknowledged_lossy_columns: Vec<String>,
    pub column_errors: BTreeMap<String, usize>,
    pub aborted_at_row: Option<usize>,
    pub abort_reason: Option<String>,
}

/// Callback used by the panic crash hook to flush critical audit state.
pub fn install_crash_hook(on_crash: Arc<dyn Fn(String) + Send + Sync>) {
    let prev = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        on_crash(format!("Unhandled panic: {info}"));
        prev(info);
    }));
}
`,
  };
}

export function getConfigCrateFiles(): Record<string, string> {
  return {
    'crates/cleanquery-config/Cargo.toml': `[package]
name = "cleanquery-config"
version.workspace = true
edition.workspace = true
license.workspace = true

[dependencies]
cleanquery-core = { path = "../cleanquery-core" }
serde.workspace = true
toml.workspace = true
`,
    'crates/cleanquery-config/src/lib.rs': `use cleanquery_core::{CleanQueryError, ErrorCode};
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum AuditFormat {
    Readable,
    Ndjson,
}

fn default_ui_font_size() -> f32 {
    16.0
}

fn default_ui_button_scale() -> f32 {
    1.25
}

fn default_templates_dir() -> String {
    "./templates".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RuntimeConfig {
    pub max_ram_mb: u64,
    pub max_file_size_mb: u64,
    pub worker_threads: usize,
    pub yield_ms: u64,
    pub audit_dir: String,
    #[serde(default = "default_templates_dir")]
    pub templates_dir: String,
    pub audit_format: AuditFormat,
    pub audit_rotation_mb: u64,
    pub audit_retention_days: u64,
    pub audit_mask_pii: bool,
    pub spill_dir: String,
    pub quarantine_dir: String,
    pub strict_mode: bool,
    pub sample_preview_rows: usize,
    pub default_encoding: String,
    pub max_error_threshold: usize,
    pub read_only_source: bool,
    pub export_checksum_sidecar: bool,
    #[serde(default = "default_ui_font_size")]
    pub ui_font_size: f32,
    #[serde(default = "default_ui_button_scale")]
    pub ui_button_scale: f32,
}

impl Default for RuntimeConfig {
    fn default() -> Self {
        Self {
            max_ram_mb: 2048,
            max_file_size_mb: 5120,
            worker_threads: 4,
            yield_ms: 8,
            audit_dir: "./logs".to_string(),
            templates_dir: "./templates".to_string(),
            audit_format: AuditFormat::Ndjson,
            audit_rotation_mb: 50,
            audit_retention_days: 90,
            audit_mask_pii: true,
            spill_dir: "./spill".to_string(),
            quarantine_dir: "./quarantine".to_string(),
            strict_mode: false,
            sample_preview_rows: 100,
            default_encoding: "auto".to_string(),
            max_error_threshold: 5000,
            read_only_source: true,
            export_checksum_sidecar: true,
            ui_font_size: default_ui_font_size(),
            ui_button_scale: default_ui_button_scale(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConfigIssue {
    pub field: String,
    pub message: String,
}

impl RuntimeConfig {
    pub fn load_or_default(path: &Path) -> Result<Self, CleanQueryError> {
        if !path.exists() {
            return Ok(Self::default());
        }
        let text = std::fs::read_to_string(path).map_err(|source| CleanQueryError::Io {
            context: format!("reading config {}", path.display()),
            source,
        })?;
        let cfg: RuntimeConfig = toml::from_str(&text).map_err(|e| {
            CleanQueryError::domain(
                ErrorCode::CfgInvalidFile,
                "EngineConfig",
                format!("Invalid TOML config at {}: {e}", path.display()),
                false,
            )
        })?;
        cfg.ensure_valid()?;
        Ok(cfg)
    }

    pub fn save_toml(&self, path: &Path) -> Result<(), CleanQueryError> {
        if let Some(parent) = path.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent).map_err(|source| CleanQueryError::Io {
                    context: format!("creating config dir {}", parent.display()),
                    source,
                })?;
            }
        }
        let body = toml::to_string_pretty(self).map_err(|e| {
            CleanQueryError::domain(
                ErrorCode::CfgInvalidFile,
                "EngineConfig",
                format!("Failed to serialize TOML: {e}"),
                false,
            )
        })?;
        std::fs::write(path, body).map_err(|source| CleanQueryError::Io {
            context: format!("writing config {}", path.display()),
            source,
        })
    }

    pub fn validate(&self) -> Vec<ConfigIssue> {
        let mut issues = Vec::new();
        if self.max_ram_mb < 256 || self.max_ram_mb > 65_536 {
            issues.push(ConfigIssue {
                field: "max_ram_mb".to_string(),
                message: "Max RAM budget must be between 256 MB and 65,536 MB.".to_string(),
            });
        }
        if self.max_file_size_mb < 10 || self.max_file_size_mb > 5120 {
            issues.push(ConfigIssue {
                field: "max_file_size_mb".to_string(),
                message: "Max file size guard must be between 10 MB and 5,120 MB (5 GB).".to_string(),
            });
        }
        if self.worker_threads < 1 || self.worker_threads > 64 {
            issues.push(ConfigIssue {
                field: "worker_threads".to_string(),
                message: "Worker threads must be between 1 and 64.".to_string(),
            });
        }
        if self.audit_dir.trim().is_empty() {
            issues.push(ConfigIssue {
                field: "audit_dir".to_string(),
                message: "Audit directory cannot be empty.".to_string(),
            });
        }
        if self.ui_font_size < 13.0 || self.ui_font_size > 26.0 {
            issues.push(ConfigIssue {
                field: "ui_font_size".to_string(),
                message: "UI font size must be between 13 and 26 pt.".to_string(),
            });
        }
        if self.ui_button_scale < 1.0 || self.ui_button_scale > 1.8 {
            issues.push(ConfigIssue {
                field: "ui_button_scale".to_string(),
                message: "UI button scale must be between 1.0x and 1.8x.".to_string(),
            });
        }
        if self.spill_dir.trim().is_empty() {
            issues.push(ConfigIssue {
                field: "spill_dir".to_string(),
                message: "Spill directory cannot be empty.".to_string(),
            });
        }
        if self.quarantine_dir.trim().is_empty() {
            issues.push(ConfigIssue {
                field: "quarantine_dir".to_string(),
                message: "Quarantine directory cannot be empty.".to_string(),
            });
        }
        if self.templates_dir.trim().is_empty() {
            issues.push(ConfigIssue {
                field: "templates_dir".to_string(),
                message: "Templates directory cannot be empty.".to_string(),
            });
        }
        issues
    }

    pub fn ensure_valid(&self) -> Result<(), CleanQueryError> {
        let issues = self.validate();
        if let Some(first) = issues.first() {
            return Err(CleanQueryError::domain(
                ErrorCode::CfgOutOfBounds,
                "EngineConfig",
                format!("{}: {}", first.field, first.message),
                false,
            ));
        }
        Ok(())
    }

    pub fn chunk_size_bytes(&self) -> usize {
        let derived = (self.max_ram_mb * 1024 * 1024) / 256;
        derived.clamp(256 * 1024, 16 * 1024 * 1024) as usize
    }

    pub fn batch_rows(&self) -> usize {
        let derived = (self.max_ram_mb * 24) as usize;
        derived.clamp(4096, 131_072)
    }
}
`,
  };
}

export function getAuditCrateFiles(): Record<string, string> {
  return {
    'crates/cleanquery-audit/Cargo.toml': `[package]
name = "cleanquery-audit"
version.workspace = true
edition.workspace = true
license.workspace = true

[dependencies]
chrono.workspace = true
cleanquery-config = { path = "../cleanquery-config" }
cleanquery-core = { path = "../cleanquery-core" }
hex.workspace = true
regex.workspace = true
serde.workspace = true
serde_json.workspace = true
sha2.workspace = true
`,
    'crates/cleanquery-audit/src/lib.rs': `use chrono::Utc;
use cleanquery_config::{AuditFormat, RuntimeConfig};
use cleanquery_core::{new_correlation_id, CleanQueryError, ErrorCode};
use regex::Regex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "UPPERCASE")]
pub enum AuditSeverity {
    Info,
    Warn,
    Error,
    Critical,
    Action,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditEvent {
    pub seq: u64,
    pub timestamp: String,
    pub severity: AuditSeverity,
    pub producer: String,
    pub actor: String,
    pub correlation_id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error_code: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_path: Option<String>,
    pub message: String,
    pub prev_hash: String,
    pub hash: String,
}

pub fn mask_pii(input: &str) -> String {
    static EMAIL_RE: OnceLock<Regex> = OnceLock::new();
    static SSN_RE: OnceLock<Regex> = OnceLock::new();
    static CARD_RE: OnceLock<Regex> = OnceLock::new();

    let email_re = EMAIL_RE.get_or_init(|| Regex::new(r"(?i)([a-z0-9._%+-])[a-z0-9._%+-]*@([a-z0-9.-]+\\.[a-z]{2,})").unwrap());
    let ssn_re = SSN_RE.get_or_init(|| Regex::new(r"\\b\\d{3}-\\d{2}-(\\d{4})\\b").unwrap());
    let card_re = CARD_RE.get_or_init(|| Regex::new(r"\\b(?:\\d[ -]?){12,15}(\\d{4})\\b").unwrap());

    let s = email_re.replace_all(input, "$1***@$2").to_string();
    let s = ssn_re.replace_all(&s, "***-**-$1").to_string();
    card_re.replace_all(&s, "****-****-****-$1").to_string()
}

pub fn compute_event_hash(
    prev_hash: &str,
    seq: u64,
    timestamp: &str,
    severity: AuditSeverity,
    producer: &str,
    message: &str,
) -> String {
    let mut hasher = Sha256::new();
    hasher.update(prev_hash.as_bytes());
    hasher.update(b"|");
    hasher.update(seq.to_string().as_bytes());
    hasher.update(b"|");
    hasher.update(timestamp.as_bytes());
    hasher.update(b"|");
    hasher.update(format!("{severity:?}").as_bytes());
    hasher.update(b"|");
    hasher.update(producer.as_bytes());
    hasher.update(b"|");
    hasher.update(message.as_bytes());
    hex::encode(hasher.finalize())[..16].to_string()
}

pub trait AuditSink: Send + Sync {
    fn emit(&self, severity: AuditSeverity, producer: &str, actor: &str, cid: &str, code: Option<ErrorCode>, message: &str);
    fn events(&self) -> Vec<AuditEvent>;
    fn log_path(&self) -> &Path;
    fn set_active_file(&self, _file_name: Option<String>, _file_path: Option<String>) {}
}

struct SinkState {
    seq: u64,
    last_hash: String,
    active_file_name: Option<String>,
    active_file_path: Option<String>,
    events: Vec<AuditEvent>,
}

pub struct HashChainAuditSink {
    path: PathBuf,
    format: AuditFormat,
    mask_pii_enabled: bool,
    state: Mutex<SinkState>,
}

impl HashChainAuditSink {
    pub fn from_config(cfg: &RuntimeConfig) -> Result<Arc<Self>, CleanQueryError> {
        fs::create_dir_all(&cfg.audit_dir).map_err(|source| CleanQueryError::Io {
            context: format!("creating audit directory {}", cfg.audit_dir),
            source,
        })?;
        let ext = match cfg.audit_format {
            AuditFormat::Readable => "log",
            AuditFormat::Ndjson => "ndjson",
        };
        let path = PathBuf::from(&cfg.audit_dir).join(format!("cleanquery_filescrub_audit.{ext}"));
        let sink = Arc::new(Self {
            path,
            format: cfg.audit_format,
            mask_pii_enabled: cfg.audit_mask_pii,
            state: Mutex::new(SinkState {
                seq: 0,
                last_hash: "0000000000000000".to_string(),
                active_file_name: None,
                active_file_path: None,
                events: Vec::new(),
            }),
        });
        sink.emit(
            AuditSeverity::Info,
            "AppLifecycle",
            "System",
            &new_correlation_id("boot"),
            None,
            &format!(
                "APP_BOOT: CleanQuery-FileScrub initialized (RAM cap {} MB, max file {} MB, mask_pii={}).",
                cfg.max_ram_mb, cfg.max_file_size_mb, cfg.audit_mask_pii
            ),
        );
        Ok(sink)
    }

    fn append_disk(&self, ev: &AuditEvent) {
        if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(&self.path) {
            let line = match self.format {
                AuditFormat::Ndjson => serde_json::to_string(ev).unwrap_or_default(),
                AuditFormat::Readable => {
                    let file_ctx = match (&ev.file_name, &ev.file_path) {
                        (Some(n), Some(p)) => format!(" | file:{n} | path:{p}"),
                        (Some(n), None) => format!(" | file:{n}"),
                        (None, Some(p)) => format!(" | path:{p}"),
                        (None, None) => String::new(),
                    };
                    format!(
                        "{} [{:?}] {} ({}) {}{} {}\\n",
                        ev.timestamp,
                        ev.severity,
                        ev.producer,
                        ev.actor,
                        ev.error_code.as_deref().unwrap_or("-"),
                        file_ctx,
                        ev.message
                    )
                    .trim_end()
                    .to_string()
                }
            };
            let _ = writeln!(file, "{line}");
            let _ = file.flush();
        }
    }
}

impl AuditSink for HashChainAuditSink {
    fn emit(&self, severity: AuditSeverity, producer: &str, actor: &str, cid: &str, code: Option<ErrorCode>, message: &str) {
        let safe_msg = if self.mask_pii_enabled { mask_pii(message) } else { message.to_string() };
        let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        st.seq += 1;
        let ts = Utc::now().to_rfc3339();
        let prev = st.last_hash.clone();
        let hash = compute_event_hash(&prev, st.seq, &ts, severity, producer, &safe_msg);
        let ev = AuditEvent {
            seq: st.seq,
            timestamp: ts,
            severity,
            producer: producer.to_string(),
            actor: actor.to_string(),
            correlation_id: cid.to_string(),
            error_code: code.map(|c| c.as_str().to_string()),
            file_name: st.active_file_name.clone(),
            file_path: st.active_file_path.clone(),
            message: safe_msg,
            prev_hash: prev,
            hash: hash.clone(),
        };
        st.last_hash = hash;
        self.append_disk(&ev);
        st.events.push(ev);
    }

    fn events(&self) -> Vec<AuditEvent> {
        self.state.lock().unwrap_or_else(|e| e.into_inner()).events.clone()
    }

    fn log_path(&self) -> &Path {
        &self.path
    }

    fn set_active_file(&self, file_name: Option<String>, file_path: Option<String>) {
        let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
        st.active_file_name = file_name;
        st.active_file_path = file_path;
    }
}

#[derive(Clone)]
pub struct FormAudit {
    sink: Arc<dyn AuditSink>,
    producer: String,
    correlation_id: String,
}

impl FormAudit {
    pub fn new(sink: Arc<dyn AuditSink>, producer: impl Into<String>) -> Self {
        Self {
            sink,
            producer: producer.into(),
            correlation_id: new_correlation_id("job"),
        }
    }

    pub fn info(&self, msg: impl Into<String>) {
        self.sink.emit(AuditSeverity::Info, &self.producer, "Engine", &self.correlation_id, None, &msg.into());
    }

    pub fn action(&self, msg: impl Into<String>) {
        self.sink.emit(AuditSeverity::Action, &self.producer, "User", &self.correlation_id, None, &msg.into());
    }

    pub fn warn(&self, code: ErrorCode, msg: impl Into<String>) {
        self.sink.emit(AuditSeverity::Warn, &self.producer, "Engine", &self.correlation_id, Some(code), &msg.into());
    }

    pub fn error(&self, code: ErrorCode, msg: impl Into<String>) {
        self.sink.emit(AuditSeverity::Error, &self.producer, "Engine", &self.correlation_id, Some(code), &msg.into());
    }

    pub fn critical(&self, code: ErrorCode, msg: impl Into<String>) {
        self.sink.emit(AuditSeverity::Critical, &self.producer, "PanicHook", &self.correlation_id, Some(code), &msg.into());
    }
}

pub struct LifecycleGuard {
    sink: Arc<dyn AuditSink>,
}

impl LifecycleGuard {
    pub fn new(sink: Arc<dyn AuditSink>) -> Self {
        Self { sink }
    }
}

impl Drop for LifecycleGuard {
    fn drop(&mut self) {
        self.sink.emit(
            AuditSeverity::Info,
            "AppLifecycle",
            "System",
            &new_correlation_id("exit"),
            None,
            "APP_SHUTDOWN: CleanQuery-FileScrub stopped cleanly and flushed audit sink.",
        );
    }
}

/// Verifies the rolling SHA-256 hash chain of an exported .ndjson audit log.
pub fn verify_ndjson_chain(path: &Path) -> Result<(usize, bool, Option<String>), CleanQueryError> {
    let content = fs::read_to_string(path).map_err(|source| CleanQueryError::Io {
        context: format!("reading audit log {}", path.display()),
        source,
    })?;
    let mut expected_prev = "0000000000000000".to_string();
    let mut count = 0usize;
    for (idx, line) in content.lines().enumerate() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let ev: AuditEvent = serde_json::from_str(trimmed).map_err(|e| {
            CleanQueryError::domain(
                ErrorCode::AuditWriteFailed,
                "AuditVerify",
                format!("Invalid NDJSON line {}: {e}", idx + 1),
                false,
            )
        })?;
        if ev.prev_hash != expected_prev {
            return Ok((
                count,
                false,
                Some(format!("Chain break at seq {}: expected prev_hash {}, got {}", ev.seq, expected_prev, ev.prev_hash)),
            ));
        }
        let recomputed = compute_event_hash(&ev.prev_hash, ev.seq, &ev.timestamp, ev.severity, &ev.producer, &ev.message);
        if recomputed != ev.hash {
            return Ok((
                count,
                false,
                Some(format!("Tamper detected at seq {}: expected hash {}, got {}", ev.seq, recomputed, ev.hash)),
            ));
        }
        expected_prev = ev.hash;
        count += 1;
    }
    Ok((count, true, None))
}
`,
  };
}

export function getFormatsCrateFiles(): Record<string, string> {
  return {
    ...getExtraFormatReaderFiles(),
    ...getFormatWritersRustFile(),
    'crates/cleanquery-formats/Cargo.toml': `[package]
name = "cleanquery-formats"
version.workspace = true
edition.workspace = true
license.workspace = true

[features]
default = ["all-formats"]
all-formats = [
    "parquet-io",
    "excel-io",
    "avro-io",
    "arrow-io",
    "orc-io",
    "xml-io",
    "compression-io",
    "sqlite-io",
]
parquet-io = ["dep:parquet", "dep:arrow-array", "dep:arrow-schema"]
excel-io = ["dep:calamine", "dep:rust_xlsxwriter"]
avro-io = ["dep:apache-avro"]
arrow-io = ["dep:arrow-array", "dep:arrow-cast", "dep:arrow-ipc", "dep:arrow-schema"]
orc-io = ["dep:orc-rust", "arrow-io"]
xml-io = ["dep:quick-xml"]
compression-io = ["dep:ruzstd", "dep:bzip2-rs", "dep:zip"]
sqlite-io = ["dep:rusqlite"]

[dependencies]
apache-avro = { workspace = true, optional = true }
arrow-array = { workspace = true, optional = true }
arrow-cast = { workspace = true, optional = true }
arrow-ipc = { workspace = true, optional = true }
arrow-schema = { workspace = true, optional = true }
bzip2-rs = { workspace = true, optional = true }
calamine = { workspace = true, optional = true }
chrono.workspace = true
cleanquery-core = { path = "../cleanquery-core" }
csv.workspace = true
flate2.workspace = true
hex.workspace = true
orc-rust = { workspace = true, optional = true }
parquet = { workspace = true, optional = true }
quick-xml = { workspace = true, optional = true }
regex.workspace = true
rusqlite = { workspace = true, optional = true }
rust_xlsxwriter = { workspace = true, optional = true }
ruzstd = { workspace = true, optional = true }
serde.workspace = true
serde_json.workspace = true
sha2.workspace = true
uuid.workspace = true
zip = { workspace = true, optional = true }
`,
    'crates/cleanquery-formats/src/parquet_io.rs': `use cleanquery_core::{CleanQueryError, ErrorCode};
use parquet::file::reader::{FileReader, SerializedFileReader};
use std::fs::File;
use std::path::Path;

/// Reads an Apache Parquet file row-by-row into string rows.
/// Enabled by default (feature: \`parquet-io\`).
pub fn read_parquet_table(path: &Path) -> Result<(Vec<String>, Vec<Vec<String>>, usize), CleanQueryError> {
    let file = File::open(path).map_err(|source| CleanQueryError::Io {
        context: format!("opening parquet {}", path.display()),
        source,
    })?;
    let reader = SerializedFileReader::new(file).map_err(|e| {
        CleanQueryError::domain(
            ErrorCode::IngestReadFailed,
            "ParquetReader",
            format!("Invalid Parquet file: {e}"),
            false,
        )
    })?;
    let schema = reader.metadata().file_metadata().schema_descr();
    let headers: Vec<String> = (0..schema.num_columns())
        .map(|i| schema.column(i).name().to_string())
        .collect();

    let mut rows = Vec::new();
    let iter = reader.get_row_iter(None).map_err(|e| {
        CleanQueryError::domain(
            ErrorCode::IngestReadFailed,
            "ParquetReader",
            format!("Failed reading Parquet rows: {e}"),
            false,
        )
    })?;

    for row_res in iter {
        let row = row_res.map_err(|e| {
            CleanQueryError::domain(
                ErrorCode::IngestReadFailed,
                "ParquetReader",
                format!("Corrupt Parquet row: {e}"),
                false,
            )
        })?;
        let vals: Vec<String> = row
            .get_column_iter()
            .map(|(_, field)| match field {
                parquet::record::Field::Null => String::new(),
                parquet::record::Field::Date(days) => {
                    chrono::NaiveDate::from_ymd_opt(1970, 1, 1)
                        .and_then(|epoch| epoch.checked_add_signed(chrono::Duration::days(*days as i64)))
                        .map(|d| d.format("%Y-%m-%d").to_string())
                        .unwrap_or_else(|| days.to_string())
                }
                parquet::record::Field::TimestampMillis(ms) => {
                    chrono::DateTime::from_timestamp_millis(*ms)
                        .map(|dt| {
                            if dt.time() == chrono::NaiveTime::from_hms_opt(0, 0, 0).unwrap() {
                                dt.format("%Y-%m-%d").to_string()
                            } else {
                                dt.format("%Y-%m-%d %H:%M:%S%.3f").to_string()
                            }
                        })
                        .unwrap_or_else(|| ms.to_string())
                }
                parquet::record::Field::TimestampMicros(us) => {
                    chrono::DateTime::from_timestamp_micros(*us)
                        .map(|dt| {
                            if dt.time() == chrono::NaiveTime::from_hms_opt(0, 0, 0).unwrap() {
                                dt.format("%Y-%m-%d").to_string()
                            } else {
                                dt.format("%Y-%m-%d %H:%M:%S%.6f").to_string()
                            }
                        })
                        .unwrap_or_else(|| us.to_string())
                }
                other => {
                    let s = other.to_string();
                    if s == "null" {
                        String::new()
                    } else {
                        s.trim_matches('"').to_string()
                    }
                }
            })
            .collect();
        rows.push(vals);
    }
    let total = rows.len();
    Ok((headers, rows, total))
}

/// Reads Apache Parquet bytes (e.g. extracted from a .zip / .gz / .zst stream) via a temp file.
pub fn read_parquet_bytes(bytes: &[u8]) -> Result<(Vec<String>, Vec<Vec<String>>, usize), CleanQueryError> {
    let tmp_path = std::env::temp_dir().join(format!(
        "cleanquery_parquet_{}_{}.parquet",
        std::process::id(),
        chrono::Utc::now().timestamp_nanos_opt().unwrap_or(0)
    ));
    std::fs::write(&tmp_path, bytes).map_err(|source| CleanQueryError::Io {
        context: "writing temporary Parquet buffer".to_string(),
        source,
    })?;
    let res = read_parquet_table(&tmp_path);
    let _ = std::fs::remove_file(&tmp_path);
    res
}
`,
    'crates/cleanquery-formats/src/lib.rs': `#![allow(unused_imports, unused_variables, dead_code)]
#[cfg(feature = "arrow-io")]
pub mod arrow_io;
#[cfg(feature = "avro-io")]
pub mod avro_io;
#[cfg(feature = "compression-io")]
pub mod compression_io;
#[cfg(feature = "excel-io")]
pub mod excel_io;
#[cfg(feature = "orc-io")]
pub mod orc_io;
#[cfg(feature = "parquet-io")]
pub mod parquet_io;
#[cfg(feature = "sqlite-io")]
pub mod sqlite_io;
pub mod structured_io;
pub mod writers;
#[cfg(feature = "xml-io")]
pub mod xml_io;

use chrono::{NaiveDate, NaiveDateTime};
use cleanquery_core::{CleanQueryError, DataType, ErrorCode};
use flate2::read::MultiGzDecoder;
use regex::Regex;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::cell::RefCell;
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom};
use std::path::Path;
use std::rc::Rc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::OnceLock;
use std::time::Instant;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FormatInfo {
    pub id: String,
    pub label: String,
    pub rust_crate: String,
    pub parsed_live: bool,
    pub magic_bytes_hex: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ColumnProfile {
    pub name: String,
    pub index: usize,
    pub inferred_type: DataType,
    pub non_null_count: usize,
    pub null_count: usize,
    pub distinct_count: usize,
    pub min_length: usize,
    pub max_length: usize,
    pub min_numeric: Option<f64>,
    pub max_numeric: Option<f64>,
    pub leading_trailing_whitespace: usize,
    pub sample_values: Vec<String>,
    pub pii_suspect: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HealthCheckItem {
    pub id: String,
    pub name: String,
    pub category: String,
    pub status: String,
    pub detail: String,
    pub metric: String,
    pub remediation: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LoadedDataset {
    pub file_name: String,
    pub file_size_bytes: u64,
    pub sha256: String,
    pub format: FormatInfo,
    pub delimiter: String,
    pub has_bom: bool,
    pub line_ending: String,
    pub headers: Vec<String>,
    pub duplicate_headers: Vec<String>,
    pub ragged_rows: usize,
    pub rows: Vec<Vec<String>>,
    pub total_rows: usize,
    pub profiles: Vec<ColumnProfile>,
    pub health_checks: Vec<HealthCheckItem>,
}

#[derive(Debug, Clone)]
pub struct IngestProgressUpdate {
    pub stage: String,
    pub detail: String,
    pub percent: f32,
    pub bytes_read: u64,
    pub total_bytes: u64,
    pub rows_parsed: usize,
    pub elapsed_ms: u64,
}

pub fn sha256_file_with_progress<F>(
    path: &Path,
    cancel_flag: &AtomicBool,
    mut on_progress: F,
) -> Result<String, CleanQueryError>
where
    F: FnMut(u64, u64),
{
    if path.is_dir() {
        let mut hasher = Sha256::new();
        hasher.update(path.to_string_lossy().as_bytes());
        return Ok(hex::encode(hasher.finalize()));
    }
    let meta_len = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0);
    let file = File::open(path).map_err(|source| CleanQueryError::Io {
        context: format!("hashing {}", path.display()),
        source,
    })?;
    let mut reader = BufReader::with_capacity(1024 * 1024, file);
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 256 * 1024];
    let mut bytes_read = 0u64;
    let mut last_emit = 0u64;
    loop {
        if cancel_flag.load(Ordering::Relaxed) {
            return Err(CleanQueryError::domain(
                ErrorCode::IngestReadFailed,
                "IngestEngine",
                "Ingestion cancelled by operator.".to_string(),
                false,
            ));
        }
        let n = reader.read(&mut buf).map_err(|source| CleanQueryError::Io {
            context: format!("reading bytes for SHA-256 {}", path.display()),
            source,
        })?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        bytes_read += n as u64;
        if bytes_read.saturating_sub(last_emit) >= 4 * 1024 * 1024 || bytes_read == meta_len {
            last_emit = bytes_read;
            on_progress(bytes_read, meta_len);
        }
    }
    Ok(hex::encode(hasher.finalize()))
}

pub fn sha256_file(path: &Path) -> Result<String, CleanQueryError> {
    let cancel = AtomicBool::new(false);
    sha256_file_with_progress(path, &cancel, |_, _| {})
}

pub fn sniff_file_format(path: &Path) -> Result<FormatInfo, CleanQueryError> {
    let mut head = [0u8; 16];
    let n = if path.is_dir() {
        0
    } else {
        let mut f = File::open(path).map_err(|source| CleanQueryError::Io {
            context: format!("sniffing {}", path.display()),
            source,
        })?;
        f.read(&mut head).unwrap_or(0)
    };
    let slice = &head[..n];
    let magic_bytes_hex = slice.iter().map(|b| format!("{b:02X}")).collect::<Vec<_>>().join(" ");

    let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("").to_lowercase();
    let full_lower = path.to_string_lossy().to_lowercase();
    let is_delta = full_lower.contains("_delta_log") || (path.is_dir() && path.join("_delta_log").is_dir());
    let is_iceberg = name.ends_with(".iceberg") || name == "metadata.json";

    let (id, label, rust_crate, parsed_live) = if is_delta {
        ("delta", "Delta Lake Table", "serde_json + parquet", cfg!(feature = "parquet-io"))
    } else if is_iceberg {
        ("iceberg", "Apache Iceberg Table", "serde_json + parquet", cfg!(feature = "parquet-io"))
    } else if slice.starts_with(b"PAR1") || name.ends_with(".parquet") || name.ends_with(".pq") {
        ("parquet", "Apache Parquet", "parquet / arrow", cfg!(feature = "parquet-io"))
    } else if slice.starts_with(b"ARROW1") || name.ends_with(".arrow") || name.ends_with(".feather") || name.ends_with(".ipc") {
        ("arrow", "Apache Arrow IPC / Feather", "arrow-ipc + arrow-cast", cfg!(feature = "arrow-io"))
    } else if slice.starts_with(b"ORC") || name.ends_with(".orc") {
        ("orc", "Apache ORC", "orc-rust + arrow-cast", cfg!(feature = "orc-io"))
    } else if name.ends_with(".avro") || slice.starts_with(b"Obj\\x01") {
        ("avro", "Apache Avro", "apache-avro", cfg!(feature = "avro-io"))
    } else if name.ends_with(".xlsx") || name.ends_with(".xlsm") || name.ends_with(".xlsb") || name.ends_with(".xls") || name.ends_with(".ods") {
        ("excel", "Microsoft Excel / Spreadsheet", "calamine", cfg!(feature = "excel-io"))
    } else if slice.starts_with(&[0x1F, 0x8B]) || name.ends_with(".gz") {
        ("gzip", "Gzip Compressed Stream", "flate2", true)
    } else if slice.starts_with(&[0x28, 0xB5, 0x2F, 0xFD]) || name.ends_with(".zst") {
        ("zstd", "Zstd Compressed Stream", "ruzstd", cfg!(feature = "compression-io"))
    } else if slice.starts_with(b"BZh") || name.ends_with(".bz2") {
        ("bz2", "BZip2 Compressed Stream", "bzip2-rs", cfg!(feature = "compression-io"))
    } else if slice.starts_with(&[0x50, 0x4B, 0x03, 0x04]) && name.ends_with(".zip") {
        ("zip", "ZIP Archive", "zip", cfg!(feature = "compression-io"))
    } else if slice.starts_with(b"SQLite format 3") || name.ends_with(".sqlite") || name.ends_with(".db") {
        ("sqlite", "SQLite Database", "rusqlite (bundled)", cfg!(feature = "sqlite-io"))
    } else if name.ends_with(".xml") {
        ("xml", "XML Document", "quick-xml", cfg!(feature = "xml-io"))
    } else if name.ends_with(".tsv") {
        ("tsv", "Tab-Separated Values (TSV)", "csv", true)
    } else if name.ends_with(".psv") {
        ("psv", "Pipe-Separated Values (PSV)", "csv", true)
    } else if name.ends_with(".jsonl") || name.ends_with(".ndjson") {
        ("jsonl", "JSON Lines (NDJSON)", "serde_json", true)
    } else if name.ends_with(".json") {
        ("json", "JSON Document", "serde_json", true)
    } else if name.ends_with(".dat") || name.ends_with(".fwf") || name.ends_with(".txt") {
        ("fixed_width", "Fixed-Width / Flat File", "built-in parser", true)
    } else {
        ("csv", "Delimited Text (CSV)", "csv", true)
    };

    Ok(FormatInfo {
        id: id.to_string(),
        label: label.to_string(),
        rust_crate: rust_crate.to_string(),
        parsed_live,
        magic_bytes_hex,
    })
}

fn build_dataset(
    file_name: String,
    file_size_bytes: u64,
    sha256: String,
    format: FormatInfo,
    delimiter: String,
    has_bom: bool,
    line_ending: &str,
    headers: Vec<String>,
    rows: Vec<Vec<String>>,
    ragged_rows: usize,
) -> Result<LoadedDataset, CleanQueryError> {
    if headers.is_empty() {
        return Err(CleanQueryError::domain(
            ErrorCode::IngestReadFailed,
            "IntegrityCheck",
            "E-ING-004: File contains zero column headers and cannot be ingested.".to_string(),
            false,
        ));
    }
    let duplicate_headers = find_duplicates(&headers);
    if !duplicate_headers.is_empty() {
        return Err(CleanQueryError::domain(
            ErrorCode::IngestReadFailed,
            "IntegrityCheck",
            format!(
                "E-ING-008: Duplicate column header(s) detected: {}. File integrity check failed — cannot be ingested.",
                duplicate_headers.join(", ")
            ),
            false,
        ));
    }
    if ragged_rows > 0 {
        return Err(CleanQueryError::domain(
            ErrorCode::IngestReadFailed,
            "IntegrityCheck",
            format!("E-ING-005: Detected {ragged_rows} ragged/malformed row(s). File cannot be ingested."),
            false,
        ));
    }
    let profiles = profile_columns(&headers, &rows);
    let health_checks = run_health_checks(
        file_size_bytes,
        has_bom,
        line_ending,
        &headers,
        &duplicate_headers,
        ragged_rows,
        &profiles,
    );
    let total_rows = rows.len();
    Ok(LoadedDataset {
        file_name,
        file_size_bytes,
        sha256,
        format,
        delimiter,
        has_bom,
        line_ending: line_ending.to_string(),
        headers,
        duplicate_headers,
        ragged_rows,
        rows,
        total_rows,
        profiles,
        health_checks,
    })
}

fn validate_delimited_integrity(text: &str, delimiter: u8) -> Result<(), CleanQueryError> {
    if text.contains('\\0') {
        return Err(CleanQueryError::domain(
            ErrorCode::IngestReadFailed,
            "CsvIntegrity",
            "E-ING-007: Unexpected binary NUL byte detected in delimited text file. File cannot be ingested.".to_string(),
            false,
        ));
    }

    let bytes = text.as_bytes();
    let delim = delimiter;
    let mut in_quotes = false;
    let mut just_closed = false;
    let mut at_field_start = true;
    let mut quote_open_row: usize = 1;
    let mut current_row: usize = 1;
    let mut i = 0usize;

    while i < bytes.len() {
        let b = bytes[i];
        if in_quotes {
            if b == b'"' {
                if i + 1 < bytes.len() && bytes[i + 1] == b'"' {
                    i += 2;
                    continue;
                }
                in_quotes = false;
                just_closed = true;
            } else if b == b'\\n' {
                current_row += 1;
            }
            i += 1;
            continue;
        }

        if just_closed {
            if b == delim {
                just_closed = false;
                at_field_start = true;
                i += 1;
                continue;
            }
            if b == b'\\r' || b == b'\\n' {
                if b == b'\\r' && i + 1 < bytes.len() && bytes[i + 1] == b'\\n' {
                    i += 1;
                }
                just_closed = false;
                at_field_start = true;
                current_row += 1;
                i += 1;
                continue;
            }
            return Err(CleanQueryError::domain(
                ErrorCode::IngestReadFailed,
                "CsvIntegrity",
                format!(
                    "E-ING-006: Unbalanced or malformed quotation mark at row {current_row} (unexpected byte after closing quote). File cannot be ingested."
                ),
                false,
            ));
        }

        if b == b'"' {
            if at_field_start {
                in_quotes = true;
                quote_open_row = current_row;
                at_field_start = false;
            } else {
                return Err(CleanQueryError::domain(
                    ErrorCode::IngestReadFailed,
                    "CsvIntegrity",
                    format!(
                        "E-ING-006: Unbalanced quotation mark inside unquoted field at row {current_row}. File cannot be ingested."
                    ),
                    false,
                ));
            }
        } else if b == delim {
            at_field_start = true;
        } else if b == b'\\r' || b == b'\\n' {
            if b == b'\\r' && i + 1 < bytes.len() && bytes[i + 1] == b'\\n' {
                i += 1;
            }
            at_field_start = true;
            current_row += 1;
        } else {
            at_field_start = false;
        }
        i += 1;
    }

    if in_quotes {
        return Err(CleanQueryError::domain(
            ErrorCode::IngestReadFailed,
            "CsvIntegrity",
            format!(
                "E-ING-006: Unbalanced/unclosed quotation mark starting at row {quote_open_row}. File integrity check failed — cannot be ingested."
            ),
            false,
        ));
    }

    Ok(())
}

fn parse_text_table(
    format_hint: &str,
    bytes: &[u8],
) -> Result<(String, bool, String, Vec<String>, Vec<Vec<String>>, usize), CleanQueryError> {
    if bytes.is_empty() {
        return Err(CleanQueryError::domain(
            ErrorCode::IngestReadFailed,
            "TextReader",
            "E-ING-004: File is empty (0 bytes) and cannot be ingested.".to_string(),
            false,
        ));
    }
    let has_bom = bytes.starts_with(&[0xEF, 0xBB, 0xBF]);
    let slice = if has_bom { &bytes[3..] } else { bytes };
    let text = String::from_utf8_lossy(slice);
    let line_ending = detect_line_ending(&text).to_string();

    if format_hint == "jsonl" {
        let (headers, rows, ragged) = parse_jsonl(&text)?;
        return Ok(("JSONL".to_string(), has_bom, line_ending, headers, rows, ragged));
    }
    if format_hint == "json" {
        let (headers, rows, ragged) = structured_io::read_json_table(&text)?;
        return Ok(("JSON".to_string(), has_bom, line_ending, headers, rows, ragged));
    }
    if format_hint == "xml" {
        #[cfg(feature = "xml-io")]
        {
            let (headers, rows, ragged) = xml_io::read_xml_table(&text)?;
            return Ok(("XML".to_string(), has_bom, line_ending, headers, rows, ragged));
        }
        #[cfg(not(feature = "xml-io"))]
        {
            return Err(CleanQueryError::domain(
                ErrorCode::IngestReadFailed,
                "XmlReader",
                "Rebuild with --features xml-io to parse XML files.".to_string(),
                false,
            ));
        }
    }
    if format_hint == "fixed_width" {
        let first_line = text.lines().next().unwrap_or("");
        let has_delim = [',', '\\t', '|', ';']
            .iter()
            .any(|d| first_line.chars().filter(|c| c == d).count() >= 1);
        if !has_delim {
            let (headers, rows, ragged) = structured_io::read_fixed_width_table(&text)?;
            return Ok(("Fixed-Width".to_string(), has_bom, line_ending, headers, rows, ragged));
        }
    }

    let delim_byte = match format_hint {
        "tsv" => b'\\t',
        "psv" => b'|',
        _ => detect_delimiter(&text),
    };
    validate_delimited_integrity(&text, delim_byte)?;

    let delim_label = match delim_byte {
        b'\\t' => "TAB",
        b'|' => "|",
        b';' => ";",
        _ => ",",
    }
    .to_string();

    let mut rdr = csv::ReaderBuilder::new()
        .delimiter(delim_byte)
        .flexible(false)
        .has_headers(true)
        .from_reader(text.as_bytes());

    let headers: Vec<String> = rdr
        .headers()
        .map_err(|e| CleanQueryError::domain(ErrorCode::IngestReadFailed, "CsvReader", format!("E-ING-004: Header parse failed: {e}"), false))?
        .iter()
        .map(|s| s.trim().to_string())
        .collect();

    if headers.is_empty() || headers.iter().all(|h| h.is_empty()) {
        return Err(CleanQueryError::domain(
            ErrorCode::IngestReadFailed,
            "CsvReader",
            "E-ING-004: Delimited header row is empty. File cannot be ingested.".to_string(),
            false,
        ));
    }

    let mut rows = Vec::new();
    for (idx, rec) in rdr.records().enumerate() {
        let record = rec.map_err(|e| {
            CleanQueryError::domain(
                ErrorCode::IngestReadFailed,
                "CsvReader",
                format!("E-ING-005: Structural integrity error at data row {}: {e}. File cannot be ingested.", idx + 2),
                false,
            )
        })?;
        let row: Vec<String> = record.iter().map(|s| s.to_string()).collect();
        if row.len() != headers.len() {
            return Err(CleanQueryError::domain(
                ErrorCode::IngestReadFailed,
                "CsvReader",
                format!(
                    "E-ING-005: Row {} has {} field(s), expected {} to match header column count. File cannot be ingested.",
                    idx + 2,
                    row.len(),
                    headers.len()
                ),
                false,
            ));
        }
        rows.push(row);
    }

    Ok((delim_label, has_bom, line_ending, headers, rows, 0))
}

fn infer_inner_format(inner_name: &str) -> &'static str {
    let lower = inner_name.to_lowercase();
    if lower.ends_with(".parquet") || lower.ends_with(".pq") {
        "parquet"
    } else if lower.ends_with(".xlsx") || lower.ends_with(".xlsm") || lower.ends_with(".xlsb") || lower.ends_with(".xls") || lower.ends_with(".ods") {
        "excel"
    } else if lower.ends_with(".avro") {
        "avro"
    } else if lower.ends_with(".arrow") || lower.ends_with(".feather") || lower.ends_with(".ipc") {
        "arrow"
    } else if lower.ends_with(".orc") {
        "orc"
    } else if lower.ends_with(".xml") {
        "xml"
    } else if lower.ends_with(".jsonl") || lower.ends_with(".ndjson") {
        "jsonl"
    } else if lower.ends_with(".json") {
        "json"
    } else if lower.ends_with(".tsv") {
        "tsv"
    } else if lower.ends_with(".psv") {
        "psv"
    } else if lower.ends_with(".dat") || lower.ends_with(".fwf") || lower.ends_with(".txt") {
        "fixed_width"
    } else {
        "csv"
    }
}

fn decode_inner_bytes(
    inner_name: &str,
    bytes: &[u8],
    container_label: &str,
) -> Result<(String, bool, String, Vec<String>, Vec<Vec<String>>, usize), CleanQueryError> {
    match infer_inner_format(inner_name) {
        #[cfg(feature = "parquet-io")]
        "parquet" => {
            let (h, r, _) = parquet_io::read_parquet_bytes(bytes)?;
            Ok((format!("{container_label}/Parquet"), false, "Binary/NA".to_string(), h, r, 0))
        }
        #[cfg(feature = "excel-io")]
        "excel" => {
            let (h, r, _) = excel_io::read_excel_bytes(bytes, inner_name)?;
            Ok((format!("{container_label}/Excel"), false, "Binary/NA".to_string(), h, r, 0))
        }
        #[cfg(feature = "avro-io")]
        "avro" => {
            let (h, r, _) = avro_io::read_avro_bytes(bytes)?;
            Ok((format!("{container_label}/Avro"), false, "Binary/NA".to_string(), h, r, 0))
        }
        #[cfg(feature = "arrow-io")]
        "arrow" => {
            let (h, r, _) = arrow_io::read_arrow_ipc_bytes(bytes)?;
            Ok((format!("{container_label}/Arrow"), false, "Binary/NA".to_string(), h, r, 0))
        }
        #[cfg(feature = "orc-io")]
        "orc" => {
            let (h, r, _) = orc_io::read_orc_bytes(bytes)?;
            Ok((format!("{container_label}/ORC"), false, "Binary/NA".to_string(), h, r, 0))
        }
        hint => {
            let (delim, bom, eol, h, r, ragged) = parse_text_table(hint, bytes)?;
            Ok((format!("{container_label}/{delim}"), bom, eol, h, r, ragged))
        }
    }
}

#[derive(Default)]
struct StreamCsvState {
    bytes_read: u64,
    in_quotes: bool,
    just_closed: bool,
    at_field_start: bool,
    quote_open_row: usize,
    current_row: usize,
    pending_cr: bool,
    prev_quote_in_quotes: bool,
}

struct StreamingCsvIntegrityReader<'a, R: Read> {
    inner: R,
    delim: u8,
    state: Rc<RefCell<StreamCsvState>>,
    cancel_flag: &'a AtomicBool,
}

impl<'a, R: Read> Read for StreamingCsvIntegrityReader<'a, R> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.cancel_flag.load(Ordering::Relaxed) {
            return Err(std::io::Error::new(
                std::io::ErrorKind::Interrupted,
                "Ingestion cancelled by operator.",
            ));
        }
        let n = self.inner.read(buf)?;
        if n == 0 {
            return Ok(0);
        }
        let mut st = self.state.borrow_mut();
        st.bytes_read += n as u64;
        for &b in &buf[..n] {
            if b == 0 {
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    "E-ING-007: Unexpected binary NUL byte detected in delimited text file. File cannot be ingested.",
                ));
            }
            if st.in_quotes {
                if st.prev_quote_in_quotes {
                    st.prev_quote_in_quotes = false;
                    if b == b'"' {
                        continue;
                    }
                    st.in_quotes = false;
                    st.just_closed = true;
                } else if b == b'"' {
                    st.prev_quote_in_quotes = true;
                    continue;
                } else {
                    if b == b'\\n' {
                        st.current_row += 1;
                    }
                    continue;
                }
            }

            if st.just_closed {
                if b == self.delim {
                    st.just_closed = false;
                    st.at_field_start = true;
                    continue;
                }
                if b == b'\\r' || b == b'\\n' {
                    if !(b == b'\\n' && st.pending_cr) {
                        st.current_row += 1;
                    }
                    st.pending_cr = b == b'\\r';
                    st.just_closed = false;
                    st.at_field_start = true;
                    continue;
                }
                return Err(std::io::Error::new(
                    std::io::ErrorKind::InvalidData,
                    format!(
                        "E-ING-006: Unbalanced or malformed quotation mark at row {} (unexpected byte after closing quote). File cannot be ingested.",
                        st.current_row
                    ),
                ));
            }

            if st.pending_cr && b != b'\\n' {
                st.pending_cr = false;
            }
            if b == b'"' {
                if st.at_field_start {
                    st.in_quotes = true;
                    st.quote_open_row = st.current_row;
                    st.at_field_start = false;
                } else {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::InvalidData,
                        format!(
                            "E-ING-006: Unbalanced quotation mark inside unquoted field at row {}. File cannot be ingested.",
                            st.current_row
                        ),
                    ));
                }
            } else if b == self.delim {
                st.at_field_start = true;
            } else if b == b'\\r' {
                st.pending_cr = true;
                st.at_field_start = true;
                st.current_row += 1;
            } else if b == b'\\n' {
                if !st.pending_cr {
                    st.current_row += 1;
                }
                st.pending_cr = false;
                st.at_field_start = true;
            } else {
                st.at_field_start = false;
            }
        }
        Ok(n)
    }
}

fn stream_read_delimited_file_with_progress<F>(
    path: &Path,
    format_hint: &str,
    total_bytes: u64,
    start: Instant,
    cancel_flag: &AtomicBool,
    on_progress: &mut F,
) -> Result<(String, bool, String, Vec<String>, Vec<Vec<String>>, usize), CleanQueryError>
where
    F: FnMut(IngestProgressUpdate),
{
    let mut f = File::open(path).map_err(|source| CleanQueryError::Io {
        context: format!("opening delimited file {}", path.display()),
        source,
    })?;
    let mut head_buf = vec![0u8; 64 * 1024];
    let head_n = f.read(&mut head_buf).map_err(|source| CleanQueryError::Io {
        context: format!("sampling header of {}", path.display()),
        source,
    })?;
    let head_slice = &head_buf[..head_n];
    let has_bom = head_slice.starts_with(&[0xEF, 0xBB, 0xBF]);
    let head_clean = if has_bom && head_slice.len() >= 3 {
        &head_slice[3..]
    } else {
        head_slice
    };
    let head_text = String::from_utf8_lossy(head_clean);
    let line_ending = detect_line_ending(&head_text).to_string();
    let delim_byte = match format_hint {
        "tsv" => b'\\t',
        "psv" => b'|',
        _ => detect_delimiter(&head_text),
    };
    let delim_label = match delim_byte {
        b'\\t' => "TAB",
        b'|' => "|",
        b';' => ";",
        _ => ",",
    }
    .to_string();

    f.seek(SeekFrom::Start(if has_bom { 3 } else { 0 })).map_err(|source| CleanQueryError::Io {
        context: format!("seeking {}", path.display()),
        source,
    })?;

    let state = Rc::new(RefCell::new(StreamCsvState {
        bytes_read: if has_bom { 3 } else { 0 },
        in_quotes: false,
        just_closed: false,
        at_field_start: true,
        quote_open_row: 1,
        current_row: 1,
        pending_cr: false,
        prev_quote_in_quotes: false,
    }));
    let stream_reader = StreamingCsvIntegrityReader {
        inner: BufReader::with_capacity(1024 * 1024, f),
        delim: delim_byte,
        state: state.clone(),
        cancel_flag,
    };

    let mut rdr = csv::ReaderBuilder::new()
        .delimiter(delim_byte)
        .flexible(false)
        .has_headers(true)
        .from_reader(stream_reader);

    let headers: Vec<String> = rdr
        .headers()
        .map_err(|e| CleanQueryError::domain(ErrorCode::IngestReadFailed, "CsvReader", format!("E-ING-004: Header parse failed: {e}"), false))?
        .iter()
        .map(|s| s.trim().to_string())
        .collect();

    if headers.is_empty() || headers.iter().all(|h| h.is_empty()) {
        return Err(CleanQueryError::domain(
            ErrorCode::IngestReadFailed,
            "CsvReader",
            "E-ING-004: Delimited header row is empty. File cannot be ingested.".to_string(),
            false,
        ));
    }

    let mut rows = Vec::new();
    for (idx, rec) in rdr.records().enumerate() {
        let record = rec.map_err(|e| {
            let msg = e.to_string();
            if msg.contains("E-ING-") || msg.contains("cancelled") {
                CleanQueryError::domain(ErrorCode::IngestReadFailed, "CsvIntegrity", msg, false)
            } else {
                CleanQueryError::domain(
                    ErrorCode::IngestReadFailed,
                    "CsvReader",
                    format!("E-ING-005: Structural integrity error at data row {}: {e}. File cannot be ingested.", idx + 2),
                    false,
                )
            }
        })?;
        let row: Vec<String> = record.iter().map(|s| s.to_string()).collect();
        if row.len() != headers.len() {
            return Err(CleanQueryError::domain(
                ErrorCode::IngestReadFailed,
                "CsvReader",
                format!(
                    "E-ING-005: Row {} has {} field(s), expected {} to match header column count. File cannot be ingested.",
                    idx + 2,
                    row.len(),
                    headers.len()
                ),
                false,
            ));
        }
        rows.push(row);
        if (idx + 1) % 15_000 == 0 {
            let b_read = state.borrow().bytes_read.min(total_bytes);
            let frac = 0.25 + (b_read as f32 / total_bytes.max(1) as f32) * 0.57;
            on_progress(IngestProgressUpdate {
                stage: "Stage 2/4 - Streaming Delimited Rows".to_string(),
                detail: format!(
                    "Parsed {} rows ({:.1} / {:.1} MB)...",
                    rows.len(),
                    b_read as f64 / (1024.0 * 1024.0),
                    total_bytes as f64 / (1024.0 * 1024.0)
                ),
                percent: frac.min(0.82),
                bytes_read: b_read,
                total_bytes,
                rows_parsed: rows.len(),
                elapsed_ms: start.elapsed().as_millis().max(1) as u64,
            });
        }
    }

    let final_st = state.borrow();
    if final_st.in_quotes && !final_st.prev_quote_in_quotes {
        return Err(CleanQueryError::domain(
            ErrorCode::IngestReadFailed,
            "CsvIntegrity",
            format!(
                "E-ING-006: Unbalanced/unclosed quotation mark starting at row {}. File integrity check failed — cannot be ingested.",
                final_st.quote_open_row
            ),
            false,
        ));
    }

    Ok((delim_label, has_bom, line_ending, headers, rows, 0))
}

fn stream_read_jsonl_file_with_progress<F>(
    path: &Path,
    total_bytes: u64,
    start: Instant,
    cancel_flag: &AtomicBool,
    on_progress: &mut F,
) -> Result<(bool, String, Vec<String>, Vec<Vec<String>>, usize), CleanQueryError>
where
    F: FnMut(IngestProgressUpdate),
{
    let file = File::open(path).map_err(|source| CleanQueryError::Io {
        context: format!("opening JSONL {}", path.display()),
        source,
    })?;
    let mut reader = BufReader::with_capacity(1024 * 1024, file);
    let mut headers: Vec<String> = Vec::new();
    let mut col_idx: HashMap<String, usize> = HashMap::new();
    let mut rows: Vec<Vec<String>> = Vec::new();
    let mut bytes_read = 0u64;
    let mut has_bom = false;
    let mut line_buf = String::new();
    let mut line_no = 0usize;
    let mut eol = "LF".to_string();

    loop {
        if line_no % 5_000 == 0 && cancel_flag.load(Ordering::Relaxed) {
            return Err(CleanQueryError::domain(
                ErrorCode::IngestReadFailed,
                "JsonlReader",
                "Ingestion cancelled by operator.".to_string(),
                false,
            ));
        }
        line_buf.clear();
        let n = reader.read_line(&mut line_buf).map_err(|source| CleanQueryError::Io {
            context: format!("reading JSONL line {}", line_no + 1),
            source,
        })?;
        if n == 0 {
            break;
        }
        bytes_read += n as u64;
        line_no += 1;
        if line_no == 1 && line_buf.ends_with("\\r\\n") {
            eol = "CRLF".to_string();
        }
        if line_buf.contains('\\0') {
            return Err(CleanQueryError::domain(
                ErrorCode::IngestReadFailed,
                "JsonlReader",
                "E-ING-007: Unexpected binary NUL byte detected in JSONL file.".to_string(),
                false,
            ));
        }
        let mut s = line_buf.as_str();
        if line_no == 1 && s.starts_with('\\u{feff}') {
            has_bom = true;
            s = &s['\\u{feff}'.len_utf8()..];
        }
        let trimmed = s.trim();
        if trimmed.is_empty() {
            continue;
        }
        match serde_json::from_str::<serde_json::Value>(trimmed) {
            Ok(serde_json::Value::Object(map)) => {
                for k in map.keys() {
                    if !col_idx.contains_key(k) {
                        let idx = headers.len();
                        col_idx.insert(k.clone(), idx);
                        headers.push(k.clone());
                    }
                }
                let mut row = vec![String::new(); headers.len()];
                for (k, v) in map {
                    if let Some(&idx) = col_idx.get(&k) {
                        row[idx] = match v {
                            serde_json::Value::Null => String::new(),
                            serde_json::Value::String(st) => st,
                            other => other.to_string(),
                        };
                    }
                }
                rows.push(row);
            }
            Ok(_) => {
                return Err(CleanQueryError::domain(
                    ErrorCode::IngestReadFailed,
                    "JsonlReader",
                    format!("E-ING-006: JSONL line {line_no} is not a JSON object. File cannot be ingested."),
                    false,
                ));
            }
            Err(e) => {
                return Err(CleanQueryError::domain(
                    ErrorCode::IngestReadFailed,
                    "JsonlReader",
                    format!("E-ING-006: Invalid or truncated JSONL at line {line_no}: {e}. File cannot be ingested."),
                    false,
                ));
            }
        }
        if rows.len() % 15_000 == 0 {
            let b_clamped = bytes_read.min(total_bytes);
            let frac = 0.25 + (b_clamped as f32 / total_bytes.max(1) as f32) * 0.57;
            on_progress(IngestProgressUpdate {
                stage: "Stage 2/4 - Streaming JSONL Records".to_string(),
                detail: format!("Parsed {} records ({:.1} / {:.1} MB)...", rows.len(), b_clamped as f64 / (1024.0 * 1024.0), total_bytes as f64 / (1024.0 * 1024.0)),
                percent: frac.min(0.82),
                bytes_read: b_clamped,
                total_bytes,
                rows_parsed: rows.len(),
                elapsed_ms: start.elapsed().as_millis().max(1) as u64,
            });
        }
    }

    if rows.is_empty() {
        return Err(CleanQueryError::domain(
            ErrorCode::IngestReadFailed,
            "JsonlReader",
            "E-ING-004: JSONL file contains zero records.".to_string(),
            false,
        ));
    }
    let width = headers.len();
    for r in &mut rows {
        if r.len() < width {
            r.resize(width, String::new());
        }
    }
    Ok((has_bom, eol, headers, rows, 0))
}

pub fn load_dataset_with_progress<F>(
    path: &Path,
    cancel_flag: &AtomicBool,
    mut on_progress: F,
) -> Result<LoadedDataset, CleanQueryError>
where
    F: FnMut(IngestProgressUpdate),
{
    let start = Instant::now();
    let meta = std::fs::metadata(path).map_err(|source| CleanQueryError::Io {
        context: format!("stating {}", path.display()),
        source,
    })?;
    let total_bytes = meta.len();
    if !path.is_dir() && total_bytes == 0 {
        return Err(CleanQueryError::domain(
            ErrorCode::IngestReadFailed,
            "IntegrityCheck",
            "E-ING-004: File is empty (0 bytes) and cannot be ingested.".to_string(),
            false,
        ));
    }
    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("unknown")
        .to_string();

    on_progress(IngestProgressUpdate {
        stage: "Stage 1/4 - Hashing Source Integrity (SHA-256)".to_string(),
        detail: format!("Scanning {file_name} ({:.1} MB)...", total_bytes as f64 / (1024.0 * 1024.0)),
        percent: 0.02,
        bytes_read: 0,
        total_bytes,
        rows_parsed: 0,
        elapsed_ms: 1,
    });

    let sha256 = sha256_file_with_progress(path, cancel_flag, |b_read, t_bytes| {
        let frac = (b_read as f32 / t_bytes.max(1) as f32) * 0.23;
        on_progress(IngestProgressUpdate {
            stage: "Stage 1/4 - Hashing Source Integrity (SHA-256)".to_string(),
            detail: format!("Hashed {:.1} / {:.1} MB...", b_read as f64 / (1024.0 * 1024.0), t_bytes as f64 / (1024.0 * 1024.0)),
            percent: (0.02 + frac).min(0.25),
            bytes_read: b_read,
            total_bytes: t_bytes,
            rows_parsed: 0,
            elapsed_ms: start.elapsed().as_millis().max(1) as u64,
        });
    })?;

    let format = sniff_file_format(path)?;
    on_progress(IngestProgressUpdate {
        stage: format!("Stage 2/4 - Reading {} ({})", format.label, format.rust_crate),
        detail: format!("Streaming records from {file_name}..."),
        percent: 0.26,
        bytes_read: total_bytes,
        total_bytes,
        rows_parsed: 0,
        elapsed_ms: start.elapsed().as_millis().max(1) as u64,
    });

    let (delimiter, has_bom, line_ending, headers, rows, ragged) = match format.id.as_str() {
        "parquet" => {
            #[cfg(feature = "parquet-io")]
            {
                let (h, r, _) = parquet_io::read_parquet_table(path)?;
                ("Columnar".to_string(), false, "Binary/NA".to_string(), h, r, 0)
            }
            #[cfg(not(feature = "parquet-io"))]
            {
                return Ok(unparsed_dataset(file_name, total_bytes, sha256, format, "Rebuild with --features parquet-io for row decoding."));
            }
        }
        "excel" => {
            #[cfg(feature = "excel-io")]
            {
                let (h, r, _) = excel_io::read_excel_table(path)?;
                ("Workbook".to_string(), false, "Binary/NA".to_string(), h, r, 0)
            }
            #[cfg(not(feature = "excel-io"))]
            {
                return Ok(unparsed_dataset(file_name, total_bytes, sha256, format, "Rebuild with --features excel-io to read Excel files."));
            }
        }
        "avro" => {
            #[cfg(feature = "avro-io")]
            {
                let (h, r, _) = avro_io::read_avro_table(path)?;
                ("Avro".to_string(), false, "Binary/NA".to_string(), h, r, 0)
            }
            #[cfg(not(feature = "avro-io"))]
            {
                return Ok(unparsed_dataset(file_name, total_bytes, sha256, format, "Rebuild with --features avro-io to read Avro files."));
            }
        }
        "arrow" => {
            #[cfg(feature = "arrow-io")]
            {
                let (h, r, _) = arrow_io::read_arrow_ipc_table(path)?;
                ("Arrow IPC".to_string(), false, "Binary/NA".to_string(), h, r, 0)
            }
            #[cfg(not(feature = "arrow-io"))]
            {
                return Ok(unparsed_dataset(file_name, total_bytes, sha256, format, "Rebuild with --features arrow-io to read Arrow/Feather files."));
            }
        }
        "orc" => {
            #[cfg(feature = "orc-io")]
            {
                let (h, r, _) = orc_io::read_orc_table(path)?;
                ("ORC".to_string(), false, "Binary/NA".to_string(), h, r, 0)
            }
            #[cfg(not(feature = "orc-io"))]
            {
                return Ok(unparsed_dataset(file_name, total_bytes, sha256, format, "Rebuild with --features orc-io to read ORC files."));
            }
        }
        "sqlite" => {
            #[cfg(feature = "sqlite-io")]
            {
                let (h, r, _, table_name) = sqlite_io::read_sqlite_table(path)?;
                (format!("SQLite:{table_name}"), false, "Binary/NA".to_string(), h, r, 0)
            }
            #[cfg(not(feature = "sqlite-io"))]
            {
                return Ok(unparsed_dataset(file_name, total_bytes, sha256, format, "Rebuild with --features sqlite-io to read SQLite databases."));
            }
        }
        "delta" => {
            #[cfg(feature = "parquet-io")]
            {
                let files = structured_io::collect_delta_parquet_files(path)?;
                let part_cnt = files.len().max(1);
                let mut headers = Vec::new();
                let mut rows = Vec::new();
                for (fi, f) in files.into_iter().enumerate() {
                    if cancel_flag.load(Ordering::Relaxed) {
                        return Err(CleanQueryError::domain(ErrorCode::IngestReadFailed, "DeltaReader", "Ingestion cancelled by operator.".to_string(), false));
                    }
                    let (h, mut r, _) = parquet_io::read_parquet_table(&f)?;
                    if headers.is_empty() {
                        headers = h;
                    }
                    rows.append(&mut r);
                    on_progress(IngestProgressUpdate {
                        stage: "Stage 2/4 - Reading Delta Lake Parquet Parts".to_string(),
                        detail: format!("Loaded part {}/{} ({} rows)...", fi + 1, part_cnt, rows.len()),
                        percent: 0.26 + ((fi + 1) as f32 / part_cnt as f32) * 0.56,
                        bytes_read: total_bytes,
                        total_bytes,
                        rows_parsed: rows.len(),
                        elapsed_ms: start.elapsed().as_millis().max(1) as u64,
                    });
                }
                ("Delta Lake".to_string(), false, "Binary/NA".to_string(), headers, rows, 0)
            }
            #[cfg(not(feature = "parquet-io"))]
            {
                return Ok(unparsed_dataset(file_name, total_bytes, sha256, format, "Rebuild with --features parquet-io to read Delta Lake tables."));
            }
        }
        "iceberg" => {
            #[cfg(feature = "parquet-io")]
            {
                let files = structured_io::collect_iceberg_parquet_files(path)?;
                let part_cnt = files.len().max(1);
                let mut headers = Vec::new();
                let mut rows = Vec::new();
                for (fi, f) in files.into_iter().enumerate() {
                    if cancel_flag.load(Ordering::Relaxed) {
                        return Err(CleanQueryError::domain(ErrorCode::IngestReadFailed, "IcebergReader", "Ingestion cancelled by operator.".to_string(), false));
                    }
                    let (h, mut r, _) = parquet_io::read_parquet_table(&f)?;
                    if headers.is_empty() {
                        headers = h;
                    }
                    rows.append(&mut r);
                    on_progress(IngestProgressUpdate {
                        stage: "Stage 2/4 - Reading Iceberg Parquet Parts".to_string(),
                        detail: format!("Loaded part {}/{} ({} rows)...", fi + 1, part_cnt, rows.len()),
                        percent: 0.26 + ((fi + 1) as f32 / part_cnt as f32) * 0.56,
                        bytes_read: total_bytes,
                        total_bytes,
                        rows_parsed: rows.len(),
                        elapsed_ms: start.elapsed().as_millis().max(1) as u64,
                    });
                }
                ("Iceberg".to_string(), false, "Binary/NA".to_string(), headers, rows, 0)
            }
            #[cfg(not(feature = "parquet-io"))]
            {
                return Ok(unparsed_dataset(file_name, total_bytes, sha256, format, "Rebuild with --features parquet-io to read Iceberg tables."));
            }
        }
        "gzip" => {
            let bytes = read_possibly_gzipped_with_progress(path, true, start, cancel_flag, &mut on_progress)?;
            let inner = file_name.trim_end_matches(".gz").trim_end_matches(".GZ");
            decode_inner_bytes(inner, &bytes, "GZIP")?
        }
        "zstd" => {
            #[cfg(feature = "compression-io")]
            {
                let (inner, bytes) = compression_io::decompress_zstd(path)?;
                decode_inner_bytes(&inner, &bytes, "ZSTD")?
            }
            #[cfg(not(feature = "compression-io"))]
            {
                return Ok(unparsed_dataset(file_name, total_bytes, sha256, format, "Rebuild with --features compression-io to decompress Zstd files."));
            }
        }
        "bz2" => {
            #[cfg(feature = "compression-io")]
            {
                let (inner, bytes) = compression_io::decompress_bzip2(path)?;
                decode_inner_bytes(&inner, &bytes, "BZ2")?
            }
            #[cfg(not(feature = "compression-io"))]
            {
                return Ok(unparsed_dataset(file_name, total_bytes, sha256, format, "Rebuild with --features compression-io to decompress BZip2 files."));
            }
        }
        "zip" => {
            #[cfg(feature = "compression-io")]
            {
                let (inner, bytes) = compression_io::extract_first_zip_entry(path)?;
                decode_inner_bytes(&inner, &bytes, "ZIP")?
            }
            #[cfg(not(feature = "compression-io"))]
            {
                return Ok(unparsed_dataset(file_name, total_bytes, sha256, format, "Rebuild with --features compression-io to extract ZIP archives."));
            }
        }
        "csv" | "tsv" | "psv" => {
            stream_read_delimited_file_with_progress(
                path,
                format.id.as_str(),
                total_bytes,
                start,
                cancel_flag,
                &mut on_progress,
            )?
        }
        "jsonl" => {
            let (bom, eol, h, r, rag) = stream_read_jsonl_file_with_progress(
                path,
                total_bytes,
                start,
                cancel_flag,
                &mut on_progress,
            )?;
            ("JSONL".to_string(), bom, eol, h, r, rag)
        }
        _ => {
            let raw_bytes = read_possibly_gzipped_with_progress(path, false, start, cancel_flag, &mut on_progress)?;
            parse_text_table(format.id.as_str(), &raw_bytes)?
        }
    };

    if cancel_flag.load(Ordering::Relaxed) {
        return Err(CleanQueryError::domain(
            ErrorCode::IngestReadFailed,
            "IngestEngine",
            "Ingestion cancelled by operator.".to_string(),
            false,
        ));
    }

    on_progress(IngestProgressUpdate {
        stage: "Stage 3/4 - Profiling Columns & Running Health Checks".to_string(),
        detail: format!("Profiling {} rows across {} columns...", rows.len(), headers.len()),
        percent: 0.86,
        bytes_read: total_bytes,
        total_bytes,
        rows_parsed: rows.len(),
        elapsed_ms: start.elapsed().as_millis().max(1) as u64,
    });

    build_dataset(file_name, total_bytes, sha256, format, delimiter, has_bom, &line_ending, headers, rows, ragged)
}

pub fn load_dataset(path: &Path) -> Result<LoadedDataset, CleanQueryError> {
    let cancel = AtomicBool::new(false);
    load_dataset_with_progress(path, &cancel, |_| {})
}

fn unparsed_dataset(
    file_name: String,
    file_size_bytes: u64,
    sha256: String,
    format: FormatInfo,
    remediation: &str,
) -> LoadedDataset {
    LoadedDataset {
        file_name,
        file_size_bytes,
        sha256,
        format,
        delimiter: "Binary".to_string(),
        has_bom: false,
        line_ending: "Binary/NA".to_string(),
        headers: vec![],
        duplicate_headers: vec![],
        ragged_rows: 0,
        rows: vec![],
        total_rows: 0,
        profiles: vec![],
        health_checks: vec![HealthCheckItem {
            id: "hc-bin".to_string(),
            name: "Binary Format Header Check".to_string(),
            category: "Encoding".to_string(),
            status: "warn".to_string(),
            detail: remediation.to_string(),
            metric: format!("{file_size_bytes} bytes"),
            remediation: remediation.to_string(),
        }],
    }
}

fn read_possibly_gzipped_with_progress<F>(
    path: &Path,
    is_gz: bool,
    start: Instant,
    cancel_flag: &AtomicBool,
    on_progress: &mut F,
) -> Result<Vec<u8>, CleanQueryError>
where
    F: FnMut(IngestProgressUpdate),
{
    let meta_len = std::fs::metadata(path).map(|m| m.len()).unwrap_or(0).max(1);
    let f = File::open(path).map_err(|source| CleanQueryError::Io {
        context: format!("opening {}", path.display()),
        source,
    })?;
    let mut out = Vec::new();
    let mut chunk = vec![0u8; 512 * 1024];
    let mut last_emit = 0usize;

    if is_gz {
        let mut decoder = MultiGzDecoder::new(BufReader::with_capacity(1024 * 1024, f));
        loop {
            if cancel_flag.load(Ordering::Relaxed) {
                return Err(CleanQueryError::domain(ErrorCode::IngestReadFailed, "GzipReader", "Ingestion cancelled by operator.".to_string(), false));
            }
            let n = decoder.read(&mut chunk).map_err(|source| CleanQueryError::Io {
                context: format!("decompressing gzip {}", path.display()),
                source,
            })?;
            if n == 0 {
                break;
            }
            out.extend_from_slice(&chunk[..n]);
            if out.len().saturating_sub(last_emit) >= 2 * 1024 * 1024 {
                last_emit = out.len();
                on_progress(IngestProgressUpdate {
                    stage: "Stage 2/4 - Decompressing Gzip Stream".to_string(),
                    detail: format!("Decompressed {:.1} MB...", out.len() as f64 / (1024.0 * 1024.0)),
                    percent: (0.26 + ((out.len() as f32 / (meta_len as f32 * 4.0)).min(0.55))).min(0.81),
                    bytes_read: (out.len() as u64).min(meta_len),
                    total_bytes: meta_len,
                    rows_parsed: 0,
                    elapsed_ms: start.elapsed().as_millis().max(1) as u64,
                });
            }
        }
    } else {
        let mut reader = BufReader::with_capacity(1024 * 1024, f);
        loop {
            if cancel_flag.load(Ordering::Relaxed) {
                return Err(CleanQueryError::domain(ErrorCode::IngestReadFailed, "TextReader", "Ingestion cancelled by operator.".to_string(), false));
            }
            let n = reader.read(&mut chunk).map_err(|source| CleanQueryError::Io {
                context: format!("reading {}", path.display()),
                source,
            })?;
            if n == 0 {
                break;
            }
            out.extend_from_slice(&chunk[..n]);
            if out.len().saturating_sub(last_emit) >= 2 * 1024 * 1024 {
                last_emit = out.len();
                let frac = (out.len() as f32 / meta_len as f32).min(1.0);
                on_progress(IngestProgressUpdate {
                    stage: "Stage 2/4 - Reading Source Text".to_string(),
                    detail: format!("Read {:.1} / {:.1} MB...", out.len() as f64 / (1024.0 * 1024.0), meta_len as f64 / (1024.0 * 1024.0)),
                    percent: (0.26 + frac * 0.45).min(0.75),
                    bytes_read: (out.len() as u64).min(meta_len),
                    total_bytes: meta_len,
                    rows_parsed: 0,
                    elapsed_ms: start.elapsed().as_millis().max(1) as u64,
                });
            }
        }
    }
    Ok(out)
}

fn detect_delimiter(text: &str) -> u8 {
    let first = text.lines().next().unwrap_or("");
    let candidates = [b',', b'\\t', b'|', b';'];
    candidates
        .into_iter()
        .max_by_key(|c| first.bytes().filter(|b| b == c).count())
        .unwrap_or(b',')
}

fn detect_line_ending(text: &str) -> &'static str {
    let crlf = text.contains("\\r\\n");
    let lf_only = text.replace("\\r\\n", "").contains('\\n');
    match (crlf, lf_only) {
        (true, true) => "Mixed",
        (true, false) => "CRLF",
        _ => "LF",
    }
}

fn parse_jsonl(text: &str) -> Result<(Vec<String>, Vec<Vec<String>>, usize), CleanQueryError> {
    if text.contains('\\0') {
        return Err(CleanQueryError::domain(
            ErrorCode::IngestReadFailed,
            "JsonlReader",
            "E-ING-007: Unexpected binary NUL byte detected in JSONL file.".to_string(),
            false,
        ));
    }
    let mut headers: Vec<String> = Vec::new();
    let mut header_set: HashSet<String> = HashSet::new();
    let mut objects: Vec<serde_json::Map<String, serde_json::Value>> = Vec::new();

    for (idx, line) in text.lines().enumerate() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        match serde_json::from_str::<serde_json::Value>(trimmed) {
            Ok(serde_json::Value::Object(map)) => {
                for k in map.keys() {
                    if header_set.insert(k.clone()) {
                        headers.push(k.clone());
                    }
                }
                objects.push(map);
            }
            Ok(_) => {
                return Err(CleanQueryError::domain(
                    ErrorCode::IngestReadFailed,
                    "JsonlReader",
                    format!("E-ING-006: JSONL line {} is not a JSON object. File cannot be ingested.", idx + 1),
                    false,
                ));
            }
            Err(e) => {
                return Err(CleanQueryError::domain(
                    ErrorCode::IngestReadFailed,
                    "JsonlReader",
                    format!("E-ING-006: Invalid or truncated JSONL at line {}: {e}. File cannot be ingested.", idx + 1),
                    false,
                ));
            }
        }
    }

    if objects.is_empty() {
        return Err(CleanQueryError::domain(
            ErrorCode::IngestReadFailed,
            "JsonlReader",
            "E-ING-004: JSONL file contains zero records.".to_string(),
            false,
        ));
    }

    let rows = objects
        .into_iter()
        .map(|m| {
            headers
                .iter()
                .map(|h| match m.get(h) {
                    None | Some(serde_json::Value::Null) => String::new(),
                    Some(serde_json::Value::String(s)) => s.clone(),
                    Some(v) => v.to_string(),
                })
                .collect()
        })
        .collect();

    Ok((headers, rows, 0))
}

fn find_duplicates(headers: &[String]) -> Vec<String> {
    let mut counts: HashMap<&str, usize> = HashMap::new();
    for h in headers {
        *counts.entry(h.as_str()).or_insert(0) += 1;
    }
    counts
        .into_iter()
        .filter(|(_, c)| *c > 1)
        .map(|(k, _)| k.to_string())
        .collect()
}

fn detect_pii(name: &str, samples: &[String]) -> Option<String> {
    static EMAIL_RE: OnceLock<Regex> = OnceLock::new();
    static SSN_RE: OnceLock<Regex> = OnceLock::new();
    let email_re = EMAIL_RE.get_or_init(|| Regex::new(r"(?i)^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$").unwrap());
    let ssn_re = SSN_RE.get_or_init(|| Regex::new(r"^\\d{3}-\\d{2}-\\d{4}$").unwrap());

    let lname = name.to_lowercase();
    if lname.contains("email") || samples.iter().any(|s| email_re.is_match(s)) {
        return Some("Email".to_string());
    }
    if lname.contains("ssn") || lname.contains("tax") || samples.iter().any(|s| ssn_re.is_match(s)) {
        return Some("SSN/Tax ID".to_string());
    }
    if lname.contains("phone") || lname.contains("mobile") {
        return Some("Phone".to_string());
    }
    if lname.contains("card") || lname.contains("pan") {
        return Some("Card-like".to_string());
    }
    None
}

fn infer_type(non_nulls: &[&str]) -> DataType {
    if non_nulls.is_empty() {
        return DataType::String;
    }
    let mut all_bool = true;
    let mut all_int = true;
    let mut all_float = true;
    let mut all_date = true;
    let mut all_ts = true;

    for raw in non_nulls {
        let s = raw.trim();
        let low = s.to_lowercase();
        if !matches!(low.as_str(), "true" | "false" | "1" | "0" | "yes" | "no" | "y" | "n") {
            all_bool = false;
        }
        let cleaned = s.replace([',', '$', '€', '£', '¥'], "");
        if cleaned.parse::<i64>().is_err() {
            all_int = false;
        }
        if cleaned.parse::<f64>().is_err() {
            all_float = false;
        }
        if NaiveDate::parse_from_str(s, "%Y-%m-%d").is_err()
            && NaiveDate::parse_from_str(s, "%m/%d/%Y").is_err()
        {
            all_date = false;
        }
        if chrono::DateTime::parse_from_rfc3339(s).is_err()
            && NaiveDateTime::parse_from_str(s, "%Y-%m-%d %H:%M:%S").is_err()
        {
            all_ts = false;
        }
    }

    if all_int {
        DataType::Int64
    } else if all_float {
        DataType::Float64
    } else if all_bool {
        DataType::Boolean
    } else if all_date {
        DataType::Date
    } else if all_ts {
        DataType::Timestamp
    } else {
        DataType::String
    }
}

pub fn profile_columns(headers: &[String], rows: &[Vec<String>]) -> Vec<ColumnProfile> {
    headers
        .iter()
        .enumerate()
        .map(|(index, name)| {
            let mut non_null_count = 0usize;
            let mut null_count = 0usize;
            let mut ws_count = 0usize;
            let mut min_len = usize::MAX;
            let mut max_len = 0usize;
            let mut min_num: Option<f64> = None;
            let mut max_num: Option<f64> = None;
            let mut distinct: HashSet<&str> = HashSet::new();
            let mut sample_values: Vec<String> = Vec::new();
            let mut non_null_refs: Vec<&str> = Vec::new();

            for row in rows {
                let cell = row.get(index).map(|s| s.as_str()).unwrap_or("");
                if cell.trim().is_empty() {
                    null_count += 1;
                    continue;
                }
                non_null_count += 1;
                if cell.trim().len() != cell.len() {
                    ws_count += 1;
                }
                let l = cell.chars().count();
                if l < min_len { min_len = l; }
                if l > max_len { max_len = l; }
                distinct.insert(cell);
                if non_null_refs.len() < 200 {
                    non_null_refs.push(cell);
                }
                if sample_values.len() < 5 && !sample_values.contains(&cell.to_string()) {
                    sample_values.push(cell.to_string());
                }
                let cleaned = cell.trim().replace([',', '$', '€', '£', '¥'], "");
                if let Ok(v) = cleaned.parse::<f64>() {
                    min_num = Some(min_num.map_or(v, |m| m.min(v)));
                    max_num = Some(max_num.map_or(v, |m| m.max(v)));
                }
            }

            if min_len == usize::MAX {
                min_len = 0;
            }
            let inferred_type = infer_type(&non_null_refs);
            let pii_suspect = detect_pii(name, &sample_values);

            ColumnProfile {
                name: name.clone(),
                index,
                inferred_type,
                non_null_count,
                null_count,
                distinct_count: distinct.len(),
                min_length: min_len,
                max_length: max_len,
                min_numeric: min_num,
                max_numeric: max_num,
                leading_trailing_whitespace: ws_count,
                sample_values,
                pii_suspect,
            }
        })
        .collect()
}

pub fn run_health_checks(
    file_size_bytes: u64,
    has_bom: bool,
    line_ending: &str,
    headers: &[String],
    duplicate_headers: &[String],
    ragged_rows: usize,
    profiles: &[ColumnProfile],
) -> Vec<HealthCheckItem> {
    let mut checks = Vec::new();
    checks.push(HealthCheckItem {
        id: "hc-size".to_string(),
        name: "File Size Guard".to_string(),
        category: "Integrity".to_string(),
        status: if file_size_bytes > 0 { "pass" } else { "fail" }.to_string(),
        detail: if file_size_bytes > 0 { "File is non-empty and readable." } else { "File is 0 bytes." }.to_string(),
        metric: format!("{file_size_bytes} bytes"),
        remediation: "Confirm upstream export completed if 0 bytes.".to_string(),
    });
    checks.push(HealthCheckItem {
        id: "hc-bom".to_string(),
        name: "UTF-8 BOM Detection".to_string(),
        category: "Encoding".to_string(),
        status: if has_bom { "warn" } else { "pass" }.to_string(),
        detail: if has_bom { "UTF-8 BOM detected and stripped cleanly." } else { "No byte-order mark prefix present." }.to_string(),
        metric: if has_bom { "BOM present" } else { "Clean UTF-8" }.to_string(),
        remediation: "Export downstream UTF-8 without BOM when possible.".to_string(),
    });
    checks.push(HealthCheckItem {
        id: "hc-eol".to_string(),
        name: "Line Ending Consistency".to_string(),
        category: "Encoding".to_string(),
        status: if line_ending == "Mixed" { "warn" } else { "pass" }.to_string(),
        detail: format!("Detected line endings: {line_ending}."),
        metric: line_ending.to_string(),
        remediation: "Normalize line endings to LF before downstream ingestion.".to_string(),
    });
    checks.push(HealthCheckItem {
        id: "hc-dup-hdr".to_string(),
        name: "Header Uniqueness".to_string(),
        category: "Schema".to_string(),
        status: if duplicate_headers.is_empty() { "pass" } else { "fail" }.to_string(),
        detail: if duplicate_headers.is_empty() {
            format!("All {} column headers are unique.", headers.len())
        } else {
            format!("Duplicate headers found: {}", duplicate_headers.join(", "))
        },
        metric: format!("{} duplicates", duplicate_headers.len()),
        remediation: "Rename duplicate columns before applying templates.".to_string(),
    });
    checks.push(HealthCheckItem {
        id: "hc-ragged".to_string(),
        name: "Row Width Consistency".to_string(),
        category: "Structure".to_string(),
        status: if ragged_rows == 0 { "pass" } else { "fail" }.to_string(),
        detail: format!("{ragged_rows} row(s) did not match header column count."),
        metric: format!("{ragged_rows} ragged"),
        remediation: "Fix delimiter, quote, or column-count integrity errors before ingesting.".to_string(),
    });
    let pii_cols: Vec<String> = profiles.iter().filter_map(|p| p.pii_suspect.as_ref().map(|t| format!("{} ({t})", p.name))).collect();
    checks.push(HealthCheckItem {
        id: "hc-pii".to_string(),
        name: "PII Sensitivity Scan".to_string(),
        category: "Quality".to_string(),
        status: if pii_cols.is_empty() { "pass" } else { "warn" }.to_string(),
        detail: if pii_cols.is_empty() { "No obvious PII columns detected.".to_string() } else { format!("Detected: {}", pii_cols.join(", ")) },
        metric: format!("{} suspect", pii_cols.len()),
        remediation: "Keep audit_mask_pii = true in cleanquery-filescrub.toml.".to_string(),
    });
    checks
}

// Keep BufRead imported cleanly for future chunked streaming extensions
#[allow(dead_code)]
fn _unused_buf_read_marker<R: BufRead>(_r: R) {}
`,
  };
}
