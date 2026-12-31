export function getDesktopCrateFiles(): Record<string, string> {
  return {
    'crates/cleanquery-desktop/Cargo.toml': `[package]
name = "cleanquery-desktop"
version.workspace = true
edition.workspace = true
license.workspace = true
authors.workspace = true
description = "High-speed local data quality, schema casting, and audit workbench"

[[bin]]
name = "cleanquery-filescrub-desktop"
path = "src/main.rs"

[features]
default = ["all-formats"]
all-formats = ["cleanquery-formats/all-formats"]
parquet-io = ["cleanquery-formats/parquet-io"]

[dependencies]
chrono.workspace = true
cleanquery-audit = { path = "../cleanquery-audit" }
cleanquery-config = { path = "../cleanquery-config" }
cleanquery-core = { path = "../cleanquery-core" }
cleanquery-engine = { path = "../cleanquery-engine" }
cleanquery-formats = { path = "../cleanquery-formats" }
cleanquery-rules = { path = "../cleanquery-rules" }
eframe.workspace = true
egui.workspace = true
image.workspace = true
rfd.workspace = true
serde_json.workspace = true

[package.metadata.packager]
product-name = "CleanQuery-FileScrub"
identifier = "com.cleanquery.filescrub"
out-dir = "../../dist"
binaries-dir = "../../target/release"
before-packaging-command = "cargo build --release --workspace"
icons = ["assets/icon.png"]
resources = [
  "../../cleanquery-filescrub.toml",
  "../../sample_data",
  "../../templates",
]

[[package.metadata.packager.binaries]]
path = "cleanquery-filescrub-desktop"
main = true

[[package.metadata.packager.binaries]]
path = "cleanquery-filescrub"
main = false

[package.metadata.packager.nsis]
installer-mode = "currentUser"

[package.metadata.packager.wix]
languages = ["en-US"]

[package.metadata.packager.macos]
minimum-system-version = "11.0"
`,
    'crates/cleanquery-desktop/src/main.rs': `#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod app;

use app::CleanQueryApp;
use eframe::egui;

fn load_window_icon() -> Option<egui::IconData> {
    let bytes = include_bytes!("../assets/logo_square.png");
    let img = image::load_from_memory(bytes).ok()?.to_rgba8();
    let (width, height) = img.dimensions();
    Some(egui::IconData {
        rgba: img.into_raw(),
        width,
        height,
    })
}

fn main() -> eframe::Result<()> {
    let mut viewport = egui::ViewportBuilder::default()
        .with_title("CleanQuery-FileScrub — Data Quality MDI Workbench")
        .with_inner_size([1380.0, 840.0])
        .with_min_inner_size([980.0, 640.0])
        .with_maximized(true);
    if let Some(icon) = load_window_icon() {
        viewport = viewport.with_icon(icon);
    }

    let options = eframe::NativeOptions {
        viewport,
        ..Default::default()
    };

    eframe::run_native(
        "CleanQuery-FileScrub",
        options,
        Box::new(|cc| Ok(Box::new(CleanQueryApp::new(cc)))),
    )
}
`,
    'crates/cleanquery-desktop/src/app.rs': `#![allow(unused_imports, unused_variables, dead_code)]
use chrono::Utc;
use cleanquery_audit::{
    verify_ndjson_chain, AuditSeverity, AuditSink, FormAudit, HashChainAuditSink, LifecycleGuard,
};
use cleanquery_config::{AuditFormat, RuntimeConfig};
use cleanquery_core::{
    install_crash_hook, CustomValidationRule, DataType, DedupPolicy, ErrorCode, OnCastFailure,
    RoundingMode, RuleTemplate, TypeCastRule, ValidationRuleType,
};
use cleanquery_engine::{
    build_default_cast_rules, export_loaded_dataset_streaming, load_template, save_template,
    ExportProgressUpdate, PipelineResult,
};
use cleanquery_formats::{load_dataset_with_progress, IngestProgressUpdate, LoadedDataset};
use cleanquery_rules::{
    apply_cast_to_cell, execute_transform_with_progress, format_rejection_breakdown, lossy_warning,
    run_custom_rules, run_pk_check, validate_and_normalize_default, CastProgressUpdate,
    PkCheckResult, RuleCheckResult, TransformOutput,
};
use eframe::egui::{
    self, Color32, FontId, Pos2, Rect, RichText, Rounding, Stroke, TextStyle, TextureHandle,
    TextureOptions, Vec2,
};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc;
use std::sync::Arc;

// CleanQuery-FileScrub Emerald Green Brand Palette
const EMERALD_PRIMARY: Color32 = Color32::from_rgb(4, 120, 87); // #047857
const EMERALD_DARK: Color32 = Color32::from_rgb(6, 95, 70); // #065f46
const EMERALD_ACCENT: Color32 = Color32::from_rgb(16, 185, 129); // #10B981
const EMERALD_SOFT: Color32 = Color32::from_rgb(236, 253, 245); // #ecfdf5
const EMERALD_BORDER: Color32 = Color32::from_rgb(5, 150, 105); // #059669
const EMERALD_LIGHT_BORDER: Color32 = Color32::from_rgb(167, 243, 208); // #a7f3d0
const AMBER_TEXT: Color32 = Color32::from_rgb(180, 83, 9);
const AMBER_BG: Color32 = Color32::from_rgb(255, 251, 235);
const RED_TEXT: Color32 = Color32::from_rgb(185, 28, 28);
const RED_DARK: Color32 = Color32::from_rgb(127, 29, 29);
const SLATE_TEXT: Color32 = Color32::from_rgb(15, 23, 42);
const SLATE_MUTED: Color32 = Color32::from_rgb(71, 85, 105);
const SLATE_BORDER: Color32 = Color32::from_rgb(203, 213, 225);

// Developer-managed branding assets compiled straight into the executable.
// Replace files inside crates/cleanquery-desktop/assets/ in RustRover and rebuild.
const EMBEDDED_MDI_BG: &[u8] = include_bytes!("../assets/mdi_bg.png");
const EMBEDDED_BANNER: &[u8] = include_bytes!("../assets/banner.png");
const EMBEDDED_LOGO_HORIZONTAL: &[u8] = include_bytes!("../assets/logo_horizontal.png");
const EMBEDDED_LOGO_SQUARE: &[u8] = include_bytes!("../assets/logo_square.png");

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum FormKind {
    Ingest,
    Health,
    Summary,
    PkChecks,
    SchemaCast,
    Export,
    Report,
    Audit,
    Config,
    AboutApp,
    AboutUs,
    AboutArchitecture,
    AboutFileTypes,
    AboutHelp,
}

impl FormKind {
    fn title(&self) -> &'static str {
        match self {
            FormKind::Ingest => "Ingest & Queue",
            FormKind::Health => "File Health Check",
            FormKind::Summary => "File Summary & Column Profile",
            FormKind::PkChecks => "Primary Key & Custom Checks",
            FormKind::SchemaCast => "Schema & Type Casting",
            FormKind::Export => "Export Cleaned File",
            FormKind::Report => "Overall Run Report",
            FormKind::Audit => "Audit Log Viewer",
            FormKind::Config => "Engine Config",
            FormKind::AboutApp => "About CleanQuery-FileScrub",
            FormKind::AboutUs => "About Us",
            FormKind::AboutArchitecture => "Product Architecture",
            FormKind::AboutFileTypes => "Supported File Types",
            FormKind::AboutHelp => "Screen Help Guide",
        }
    }
}

struct BrandingAssets {
    mdi_bg: Option<TextureHandle>,
    banner: Option<TextureHandle>,
    logo_horizontal: Option<TextureHandle>,
    logo_square: Option<TextureHandle>,
}

impl BrandingAssets {
    fn load(ctx: &egui::Context) -> Self {
        Self {
            mdi_bg: load_texture_from_bytes(ctx, "cq_mdi_bg", EMBEDDED_MDI_BG),
            banner: load_texture_from_bytes(ctx, "cq_banner", EMBEDDED_BANNER),
            logo_horizontal: load_texture_from_bytes(ctx, "cq_logo_horiz", EMBEDDED_LOGO_HORIZONTAL),
            logo_square: load_texture_from_bytes(ctx, "cq_logo_sq", EMBEDDED_LOGO_SQUARE),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TemplateMode {
    Unset,
    Existing,
    New,
    None,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum HealthFilter {
    All,
    Fail,
    Warn,
    Pass,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum SummaryTab {
    Columns,
    Preview,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum AuditFilter {
    All,
    Action,
    Info,
    Warn,
    Error,
    Critical,
}

struct PendingMismatch {
    path: PathBuf,
    dataset: LoadedDataset,
    template_index: usize,
    missing_from_file: Vec<String>,
    extra_in_file: Vec<String>,
}

enum IngestWorkerMsg {
    Progress(IngestProgressUpdate),
    Finished {
        path: PathBuf,
        dataset: LoadedDataset,
        pk_result: Option<PkCheckResult>,
        rule_results: Vec<RuleCheckResult>,
    },
    Cancelled {
        path: PathBuf,
    },
    Error {
        path: PathBuf,
        message: String,
    },
}

enum CastWorkerMsg {
    Progress(CastProgressUpdate),
    Finished(String, Arc<TransformOutput>),
}

enum ExportWorkerMsg {
    Progress(ExportProgressUpdate),
    Done(Result<PipelineResult, String>),
}

pub struct CleanQueryApp {
    config: RuntimeConfig,
    config_draft: RuntimeConfig,
    config_path: PathBuf,
    config_notice: Option<String>,
    audit_sink: Arc<HashChainAuditSink>,
    _lifecycle: LifecycleGuard,
    branding: BrandingAssets,

    // Single maximized child form active inside the parent MDI window
    active_form: Option<FormKind>,

    // Templates
    templates: Vec<(PathBuf, RuleTemplate)>,
    template_mode: TemplateMode,
    selected_template_idx: usize,
    new_template_name: String,
    new_template_desc: String,
    active_template_idx: Option<usize>,

    // Active File Session
    active_path: Option<PathBuf>,
    dataset: Option<Arc<LoadedDataset>>,
    ingest_status: String,
    ingest_error: Option<String>,
    ingest_progress: f32,
    ingest_progress_info: Option<IngestProgressUpdate>,
    ingest_rx: Option<mpsc::Receiver<IngestWorkerMsg>>,
    ingest_cancel_flag: Option<Arc<AtomicBool>>,
    sample_gen_notice: Option<String>,
    pending_mismatch: Option<PendingMismatch>,

    // Rules & Casting State
    pk_columns: Vec<String>,
    dedup_policy: DedupPolicy,
    custom_rules: Vec<CustomValidationRule>,
    pk_result: Option<PkCheckResult>,
    rule_results: Vec<RuleCheckResult>,
    cast_rules: Vec<TypeCastRule>,
    selected_cast_col_idx: usize,
    cast_progress: Option<CastProgressUpdate>,
    cast_dirty_since_apply: bool,
    cast_rx: Option<mpsc::Receiver<CastWorkerMsg>>,
    cast_cancel_flag: Option<Arc<AtomicBool>>,
    cached_transform: Option<(String, Arc<TransformOutput>)>,

    // New Rule Form Inputs
    new_rule_col_idx: usize,
    new_rule_type: ValidationRuleType,
    new_rule_label: String,
    new_rule_param_a: String,
    new_rule_param_b: String,
    new_rule_param_c: String,
    new_rule_param_d: String,

    // Form Filters
    health_filter: HealthFilter,
    summary_tab: SummaryTab,
    summary_search: String,
    mask_pii_preview: bool,
    audit_filter: AuditFilter,
    audit_search: String,
    audit_verify_msg: Option<String>,

    // Export State
    export_format: String,
    export_out_dir: String,
    export_result: Option<PipelineResult>,
    export_notice: Option<String>,
    export_progress: Option<ExportProgressUpdate>,
    export_rx: Option<mpsc::Receiver<ExportWorkerMsg>>,
    export_cancel_flag: Option<Arc<AtomicBool>>,
}

impl CleanQueryApp {
    pub fn new(cc: &eframe::CreationContext<'_>) -> Self {
        let config_path = PathBuf::from("cleanquery-filescrub.toml");
        let config = RuntimeConfig::load_or_default(&config_path).unwrap_or_default();
        apply_cleanquery_theme(&cc.egui_ctx, config.ui_font_size, config.ui_button_scale);
        let branding = BrandingAssets::load(&cc.egui_ctx);

        let audit_sink = HashChainAuditSink::from_config(&config)
            .expect("Failed to initialize CleanQuery-FileScrub audit sink");
        let crash_sink = audit_sink.clone();
        install_crash_hook(Arc::new(move |msg| {
            FormAudit::new(crash_sink.clone(), "PanicHook").critical(ErrorCode::IngestReadFailed, msg);
        }));
        let lifecycle = LifecycleGuard::new(audit_sink.clone());

        let templates_dir = if config.templates_dir.trim().is_empty() {
            "templates"
        } else {
            config.templates_dir.trim()
        };
        let templates = load_all_templates(Path::new(templates_dir));

        Self {
            config_draft: config.clone(),
            config,
            config_path,
            config_notice: None,
            audit_sink,
            _lifecycle: lifecycle,
            branding,
            active_form: None,
            templates,
            template_mode: TemplateMode::Unset,
            selected_template_idx: 0,
            new_template_name: String::new(),
            new_template_desc: String::new(),
            active_template_idx: None,
            active_path: None,
            dataset: None,
            ingest_status: "Select a Rule Template option in Step 1 before opening a file.".to_string(),
            ingest_error: None,
            ingest_progress: 0.0,
            ingest_progress_info: None,
            ingest_rx: None,
            ingest_cancel_flag: None,
            sample_gen_notice: None,
            pending_mismatch: None,
            pk_columns: Vec::new(),
            dedup_policy: DedupPolicy::None,
            custom_rules: Vec::new(),
            pk_result: None,
            rule_results: Vec::new(),
            cast_rules: Vec::new(),
            selected_cast_col_idx: 0,
            cast_progress: None,
            cast_dirty_since_apply: false,
            cast_rx: None,
            cast_cancel_flag: None,
            cached_transform: None,
            new_rule_col_idx: 0,
            new_rule_type: ValidationRuleType::NotNull,
            new_rule_label: String::new(),
            new_rule_param_a: String::new(),
            new_rule_param_b: String::new(),
            new_rule_param_c: "not_null".to_string(),
            new_rule_param_d: String::new(),
            health_filter: HealthFilter::All,
            summary_tab: SummaryTab::Columns,
            summary_search: String::new(),
            mask_pii_preview: true,
            audit_filter: AuditFilter::All,
            audit_search: String::new(),
            audit_verify_msg: None,
            export_format: "csv".to_string(),
            export_out_dir: "./output".to_string(),
            export_result: None,
            export_notice: None,
            export_progress: None,
            export_rx: None,
            export_cancel_flag: None,
        }
    }

    fn is_template_ready(&self) -> bool {
        match self.template_mode {
            TemplateMode::Unset => false,
            TemplateMode::None => true,
            TemplateMode::Existing => self.selected_template_idx < self.templates.len(),
            TemplateMode::New => !self.new_template_name.trim().is_empty(),
        }
    }

    fn active_template_label(&self) -> Option<String> {
        self.active_template_idx
            .and_then(|idx| self.templates.get(idx))
            .map(|(_, t)| format!("{} v{}", t.name, t.version))
    }

    fn open_form(&mut self, kind: FormKind) {
        if self.active_form != Some(kind) {
            self.active_form = Some(kind);
            FormAudit::new(self.audit_sink.clone(), "MdiShell")
                .action(format!("Opened maximized form '{}'.", kind.title()));
        }
    }

    fn pick_and_load_file(&mut self, ctx: egui::Context) {
        if !self.is_template_ready() {
            self.ingest_status = "Please choose a Rule Template option in Step 1 first.".to_string();
            FormAudit::new(self.audit_sink.clone(), "IngestEngine")
                .warn(ErrorCode::TemplateInvalid, "Blocked file open: select a Rule Template option first.");
            return;
        }
        if let Some(path) = rfd::FileDialog::new()
            .add_filter(
                "Supported Data Files",
                &[
                    "csv", "tsv", "psv", "json", "jsonl", "ndjson", "xml",
                    "parquet", "pq", "xlsx", "xlsm", "xlsb", "xls", "ods",
                    "avro", "orc", "arrow", "feather", "ipc", "iceberg",
                    "sqlite", "db",
                    "gz", "zst", "bz2", "zip", "txt", "dat", "fwf",
                ],
            )
            .pick_file()
        {
            self.start_ingest_file(path, ctx);
        } else {
            FormAudit::new(self.audit_sink.clone(), "IngestEngine")
                .info("File open dialog cancelled by user (no file selected).");
        }
    }

    fn load_sample_file(&mut self, ctx: egui::Context) {
        if !self.is_template_ready() {
            let msg = "Please choose a Rule Template option in Step 1 first.".to_string();
            self.ingest_status = msg.clone();
            FormAudit::new(self.audit_sink.clone(), "IngestEngine")
                .warn(ErrorCode::TemplateInvalid, msg);
            return;
        }
        let sample = PathBuf::from("sample_data/orders_sample.csv");
        if sample.exists() {
            self.start_ingest_file(sample, ctx);
        } else {
            let msg = "sample_data/orders_sample.csv not found in working directory.".to_string();
            self.ingest_status = msg.clone();
            self.audit_sink.set_active_file(Some("orders_sample.csv".to_string()), Some(sample.display().to_string()));
            FormAudit::new(self.audit_sink.clone(), "IngestEngine")
                .warn(ErrorCode::IngestReadFailed, msg);
        }
    }

    fn generate_sample_suite(&mut self) {
        let out_dir = PathBuf::from("sample_data");
        match cleanquery_formats::writers::generate_all_sample_files(&out_dir, 2000) {
            Ok(files) => {
                let msg = format!(
                    "Generated {} sample files (2,000 rows each, good & bad, 5-level nested) in {}",
                    files.len(),
                    out_dir.display()
                );
                FormAudit::new(self.audit_sink.clone(), "IngestEngine").action(msg.clone());
                self.sample_gen_notice = Some(msg);
            }
            Err(e) => {
                let msg = format!("Sample generation failed: {e}");
                FormAudit::new(self.audit_sink.clone(), "IngestEngine")
                    .error(ErrorCode::IngestReadFailed, msg.clone());
                self.sample_gen_notice = Some(msg);
            }
        }
    }

    fn cancel_ingest(&self) {
        if let Some(flag) = &self.ingest_cancel_flag {
            flag.store(true, Ordering::Relaxed);
            FormAudit::new(self.audit_sink.clone(), "IngestEngine")
                .warn(ErrorCode::IngestReadFailed, "User requested cancellation of active ingestion.");
        }
    }

    fn start_ingest_file(&mut self, path: PathBuf, ctx: egui::Context) {
        let file_label = path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("file")
            .to_string();
        let file_path_str = path.display().to_string();

        // Always update active file context BEFORE any checks, logs, or worker spawn
        // so failures are attributed to the NEW file instead of a previously loaded file.
        self.audit_sink
            .set_active_file(Some(file_label.clone()), Some(file_path_str.clone()));

        if let Some(prev) = &self.ingest_cancel_flag {
            prev.store(true, Ordering::Relaxed);
            FormAudit::new(self.audit_sink.clone(), "IngestEngine")
                .warn(ErrorCode::IngestReadFailed, format!("Cancelled previous active ingest to start '{file_label}'."));
        }

        let meta_len = match std::fs::metadata(&path) {
            Ok(m) => m.len(),
            Err(err) => {
                let err_msg = format!("Cannot access file '{file_path_str}': {err}");
                self.ingest_progress = 0.0;
                self.ingest_progress_info = None;
                self.ingest_error = Some(err_msg.clone());
                self.ingest_status = err_msg.clone();
                self.dataset = None;
                self.active_path = None;
                FormAudit::new(self.audit_sink.clone(), "IngestEngine")
                    .error(ErrorCode::IngestReadFailed, err_msg);
                return;
            }
        };

        let max_bytes = self.config.max_file_size_mb.saturating_mul(1024 * 1024);
        if meta_len > max_bytes {
            let err_msg = format!(
                "File '{file_label}' ({meta_len} bytes) exceeds Max File Size Guard ({} MB) set in Engine Config.",
                self.config.max_file_size_mb
            );
            self.ingest_progress = 0.0;
            self.ingest_progress_info = None;
            self.ingest_error = Some(err_msg.clone());
            self.ingest_status = err_msg.clone();
            self.dataset = None;
            self.active_path = None;
            FormAudit::new(self.audit_sink.clone(), "IngestEngine")
                .error(ErrorCode::CfgFileTooLarge, err_msg);
            return;
        }

        let tpl_dir_audit = if self.config.templates_dir.trim().is_empty() {
            "templates"
        } else {
            self.config.templates_dir.trim()
        };
        match self.template_mode {
            TemplateMode::None => {
                FormAudit::new(self.audit_sink.clone(), "IngestEngine").info(format!(
                    "Pre-ingest template check for '{file_label}': No Template selected (ad-hoc run using auto-inferred column types)."
                ));
            }
            TemplateMode::Existing => {
                if let Some((tpl_path, tpl)) = self.templates.get(self.selected_template_idx) {
                    FormAudit::new(self.audit_sink.clone(), "IngestEngine").info(format!(
                        "Pre-ingest template check for '{file_label}': Existing Template — name='{}' (v{}), path='{}' ({} PK, {} rules, {} casts).",
                        tpl.name,
                        tpl.version,
                        tpl_path.display(),
                        tpl.pk_columns.len(),
                        tpl.custom_rules.len(),
                        tpl.cast_rules.len()
                    ));
                } else {
                    FormAudit::new(self.audit_sink.clone(), "IngestEngine").warn(
                        ErrorCode::TemplateInvalid,
                        format!("Pre-ingest template check for '{file_label}': Existing Template mode selected, but no template found in '{tpl_dir_audit}'."),
                    );
                }
            }
            TemplateMode::New => {
                let new_name = self.new_template_name.trim();
                let slug = slugify(new_name);
                let new_path = PathBuf::from(tpl_dir_audit).join(format!("{slug}.json"));
                let desc_part = if self.new_template_desc.trim().is_empty() {
                    String::new()
                } else {
                    format!(", description='{}'", self.new_template_desc.trim())
                };
                FormAudit::new(self.audit_sink.clone(), "IngestEngine").info(format!(
                    "Pre-ingest template check for '{file_label}': Create New Template — name='{new_name}', path='{}'{desc_part}.",
                    new_path.display()
                ));
            }
            TemplateMode::Unset => {
                FormAudit::new(self.audit_sink.clone(), "IngestEngine").warn(
                    ErrorCode::TemplateInvalid,
                    format!("Pre-ingest template check for '{file_label}': Template mode unset."),
                );
            }
        }

        FormAudit::new(self.audit_sink.clone(), "IngestEngine").info(format!(
            "Starting streaming ingest for '{file_label}' ({meta_len} bytes, RAM cap {} MB, max file {} MB).",
            self.config.max_ram_mb, self.config.max_file_size_mb
        ));

        let cancel_flag = Arc::new(AtomicBool::new(false));
        let worker_cancel = cancel_flag.clone();
        let (tx, rx) = mpsc::channel();
        self.ingest_cancel_flag = Some(cancel_flag);
        self.ingest_rx = Some(rx);
        self.ingest_error = None;
        self.ingest_progress = 0.01;
        self.ingest_status = format!("Starting streaming ingest for '{file_label}'...");
        self.ingest_progress_info = Some(IngestProgressUpdate {
            stage: "Stage 1/4 - Initializing Streaming Reader".to_string(),
            detail: format!("Opening {file_label}..."),
            percent: 0.01,
            bytes_read: 0,
            total_bytes: meta_len,
            rows_parsed: 0,
            elapsed_ms: 1,
        });

        let existing_tpl = if self.template_mode == TemplateMode::Existing {
            self.templates.get(self.selected_template_idx).map(|(_, t)| t.clone())
        } else {
            None
        };

        std::thread::spawn(move || {
            let started = std::time::Instant::now();
            match load_dataset_with_progress(&path, &worker_cancel, |p| {
                let _ = tx.send(IngestWorkerMsg::Progress(p));
                ctx.request_repaint();
            }) {
                Ok(ds) => {
                    if worker_cancel.load(Ordering::Relaxed) {
                        let _ = tx.send(IngestWorkerMsg::Cancelled { path });
                        ctx.request_repaint();
                        return;
                    }
                    let mut pk_result = None;
                    let mut rule_results = Vec::new();
                    let mismatch = existing_tpl.as_ref().is_some_and(|tpl| {
                        !tpl.cast_rules.is_empty()
                            && !ds.headers.is_empty()
                            && cleanquery_rules::check_template_compatibility(tpl, &ds.headers).has_mismatch()
                    });
                    if !mismatch && !ds.headers.is_empty() {
                        let _ = tx.send(IngestWorkerMsg::Progress(IngestProgressUpdate {
                            stage: "Stage 4/4 - Running Initial Primary Key & Rule Checks".to_string(),
                            detail: format!("Checking {} rows...", ds.total_rows),
                            percent: 0.93,
                            bytes_read: ds.file_size_bytes,
                            total_bytes: ds.file_size_bytes,
                            rows_parsed: ds.total_rows,
                            elapsed_ms: started.elapsed().as_millis().max(1) as u64,
                        }));
                        ctx.request_repaint();

                        let pk_cols: Vec<String> = if let Some(tpl) = &existing_tpl {
                            tpl.pk_columns
                                .iter()
                                .filter(|c| ds.headers.contains(*c))
                                .cloned()
                                .collect()
                        } else {
                            ds.headers.iter().take(1).cloned().collect()
                        };
                        if !pk_cols.is_empty() && !ds.rows.is_empty() {
                            pk_result = Some(run_pk_check(&ds, &pk_cols));
                        }
                        if let Some(tpl) = &existing_tpl {
                            if !tpl.custom_rules.is_empty() {
                                rule_results = run_custom_rules(&ds, &tpl.custom_rules);
                            }
                        }
                    }
                    let _ = tx.send(IngestWorkerMsg::Finished {
                        path,
                        dataset: ds,
                        pk_result,
                        rule_results,
                    });
                    ctx.request_repaint();
                }
                Err(e) => {
                    if worker_cancel.load(Ordering::Relaxed) || e.to_string().contains("cancelled") {
                        let _ = tx.send(IngestWorkerMsg::Cancelled { path });
                    } else {
                        let _ = tx.send(IngestWorkerMsg::Error { path, message: e.to_string() });
                    }
                    ctx.request_repaint();
                }
            }
        });
    }

    fn apply_loaded_dataset(
        &mut self,
        path: PathBuf,
        ds: LoadedDataset,
        pk_result: Option<PkCheckResult>,
        rule_results: Vec<RuleCheckResult>,
    ) {
        let log = FormAudit::new(self.audit_sink.clone(), "IngestEngine");
        self.audit_sink
            .set_active_file(Some(ds.file_name.clone()), Some(path.display().to_string()));
        let default_casts = build_default_cast_rules(&ds);

        if self.template_mode == TemplateMode::Existing && !ds.headers.is_empty() {
            if let Some((_, tpl)) = self.templates.get(self.selected_template_idx) {
                if !tpl.cast_rules.is_empty() {
                    let mismatch = cleanquery_rules::check_template_compatibility(tpl, &ds.headers);
                    if mismatch.has_mismatch() {
                        log.warn(
                            ErrorCode::TemplateColumnMismatch,
                            format!(
                                "Column mismatch between template '{}' v{} and '{}'. Awaiting user decision.",
                                tpl.name, tpl.version, ds.file_name
                            ),
                        );
                        self.ingest_progress = 0.0;
                        self.ingest_progress_info = None;
                        self.ingest_status = "Column mismatch detected — choose action in modal.".to_string();
                        self.pending_mismatch = Some(PendingMismatch {
                            path,
                            dataset: ds,
                            template_index: self.selected_template_idx,
                            missing_from_file: mismatch.missing_from_file,
                            extra_in_file: mismatch.extra_in_file,
                        });
                        return;
                    }
                }
                let merged_casts: Vec<TypeCastRule> = default_casts
                    .into_iter()
                    .map(|cur| match tpl.cast_rules.iter().find(|r| r.column == cur.column) {
                        Some(m) => {
                            let mut cloned = m.clone();
                            cloned.source_type = cur.source_type;
                            cloned
                        }
                        None => cur,
                    })
                    .collect();
                self.pk_columns = tpl.pk_columns.iter().filter(|c| ds.headers.contains(*c)).cloned().collect();
                self.dedup_policy = tpl.dedup_policy;
                self.custom_rules = tpl.custom_rules.clone();
                self.cast_rules = merged_casts;
                self.active_template_idx = Some(self.selected_template_idx);
            }
        } else if self.template_mode == TemplateMode::New && !ds.headers.is_empty() {
            let name = self.new_template_name.trim().to_string();
            let now = Utc::now().to_rfc3339();
            let pk = ds.headers.iter().take(1).cloned().collect::<Vec<_>>();
            let tpl = RuleTemplate {
                id: format!("tpl-{}", Utc::now().timestamp_millis()),
                name: name.clone(),
                version: 1,
                description: self.new_template_desc.trim().to_string(),
                created_at: now.clone(),
                updated_at: now,
                pk_columns: pk.clone(),
                dedup_policy: DedupPolicy::None,
                custom_rules: Vec::new(),
                cast_rules: default_casts.clone(),
            };
            let slug = slugify(&name);
            let tpl_dir = if self.config.templates_dir.trim().is_empty() {
                "templates"
            } else {
                self.config.templates_dir.trim()
            };
            let tpl_path = PathBuf::from(tpl_dir).join(format!("{slug}.json"));
            let _ = save_template(&tpl_path, &tpl);
            let saved_path_str = tpl_path.display().to_string();
            self.templates.insert(0, (tpl_path, tpl));
            self.selected_template_idx = 0;
            self.active_template_idx = Some(0);
            self.template_mode = TemplateMode::Existing;
            self.new_template_name.clear();
            self.new_template_desc.clear();
            self.pk_columns = pk;
            self.dedup_policy = DedupPolicy::None;
            self.custom_rules = Vec::new();
            self.cast_rules = default_casts;
            log.action(format!("Created & saved new rule template '{name}' v1 at '{saved_path_str}'."));
        } else {
            self.pk_columns = ds.headers.iter().take(1).cloned().collect();
            self.dedup_policy = DedupPolicy::None;
            self.custom_rules = Vec::new();
            self.cast_rules = default_casts;
            self.active_template_idx = None;
        }

        let elapsed_ms = self
            .ingest_progress_info
            .as_ref()
            .map(|p| p.elapsed_ms)
            .unwrap_or(1);
        self.ingest_progress = 1.0;
        self.ingest_status = format!(
            "Loaded '{}' — {} rows x {} cols ({})",
            ds.file_name, ds.total_rows, ds.headers.len(), ds.format.label
        );
        self.ingest_progress_info = Some(IngestProgressUpdate {
            stage: "Ingestion Complete".to_string(),
            detail: format!("{} rows x {} cols ({})", ds.total_rows, ds.headers.len(), ds.format.label),
            percent: 1.0,
            bytes_read: ds.file_size_bytes,
            total_bytes: ds.file_size_bytes,
            rows_parsed: ds.total_rows,
            elapsed_ms,
        });
        log.info(self.ingest_status.clone());
        self.pk_result = pk_result;
        self.rule_results = rule_results;
        self.ingest_error = None;
        self.active_path = Some(path);
        self.dataset = Some(Arc::new(ds));
        self.selected_cast_col_idx = 0;
        self.cast_progress = None;
        self.cast_dirty_since_apply = false;
        self.cast_rx = None;
        self.cast_cancel_flag = None;
        self.cached_transform = None;
        self.new_rule_col_idx = 0;
        self.export_result = None;
        self.export_notice = None;
        self.export_progress = None;
        self.export_rx = None;
        self.export_cancel_flag = None;
    }

    fn confirm_overwrite_template(&mut self) {
        let Some(mm) = self.pending_mismatch.take() else { return };
        self.audit_sink
            .set_active_file(Some(mm.dataset.file_name.clone()), Some(mm.path.display().to_string()));
        let default_casts = build_default_cast_rules(&mm.dataset);
        let mut next_pk = Vec::new();
        let mut next_dedup = DedupPolicy::None;
        let mut next_rules = Vec::new();

        if let Some((tpl_path, tpl)) = self.templates.get_mut(mm.template_index) {
            let file_cols: Vec<&str> = mm.dataset.headers.iter().map(|s| s.as_str()).collect();
            tpl.version += 1;
            tpl.updated_at = Utc::now().to_rfc3339();
            tpl.pk_columns.retain(|c| file_cols.contains(&c.as_str()));
            if tpl.pk_columns.is_empty() {
                tpl.pk_columns = mm.dataset.headers.iter().take(1).cloned().collect();
            }
            tpl.custom_rules.retain(|r| file_cols.contains(&r.column.as_str()));
            tpl.cast_rules = default_casts
                .iter()
                .map(|cur| match tpl.cast_rules.iter().find(|r| r.column == cur.column) {
                    Some(m) => {
                        let mut merged = m.clone();
                        merged.source_type = cur.source_type;
                        merged
                    }
                    None => cur.clone(),
                })
                .collect();
            let _ = save_template(tpl_path, tpl);
            next_pk = tpl.pk_columns.clone();
            next_dedup = tpl.dedup_policy;
            next_rules = tpl.custom_rules.clone();
            self.cast_rules = tpl.cast_rules.clone();
            FormAudit::new(self.audit_sink.clone(), "RuleTemplates").action(format!(
                "Overwrote template '{}' to v{} using schema from '{}'.",
                tpl.name, tpl.version, mm.dataset.file_name
            ));
        }

        self.pk_columns = next_pk;
        self.dedup_policy = next_dedup;
        self.custom_rules = next_rules;
        self.active_template_idx = Some(mm.template_index);
        self.pk_result = Some(run_pk_check(&mm.dataset, &self.pk_columns));
        self.rule_results = run_custom_rules(&mm.dataset, &self.custom_rules);
        self.ingest_status = format!(
            "Template overwritten & loaded '{}' ({} rows x {} cols).",
            mm.dataset.file_name, mm.dataset.total_rows, mm.dataset.headers.len()
        );
        self.active_path = Some(mm.path);
        self.dataset = Some(Arc::new(mm.dataset));
        self.cached_transform = None;
        self.cast_progress = None;
        self.export_result = None;
        self.export_progress = None;
    }

    fn sync_active_template(&mut self) {
        if let Some(idx) = self.active_template_idx {
            if let Some((path, tpl)) = self.templates.get_mut(idx) {
                tpl.updated_at = Utc::now().to_rfc3339();
                tpl.pk_columns = self.pk_columns.clone();
                tpl.dedup_policy = self.dedup_policy;
                tpl.custom_rules = self.custom_rules.clone();
                tpl.cast_rules = self.cast_rules.clone();
                let _ = save_template(path, tpl);
            }
        }
    }

    fn current_transform_signature(&self, ds: &LoadedDataset) -> String {
        format!(
            "{}:{}:{}:{}:{:?}:{}",
            ds.sha256,
            ds.total_rows,
            self.config.strict_mode,
            self.pk_columns.join("|"),
            self.dedup_policy,
            serde_json::to_string(&self.cast_rules).unwrap_or_default()
        )
    }

    fn start_cast_apply(&mut self, ctx: egui::Context) {
        let Some(ds) = self.dataset.clone() else { return };
        if let Some(prev_flag) = &self.cast_cancel_flag {
            prev_flag.store(true, Ordering::Relaxed);
        }
        let cancel_flag = Arc::new(AtomicBool::new(false));
        let worker_cancel = cancel_flag.clone();
        let (tx, rx) = mpsc::channel();
        let sig = self.current_transform_signature(&ds);
        let cast_rules = self.cast_rules.clone();
        let strict_mode = self.config.strict_mode;
        let pk_columns = self.pk_columns.clone();
        let dedup_policy = self.dedup_policy;
        let max_ram_mb = self.config.max_ram_mb as usize;
        let audit_sink = self.audit_sink.clone();

        self.cast_dirty_since_apply = false;
        self.cast_cancel_flag = Some(cancel_flag);
        self.cast_rx = Some(rx);

        let rules_summary: Vec<String> = cast_rules
            .iter()
            .filter(|r| r.enabled)
            .map(|r| {
                let mut parts = vec![format!("target={:?}", r.target_type)];
                if !r.rename_to.trim().is_empty() && r.rename_to.trim() != r.column {
                    parts.push(format!("rename='{}'", r.rename_to.trim()));
                }
                if r.fill_blanks {
                    parts.push(format!(
                        "default='{}'",
                        if r.default_value.is_empty() { "(empty)" } else { &r.default_value }
                    ));
                }
                if r.on_failure != OnCastFailure::CoerceNull {
                    parts.push(format!("onFail={:?}", r.on_failure));
                }
                if r.collapse_whitespace {
                    parts.push("collapseSpaces=true".to_string());
                }
                if !r.trim_whitespace {
                    parts.push("trim=false".to_string());
                }
                if r.strip_currency_and_commas {
                    parts.push("stripCurrency=true".to_string());
                }
                if r.allow_lossy && lossy_warning(r.source_type, r.target_type).is_some() {
                    parts.push(format!("lossyOk='{}'", r.lossy_reason.trim()));
                }
                if (r.target_type == DataType::Date || r.target_type == DataType::Timestamp) && r.date_format != "auto" {
                    let fmt_lbl = if r.date_format == "custom" { r.custom_date_format.as_str() } else { r.date_format.as_str() };
                    parts.push(format!("dateFmt='{fmt_lbl}'"));
                }
                if (r.target_type == DataType::Date || r.target_type == DataType::Timestamp) && r.excel_date_epoch != "1900" {
                    parts.push(format!("excelEpoch='{}'", r.excel_date_epoch));
                }
                format!("{} [{}]", r.column, parts.join(", "))
            })
            .collect();

        FormAudit::new(audit_sink.clone(), "SchemaCast").info(format!(
            "Started chunked schema & type casting across {} rows ({} columns). Active rules ({}): {}",
            ds.total_rows,
            ds.headers.len(),
            rules_summary.len(),
            if rules_summary.is_empty() {
                "none".to_string()
            } else {
                rules_summary.join(" | ")
            }
        ));

        std::thread::spawn(move || {
            let out = execute_transform_with_progress(
                &ds,
                &cast_rules,
                strict_mode,
                &pk_columns,
                dedup_policy,
                false,
                max_ram_mb,
                &worker_cancel,
                |update| {
                    let _ = tx.send(CastWorkerMsg::Progress(update));
                    ctx.request_repaint();
                },
            );
            FormAudit::new(audit_sink.clone(), "SchemaCast").info(format!(
                "Schema & type casting finished — Clean: {}, Rejected: {}, Lossy: {}.",
                out.summary.clean_rows,
                out.summary.rejected_rows,
                out.summary.lossy_conversions
            ));
            if !out.rejected_rows.is_empty() {
                FormAudit::new(audit_sink, "SchemaCast").warn(
                    ErrorCode::CastTypeFailed,
                    format!(
                        "[E-REJ-GRP] Rejected rows grouped by reason ({} total): {}",
                        out.rejected_rows.len(),
                        format_rejection_breakdown(&out.rejected_rows)
                    ),
                );
            }
            if !worker_cancel.load(Ordering::Relaxed) {
                let _ = tx.send(CastWorkerMsg::Finished(sig, Arc::new(out)));
                ctx.request_repaint();
            }
        });
    }

    fn cancel_cast_apply(&self) {
        if let Some(flag) = &self.cast_cancel_flag {
            flag.store(true, Ordering::Relaxed);
        }
    }

    fn start_export_pipeline(&mut self, ctx: egui::Context) {
        let Some(ds) = self.dataset.clone() else {
            self.export_notice = Some("Load a file first via File -> Ingest & Queue.".to_string());
            return;
        };
        if let Some(prev) = &self.export_cancel_flag {
            prev.store(true, Ordering::Relaxed);
        }
        let cancel_flag = Arc::new(AtomicBool::new(false));
        let worker_cancel = cancel_flag.clone();
        let (tx, rx) = mpsc::channel();
        self.export_cancel_flag = Some(cancel_flag);
        self.export_rx = Some(rx);
        self.export_notice = None;

        let cur_sig = self.current_transform_signature(&ds);
        let cached_out = self
            .cached_transform
            .as_ref()
            .and_then(|(sig, out)| if *sig == cur_sig { Some(out.clone()) } else { None });

        let temp_tpl = RuleTemplate {
            id: "active-session".to_string(),
            name: self.active_template_label().unwrap_or_else(|| "Session Rules".to_string()),
            version: 1,
            description: String::new(),
            created_at: Utc::now().to_rfc3339(),
            updated_at: Utc::now().to_rfc3339(),
            pk_columns: self.pk_columns.clone(),
            dedup_policy: self.dedup_policy,
            custom_rules: self.custom_rules.clone(),
            cast_rules: self.cast_rules.clone(),
        };
        let cfg = self.config.clone();
        let audit_sink = self.audit_sink.clone();
        let pk_result = self.pk_result.clone();
        let rule_results = self.rule_results.clone();
        let out_dir = PathBuf::from(&self.export_out_dir);
        let export_format = self.export_format.clone();

        FormAudit::new(audit_sink.clone(), "ExportEngine").action(format!(
            "Started export: format={}, dir='{}', dedup={:?}, pk=[{}], cached_clean={}, cached_rejected={}.",
            export_format,
            out_dir.display(),
            self.dedup_policy,
            if self.pk_columns.is_empty() { "none".to_string() } else { self.pk_columns.join(", ") },
            cached_out.as_ref().map(|o| o.clean_rows.len()).unwrap_or(ds.total_rows),
            cached_out.as_ref().map(|o| o.rejected_rows.len()).unwrap_or(0)
        ));
        if let Some(out) = cached_out.as_ref() {
            if !out.rejected_rows.is_empty() {
                FormAudit::new(audit_sink.clone(), "ExportEngine").warn(
                    ErrorCode::CastTypeFailed,
                    format!(
                        "[E-REJ-GRP] Export quarantine breakdown ({} rejected row(s)): {}",
                        out.rejected_rows.len(),
                        format_rejection_breakdown(&out.rejected_rows)
                    ),
                );
            }
        }

        std::thread::spawn(move || {
            let res = export_loaded_dataset_streaming(
                &ds,
                &cfg,
                audit_sink,
                Some(&temp_tpl),
                cached_out.as_deref(),
                pk_result,
                rule_results,
                &out_dir,
                &export_format,
                false,
                &worker_cancel,
                |p| {
                    let _ = tx.send(ExportWorkerMsg::Progress(p));
                    ctx.request_repaint();
                },
            );
            let _ = tx.send(ExportWorkerMsg::Done(res.map_err(|e| e.to_string())));
            ctx.request_repaint();
        });
    }

    fn cancel_export_pipeline(&self) {
        if let Some(flag) = &self.export_cancel_flag {
            flag.store(true, Ordering::Relaxed);
        }
    }

    fn draw_active_file_strip(&self, ui: &mut egui::Ui) {
        let fs = self.config.ui_font_size;
        egui::Frame::none()
            .fill(EMERALD_SOFT)
            .stroke(Stroke::new(1.0, EMERALD_LIGHT_BORDER))
            .inner_margin(egui::Margin::symmetric(12.0, 7.0))
            .rounding(Rounding::same(5.0))
            .show(ui, |ui| {
                ui.horizontal_wrapped(|ui| {
                    ui.label(RichText::new("Active file:").strong().color(EMERALD_DARK).size(fs));
                    if let Some(ds) = &self.dataset {
                        ui.monospace(RichText::new(&ds.file_name).color(SLATE_TEXT).size(fs));
                        ui.label(
                            RichText::new(format!(
                                "| {} | {} rows | {} cols",
                                ds.format.label,
                                ds.total_rows,
                                ds.headers.len()
                            ))
                            .color(SLATE_MUTED)
                            .size((fs - 1.0).max(12.0)),
                        );
                    } else {
                        ui.label(RichText::new("No file loaded").italics().color(SLATE_MUTED).size(fs));
                    }
                });
            });
        ui.add_space(10.0);
    }

    fn draw_menu_bar(&mut self, ctx: &egui::Context) {
        let audit_count = self.audit_sink.events().len();
        let menu_font = (self.config.ui_font_size - 0.5).max(14.0);
        egui::TopBottomPanel::top("menu_bar")
            .frame(
                egui::Frame::none()
                    .fill(EMERALD_PRIMARY)
                    .stroke(Stroke::new(1.0, EMERALD_DARK))
                    .inner_margin(egui::Margin::symmetric(14.0, 8.0)),
            )
            .show(ctx, |ui| {
                ui.horizontal(|ui| {
                    // Developer-managed Brand Logo Chip
                    egui::Frame::none()
                        .fill(Color32::WHITE)
                        .stroke(Stroke::new(1.0, EMERALD_ACCENT))
                        .rounding(Rounding::same(4.0))
                        .inner_margin(egui::Margin::symmetric(8.0, 3.0))
                        .show(ui, |ui| {
                            if let Some(tex) = &self.branding.logo_horizontal {
                                let aspect = tex.size_vec2().x / tex.size_vec2().y.max(1.0);
                                let h = 24.0;
                                ui.image((tex.id(), Vec2::new(h * aspect, h)));
                            } else {
                                ui.label(RichText::new("CleanQuery").strong().color(EMERALD_PRIMARY).size(menu_font));
                            }
                        });
                    ui.label(
                        RichText::new("FileScrub")
                            .strong()
                            .color(EMERALD_LIGHT_BORDER)
                            .size(menu_font),
                    );
                    ui.add_space(14.0);

                    ui.scope(|ui| {
                        let v = ui.visuals_mut();
                        v.widgets.inactive.weak_bg_fill = Color32::TRANSPARENT;
                        v.widgets.inactive.bg_fill = Color32::TRANSPARENT;
                        v.widgets.inactive.bg_stroke = Stroke::NONE;
                        v.widgets.inactive.fg_stroke = Stroke::new(1.0, Color32::WHITE);
                        v.widgets.hovered.weak_bg_fill = EMERALD_DARK;
                        v.widgets.hovered.bg_fill = EMERALD_DARK;
                        v.widgets.hovered.bg_stroke = Stroke::new(1.0, EMERALD_ACCENT);
                        v.widgets.hovered.fg_stroke = Stroke::new(1.0, Color32::WHITE);
                        v.widgets.open.weak_bg_fill = EMERALD_DARK;
                        v.widgets.open.bg_fill = EMERALD_DARK;
                        v.widgets.open.bg_stroke = Stroke::new(1.0, EMERALD_ACCENT);
                        v.widgets.open.fg_stroke = Stroke::new(1.0, Color32::WHITE);

                        egui::menu::bar(ui, |ui| {
                            let m = |txt: &str| RichText::new(txt).color(Color32::WHITE).size(menu_font).strong();

                            ui.menu_button(m("File"), |ui| {
                                apply_popup_menu_visuals(ui);
                                if ui.button("Ingest & Queue").clicked() {
                                    self.open_form(FormKind::Ingest);
                                    ui.close_menu();
                                }
                                if ui.button("File Health Check").clicked() {
                                    self.open_form(FormKind::Health);
                                    ui.close_menu();
                                }
                                if ui.button("File Summary & Column Profile").clicked() {
                                    self.open_form(FormKind::Summary);
                                    ui.close_menu();
                                }
                                ui.separator();
                                if ui.button("Exit").clicked() {
                                    ctx.send_viewport_cmd(egui::ViewportCommand::Close);
                                }
                            });

                            ui.menu_button(m("Validation"), |ui| {
                                apply_popup_menu_visuals(ui);
                                if ui.button("Primary Key & Custom Checks").clicked() {
                                    self.open_form(FormKind::PkChecks);
                                    ui.close_menu();
                                }
                                if ui.button("Schema & Type Casting").clicked() {
                                    self.open_form(FormKind::SchemaCast);
                                    ui.close_menu();
                                }
                            });

                            ui.menu_button(m("Output"), |ui| {
                                apply_popup_menu_visuals(ui);
                                if ui.button("Export Cleaned File").clicked() {
                                    self.open_form(FormKind::Export);
                                    ui.close_menu();
                                }
                                if ui.button("Overall Run Report").clicked() {
                                    self.open_form(FormKind::Report);
                                    ui.close_menu();
                                }
                            });

                            ui.menu_button(m("Governance"), |ui| {
                                apply_popup_menu_visuals(ui);
                                if ui.button(format!("Audit Log Viewer ({audit_count})")).clicked() {
                                    self.open_form(FormKind::Audit);
                                    ui.close_menu();
                                }
                                if ui.button("Engine Config").clicked() {
                                    self.open_form(FormKind::Config);
                                    ui.close_menu();
                                }
                            });

                            ui.menu_button(m("About"), |ui| {
                                apply_popup_menu_visuals(ui);
                                if ui.button("About CleanQuery-FileScrub").clicked() {
                                    self.open_form(FormKind::AboutApp);
                                    ui.close_menu();
                                }
                                if ui.button("About Us").clicked() {
                                    self.open_form(FormKind::AboutUs);
                                    ui.close_menu();
                                }
                                ui.separator();
                                if ui.button("Architecture").clicked() {
                                    self.open_form(FormKind::AboutArchitecture);
                                    ui.close_menu();
                                }
                                if ui.button("Supported File Types").clicked() {
                                    self.open_form(FormKind::AboutFileTypes);
                                    ui.close_menu();
                                }
                                if ui.button("Screen Help Guide").clicked() {
                                    self.open_form(FormKind::AboutHelp);
                                    ui.close_menu();
                                }
                            });
                        });
                    });
                });
            });
    }

    fn draw_status_bar(&self, ctx: &egui::Context) {
        let audit_count = self.audit_sink.events().len();
        let fs = (self.config.ui_font_size - 2.0).max(12.5);
        egui::TopBottomPanel::bottom("status_bar")
            .frame(
                egui::Frame::none()
                    .fill(Color32::WHITE)
                    .stroke(Stroke::new(1.0, EMERALD_LIGHT_BORDER))
                    .inner_margin(egui::Margin::symmetric(14.0, 6.0)),
            )
            .show(ctx, |ui| {
                ui.horizontal(|ui| {
                    ui.label(RichText::new("CleanQuery-FileScrub").strong().color(EMERALD_PRIMARY).size(fs));
                    ui.separator();
                    ui.label(
                        RichText::new(format!(
                            "Active File: {}",
                            self.dataset
                                .as_ref()
                                .map(|d| d.file_name.as_str())
                                .unwrap_or("None")
                        ))
                        .size(fs)
                        .color(SLATE_TEXT),
                    );
                    ui.separator();
                    ui.label(RichText::new(format!("RAM Cap: {} MB", self.config.max_ram_mb)).size(fs).color(SLATE_MUTED));
                    ui.separator();
                    ui.label(
                        RichText::new(format!(
                            "Template: {}",
                            self.active_template_label().unwrap_or_else(|| "None".to_string())
                        ))
                        .size(fs)
                        .color(SLATE_MUTED),
                    );
                    ui.separator();
                    ui.label(RichText::new(format!("Audit Events: {audit_count}")).size(fs).color(SLATE_MUTED));
                    ui.separator();
                    ui.label(
                        RichText::new(format!("Font: {:.0}pt | Buttons: {:.2}x", self.config.ui_font_size, self.config.ui_button_scale))
                            .size(fs)
                            .color(EMERALD_DARK),
                    );
                });
            });
    }

    fn draw_mdi_background(&self, ui: &egui::Ui, mdi_rect: Rect) {
        let painter = ui.painter_at(mdi_rect);
        painter.rect_filled(mdi_rect, Rounding::ZERO, Color32::from_rgb(7, 36, 30));

        if let Some(tex) = &self.branding.mdi_bg {
            let uv = uv_cover(tex.size_vec2(), mdi_rect.size());
            painter.image(tex.id(), mdi_rect, uv, Color32::WHITE);
            painter.rect_filled(
                mdi_rect,
                Rounding::ZERO,
                Color32::from_rgba_unmultiplied(4, 34, 26, 70),
            );
        }
    }

    fn draw_mismatch_modal(&mut self, ctx: &egui::Context, mdi_rect: Rect) {
        if self.pending_mismatch.is_none() {
            return;
        }
        let scale = self.config.ui_button_scale;
        let (file_name, tpl_name, tpl_ver, missing, extra) = {
            let mm = self.pending_mismatch.as_ref().unwrap();
            let (tn, tv) = self
                .templates
                .get(mm.template_index)
                .map(|(_, t)| (t.name.clone(), t.version))
                .unwrap_or_else(|| ("Template".to_string(), 1));
            (
                mm.dataset.file_name.clone(),
                tn,
                tv,
                mm.missing_from_file.clone(),
                mm.extra_in_file.clone(),
            )
        };

        let mut action: Option<u8> = None;
        egui::Window::new("Template Column Mismatch Detected")
            .collapsible(false)
            .resizable(false)
            .constrain_to(mdi_rect)
            .anchor(egui::Align2::CENTER_CENTER, Vec2::ZERO)
            .fixed_size(Vec2::new(680.0, 340.0))
            .show(ctx, |ui| {
                ui.colored_label(
                    AMBER_TEXT,
                    format!("Columns in '{file_name}' do not match template '{tpl_name}' v{tpl_ver}."),
                );
                ui.add_space(10.0);
                if !missing.is_empty() {
                    ui.label(RichText::new(format!("Missing from file ({}):", missing.len())).strong().color(RED_TEXT));
                    ui.monospace(missing.join(", "));
                    ui.add_space(8.0);
                }
                if !extra.is_empty() {
                    ui.label(RichText::new(format!("New columns in file ({}):", extra.len())).strong().color(EMERALD_DARK));
                    ui.monospace(extra.join(", "));
                    ui.add_space(8.0);
                }
                ui.label("Choose Select Another File to pick a matching file without touching your template, Continue & Overwrite Template to update the template schema, or Abort & Close App to exit.");
                ui.add_space(14.0);
                ui.horizontal_wrapped(|ui| {
                    if ui.add(secondary_button("Select Another File", scale)).clicked() {
                        action = Some(0);
                    }
                    if ui.add(primary_button("Continue & Overwrite Template", scale)).clicked() {
                        action = Some(1);
                    }
                    if ui.add(danger_button("Abort & Close App", scale)).clicked() {
                        action = Some(2);
                    }
                });
            });

        match action {
            Some(0) => {
                FormAudit::new(self.audit_sink.clone(), "RuleTemplates").action(format!(
                    "Deferred template mismatch on '{file_name}' to select another file; template '{tpl_name}' left unchanged."
                ));
                self.pending_mismatch = None;
                self.audit_sink.set_active_file(None, None);
                self.ingest_progress = 0.0;
                self.ingest_progress_info = None;
                self.ingest_status = format!("Select another file that matches template '{tpl_name}' v{tpl_ver}.");
                self.active_form = Some(FormKind::Ingest);
            }
            Some(1) => self.confirm_overwrite_template(),
            Some(2) => {
                FormAudit::new(self.audit_sink.clone(), "AppLifecycle").warn(
                    ErrorCode::TemplateAbortShutdown,
                    "APP_SHUTDOWN: User aborted due to template column mismatch. Closing CleanQuery-FileScrub.",
                );
                self.pending_mismatch = None;
                self.audit_sink.set_active_file(None, None);
                ctx.send_viewport_cmd(egui::ViewportCommand::Close);
            }
            _ => {}
        }
    }

    fn render_ingest_body(&mut self, ui: &mut egui::Ui) {
        let scale = self.config.ui_button_scale;
        let fs = self.config.ui_font_size;
        self.draw_active_file_strip(ui);

        egui::ScrollArea::vertical().auto_shrink([false, false]).show(ui, |ui| {
            ui.label(RichText::new("1. Rule Template for This File *").strong().color(EMERALD_DARK).size(fs + 2.0));
            ui.label(
                RichText::new("Required before selecting a file. Choose Use Existing, Create New, or No Template.")
                    .color(SLATE_MUTED),
            );
            ui.add_space(10.0);

            ui.horizontal_wrapped(|ui| {
                let tpl_cards = [
                    (
                        TemplateMode::Existing,
                        format!("Use Existing ({})", self.templates.len()),
                        "Apply a saved JSON template",
                    ),
                    (
                        TemplateMode::New,
                        "Create New Template".to_string(),
                        "Save a reusable schema template",
                    ),
                    (
                        TemplateMode::None,
                        "No Template".to_string(),
                        "Run ad-hoc with auto-detected types",
                    ),
                ];
                for (mode, title, desc) in tpl_cards {
                    let active = self.template_mode == mode;
                    let fill = if active { EMERALD_PRIMARY } else { Color32::WHITE };
                    let stroke = if active {
                        Stroke::new(2.5, EMERALD_DARK)
                    } else {
                        Stroke::new(1.8, EMERALD_BORDER)
                    };
                    let title_color = if active { Color32::WHITE } else { EMERALD_DARK };
                    let desc_color = if active {
                        Color32::from_rgb(220, 252, 231)
                    } else {
                        SLATE_MUTED
                    };
                    let resp = egui::Frame::none()
                        .fill(fill)
                        .stroke(stroke)
                        .rounding(Rounding::same(6.0))
                        .inner_margin(egui::Margin::symmetric(14.0, 10.0))
                        .show(ui, |ui| {
                            ui.set_min_width(210.0);
                            ui.vertical(|ui| {
                                ui.label(RichText::new(title).strong().size(fs + 1.0).color(title_color));
                                ui.label(RichText::new(desc).size((fs - 2.0).max(11.5)).color(desc_color));
                            });
                        })
                        .response
                        .interact(egui::Sense::click());
                    if resp.clicked() {
                        self.template_mode = mode;
                    }
                    if resp.hovered() {
                        ui.ctx().set_cursor_icon(egui::CursorIcon::PointingHand);
                    }
                }
            });
            ui.add_space(10.0);

            match self.template_mode {
                TemplateMode::Existing => {
                    if self.templates.is_empty() {
                        ui.colored_label(
                            AMBER_TEXT,
                            format!(
                                "No saved templates found in {}. Create a new template or choose No Template.",
                                self.config.templates_dir
                            ),
                        );
                    } else {
                        let cur_label = self
                            .templates
                            .get(self.selected_template_idx)
                            .map(|(_, t)| format!("{} v{} ({} cols)", t.name, t.version, t.cast_rules.len()))
                            .unwrap_or_default();
                        egui::ComboBox::from_id_salt("ingest_tpl_combo")
                            .selected_text(cur_label)
                            .width(460.0)
                            .show_ui(ui, |ui| {
                                for (i, (_, t)) in self.templates.iter().enumerate() {
                                    ui.selectable_value(
                                        &mut self.selected_template_idx,
                                        i,
                                        format!("{} v{} ({} cols)", t.name, t.version, t.cast_rules.len()),
                                    );
                                }
                            });
                    }
                }
                TemplateMode::New => {
                    ui.horizontal(|ui| {
                        ui.label("Template Name:");
                        ui.add(
                            egui::TextEdit::singleline(&mut self.new_template_name)
                                .desired_width(360.0)
                                .hint_text("e.g. Monthly Orders"),
                        );
                    });
                    ui.horizontal(|ui| {
                        ui.label("Description:    ");
                        ui.add(
                            egui::TextEdit::singleline(&mut self.new_template_desc)
                                .desired_width(360.0)
                                .hint_text("Optional description"),
                        );
                    });
                }
                TemplateMode::None => {
                    ui.label(RichText::new("Runs ad-hoc using auto-inferred column types only.").color(SLATE_MUTED));
                }
                TemplateMode::Unset => {
                    ui.colored_label(EMERALD_PRIMARY, "Select one of the three template options above to unlock Step 2.");
                }
            }

            ui.add_space(18.0);
            ui.separator();
            ui.add_space(14.0);

            ui.label(RichText::new("2. Select Input Data File").strong().color(EMERALD_DARK).size(fs + 2.0));
            ui.add_space(8.0);
            let ready = self.is_template_ready();
            let is_ingesting = self.ingest_rx.is_some();
            ui.horizontal_wrapped(|ui| {
                ui.add_enabled_ui(ready && !is_ingesting, |ui| {
                    if ui.add(primary_button(if is_ingesting { "Ingesting File..." } else { "Choose File..." }, scale)).clicked() {
                        self.pick_and_load_file(ui.ctx().clone());
                    }
                    if ui.add(secondary_button("Load Sample Dataset", scale)).clicked() {
                        self.load_sample_file(ui.ctx().clone());
                    }
                });
                if is_ingesting && ui.add(secondary_button("Cancel Ingest", scale)).clicked() {
                    self.cancel_ingest();
                }
            });
            ui.add_space(10.0);
            if ui.add(secondary_button("Generate All Sample Files (2,000 rows, Good & Bad)", scale)).clicked() {
                self.generate_sample_suite();
            }
            if let Some(note) = &self.sample_gen_notice {
                ui.add_space(6.0);
                ui.colored_label(EMERALD_DARK, note);
            }

            ui.add_space(16.0);
            ui.label(RichText::new("Ingestion Progress").strong().color(EMERALD_DARK));
            ui.add_space(4.0);
            let pct_display = (self.ingest_progress * 100.0).clamp(0.0, 100.0);
            let bar_label = if self.ingest_progress >= 1.0 {
                if let Some(ds) = &self.dataset {
                    format!("100% — {} rows x {} cols ({} bytes)", ds.total_rows, ds.headers.len(), ds.file_size_bytes)
                } else {
                    "100% — Complete".to_string()
                }
            } else if let Some(ip) = &self.ingest_progress_info {
                format!(
                    "{:.0}% — {} ({:.1} / {:.1} MB, {} rows)",
                    pct_display,
                    ip.stage,
                    ip.bytes_read as f64 / (1024.0 * 1024.0),
                    ip.total_bytes as f64 / (1024.0 * 1024.0),
                    ip.rows_parsed
                )
            } else if self.ingest_progress > 0.0 {
                format!("{:.0}% — Streaming & profiling...", pct_display)
            } else {
                "0% — Ready (select a file to begin ingestion)".to_string()
            };
            draw_high_contrast_progress_bar(
                ui,
                self.ingest_progress.clamp(0.0, 1.0),
                EMERALD_PRIMARY,
                &bar_label,
                self.config.ui_font_size,
            );
            if let Some(ip) = &self.ingest_progress_info {
                if is_ingesting || self.ingest_progress >= 1.0 {
                    ui.add_space(4.0);
                    ui.horizontal_wrapped(|ui| {
                        ui.label(RichText::new(&ip.detail).color(SLATE_MUTED));
                        ui.monospace(format!("Elapsed: {}", format_duration_ms(ip.elapsed_ms)));
                    });
                }
            }

            ui.add_space(12.0);
            if let Some(err) = &self.ingest_error {
                egui::Frame::none()
                    .fill(Color32::from_rgb(254, 242, 242))
                    .stroke(Stroke::new(1.0, Color32::from_rgb(248, 113, 113)))
                    .inner_margin(egui::Margin::same(10.0))
                    .rounding(Rounding::same(5.0))
                    .show(ui, |ui| {
                        ui.label(RichText::new("FILE INTEGRITY ERROR — REJECTED (NOT INGESTED)").strong().color(RED_TEXT));
                        ui.add_space(4.0);
                        ui.monospace(RichText::new(err).color(RED_TEXT));
                    });
            } else {
                ui.label(RichText::new(&self.ingest_status).color(SLATE_TEXT));
            }
            ui.add_space(12.0);
            ui.label(
                RichText::new("Use the top MDI menus (File, Validation, Output, Governance) to switch to other forms.")
                    .italics()
                    .color(SLATE_MUTED),
            );
        });
    }

    fn render_health_body(&mut self, ui: &mut egui::Ui) {
        self.draw_active_file_strip(ui);
        let Some(ds) = &self.dataset else {
            ui.label("No active file loaded. Open File -> Ingest & Queue from the top menu.");
            return;
        };

        let pass = ds.health_checks.iter().filter(|h| h.status == "pass").count();
        let warn = ds.health_checks.iter().filter(|h| h.status == "warn").count();
        let fail = ds.health_checks.iter().filter(|h| h.status == "fail").count();

        ui.horizontal_wrapped(|ui| {
            ui.colored_label(EMERALD_DARK, RichText::new(format!("{pass} Passed")).strong());
            ui.colored_label(AMBER_TEXT, RichText::new(format!("{warn} Warnings")).strong());
            ui.colored_label(RED_TEXT, RichText::new(format!("{fail} Failed")).strong());
            ui.separator();
            let prev_hf = self.health_filter;
            ui.selectable_value(&mut self.health_filter, HealthFilter::All, "All");
            ui.selectable_value(&mut self.health_filter, HealthFilter::Fail, "Fail");
            ui.selectable_value(&mut self.health_filter, HealthFilter::Warn, "Warn");
            ui.selectable_value(&mut self.health_filter, HealthFilter::Pass, "Pass");
            if self.health_filter != prev_hf {
                FormAudit::new(self.audit_sink.clone(), "HealthCheck").action(format!(
                    "Filter changed: {:?} -> {:?}.",
                    prev_hf, self.health_filter
                ));
            }
        });
        ui.separator();

        egui::ScrollArea::both().auto_shrink([false, false]).show(ui, |ui| {
            egui::Grid::new("health_grid").striped(true).spacing([22.0, 10.0]).show(ui, |ui| {
                ui.label(RichText::new("Result").strong().color(EMERALD_DARK));
                ui.label(RichText::new("Check").strong().color(EMERALD_DARK));
                ui.label(RichText::new("Category").strong().color(EMERALD_DARK));
                ui.label(RichText::new("Finding").strong().color(EMERALD_DARK));
                ui.label(RichText::new("Remediation").strong().color(EMERALD_DARK));
                ui.end_row();

                for h in &ds.health_checks {
                    let show = match self.health_filter {
                        HealthFilter::All => true,
                        HealthFilter::Pass => h.status == "pass",
                        HealthFilter::Warn => h.status == "warn",
                        HealthFilter::Fail => h.status == "fail",
                    };
                    if !show { continue; }
                    let color = match h.status.as_str() {
                        "pass" => EMERALD_DARK,
                        "warn" => AMBER_TEXT,
                        _ => RED_TEXT,
                    };
                    ui.colored_label(color, RichText::new(h.status.to_uppercase()).strong());
                    ui.label(RichText::new(&h.name).strong());
                    ui.label(&h.category);
                    ui.label(&h.detail);
                    ui.label(&h.remediation);
                    ui.end_row();
                }
            });
        });
    }

    fn render_summary_body(&mut self, ui: &mut egui::Ui) {
        self.draw_active_file_strip(ui);
        let Some(ds) = &self.dataset else {
            ui.label("No active file loaded. Open File -> Ingest & Queue from the top menu.");
            return;
        };

        ui.horizontal_wrapped(|ui| {
            let prev_tab = self.summary_tab;
            ui.selectable_value(&mut self.summary_tab, SummaryTab::Columns, format!("Column Profile ({})", ds.profiles.len()));
            ui.selectable_value(&mut self.summary_tab, SummaryTab::Preview, "Raw Preview (25 rows)");
            if self.summary_tab != prev_tab {
                FormAudit::new(self.audit_sink.clone(), "FileSummary").action(format!(
                    "Tab switched: {:?} -> {:?}.",
                    prev_tab, self.summary_tab
                ));
            }
            ui.separator();
            if self.summary_tab == SummaryTab::Columns {
                ui.add(
                    egui::TextEdit::singleline(&mut self.summary_search)
                        .desired_width(260.0)
                        .hint_text("Filter columns..."),
                );
            } else {
                if ui.checkbox(&mut self.mask_pii_preview, "Mask PII").changed() {
                    FormAudit::new(self.audit_sink.clone(), "FileSummary").action(format!(
                        "Preview PII masking set to {}.",
                        self.mask_pii_preview
                    ));
                }
            }
        });
        ui.separator();

        egui::ScrollArea::both().auto_shrink([false, false]).show(ui, |ui| match self.summary_tab {
            SummaryTab::Columns => {
                let q = self.summary_search.to_lowercase();
                egui::Grid::new("summary_cols").striped(true).spacing([18.0, 9.0]).show(ui, |ui| {
                    ui.label(RichText::new("#").strong().color(EMERALD_DARK));
                    ui.label(RichText::new("Column").strong().color(EMERALD_DARK));
                    ui.label(RichText::new("Type").strong().color(EMERALD_DARK));
                    ui.label(RichText::new("Nulls").strong().color(EMERALD_DARK));
                    ui.label(RichText::new("Distinct").strong().color(EMERALD_DARK));
                    ui.label(RichText::new("PII").strong().color(EMERALD_DARK));
                    ui.label(RichText::new("Samples").strong().color(EMERALD_DARK));
                    ui.end_row();

                    for p in &ds.profiles {
                        if !q.is_empty() && !p.name.to_lowercase().contains(&q) { continue; }
                        ui.monospace((p.index + 1).to_string());
                        ui.monospace(&p.name);
                        ui.monospace(format!("{:?}", p.inferred_type));
                        ui.monospace(p.null_count.to_string());
                        ui.monospace(p.distinct_count.to_string());
                        if let Some(pii) = &p.pii_suspect {
                            ui.colored_label(AMBER_TEXT, pii);
                        } else {
                            ui.label("-");
                        }
                        ui.monospace(p.sample_values.iter().take(3).cloned().collect::<Vec<_>>().join(", "));
                        ui.end_row();
                    }
                });
            }
            SummaryTab::Preview => {
                egui::Grid::new("summary_prev").striped(true).spacing([16.0, 7.0]).show(ui, |ui| {
                    ui.label(RichText::new("Row").strong().color(EMERALD_DARK));
                    for h in &ds.headers {
                        ui.monospace(RichText::new(h).strong().color(EMERALD_DARK));
                    }
                    ui.end_row();

                    for (ri, row) in ds.rows.iter().take(25).enumerate() {
                        ui.monospace((ri + 2).to_string());
                        for (ci, cell) in row.iter().enumerate() {
                            let is_pii = ds.profiles.get(ci).and_then(|p| p.pii_suspect.as_ref()).is_some();
                            let shown = if self.mask_pii_preview && is_pii {
                                cleanquery_audit::mask_pii(cell)
                            } else {
                                cell.clone()
                            };
                            ui.monospace(shown);
                        }
                        ui.end_row();
                    }
                });
            }
        });
    }

    fn render_pk_checks_body(&mut self, ui: &mut egui::Ui) {
        let scale = self.config.ui_button_scale;
        let fs = self.config.ui_font_size;
        self.draw_active_file_strip(ui);
        if self.dataset.is_none() {
            ui.label("No active file loaded. Open File -> Ingest & Queue from the top menu.");
            return;
        }
        let headers = self.dataset.as_ref().unwrap().headers.clone();
        if !headers.is_empty() && self.new_rule_col_idx >= headers.len() {
            self.new_rule_col_idx = 0;
        }
        let mut dirty = false;
        let dedup_desc = |p: DedupPolicy| -> &'static str {
            match p {
                DedupPolicy::None => "keep all rows and only report duplicates",
                DedupPolicy::KeepFirst => "keep first occurrence and quarantine later duplicates",
                DedupPolicy::KeepLast => "keep last occurrence and quarantine earlier duplicates",
                DedupPolicy::QuarantineAllDups => "quarantine every row belonging to a duplicate key group",
            }
        };
        let log_pk = |sink: &Arc<HashChainAuditSink>, res: &PkCheckResult, policy: DedupPolicy| {
            let sample_txt = if res.sample_duplicates.is_empty() {
                "none".to_string()
            } else {
                res.sample_duplicates
                    .iter()
                    .take(5)
                    .map(|s| {
                        let rs = s.rows.iter().take(5).map(|n| n.to_string()).collect::<Vec<_>>().join(",");
                        format!("'{}' (x{} at rows [{}])", s.key, s.count, rs)
                    })
                    .collect::<Vec<_>>()
                    .join("; ")
            };
            let summary = format!(
                "PK check on [{}] (policy={:?} — {}): total_rows={}, unique_keys={}, dup_groups={}, extra_dup_rows={}, null_key_rows={}. Samples: {}",
                if res.columns.is_empty() { "none".to_string() } else { res.columns.join(", ") },
                policy,
                dedup_desc(policy),
                res.total_rows,
                res.unique_keys,
                res.duplicate_key_groups,
                res.duplicate_row_count,
                res.null_key_rows,
                sample_txt
            );
            if res.duplicate_row_count > 0 && policy == DedupPolicy::None {
                FormAudit::new(sink.clone(), "PkChecks").warn(ErrorCode::RulePkDuplicate, format!("UNRESOLVED DUPLICATES — {summary}"));
            } else if res.duplicate_row_count > 0 {
                FormAudit::new(sink.clone(), "PkChecks").warn(ErrorCode::RulePkDuplicate, format!("DUPLICATES FOUND (policy active) — {summary}"));
            } else {
                FormAudit::new(sink.clone(), "PkChecks").info(summary);
            }
        };
        let log_rules = |sink: &Arc<HashChainAuditSink>, results: &[RuleCheckResult]| {
            if results.is_empty() {
                FormAudit::new(sink.clone(), "PkChecks").info("Validation rules run: 0 active rules evaluated.");
                return;
            }
            for r in results {
                let sample_txt = if r.sample_failures.is_empty() {
                    "none".to_string()
                } else {
                    r.sample_failures
                        .iter()
                        .take(5)
                        .map(|f| format!("row {}: '{}' ({})", f.row_num, f.value, f.reason))
                        .collect::<Vec<_>>()
                        .join("; ")
                };
                if r.failed > 0 {
                    FormAudit::new(sink.clone(), "PkChecks").warn(
                        ErrorCode::CastTypeFailed,
                        format!(
                            "[E-VAL-FAIL] Rule '{}' ({}): {} passed, {} failed. Samples: {}",
                            r.label, r.column, r.passed, r.failed, sample_txt
                        ),
                    );
                } else {
                    FormAudit::new(sink.clone(), "PkChecks").info(format!(
                        "Rule '{}' ({}): {} passed, 0 failed.",
                        r.label, r.column, r.passed
                    ));
                }
            }
        };

        egui::ScrollArea::vertical().auto_shrink([false, false]).show(ui, |ui| {
            ui.label(RichText::new("01. Composite Primary Key & Deduplication Policy").strong().color(EMERALD_DARK).size(fs + 2.0));
            ui.label(RichText::new("Step 1: Pick column(s) that uniquely identify each row.  Step 2: Choose how to handle duplicates if any are found.").color(SLATE_MUTED));
            ui.add_space(6.0);
            egui::Frame::none()
                .fill(Color32::from_rgb(248, 250, 252))
                .stroke(Stroke::new(1.0, SLATE_BORDER))
                .rounding(Rounding::same(5.0))
                .inner_margin(egui::Margin::same(10.0))
                .show(ui, |ui| {
                    ui.label(RichText::new("Step 1 — Select Primary Key Column(s)").strong().color(SLATE_TEXT));
                    ui.add_space(4.0);
                    ui.horizontal_wrapped(|ui| {
                        for col in &headers {
                            let active = self.pk_columns.contains(col);
                            let label = if active { format!("* {col}") } else { col.clone() };
                            let btn = if active { primary_button(&label, scale) } else { secondary_button(&label, scale) };
                            if ui.add(btn).clicked() {
                                if active {
                                    self.pk_columns.retain(|c| c != col);
                                    FormAudit::new(self.audit_sink.clone(), "PkChecks").action(format!(
                                        "Removed PK column '{}'. Active PK: [{}].",
                                        col,
                                        self.pk_columns.join(", ")
                                    ));
                                } else {
                                    self.pk_columns.push(col.clone());
                                    FormAudit::new(self.audit_sink.clone(), "PkChecks").action(format!(
                                        "Added PK column '{}'. Active PK: [{}].",
                                        col,
                                        self.pk_columns.join(", ")
                                    ));
                                }
                                if let Some(ds) = &self.dataset {
                                    if self.pk_columns.is_empty() {
                                        self.pk_result = None;
                                    } else {
                                        let res = run_pk_check(ds, &self.pk_columns);
                                        log_pk(&self.audit_sink, &res, self.dedup_policy);
                                        self.pk_result = Some(res);
                                    }
                                }
                                dirty = true;
                            }
                        }
                    });
                });

            let live_pk = if !self.pk_columns.is_empty() {
                self.dataset.as_ref().map(|ds| run_pk_check(ds, &self.pk_columns))
            } else {
                None
            };
            if let Some(ref res) = live_pk {
                ui.add_space(8.0);
                if res.duplicate_row_count > 0 {
                    let resolved = self.dedup_policy != DedupPolicy::None;
                    egui::Frame::none()
                        .fill(if resolved { AMBER_BG } else { Color32::from_rgb(254, 242, 242) })
                        .stroke(Stroke::new(1.6, if resolved { AMBER_TEXT } else { RED_TEXT }))
                        .rounding(Rounding::same(5.0))
                        .inner_margin(egui::Margin::same(10.0))
                        .show(ui, |ui| {
                            ui.label(
                                RichText::new(format!(
                                    "Warning: Selected Primary Key has {} duplicate row(s) across {} key group(s).",
                                    res.duplicate_row_count, res.duplicate_key_groups
                                ))
                                .strong()
                                .color(if resolved { AMBER_TEXT } else { RED_DARK }),
                            );
                            if resolved {
                                ui.label(format!(
                                    "Deduplication policy is set to {:?} ({}) — duplicates will be handled on export.",
                                    self.dedup_policy,
                                    dedup_desc(self.dedup_policy)
                                ));
                            } else {
                                ui.label("Please select a Deduplication Policy in Step 2 below (for example KeepFirst or KeepLast) to resolve duplicates.");
                            }
                        });
                } else {
                    egui::Frame::none()
                        .fill(EMERALD_SOFT)
                        .stroke(Stroke::new(1.0, EMERALD_LIGHT_BORDER))
                        .rounding(Rounding::same(5.0))
                        .inner_margin(egui::Margin::same(8.0))
                        .show(ui, |ui| {
                            ui.label(RichText::new("No duplicate keys found for the selected Primary Key.").strong().color(EMERALD_DARK));
                        });
                }
            }

            ui.add_space(8.0);
            ui.horizontal_wrapped(|ui| {
                ui.label(RichText::new("Step 2 — Deduplication Policy:").strong().color(SLATE_TEXT));
                let prev_policy = self.dedup_policy;
                egui::ComboBox::from_id_salt("dedup_combo")
                    .selected_text(format!("{:?}", self.dedup_policy))
                    .width(220.0)
                    .show_ui(ui, |ui| {
                        for (p, label) in [
                            (DedupPolicy::None, "Keep all rows (report only)"),
                            (DedupPolicy::KeepFirst, "Keep first occurrence"),
                            (DedupPolicy::KeepLast, "Keep last occurrence"),
                            (DedupPolicy::QuarantineAllDups, "Quarantine all duplicates"),
                        ] {
                            if ui.selectable_value(&mut self.dedup_policy, p, label).changed() {
                                FormAudit::new(self.audit_sink.clone(), "PkChecks").action(format!(
                                    "Deduplication policy changed: {:?} -> {:?} ({}).",
                                    prev_policy,
                                    self.dedup_policy,
                                    dedup_desc(self.dedup_policy)
                                ));
                                dirty = true;
                            }
                        }
                    });
                if ui.add(primary_button("Run Key Check", scale)).clicked() {
                    if let Some(ds) = &self.dataset {
                        let res = run_pk_check(ds, &self.pk_columns);
                        log_pk(&self.audit_sink, &res, self.dedup_policy);
                        self.pk_result = Some(res);
                    }
                }
            });

            if let Some(res) = &self.pk_result {
                ui.add_space(8.0);
                ui.monospace(format!(
                    "Unique: {} | Dup Groups: {} | Extra Dup Rows: {} | Null Keys: {}",
                    res.unique_keys, res.duplicate_key_groups, res.duplicate_row_count, res.null_key_rows
                ));
                if !res.sample_duplicates.is_empty() {
                    ui.add_space(4.0);
                    for s in res.sample_duplicates.iter().take(5) {
                        let rs = s.rows.iter().take(6).map(|n| n.to_string()).collect::<Vec<_>>().join(", ");
                        ui.label(
                            RichText::new(format!("  Dup key '{}' — {} row(s) [rows: {}]", s.key, s.count, rs))
                                .color(AMBER_TEXT)
                                .small(),
                        );
                    }
                }
            }

            ui.add_space(16.0);
            ui.separator();
            ui.add_space(12.0);
            ui.label(RichText::new("02. Validation Rules").strong().color(EMERALD_DARK).size(fs + 2.0));
            ui.add_space(6.0);

            ui.horizontal_wrapped(|ui| {
                let col_name = headers.get(self.new_rule_col_idx).cloned().unwrap_or_default();
                egui::ComboBox::from_id_salt("rule_col_combo")
                    .selected_text(&col_name)
                    .width(180.0)
                    .show_ui(ui, |ui| {
                        for (i, h) in headers.iter().enumerate() {
                            ui.selectable_value(&mut self.new_rule_col_idx, i, h);
                        }
                    });
                let prev_type = self.new_rule_type;
                egui::ComboBox::from_id_salt("rule_type_combo")
                    .selected_text(format!("{:?}", self.new_rule_type))
                    .width(150.0)
                    .show_ui(ui, |ui| {
                        for t in [
                            ValidationRuleType::NotNull,
                            ValidationRuleType::Regex,
                            ValidationRuleType::MinMax,
                            ValidationRuleType::Enum,
                            ValidationRuleType::Length,
                            ValidationRuleType::Conditional,
                            ValidationRuleType::Compare,
                        ] {
                            ui.selectable_value(&mut self.new_rule_type, t, format!("{t:?}"));
                        }
                    });
                if self.new_rule_type != prev_type {
                    self.new_rule_param_a = if self.new_rule_type == ValidationRuleType::Compare {
                        ">=".to_string()
                    } else {
                        String::new()
                    };
                    self.new_rule_param_b = if matches!(self.new_rule_type, ValidationRuleType::Conditional | ValidationRuleType::Compare) {
                        headers.first().cloned().unwrap_or_default()
                    } else {
                        String::new()
                    };
                    self.new_rule_param_c = "not_null".to_string();
                    self.new_rule_param_d.clear();
                }

                match self.new_rule_type {
                    ValidationRuleType::NotNull => {}
                    ValidationRuleType::Regex => {
                        ui.add(egui::TextEdit::singleline(&mut self.new_rule_param_a).desired_width(210.0).hint_text("Regex pattern e.g. ^[^@]+@[^@]+$"));
                    }
                    ValidationRuleType::MinMax => {
                        ui.add(egui::TextEdit::singleline(&mut self.new_rule_param_a).desired_width(110.0).hint_text("Min (e.g. 0)"));
                        ui.add(egui::TextEdit::singleline(&mut self.new_rule_param_b).desired_width(110.0).hint_text("Max (e.g. 1000)"));
                    }
                    ValidationRuleType::Enum => {
                        ui.add(egui::TextEdit::singleline(&mut self.new_rule_param_a).desired_width(230.0).hint_text("Allowed CSV e.g. USD,EUR,GBP"));
                    }
                    ValidationRuleType::Length => {
                        ui.add(egui::TextEdit::singleline(&mut self.new_rule_param_a).desired_width(110.0).hint_text("Min len"));
                        ui.add(egui::TextEdit::singleline(&mut self.new_rule_param_b).desired_width(110.0).hint_text("Max len"));
                    }
                    ValidationRuleType::Conditional => {
                        ui.add(egui::TextEdit::singleline(&mut self.new_rule_param_a).desired_width(130.0).hint_text("WHEN col == val"));
                        let cur_b = if headers.contains(&self.new_rule_param_b) {
                            self.new_rule_param_b.clone()
                        } else {
                            headers.first().cloned().unwrap_or_default()
                        };
                        self.new_rule_param_b = cur_b.clone();
                        egui::ComboBox::from_id_salt("rule_cond_col_combo")
                            .selected_text(format!("THEN: {cur_b}"))
                            .width(170.0)
                            .show_ui(ui, |ui| {
                                for h in &headers {
                                    ui.selectable_value(&mut self.new_rule_param_b, h.clone(), h);
                                }
                            });
                        egui::ComboBox::from_id_salt("rule_cond_op_combo")
                            .selected_text(self.new_rule_param_c.as_str())
                            .width(110.0)
                            .show_ui(ui, |ui| {
                                for (op, lbl) in [
                                    ("not_null", "Not Null"),
                                    ("gt0", "> 0"),
                                    ("lt0", "< 0"),
                                    ("eq", "Equals"),
                                ] {
                                    ui.selectable_value(&mut self.new_rule_param_c, op.to_string(), lbl);
                                }
                            });
                        if self.new_rule_param_c == "eq" {
                            ui.add(egui::TextEdit::singleline(&mut self.new_rule_param_d).desired_width(120.0).hint_text("Expected value"));
                        }
                    }
                    ValidationRuleType::Compare => {
                        if self.new_rule_param_a.trim().is_empty() {
                            self.new_rule_param_a = ">=".to_string();
                        }
                        egui::ComboBox::from_id_salt("rule_cmp_op_combo")
                            .selected_text(self.new_rule_param_a.as_str())
                            .width(75.0)
                            .show_ui(ui, |ui| {
                                for op in [">=", "<=", ">", "<", "==", "!="] {
                                    ui.selectable_value(&mut self.new_rule_param_a, op.to_string(), op);
                                }
                            });
                        let cur_b = if headers.contains(&self.new_rule_param_b) {
                            self.new_rule_param_b.clone()
                        } else {
                            headers.first().cloned().unwrap_or_default()
                        };
                        self.new_rule_param_b = cur_b.clone();
                        egui::ComboBox::from_id_salt("rule_cmp_col_combo")
                            .selected_text(cur_b)
                            .width(170.0)
                            .show_ui(ui, |ui| {
                                for h in &headers {
                                    ui.selectable_value(&mut self.new_rule_param_b, h.clone(), h);
                                }
                            });
                    }
                }

                ui.add(egui::TextEdit::singleline(&mut self.new_rule_label).desired_width(160.0).hint_text("Label (optional)"));

                if ui.add(primary_button("+ Evaluate Rule", scale)).clicked() && !col_name.is_empty() {
                    let rule_type = self.new_rule_type;
                    let safe_param_b = match rule_type {
                        ValidationRuleType::Conditional | ValidationRuleType::Compare => {
                            if headers.contains(&self.new_rule_param_b) {
                                Some(self.new_rule_param_b.clone())
                            } else {
                                headers.first().cloned()
                            }
                        }
                        ValidationRuleType::NotNull | ValidationRuleType::Regex | ValidationRuleType::Enum => None,
                        _ => {
                            if self.new_rule_param_b.trim().is_empty() { None } else { Some(self.new_rule_param_b.trim().to_string()) }
                        }
                    };
                    let rule = CustomValidationRule {
                        id: format!("r-{}", Utc::now().timestamp_millis()),
                        column: col_name.clone(),
                        rule_type,
                        label: if self.new_rule_label.trim().is_empty() {
                            format!("{col_name} {rule_type:?}")
                        } else {
                            self.new_rule_label.trim().to_string()
                        },
                        param_a: self.new_rule_param_a.clone(),
                        param_b: safe_param_b,
                        param_c: if rule_type == ValidationRuleType::Conditional { Some(self.new_rule_param_c.clone()) } else { None },
                        param_d: if rule_type == ValidationRuleType::Conditional && self.new_rule_param_c == "eq" {
                            Some(self.new_rule_param_d.clone())
                        } else {
                            None
                        },
                        enabled: true,
                    };
                    FormAudit::new(self.audit_sink.clone(), "PkChecks").action(format!(
                        "Added validation rule '{}' on '{}' [{:?} | a='{}' | b='{}' | c='{}' | d='{}'].",
                        rule.label,
                        rule.column,
                        rule.rule_type,
                        rule.param_a,
                        rule.param_b.as_deref().unwrap_or(""),
                        rule.param_c.as_deref().unwrap_or(""),
                        rule.param_d.as_deref().unwrap_or("")
                    ));
                    self.custom_rules.push(rule);
                    self.new_rule_label.clear();
                    if rule_type != ValidationRuleType::Compare {
                        self.new_rule_param_a.clear();
                    }
                    if !matches!(rule_type, ValidationRuleType::Conditional | ValidationRuleType::Compare) {
                        self.new_rule_param_b.clear();
                    }
                    self.new_rule_param_d.clear();
                    if let Some(ds) = &self.dataset {
                        let results = run_custom_rules(ds, &self.custom_rules);
                        log_rules(&self.audit_sink, &results);
                        self.rule_results = results;
                    }
                    dirty = true;
                }
            });

            if self.new_rule_type == ValidationRuleType::NotNull {
                ui.add_space(3.0);
                ui.label(
                    RichText::new("Detects blanks, whitespace-only cells (including NBSP/zero-width), and null tokens: null, N/A, #N/A, NA, None, NaN, nil, undefined.")
                        .color(SLATE_MUTED)
                        .small(),
                );
            }

            ui.add_space(10.0);
            let mut remove_idx: Option<usize> = None;
            let mut toggled_msg: Option<String> = None;
            let mut need_rerun = false;
            if !self.custom_rules.is_empty() {
                ui.label(RichText::new(format!("Active Rules & Evaluation Results ({})", self.custom_rules.len())).strong().color(SLATE_TEXT));
                ui.add_space(4.0);
                egui::Grid::new("pk_active_rules_grid")
                    .striped(true)
                    .spacing([14.0, 6.0])
                    .show(ui, |ui| {
                        ui.label(RichText::new("On").strong().color(EMERALD_DARK));
                        ui.label(RichText::new("Rule Label").strong().color(EMERALD_DARK));
                        ui.label(RichText::new("Column").strong().color(EMERALD_DARK));
                        ui.label(RichText::new("Check Type").strong().color(EMERALD_DARK));
                        ui.label(RichText::new("Options / Criteria").strong().color(EMERALD_DARK));
                        ui.label(RichText::new("Passed").strong().color(EMERALD_DARK));
                        ui.label(RichText::new("Failed").strong().color(EMERALD_DARK));
                        ui.label(RichText::new("Del").strong().color(EMERALD_DARK));
                        ui.end_row();

                        for (idx, rule) in self.custom_rules.iter_mut().enumerate() {
                            if ui.checkbox(&mut rule.enabled, "").changed() {
                                toggled_msg = Some(format!(
                                    "Validation rule '{}' ({} · {:?}) {}.",
                                    rule.label,
                                    rule.column,
                                    rule.rule_type,
                                    if rule.enabled { "enabled" } else { "disabled" }
                                ));
                                need_rerun = true;
                                dirty = true;
                            }
                            ui.label(&rule.label);
                            ui.monospace(&rule.column);
                            ui.monospace(format!("{:?}", rule.rule_type));
                            let criteria = match rule.rule_type {
                                ValidationRuleType::NotNull => "Not blank / null token".to_string(),
                                ValidationRuleType::Conditional => format!(
                                    "WHEN '{}' -> THEN {} {} {}",
                                    rule.param_a,
                                    rule.param_b.as_deref().unwrap_or(""),
                                    rule.param_c.as_deref().unwrap_or("not_null"),
                                    rule.param_d.as_deref().unwrap_or("")
                                ),
                                ValidationRuleType::Compare => format!(
                                    "{} {}",
                                    if rule.param_a.is_empty() { ">=" } else { &rule.param_a },
                                    rule.param_b.as_deref().unwrap_or("")
                                ),
                                ValidationRuleType::MinMax | ValidationRuleType::Length => format!(
                                    "[{}, {}]",
                                    if rule.param_a.is_empty() { "-inf" } else { &rule.param_a },
                                    rule.param_b.as_deref().filter(|s| !s.is_empty()).unwrap_or("inf")
                                ),
                                _ => if rule.param_a.is_empty() { "-".to_string() } else { rule.param_a.clone() },
                            };
                            ui.monospace(criteria);
                            if !rule.enabled {
                                ui.label("-");
                                ui.label(RichText::new("Disabled").color(SLATE_MUTED).italics());
                            } else if let Some(res) = self.rule_results.iter().find(|r| r.rule_id == rule.id) {
                                ui.colored_label(EMERALD_DARK, res.passed.to_string());
                                ui.colored_label(
                                    if res.failed > 0 { RED_TEXT } else { SLATE_MUTED },
                                    RichText::new(res.failed.to_string()).strong(),
                                );
                            } else {
                                ui.label("-");
                                ui.label(RichText::new("Pending").color(AMBER_TEXT).small());
                            }
                            if ui.add(danger_button("Delete", scale)).clicked() {
                                remove_idx = Some(idx);
                            }
                            ui.end_row();
                        }
                    });

                for rule in &self.custom_rules {
                    if rule.enabled {
                        if let Some(res) = self.rule_results.iter().find(|r| r.rule_id == rule.id) {
                            if res.failed > 0 && !res.sample_failures.is_empty() {
                                ui.add_space(4.0);
                                ui.label(RichText::new(format!("Sample failures — {} ({} failing):", rule.label, res.failed)).strong().color(RED_DARK).small());
                                for f in res.sample_failures.iter().take(5) {
                                    ui.label(
                                        RichText::new(format!("    Row {}: '{}' — {}", f.row_num, f.value, f.reason))
                                            .color(RED_TEXT)
                                            .small(),
                                    );
                                }
                            }
                        }
                    }
                }
            }
            if let Some(msg) = toggled_msg {
                FormAudit::new(self.audit_sink.clone(), "PkChecks").action(msg);
            }
            if let Some(idx) = remove_idx {
                let removed = self.custom_rules.remove(idx);
                FormAudit::new(self.audit_sink.clone(), "PkChecks").action(format!(
                    "Deleted validation rule '{}' ({} · {:?}).",
                    removed.label, removed.column, removed.rule_type
                ));
                need_rerun = true;
                dirty = true;
            }
            if need_rerun {
                if let Some(ds) = &self.dataset {
                    let results = run_custom_rules(ds, &self.custom_rules);
                    log_rules(&self.audit_sink, &results);
                    self.rule_results = results;
                }
            }

            if let Some(ds) = &self.dataset {
                ui.add_space(14.0);
                ui.separator();
                ui.add_space(8.0);
                ui.label(
                    RichText::new(format!(
                        "Column Profile — Active File ({} · {} rows · {} cols)",
                        ds.file_name,
                        ds.total_rows,
                        ds.profiles.len()
                    ))
                    .strong()
                    .color(EMERALD_DARK)
                    .size(fs + 0.5),
                );
                ui.label(RichText::new("Click any column row button to select it as Primary Column above.").color(SLATE_MUTED).small());
                ui.add_space(4.0);
                egui::ScrollArea::horizontal().id_salt("pk_col_profile_scroll").show(ui, |ui| {
                    egui::Grid::new("pk_col_profile_grid").striped(true).spacing([14.0, 6.0]).show(ui, |ui| {
                        ui.label(RichText::new("#").strong().color(EMERALD_DARK));
                        ui.label(RichText::new("Column").strong().color(EMERALD_DARK));
                        ui.label(RichText::new("Inferred Type").strong().color(EMERALD_DARK));
                        ui.label(RichText::new("Non-Null").strong().color(EMERALD_DARK));
                        ui.label(RichText::new("Null / Blank").strong().color(EMERALD_DARK));
                        ui.label(RichText::new("Distinct").strong().color(EMERALD_DARK));
                        ui.label(RichText::new("Range / Length").strong().color(EMERALD_DARK));
                        ui.label(RichText::new("PII").strong().color(EMERALD_DARK));
                        ui.label(RichText::new("Sample Values").strong().color(EMERALD_DARK));
                        ui.end_row();

                        for p in &ds.profiles {
                            ui.monospace((p.index + 1).to_string());
                            let selected = self.new_rule_col_idx == p.index;
                            let col_lbl = if selected { format!("* {}", p.name) } else { p.name.clone() };
                            if ui.selectable_label(selected, RichText::new(col_lbl).monospace().strong()).clicked() {
                                self.new_rule_col_idx = p.index;
                            }
                            ui.monospace(format!("{:?}", p.inferred_type));
                            ui.monospace(p.non_null_count.to_string());
                            ui.colored_label(
                                if p.null_count > 0 { RED_TEXT } else { SLATE_MUTED },
                                RichText::new(p.null_count.to_string()).monospace().strong(),
                            );
                            ui.monospace(p.distinct_count.to_string());
                            let range_txt = match (p.min_numeric, p.max_numeric) {
                                (Some(lo), Some(hi)) => format!("{lo} .. {hi}"),
                                _ => format!("{}-{} chars", p.min_length, p.max_length),
                            };
                            ui.label(RichText::new(range_txt).small());
                            if let Some(pii) = &p.pii_suspect {
                                ui.colored_label(AMBER_TEXT, RichText::new(pii).strong());
                            } else {
                                ui.label("-");
                            }
                            ui.monospace(p.sample_values.iter().take(3).cloned().collect::<Vec<_>>().join(", "));
                            ui.end_row();
                        }
                    });
                });
            }

            ui.add_space(14.0);
            ui.separator();
            ui.add_space(8.0);
            ui.label(RichText::new("Validation Rule Reference Guide — How Each Check Works").strong().color(EMERALD_DARK).size(fs + 0.5));
            ui.add_space(4.0);
            egui::ScrollArea::horizontal().id_salt("pk_rule_guide_scroll").show(ui, |ui| {
                egui::Grid::new("pk_rule_guide_grid").striped(true).spacing([14.0, 7.0]).show(ui, |ui| {
                    ui.label(RichText::new("Rule Type").strong().color(EMERALD_DARK));
                    ui.label(RichText::new("What It Does").strong().color(EMERALD_DARK));
                    ui.label(RichText::new("Applicable Data Types").strong().color(EMERALD_DARK));
                    ui.label(RichText::new("Sample Inputs / Options").strong().color(EMERALD_DARK));
                    ui.label(RichText::new("Example").strong().color(EMERALD_DARK));
                    ui.end_row();

                    for (rtype, desc, types, sample, ex) in [
                        (
                            "NotNull",
                            "Flags empty cells, whitespace-only text, and null tokens (null, N/A, #N/A, NA, None, NaN, nil, undefined).",
                            "All types (String, Int64, Float64, Decimal, Boolean, Date, Timestamp)",
                            "No parameters needed (optional Label only).",
                            "order_id -> fails '', '   ', 'NULL', 'N/A'.",
                        ),
                        (
                            "Regex",
                            "Checks non-blank cells against a regex pattern. Blank cells pass (pair with NotNull if required).",
                            "String (emails, phones, UUIDs, codes, text dates)",
                            "Regex pattern, e.g. ^[^@]+@[^@]+$",
                            "email -> passes 'a@b.com', fails 'bad-email'.",
                        ),
                        (
                            "MinMax",
                            "Checks numeric values fall inside [Min, Max]. Strips $, EUR, GBP, commas, and (123) negatives.",
                            "Int64, Float64, Decimal (or numeric strings)",
                            "Min: 0, Max: 50000 (leave either blank for one-sided).",
                            "amount [0, 50000] -> fails -5 and 75000.",
                        ),
                        (
                            "Enum",
                            "Checks each value belongs to an approved comma-separated list (case-insensitive, trimmed).",
                            "String, Boolean, status/code columns",
                            "settled,pending,refunded or USD,EUR,GBP",
                            "currency -> passes 'USD'/'usd', fails 'XYZ'.",
                        ),
                        (
                            "Length",
                            "Checks character length falls within [Min Len, Max Len]. Leave either blank for one-sided.",
                            "String, fixed codes (country, ZIP, SKU, ID)",
                            "Min len: 2, Max len: 2 (or 5 to 10).",
                            "country_code [2, 2] -> passes 'US', fails 'USA'.",
                        ),
                        (
                            "Conditional",
                            "When Primary Column matches a trigger value (blank matches nulls), enforces a check on the THEN column.",
                            "Any trigger; THEN: NotNull (all), >0/<0 (numeric), Equals (all)",
                            "WHEN: refunded | THEN: refund_amt | Check: > 0.",
                            "If status='refunded' then refund_amt > 0.",
                        ),
                        (
                            "Compare",
                            "Compares Primary Column vs Other Column row-by-row (numeric, ISO date, or case-insensitive text).",
                            "Int64, Float64, Decimal, Date, Timestamp, String",
                            "Operator: >=, <=, >, <, ==, != + Other Column.",
                            "ship_date >= order_date or net <= gross.",
                        ),
                    ] {
                        ui.label(RichText::new(rtype).strong().color(SLATE_TEXT));
                        ui.label(desc);
                        ui.label(types);
                        ui.monospace(sample);
                        ui.monospace(ex);
                        ui.end_row();
                    }
                });
            });
        });

        if dirty {
            self.sync_active_template();
        }
    }

    fn render_schema_cast_body(&mut self, ui: &mut egui::Ui) {
        self.draw_active_file_strip(ui);
        if self.dataset.is_none() || self.cast_rules.is_empty() {
            ui.label("No active file loaded. Open File -> Ingest & Queue from the top menu.");
            return;
        }
        let mut dirty = false;
        let mut audit_msgs: Vec<String> = Vec::new();
        let tpl_tag = self
            .active_template_label()
            .map(|t| format!(" [template: {t}]"))
            .unwrap_or_default();

        if let Some(tpl_label) = self.active_template_label() {
            egui::Frame::none()
                .fill(EMERALD_SOFT)
                .stroke(Stroke::new(1.0, EMERALD_LIGHT_BORDER))
                .inner_margin(egui::Margin::symmetric(10.0, 6.0))
                .rounding(Rounding::same(5.0))
                .show(ui, |ui| {
                    ui.colored_label(EMERALD_DARK, format!("Auto-saving schema & cast edits to template: {tpl_label}"));
                });
            ui.add_space(8.0);
        }

        let scale = self.config.ui_button_scale;
        let total_rows = self.dataset.as_ref().map(|d| d.rows.len()).unwrap_or(0);
        let total_cols_ds = self.dataset.as_ref().map(|d| d.headers.len()).unwrap_or(0).max(1);
        let total_cells = total_rows * total_cols_ds;
        let active_rules_count = self.cast_rules.iter().filter(|r| r.enabled).count();
        let is_memory_intensive = total_cells >= 25_000
            || total_rows >= 3_000
            || self.cast_rules.iter().any(|r| r.enabled && (r.collapse_whitespace || !r.value_map.trim().is_empty()));
        let is_running = self.cast_progress.as_ref().map(|p| p.running).unwrap_or(false);

        let default_err_col = self.cast_rules.iter().find_map(|r| {
            if r.enabled && (r.fill_blanks || r.on_failure == OnCastFailure::DefaultValue) {
                match validate_and_normalize_default(&r.default_value, r) {
                    Err(err) => Some((r.column.clone(), err)),
                    Ok(_) => None,
                }
            } else {
                None
            }
        });
        let can_apply = !is_running && default_err_col.is_none();

        egui::Frame::none()
            .fill(Color32::WHITE)
            .stroke(Stroke::new(1.5, EMERALD_ACCENT))
            .inner_margin(egui::Margin::same(12.0))
            .rounding(Rounding::same(6.0))
            .show(ui, |ui| {
                ui.horizontal_wrapped(|ui| {
                    ui.label(RichText::new("Apply Schema & Type Casting Rules to Dataset").strong().color(SLATE_TEXT));
                    ui.colored_label(
                        if is_memory_intensive { AMBER_TEXT } else { EMERALD_DARK },
                        if is_memory_intensive {
                            "[Memory-Intensive Chunked Pass]"
                        } else {
                            "[Lightweight Pass]"
                        },
                    );
                    ui.label(format!(
                        "{total_rows} rows x {total_cols_ds} cols = {total_cells} cells ({active_rules_count} active rules)"
                    ));
                    ui.add_enabled_ui(can_apply, |ui| {
                        if ui
                            .add(primary_button(
                                if is_running { "Applying Rules..." } else { "Apply Rules to Data" },
                                scale,
                            ))
                            .clicked()
                        {
                            self.start_cast_apply(ui.ctx().clone());
                        }
                    });
                    if is_running && ui.add(secondary_button("Cancel", scale)).clicked() {
                        self.cancel_cast_apply();
                    }
                });

                if let Some((col, err)) = &default_err_col {
                    ui.add_space(4.0);
                    ui.colored_label(
                        RED_TEXT,
                        format!("⚠️ Cannot apply: Column '{col}' has invalid default value: {err}"),
                    );
                }

                if self.cast_dirty_since_apply && !is_running && self.cast_progress.is_some() {
                    ui.add_space(4.0);
                    ui.colored_label(
                        AMBER_TEXT,
                        "Rules changed since last run — click 'Apply Rules to Data' to refresh timings and counts.",
                    );
                }

                if let Some(cp) = &self.cast_progress {
                    ui.add_space(8.0);
                    let bg = if cp.aborted {
                        Color32::from_rgb(254, 242, 242)
                    } else if cp.cancelled {
                        AMBER_BG
                    } else {
                        EMERALD_SOFT
                    };
                    egui::Frame::none()
                        .fill(bg)
                        .stroke(Stroke::new(1.0, if cp.aborted { RED_TEXT } else { EMERALD_LIGHT_BORDER }))
                        .inner_margin(egui::Margin::same(10.0))
                        .rounding(Rounding::same(5.0))
                        .show(ui, |ui| {
                            ui.horizontal_wrapped(|ui| {
                                ui.label(RichText::new(&cp.stage).strong().color(SLATE_TEXT));
                                ui.monospace(format!(
                                    "{:.0}% ({}/{} rows)",
                                    cp.percent * 100.0,
                                    cp.rows_processed,
                                    cp.total_rows
                                ));
                            });
                            ui.add_space(4.0);
                            draw_high_contrast_progress_bar(
                                ui,
                                cp.percent.clamp(0.0, 1.0),
                                if cp.aborted { RED_TEXT } else { EMERALD_PRIMARY },
                                &format!(
                                    "{:.0}% — Batch {}/{} · Col: {}",
                                    cp.percent * 100.0,
                                    cp.current_batch,
                                    cp.total_batches,
                                    cp.active_column
                                ),
                                self.config.ui_font_size,
                            );
                            ui.add_space(4.0);
                            ui.label(&cp.detail);
                            let eta_label = if cp.running {
                                cp.eta_ms.map(format_duration_ms).unwrap_or_else(|| "Calculating...".to_string())
                            } else {
                                format_duration_ms(cp.elapsed_ms)
                            };
                            ui.horizontal_wrapped(|ui| {
                                ui.monospace(format!("Elapsed: {}", format_duration_ms(cp.elapsed_ms)));
                                ui.monospace(format!(
                                    "{}: {}",
                                    if cp.running { "Approx Remaining" } else { "Total Time" },
                                    eta_label
                                ));
                                ui.monospace(format!("Speed: {} rows/s", cp.rows_per_sec));
                                ui.colored_label(EMERALD_DARK, format!("Clean: {}", cp.clean_rows));
                                ui.colored_label(RED_TEXT, format!("Rejected: {}", cp.rejected_rows));
                                ui.label(format!(
                                    "Coerced Nulls: {} | Defaulted: {} | Lossy: {} | Deduped: {}",
                                    cp.coerced_nulls, cp.defaulted_cells, cp.lossy_conversions, cp.deduped_rows
                                ));
                            });
                        });
                }
            });
        ui.add_space(10.0);

        let collapse_count = self.cast_rules.iter().filter(|r| r.collapse_whitespace).count();
        let total_cols = self.cast_rules.len();
        let mut all_collapsed = total_cols > 0 && collapse_count == total_cols;
        egui::Frame::none()
            .fill(EMERALD_SOFT)
            .stroke(Stroke::new(1.0, EMERALD_LIGHT_BORDER))
            .inner_margin(egui::Margin::symmetric(12.0, 8.0))
            .rounding(Rounding::same(5.0))
            .show(ui, |ui| {
                ui.horizontal_wrapped(|ui| {
                    if ui
                        .checkbox(
                            &mut all_collapsed,
                            RichText::new("Remove extra spaces for all columns (double, triple+ -> single space)").strong(),
                        )
                        .changed()
                    {
                        let changed_cols: Vec<String> = self
                            .cast_rules
                            .iter()
                            .filter(|r| r.collapse_whitespace != all_collapsed)
                            .map(|r| r.column.clone())
                            .collect();
                        for r in &mut self.cast_rules {
                            r.collapse_whitespace = all_collapsed;
                        }
                        if !changed_cols.is_empty() {
                            audit_msgs.push(format!(
                                "Bulk ALL-COLUMNS update — collapse_whitespace: {} -> {} ({}/{} cols changed: {}){tpl_tag}",
                                !all_collapsed,
                                all_collapsed,
                                changed_cols.len(),
                                total_cols,
                                changed_cols.join(", ")
                            ));
                        }
                        dirty = true;
                    }
                    ui.colored_label(EMERALD_DARK, format!("({collapse_count}/{total_cols} cols)"));
                    if ui.add(primary_button("Enable All", scale)).clicked() {
                        let changed_cols: Vec<String> = self
                            .cast_rules
                            .iter()
                            .filter(|r| !r.collapse_whitespace)
                            .map(|r| r.column.clone())
                            .collect();
                        for r in &mut self.cast_rules {
                            r.collapse_whitespace = true;
                        }
                        audit_msgs.push(format!(
                            "Bulk Enable All 'Remove extra spaces' — collapse_whitespace: true ({}/{} cols changed: {}){tpl_tag}",
                            changed_cols.len(),
                            total_cols,
                            if changed_cols.is_empty() { "already enabled for all".to_string() } else { changed_cols.join(", ") }
                        ));
                        dirty = true;
                    }
                    if ui.add(secondary_button("Disable All", scale)).clicked() {
                        let changed_cols: Vec<String> = self
                            .cast_rules
                            .iter()
                            .filter(|r| r.collapse_whitespace)
                            .map(|r| r.column.clone())
                            .collect();
                        for r in &mut self.cast_rules {
                            r.collapse_whitespace = false;
                        }
                        audit_msgs.push(format!(
                            "Bulk Disable All 'Remove extra spaces' — collapse_whitespace: false ({}/{} cols changed: {}){tpl_tag}",
                            changed_cols.len(),
                            total_cols,
                            if changed_cols.is_empty() { "already disabled for all".to_string() } else { changed_cols.join(", ") }
                        ));
                        dirty = true;
                    }
                });
            });
        ui.add_space(10.0);

        ui.label(RichText::new("Tip: Click any Column button below to open its rename, default value, formatting, and live preview options.").color(EMERALD_DARK));
        ui.add_space(4.0);
        egui::ScrollArea::both().auto_shrink([false, false]).show(ui, |ui| {
            egui::Grid::new("cast_grid").striped(true).spacing([18.0, 10.0]).show(ui, |ui| {
                ui.label(RichText::new("Column (Click to Edit)").strong().color(EMERALD_DARK));
                ui.label(RichText::new("Detected").strong().color(EMERALD_DARK));
                ui.label(RichText::new("Target Type").strong().color(EMERALD_DARK));
                ui.label(RichText::new("On Failure").strong().color(EMERALD_DARK));
                ui.label(RichText::new("Fill Blanks").strong().color(EMERALD_DARK));
                ui.label(RichText::new("Collapse Spaces").strong().color(EMERALD_DARK));
                ui.label(RichText::new("Status").strong().color(EMERALD_DARK));
                ui.end_row();

                for (i, rule) in self.cast_rules.iter_mut().enumerate() {
                    let is_sel = self.selected_cast_col_idx == i;
                    let display_col = if !rule.rename_to.trim().is_empty() && rule.rename_to.trim() != rule.column {
                        format!("{} -> {} ({})", rule.column, rule.rename_to.trim(), if is_sel { "Editing" } else { "Edit" })
                    } else {
                        format!("{} ({})", rule.column, if is_sel { "Editing" } else { "Edit" })
                    };
                    let col_btn = egui::Button::new(
                        RichText::new(display_col)
                            .strong()
                            .color(if is_sel { Color32::WHITE } else { EMERALD_DARK }),
                    )
                    .fill(if is_sel { EMERALD_PRIMARY } else { Color32::WHITE })
                    .stroke(Stroke::new(1.5, if is_sel { EMERALD_DARK } else { EMERALD_ACCENT }))
                    .rounding(Rounding::same(5.0))
                    .min_size(Vec2::new(150.0, 30.0));
                    if ui.add(col_btn).clicked() {
                        self.selected_cast_col_idx = i;
                        audit_msgs.push(format!(
                            "Selected column '{}' for schema editing ({:?} -> {:?}){tpl_tag}",
                            rule.column, rule.source_type, rule.target_type
                        ));
                    }
                    ui.monospace(format!("{:?}", rule.source_type));
                    let prev_target = rule.target_type;
                    egui::ComboBox::from_id_salt(("cast_target", i))
                        .selected_text(format!("{:?}", rule.target_type))
                        .width(150.0)
                        .show_ui(ui, |ui| {
                            for dt in [
                                DataType::String,
                                DataType::Int64,
                                DataType::Float64,
                                DataType::Decimal,
                                DataType::Boolean,
                                DataType::Date,
                                DataType::Timestamp,
                            ] {
                                if ui.selectable_value(&mut rule.target_type, dt, format!("{dt:?}")).changed() {
                                    dirty = true;
                                }
                            }
                        });
                    if rule.target_type != prev_target {
                        let prev_lossy = rule.allow_lossy;
                        rule.allow_lossy = lossy_warning(rule.source_type, rule.target_type).is_none();
                        let lossy_note = if rule.allow_lossy != prev_lossy {
                            format!(", allow_lossy: {} -> {}", prev_lossy, rule.allow_lossy)
                        } else {
                            String::new()
                        };
                        audit_msgs.push(format!(
                            "Column '{}': target_type: {:?} -> {:?}{lossy_note}{tpl_tag}",
                            rule.column, prev_target, rule.target_type
                        ));
                        dirty = true;
                    }
                    let prev_fail = rule.on_failure;
                    egui::ComboBox::from_id_salt(("cast_fail", i))
                        .selected_text(format!("{:?}", rule.on_failure))
                        .width(160.0)
                        .show_ui(ui, |ui| {
                            for fp in [
                                OnCastFailure::CoerceNull,
                                OnCastFailure::RejectRow,
                                OnCastFailure::DefaultValue,
                                OnCastFailure::KeepRaw,
                                OnCastFailure::AbortRun,
                            ] {
                                if ui.selectable_value(&mut rule.on_failure, fp, format!("{fp:?}")).changed() {
                                    dirty = true;
                                }
                            }
                        });
                    if rule.on_failure != prev_fail {
                        audit_msgs.push(format!(
                            "Column '{}': on_failure: {:?} -> {:?}{tpl_tag}",
                            rule.column, prev_fail, rule.on_failure
                        ));
                    }
                    let prev_fill = rule.fill_blanks;
                    if ui.checkbox(&mut rule.fill_blanks, "Default").changed() {
                        audit_msgs.push(format!(
                            "Column '{}': fill_blanks: {} -> {} (default_value='{}'){tpl_tag}",
                            rule.column,
                            prev_fill,
                            rule.fill_blanks,
                            if rule.default_value.is_empty() { "(empty)" } else { &rule.default_value }
                        ));
                        dirty = true;
                    }
                    let prev_collapse = rule.collapse_whitespace;
                    if ui.checkbox(&mut rule.collapse_whitespace, "2+ -> 1").changed() {
                        audit_msgs.push(format!(
                            "Column '{}': collapse_whitespace (remove extra spaces): {} -> {}{tpl_tag}",
                            rule.column, prev_collapse, rule.collapse_whitespace
                        ));
                        dirty = true;
                    }
                    if lossy_warning(rule.source_type, rule.target_type).is_some() {
                        let ok = rule.allow_lossy && !rule.lossy_reason.trim().is_empty();
                        ui.colored_label(if ok { AMBER_TEXT } else { RED_TEXT }, if ok { "lossy ok" } else { "confirm loss" });
                    } else {
                        ui.colored_label(EMERALD_DARK, "safe");
                    }
                    ui.end_row();
                }
            });

            ui.add_space(14.0);
            ui.separator();
            ui.add_space(8.0);
            let sel_col_idx = self.selected_cast_col_idx;
            let ds_opt = self.dataset.clone();
            let mut next_selected_idx: Option<usize> = None;
            ui.columns(2, |cols| {
                let ui = &mut cols[0];
                if let Some(rule) = self.cast_rules.get_mut(sel_col_idx) {
                    ui.label(
                        RichText::new(format!("Options for {} ({:?} -> {:?})", rule.column, rule.source_type, rule.target_type))
                            .strong()
                            .color(EMERALD_DARK),
                    );
                ui.add_space(4.0);
                egui::Frame::none()
                    .fill(EMERALD_SOFT)
                    .stroke(Stroke::new(1.0, EMERALD_LIGHT_BORDER))
                    .inner_margin(egui::Margin::same(10.0))
                    .rounding(Rounding::same(5.0))
                    .show(ui, |ui| {
                        ui.horizontal(|ui| {
                            ui.label(RichText::new("Rename Column to:").strong().color(EMERALD_DARK));
                            let prev_rename = rule.rename_to.clone();
                            if ui
                                .add(
                                    egui::TextEdit::singleline(&mut rule.rename_to)
                                        .desired_width(240.0)
                                        .hint_text(&rule.column),
                                )
                                .changed()
                                && rule.rename_to != prev_rename
                            {
                                let old_lbl = if prev_rename.is_empty() { "(empty)" } else { &prev_rename };
                                let new_lbl = if rule.rename_to.is_empty() { "(empty)" } else { &rule.rename_to };
                                audit_msgs.push(format!(
                                    "Column '{}': rename_to: \\"{}\\" -> \\"{}\\"{tpl_tag}",
                                    rule.column, old_lbl, new_lbl
                                ));
                                dirty = true;
                            }
                            if !rule.rename_to.trim().is_empty() && ui.button("Reset").clicked() {
                                let old_lbl = rule.rename_to.clone();
                                rule.rename_to.clear();
                                audit_msgs.push(format!(
                                    "Column '{}': rename_to reset: \\"{}\\" -> \\"(empty)\\"{tpl_tag}",
                                    rule.column, old_lbl
                                ));
                                dirty = true;
                            }
                        });
                        ui.label(
                            RichText::new("Saved directly into the active template (along with defaults) and applied on export.")
                                .small()
                                .color(SLATE_MUTED),
                        );
                    });
                ui.add_space(4.0);
                if let Some(warn) = lossy_warning(rule.source_type, rule.target_type) {
                    egui::Frame::none()
                        .fill(AMBER_BG)
                        .stroke(Stroke::new(1.0, AMBER_TEXT))
                        .inner_margin(egui::Margin::same(10.0))
                        .rounding(Rounding::same(5.0))
                        .show(ui, |ui| {
                            ui.colored_label(AMBER_TEXT, warn);
                            let prev_lossy = rule.allow_lossy;
                            if ui.checkbox(&mut rule.allow_lossy, "I am OK with potential data loss").changed() {
                                audit_msgs.push(format!(
                                    "Column '{}': allow_lossy: {} -> {}{tpl_tag}",
                                    rule.column, prev_lossy, rule.allow_lossy
                                ));
                                dirty = true;
                            }
                            if rule.allow_lossy {
                                ui.horizontal(|ui| {
                                    ui.label("Approval reason:");
                                    let prev_reason = rule.lossy_reason.clone();
                                    if ui.add(egui::TextEdit::singleline(&mut rule.lossy_reason).desired_width(340.0)).changed()
                                        && rule.lossy_reason != prev_reason
                                    {
                                        let old_lbl = if prev_reason.is_empty() { "(empty)" } else { &prev_reason };
                                        let new_lbl = if rule.lossy_reason.is_empty() { "(empty)" } else { &rule.lossy_reason };
                                        audit_msgs.push(format!(
                                            "Column '{}': lossy_reason: \\"{}\\" -> \\"{}\\"{tpl_tag}",
                                            rule.column, old_lbl, new_lbl
                                        ));
                                        dirty = true;
                                    }
                                });
                            }
                        });
                }
                if rule.target_type == DataType::Int64 {
                    let prev_round = rule.rounding_mode;
                    ui.horizontal(|ui| {
                        ui.label("Rounding:");
                        egui::ComboBox::from_id_salt("round_mode_combo")
                            .selected_text(format!("{:?}", rule.rounding_mode))
                            .width(160.0)
                            .show_ui(ui, |ui| {
                                for m in [RoundingMode::Round, RoundingMode::Truncate, RoundingMode::Floor, RoundingMode::Ceil] {
                                    if ui.selectable_value(&mut rule.rounding_mode, m, format!("{m:?}")).changed() {
                                        dirty = true;
                                    }
                                }
                            });
                    });
                    if rule.rounding_mode != prev_round {
                        audit_msgs.push(format!(
                            "Column '{}': rounding_mode: {:?} -> {:?}{tpl_tag}",
                            rule.column, prev_round, rule.rounding_mode
                        ));
                    }
                }
                let prev_strip = rule.strip_currency_and_commas;
                if ui.checkbox(&mut rule.strip_currency_and_commas, "Strip currency symbols & commas").changed() {
                    audit_msgs.push(format!(
                        "Column '{}': strip_currency_and_commas: {} -> {}{tpl_tag}",
                        rule.column, prev_strip, rule.strip_currency_and_commas
                    ));
                    dirty = true;
                }
                let prev_trim = rule.trim_whitespace;
                if ui.checkbox(&mut rule.trim_whitespace, "Trim leading & trailing whitespace").changed() {
                    audit_msgs.push(format!(
                        "Column '{}': trim_whitespace: {} -> {}{tpl_tag}",
                        rule.column, prev_trim, rule.trim_whitespace
                    ));
                    dirty = true;
                }
                let prev_collapse_opt = rule.collapse_whitespace;
                if ui.checkbox(&mut rule.collapse_whitespace, "Remove extra spaces (double, triple+ -> single space)").changed() {
                    audit_msgs.push(format!(
                        "Column '{}': collapse_whitespace (remove extra spaces): {} -> {}{tpl_tag}",
                        rule.column, prev_collapse_opt, rule.collapse_whitespace
                    ));
                    dirty = true;
                }

                ui.add_space(6.0);
                let prev_fill_opt = rule.fill_blanks;
                if ui.checkbox(&mut rule.fill_blanks, "Fill blank / empty rows with default value").changed() {
                    audit_msgs.push(format!(
                        "Column '{}': fill_blanks: {} -> {} (default_value='{}'){tpl_tag}",
                        rule.column,
                        prev_fill_opt,
                        rule.fill_blanks,
                        if rule.default_value.is_empty() { "(empty)" } else { &rule.default_value }
                    ));
                    dirty = true;
                }
                if rule.fill_blanks || rule.on_failure == OnCastFailure::DefaultValue {
                    let hint = match rule.target_type {
                        DataType::Int64 => "Whole numbers only (e.g. 0, -1, 42)",
                        DataType::Float64 | DataType::Decimal => "Numbers or decimals (e.g. 0.00, 12.50, -3.25)",
                        DataType::Date => "Date only in preferred format (e.g. 2026-01-15, no time)",
                        DataType::Timestamp => "ISO/datetime string (e.g. 2026-01-15T00:00:00Z)",
                        DataType::Boolean => "Boolean token (e.g. true or false)",
                        DataType::String => "Text string (e.g. N/A or Unknown)",
                    };
                    let mut def_changed = false;
                    let prev_def = rule.default_value.clone();
                    egui::Frame::none()
                        .fill(EMERALD_SOFT)
                        .stroke(Stroke::new(1.0, EMERALD_LIGHT_BORDER))
                        .inner_margin(egui::Margin::same(10.0))
                        .rounding(Rounding::same(5.0))
                        .show(ui, |ui| {
                            ui.horizontal(|ui| {
                                ui.label(RichText::new("Default Value:").strong());
                                if ui.add(egui::TextEdit::singleline(&mut rule.default_value).desired_width(220.0)).changed() {
                                    def_changed = rule.default_value != prev_def;
                                    dirty = true;
                                }
                                ui.colored_label(SLATE_MUTED, format!("({hint})"));
                            });
                            match validate_and_normalize_default(&rule.default_value, rule) {
                                Ok(norm) => {
                                    ui.colored_label(EMERALD_DARK, format!("✓ Valid: applies as '{norm}'"));
                                    if def_changed {
                                        let old_lbl = if prev_def.is_empty() { "(empty)" } else { &prev_def };
                                        let new_lbl = if rule.default_value.is_empty() { "(empty)" } else { &rule.default_value };
                                        audit_msgs.push(format!(
                                            "Column '{}': default_value: \\"{}\\" -> \\"{}\\" (valid, applies as '{}'){tpl_tag}",
                                            rule.column, old_lbl, new_lbl, norm
                                        ));
                                    }
                                }
                                Err(err) => {
                                    ui.colored_label(RED_TEXT, format!("✗ Invalid: {err}"));
                                    if def_changed {
                                        let old_lbl = if prev_def.is_empty() { "(empty)" } else { &prev_def };
                                        let new_lbl = if rule.default_value.is_empty() { "(empty)" } else { &rule.default_value };
                                        audit_msgs.push(format!(
                                            "Column '{}': default_value: \\"{}\\" -> \\"{}\\" (invalid: {}){tpl_tag}",
                                            rule.column, old_lbl, new_lbl, err
                                        ));
                                    }
                                }
                            }
                        });
                }

                if rule.target_type == DataType::Date || rule.target_type == DataType::Timestamp {
                    let prev_fmt = rule.date_format.clone();
                    ui.add_space(4.0);
                    ui.horizontal(|ui| {
                        ui.label("Output Date Format:");
                        egui::ComboBox::from_id_salt("pref_date_format_combo")
                            .selected_text(&rule.date_format)
                            .width(170.0)
                            .show_ui(ui, |ui| {
                                for fmt in [
                                    "auto",
                                    "YYYY-MM-DD",
                                    "MM/DD/YYYY",
                                    "DD/MM/YYYY",
                                    "DD-MM-YYYY",
                                    "MM-DD-YYYY",
                                    "YYYY/MM/DD",
                                    "YYYY.MM.DD",
                                    "DD.MM.YYYY",
                                    "MM/DD/YY",
                                    "DD/MM/YY",
                                    "DD MMM YYYY",
                                    "DD MMM YY",
                                    "MMM DD, YYYY",
                                    "YYYYMMDD",
                                    "custom",
                                ] {
                                    if ui.selectable_value(&mut rule.date_format, fmt.to_string(), fmt).changed() {
                                        dirty = true;
                                    }
                                }
                            });
                    });
                    if rule.date_format != prev_fmt {
                        audit_msgs.push(format!(
                            "Column '{}': date_format: \\"{}\\" -> \\"{}\\"{tpl_tag}",
                            rule.column, prev_fmt, rule.date_format
                        ));
                    }
                    if rule.date_format == "custom" {
                        let prev_custom = rule.custom_date_format.clone();
                        ui.horizontal(|ui| {
                            ui.label("Custom Pattern:");
                            if ui.add(egui::TextEdit::singleline(&mut rule.custom_date_format).desired_width(180.0).hint_text("DD/MMM/YY")).changed() {
                                dirty = true;
                            }
                            if let Some(sample) = chrono::NaiveDate::from_ymd_opt(2026, 1, 15) {
                                let preview = cleanquery_rules::format_date_with_custom(sample, "custom", &rule.custom_date_format);
                                ui.colored_label(EMERALD_DARK, format!("Preview: {preview}"));
                            }
                        });
                        if rule.custom_date_format != prev_custom {
                            audit_msgs.push(format!(
                                "Column '{}': custom_date_format: \\"{}\\" -> \\"{}\\"{tpl_tag}",
                                rule.column, prev_custom, rule.custom_date_format
                            ));
                        }
                    }
                    let prev_epoch = rule.excel_date_epoch.clone();
                    ui.horizontal(|ui| {
                        ui.label("Excel Serial Epoch:");
                        egui::ComboBox::from_id_salt("excel_date_epoch_combo")
                            .selected_text(if rule.excel_date_epoch == "1904" { "1904 (Mac)" } else { "1900 (Windows)" })
                            .width(150.0)
                            .show_ui(ui, |ui| {
                                if ui.selectable_value(&mut rule.excel_date_epoch, "1900".to_string(), "1900 (Windows Excel)").changed() {
                                    dirty = true;
                                }
                                if ui.selectable_value(&mut rule.excel_date_epoch, "1904".to_string(), "1904 (Legacy Mac Excel)").changed() {
                                    dirty = true;
                                }
                            });
                    });
                    if rule.excel_date_epoch != prev_epoch {
                        audit_msgs.push(format!(
                            "Column '{}': excel_date_epoch: \\"{}\\" -> \\"{}\\"{tpl_tag}",
                            rule.column, prev_epoch, rule.excel_date_epoch
                        ));
                    }
                    ui.colored_label(
                        EMERALD_DARK,
                        "Auto-decodes Excel serials (45292), YYYYMMDD ints, SQLite Julian days, and Unix epochs (s/ms/us/ns).",
                    );
                }

                    if let Some(ds) = &ds_opt {
                        ui.add_space(10.0);
                        ui.label(RichText::new("Live Preview (first 6 rows)").strong());
                        for (ri, row) in ds.rows.iter().take(6).enumerate() {
                            let raw = row.get(sel_col_idx).map(|s| s.as_str()).unwrap_or("");
                            let out = apply_cast_to_cell(raw, rule);
                            let tag = if out.blank_filled {
                                " (blank filled)"
                            } else if out.lossy {
                                " (lossy)"
                            } else if !out.ok {
                                " (failed)"
                            } else {
                                ""
                            };
                            ui.monospace(format!("Row {}: '{}' -> '{}'{}", ri + 2, raw, out.value, tag));
                        }
                    }
                }

                let ui = &mut cols[1];
                if let Some(ds) = &ds_opt {
                    egui::Frame::none()
                        .fill(Color32::WHITE)
                        .stroke(Stroke::new(1.5, EMERALD_ACCENT))
                        .rounding(Rounding::same(6.0))
                        .inner_margin(egui::Margin::same(10.0))
                        .show(ui, |ui| {
                            ui.horizontal_wrapped(|ui| {
                                ui.label(
                                    RichText::new(format!("Column Profile — {}", ds.file_name))
                                        .strong()
                                        .color(EMERALD_DARK),
                                );
                                ui.monospace(
                                    RichText::new(format!("{} rows · {} cols", ds.total_rows, ds.profiles.len()))
                                        .color(SLATE_MUTED)
                                        .small(),
                                );
                            });
                            ui.add_space(4.0);
                            egui::ScrollArea::both()
                                .id_salt("cast_col_profile_scroll")
                                .max_height(320.0)
                                .auto_shrink([false, true])
                                .show(ui, |ui| {
                                    egui::Grid::new("cast_col_profile_grid")
                                        .striped(true)
                                        .spacing([12.0, 5.0])
                                        .show(ui, |ui| {
                                            ui.label(RichText::new("#").strong().color(EMERALD_DARK));
                                            ui.label(RichText::new("Column").strong().color(EMERALD_DARK));
                                            ui.label(RichText::new("Type").strong().color(EMERALD_DARK));
                                            ui.label(RichText::new("Non-Null").strong().color(EMERALD_DARK));
                                            ui.label(RichText::new("Null").strong().color(EMERALD_DARK));
                                            ui.label(RichText::new("Distinct").strong().color(EMERALD_DARK));
                                            ui.label(RichText::new("Range / Len").strong().color(EMERALD_DARK));
                                            ui.label(RichText::new("PII").strong().color(EMERALD_DARK));
                                            ui.label(RichText::new("Samples").strong().color(EMERALD_DARK));
                                            ui.end_row();

                                            for p in &ds.profiles {
                                                let is_sel = sel_col_idx == p.index;
                                                ui.monospace((p.index + 1).to_string());
                                                let lbl = if is_sel { format!("* {}", p.name) } else { p.name.clone() };
                                                if ui.selectable_label(is_sel, RichText::new(lbl).monospace().strong()).clicked() {
                                                    next_selected_idx = Some(p.index);
                                                    audit_msgs.push(format!(
                                                        "Selected column '{}' from Column Profile table{tpl_tag}",
                                                        p.name
                                                    ));
                                                }
                                                ui.monospace(format!("{:?}", p.inferred_type));
                                                ui.monospace(p.non_null_count.to_string());
                                                ui.colored_label(
                                                    if p.null_count > 0 { RED_TEXT } else { SLATE_MUTED },
                                                    RichText::new(p.null_count.to_string()).monospace().strong(),
                                                );
                                                ui.monospace(p.distinct_count.to_string());
                                                let range_txt = match (p.min_numeric, p.max_numeric) {
                                                    (Some(lo), Some(hi)) => format!("{lo}..{hi}"),
                                                    _ => format!("{}-{}ch", p.min_length, p.max_length),
                                                };
                                                ui.label(RichText::new(range_txt).small());
                                                if let Some(pii) = &p.pii_suspect {
                                                    ui.colored_label(AMBER_TEXT, RichText::new(pii).strong());
                                                } else {
                                                    ui.label("-");
                                                }
                                                ui.monospace(p.sample_values.iter().take(2).cloned().collect::<Vec<_>>().join(", "));
                                                ui.end_row();
                                            }
                                        });
                                });
                            ui.add_space(2.0);
                            ui.label(RichText::new("Click any column row above to edit its casting options.").color(SLATE_MUTED).small());
                        });
                }
            });
            if let Some(idx) = next_selected_idx {
                self.selected_cast_col_idx = idx;
            }
        });

        for msg in audit_msgs {
            FormAudit::new(self.audit_sink.clone(), "SchemaCast").action(msg);
        }

        if dirty {
            self.cast_dirty_since_apply = true;
            self.sync_active_template();
        }
    }

    fn render_export_body(&mut self, ui: &mut egui::Ui) {
        let scale = self.config.ui_button_scale;
        self.draw_active_file_strip(ui);
        let Some(ds) = self.dataset.clone() else {
            ui.label("No active file loaded. Open File -> Ingest & Queue from the top menu.");
            return;
        };

        let cur_sig = self.current_transform_signature(&ds);
        let cached_opt = self
            .cached_transform
            .as_ref()
            .and_then(|(sig, out)| if *sig == cur_sig { Some(out.clone()) } else { None });
        let is_exporting = self.export_progress.as_ref().map(|p| p.running).unwrap_or(false);
        let is_preparing = self.cast_progress.as_ref().map(|p| p.running).unwrap_or(false);

        egui::ScrollArea::vertical().auto_shrink([false, false]).show(ui, |ui| {
            if let Some(preview) = &cached_opt {
                ui.horizontal_wrapped(|ui| {
                    ui.colored_label(EMERALD_DARK, RichText::new(format!("Clean Ready: {}", preview.summary.clean_rows)).strong());
                    ui.colored_label(RED_TEXT, RichText::new(format!("Rejected: {}", preview.summary.rejected_rows)).strong());
                    ui.label(format!("Deduped: {}", preview.summary.deduped_rows));
                    ui.colored_label(AMBER_TEXT, format!("Lossy: {}", preview.summary.lossy_conversions));
                    ui.label(RichText::new("(Cached from Schema & Cast — instant export ready)").color(SLATE_MUTED).italics());
                });
                if !preview.summary.unacknowledged_lossy_columns.is_empty() {
                    ui.colored_label(
                        RED_TEXT,
                        format!(
                            "Approval required in Validation -> Schema & Type Casting for lossy columns: {}",
                            preview.summary.unacknowledged_lossy_columns.join(", ")
                        ),
                    );
                }
            } else {
                egui::Frame::none()
                    .fill(AMBER_BG)
                    .stroke(Stroke::new(1.0, Color32::from_rgb(252, 211, 77)))
                    .inner_margin(egui::Margin::same(10.0))
                    .rounding(Rounding::same(5.0))
                    .show(ui, |ui| {
                        ui.horizontal_wrapped(|ui| {
                            ui.colored_label(
                                AMBER_TEXT,
                                "Transform preview not cached yet for current rules (skipped per-frame work to prevent UI hang).",
                            );
                            if !is_preparing && ui.add(secondary_button("Prepare Summary Preview", scale)).clicked() {
                                self.start_cast_apply(ui.ctx().clone());
                            }
                        });
                        if let Some(cp) = &self.cast_progress {
                            if cp.running {
                                draw_high_contrast_progress_bar(
                                    ui,
                                    cp.percent.clamp(0.0, 1.0),
                                    EMERALD_PRIMARY,
                                    &format!("{} — {:.0}% ({}/{})", cp.stage, cp.percent * 100.0, cp.rows_processed, cp.total_rows),
                                    self.config.ui_font_size,
                                );
                            }
                        }
                    });
            }

            ui.separator();
            ui.horizontal(|ui| {
                ui.label("Output Format (any input → any output):");
                const EXPORT_FORMATS: &[(&str, &str)] = &[
                    ("csv", "CSV (.csv)"),
                    ("parquet", "Apache Parquet (.parquet)"),
                    ("json", "JSON (.json)"),
                    ("jsonl", "JSONL / NDJSON (.jsonl)"),
                    ("xlsx", "Microsoft Excel (.xlsx)"),
                    ("delta", "Delta Lake (folder)"),
                    ("iceberg", "Apache Iceberg (folder)"),
                    ("avro", "Apache Avro (.avro)"),
                    ("orc", "Apache ORC (.orc)"),
                    ("xml", "XML (.xml)"),
                    ("feather", "Feather / Apache Arrow (.feather)"),
                    ("gz", "Compressed Stream — Gzip (.csv.gz)"),
                    ("zst", "Compressed Stream — Zstd (.csv.zst)"),
                    ("fwf", "Fixed-Width / Mainframe Flat File (.fwf)"),
                    ("sqlite", "SQLite Database (.sqlite)"),
                ];
                let current_label = EXPORT_FORMATS
                    .iter()
                    .find(|(id, _)| *id == self.export_format.as_str())
                    .map(|(_, lbl)| *lbl)
                    .unwrap_or("CSV (.csv)");
                let prev_fmt = self.export_format.clone();
                egui::ComboBox::from_id_salt("export_format_combo")
                    .width(340.0)
                    .selected_text(current_label)
                    .show_ui(ui, |ui| {
                        for (id, lbl) in EXPORT_FORMATS {
                            ui.selectable_value(&mut self.export_format, (*id).to_string(), *lbl);
                        }
                    });
                if self.export_format != prev_fmt {
                    FormAudit::new(self.audit_sink.clone(), "ExportEngine").action(format!(
                        "Export format changed: {} -> {}.",
                        prev_fmt, self.export_format
                    ));
                }
            });
            if self.export_format == "xlsx" {
                ui.label(
                    RichText::new("Large Excel exports (>1,048,575 rows) auto-split cleanly across Data_1, Data_2, ... tabs in constant-memory mode.")
                        .color(SLATE_MUTED)
                        .small(),
                );
            }
            ui.horizontal(|ui| {
                ui.label("Output Dir:");
                ui.add(egui::TextEdit::singleline(&mut self.export_out_dir).desired_width(380.0));
                if ui.add(secondary_button("Browse...", scale)).clicked() {
                    if let Some(dir) = rfd::FileDialog::new().pick_folder() {
                        self.export_out_dir = dir.display().to_string();
                        FormAudit::new(self.audit_sink.clone(), "ExportEngine").action(format!(
                            "Selected export output directory: '{}'.",
                            self.export_out_dir
                        ));
                    }
                }
            });
            ui.add_space(12.0);
            ui.horizontal_wrapped(|ui| {
                ui.add_enabled_ui(!is_exporting, |ui| {
                    if ui
                        .add(primary_button(
                            if is_exporting { "Streaming Export..." } else { "Export Cleaned File (Atomic + SHA-256)" },
                            scale,
                        ))
                        .clicked()
                    {
                        self.start_export_pipeline(ui.ctx().clone());
                    }
                });
                if is_exporting && ui.add(secondary_button("Cancel Export", scale)).clicked() {
                    self.cancel_export_pipeline();
                }
            });

            if let Some(ep) = &self.export_progress {
                ui.add_space(10.0);
                let bg = if ep.failed {
                    Color32::from_rgb(254, 242, 242)
                } else if ep.cancelled {
                    AMBER_BG
                } else {
                    EMERALD_SOFT
                };
                egui::Frame::none()
                    .fill(bg)
                    .stroke(Stroke::new(1.0, if ep.failed { RED_TEXT } else { EMERALD_LIGHT_BORDER }))
                    .inner_margin(egui::Margin::same(10.0))
                    .rounding(Rounding::same(5.0))
                    .show(ui, |ui| {
                        ui.horizontal_wrapped(|ui| {
                            ui.label(RichText::new(&ep.stage).strong().color(SLATE_TEXT));
                            ui.monospace(format!("{:.0}% ({}/{} rows)", ep.percent * 100.0, ep.rows_written, ep.total_rows));
                        });
                        ui.add_space(4.0);
                        draw_high_contrast_progress_bar(
                            ui,
                            ep.percent.clamp(0.0, 1.0),
                            if ep.failed { RED_TEXT } else { EMERALD_PRIMARY },
                            &format!("{:.0}% — {:.1} MB written", ep.percent * 100.0, ep.bytes_written as f64 / (1024.0 * 1024.0)),
                            self.config.ui_font_size,
                        );
                        ui.add_space(4.0);
                        ui.label(&ep.detail);
                        let eta_label = if ep.running {
                            ep.eta_ms.map(format_duration_ms).unwrap_or_else(|| "Calculating...".to_string())
                        } else {
                            format_duration_ms(ep.elapsed_ms)
                        };
                        ui.horizontal_wrapped(|ui| {
                            ui.monospace(format!("Elapsed: {}", format_duration_ms(ep.elapsed_ms)));
                            ui.monospace(format!(
                                "{}: {}",
                                if ep.running { "Approx Remaining" } else { "Total Time" },
                                eta_label
                            ));
                            ui.monospace(format!("Speed: {} rows/s", ep.rows_per_sec));
                        });
                    });
            }

            if let Some(msg) = &self.export_notice {
                ui.add_space(10.0);
                ui.label(RichText::new(msg).color(EMERALD_DARK).strong());
            }
            if let Some(res) = &self.export_result {
                ui.add_space(6.0);
                ui.monospace(format!("Output SHA-256: {}", res.artifacts.cleaned_sha256));
                if let Some(m) = &res.artifacts.manifest_file {
                    ui.monospace(format!("Manifest:       {}", m.display()));
                }
                if let Some(q) = &res.artifacts.quarantine_file {
                    ui.monospace(format!("Quarantine:     {}", q.display()));
                }
            }
        });
    }

    fn render_report_body(&mut self, ui: &mut egui::Ui) {
        let fs = self.config.ui_font_size;
        self.draw_active_file_strip(ui);
        let Some(ds) = &self.dataset else {
            ui.label("No active file loaded. Open File -> Ingest & Queue from the top menu.");
            return;
        };
        egui::ScrollArea::vertical().auto_shrink([false, false]).show(ui, |ui| {
            ui.label(RichText::new("01. Lineage & Config Snapshot").strong().color(EMERALD_DARK).size(fs + 2.0));
            ui.monospace(format!("File:     {}", ds.file_name));
            ui.monospace(format!("Format:   {} ({})", ds.format.label, ds.format.rust_crate));
            ui.monospace(format!("Size:     {} bytes", ds.file_size_bytes));
            ui.monospace(format!("SHA-256:  {}", ds.sha256));
            ui.monospace(format!("RAM Cap:  {} MB", self.config.max_ram_mb));
            ui.monospace(format!("AuditDir: {}", self.config.audit_dir));
            ui.add_space(14.0);
            ui.label(RichText::new("02. Verification Summary").strong().color(EMERALD_DARK).size(fs + 2.0));
            ui.monospace(format!("Health Checks: {} total", ds.health_checks.len()));
            if let Some(pk) = &self.pk_result {
                ui.monospace(format!("PK Check:      {} dup groups / {} nulls", pk.duplicate_key_groups, pk.null_key_rows));
            }
            ui.monospace(format!("Custom Rules:  {} evaluated", self.rule_results.len()));
            if let Some(res) = &self.export_result {
                ui.monospace(format!("Report MD:     {}", res.artifacts.report_md.display()));
                ui.monospace(format!("Audit Bundle:  {}", res.artifacts.audit_bundle.display()));
            }
        });
    }

    fn render_audit_body(&mut self, ui: &mut egui::Ui) {
        let scale = self.config.ui_button_scale;
        ui.horizontal_wrapped(|ui| {
            let prev_af = self.audit_filter;
            ui.selectable_value(&mut self.audit_filter, AuditFilter::All, "ALL");
            ui.selectable_value(&mut self.audit_filter, AuditFilter::Action, "ACTION");
            ui.selectable_value(&mut self.audit_filter, AuditFilter::Info, "INFO");
            ui.selectable_value(&mut self.audit_filter, AuditFilter::Warn, "WARN");
            ui.selectable_value(&mut self.audit_filter, AuditFilter::Error, "ERROR");
            ui.selectable_value(&mut self.audit_filter, AuditFilter::Critical, "CRITICAL");
            if self.audit_filter != prev_af {
                FormAudit::new(self.audit_sink.clone(), "AuditViewer").action(format!(
                    "Severity filter changed: {:?} -> {:?}.",
                    prev_af, self.audit_filter
                ));
            }
            ui.add(egui::TextEdit::singleline(&mut self.audit_search).desired_width(250.0).hint_text("Search messages, files, paths..."));
            if ui.add(primary_button("Verify Chain", scale)).clicked() {
                let msg = match verify_ndjson_chain(self.audit_sink.log_path()) {
                    Ok((cnt, true, _)) => format!("Verified {cnt} chained events (OK)."),
                    Ok((_, false, d)) => format!("CHAIN BREAK: {}", d.unwrap_or_default()),
                    Err(e) => format!("Verify note: {e}"),
                };
                FormAudit::new(self.audit_sink.clone(), "AuditViewer").action(format!("Chain verification: {msg}"));
                self.audit_verify_msg = Some(msg);
            }
        });
        if let Some(msg) = &self.audit_verify_msg {
            ui.colored_label(EMERALD_DARK, msg);
        }
        ui.separator();

        let events = self.audit_sink.events();
        let q = self.audit_search.to_lowercase();
        egui::ScrollArea::both().auto_shrink([false, false]).show(ui, |ui| {
            egui::Grid::new("audit_grid").striped(true).spacing([14.0, 7.0]).show(ui, |ui| {
                ui.label(RichText::new("When").strong().color(EMERALD_DARK));
                ui.label(RichText::new("Level").strong().color(EMERALD_DARK));
                ui.label(RichText::new("Producer").strong().color(EMERALD_DARK));
                ui.label(RichText::new("File Name").strong().color(EMERALD_DARK));
                ui.label(RichText::new("File Path").strong().color(EMERALD_DARK));
                ui.label(RichText::new("Message").strong().color(EMERALD_DARK));
                ui.label(RichText::new("Hash").strong().color(EMERALD_DARK));
                ui.end_row();

                for ev in events.iter().rev() {
                    let sev_ok = match self.audit_filter {
                        AuditFilter::All => true,
                        AuditFilter::Action => ev.severity == AuditSeverity::Action,
                        AuditFilter::Info => ev.severity == AuditSeverity::Info,
                        AuditFilter::Warn => ev.severity == AuditSeverity::Warn,
                        AuditFilter::Error => ev.severity == AuditSeverity::Error,
                        AuditFilter::Critical => ev.severity == AuditSeverity::Critical,
                    };
                    if !sev_ok { continue; }
                    let fname = ev.file_name.as_deref().unwrap_or("-");
                    let fpath = ev.file_path.as_deref().unwrap_or("-");
                    if !q.is_empty()
                        && !ev.message.to_lowercase().contains(&q)
                        && !ev.producer.to_lowercase().contains(&q)
                        && !fname.to_lowercase().contains(&q)
                        && !fpath.to_lowercase().contains(&q)
                    {
                        continue;
                    }
                    let color = match ev.severity {
                        AuditSeverity::Error | AuditSeverity::Critical => RED_TEXT,
                        AuditSeverity::Warn => AMBER_TEXT,
                        AuditSeverity::Action => EMERALD_DARK,
                        AuditSeverity::Info => SLATE_MUTED,
                    };
                    ui.monospace(&ev.timestamp[..ev.timestamp.len().min(19)]);
                    ui.colored_label(color, RichText::new(format!("{:?}", ev.severity).to_uppercase()).strong());
                    ui.monospace(&ev.producer);
                    ui.monospace(fname);
                    ui.monospace(fpath);
                    ui.label(&ev.message);
                    ui.monospace(&ev.hash);
                    ui.end_row();
                }
            });
        });
    }

    fn render_config_body(&mut self, ui: &mut egui::Ui, ctx: &egui::Context) {
        let scale = self.config_draft.ui_button_scale;
        let fs = self.config.ui_font_size;
        egui::ScrollArea::vertical().auto_shrink([false, false]).show(ui, |ui| {
            ui.label(RichText::new("01. Display, Font Size & Button Size").strong().color(EMERALD_DARK).size(fs + 2.0));
            egui::Frame::none()
                .fill(EMERALD_SOFT)
                .stroke(Stroke::new(1.0, EMERALD_LIGHT_BORDER))
                .rounding(Rounding::same(6.0))
                .inner_margin(egui::Margin::same(14.0))
                .show(ui, |ui| {
                    ui.horizontal_wrapped(|ui| {
                        ui.label("Font Size (pt):");
                        ui.add(egui::Slider::new(&mut self.config_draft.ui_font_size, 13.0..=26.0).suffix(" pt"));
                    });
                    ui.horizontal_wrapped(|ui| {
                        ui.label("Button Size Scale:");
                        ui.add(egui::Slider::new(&mut self.config_draft.ui_button_scale, 1.0..=1.8).suffix("x"));
                    });
                    ui.add_space(6.0);
                    ui.horizontal_wrapped(|ui| {
                        ui.label("Presets:");
                        if ui.add(secondary_button("Normal (14pt / 1.0x)", scale)).clicked() {
                            self.config_draft.ui_font_size = 14.0;
                            self.config_draft.ui_button_scale = 1.0;
                            FormAudit::new(self.audit_sink.clone(), "EngineConfig").action("Selected display preset: Normal (14pt / 1.0x).");
                        }
                        if ui.add(secondary_button("Large (16pt / 1.25x)", scale)).clicked() {
                            self.config_draft.ui_font_size = 16.0;
                            self.config_draft.ui_button_scale = 1.25;
                            FormAudit::new(self.audit_sink.clone(), "EngineConfig").action("Selected display preset: Large (16pt / 1.25x).");
                        }
                        if ui.add(secondary_button("Extra Large (20pt / 1.5x)", scale)).clicked() {
                            self.config_draft.ui_font_size = 20.0;
                            self.config_draft.ui_button_scale = 1.5;
                            FormAudit::new(self.audit_sink.clone(), "EngineConfig").action("Selected display preset: Extra Large (20pt / 1.5x).");
                        }
                    });
                    ui.add_space(6.0);
                    ui.label(
                        RichText::new("Click Save & Apply Config below to update fonts and buttons immediately across all forms.")
                            .color(SLATE_MUTED),
                    );
                });

            let note_color = Color32::from_rgb(3, 105, 161);
            ui.add_space(16.0);
            ui.label(RichText::new("02. Memory, File Limits & Throttling").strong().color(EMERALD_DARK).size(fs + 2.0));
            ui.horizontal_wrapped(|ui| {
                ui.label("Max RAM (MB):");
                ui.add(egui::DragValue::new(&mut self.config_draft.max_ram_mb).range(256..=65536));
                ui.label("Max File (MB):");
                ui.add(egui::DragValue::new(&mut self.config_draft.max_file_size_mb).range(10..=5120));
            });
            ui.label(
                RichText::new("[Max RAM: Soft memory budget recorded for large files and future spill planning. Max File: Files larger than this limit are stopped before loading.]")
                    .color(note_color)
                    .size((fs - 2.0).max(11.0)),
            );
            ui.add_space(6.0);
            ui.horizontal_wrapped(|ui| {
                ui.label("Worker Threads:");
                ui.add(egui::DragValue::new(&mut self.config_draft.worker_threads).range(1..=64));
                ui.label("Yield (ms):");
                ui.add(egui::DragValue::new(&mut self.config_draft.yield_ms).range(0..=500));
            });
            ui.label(
                RichText::new("[Worker Threads: Background processing concurrency limit. Yield (ms): Short pause between batches so the window stays responsive.]")
                    .color(note_color)
                    .size((fs - 2.0).max(11.0)),
            );

            ui.add_space(14.0);
            ui.label(RichText::new("03. Directories & Audit Format").strong().color(EMERALD_DARK).size(fs + 2.0));
            ui.horizontal(|ui| { ui.label("Templates Dir: "); ui.add(egui::TextEdit::singleline(&mut self.config_draft.templates_dir).desired_width(340.0)); });
            ui.label(RichText::new("[Folder where saved rule templates (.json) are stored and reloaded when you click Save & Apply.]").color(note_color).size((fs - 2.0).max(11.0)));
            ui.add_space(4.0);
            ui.horizontal(|ui| { ui.label("Audit Dir:     "); ui.add(egui::TextEdit::singleline(&mut self.config_draft.audit_dir).desired_width(340.0)); });
            ui.label(RichText::new("[Folder where the tamper-evident audit log (cleanquery_filescrub_audit.ndjson or .log) is written.]").color(note_color).size((fs - 2.0).max(11.0)));
            ui.add_space(4.0);
            ui.horizontal(|ui| { ui.label("Spill Dir:     "); ui.add(egui::TextEdit::singleline(&mut self.config_draft.spill_dir).desired_width(340.0)); });
            ui.label(RichText::new("[Reserved scratch folder for future disk spillover when datasets exceed Max RAM. Validated & saved in config today; nothing is written here during normal runs.]").color(AMBER_TEXT).size((fs - 2.0).max(11.0)));
            ui.add_space(4.0);
            ui.horizontal(|ui| { ui.label("Quarantine Dir:"); ui.add(egui::TextEdit::singleline(&mut self.config_draft.quarantine_dir).desired_width(340.0)); });
            ui.label(RichText::new("[Folder used when writing rejected, duplicate, or bad-row quarantine CSV files alongside exports.]").color(note_color).size((fs - 2.0).max(11.0)));
            ui.add_space(4.0);
            ui.horizontal(|ui| {
                ui.label("Audit Format:");
                ui.selectable_value(&mut self.config_draft.audit_format, AuditFormat::Ndjson, "NDJSON");
                ui.selectable_value(&mut self.config_draft.audit_format, AuditFormat::Readable, "Readable .log");
            });
            ui.label(RichText::new("[NDJSON enables machine-readable SHA-256 hash chain verification; Readable .log writes plain human-readable text lines.]").color(note_color).size((fs - 2.0).max(11.0)));

            ui.add_space(14.0);
            ui.label(RichText::new("04. Enforcement Policies").strong().color(EMERALD_DARK).size(fs + 2.0));
            ui.checkbox(&mut self.config_draft.audit_mask_pii, "Mask PII inside audit logs");
            ui.label(RichText::new("[Automatically hides emails, SSNs, and card numbers inside audit log messages.]").color(note_color).size((fs - 2.0).max(11.0)));
            ui.checkbox(&mut self.config_draft.strict_mode, "Strict mode (abort on first cast error)");
            ui.label(RichText::new("[Stops processing immediately when any type-casting error occurs instead of quarantining rows.]").color(note_color).size((fs - 2.0).max(11.0)));
            ui.checkbox(&mut self.config_draft.read_only_source, "Read-only source lock");
            ui.label(RichText::new("[Guarantees original input files are opened read-only and never overwritten.]").color(note_color).size((fs - 2.0).max(11.0)));
            ui.checkbox(&mut self.config_draft.export_checksum_sidecar, "Write .manifest.json checksum sidecar");
            ui.label(RichText::new("[Creates a small JSON receipt with file hashes and row counts beside every exported file.]").color(note_color).size((fs - 2.0).max(11.0)));

            ui.add_space(16.0);
            if ui.add(primary_button("Save & Apply Config", scale)).clicked() {
                let issues = self.config_draft.validate();
                if let Some(first) = issues.first() {
                    let msg = format!("Invalid config ({}): {}", first.field, first.message);
                    FormAudit::new(self.audit_sink.clone(), "EngineConfig").warn(ErrorCode::CfgOutOfBounds, format!("Config save blocked — {msg}"));
                    self.config_notice = Some(msg);
                } else {
                    match self.config_draft.save_toml(&self.config_path) {
                        Ok(_) => {
                            let old = &self.config;
                            let new = &self.config_draft;
                            let mut diffs: Vec<String> = Vec::new();
                            if (old.ui_font_size - new.ui_font_size).abs() > 0.01 { diffs.push(format!("ui_font_size: {:.0} -> {:.0}", old.ui_font_size, new.ui_font_size)); }
                            if (old.ui_button_scale - new.ui_button_scale).abs() > 0.001 { diffs.push(format!("ui_button_scale: {:.2} -> {:.2}", old.ui_button_scale, new.ui_button_scale)); }
                            if old.max_ram_mb != new.max_ram_mb { diffs.push(format!("max_ram_mb: {} -> {}", old.max_ram_mb, new.max_ram_mb)); }
                            if old.max_file_size_mb != new.max_file_size_mb { diffs.push(format!("max_file_size_mb: {} -> {}", old.max_file_size_mb, new.max_file_size_mb)); }
                            if old.worker_threads != new.worker_threads { diffs.push(format!("worker_threads: {} -> {}", old.worker_threads, new.worker_threads)); }
                            if old.yield_ms != new.yield_ms { diffs.push(format!("yield_ms: {} -> {}", old.yield_ms, new.yield_ms)); }
                            if old.templates_dir != new.templates_dir { diffs.push(format!("templates_dir: '{}' -> '{}'", old.templates_dir, new.templates_dir)); }
                            if old.audit_dir != new.audit_dir { diffs.push(format!("audit_dir: '{}' -> '{}'", old.audit_dir, new.audit_dir)); }
                            if old.spill_dir != new.spill_dir { diffs.push(format!("spill_dir: '{}' -> '{}'", old.spill_dir, new.spill_dir)); }
                            if old.quarantine_dir != new.quarantine_dir { diffs.push(format!("quarantine_dir: '{}' -> '{}'", old.quarantine_dir, new.quarantine_dir)); }
                            if old.audit_format != new.audit_format { diffs.push(format!("audit_format: {:?} -> {:?}", old.audit_format, new.audit_format)); }
                            if old.audit_mask_pii != new.audit_mask_pii { diffs.push(format!("audit_mask_pii: {} -> {}", old.audit_mask_pii, new.audit_mask_pii)); }
                            if old.strict_mode != new.strict_mode { diffs.push(format!("strict_mode: {} -> {}", old.strict_mode, new.strict_mode)); }
                            if old.read_only_source != new.read_only_source { diffs.push(format!("read_only_source: {} -> {}", old.read_only_source, new.read_only_source)); }
                            if old.export_checksum_sidecar != new.export_checksum_sidecar { diffs.push(format!("export_checksum_sidecar: {} -> {}", old.export_checksum_sidecar, new.export_checksum_sidecar)); }

                            self.config = self.config_draft.clone();
                            self.templates = load_all_templates(Path::new(self.config.templates_dir.trim()));
                            apply_cleanquery_theme(ctx, self.config.ui_font_size, self.config.ui_button_scale);
                            self.config_notice = Some(format!(
                                "Saved cleanquery-filescrub.toml & applied ({:.0}pt font, {:.2}x button scale, templates: {}).",
                                self.config.ui_font_size, self.config.ui_button_scale, self.config.templates_dir
                            ));
                            FormAudit::new(self.audit_sink.clone(), "EngineConfig").action(if diffs.is_empty() {
                                "Saved cleanquery-filescrub.toml (no field changes).".to_string()
                            } else {
                                format!("Saved & applied config changes: {}", diffs.join(" | "))
                            });
                        }
                        Err(e) => {
                            let msg = format!("Failed to save config: {e}");
                            FormAudit::new(self.audit_sink.clone(), "EngineConfig").error(ErrorCode::CfgInvalidFile, msg.as_str());
                            self.config_notice = Some(msg);
                        }
                    }
                }
            }
            if let Some(msg) = &self.config_notice {
                ui.add_space(8.0);
                ui.colored_label(EMERALD_DARK, msg);
            }
        });
    }

    fn render_about_app_body(&self, ui: &mut egui::Ui) {
        let fs = self.config.ui_font_size;
        egui::ScrollArea::vertical().auto_shrink([false, false]).show(ui, |ui| {
            if let Some(tex) = &self.branding.banner {
                let avail_w = ui.available_width().min(980.0);
                let aspect = (tex.size_vec2().x / tex.size_vec2().y.max(1.0)).max(0.1);
                let max_h = 180.0;
                let draw_w = if avail_w / aspect > max_h { max_h * aspect } else { avail_w };
                let draw_h = draw_w / aspect;
                egui::Frame::none()
                    .fill(Color32::from_rgb(6, 36, 29))
                    .stroke(Stroke::new(1.5, EMERALD_ACCENT))
                    .rounding(Rounding::same(6.0))
                    .show(ui, |ui| {
                        ui.vertical_centered(|ui| {
                            ui.image((tex.id(), Vec2::new(draw_w, draw_h)));
                        });
                    });
                ui.add_space(16.0);
            }

            ui.horizontal(|ui| {
                if let Some(tex) = &self.branding.logo_square {
                    egui::Frame::none()
                        .fill(Color32::WHITE)
                        .stroke(Stroke::new(2.0, EMERALD_PRIMARY))
                        .rounding(Rounding::same(6.0))
                        .inner_margin(egui::Margin::same(6.0))
                        .show(ui, |ui| {
                            ui.image((tex.id(), Vec2::new(184.0, 184.0)));
                        });
                }
                ui.add_space(10.0);
                ui.vertical(|ui| {
                    ui.label(RichText::new("CleanQuery-FileScrub").strong().size(fs + 8.0).color(EMERALD_PRIMARY));
                    ui.label(RichText::new("Clean Data. Clear Answers. — File Quality & Standardization Workbench (v0.1.0)").strong().color(SLATE_TEXT));
                    ui.label("Helps business teams and analysts turn messy files into clean, trusted deliverables in a few simple guided steps.");
                    ui.label(RichText::new("Original-File Safe · Reusable Templates · Audit-Ready SHA-256 Trails").color(EMERALD_DARK));
                });
            });

            ui.add_space(16.0);
            egui::Grid::new("about_app_table").striped(true).spacing([18.0, 10.0]).show(ui, |ui| {
                ui.label(RichText::new("Feature Area").strong().color(EMERALD_DARK));
                ui.label(RichText::new("For Business Users (Simple)").strong().color(EMERALD_DARK));
                ui.label(RichText::new("For Technical Teams").strong().color(EMERALD_DARK));
                ui.end_row();
                for (area, biz, tech) in [
                    ("Guided File Loading", "Open files safely while protecting originals.", "Magic-byte sniffing, chunked reads, read-only lock, SHA-256."),
                    ("File Checkups", "Spot blank columns, extra spaces, and sensitive fields early.", "Encoding/BOM/CRLF, ragged-row, and PII regex scanning."),
                    ("Duplicate & Rules", "Catch duplicate IDs and pick simple rules to handle them.", "Composite PK, dedup policies, regex/conditional/compare rules."),
                    ("Easy Column Cleanup", "Click any column to rename, fill blanks, and format types.", "rename_to mapping, typed defaults, lossy-cast approvals."),
                    ("Reusable Templates", "Save rules once and reuse every week or month.", "Versioned JSON templates stored in Templates Dir."),
                    ("Clean Exports", "Export to Excel (auto-split), CSV, JSON, and analytics formats.", "Atomic .tmp+fsync+rename, quarantine CSV, manifest sidecar."),
                    ("Built-In Audit Proof", "Share a clear run report and verified history.", "Append-only NDJSON/.log with PII masking & SHA-256 chain."),
                ] {
                    ui.label(RichText::new(area).strong().color(EMERALD_DARK));
                    ui.label(biz);
                    ui.label(tech);
                    ui.end_row();
                }
            });
        });
    }

    fn render_about_us_body(&self, ui: &mut egui::Ui) {
        let fs = self.config.ui_font_size;
        egui::ScrollArea::vertical().auto_shrink([false, false]).show(ui, |ui| {
            if let Some(tex) = &self.branding.banner {
                let avail_w = ui.available_width().min(980.0);
                let aspect = (tex.size_vec2().x / tex.size_vec2().y.max(1.0)).max(0.1);
                let max_h = 180.0;
                let draw_w = if avail_w / aspect > max_h { max_h * aspect } else { avail_w };
                let draw_h = draw_w / aspect;
                egui::Frame::none()
                    .fill(Color32::from_rgb(6, 36, 29))
                    .stroke(Stroke::new(1.5, EMERALD_ACCENT))
                    .rounding(Rounding::same(6.0))
                    .show(ui, |ui| {
                        ui.vertical_centered(|ui| {
                            ui.image((tex.id(), Vec2::new(draw_w, draw_h)));
                        });
                    });
                ui.add_space(16.0);
            }

            ui.horizontal(|ui| {
                if let Some(tex) = &self.branding.logo_horizontal {
                    egui::Frame::none()
                        .fill(Color32::WHITE)
                        .stroke(Stroke::new(2.0, EMERALD_PRIMARY))
                        .rounding(Rounding::same(6.0))
                        .inner_margin(egui::Margin::same(6.0))
                        .show(ui, |ui| {
                            ui.image((tex.id(), Vec2::new(184.0, 184.0)));
                        });
                }
                ui.add_space(10.0);
                ui.vertical(|ui| {
                    ui.label(RichText::new("About CleanQuery").strong().size(fs + 8.0).color(EMERALD_PRIMARY));
                    ui.label(RichText::new("Clean Data. Clear Answers.").strong().color(SLATE_TEXT));
                    ui.label("Practical, dependable data-quality software built for everyday business teams and data professionals.");
                    ui.add_space(4.0);
                    ui.hyperlink_to("Follow us on LinkedIn (linkedin.com/company/cleanquery)", "https://www.linkedin.com/company/cleanquery/");
                    ui.label("Contact: cleanquery77@protonmail.com");
                });
            });

            ui.add_space(16.0);
            egui::Frame::none()
                .fill(EMERALD_SOFT)
                .stroke(Stroke::new(1.0, EMERALD_LIGHT_BORDER))
                .rounding(Rounding::same(6.0))
                .inner_margin(egui::Margin::same(14.0))
                .show(ui, |ui| {
                    ui.label(RichText::new("Our Mission").strong().color(EMERALD_DARK).size(fs + 2.0));
                    ui.add_space(4.0);
                    ui.label(
                        "Great decisions start with trustworthy data. CleanQuery builds straightforward, reliable tools that help organizations clean data quickly, catch mistakes early, and document every step with confidence.",
                    );
                });
        });
    }

    fn render_about_architecture_body(&self, ui: &mut egui::Ui) {
        let fs = self.config.ui_font_size;
        egui::ScrollArea::both().auto_shrink([false, false]).show(ui, |ui| {
            ui.label(RichText::new("Product Architecture").strong().size(fs + 6.0).color(EMERALD_PRIMARY));
            ui.label(
                RichText::new("Six clear, dependable stages process every file safely from read-only input to verified output and audit receipt.")
                    .color(SLATE_MUTED),
            );
            ui.add_space(12.0);

            let diagram_w = ui.available_width().max(760.0);
            let diagram_h = 250.0;
            let (rect, _) = ui.allocate_exact_size(Vec2::new(diagram_w, diagram_h), egui::Sense::hover());
            let painter = ui.painter_at(rect);
            painter.rect_filled(rect, Rounding::same(6.0), Color32::WHITE);
            painter.rect_stroke(rect, Rounding::same(6.0), Stroke::new(1.5, EMERALD_ACCENT));

            let gov_rect = Rect::from_min_max(rect.min + Vec2::new(16.0, 14.0), Pos2::new(rect.max.x - 16.0, rect.min.y + 56.0));
            painter.rect_filled(gov_rect, Rounding::same(5.0), EMERALD_SOFT);
            painter.rect_stroke(gov_rect, Rounding::same(5.0), Stroke::new(1.2, EMERALD_BORDER));
            painter.text(
                gov_rect.center(),
                egui::Align2::CENTER_CENTER,
                "Config & Template Governance (cleanquery-config · RAM Cap, Threads, Templates Dir, Spill Dir, Quarantine Dir, Audit Dir)",
                FontId::proportional((fs - 2.0).max(11.5)),
                EMERALD_DARK,
            );

            let stages = [
                ("1. Input File", "Read-Only Source", false),
                ("2. Ingest & Profile", "cleanquery-formats", true),
                ("3. Validate & Cast", "cleanquery-rules", true),
                ("4. Atomic Export", "cleanquery-engine", true),
                ("5. Deliverables", "Clean + Manifest", false),
            ];
            let gap = 18.0;
            let inner_w = diagram_w - 32.0 - gap * (stages.len() as f32 - 1.0);
            let box_w = inner_w / stages.len() as f32;
            let box_y = rect.min.y + 82.0;
            let box_h = 84.0;
            for (idx, (title, sub, solid)) in stages.iter().enumerate() {
                let x = rect.min.x + 16.0 + idx as f32 * (box_w + gap);
                let b_rect = Rect::from_min_size(Pos2::new(x, box_y), Vec2::new(box_w, box_h));
                painter.rect_filled(b_rect, Rounding::same(6.0), if *solid { EMERALD_PRIMARY } else { Color32::WHITE });
                painter.rect_stroke(b_rect, Rounding::same(6.0), Stroke::new(1.6, EMERALD_DARK));
                painter.text(
                    Pos2::new(b_rect.center().x, b_rect.center().y - 10.0),
                    egui::Align2::CENTER_CENTER,
                    *title,
                    FontId::proportional((fs - 1.0).max(12.0)),
                    if *solid { Color32::WHITE } else { EMERALD_DARK },
                );
                painter.text(
                    Pos2::new(b_rect.center().x, b_rect.center().y + 12.0),
                    egui::Align2::CENTER_CENTER,
                    *sub,
                    FontId::monospace((fs - 3.0).max(10.5)),
                    if *solid { Color32::from_rgb(209, 250, 229) } else { SLATE_MUTED },
                );
                if idx + 1 < stages.len() {
                    let a0 = Pos2::new(b_rect.max.x + 2.0, b_rect.center().y);
                    let a1 = Pos2::new(b_rect.max.x + gap - 2.0, b_rect.center().y);
                    painter.line_segment([a0, a1], Stroke::new(2.0, EMERALD_PRIMARY));
                }
            }

            let aud_rect = Rect::from_min_max(Pos2::new(rect.min.x + 16.0, rect.max.y - 60.0), rect.max - Vec2::new(16.0, 14.0));
            painter.rect_filled(aud_rect, Rounding::same(5.0), Color32::from_rgb(15, 23, 42));
            painter.rect_stroke(aud_rect, Rounding::same(5.0), Stroke::new(1.2, EMERALD_PRIMARY));
            painter.text(
                aud_rect.center(),
                egui::Align2::CENTER_CENTER,
                "Audit Hash-Chain & Native Rust MDI Shell (cleanquery-audit · cleanquery-core · cleanquery-desktop)",
                FontId::proportional((fs - 2.0).max(11.5)),
                Color32::WHITE,
            );

            ui.add_space(16.0);
            ui.label(RichText::new("System Layers & Components").strong().color(EMERALD_DARK).size(fs + 2.0));
            ui.add_space(6.0);
            egui::Grid::new("arch_layers_table").striped(true).spacing([18.0, 10.0]).show(ui, |ui| {
                ui.label(RichText::new("Stage / Layer").strong().color(EMERALD_DARK));
                ui.label(RichText::new("Plain-English Role").strong().color(EMERALD_DARK));
                ui.label(RichText::new("Rust Component").strong().color(EMERALD_DARK));
                ui.label(RichText::new("Technical Details").strong().color(EMERALD_DARK));
                ui.end_row();
                for (stage, plain, comp, tech) in [
                    ("1. Input Files", "Opens original files read-only so source data stays untouched.", "Local Disk / Network", "13 supported formats including CSV, Parquet, JSONL, Excel, Delta, Iceberg, SQLite."),
                    ("2. Ingest & Profile", "Reads in chunks, detects file type, and fingerprints the file.", "cleanquery-formats", "Magic-byte sniffing, encoding/BOM checks, chunked progress, SHA-256."),
                    ("3. Rules & Config", "Applies reusable settings, folder paths, and saved templates.", "cleanquery-config", "cleanquery-filescrub.toml validation (RAM cap, threads, templates_dir, UI scale)."),
                    ("4. Check & Clean", "Finds duplicates, runs rules, renames columns, casts types.", "cleanquery-rules", "PK dedup, regex/range/enum/compare rules, rename_to, typed blank defaults."),
                    ("5. Safe Export", "Saves finished output safely plus rejected rows and receipt.", "cleanquery-engine", "Atomic .tmp + fsync + rename, auto-split Excel, quarantine CSV, manifest."),
                    ("6. Audit & Shell", "Records tamper-evident history inside a visual MDI desktop.", "cleanquery-audit / desktop", "Append-only NDJSON/.log, PII masking, SHA-256 hash chain, eframe/egui."),
                ] {
                    ui.label(RichText::new(stage).strong().color(EMERALD_DARK));
                    ui.label(plain);
                    ui.monospace(comp);
                    ui.label(tech);
                    ui.end_row();
                }
            });
        });
    }

    fn render_about_file_types_body(&self, ui: &mut egui::Ui) {
        let fs = self.config.ui_font_size;
        egui::ScrollArea::both().auto_shrink([false, false]).show(ui, |ui| {
            ui.label(RichText::new("Supported File Types").strong().size(fs + 6.0).color(EMERALD_PRIMARY));
            ui.label(RichText::new("Simple tabular guide to every format supported by CleanQuery-FileScrub.").color(SLATE_MUTED));
            ui.add_space(10.0);

            egui::Grid::new("file_types_table").striped(true).spacing([16.0, 10.0]).show(ui, |ui| {
                ui.label(RichText::new("Format & Extensions").strong().color(EMERALD_DARK));
                ui.label(RichText::new("Category").strong().color(EMERALD_DARK));
                ui.label(RichText::new("What It Is (Simple)").strong().color(EMERALD_DARK));
                ui.label(RichText::new("Best Used For").strong().color(EMERALD_DARK));
                ui.label(RichText::new("5 GB Ready").strong().color(EMERALD_DARK));
                ui.end_row();

                for (name, cat, simple, best, ready) in [
                    ("Apache Parquet (.parquet, .pq)", "Columnar", "Compact column-based file for fast analytics.", "Warehouses, Power BI, Spark, Snowflake.", "Yes"),
                    ("CSV / Delimited (.csv, .tsv, .psv)", "Row / Text", "Plain-text table separated by commas, tabs, or pipes.", "Vendor drops, Excel imports, daily sharing.", "Yes"),
                    ("JSON / JSONL (.json, .jsonl, .ndjson)", "Row / Text", "Labeled text records; JSONL puts one per line.", "APIs, app exports, automated feeds.", "Caveats"),
                    ("Microsoft Excel (.xlsx, .xlsm, .xlsb)", "Spreadsheet", "Standard workbook with tabs, rows, and columns.", "Executive reports and Finance sign-offs.", "Auto-split"),
                    ("Delta Lake (_delta_log)", "Lakehouse", "Parquet table folder with built-in change log.", "Databricks & enterprise data lakes.", "Yes"),
                    ("Apache Iceberg (metadata.json)", "Lakehouse", "Open table format with snapshots and schema history.", "Snowflake, Trino, Spark lakehouses.", "Yes"),
                    ("Apache Avro (.avro)", "Columnar", "Binary file carrying its column schema in header.", "Kafka streams and reliable system handoffs.", "Yes"),
                    ("Apache ORC (.orc)", "Columnar", "Compressed stripe-based analytics file.", "Hive/Spark and large historical archives.", "Yes"),
                    ("XML (.xml)", "Row / Text", "Tag-based hierarchical text format.", "Banking, healthcare, ERP feeds.", "Caveats"),
                    ("Feather / Arrow IPC (.feather, .arrow)", "Columnar", "Ultra-fast binary table for local caching.", "High-speed analytics handoffs.", "Yes"),
                    ("Compressed Streams (.gz, .zst, .bz2)", "Row / Text", "Compressed text wrappers read on the fly.", "Sending or archiving huge flat files.", "Yes"),
                    ("Fixed-Width Flat File (.dat, .fwf)", "Row / Text", "Text file with exact character positions per column.", "Mainframe, payroll, and bank extracts.", "Yes"),
                    ("SQLite Database (.sqlite, .db)", "Embedded DB", "Complete searchable database in one file.", "Portable SQL-queryable analyst handoffs.", "Yes"),
                ] {
                    ui.label(RichText::new(name).strong().color(EMERALD_DARK));
                    ui.label(cat);
                    ui.label(simple);
                    ui.label(best);
                    ui.label(RichText::new(ready).strong().color(EMERALD_PRIMARY));
                    ui.end_row();
                }
            });
        });
    }

    fn render_about_help_body(&self, ui: &mut egui::Ui) {
        let fs = (self.config.ui_font_size - 2.0).clamp(11.0, 13.0);
        ui.horizontal(|ui| {
            ui.label(RichText::new("Screen Help Guide").strong().size(fs + 4.0).color(EMERALD_PRIMARY));
            ui.label(RichText::new("— All parent menus in a single-screen view").color(SLATE_MUTED).size(fs));
        });
        ui.add_space(6.0);

        let left_groups: &[(&str, Color32, Color32, &[(&str, &str, &[(&str, &str)])])] = &[
            (
                "File Menu",
                Color32::from_rgb(4, 120, 87),
                Color32::from_rgb(236, 253, 245),
                &[
                    ("help_ingest", "Ingest & Queue", &[
                        ("Template Mode", "Reuse saved rules, save new rules, or run one-time."),
                        ("Open File / Progress", "Loads safely in chunks with live progress & SHA-256."),
                    ]),
                    ("help_health", "File Health Check", &[
                        ("Encoding & PII", "Flags BOM/encoding, ragged rows, duplicates & PII."),
                    ]),
                    ("help_summary", "File Summary & Column Profile", &[
                        ("Profile & Sample", "Shows detected types, blanks, unique counts & sample rows."),
                    ]),
                ],
            ),
            (
                "Output Menu",
                Color32::from_rgb(180, 83, 9),
                Color32::from_rgb(255, 251, 235),
                &[
                    ("help_export", "Export Cleaned File", &[
                        ("Format & Export", "Saves clean output (auto-split Excel), quarantine CSV & manifest."),
                    ]),
                    ("help_report", "Overall Run Report", &[
                        ("Scorecard & Save", "Summarizes hashes, checks, duplicates & deliverables."),
                    ]),
                ],
            ),
        ];

        let right_groups: &[(&str, Color32, Color32, &[(&str, &str, &[(&str, &str)])])] = &[
            (
                "Validation Menu",
                Color32::from_rgb(3, 105, 161),
                Color32::from_rgb(240, 249, 255),
                &[
                    ("help_pk", "Primary Key & Custom Checks", &[
                        ("Step 1 — Select PK", "Pick unique row column(s); warns live on duplicates."),
                        ("Step 2 — Dedup Policy", "Keep first, keep last, quarantine all, or keep all."),
                        ("Custom Rules", "Not Null, Regex, Range, Enum, Length, Conditional, Compare."),
                    ]),
                    ("help_schema", "Schema & Type Casting", &[
                        ("Column Button", "Click column name to edit rename, defaults & format."),
                        ("Rename Column to", "Updates header in template & all exported files."),
                        ("Apply Rules", "Runs chunked casting & caches results for fast export."),
                    ]),
                ],
            ),
            (
                "Governance Menu",
                Color32::from_rgb(67, 56, 202),
                Color32::from_rgb(238, 242, 255),
                &[
                    ("help_audit", "Audit Log Viewer", &[
                        ("Logs & Verify", "Masked history with File Name/Path & SHA-256 chain check."),
                    ]),
                    ("help_config", "Engine Config", &[
                        ("Limits & Folders", "RAM cap, max file MB, Templates/Audit/Spill/Quarantine Dir & UI scale."),
                    ]),
                ],
            ),
        ];

        let draw_group = |ui: &mut egui::Ui, menu_title: &str, hdr_color: Color32, bg_color: Color32, tables: &[(&str, &str, &[(&str, &str)])]| {
            egui::Frame::none()
                .fill(bg_color)
                .stroke(Stroke::new(2.0, hdr_color))
                .rounding(Rounding::same(6.0))
                .inner_margin(egui::Margin::same(0.0))
                .show(ui, |ui| {
                    egui::Frame::none()
                        .fill(hdr_color)
                        .rounding(Rounding { nw: 4.0, ne: 4.0, sw: 0.0, se: 0.0 })
                        .inner_margin(egui::Margin::symmetric(10.0, 5.0))
                        .show(ui, |ui| {
                            ui.set_min_width(ui.available_width());
                            ui.label(RichText::new(menu_title).strong().color(Color32::WHITE).size(fs + 1.5));
                        });
                    egui::Frame::none()
                        .inner_margin(egui::Margin::same(8.0))
                        .show(ui, |ui| {
                            for (id, title, rows) in tables {
                                egui::Frame::none()
                                    .fill(Color32::WHITE)
                                    .stroke(Stroke::new(1.0, Color32::from_rgb(203, 213, 225)))
                                    .rounding(Rounding::same(4.0))
                                    .inner_margin(egui::Margin::same(6.0))
                                    .show(ui, |ui| {
                                        ui.set_min_width(ui.available_width());
                                        ui.label(RichText::new(*title).strong().color(hdr_color).size(fs));
                                        egui::Grid::new(*id).striped(true).spacing([10.0, 3.0]).show(ui, |ui| {
                                            for (item, desc) in *rows {
                                                ui.label(RichText::new(*item).strong().size((fs - 0.5).max(10.5)));
                                                ui.label(RichText::new(*desc).size((fs - 0.5).max(10.5)));
                                                ui.end_row();
                                            }
                                        });
                                    });
                                ui.add_space(5.0);
                            }
                        });
                });
            ui.add_space(8.0);
        };

        ui.columns(2, |cols| {
            for (title, hdr, bg, tables) in left_groups {
                draw_group(&mut cols[0], title, *hdr, *bg, tables);
            }
            for (title, hdr, bg, tables) in right_groups {
                draw_group(&mut cols[1], title, *hdr, *bg, tables);
            }
        });
    }
}

impl eframe::App for CleanQueryApp {
    fn update(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        let mut finished_ingest = false;
        let mut completed_ingest: Option<(PathBuf, LoadedDataset, Option<PkCheckResult>, Vec<RuleCheckResult>)> = None;
        let mut err_ingest: Option<(PathBuf, String)> = None;
        let mut cancelled_ingest: Option<PathBuf> = None;
        let mut disconnected_ingest = false;
        if let Some(rx) = &self.ingest_rx {
            loop {
                match rx.try_recv() {
                    Ok(IngestWorkerMsg::Progress(p)) => {
                        self.ingest_progress = p.percent.clamp(0.0, 0.99);
                        self.ingest_status = format!("{} — {}", p.stage, p.detail);
                        self.ingest_progress_info = Some(p);
                    }
                    Ok(IngestWorkerMsg::Finished { path, dataset, pk_result, rule_results }) => {
                        completed_ingest = Some((path, dataset, pk_result, rule_results));
                        finished_ingest = true;
                    }
                    Ok(IngestWorkerMsg::Cancelled { path }) => {
                        cancelled_ingest = Some(path);
                        finished_ingest = true;
                    }
                    Ok(IngestWorkerMsg::Error { path, message }) => {
                        err_ingest = Some((path, message));
                        finished_ingest = true;
                    }
                    Err(mpsc::TryRecvError::Empty) => break,
                    Err(mpsc::TryRecvError::Disconnected) => {
                        disconnected_ingest = true;
                        finished_ingest = true;
                        break;
                    }
                }
            }
            if !finished_ingest {
                ctx.request_repaint();
            }
        }
        if finished_ingest {
            self.ingest_rx = None;
            self.ingest_cancel_flag = None;
            if let Some((path, ds, pk_result, rule_results)) = completed_ingest {
                self.apply_loaded_dataset(path, ds, pk_result, rule_results);
            } else if let Some(path) = cancelled_ingest {
                let fname = path.file_name().and_then(|s| s.to_str()).unwrap_or("file").to_string();
                self.audit_sink.set_active_file(Some(fname.clone()), Some(path.display().to_string()));
                self.ingest_progress = 0.0;
                self.ingest_progress_info = None;
                self.ingest_error = None;
                self.ingest_status = format!("Ingestion cancelled by operator for '{fname}'.");
                FormAudit::new(self.audit_sink.clone(), "IngestEngine")
                    .warn(ErrorCode::IngestReadFailed, self.ingest_status.clone());
            } else if let Some((path, e)) = err_ingest {
                let fname = path.file_name().and_then(|s| s.to_str()).unwrap_or("file").to_string();
                self.audit_sink.set_active_file(Some(fname), Some(path.display().to_string()));
                let err_msg = format!("File integrity check failed — file not ingested: {e}");
                self.ingest_progress = 0.0;
                self.ingest_progress_info = None;
                self.ingest_error = Some(err_msg.clone());
                self.ingest_status = err_msg.clone();
                self.dataset = None;
                self.active_path = None;
                self.pk_result = None;
                self.rule_results.clear();
                self.cast_progress = None;
                self.cast_rx = None;
                self.cast_cancel_flag = None;
                self.cached_transform = None;
                self.export_result = None;
                self.export_notice = None;
                self.export_progress = None;
                self.export_rx = None;
                self.export_cancel_flag = None;
                FormAudit::new(self.audit_sink.clone(), "IngestEngine")
                    .error(ErrorCode::IngestReadFailed, err_msg);
            } else if disconnected_ingest {
                let err_msg = "Ingestion worker exited unexpectedly before reporting a result.".to_string();
                self.ingest_progress = 0.0;
                self.ingest_progress_info = None;
                self.ingest_error = Some(err_msg.clone());
                self.ingest_status = err_msg.clone();
                FormAudit::new(self.audit_sink.clone(), "IngestEngine")
                    .error(ErrorCode::IngestReadFailed, err_msg);
            }
        }

        let mut finished_cast = false;
        if let Some(rx) = &self.cast_rx {
            loop {
                match rx.try_recv() {
                    Ok(CastWorkerMsg::Progress(p)) => {
                        if p.cancelled || p.aborted {
                            finished_cast = true;
                        }
                        self.cast_progress = Some(p);
                    }
                    Ok(CastWorkerMsg::Finished(sig, out)) => {
                        self.cached_transform = Some((sig, out));
                        finished_cast = true;
                    }
                    Err(mpsc::TryRecvError::Empty) => break,
                    Err(mpsc::TryRecvError::Disconnected) => {
                        finished_cast = true;
                        break;
                    }
                }
            }
            if !finished_cast {
                ctx.request_repaint();
            }
        }
        if finished_cast {
            self.cast_rx = None;
            self.cast_cancel_flag = None;
        }

        let mut finished_export = false;
        if let Some(rx) = &self.export_rx {
            loop {
                match rx.try_recv() {
                    Ok(ExportWorkerMsg::Progress(p)) => {
                        self.export_progress = Some(p);
                    }
                    Ok(ExportWorkerMsg::Done(res)) => {
                        finished_export = true;
                        match res {
                            Ok(r) => {
                                self.export_notice = Some(format!(
                                    "Exported & SHA-256 verified '{}' ({} clean rows, {} rejected, {} deduped).",
                                    r.artifacts.cleaned_file.display(),
                                    r.cast_summary.clean_rows,
                                    r.cast_summary.rejected_rows,
                                    r.cast_summary.deduped_rows
                                ));
                                self.export_result = Some(r);
                            }
                            Err(e) => {
                                self.export_notice = Some(format!("Export blocked: {e}"));
                                if let Some(ep) = &mut self.export_progress {
                                    ep.running = false;
                                    if e.contains("cancelled") {
                                        ep.cancelled = true;
                                        ep.stage = "Cancelled by Operator".to_string();
                                    } else {
                                        ep.failed = true;
                                        ep.stage = "Export Blocked / Failed".to_string();
                                    }
                                    ep.detail = e;
                                }
                            }
                        }
                    }
                    Err(mpsc::TryRecvError::Empty) => break,
                    Err(mpsc::TryRecvError::Disconnected) => {
                        finished_export = true;
                        break;
                    }
                }
            }
            if !finished_export {
                ctx.request_repaint();
            }
        }
        if finished_export {
            self.export_rx = None;
            self.export_cancel_flag = None;
        }

        self.draw_menu_bar(ctx);
        self.draw_status_bar(ctx);

        let mut mdi_rect = Rect::from_min_max(Pos2::ZERO, Pos2::new(1000.0, 600.0));
        egui::CentralPanel::default()
            .frame(egui::Frame::none().fill(Color32::from_rgb(7, 36, 30)))
            .show(ctx, |ui| {
                mdi_rect = ui.max_rect();
                self.draw_mdi_background(ui, mdi_rect);

                if let Some(kind) = self.active_form {
                    let mut close_clicked = false;
                    let margin = 8.0;
                    let inner_rect = Rect::from_min_max(
                        Pos2::new(mdi_rect.min.x + margin, mdi_rect.min.y + margin),
                        Pos2::new(
                            (mdi_rect.max.x - margin).max(mdi_rect.min.x + 220.0),
                            (mdi_rect.max.y - margin).max(mdi_rect.min.y + 180.0),
                        ),
                    );
                    let title_h = (36.0 * self.config.ui_button_scale.max(1.0)).min(52.0);
                    let title_rect = Rect::from_min_max(
                        inner_rect.min,
                        Pos2::new(inner_rect.max.x, (inner_rect.min.y + title_h).min(inner_rect.max.y)),
                    );
                    let footer_h = if inner_rect.height() > 260.0 { 36.0 } else { 0.0 };
                    let body_rect = Rect::from_min_max(
                        Pos2::new(inner_rect.min.x + 2.0, title_rect.max.y),
                        Pos2::new(inner_rect.max.x - 2.0, (inner_rect.max.y - 2.0 - footer_h).max(title_rect.max.y)),
                    );
                    let footer_rect = Rect::from_min_max(
                        Pos2::new(inner_rect.min.x + 2.0, body_rect.max.y),
                        Pos2::new(inner_rect.max.x - 2.0, inner_rect.max.y - 2.0),
                    );

                    // Paint full-size maximized child form container (expands 100% horizontally AND vertically)
                    let painter = ui.painter_at(inner_rect);
                    painter.rect_filled(inner_rect, Rounding::same(6.0), Color32::WHITE);
                    painter.rect_stroke(inner_rect, Rounding::same(6.0), Stroke::new(2.0, EMERALD_PRIMARY));
                    painter.rect_filled(
                        title_rect,
                        Rounding { nw: 6.0, ne: 6.0, sw: 0.0, se: 0.0 },
                        EMERALD_PRIMARY,
                    );

                    // Title bar content
                    let title_inner = title_rect.shrink2(Vec2::new(12.0, 4.0));
                    ui.allocate_new_ui(egui::UiBuilder::new().max_rect(title_inner), |ui| {
                        ui.set_min_size(title_inner.size());
                        ui.horizontal_centered(|ui| {
                            if let Some(tex) = &self.branding.logo_square {
                                ui.image((tex.id(), Vec2::new(22.0, 22.0)));
                            }
                            ui.label(
                                RichText::new(kind.title())
                                    .color(Color32::WHITE)
                                    .strong()
                                    .size((self.config.ui_font_size + 1.0).max(16.0)),
                            );
                            ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                                let close_btn = egui::Button::new(
                                    RichText::new("  X  ").color(Color32::WHITE).strong(),
                                )
                                .fill(Color32::from_rgb(6, 95, 70))
                                .stroke(Stroke::new(1.0, Color32::from_rgba_unmultiplied(255, 255, 255, 160)))
                                .rounding(Rounding::same(4.0));
                                if ui.add(close_btn).on_hover_text("Close form").clicked() {
                                    close_clicked = true;
                                }
                            });
                        });
                    });

                    // Body content strictly filling full width AND full remaining height
                    let body_inner = body_rect.shrink(14.0);
                    ui.allocate_new_ui(egui::UiBuilder::new().max_rect(body_inner), |ui| {
                        ui.set_min_size(body_inner.size());
                        ui.set_max_size(body_inner.size());
                        ui.vertical(|ui| match kind {
                            FormKind::Ingest => self.render_ingest_body(ui),
                            FormKind::Health => self.render_health_body(ui),
                            FormKind::Summary => self.render_summary_body(ui),
                            FormKind::PkChecks => self.render_pk_checks_body(ui),
                            FormKind::SchemaCast => self.render_schema_cast_body(ui),
                            FormKind::Export => self.render_export_body(ui),
                            FormKind::Report => self.render_report_body(ui),
                            FormKind::Audit => self.render_audit_body(ui),
                            FormKind::Config => self.render_config_body(ui, ctx),
                            FormKind::AboutApp => self.render_about_app_body(ui),
                            FormKind::AboutUs => self.render_about_us_body(ui),
                            FormKind::AboutArchitecture => self.render_about_architecture_body(ui),
                            FormKind::AboutFileTypes => self.render_about_file_types_body(ui),
                            FormKind::AboutHelp => self.render_about_help_body(ui),
                        });
                    });

                    // Consistent CleanQuery branding footer strip with bottom-right square logo
                    if footer_h > 0.0 {
                        painter.rect_filled(
                            footer_rect,
                            Rounding { nw: 0.0, ne: 0.0, sw: 5.0, se: 5.0 },
                            EMERALD_SOFT,
                        );
                        painter.line_segment(
                            [footer_rect.left_top(), footer_rect.right_top()],
                            Stroke::new(1.0, EMERALD_LIGHT_BORDER),
                        );
                        let footer_inner = footer_rect.shrink2(Vec2::new(12.0, 2.0));
                        ui.allocate_new_ui(egui::UiBuilder::new().max_rect(footer_inner), |ui| {
                            ui.set_min_size(footer_inner.size());
                            ui.horizontal_centered(|ui| {
                                if let Some(tex) = &self.branding.logo_horizontal {
                                    ui.image((tex.id(), Vec2::new(24.0, 24.0)));
                                }
                                ui.label(
                                    RichText::new("CleanQuery-FileScrub · Clean Data. Clear Answers.")
                                        .color(EMERALD_DARK)
                                        .strong()
                                        .size((self.config.ui_font_size - 2.0).max(11.0)),
                                );
                                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                                    // Reserve space on the bottom-right for the large square CleanQuery branding badge.
                                    ui.add_space(142.0);
                                    ui.hyperlink_to(
                                        RichText::new("LinkedIn").color(EMERALD_PRIMARY).size((self.config.ui_font_size - 2.0).max(11.0)),
                                        "https://www.linkedin.com/company/cleanquery/",
                                    );
                                    ui.label(
                                        RichText::new("cleanquery77@protonmail.com ·")
                                            .color(SLATE_MUTED)
                                            .size((self.config.ui_font_size - 2.0).max(11.0)),
                                    );
                                });
                            });
                        });
                    }

                    // Prominent large square CleanQuery branding anchored at the bottom-right corner of every MDI form
                    if inner_rect.width() > 300.0 && inner_rect.height() > 260.0 {
                        if let Some(tex) = &self.branding.logo_square {
                            let badge_rect = Rect::from_min_max(
                                Pos2::new(inner_rect.max.x - 140.0, inner_rect.max.y - 140.0),
                                Pos2::new(inner_rect.max.x - 10.0, inner_rect.max.y - 10.0),
                            );
                            ui.allocate_new_ui(egui::UiBuilder::new().max_rect(badge_rect), |ui| {
                                egui::Frame::none()
                                    .fill(Color32::WHITE)
                                    .stroke(Stroke::new(2.0, EMERALD_PRIMARY))
                                    .rounding(Rounding::same(8.0))
                                    .shadow(egui::epaint::Shadow {
                                        offset: Vec2::new(0.0, 2.0),
                                        blur: 8.0,
                                        spread: 0.0,
                                        color: Color32::from_rgba_unmultiplied(15, 23, 42, 48),
                                    })
                                    .inner_margin(egui::Margin::same(5.0))
                                    .show(ui, |ui| {
                                        ui.image((tex.id(), Vec2::new(120.0, 120.0)));
                                    });
                            });
                        }
                    }

                    if close_clicked {
                        FormAudit::new(self.audit_sink.clone(), "MdiShell")
                            .action(format!("Closed form '{}'.", kind.title()));
                        self.active_form = None;
                    }
                } else {
                    let center_pos = egui::pos2(mdi_rect.center().x, mdi_rect.max.y - 84.0);
                    egui::Area::new(egui::Id::new("mdi_empty_hint"))
                        .fixed_pos(center_pos - Vec2::new(260.0, 26.0))
                        .show(ctx, |ui| {
                            egui::Frame::none()
                                .fill(Color32::from_rgba_unmultiplied(4, 34, 26, 220))
                                .stroke(Stroke::new(1.5, EMERALD_ACCENT))
                                .rounding(Rounding::same(6.0))
                                .inner_margin(egui::Margin::symmetric(18.0, 10.0))
                                .show(ui, |ui| {
                                    ui.label(
                                        RichText::new("Open any form from the top MDI menus (File, Validation, Output, Governance, About).")
                                            .color(Color32::WHITE),
                                    );
                                });
                        });
                    if let Some(tex) = &self.branding.logo_square {
                        let badge_pos = egui::pos2(mdi_rect.max.x - 152.0, mdi_rect.max.y - 152.0);
                        egui::Area::new(egui::Id::new("mdi_corner_logo"))
                            .fixed_pos(badge_pos)
                            .show(ctx, |ui| {
                                egui::Frame::none()
                                    .fill(Color32::WHITE)
                                    .stroke(Stroke::new(2.0, EMERALD_PRIMARY))
                                    .rounding(Rounding::same(8.0))
                                    .inner_margin(egui::Margin::same(6.0))
                                    .show(ui, |ui| {
                                        ui.image((tex.id(), Vec2::new(128.0, 128.0)));
                                    });
                            });
                    }
                }
            });

        self.draw_mismatch_modal(ctx, mdi_rect);
    }
}

fn primary_button(label: &str, scale: f32) -> egui::Button<'static> {
    egui::Button::new(RichText::new(label.to_string()).color(Color32::WHITE).strong())
        .fill(EMERALD_PRIMARY)
        .stroke(Stroke::new(1.5, EMERALD_DARK))
        .rounding(Rounding::same(6.0))
        .min_size(Vec2::new(0.0, 32.0 * scale))
}

fn secondary_button(label: &str, scale: f32) -> egui::Button<'static> {
    egui::Button::new(RichText::new(label.to_string()).color(EMERALD_DARK).strong())
        .fill(EMERALD_SOFT)
        .stroke(Stroke::new(1.4, EMERALD_BORDER))
        .rounding(Rounding::same(6.0))
        .min_size(Vec2::new(0.0, 32.0 * scale))
}

fn danger_button(label: &str, scale: f32) -> egui::Button<'static> {
    egui::Button::new(RichText::new(label.to_string()).color(Color32::WHITE).strong())
        .fill(RED_TEXT)
        .stroke(Stroke::new(1.5, RED_DARK))
        .rounding(Rounding::same(6.0))
        .min_size(Vec2::new(0.0, 30.0 * scale))
}

fn apply_popup_menu_visuals(ui: &mut egui::Ui) {
    let v = ui.visuals_mut();
    v.widgets.inactive.weak_bg_fill = Color32::WHITE;
    v.widgets.inactive.bg_fill = Color32::WHITE;
    v.widgets.inactive.bg_stroke = Stroke::new(1.0, Color32::TRANSPARENT);
    v.widgets.inactive.fg_stroke = Stroke::new(1.0, SLATE_TEXT);
    v.widgets.hovered.weak_bg_fill = EMERALD_SOFT;
    v.widgets.hovered.bg_fill = EMERALD_SOFT;
    v.widgets.hovered.bg_stroke = Stroke::new(1.0, EMERALD_ACCENT);
    v.widgets.hovered.fg_stroke = Stroke::new(1.0, EMERALD_DARK);
}

fn apply_cleanquery_theme(ctx: &egui::Context, font_size: f32, button_scale: f32) {
    let fs = font_size.clamp(13.0, 26.0);
    let bs = button_scale.clamp(1.0, 1.8);

    let mut style = (*ctx.style()).clone();
    style.text_styles.insert(TextStyle::Heading, FontId::proportional(fs + 6.0));
    style.text_styles.insert(TextStyle::Body, FontId::proportional(fs));
    style.text_styles.insert(TextStyle::Button, FontId::proportional(fs));
    style.text_styles.insert(TextStyle::Monospace, FontId::monospace((fs - 1.0).max(12.0)));
    style.text_styles.insert(TextStyle::Small, FontId::proportional((fs - 2.0).max(11.5)));

    style.spacing.button_padding = Vec2::new(16.0 * bs, 7.5 * bs);
    style.spacing.item_spacing = Vec2::new(10.0 * bs, 8.0 * bs);
    style.spacing.interact_size = Vec2::new(48.0 * bs, 30.0 * bs);
    style.spacing.icon_width = 18.0 * bs;
    style.spacing.icon_width_inner = 10.0 * bs;
    style.spacing.combo_height = 240.0 * bs;

    let mut visuals = egui::Visuals::light();
    visuals.selection.bg_fill = EMERALD_PRIMARY;
    visuals.selection.stroke = Stroke::new(1.0, Color32::WHITE);

    visuals.widgets.inactive.bg_fill = EMERALD_SOFT;
    visuals.widgets.inactive.weak_bg_fill = EMERALD_SOFT;
    visuals.widgets.inactive.bg_stroke = Stroke::new(1.2, EMERALD_PRIMARY);
    visuals.widgets.inactive.fg_stroke = Stroke::new(1.0, EMERALD_DARK);
    visuals.widgets.inactive.rounding = Rounding::same(6.0);

    visuals.widgets.hovered.bg_fill = EMERALD_ACCENT;
    visuals.widgets.hovered.weak_bg_fill = EMERALD_ACCENT;
    visuals.widgets.hovered.bg_stroke = Stroke::new(1.5, EMERALD_DARK);
    visuals.widgets.hovered.fg_stroke = Stroke::new(1.0, Color32::WHITE);
    visuals.widgets.hovered.rounding = Rounding::same(6.0);

    visuals.widgets.active.bg_fill = EMERALD_PRIMARY;
    visuals.widgets.active.weak_bg_fill = EMERALD_PRIMARY;
    visuals.widgets.active.bg_stroke = Stroke::new(1.5, EMERALD_DARK);
    visuals.widgets.active.fg_stroke = Stroke::new(1.0, Color32::WHITE);
    visuals.widgets.active.rounding = Rounding::same(6.0);

    visuals.widgets.open.bg_fill = EMERALD_PRIMARY;
    visuals.widgets.open.weak_bg_fill = EMERALD_PRIMARY;
    visuals.widgets.open.bg_stroke = Stroke::new(1.5, EMERALD_DARK);
    visuals.widgets.open.fg_stroke = Stroke::new(1.0, Color32::WHITE);
    visuals.widgets.open.rounding = Rounding::same(6.0);

    visuals.widgets.noninteractive.bg_stroke = Stroke::new(1.0, SLATE_BORDER);
    visuals.widgets.noninteractive.rounding = Rounding::same(4.0);

    visuals.window_fill = Color32::WHITE;
    visuals.window_stroke = Stroke::new(1.8, EMERALD_PRIMARY);
    visuals.window_rounding = Rounding::same(6.0);
    visuals.window_shadow = egui::epaint::Shadow {
        offset: Vec2::new(0.0, 6.0),
        blur: 18.0,
        spread: 0.0,
        color: Color32::from_black_alpha(75),
    };

    style.visuals = visuals;
    ctx.set_style(style);
}

fn uv_cover(img_size: Vec2, rect_size: Vec2) -> Rect {
    let img_aspect = img_size.x / img_size.y.max(1.0);
    let rect_aspect = rect_size.x / rect_size.y.max(1.0);
    if img_aspect > rect_aspect {
        let vis_w = rect_aspect / img_aspect;
        let pad = (1.0 - vis_w) * 0.5;
        Rect::from_min_max(Pos2::new(pad, 0.0), Pos2::new(1.0 - pad, 1.0))
    } else {
        let vis_h = img_aspect / rect_aspect;
        let pad = (1.0 - vis_h) * 0.5;
        Rect::from_min_max(Pos2::new(0.0, pad), Pos2::new(1.0, 1.0 - pad))
    }
}

fn load_texture_from_bytes(ctx: &egui::Context, name: &str, bytes: &[u8]) -> Option<TextureHandle> {
    let img = image::load_from_memory(bytes).ok()?.to_rgba8();
    let size = [img.width() as usize, img.height() as usize];
    let color_image = egui::ColorImage::from_rgba_unmultiplied(size, img.as_raw());
    Some(ctx.load_texture(name, color_image, TextureOptions::LINEAR))
}

fn load_all_templates(dir: &Path) -> Vec<(PathBuf, RuleTemplate)> {
    let mut out = Vec::new();
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.extension().and_then(|e| e.to_str()) == Some("json") {
                if let Ok(tpl) = load_template(&path) {
                    out.push((path, tpl));
                }
            }
        }
    }
    out
}

fn draw_high_contrast_progress_bar(
    ui: &mut egui::Ui,
    fraction: f32,
    fill_color: Color32,
    label: &str,
    font_size: f32,
) {
    let f = fraction.clamp(0.0, 1.0);
    let width = ui.available_width().max(260.0);
    let height = (font_size + 14.0).max(28.0);
    let (rect, _) = ui.allocate_exact_size(Vec2::new(width, height), egui::Sense::hover());
    let painter = ui.painter_at(rect);

    // Dark slate unfilled track ensures bold white text is legible from 0% to 100%
    painter.rect_filled(rect, Rounding::same(6.0), Color32::from_rgb(51, 65, 85));
    if f > 0.0 {
        let fill_w = (rect.width() * f).max(6.0).min(rect.width());
        let fill_rect = Rect::from_min_size(rect.min, Vec2::new(fill_w, rect.height()));
        painter.rect_filled(fill_rect, Rounding::same(6.0), fill_color);
    }
    painter.rect_stroke(rect, Rounding::same(6.0), Stroke::new(1.0, Color32::from_rgb(30, 41, 59)));

    let text_font = FontId::proportional((font_size + 1.0).max(14.5));
    let galley = painter.layout_no_wrap(label.to_string(), text_font.clone(), Color32::WHITE);
    let pos = rect.center() - galley.size() * 0.5;
    // Crisp dark shadow offset for maximum readability across dual-tone tracks
    painter.text(pos + Vec2::new(1.0, 1.0), egui::Align2::LEFT_TOP, label, text_font.clone(), Color32::from_black_alpha(210));
    painter.text(pos, egui::Align2::LEFT_TOP, label, text_font, Color32::WHITE);
    painter.text(pos + Vec2::new(0.4, 0.0), egui::Align2::LEFT_TOP, label, FontId::proportional((font_size + 1.0).max(14.5)), Color32::WHITE);
}

fn format_duration_ms(ms: u64) -> String {
    if ms < 1000 {
        format!("{} ms", ms.max(1))
    } else if ms < 60_000 {
        format!("{:.1}s", ms as f64 / 1000.0)
    } else {
        format!("{}m {}s", ms / 60_000, (ms % 60_000) / 1000)
    }
}

fn slugify(name: &str) -> String {
    let s: String = name
        .to_lowercase()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect();
    let trimmed = s.trim_matches('_').to_string();
    if trimmed.is_empty() { "template".to_string() } else { trimmed }
}
`,
  };
}
