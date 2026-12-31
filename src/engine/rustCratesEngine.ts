export function getRulesCrateFiles(): Record<string, string> {
  return {
    'crates/cleanquery-rules/Cargo.toml': `[package]
name = "cleanquery-rules"
version.workspace = true
edition.workspace = true
license.workspace = true

[dependencies]
chrono.workspace = true
cleanquery-core = { path = "../cleanquery-core" }
cleanquery-formats = { path = "../cleanquery-formats" }
regex.workspace = true
serde.workspace = true
`,
    'crates/cleanquery-rules/src/lib.rs': `#![allow(unused_imports, unused_variables, dead_code)]
use chrono::{NaiveDate, NaiveDateTime};
use cleanquery_core::{
    CastSummary, CustomValidationRule, DataType, DedupPolicy, OnCastFailure, RoundingMode,
    RuleTemplate, TypeCastRule, ValidationRuleType,
};
use cleanquery_formats::LoadedDataset;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TemplateMismatch {
    pub missing_from_file: Vec<String>,
    pub extra_in_file: Vec<String>,
}

impl TemplateMismatch {
    pub fn has_mismatch(&self) -> bool {
        !self.missing_from_file.is_empty() || !self.extra_in_file.is_empty()
    }
}

pub fn check_template_compatibility(template: &RuleTemplate, headers: &[String]) -> TemplateMismatch {
    let tpl_cols: Vec<String> = template.cast_rules.iter().map(|c| c.column.clone()).collect();
    let file_set: HashSet<&str> = headers.iter().map(|s| s.as_str()).collect();
    let tpl_set: HashSet<&str> = tpl_cols.iter().map(|s| s.as_str()).collect();

    let missing_from_file = tpl_cols
        .iter()
        .filter(|c| !file_set.contains(c.as_str()))
        .cloned()
        .collect();
    let extra_in_file = headers
        .iter()
        .filter(|c| !tpl_set.contains(c.as_str()))
        .cloned()
        .collect();

    TemplateMismatch {
        missing_from_file,
        extra_in_file,
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DuplicateKeySample {
    pub key: String,
    pub count: usize,
    pub rows: Vec<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PkCheckResult {
    pub columns: Vec<String>,
    pub total_rows: usize,
    pub unique_keys: usize,
    pub duplicate_key_groups: usize,
    pub duplicate_row_count: usize,
    pub null_key_rows: usize,
    pub sample_duplicates: Vec<DuplicateKeySample>,
}

pub fn run_pk_check(dataset: &LoadedDataset, pk_columns: &[String]) -> PkCheckResult {
    let idxs: Vec<usize> = pk_columns
        .iter()
        .filter_map(|c| dataset.headers.iter().position(|h| h == c))
        .collect();
    let mut map: HashMap<String, Vec<usize>> = HashMap::new();
    let mut null_key_rows = 0usize;

    for (r_idx, row) in dataset.rows.iter().enumerate() {
        let parts: Vec<String> = idxs
            .iter()
            .map(|i| row.get(*i).map(|s| normalize_cell_text(s)).unwrap_or_default())
            .collect();
        if parts.is_empty() || parts.iter().any(|p| is_null_like(p)) {
            null_key_rows += 1;
            continue;
        }
        map.entry(parts.join(" | ")).or_default().push(r_idx + 2);
    }

    let unique_keys = map.len();
    let mut duplicate_key_groups = 0usize;
    let mut duplicate_row_count = 0usize;
    let mut sample_duplicates = Vec::new();

    for (key, rows) in map {
        if rows.len() > 1 {
            duplicate_key_groups += 1;
            duplicate_row_count += rows.len() - 1;
            if sample_duplicates.len() < 10 {
                sample_duplicates.push(DuplicateKeySample {
                    key,
                    count: rows.len(),
                    rows,
                });
            }
        }
    }

    PkCheckResult {
        columns: pk_columns.to_vec(),
        total_rows: dataset.rows.len(),
        unique_keys,
        duplicate_key_groups,
        duplicate_row_count,
        null_key_rows,
        sample_duplicates,
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RuleFailureSample {
    pub row_num: usize,
    pub value: String,
    pub reason: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RuleCheckResult {
    pub rule_id: String,
    pub label: String,
    pub column: String,
    pub passed: usize,
    pub failed: usize,
    pub sample_failures: Vec<RuleFailureSample>,
}

pub fn run_custom_rules(dataset: &LoadedDataset, rules: &[CustomValidationRule]) -> Vec<RuleCheckResult> {
    rules
        .iter()
        .filter(|r| r.enabled)
        .map(|rule| evaluate_rule(dataset, rule))
        .collect()
}

pub fn is_null_like(raw: &str) -> bool {
    let trimmed = raw
        .replace(['\\u{00A0}', '\\u{200B}', '\\u{FEFF}'], " ")
        .trim()
        .to_lowercase();
    matches!(
        trimmed.as_str(),
        "" | "null" | "n/a" | "#n/a" | "na" | "none" | "nan" | "nil" | "undefined"
    )
}

fn normalize_cell_text(raw: &str) -> String {
    raw.replace(['\\u{00A0}', '\\u{200B}', '\\u{FEFF}'], " ")
        .trim()
        .to_string()
}

fn parse_numeric_cell(raw: &str) -> Option<f64> {
    let t = normalize_cell_text(raw);
    if t.is_empty() {
        return None;
    }
    let neg_paren = t.starts_with('(') && t.ends_with(')');
    let cleaned: String = t
        .chars()
        .filter(|c| !matches!(c, '$' | '€' | '£' | '¥' | ',' | '(' | ')' | ' '))
        .collect();
    if cleaned.is_empty() {
        return None;
    }
    cleaned
        .parse::<f64>()
        .ok()
        .map(|n| if neg_paren { -n.abs() } else { n })
}

pub fn summarize_rejections_by_reason(rejected_rows: &[RejectedRow]) -> Vec<(String, usize, Vec<usize>)> {
    let mut map: BTreeMap<String, (usize, Vec<usize>)> = BTreeMap::new();
    for r in rejected_rows {
        let trimmed = r.reason.trim();
        let group = if let Some(rest) = trimmed.strip_prefix("Duplicate primary key (") {
            let pol = rest.trim_end_matches(')');
            format!("Duplicate primary key ({pol})")
        } else if let Some(idx) = trimmed.find(" (") {
            trimmed[..idx].trim().to_string()
        } else if let Some(idx) = trimmed.find(": '") {
            trimmed[..idx].trim().to_string()
        } else {
            trimmed.to_string()
        };
        let entry = map.entry(group).or_insert((0, Vec::new()));
        entry.0 += 1;
        if entry.1.len() < 5 {
            entry.1.push(r.row_num);
        }
    }
    let mut out: Vec<(String, usize, Vec<usize>)> = map
        .into_iter()
        .map(|(k, (c, rows))| (k, c, rows))
        .collect();
    out.sort_by(|a, b| b.1.cmp(&a.1));
    out
}

pub fn format_rejection_breakdown(rejected_rows: &[RejectedRow]) -> String {
    let groups = summarize_rejections_by_reason(rejected_rows);
    if groups.is_empty() {
        return "none".to_string();
    }
    groups
        .into_iter()
        .map(|(g, cnt, rows)| {
            if rows.is_empty() {
                format!("{g}: {cnt} row(s)")
            } else {
                let row_str = rows
                    .iter()
                    .map(|n| n.to_string())
                    .collect::<Vec<_>>()
                    .join(", ");
                format!("{g}: {cnt} row(s) [rows: {row_str}]")
            }
        })
        .collect::<Vec<_>>()
        .join(" | ")
}

fn evaluate_rule(dataset: &LoadedDataset, rule: &CustomValidationRule) -> RuleCheckResult {
    let Some(col_idx) = dataset.headers.iter().position(|h| h == &rule.column) else {
        return RuleCheckResult {
            rule_id: rule.id.clone(),
            label: rule.label.clone(),
            column: rule.column.clone(),
            passed: 0,
            failed: dataset.rows.len(),
            sample_failures: vec![RuleFailureSample {
                row_num: 0,
                value: String::new(),
                reason: format!("Column '{}' not found in active file.", rule.column),
            }],
        };
    };

    let other_name = rule.param_b.as_deref().unwrap_or("").trim();
    let other_idx = if !other_name.is_empty() {
        dataset.headers.iter().position(|h| h == other_name)
    } else {
        None
    };

    if rule.rule_type == ValidationRuleType::Regex && rule.param_a.trim().is_empty() {
        return RuleCheckResult {
            rule_id: rule.id.clone(),
            label: rule.label.clone(),
            column: rule.column.clone(),
            passed: 0,
            failed: dataset.rows.len(),
            sample_failures: vec![RuleFailureSample {
                row_num: 0,
                value: String::new(),
                reason: "Regex pattern is empty — pick a preset or enter a pattern.".to_string(),
            }],
        };
    }

    let compiled_re = if rule.rule_type == ValidationRuleType::Regex {
        match Regex::new(&rule.param_a) {
            Ok(re) => Some(re),
            Err(e) => {
                return RuleCheckResult {
                    rule_id: rule.id.clone(),
                    label: rule.label.clone(),
                    column: rule.column.clone(),
                    passed: 0,
                    failed: dataset.rows.len(),
                    sample_failures: vec![RuleFailureSample {
                        row_num: 0,
                        value: rule.param_a.clone(),
                        reason: format!("Invalid regex pattern: {e}"),
                    }],
                };
            }
        }
    } else {
        None
    };

    let allowed_enum: HashSet<String> = rule
        .param_a
        .split(',')
        .map(|s| normalize_cell_text(s).to_lowercase())
        .filter(|s| !s.is_empty())
        .collect();

    if rule.rule_type == ValidationRuleType::Enum && allowed_enum.is_empty() {
        return RuleCheckResult {
            rule_id: rule.id.clone(),
            label: rule.label.clone(),
            column: rule.column.clone(),
            passed: 0,
            failed: dataset.rows.len(),
            sample_failures: vec![RuleFailureSample {
                row_num: 0,
                value: String::new(),
                reason: "Allowed enum list is empty — enter comma-separated values.".to_string(),
            }],
        };
    }

    if rule.rule_type == ValidationRuleType::Conditional && other_idx.is_none() {
        return RuleCheckResult {
            rule_id: rule.id.clone(),
            label: rule.label.clone(),
            column: rule.column.clone(),
            passed: 0,
            failed: dataset.rows.len(),
            sample_failures: vec![RuleFailureSample {
                row_num: 0,
                value: other_name.to_string(),
                reason: format!("Target THEN column '{other_name}' not found in active file."),
            }],
        };
    }

    if rule.rule_type == ValidationRuleType::Compare && other_idx.is_none() {
        return RuleCheckResult {
            rule_id: rule.id.clone(),
            label: rule.label.clone(),
            column: rule.column.clone(),
            passed: 0,
            failed: dataset.rows.len(),
            sample_failures: vec![RuleFailureSample {
                row_num: 0,
                value: other_name.to_string(),
                reason: format!("Comparison column '{other_name}' not found in active file."),
            }],
        };
    }

    let mut passed = 0usize;
    let mut failed = 0usize;
    let mut sample_failures = Vec::new();

    for (r_idx, row) in dataset.rows.iter().enumerate() {
        let raw_orig = row.get(col_idx).map(|s| s.as_str()).unwrap_or("");
        let raw = normalize_cell_text(raw_orig);
        let fail_reason: Option<String> = match rule.rule_type {
            ValidationRuleType::NotNull => {
                if is_null_like(&raw) {
                    if raw.is_empty() {
                        Some("Blank / empty value".to_string())
                    } else {
                        Some(format!("Null-like placeholder value ('{raw}')"))
                    }
                } else {
                    None
                }
            }
            ValidationRuleType::Regex => match &compiled_re {
                Some(re) if is_null_like(&raw) || re.is_match(&raw) => None,
                Some(_) => Some(format!("Did not match /{}/", rule.param_a)),
                None => Some("Invalid regex pattern".to_string()),
            },
            ValidationRuleType::Enum => {
                if allowed_enum.contains(&raw.to_lowercase()) {
                    None
                } else {
                    let disp = if raw.is_empty() { "(empty)" } else { &raw };
                    Some(format!("'{disp}' not in allowed set ({})", rule.param_a))
                }
            }
            ValidationRuleType::MinMax => {
                let min_opt = if rule.param_a.trim().is_empty() {
                    None
                } else {
                    rule.param_a.trim().parse::<f64>().ok()
                };
                let max_opt = rule
                    .param_b
                    .as_deref()
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty())
                    .and_then(|s| s.parse::<f64>().ok());
                if is_null_like(&raw) {
                    Some("Blank/null value outside numeric range".to_string())
                } else {
                    match parse_numeric_cell(&raw) {
                        Some(v) => {
                            let min_ok = min_opt.map_or(true, |m| v >= m);
                            let max_ok = max_opt.map_or(true, |m| v <= m);
                            if min_ok && max_ok {
                                None
                            } else {
                                Some(format!(
                                    "Value {v} outside range [{}, {}]",
                                    rule.param_a.trim(),
                                    rule.param_b.as_deref().unwrap_or("inf").trim()
                                ))
                            }
                        }
                        None => Some(format!("Not a valid number ('{raw}')")),
                    }
                }
            }
            ValidationRuleType::Length => {
                let len = raw.chars().count();
                let min_ok = rule.param_a.trim().parse::<usize>().map_or(true, |m| len >= m);
                let max_ok = rule
                    .param_b
                    .as_deref()
                    .map(|s| s.trim())
                    .filter(|s| !s.is_empty())
                    .and_then(|s| s.parse::<usize>().ok())
                    .map_or(true, |m| len <= m);
                if min_ok && max_ok {
                    None
                } else {
                    Some(format!("Length {len} out of bounds"))
                }
            }
            ValidationRuleType::Conditional => {
                let trigger = normalize_cell_text(&rule.param_a);
                let triggered = if trigger.is_empty() {
                    is_null_like(&raw)
                } else {
                    raw.eq_ignore_ascii_case(&trigger)
                };
                if triggered {
                    let target_raw = other_idx.and_then(|i| row.get(i)).map(|s| s.as_str()).unwrap_or("");
                    let target = normalize_cell_text(target_raw);
                    let disp = if target.is_empty() { "(empty)" } else { target.as_str() };
                    match rule.param_c.as_deref().unwrap_or("not_null") {
                        "not_null" if is_null_like(&target) => Some(format!(
                            "When {}='{trigger}', {other_name} must not be null (found '{disp}')",
                            rule.column
                        )),
                        "gt0" if parse_numeric_cell(&target).map_or(true, |v| v <= 0.0) => Some(format!(
                            "When {}='{trigger}', {other_name} must be > 0 (found '{disp}')",
                            rule.column
                        )),
                        "lt0" if parse_numeric_cell(&target).map_or(true, |v| v >= 0.0) => Some(format!(
                            "When {}='{trigger}', {other_name} must be < 0 (found '{disp}')",
                            rule.column
                        )),
                        "eq" => {
                            let expected = normalize_cell_text(rule.param_d.as_deref().unwrap_or(""));
                            if !target.eq_ignore_ascii_case(&expected) {
                                Some(format!(
                                    "When {}='{trigger}', {other_name} must equal '{expected}' (found '{disp}')",
                                    rule.column
                                ))
                            } else {
                                None
                            }
                        }
                        _ => None,
                    }
                } else {
                    None
                }
            }
            ValidationRuleType::Compare => {
                let other = other_idx
                    .and_then(|i| row.get(i))
                    .map(|s| normalize_cell_text(s))
                    .unwrap_or_default();
                let op = if rule.param_a.trim().is_empty() { ">=" } else { rule.param_a.trim() };
                let ok = match (parse_numeric_cell(&raw), parse_numeric_cell(&other)) {
                    (Some(a), Some(b)) => match op {
                        ">=" => a >= b,
                        "<=" => a <= b,
                        ">" => a > b,
                        "<" => a < b,
                        "==" => (a - b).abs() < f64::EPSILON,
                        "!=" => (a - b).abs() >= f64::EPSILON,
                        _ => true,
                    },
                    _ => {
                        let lhs = raw.to_lowercase();
                        let rhs = other.to_lowercase();
                        match op {
                            ">=" => lhs >= rhs,
                            "<=" => lhs <= rhs,
                            ">" => lhs > rhs,
                            "<" => lhs < rhs,
                            "==" => lhs == rhs,
                            "!=" => lhs != rhs,
                            _ => true,
                        }
                    }
                };
                if ok {
                    None
                } else {
                    Some(format!("Failed {} ('{raw}') {op} {other_name} ('{other}')", rule.column))
                }
            }
        };

        match fail_reason {
            None => passed += 1,
            Some(reason) => {
                failed += 1;
                if sample_failures.len() < 10 {
                    let disp_val = if raw_orig.is_empty() { "(empty)".to_string() } else { raw_orig.to_string() };
                    sample_failures.push(RuleFailureSample {
                        row_num: r_idx + 2,
                        value: disp_val,
                        reason,
                    });
                }
            }
        }
    }

    RuleCheckResult {
        rule_id: rule.id.clone(),
        label: rule.label.clone(),
        column: rule.column.clone(),
        passed,
        failed,
        sample_failures,
    }
}

pub fn lossy_warning(source: DataType, target: DataType) -> Option<&'static str> {
    match (source, target) {
        (DataType::Float64 | DataType::Decimal, DataType::Int64) => {
            Some("Converting Float/Decimal to Int64 truncates or rounds fractional precision.")
        }
        (DataType::Timestamp, DataType::Date) => {
            Some("Converting Timestamp to Date drops the time-of-day component.")
        }
        (DataType::String, DataType::Int64 | DataType::Float64 | DataType::Decimal | DataType::Date | DataType::Boolean) => {
            Some("Parsing free-form text into a typed column may fail or coerce non-conforming values.")
        }
        _ => None,
    }
}

pub struct CastCellOutcome {
    pub ok: bool,
    pub value: String,
    pub lossy: bool,
    pub blank_filled: bool,
    pub reason: String,
}

pub fn format_date_with_pref(date: NaiveDate, pref: &str) -> String {
    format_date_with_custom(date, pref, "")
}

pub fn format_date_with_custom(date: NaiveDate, pref: &str, custom_pattern: &str) -> String {
    match pref {
        "MM/DD/YYYY" => date.format("%m/%d/%Y").to_string(),
        "DD/MM/YYYY" => date.format("%d/%m/%Y").to_string(),
        "DD-MM-YYYY" => date.format("%d-%m-%Y").to_string(),
        "MM-DD-YYYY" => date.format("%m-%d-%Y").to_string(),
        "YYYY/MM/DD" => date.format("%Y/%m/%d").to_string(),
        "YYYY.MM.DD" => date.format("%Y.%m.%d").to_string(),
        "DD.MM.YYYY" => date.format("%d.%m.%Y").to_string(),
        "MM/DD/YY" => date.format("%m/%d/%y").to_string(),
        "DD/MM/YY" => date.format("%d/%m/%y").to_string(),
        "DD MMM YYYY" => date.format("%d %b %Y").to_string(),
        "DD MMM YY" => date.format("%d %b %y").to_string(),
        "MMM DD, YYYY" => date.format("%b %d, %Y").to_string(),
        "YYYYMMDD" => date.format("%Y%m%d").to_string(),
        "custom" => {
            let pat = if custom_pattern.trim().is_empty() { "YYYY-MM-DD" } else { custom_pattern.trim() };
            let chrono_pat = pat
                .replace("YYYY", "%Y")
                .replace("YY", "%y")
                .replace("MMMM", "%B")
                .replace("MMM", "%b")
                .replace("MM", "%m")
                .replace("DD", "%d");
            let mut out = String::with_capacity(chrono_pat.len() + 4);
            let chars: Vec<char> = chrono_pat.chars().collect();
            let mut i = 0usize;
            while i < chars.len() {
                if chars[i] == '%' && i + 1 < chars.len() {
                    out.push('%');
                    out.push(chars[i + 1]);
                    i += 2;
                } else if chars[i] == 'M' {
                    out.push_str("%-m");
                    i += 1;
                } else if chars[i] == 'D' {
                    out.push_str("%-d");
                    i += 1;
                } else {
                    out.push(chars[i]);
                    i += 1;
                }
            }
            date.format(&out).to_string()
        }
        "YYYY-MM-DD" | "auto" | _ => date.format("%Y-%m-%d").to_string(),
    }
}

/// Decodes numeric date/time representations from Excel, SQLite, Parquet, Avro, ORC, JSON, and CSV:
/// - Compact YYYYMMDD integers (e.g. 20261231)
/// - Excel serial dates (1900 Windows epoch w/ leap bug, or 1904 legacy Mac epoch) including fractional time
/// - SQLite Julian Day numbers (e.g. 2460310.5)
/// - Unix epoch seconds / milliseconds / microseconds / nanoseconds
pub fn parse_numeric_datetime(val: &str, excel_epoch: &str) -> Option<(NaiveDateTime, bool)> {
    let s = val.trim();
    if s.is_empty() {
        return None;
    }
    let num: f64 = s.parse().ok()?;
    if !num.is_finite() {
        return None;
    }
    let abs = num.abs();

    if s.len() == 8 && s.chars().all(|c| c.is_ascii_digit()) {
        if let Ok(d) = NaiveDate::parse_from_str(s, "%Y%m%d") {
            let y = d.format("%Y").to_string().parse::<i32>().unwrap_or(0);
            if (1800..=2200).contains(&y) {
                return Some((d.and_hms_opt(0, 0, 0)?, false));
            }
        }
    }

    if (1e17..=9.2e18).contains(&abs) {
        if let Ok(ns) = s.parse::<i64>() {
            let secs = ns.div_euclid(1_000_000_000);
            let nanos = ns.rem_euclid(1_000_000_000) as u32;
            let dt = chrono::DateTime::from_timestamp(secs, nanos)?.naive_utc();
            let has_time = dt.time() != chrono::NaiveTime::from_hms_opt(0, 0, 0)?;
            return Some((dt, has_time));
        }
        let secs = (num / 1e9).floor() as i64;
        let nanos = ((num / 1e9 - (num / 1e9).floor()).abs() * 1e9) as u32;
        let dt = chrono::DateTime::from_timestamp(secs, nanos.min(999_999_999))?.naive_utc();
        let has_time = dt.time() != chrono::NaiveTime::from_hms_opt(0, 0, 0)?;
        return Some((dt, has_time));
    }
    if (1e14..1e17).contains(&abs) {
        let dt = chrono::DateTime::from_timestamp_micros(num.round() as i64)?.naive_utc();
        let has_time = dt.time() != chrono::NaiveTime::from_hms_opt(0, 0, 0)?;
        return Some((dt, has_time));
    }
    if (1e11..1e14).contains(&abs) {
        let dt = chrono::DateTime::from_timestamp_millis(num.round() as i64)?.naive_utc();
        let has_time = dt.time() != chrono::NaiveTime::from_hms_opt(0, 0, 0)?;
        return Some((dt, has_time));
    }
    if (1e8..1e11).contains(&abs) {
        let dt = chrono::DateTime::from_timestamp(num.round() as i64, 0)?.naive_utc();
        let has_time = dt.time() != chrono::NaiveTime::from_hms_opt(0, 0, 0)?;
        return Some((dt, has_time));
    }

    if (2_299_160.0..=2_600_000.0).contains(&num) {
        let unix_secs = ((num - 2_440_587.5) * 86_400.0).round() as i64;
        let dt = chrono::DateTime::from_timestamp(unix_secs, 0)?.naive_utc();
        let has_time = dt.time() != chrono::NaiveTime::from_hms_opt(0, 0, 0)?;
        return Some((dt, has_time));
    }

    if (1.0..=109_574.0).contains(&num) {
        let whole_days = num.floor() as i64;
        let frac = num - whole_days as f64;
        let mut total_secs = (frac * 86_400.0).round() as i64;
        let mut extra_days = 0i64;
        if total_secs >= 86_400 {
            total_secs -= 86_400;
            extra_days = 1;
        }
        let day_count = whole_days + extra_days;
        let date = if excel_epoch == "1904" {
            NaiveDate::from_ymd_opt(1904, 1, 1)?.checked_add_signed(chrono::Duration::days(day_count))?
        } else {
            if day_count == 60 {
                return None;
            }
            let base = if day_count < 60 {
                NaiveDate::from_ymd_opt(1899, 12, 31)?
            } else {
                NaiveDate::from_ymd_opt(1899, 12, 30)?
            };
            base.checked_add_signed(chrono::Duration::days(day_count))?
        };
        let hh = (total_secs / 3600) as u32;
        let mm = ((total_secs % 3600) / 60) as u32;
        let ss = (total_secs % 60) as u32;
        let time = chrono::NaiveTime::from_hms_opt(hh, mm, ss)?;
        return Some((NaiveDateTime::new(date, time), total_secs > 0));
    }

    None
}

pub fn parse_flexible_date(val: &str, pref: &str) -> Result<NaiveDate, String> {
    parse_flexible_date_with_epoch(val, pref, "1900")
}

pub fn parse_flexible_date_with_epoch(val: &str, pref: &str, excel_epoch: &str) -> Result<NaiveDate, String> {
    let s = val.trim();
    if s.is_empty() {
        return Err("Date is empty".to_string());
    }
    if s.contains(':') {
        return Err("Date contains time-of-day component".to_string());
    }

    if let Some((dt, _)) = parse_numeric_datetime(s, excel_epoch) {
        return Ok(dt.date());
    }

    let formats = match pref {
        "MM/DD/YYYY" | "MM/DD/YY" => vec!["%m/%d/%Y", "%m/%d/%y", "%m-%d-%Y", "%Y-%m-%d", "%d/%m/%Y", "%d-%m-%Y", "%Y/%m/%d", "%d.%m.%Y", "%Y.%m.%d", "%d %b %Y", "%d %b %y", "%b %d, %Y", "%Y%m%d"],
        "DD/MM/YYYY" | "DD/MM/YY" | "DD.MM.YYYY" => vec!["%d/%m/%Y", "%d/%m/%y", "%d.%m.%Y", "%d-%m-%Y", "%Y-%m-%d", "%m/%d/%Y", "%m-%d-%Y", "%Y/%m/%d", "%Y.%m.%d", "%d %b %Y", "%d %b %y", "%b %d, %Y", "%Y%m%d"],
        "DD-MM-YYYY" => vec!["%d-%m-%Y", "%d/%m/%Y", "%d.%m.%Y", "%Y-%m-%d", "%m/%d/%Y", "%m-%d-%Y", "%Y/%m/%d", "%d %b %Y", "%d %b %y", "%b %d, %Y", "%Y%m%d"],
        "MM-DD-YYYY" => vec!["%m-%d-%Y", "%m/%d/%Y", "%Y-%m-%d", "%d-%m-%Y", "%d/%m/%Y", "%Y/%m/%d", "%d %b %Y", "%b %d, %Y", "%Y%m%d"],
        "YYYY/MM/DD" | "YYYY.MM.DD" => vec!["%Y/%m/%d", "%Y.%m.%d", "%Y-%m-%d", "%m/%d/%Y", "%d/%m/%Y", "%d-%m-%Y", "%d %b %Y", "%b %d, %Y", "%Y%m%d"],
        "DD MMM YYYY" | "DD MMM YY" | "MMM DD, YYYY" => vec!["%d %b %Y", "%d %b %y", "%d %B %Y", "%b %d, %Y", "%B %d, %Y", "%Y-%m-%d", "%m/%d/%Y", "%d/%m/%Y", "%d-%m-%Y", "%Y%m%d"],
        _ => vec!["%Y-%m-%d", "%Y/%m/%d", "%Y.%m.%d", "%m/%d/%Y", "%d/%m/%Y", "%d.%m.%Y", "%d-%m-%Y", "%m-%d-%Y", "%m/%d/%y", "%d/%m/%y", "%d %b %Y", "%d %b %y", "%b %d, %Y", "%B %d, %Y", "%Y%m%d"],
    };

    for fmt in formats {
        if let Ok(d) = NaiveDate::parse_from_str(s, fmt) {
            return Ok(d);
        }
    }
    Err(format!("Could not parse '{s}' as a valid calendar date (supports dates, Excel serials, YYYYMMDD, Julian days, Unix epochs)"))
}

pub fn validate_and_normalize_default(raw: &str, rule: &TypeCastRule) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(format!("Default value for {:?} cannot be empty", rule.target_type));
    }
    match rule.target_type {
        DataType::Int64 => {
            match trimmed.parse::<i64>() {
                Ok(n) => Ok(n.to_string()),
                Err(_) => Err(format!("'{trimmed}' is not a whole integer. Int64 requires a whole number (e.g. 0, -1, 42).")),
            }
        }
        DataType::Float64 | DataType::Decimal => {
            match trimmed.parse::<f64>() {
                Ok(n) => {
                    if !n.is_finite() {
                        Err(format!("'{trimmed}' is not a finite number."))
                    } else if rule.decimal_places > 0 {
                        Ok(format!("{n:.prec$}", prec = rule.decimal_places))
                    } else {
                        Ok(trimmed.to_string())
                    }
                }
                Err(_) => Err(format!("'{trimmed}' is not numeric. {:?} requires a whole number or decimal (e.g. 0, 10, 12.50).", rule.target_type)),
            }
        }
        DataType::Date => {
            let parsed = parse_flexible_date_with_epoch(trimmed, &rule.date_format, &rule.excel_date_epoch)?;
            Ok(format_date_with_custom(parsed, &rule.date_format, &rule.custom_date_format))
        }
        DataType::Timestamp => {
            if let Some((dt, _)) = parse_numeric_datetime(trimmed, &rule.excel_date_epoch) {
                Ok(format!("{}Z", dt.format("%Y-%m-%dT%H:%M:%S")))
            } else if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(trimmed) {
                Ok(dt.to_rfc3339())
            } else if let Ok(dt) = NaiveDateTime::parse_from_str(trimmed, "%Y-%m-%d %H:%M:%S") {
                Ok(format!("{}Z", dt.format("%Y-%m-%dT%H:%M:%S")))
            } else {
                Err(format!("'{trimmed}' is not a valid timestamp (e.g. 2026-01-15 00:00:00, ISO 8601, Excel serial, or Unix epoch)."))
            }
        }
        DataType::Boolean => {
            let low = trimmed.to_lowercase();
            let trues: Vec<String> = rule.true_tokens.split(',').map(|s| s.trim().to_lowercase()).collect();
            let falses: Vec<String> = rule.false_tokens.split(',').map(|s| s.trim().to_lowercase()).collect();
            if low == "true" || trues.contains(&low) {
                Ok("true".to_string())
            } else if low == "false" || falses.contains(&low) {
                Ok("false".to_string())
            } else {
                Err(format!("'{trimmed}' is not a valid boolean (use true/false or configured tokens: {} / {})", rule.true_tokens, rule.false_tokens))
            }
        }
        DataType::String => Ok(raw.to_string()),
    }
}

fn apply_value_map(val: &str, value_map: &str) -> String {
    if value_map.trim().is_empty() {
        return val.to_string();
    }
    for pair in value_map.split(',') {
        if let Some((from, to)) = pair.split_once('=') {
            if val.eq_ignore_ascii_case(from.trim()) {
                return to.trim().to_string();
            }
        }
    }
    val.to_string()
}

pub fn collapse_multi_spaces(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut prev_space = false;
    for ch in input.chars() {
        if ch == ' ' || ch == '\\t' || ch == '\\u{00A0}' {
            if !prev_space {
                out.push(' ');
                prev_space = true;
            }
        } else {
            out.push(ch);
            prev_space = false;
        }
    }
    out
}

pub fn apply_cast_to_cell(raw: &str, rule: &TypeCastRule) -> CastCellOutcome {
    let mut val = if rule.trim_whitespace { raw.trim().to_string() } else { raw.to_string() };
    if rule.collapse_whitespace {
        val = collapse_multi_spaces(&val);
    }
    val = apply_value_map(&val, &rule.value_map);

    let is_blank = val.trim().is_empty()
        || (rule.target_type != DataType::String
            && matches!(val.to_lowercase().as_str(), "null" | "n/a" | "na" | "none"));

    if is_blank {
        if rule.fill_blanks {
            match validate_and_normalize_default(&rule.default_value, rule) {
                Ok(norm) => {
                    return CastCellOutcome {
                        ok: true,
                        value: norm,
                        lossy: false,
                        blank_filled: true,
                        reason: String::new(),
                    };
                }
                Err(e) => {
                    return CastCellOutcome {
                        ok: false,
                        value: raw.to_string(),
                        lossy: false,
                        blank_filled: false,
                        reason: format!("Invalid blank default: {e}"),
                    };
                }
            }
        }
        if rule.target_type == DataType::String && val.trim().is_empty() {
            return CastCellOutcome {
                ok: true,
                value: String::new(),
                lossy: false,
                blank_filled: false,
                reason: String::new(),
            };
        }
        return CastCellOutcome {
            ok: false,
            value: String::new(),
            lossy: false,
            blank_filled: false,
            reason: "Null/empty token".to_string(),
        };
    }

    match rule.target_type {
        DataType::Int64 => {
            let mut s = val.clone();
            let mut neg = false;
            if rule.paren_as_negative && s.starts_with('(') && s.ends_with(')') {
                neg = true;
                s = s[1..s.len() - 1].to_string();
            }
            if rule.strip_currency_and_commas {
                s = s.replace(['$', '€', '£', '¥', ','], "");
            }
            match s.trim().parse::<f64>() {
                Ok(mut num) => {
                    if neg { num = -num.abs(); }
                    let lossy = num.fract().abs() > f64::EPSILON;
                    let int_val = match rule.rounding_mode {
                        RoundingMode::Round => num.round() as i64,
                        RoundingMode::Floor => num.floor() as i64,
                        RoundingMode::Ceil => num.ceil() as i64,
                        RoundingMode::Truncate => num.trunc() as i64,
                    };
                    CastCellOutcome { ok: true, value: int_val.to_string(), lossy, blank_filled: false, reason: String::new() }
                }
                Err(_) => CastCellOutcome { ok: false, value: val, lossy: false, blank_filled: false, reason: "Invalid integer".to_string() },
            }
        }
        DataType::Float64 | DataType::Decimal => {
            let mut s = val.clone();
            let mut neg = false;
            if rule.paren_as_negative && s.starts_with('(') && s.ends_with(')') {
                neg = true;
                s = s[1..s.len() - 1].to_string();
            }
            if rule.strip_currency_and_commas {
                s = s.replace(['$', '€', '£', '¥'], "");
                if rule.decimal_separator == "," {
                    s = s.replace('.', "").replace(',', ".");
                } else {
                    s = s.replace(',', "");
                }
            }
            match s.trim().parse::<f64>() {
                Ok(mut num) => {
                    if neg { num = -num.abs(); }
                    CastCellOutcome {
                        ok: true,
                        value: format!("{num:.prec$}", prec = rule.decimal_places),
                        lossy: false,
                        blank_filled: false,
                        reason: String::new(),
                    }
                }
                Err(_) => CastCellOutcome { ok: false, value: val, lossy: false, blank_filled: false, reason: "Invalid float".to_string() },
            }
        }
        DataType::Boolean => {
            let low = val.to_lowercase();
            let trues: Vec<String> = rule.true_tokens.split(',').map(|s| s.trim().to_lowercase()).collect();
            let falses: Vec<String> = rule.false_tokens.split(',').map(|s| s.trim().to_lowercase()).collect();
            if trues.contains(&low) {
                CastCellOutcome { ok: true, value: "true".to_string(), lossy: false, blank_filled: false, reason: String::new() }
            } else if falses.contains(&low) {
                CastCellOutcome { ok: true, value: "false".to_string(), lossy: false, blank_filled: false, reason: String::new() }
            } else {
                CastCellOutcome { ok: false, value: val, lossy: false, blank_filled: false, reason: "Unknown boolean token".to_string() }
            }
        }
        DataType::Date => {
            if let Some((dt, has_time)) = parse_numeric_datetime(&val, &rule.excel_date_epoch) {
                let out = format_date_with_custom(dt.date(), &rule.date_format, &rule.custom_date_format);
                return CastCellOutcome { ok: true, value: out, lossy: has_time, blank_filled: false, reason: String::new() };
            }
            if let Ok(d) = parse_flexible_date_with_epoch(&val, &rule.date_format, &rule.excel_date_epoch) {
                let out = format_date_with_custom(d, &rule.date_format, &rule.custom_date_format);
                return CastCellOutcome { ok: true, value: out, lossy: false, blank_filled: false, reason: String::new() };
            }
            if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(&val) {
                let out = format_date_with_custom(dt.date_naive(), &rule.date_format, &rule.custom_date_format);
                return CastCellOutcome { ok: true, value: out, lossy: true, blank_filled: false, reason: String::new() };
            }
            if let Ok(dt) = NaiveDateTime::parse_from_str(&val, "%Y-%m-%d %H:%M:%S") {
                let out = format_date_with_custom(dt.date(), &rule.date_format, &rule.custom_date_format);
                return CastCellOutcome { ok: true, value: out, lossy: true, blank_filled: false, reason: String::new() };
            }
            CastCellOutcome { ok: false, value: val, lossy: false, blank_filled: false, reason: "Unrecognized date format".to_string() }
        }
        DataType::Timestamp => {
            if let Some((dt, _)) = parse_numeric_datetime(&val, &rule.excel_date_epoch) {
                return CastCellOutcome { ok: true, value: format!("{}Z", dt.format("%Y-%m-%dT%H:%M:%S")), lossy: false, blank_filled: false, reason: String::new() };
            }
            if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(&val) {
                CastCellOutcome { ok: true, value: dt.to_rfc3339(), lossy: false, blank_filled: false, reason: String::new() }
            } else if let Ok(dt) = NaiveDateTime::parse_from_str(&val, "%Y-%m-%d %H:%M:%S") {
                CastCellOutcome { ok: true, value: format!("{}Z", dt.format("%Y-%m-%dT%H:%M:%S")), lossy: false, blank_filled: false, reason: String::new() }
            } else if let Ok(d) = parse_flexible_date_with_epoch(&val, &rule.date_format, &rule.excel_date_epoch) {
                CastCellOutcome { ok: true, value: format!("{}T00:00:00Z", d.format("%Y-%m-%d")), lossy: false, blank_filled: false, reason: String::new() }
            } else {
                CastCellOutcome { ok: false, value: val, lossy: false, blank_filled: false, reason: "Invalid timestamp".to_string() }
            }
        }
        DataType::String => {
            let mut out = val;
            if rule.pad_width > out.len() {
                out = format!("{:0>width$}", out, width = rule.pad_width);
            }
            if !rule.prefix.is_empty() || !rule.suffix.is_empty() {
                out = format!("{}{}{}", rule.prefix, out, rule.suffix);
            }
            CastCellOutcome { ok: true, value: out, lossy: false, blank_filled: false, reason: String::new() }
        }
    }
}

#[derive(Debug, Clone)]
pub struct RejectedRow {
    pub row_num: usize,
    pub reason: String,
    pub row: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct TransformOutput {
    pub clean_rows: Vec<Vec<String>>,
    pub rejected_rows: Vec<RejectedRow>,
    pub summary: CastSummary,
}

pub fn execute_transform(
    dataset: &LoadedDataset,
    cast_rules: &[TypeCastRule],
    strict_mode: bool,
    pk_columns: &[String],
    dedup_policy: DedupPolicy,
    force_allow_lossy: bool,
) -> TransformOutput {
    let mut unacknowledged_lossy_columns = Vec::new();
    for r in cast_rules {
        if r.enabled && lossy_warning(r.source_type, r.target_type).is_some() {
            let approved = force_allow_lossy || (r.allow_lossy && !r.lossy_reason.trim().is_empty());
            if !approved {
                unacknowledged_lossy_columns.push(r.column.clone());
            }
        }
    }

    let pk_idxs: Vec<usize> = pk_columns
        .iter()
        .filter_map(|c| dataset.headers.iter().position(|h| h == c))
        .collect();

    // Precompute duplicate keys when deduplicating
    let mut key_counts: HashMap<String, usize> = HashMap::new();
    let mut last_index: HashMap<String, usize> = HashMap::new();
    if dedup_policy != DedupPolicy::None && !pk_idxs.is_empty() {
        for (i, row) in dataset.rows.iter().enumerate() {
            let key = pk_idxs.iter().map(|c| row.get(*c).map(|s| s.trim()).unwrap_or("")).collect::<Vec<_>>().join("|");
            *key_counts.entry(key.clone()).or_insert(0) += 1;
            last_index.insert(key, i);
        }
    }
    let mut seen_keys: HashSet<String> = HashSet::new();

    let mut clean_rows = Vec::new();
    let mut rejected_rows = Vec::new();
    let mut coerced_nulls = 0usize;
    let mut defaulted_cells = 0usize;
    let mut deduped_rows = 0usize;
    let mut lossy_conversions = 0usize;
    let mut lossy_by_column: BTreeMap<String, usize> = BTreeMap::new();
    let mut column_errors: BTreeMap<String, usize> = BTreeMap::new();
    let mut aborted_at_row = None;
    let mut abort_reason = None;

    for r in cast_rules {
        if r.enabled && (r.fill_blanks || r.on_failure == OnCastFailure::DefaultValue) {
            if let Err(e) = validate_and_normalize_default(&r.default_value, r) {
                aborted_at_row = Some(1);
                abort_reason = Some(format!("Column '{}' has invalid default value: {e}", r.column));
                break;
            }
        }
    }

    for (r_idx, row) in dataset.rows.iter().enumerate() {
        if aborted_at_row.is_some() {
            break;
        }
        let row_num = r_idx + 2;

        if dedup_policy != DedupPolicy::None && !pk_idxs.is_empty() {
            let key = pk_idxs.iter().map(|c| row.get(*c).map(|s| s.trim()).unwrap_or("")).collect::<Vec<_>>().join("|");
            let count = *key_counts.get(&key).unwrap_or(&0);
            let skip_dup = match dedup_policy {
                DedupPolicy::KeepFirst => !seen_keys.insert(key),
                DedupPolicy::KeepLast => last_index.get(&key).copied().unwrap_or(r_idx) != r_idx,
                DedupPolicy::QuarantineAllDups => count > 1,
                DedupPolicy::None => false,
            };
            if skip_dup {
                deduped_rows += 1;
                rejected_rows.push(RejectedRow {
                    row_num,
                    reason: format!("Duplicate primary key ({dedup_policy:?})"),
                    row: row.clone(),
                });
                continue;
            }
        }

        let mut out_row = row.clone();
        let mut reject_reason: Option<String> = None;

        for (ci, rule) in cast_rules.iter().enumerate() {
            if !rule.enabled {
                continue;
            }
            let raw = row.get(ci).map(|s| s.as_str()).unwrap_or("");
            let res = apply_cast_to_cell(raw, rule);
            if res.ok {
                if res.blank_filled {
                    defaulted_cells += 1;
                }
                if res.lossy {
                    lossy_conversions += 1;
                    *lossy_by_column.entry(rule.column.clone()).or_insert(0) += 1;
                }
                if let Some(slot) = out_row.get_mut(ci) {
                    *slot = res.value;
                }
            } else {
                *column_errors.entry(rule.column.clone()).or_insert(0) += 1;
                if strict_mode || rule.on_failure == OnCastFailure::AbortRun {
                    aborted_at_row = Some(row_num);
                    abort_reason = Some(format!("Column '{}' failed cast: {}", rule.column, res.reason));
                    break;
                }
                match rule.on_failure {
                    OnCastFailure::CoerceNull => {
                        coerced_nulls += 1;
                        if let Some(slot) = out_row.get_mut(ci) { *slot = String::new(); }
                    }
                    OnCastFailure::DefaultValue => {
                        match validate_and_normalize_default(&rule.default_value, rule) {
                            Ok(norm) => {
                                defaulted_cells += 1;
                                if let Some(slot) = out_row.get_mut(ci) { *slot = norm; }
                            }
                            Err(e) => {
                                aborted_at_row = Some(row_num);
                                abort_reason = Some(format!("Column '{}' invalid default: {e}", rule.column));
                                break;
                            }
                        }
                    }
                    OnCastFailure::RejectRow => {
                        reject_reason = Some(format!("Column '{}': {}", rule.column, res.reason));
                    }
                    OnCastFailure::KeepRaw => {}
                    OnCastFailure::AbortRun => {}
                }
            }
        }

        if aborted_at_row.is_some() {
            break;
        }
        if let Some(reason) = reject_reason {
            rejected_rows.push(RejectedRow { row_num, reason, row: row.clone() });
        } else {
            clean_rows.push(out_row);
        }
    }

    let summary = CastSummary {
        total_rows: dataset.rows.len(),
        clean_rows: clean_rows.len(),
        rejected_rows: rejected_rows.len(),
        deduped_rows,
        coerced_nulls,
        defaulted_cells,
        lossy_conversions,
        lossy_by_column,
        unacknowledged_lossy_columns,
        column_errors,
        aborted_at_row,
        abort_reason,
    };

    TransformOutput {
        clean_rows,
        rejected_rows,
        summary,
    }
}

#[derive(Debug, Clone)]
pub struct CastProgressUpdate {
    pub running: bool,
    pub cancelled: bool,
    pub aborted: bool,
    pub stage: String,
    pub detail: String,
    pub percent: f32,
    pub rows_processed: usize,
    pub total_rows: usize,
    pub current_batch: usize,
    pub total_batches: usize,
    pub active_column: String,
    pub elapsed_ms: u64,
    pub eta_ms: Option<u64>,
    pub rows_per_sec: u64,
    pub clean_rows: usize,
    pub rejected_rows: usize,
    pub coerced_nulls: usize,
    pub defaulted_cells: usize,
    pub lossy_conversions: usize,
    pub deduped_rows: usize,
    pub is_memory_expensive: bool,
}

pub fn execute_transform_with_progress<F>(
    dataset: &LoadedDataset,
    cast_rules: &[TypeCastRule],
    strict_mode: bool,
    pk_columns: &[String],
    dedup_policy: DedupPolicy,
    force_allow_lossy: bool,
    max_ram_mb: usize,
    cancel_flag: &AtomicBool,
    mut on_progress: F,
) -> TransformOutput
where
    F: FnMut(CastProgressUpdate),
{
    let start = Instant::now();
    let total_rows = dataset.rows.len();
    let total_cols = dataset.headers.len().max(1);
    let total_cells = total_rows * total_cols;
    let has_dedup = dedup_policy != DedupPolicy::None && !pk_columns.is_empty();
    let is_memory_expensive = total_cells >= 25_000
        || total_rows >= 3_000
        || dataset.file_size_bytes >= 2 * 1024 * 1024
        || cast_rules
            .iter()
            .any(|r| r.enabled && (r.collapse_whitespace || !r.value_map.trim().is_empty()));

    let target_chunks = if is_memory_expensive { 24 } else { 8 };
    let ram_cap = ((max_ram_mb.max(256) * 1024) / (total_cols * 4)).clamp(250, 2500);
    let batch_size = if total_rows == 0 {
        1
    } else {
        (total_rows.div_ceil(target_chunks)).clamp(25, ram_cap)
    };
    let total_batches = total_rows.div_ceil(batch_size).max(1);

    let mut unacknowledged_lossy_columns = Vec::new();
    for r in cast_rules {
        if r.enabled && lossy_warning(r.source_type, r.target_type).is_some() {
            let approved = force_allow_lossy || (r.allow_lossy && !r.lossy_reason.trim().is_empty());
            if !approved {
                unacknowledged_lossy_columns.push(r.column.clone());
            }
        }
    }

    let pk_idxs: Vec<usize> = pk_columns
        .iter()
        .filter_map(|c| dataset.headers.iter().position(|h| h == c))
        .collect();

    on_progress(CastProgressUpdate {
        running: true,
        cancelled: false,
        aborted: false,
        stage: if has_dedup {
            "Stage 1/3 - Preparing Rule Index & PK Lookup".to_string()
        } else {
            "Stage 1/2 - Preparing Rule Index".to_string()
        },
        detail: format!(
            "Indexing {} active rule(s) across {} rows ({} cells) in batches of {} rows...",
            cast_rules.iter().filter(|r| r.enabled).count(),
            total_rows,
            total_cells,
            batch_size
        ),
        percent: 0.03,
        rows_processed: 0,
        total_rows,
        current_batch: 0,
        total_batches,
        active_column: dataset.headers.first().cloned().unwrap_or_default(),
        elapsed_ms: start.elapsed().as_millis().max(1) as u64,
        eta_ms: None,
        rows_per_sec: 0,
        clean_rows: 0,
        rejected_rows: 0,
        coerced_nulls: 0,
        defaulted_cells: 0,
        lossy_conversions: 0,
        deduped_rows: 0,
        is_memory_expensive,
    });

    let mut key_counts: HashMap<String, usize> = HashMap::new();
    let mut last_index: HashMap<String, usize> = HashMap::new();
    if has_dedup && !pk_idxs.is_empty() {
        for (i, row) in dataset.rows.iter().enumerate() {
            let key = pk_idxs
                .iter()
                .map(|c| row.get(*c).map(|s| s.trim()).unwrap_or(""))
                .collect::<Vec<_>>()
                .join("|");
            *key_counts.entry(key.clone()).or_insert(0) += 1;
            last_index.insert(key, i);
        }
    }
    let mut seen_keys: HashSet<String> = HashSet::new();

    let mut clean_rows = Vec::new();
    let mut rejected_rows = Vec::new();
    let mut coerced_nulls = 0usize;
    let mut defaulted_cells = 0usize;
    let mut deduped_rows = 0usize;
    let mut lossy_conversions = 0usize;
    let mut lossy_by_column: BTreeMap<String, usize> = BTreeMap::new();
    let mut column_errors: BTreeMap<String, usize> = BTreeMap::new();
    let mut aborted_at_row = None;
    let mut abort_reason = None;
    let mut was_cancelled = false;

    for r in cast_rules {
        if r.enabled && (r.fill_blanks || r.on_failure == OnCastFailure::DefaultValue) {
            if let Err(e) = validate_and_normalize_default(&r.default_value, r) {
                aborted_at_row = Some(1);
                abort_reason = Some(format!("Column '{}' has invalid default value: {e}", r.column));
                break;
            }
        }
    }

    for batch_idx in 0..total_batches {
        if aborted_at_row.is_some() {
            break;
        }
        if cancel_flag.load(Ordering::Relaxed) {
            was_cancelled = true;
            let processed = (batch_idx * batch_size).min(total_rows);
            let elapsed_ms = start.elapsed().as_millis().max(1) as u64;
            on_progress(CastProgressUpdate {
                running: false,
                cancelled: true,
                aborted: false,
                stage: "Cancelled by Operator".to_string(),
                detail: format!("Stopped at Batch {}/{} (row {} of {}).", batch_idx + 1, total_batches, processed, total_rows),
                percent: if total_rows > 0 { processed as f32 / total_rows as f32 } else { 0.0 },
                rows_processed: processed,
                total_rows,
                current_batch: batch_idx + 1,
                total_batches,
                active_column: "-".to_string(),
                elapsed_ms,
                eta_ms: Some(0),
                rows_per_sec: (processed as u64 * 1000) / elapsed_ms.max(1),
                clean_rows: clean_rows.len(),
                rejected_rows: rejected_rows.len(),
                coerced_nulls,
                defaulted_cells,
                lossy_conversions,
                deduped_rows,
                is_memory_expensive,
            });
            break;
        }

        let b_start = batch_idx * batch_size;
        let b_end = ((batch_idx + 1) * batch_size).min(total_rows);
        let mut last_col = dataset.headers.first().cloned().unwrap_or_default();

        for r_idx in b_start..b_end {
            let row = &dataset.rows[r_idx];
            let row_num = r_idx + 2;

            if has_dedup && !pk_idxs.is_empty() {
                let key = pk_idxs
                    .iter()
                    .map(|c| row.get(*c).map(|s| s.trim()).unwrap_or(""))
                    .collect::<Vec<_>>()
                    .join("|");
                let count = *key_counts.get(&key).unwrap_or(&0);
                let skip_dup = match dedup_policy {
                    DedupPolicy::KeepFirst => !seen_keys.insert(key),
                    DedupPolicy::KeepLast => last_index.get(&key).copied().unwrap_or(r_idx) != r_idx,
                    DedupPolicy::QuarantineAllDups => count > 1,
                    DedupPolicy::None => false,
                };
                if skip_dup {
                    deduped_rows += 1;
                    rejected_rows.push(RejectedRow {
                        row_num,
                        reason: format!("Duplicate primary key ({dedup_policy:?})"),
                        row: row.clone(),
                    });
                    continue;
                }
            }

            let mut out_row = row.clone();
            let mut reject_reason: Option<String> = None;

            for (ci, rule) in cast_rules.iter().enumerate() {
                if !rule.enabled {
                    continue;
                }
                last_col = rule.column.clone();
                let raw = row.get(ci).map(|s| s.as_str()).unwrap_or("");
                let res = apply_cast_to_cell(raw, rule);
                if res.ok {
                    if res.blank_filled {
                        defaulted_cells += 1;
                    }
                    if res.lossy {
                        lossy_conversions += 1;
                        *lossy_by_column.entry(rule.column.clone()).or_insert(0) += 1;
                    }
                    if let Some(slot) = out_row.get_mut(ci) {
                        *slot = res.value;
                    }
                } else {
                    *column_errors.entry(rule.column.clone()).or_insert(0) += 1;
                    if strict_mode || rule.on_failure == OnCastFailure::AbortRun {
                        aborted_at_row = Some(row_num);
                        abort_reason = Some(format!("Column '{}' failed cast: {}", rule.column, res.reason));
                        break;
                    }
                    match rule.on_failure {
                        OnCastFailure::CoerceNull => {
                            coerced_nulls += 1;
                            if let Some(slot) = out_row.get_mut(ci) { *slot = String::new(); }
                        }
                        OnCastFailure::DefaultValue => {
                            match validate_and_normalize_default(&rule.default_value, rule) {
                                Ok(norm) => {
                                    defaulted_cells += 1;
                                    if let Some(slot) = out_row.get_mut(ci) { *slot = norm; }
                                }
                                Err(e) => {
                                    aborted_at_row = Some(row_num);
                                    abort_reason = Some(format!("Column '{}' invalid default: {e}", rule.column));
                                    break;
                                }
                            }
                        }
                        OnCastFailure::RejectRow => {
                            reject_reason = Some(format!("Column '{}': {}", rule.column, res.reason));
                        }
                        OnCastFailure::KeepRaw | OnCastFailure::AbortRun => {}
                    }
                }
            }

            if aborted_at_row.is_some() {
                break;
            }
            if let Some(reason) = reject_reason {
                rejected_rows.push(RejectedRow { row_num, reason, row: row.clone() });
            } else {
                clean_rows.push(out_row);
            }
        }

        let processed = if let Some(ab_row) = aborted_at_row {
            ab_row.saturating_sub(2)
        } else {
            b_end
        };
        let elapsed_ms = start.elapsed().as_millis().max(1) as u64;
        let rows_per_sec = (processed as u64 * 1000) / elapsed_ms.max(1);
        let eta_ms = if processed > 0 && processed < total_rows && aborted_at_row.is_none() {
            let remaining_rows = (total_rows - processed) as u64;
            Some((remaining_rows * elapsed_ms) / (processed as u64).max(1))
        } else {
            Some(0)
        };
        let frac = if total_rows > 0 {
            (0.05 + (processed as f32 / total_rows as f32) * 0.93).min(0.98)
        } else {
            0.98
        };

        if aborted_at_row.is_some() {
            on_progress(CastProgressUpdate {
                running: false,
                cancelled: false,
                aborted: true,
                stage: format!("Aborted at Row {}", aborted_at_row.unwrap_or(0)),
                detail: abort_reason.clone().unwrap_or_default(),
                percent: frac,
                rows_processed: processed,
                total_rows,
                current_batch: batch_idx + 1,
                total_batches,
                active_column: last_col,
                elapsed_ms,
                eta_ms: Some(0),
                rows_per_sec,
                clean_rows: clean_rows.len(),
                rejected_rows: rejected_rows.len(),
                coerced_nulls,
                defaulted_cells,
                lossy_conversions,
                deduped_rows,
                is_memory_expensive,
            });
            break;
        }

        on_progress(CastProgressUpdate {
            running: true,
            cancelled: false,
            aborted: false,
            stage: if has_dedup {
                "Stage 2/3 - Casting, Whitespace & Deduplication".to_string()
            } else {
                "Stage 2/2 - Casting & Whitespace Normalization".to_string()
            },
            detail: format!(
                "Batch {}/{} · Rows {}..{} of {} (Column focus: {})",
                batch_idx + 1,
                total_batches,
                b_start + 1,
                b_end,
                total_rows,
                last_col
            ),
            percent: frac,
            rows_processed: processed,
            total_rows,
            current_batch: batch_idx + 1,
            total_batches,
            active_column: last_col,
            elapsed_ms,
            eta_ms,
            rows_per_sec,
            clean_rows: clean_rows.len(),
            rejected_rows: rejected_rows.len(),
            coerced_nulls,
            defaulted_cells,
            lossy_conversions,
            deduped_rows,
            is_memory_expensive,
        });
    }

    if !was_cancelled && aborted_at_row.is_none() {
        let elapsed_ms = start.elapsed().as_millis().max(1) as u64;
        let rows_per_sec = (total_rows as u64 * 1000) / elapsed_ms.max(1);
        on_progress(CastProgressUpdate {
            running: false,
            cancelled: false,
            aborted: false,
            stage: "Completed - Schema & Casting Applied".to_string(),
            detail: format!(
                "Processed {} rows ({} cells) across {} batch(es). Clean: {} · Rejected: {}.",
                total_rows,
                total_cells,
                total_batches,
                clean_rows.len(),
                rejected_rows.len()
            ),
            percent: 1.0,
            rows_processed: total_rows,
            total_rows,
            current_batch: total_batches,
            total_batches,
            active_column: "All columns complete".to_string(),
            elapsed_ms,
            eta_ms: Some(0),
            rows_per_sec,
            clean_rows: clean_rows.len(),
            rejected_rows: rejected_rows.len(),
            coerced_nulls,
            defaulted_cells,
            lossy_conversions,
            deduped_rows,
            is_memory_expensive,
        });
    }

    let summary = CastSummary {
        total_rows,
        clean_rows: clean_rows.len(),
        rejected_rows: rejected_rows.len(),
        deduped_rows,
        coerced_nulls,
        defaulted_cells,
        lossy_conversions,
        lossy_by_column,
        unacknowledged_lossy_columns,
        column_errors,
        aborted_at_row,
        abort_reason,
    };

    TransformOutput {
        clean_rows,
        rejected_rows,
        summary,
    }
}
`,
  };
}

export function getEngineCrateFiles(): Record<string, string> {
  return {
    'crates/cleanquery-engine/Cargo.toml': `[package]
name = "cleanquery-engine"
version.workspace = true
edition.workspace = true
license.workspace = true

[features]
default = ["all-formats"]
all-formats = ["parquet-io", "excel-io", "avro-io", "arrow-io", "orc-io", "sqlite-io"]
parquet-io = ["cleanquery-formats/parquet-io"]
excel-io = ["cleanquery-formats/excel-io"]
avro-io = ["cleanquery-formats/avro-io"]
arrow-io = ["cleanquery-formats/arrow-io"]
orc-io = ["cleanquery-formats/orc-io"]
sqlite-io = ["cleanquery-formats/sqlite-io"]

[dependencies]
chrono.workspace = true
cleanquery-audit = { path = "../cleanquery-audit" }
cleanquery-config = { path = "../cleanquery-config" }
cleanquery-core = { path = "../cleanquery-core" }
cleanquery-formats = { path = "../cleanquery-formats" }
cleanquery-rules = { path = "../cleanquery-rules" }
csv.workspace = true
hex.workspace = true
serde.workspace = true
serde_json.workspace = true
sha2.workspace = true
`,
    'crates/cleanquery-engine/src/lib.rs': `use chrono::Utc;
use cleanquery_audit::{AuditSink, FormAudit};
use cleanquery_config::RuntimeConfig;
use cleanquery_core::{
    CastSummary, CleanQueryError, DedupPolicy, ErrorCode, RuleTemplate, TypeCastRule,
};
use cleanquery_formats::{load_dataset, LoadedDataset};
use cleanquery_rules::{
    execute_transform_with_progress, run_custom_rules, run_pk_check, PkCheckResult,
    RuleCheckResult, TransformOutput,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Instant;

#[derive(Debug, Clone)]
pub struct ExportProgressUpdate {
    pub running: bool,
    pub cancelled: bool,
    pub failed: bool,
    pub stage: String,
    pub detail: String,
    pub percent: f32,
    pub rows_written: usize,
    pub total_rows: usize,
    pub bytes_written: u64,
    pub elapsed_ms: u64,
    pub eta_ms: Option<u64>,
    pub rows_per_sec: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExportArtifacts {
    pub cleaned_file: PathBuf,
    pub cleaned_sha256: String,
    pub quarantine_file: Option<PathBuf>,
    pub manifest_file: Option<PathBuf>,
    pub report_md: PathBuf,
    pub audit_bundle: PathBuf,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PipelineResult {
    pub dataset_name: String,
    pub source_sha256: String,
    pub total_rows: usize,
    pub total_columns: usize,
    pub pk_result: Option<PkCheckResult>,
    pub rule_results: Vec<RuleCheckResult>,
    pub cast_summary: CastSummary,
    pub artifacts: ExportArtifacts,
}

pub fn load_template(path: &Path) -> Result<RuleTemplate, CleanQueryError> {
    let text = fs::read_to_string(path).map_err(|source| CleanQueryError::Io {
        context: format!("reading template {}", path.display()),
        source,
    })?;
    serde_json::from_str(&text).map_err(|e| {
        CleanQueryError::domain(
            ErrorCode::TemplateInvalid,
            "RuleTemplates",
            format!("Invalid template JSON at {}: {e}", path.display()),
            false,
        )
    })
}

pub fn save_template(path: &Path, tpl: &RuleTemplate) -> Result<(), CleanQueryError> {
    let json = serde_json::to_string_pretty(tpl).map_err(|e| {
        CleanQueryError::domain(
            ErrorCode::TemplateInvalid,
            "RuleTemplates",
            format!("Failed to serialize template: {e}"),
            false,
        )
    })?;
    let _ = atomic_write_bytes(path, json.as_bytes())?;
    Ok(())
}

/// Writes bytes to a sibling .tmp file, calls fsync, computes SHA-256, and atomically renames into place.
pub fn atomic_write_bytes(dest: &Path, data: &[u8]) -> Result<String, CleanQueryError> {
    if let Some(parent) = dest.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent).map_err(|source| CleanQueryError::Io {
                context: format!("creating dir {}", parent.display()),
                source,
            })?;
        }
    }
    let tmp = dest.with_extension(format!(
        "{}.tmp",
        dest.extension().and_then(|e| e.to_str()).unwrap_or("out")
    ));
    {
        let mut f = File::create(&tmp).map_err(|source| CleanQueryError::Io {
            context: format!("creating temp file {}", tmp.display()),
            source,
        })?;
        f.write_all(data).map_err(|source| CleanQueryError::Io {
            context: format!("writing temp file {}", tmp.display()),
            source,
        })?;
        f.sync_all().map_err(|source| CleanQueryError::Io {
            context: format!("syncing temp file {}", tmp.display()),
            source,
        })?;
    }
    let mut hasher = Sha256::new();
    hasher.update(data);
    let digest = hex::encode(hasher.finalize());
    fs::rename(&tmp, dest).map_err(|source| CleanQueryError::Io {
        context: format!("renaming {} -> {}", tmp.display(), dest.display()),
        source,
    })?;
    Ok(digest)
}

pub fn serialize_csv(headers: &[String], rows: &[Vec<String>]) -> Result<Vec<u8>, CleanQueryError> {
    let mut wtr = csv::Writer::from_writer(Vec::new());
    wtr.write_record(headers).map_err(|e| {
        CleanQueryError::domain(ErrorCode::ExportWriteFailed, "Export", format!("CSV header error: {e}"), false)
    })?;
    for row in rows {
        wtr.write_record(row).map_err(|e| {
            CleanQueryError::domain(ErrorCode::ExportWriteFailed, "Export", format!("CSV row error: {e}"), false)
        })?;
    }
    wtr.into_inner().map_err(|e| {
        CleanQueryError::domain(ErrorCode::ExportWriteFailed, "Export", format!("CSV flush error: {e}"), false)
    })
}

pub fn serialize_jsonl(headers: &[String], rows: &[Vec<String>]) -> Vec<u8> {
    let mut out = String::new();
    for row in rows {
        let mut map = serde_json::Map::new();
        for (i, h) in headers.iter().enumerate() {
            map.insert(h.clone(), serde_json::Value::String(row.get(i).cloned().unwrap_or_default()));
        }
        out.push_str(&serde_json::to_string(&map).unwrap_or_default());
        out.push('\\n');
    }
    out.into_bytes()
}

pub fn build_default_cast_rules(ds: &LoadedDataset) -> Vec<TypeCastRule> {
    ds.profiles
        .iter()
        .map(|p| TypeCastRule::default_for(p.name.clone(), p.inferred_type))
        .collect()
}

/// Exports an already-loaded dataset (reusing cached_transform if provided) using streaming
/// 1 MB buffered disk writers and incremental SHA-256 without duplicating dataset memory.
pub fn export_loaded_dataset_streaming<F>(
    ds: &LoadedDataset,
    cfg: &RuntimeConfig,
    audit_sink: Arc<dyn AuditSink>,
    template: Option<&RuleTemplate>,
    cached_transform: Option<&TransformOutput>,
    pk_result: Option<PkCheckResult>,
    rule_results: Vec<RuleCheckResult>,
    out_dir: &Path,
    output_format: &str,
    force_allow_lossy: bool,
    cancel_flag: &AtomicBool,
    mut on_progress: F,
) -> Result<PipelineResult, CleanQueryError>
where
    F: FnMut(ExportProgressUpdate),
{
    let start = Instant::now();
    let log = FormAudit::new(audit_sink.clone(), "CleanQueryEngine");

    let default_rules = build_default_cast_rules(ds);
    let cast_rules: Vec<TypeCastRule> = if let Some(tpl) = template {
        default_rules
            .into_iter()
            .map(|cur| match tpl.cast_rules.iter().find(|r| r.column == cur.column) {
                Some(m) => {
                    let mut merged = m.clone();
                    merged.source_type = cur.source_type;
                    merged
                }
                None => cur,
            })
            .collect()
    } else {
        default_rules
    };

    let pk_cols: Vec<String> = template
        .map(|t| t.pk_columns.clone())
        .unwrap_or_else(|| ds.headers.iter().take(1).cloned().collect());
    let dedup_policy = template.map(|t| t.dedup_policy).unwrap_or(DedupPolicy::None);
    let custom_rules = template.map(|t| t.custom_rules.clone()).unwrap_or_default();

    let owned_transform;
    let transform: &TransformOutput = if let Some(cached) = cached_transform {
        on_progress(ExportProgressUpdate {
            running: true,
            cancelled: false,
            failed: false,
            stage: "Stage 1/3 - Reusing Cached Schema & Cast Result".to_string(),
            detail: format!("Skipping redundant transform — {} clean rows ready.", cached.summary.clean_rows),
            percent: 0.10,
            rows_written: 0,
            total_rows: cached.clean_rows.len(),
            bytes_written: 0,
            elapsed_ms: start.elapsed().as_millis().max(1) as u64,
            eta_ms: None,
            rows_per_sec: 0,
        });
        cached
    } else {
        on_progress(ExportProgressUpdate {
            running: true,
            cancelled: false,
            failed: false,
            stage: "Stage 1/3 - Applying Schema & Type Cast Rules".to_string(),
            detail: format!("Preparing {} rows before streaming export...", ds.total_rows),
            percent: 0.04,
            rows_written: 0,
            total_rows: ds.total_rows,
            bytes_written: 0,
            elapsed_ms: start.elapsed().as_millis().max(1) as u64,
            eta_ms: None,
            rows_per_sec: 0,
        });
        owned_transform = execute_transform_with_progress(
            ds,
            &cast_rules,
            cfg.strict_mode,
            &pk_cols,
            dedup_policy,
            force_allow_lossy,
            cfg.max_ram_mb as usize,
            cancel_flag,
            |u| {
                on_progress(ExportProgressUpdate {
                    running: true,
                    cancelled: u.cancelled,
                    failed: u.aborted,
                    stage: format!("Stage 1/3 - {}", u.stage),
                    detail: u.detail,
                    percent: (u.percent * 0.35).min(0.35),
                    rows_written: u.rows_processed,
                    total_rows: u.total_rows,
                    bytes_written: 0,
                    elapsed_ms: start.elapsed().as_millis().max(1) as u64,
                    eta_ms: u.eta_ms,
                    rows_per_sec: u.rows_per_sec,
                });
            },
        );
        if cancel_flag.load(Ordering::Relaxed) {
            return Err(CleanQueryError::domain(
                ErrorCode::ExportWriteFailed,
                "ExportCleaned",
                "Export cancelled by operator.".to_string(),
                false,
            ));
        }
        &owned_transform
    };

    if !transform.summary.unacknowledged_lossy_columns.is_empty() {
        let cols = transform.summary.unacknowledged_lossy_columns.join(", ");
        log.error(ErrorCode::CastLossyUnapproved, format!("Blocked export: unapproved lossy columns [{cols}]."));
        return Err(CleanQueryError::domain(
            ErrorCode::CastLossyUnapproved,
            "ExportCleaned",
            format!("Unapproved lossy cast columns: {cols}. Approve in template with a reason or pass --allow-lossy."),
            true,
        ));
    }

    let pk_res = pk_result.or_else(|| {
        if !pk_cols.is_empty() && !ds.rows.is_empty() {
            Some(run_pk_check(ds, &pk_cols))
        } else {
            None
        }
    });
    let rule_res = if rule_results.is_empty() && !custom_rules.is_empty() {
        run_custom_rules(ds, &custom_rules)
    } else {
        rule_results
    };

    let stem = Path::new(&ds.file_name)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("output");
    let raw_fmt = output_format.trim().to_ascii_lowercase();
    let fmt = match raw_fmt.as_str() {
        "json" => "json",
        "jsonl" | "ndjson" => "jsonl",
        "xml" => "xml",
        "fwf" | "fixed_width" | "dat" => "fwf",
        "parquet" | "pq" => "parquet",
        "xlsx" | "excel" => "xlsx",
        "avro" => "avro",
        "orc" => "orc",
        "arrow" | "feather" | "ipc" => "feather",
        "gz" | "gzip" | "csv.gz" => "csv.gz",
        "zst" | "zstd" | "csv.zst" => "csv.zst",
        "sqlite" | "db" => "sqlite",
        "delta" => "delta",
        "iceberg" => "iceberg",
        _ => "csv",
    };

    fs::create_dir_all(out_dir).map_err(|source| CleanQueryError::Io {
        context: format!("creating output dir {}", out_dir.display()),
        source,
    })?;

    let total_clean = transform.clean_rows.len();
    let output_headers: Vec<String> = ds
        .headers
        .iter()
        .map(|h| {
            cast_rules
                .iter()
                .find(|r| &r.column == h)
                .map(|r| r.rename_to.trim())
                .filter(|s| !s.is_empty())
                .map(|s| s.to_string())
                .unwrap_or_else(|| h.clone())
        })
        .collect();
    let mut last_bytes_written = 0u64;
    let stream_start = Instant::now();

    let (cleaned_file, cleaned_sha256) = match fmt {
        "csv" | "json" | "jsonl" | "xml" | "fwf" | "csv.gz" | "csv.zst" => {
            let dest = out_dir.join(format!("{stem}_cleaned.{fmt}"));
            let (sha, bytes_w) = cleanquery_formats::writers::stream_write_text_like_file(
                &dest,
                fmt,
                &output_headers,
                &transform.clean_rows,
                cancel_flag,
                |written, bytes_so_far| {
                    last_bytes_written = bytes_so_far;
                    let el = start.elapsed().as_millis().max(1) as u64;
                    let st_el = stream_start.elapsed().as_millis().max(1) as u64;
                    let rps = (written as u64 * 1000) / st_el.max(1);
                    let eta = if written > 0 && written < total_clean {
                        Some(((total_clean - written) as u64 * st_el) / (written as u64).max(1))
                    } else {
                        Some(0)
                    };
                    let frac = 0.35 + (written as f32 / total_clean.max(1) as f32) * 0.55;
                    on_progress(ExportProgressUpdate {
                        running: true,
                        cancelled: false,
                        failed: false,
                        stage: format!("Stage 2/3 - Streaming {fmt} to Disk + SHA-256"),
                        detail: format!("Writing {written}/{total_clean} clean rows ({:.1} MB flushed to .tmp)...", bytes_so_far as f64 / (1024.0 * 1024.0)),
                        percent: frac.min(0.90),
                        rows_written: written,
                        total_rows: total_clean,
                        bytes_written: bytes_so_far,
                        elapsed_ms: el,
                        eta_ms: eta,
                        rows_per_sec: rps,
                    });
                },
            )?;
            last_bytes_written = bytes_w;
            (dest, sha)
        }
        "parquet" => {
            #[cfg(feature = "parquet-io")]
            {
                let dest = out_dir.join(format!("{stem}_cleaned.parquet"));
                let (sha, bytes_w) = cleanquery_formats::writers::stream_write_parquet_file(
                    &dest,
                    &output_headers,
                    &transform.clean_rows,
                    cancel_flag,
                    |written, bytes_so_far| {
                        let el = start.elapsed().as_millis().max(1) as u64;
                        let st_el = stream_start.elapsed().as_millis().max(1) as u64;
                        let rps = (written as u64 * 1000) / st_el.max(1);
                        let frac = 0.35 + (written as f32 / total_clean.max(1) as f32) * 0.55;
                        on_progress(ExportProgressUpdate {
                            running: true,
                            cancelled: false,
                            failed: false,
                            stage: "Stage 2/3 - Streaming Parquet Row Groups + SHA-256".to_string(),
                            detail: format!("Wrote {written}/{total_clean} rows into Parquet row groups..."),
                            percent: frac.min(0.90),
                            rows_written: written,
                            total_rows: total_clean,
                            bytes_written: bytes_so_far,
                            elapsed_ms: el,
                            eta_ms: None,
                            rows_per_sec: rps,
                        });
                    },
                )?;
                last_bytes_written = bytes_w;
                (dest, sha)
            }
            #[cfg(not(feature = "parquet-io"))]
            {
                return Err(CleanQueryError::domain(ErrorCode::ExportWriteFailed, "Export", "Rebuild with --features parquet-io to export Parquet files.".to_string(), false));
            }
        }
        "feather" => {
            #[cfg(feature = "arrow-io")]
            {
                let dest = out_dir.join(format!("{stem}_cleaned.feather"));
                let (sha, bytes_w) = cleanquery_formats::writers::stream_write_arrow_ipc_file(
                    &dest,
                    &output_headers,
                    &transform.clean_rows,
                    cancel_flag,
                    |written, bytes_so_far| {
                        let el = start.elapsed().as_millis().max(1) as u64;
                        let st_el = stream_start.elapsed().as_millis().max(1) as u64;
                        let rps = (written as u64 * 1000) / st_el.max(1);
                        let frac = 0.35 + (written as f32 / total_clean.max(1) as f32) * 0.55;
                        on_progress(ExportProgressUpdate {
                            running: true,
                            cancelled: false,
                            failed: false,
                            stage: "Stage 2/3 - Streaming Arrow IPC + SHA-256".to_string(),
                            detail: format!("Wrote {written}/{total_clean} rows into Arrow IPC batches..."),
                            percent: frac.min(0.90),
                            rows_written: written,
                            total_rows: total_clean,
                            bytes_written: bytes_so_far,
                            elapsed_ms: el,
                            eta_ms: None,
                            rows_per_sec: rps,
                        });
                    },
                )?;
                last_bytes_written = bytes_w;
                (dest, sha)
            }
            #[cfg(not(feature = "arrow-io"))]
            {
                return Err(CleanQueryError::domain(ErrorCode::ExportWriteFailed, "Export", "Rebuild with --features arrow-io to export Arrow / Feather files.".to_string(), false));
            }
        }
        "delta" => {
            #[cfg(feature = "parquet-io")]
            {
                let table_dir = out_dir.join(format!("{stem}_cleaned_delta"));
                let (log_file, sha, bytes_w) = cleanquery_formats::writers::stream_write_delta_table(
                    &table_dir,
                    &output_headers,
                    &transform.clean_rows,
                    cancel_flag,
                    |written, bytes_so_far| {
                        let el = start.elapsed().as_millis().max(1) as u64;
                        let st_el = stream_start.elapsed().as_millis().max(1) as u64;
                        let rps = (written as u64 * 1000) / st_el.max(1);
                        let eta = if written > 0 && written < total_clean {
                            Some(((total_clean - written) as u64 * st_el) / (written as u64).max(1))
                        } else {
                            Some(0)
                        };
                        let frac = 0.35 + (written as f32 / total_clean.max(1) as f32) * 0.55;
                        on_progress(ExportProgressUpdate {
                            running: true,
                            cancelled: false,
                            failed: false,
                            stage: "Stage 2/3 - Streaming Delta Lake Parquet + SHA-256".to_string(),
                            detail: format!("Wrote {written}/{total_clean} clean rows ({:.1} MB flushed)...", bytes_so_far as f64 / (1024.0 * 1024.0)),
                            percent: frac.min(0.90),
                            rows_written: written,
                            total_rows: total_clean,
                            bytes_written: bytes_so_far,
                            elapsed_ms: el,
                            eta_ms: eta,
                            rows_per_sec: rps,
                        });
                    },
                )?;
                last_bytes_written = bytes_w;
                (log_file, sha)
            }
            #[cfg(not(feature = "parquet-io"))]
            {
                return Err(CleanQueryError::domain(ErrorCode::ExportWriteFailed, "Export", "Rebuild with --features parquet-io to export Delta Lake tables.".to_string(), false));
            }
        }
        "iceberg" => {
            #[cfg(feature = "parquet-io")]
            {
                let table_dir = out_dir.join(format!("{stem}_cleaned_iceberg"));
                let (meta_file, sha, bytes_w) = cleanquery_formats::writers::stream_write_iceberg_table(
                    &table_dir,
                    &output_headers,
                    &transform.clean_rows,
                    cancel_flag,
                    |written, bytes_so_far| {
                        let el = start.elapsed().as_millis().max(1) as u64;
                        let st_el = stream_start.elapsed().as_millis().max(1) as u64;
                        let rps = (written as u64 * 1000) / st_el.max(1);
                        let eta = if written > 0 && written < total_clean {
                            Some(((total_clean - written) as u64 * st_el) / (written as u64).max(1))
                        } else {
                            Some(0)
                        };
                        let frac = 0.35 + (written as f32 / total_clean.max(1) as f32) * 0.55;
                        on_progress(ExportProgressUpdate {
                            running: true,
                            cancelled: false,
                            failed: false,
                            stage: "Stage 2/3 - Streaming Apache Iceberg Parquet + SHA-256".to_string(),
                            detail: format!("Wrote {written}/{total_clean} clean rows ({:.1} MB flushed)...", bytes_so_far as f64 / (1024.0 * 1024.0)),
                            percent: frac.min(0.90),
                            rows_written: written,
                            total_rows: total_clean,
                            bytes_written: bytes_so_far,
                            elapsed_ms: el,
                            eta_ms: eta,
                            rows_per_sec: rps,
                        });
                    },
                )?;
                last_bytes_written = bytes_w;
                (meta_file, sha)
            }
            #[cfg(not(feature = "parquet-io"))]
            {
                return Err(CleanQueryError::domain(ErrorCode::ExportWriteFailed, "Export", "Rebuild with --features parquet-io to export Apache Iceberg tables.".to_string(), false));
            }
        }
        "orc" => {
            #[cfg(feature = "orc-io")]
            {
                let dest = out_dir.join(format!("{stem}_cleaned.orc"));
                let (sha, bytes_w) = cleanquery_formats::writers::stream_write_orc_file(
                    &dest,
                    &output_headers,
                    &transform.clean_rows,
                    cancel_flag,
                    |written, bytes_so_far| {
                        let el = start.elapsed().as_millis().max(1) as u64;
                        let st_el = stream_start.elapsed().as_millis().max(1) as u64;
                        let rps = (written as u64 * 1000) / st_el.max(1);
                        let eta = if written > 0 && written < total_clean {
                            Some(((total_clean - written) as u64 * st_el) / (written as u64).max(1))
                        } else {
                            Some(0)
                        };
                        let frac = 0.35 + (written as f32 / total_clean.max(1) as f32) * 0.55;
                        on_progress(ExportProgressUpdate {
                            running: true,
                            cancelled: false,
                            failed: false,
                            stage: "Stage 2/3 - Streaming Apache ORC Batches + SHA-256".to_string(),
                            detail: format!("Wrote {written}/{total_clean} clean rows ({:.1} MB flushed)...", bytes_so_far as f64 / (1024.0 * 1024.0)),
                            percent: frac.min(0.90),
                            rows_written: written,
                            total_rows: total_clean,
                            bytes_written: bytes_so_far,
                            elapsed_ms: el,
                            eta_ms: eta,
                            rows_per_sec: rps,
                        });
                    },
                )?;
                last_bytes_written = bytes_w;
                (dest, sha)
            }
            #[cfg(not(feature = "orc-io"))]
            {
                return Err(CleanQueryError::domain(ErrorCode::ExportWriteFailed, "Export", "Rebuild with --features orc-io to export Apache ORC files.".to_string(), false));
            }
        }
        "sqlite" => {
            #[cfg(feature = "sqlite-io")]
            {
                let dest = out_dir.join(format!("{stem}_cleaned.sqlite"));
                let (sha, bytes_w) = cleanquery_formats::writers::stream_write_sqlite_file(
                    &dest,
                    stem,
                    &output_headers,
                    &transform.clean_rows,
                    cancel_flag,
                    |written, bytes_so_far| {
                        let el = start.elapsed().as_millis().max(1) as u64;
                        let st_el = stream_start.elapsed().as_millis().max(1) as u64;
                        let rps = (written as u64 * 1000) / st_el.max(1);
                        let eta = if written > 0 && written < total_clean {
                            Some(((total_clean - written) as u64 * st_el) / (written as u64).max(1))
                        } else {
                            Some(0)
                        };
                        let frac = 0.35 + (written as f32 / total_clean.max(1) as f32) * 0.55;
                        on_progress(ExportProgressUpdate {
                            running: true,
                            cancelled: false,
                            failed: false,
                            stage: "Stage 2/3 - Batched SQLite Bulk Load + SHA-256".to_string(),
                            detail: format!("Committed {written}/{total_clean} rows ({:.1} MB written)...", bytes_so_far as f64 / (1024.0 * 1024.0)),
                            percent: frac.min(0.90),
                            rows_written: written,
                            total_rows: total_clean,
                            bytes_written: bytes_so_far,
                            elapsed_ms: el,
                            eta_ms: eta,
                            rows_per_sec: rps,
                        });
                    },
                )?;
                last_bytes_written = bytes_w;
                (dest, sha)
            }
            #[cfg(not(feature = "sqlite-io"))]
            {
                return Err(CleanQueryError::domain(ErrorCode::ExportWriteFailed, "Export", "Rebuild with --features sqlite-io to export SQLite databases.".to_string(), false));
            }
        }
        "xlsx" => {
            #[cfg(feature = "excel-io")]
            {
                let dest = out_dir.join(format!("{stem}_cleaned.xlsx"));
                let sheet_total = (total_clean.max(1) + 1_048_575 - 1) / 1_048_575;
                let (sha, bytes_w) = cleanquery_formats::writers::stream_write_excel_file(
                    &dest,
                    &output_headers,
                    &transform.clean_rows,
                    cancel_flag,
                    |written, bytes_so_far| {
                        let el = start.elapsed().as_millis().max(1) as u64;
                        let st_el = stream_start.elapsed().as_millis().max(1) as u64;
                        let rps = (written as u64 * 1000) / st_el.max(1);
                        let eta = if written > 0 && written < total_clean {
                            Some(((total_clean - written) as u64 * st_el) / (written as u64).max(1))
                        } else {
                            Some(0)
                        };
                        let frac = 0.35 + (written as f32 / total_clean.max(1) as f32) * 0.55;
                        on_progress(ExportProgressUpdate {
                            running: true,
                            cancelled: false,
                            failed: false,
                            stage: format!("Stage 2/3 - Streaming Excel ({sheet_total} worksheet(s), constant_memory)"),
                            detail: format!("Wrote {written}/{total_clean} rows across Data_1..Data_{sheet_total} (~{:.1} MB)...", bytes_so_far as f64 / (1024.0 * 1024.0)),
                            percent: frac.min(0.90),
                            rows_written: written,
                            total_rows: total_clean,
                            bytes_written: bytes_so_far,
                            elapsed_ms: el,
                            eta_ms: eta,
                            rows_per_sec: rps,
                        });
                    },
                )?;
                last_bytes_written = bytes_w;
                (dest, sha)
            }
            #[cfg(not(feature = "excel-io"))]
            {
                return Err(CleanQueryError::domain(ErrorCode::ExportWriteFailed, "Export", "Rebuild with --features excel-io to export Excel .xlsx files.".to_string(), false));
            }
        }
        "avro" => {
            #[cfg(feature = "avro-io")]
            {
                let dest = out_dir.join(format!("{stem}_cleaned.avro"));
                let (sha, bytes_w) = cleanquery_formats::writers::stream_write_avro_file(
                    &dest,
                    &output_headers,
                    &transform.clean_rows,
                    cancel_flag,
                    |written, bytes_so_far| {
                        let el = start.elapsed().as_millis().max(1) as u64;
                        let st_el = stream_start.elapsed().as_millis().max(1) as u64;
                        let rps = (written as u64 * 1000) / st_el.max(1);
                        let eta = if written > 0 && written < total_clean {
                            Some(((total_clean - written) as u64 * st_el) / (written as u64).max(1))
                        } else {
                            Some(0)
                        };
                        let frac = 0.35 + (written as f32 / total_clean.max(1) as f32) * 0.55;
                        on_progress(ExportProgressUpdate {
                            running: true,
                            cancelled: false,
                            failed: false,
                            stage: "Stage 2/3 - Streaming Apache Avro + SHA-256".to_string(),
                            detail: format!("Wrote {written}/{total_clean} records ({:.1} MB flushed)...", bytes_so_far as f64 / (1024.0 * 1024.0)),
                            percent: frac.min(0.90),
                            rows_written: written,
                            total_rows: total_clean,
                            bytes_written: bytes_so_far,
                            elapsed_ms: el,
                            eta_ms: eta,
                            rows_per_sec: rps,
                        });
                    },
                )?;
                last_bytes_written = bytes_w;
                (dest, sha)
            }
            #[cfg(not(feature = "avro-io"))]
            {
                return Err(CleanQueryError::domain(ErrorCode::ExportWriteFailed, "Export", "Rebuild with --features avro-io to export Apache Avro files.".to_string(), false));
            }
        }
        _ => unreachable!(),
    };

    on_progress(ExportProgressUpdate {
        running: true,
        cancelled: false,
        failed: false,
        stage: "Stage 3/3 - Writing Quarantine, Manifest & Audit Bundle".to_string(),
        detail: format!("Finalizing lineage sidecars (Output SHA-256 {}...)...", &cleaned_sha256[..16]),
        percent: 0.94,
        rows_written: total_clean,
        total_rows: total_clean,
        bytes_written: last_bytes_written,
        elapsed_ms: start.elapsed().as_millis().max(1) as u64,
        eta_ms: Some(0),
        rows_per_sec: (total_clean as u64 * 1000) / start.elapsed().as_millis().max(1) as u64,
    });

    log.action(format!(
        "Exported & atomically verified '{}' ({} clean rows, format={fmt}, SHA-256 {}...).",
        cleaned_file.display(),
        transform.summary.clean_rows,
        &cleaned_sha256[..16]
    ));

    let quarantine_file = if !transform.rejected_rows.is_empty() {
        let mut q_headers = vec!["source_row_num".to_string(), "rejection_reason".to_string()];
        q_headers.extend(output_headers.clone());
        let q_rows: Vec<Vec<String>> = transform
            .rejected_rows
            .iter()
            .map(|r| {
                let mut v = vec![r.row_num.to_string(), r.reason.clone()];
                v.extend(r.row.clone());
                v
            })
            .collect();
        let q_path = PathBuf::from(&cfg.quarantine_dir).join(format!("{stem}_quarantine.csv"));
        let _ = cleanquery_formats::writers::stream_write_text_like_file(
            &q_path,
            "csv",
            &q_headers,
            &q_rows,
            cancel_flag,
            |_, _| {},
        )?;
        Some(q_path)
    } else {
        None
    };

    let manifest_file = if cfg.export_checksum_sidecar {
        let manifest = serde_json::json!({
            "outputFile": cleaned_file.file_name().and_then(|s| s.to_str()),
            "outputSha256": cleaned_sha256,
            "outputRows": transform.summary.clean_rows,
            "sourceFile": ds.file_name,
            "sourceSha256": ds.sha256,
            "dedupPolicy": dedup_policy,
            "summary": transform.summary,
            "exportedAt": Utc::now().to_rfc3339(),
            "configSnapshot": cfg,
        });
        let m_path = out_dir.join(format!("{stem}_cleaned.{fmt}.manifest.json"));
        let _ = atomic_write_bytes(&m_path, serde_json::to_string_pretty(&manifest).unwrap_or_default().as_bytes())?;
        Some(m_path)
    } else {
        None
    };

    let report_md = out_dir.join(format!("{stem}_report.md"));
    let md = format!(
        "# CleanQuery-FileScrub Run Report — {}\\n\\n- **Generated**: {}\\n- **Source SHA-256**: \`{}\`\\n- **Output SHA-256**: \`{}\`\\n- **Total Rows**: {}\\n- **Clean Rows**: {}\\n- **Rejected Rows**: {}\\n- **Deduped Rows**: {}\\n- **Lossy Conversions**: {}\\n- **Template**: {}\\n",
        ds.file_name,
        Utc::now().to_rfc3339(),
        ds.sha256,
        cleaned_sha256,
        ds.total_rows,
        transform.summary.clean_rows,
        transform.summary.rejected_rows,
        transform.summary.deduped_rows,
        transform.summary.lossy_conversions,
        template.map(|t| format!("{} v{}", t.name, t.version)).unwrap_or_else(|| "None (Ad-hoc)".to_string())
    );
    let _ = atomic_write_bytes(&report_md, md.as_bytes())?;

    let audit_bundle = out_dir.join(format!("{stem}_audit_bundle.json"));
    let bundle = serde_json::json!({
        "bundleFormat": "cleanquery-filescrub-audit-bundle-v1",
        "generatedAt": Utc::now().to_rfc3339(),
        "source": {
            "fileName": ds.file_name,
            "sizeBytes": ds.file_size_bytes,
            "sha256": ds.sha256,
            "format": ds.format,
        },
        "configSnapshot": cfg,
        "healthChecks": ds.health_checks,
        "primaryKeyCheck": pk_res,
        "customRuleResults": rule_res,
        "castSummary": transform.summary,
        "auditTrail": audit_sink.events(),
    });
    let _ = atomic_write_bytes(&audit_bundle, serde_json::to_string_pretty(&bundle).unwrap_or_default().as_bytes())?;

    let total_el = start.elapsed().as_millis().max(1) as u64;
    on_progress(ExportProgressUpdate {
        running: false,
        cancelled: false,
        failed: false,
        stage: "Completed - Streaming Export & SHA-256 Verified".to_string(),
        detail: format!("Atomically wrote {} rows ({:.1} MB).", total_clean, last_bytes_written as f64 / (1024.0 * 1024.0)),
        percent: 1.0,
        rows_written: total_clean,
        total_rows: total_clean,
        bytes_written: last_bytes_written,
        elapsed_ms: total_el,
        eta_ms: Some(0),
        rows_per_sec: (total_clean as u64 * 1000) / total_el.max(1),
    });

    Ok(PipelineResult {
        dataset_name: ds.file_name.clone(),
        source_sha256: ds.sha256.clone(),
        total_rows: ds.total_rows,
        total_columns: ds.headers.len(),
        pk_result: pk_res,
        rule_results: rule_res,
        cast_summary: transform.summary.clone(),
        artifacts: ExportArtifacts {
            cleaned_file,
            cleaned_sha256,
            quarantine_file,
            manifest_file,
            report_md,
            audit_bundle,
        },
    })
}

pub fn run_pipeline(
    file_path: &Path,
    cfg: &RuntimeConfig,
    audit_sink: Arc<dyn AuditSink>,
    template: Option<&RuleTemplate>,
    out_dir: &Path,
    output_format: &str,
    force_allow_lossy: bool,
) -> Result<PipelineResult, CleanQueryError> {
    let log = FormAudit::new(audit_sink.clone(), "CleanQueryEngine");
    let meta = fs::metadata(file_path).map_err(|source| CleanQueryError::Io {
        context: format!("stating {}", file_path.display()),
        source,
    })?;
    let max_bytes = cfg.max_file_size_mb * 1024 * 1024;
    if meta.len() > max_bytes {
        log.error(ErrorCode::CfgFileTooLarge, format!("File exceeds configured {} MB guard.", cfg.max_file_size_mb));
        return Err(CleanQueryError::domain(
            ErrorCode::CfgFileTooLarge,
            "IngestEngine",
            format!("File size {} bytes exceeds max_file_size_mb ({} MB).", meta.len(), cfg.max_file_size_mb),
            false,
        ));
    }

    let ds = load_dataset(file_path)?;
    log.info(format!(
        "Loaded '{}' ({} bytes, {} rows x {} cols, SHA-256 {}...).",
        ds.file_name, ds.file_size_bytes, ds.total_rows, ds.headers.len(), &ds.sha256[..16]
    ));

    let cancel_flag = AtomicBool::new(false);
    export_loaded_dataset_streaming(
        &ds,
        cfg,
        audit_sink,
        template,
        None,
        None,
        Vec::new(),
        out_dir,
        output_format,
        force_allow_lossy,
        &cancel_flag,
        |_| {},
    )
}
`,
  };
}

export function getCliCrateFiles(): Record<string, string> {
  return {
    'crates/cleanquery-cli/Cargo.toml': `[package]
name = "cleanquery-cli"
version.workspace = true
edition.workspace = true
license.workspace = true

[[bin]]
name = "cleanquery-filescrub"
path = "src/main.rs"

[features]
default = ["all-formats"]
all-formats = ["cleanquery-formats/all-formats"]
parquet-io = ["cleanquery-formats/parquet-io"]

[dependencies]
chrono.workspace = true
clap.workspace = true
cleanquery-audit = { path = "../cleanquery-audit" }
cleanquery-config = { path = "../cleanquery-config" }
cleanquery-core = { path = "../cleanquery-core" }
cleanquery-engine = { path = "../cleanquery-engine" }
cleanquery-formats = { path = "../cleanquery-formats" }
cleanquery-rules = { path = "../cleanquery-rules" }
serde_json.workspace = true
`,
    'crates/cleanquery-cli/src/web_ui.rs': `use cleanquery_audit::AuditSink;
use cleanquery_config::RuntimeConfig;
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::Arc;

pub fn serve(port: u16, cfg: RuntimeConfig, audit: Arc<dyn AuditSink>) -> std::io::Result<()> {
    let addr = format!("127.0.0.1:{port}");
    let listener = TcpListener::bind(&addr)?;
    println!("CleanQuery-FileScrub local workbench running at http://{addr}");
    println!("Press Ctrl+C to stop cleanly (APP_SHUTDOWN will be flushed to audit log).");
    for stream in listener.incoming() {
        match stream {
            Ok(s) => { let _ = handle_conn(s, &cfg, &audit); }
            Err(e) => eprintln!("Connection error: {e}"),
        }
    }
    Ok(())
}

fn handle_conn(mut stream: TcpStream, cfg: &RuntimeConfig, audit: &Arc<dyn AuditSink>) -> std::io::Result<()> {
    let mut buf = [0u8; 4096];
    let n = stream.read(&mut buf)?;
    if n == 0 {
        return Ok(());
    }
    let req = String::from_utf8_lossy(&buf[..n]);
    let first_line = req.lines().next().unwrap_or("");
    let path = first_line.split_whitespace().nth(1).unwrap_or("/");

    let (status, content_type, body) = match path {
        "/api/config" => (
            "200 OK",
            "application/json",
            serde_json::to_string_pretty(cfg).unwrap_or_else(|_| "{}".to_string()),
        ),
        "/api/audit" => (
            "200 OK",
            "application/json",
            serde_json::to_string_pretty(&audit.events()).unwrap_or_else(|_| "[]".to_string()),
        ),
        "/" | "/index.html" => (
            "200 OK",
            "text/html; charset=utf-8",
            INDEX_HTML.to_string(),
        ),
        _ => ("404 Not Found", "text/plain", "Not found".to_string()),
    };

    let resp = format!(
        "HTTP/1.1 {status}\\r\\nContent-Type: {content_type}\\r\\nContent-Length: {}\\r\\nConnection: close\\r\\n\\r\\n{body}",
        body.len()
    );
    stream.write_all(resp.as_bytes())?;
    stream.flush()
}

const INDEX_HTML: &str = r#"<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>CleanQuery-FileScrub — Rust Local Workbench</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: ui-sans-serif, system-ui, sans-serif; background: #f8fafc; color: #0f172a; }
    header { height: 56px; background: #047857; color: #fff; display: flex; align-items: center; justify-content: space-between; padding: 0 24px; }
    header h1 { font-size: 17px; margin: 0; letter-spacing: -0.01em; }
    main { max-width: 1120px; margin: 24px auto; padding: 0 20px; display: grid; gap: 20px; grid-template-columns: 1fr 1fr; }
    .card { background: #fff; border: 1px solid #d1fae5; border-radius: 6px; overflow: hidden; }
    .card h2 { margin: 0; padding: 10px 16px; font-size: 13px; background: #ecfdf5; color: #065f46; border-bottom: 1px solid #a7f3d0; }
    .card pre { margin: 0; padding: 14px 16px; font-size: 12px; overflow: auto; max-height: 420px; background: #fff; }
    .full { grid-column: 1 / -1; }
    code { background: #ecfdf5; color: #065f46; padding: 2px 6px; border-radius: 4px; font-size: 12px; }
  </style>
</head>
<body>
  <header>
    <h1>CleanQuery-FileScrub — Rust Engine Console</h1>
    <span style="font-size:12px;opacity:.9">Local-first · Hash-Chain Audited</span>
  </header>
  <main>
    <section class="card full">
      <h2>CLI Quick Commands</h2>
      <div style="padding:14px 16px;font-size:13px;line-height:1.8">
        <div>Inspect: <code>cleanquery-filescrub inspect sample_data/orders_sample.csv</code></div>
        <div>Run Pipeline: <code>cleanquery-filescrub run --file sample_data/orders_sample.csv --config cleanquery-filescrub.toml --out ./output</code></div>
        <div>Verify Audit Chain: <code>cleanquery-filescrub audit-verify --log ./logs/cleanquery_filescrub_audit.ndjson</code></div>
      </div>
    </section>
    <section class="card">
      <h2>Active Runtime Config (cleanquery-filescrub.toml)</h2>
      <pre id="cfg">Loading...</pre>
    </section>
    <section class="card">
      <h2>Live Hash-Chain Audit Trail</h2>
      <pre id="aud">Loading...</pre>
    </section>
  </main>
  <script>
    fetch('/api/config').then(r => r.json()).then(d => document.getElementById('cfg').textContent = JSON.stringify(d, null, 2));
    fetch('/api/audit').then(r => r.json()).then(d => document.getElementById('aud').textContent = JSON.stringify(d, null, 2));
  </script>
</body>
</html>
"#;
`,
    'crates/cleanquery-cli/src/main.rs': `mod web_ui;

use chrono::Utc;
use clap::{Parser, Subcommand};
use cleanquery_audit::{verify_ndjson_chain, AuditSink, FormAudit, HashChainAuditSink, LifecycleGuard};
use cleanquery_config::RuntimeConfig;
use cleanquery_core::{install_crash_hook, CleanQueryError, ErrorCode, RuleTemplate};
use cleanquery_engine::{build_default_cast_rules, load_template, run_pipeline, save_template};
use cleanquery_formats::load_dataset;
use cleanquery_rules::check_template_compatibility;
use std::io::{self, Write};
use std::path::PathBuf;
use std::sync::Arc;

#[derive(Parser)]
#[command(name = "cleanquery-filescrub", about = "CleanQuery-FileScrub — Local-first data profiling, validation & auditing engine")]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand)]
enum Commands {
    /// Write a default cleanquery-filescrub.toml configuration file
    InitConfig {
        #[arg(long, default_value = "cleanquery-filescrub.toml")]
        out: PathBuf,
    },
    /// Inspect a file: magic bytes, SHA-256, health checks, and column profiles
    Inspect {
        file: PathBuf,
        #[arg(long, default_value = "cleanquery-filescrub.toml")]
        config: PathBuf,
    },
    /// Run full cleaning pipeline (PK, dedup, rules, casting, atomic export, manifest, report)
    Run {
        #[arg(long)]
        file: Vec<PathBuf>,
        #[arg(long)]
        template: Option<PathBuf>,
        #[arg(long, default_value = "cleanquery-filescrub.toml")]
        config: PathBuf,
        #[arg(long, default_value = "./output")]
        out: PathBuf,
        #[arg(long, default_value = "csv")]
        format: String,
        #[arg(long)]
        overwrite_template: bool,
        #[arg(long)]
        allow_lossy: bool,
        #[arg(long)]
        batch: bool,
    },
    /// Verify the tamper-evident SHA-256 hash chain in an NDJSON audit log
    AuditVerify {
        #[arg(long)]
        log: PathBuf,
    },
    /// Generate 2,000-row GOOD and BAD sample files (with 5-level nesting) for all supported formats
    GenerateSamples {
        #[arg(long, default_value = "sample_data")]
        out: PathBuf,
        #[arg(long, default_value_t = 2000)]
        rows: usize,
    },
    /// Start the embedded CleanQuery-FileScrub Emerald Green local web console
    Serve {
        #[arg(long, default_value_t = 8787)]
        port: u16,
        #[arg(long, default_value = "cleanquery-filescrub.toml")]
        config: PathBuf,
    },
}

fn main() {
    if let Err(err) = entry() {
        eprintln!("Error [{}]: {err}", err.code().as_str());
        std::process::exit(1);
    }
}

fn entry() -> Result<(), CleanQueryError> {
    let cli = Cli::parse();

    match cli.command {
        Commands::InitConfig { out } => {
            let cfg = RuntimeConfig::default();
            cfg.save_toml(&out)?;
            println!("Wrote default config to {}", out.display());
            Ok(())
        }
        Commands::AuditVerify { log } => {
            let (count, valid, detail) = verify_ndjson_chain(&log)?;
            if valid {
                println!("OK: Verified {count} chained audit events in {}", log.display());
                Ok(())
            } else {
                Err(CleanQueryError::domain(
                    ErrorCode::AuditWriteFailed,
                    "AuditVerify",
                    detail.unwrap_or_else(|| "Hash chain verification failed".to_string()),
                    false,
                ))
            }
        }
        Commands::Inspect { file, config } => {
            let cfg = RuntimeConfig::load_or_default(&config)?;
            let sink = HashChainAuditSink::from_config(&cfg)?;
            let _guard = LifecycleGuard::new(sink.clone());
            let ds = load_dataset(&file)?;
            println!("CleanQuery-FileScrub Inspect — {}", ds.file_name);
            println!("Format:   {} ({})", ds.format.label, ds.format.rust_crate);
            println!("Size:     {} bytes", ds.file_size_bytes);
            println!("SHA-256:  {}", ds.sha256);
            println!("Magic:    {}", ds.format.magic_bytes_hex);
            println!("Rows/Col: {} x {}", ds.total_rows, ds.headers.len());
            println!("\\nHealth Checks:");
            for h in &ds.health_checks {
                println!("  [{:4}] {:26} {} ({})", h.status.to_uppercase(), h.name, h.detail, h.metric);
            }
            if !ds.profiles.is_empty() {
                println!("\\nColumn Profiles:");
                for p in &ds.profiles {
                    println!(
                        "  {:2}. {:20} {:?} | nulls={} distinct={} pii={}",
                        p.index + 1,
                        p.name,
                        p.inferred_type,
                        p.null_count,
                        p.distinct_count,
                        p.pii_suspect.as_deref().unwrap_or("-")
                    );
                }
            }
            Ok(())
        }
        Commands::Run {
            file,
            template,
            config,
            out,
            format,
            overwrite_template,
            allow_lossy,
            batch,
        } => {
            if file.is_empty() {
                return Err(CleanQueryError::domain(
                    ErrorCode::IngestReadFailed,
                    "Cli",
                    "Provide at least one --file path.",
                    true,
                ));
            }
            let cfg = RuntimeConfig::load_or_default(&config)?;
            let sink = HashChainAuditSink::from_config(&cfg)?;
            let crash_sink = sink.clone();
            install_crash_hook(Arc::new(move |msg| {
                FormAudit::new(crash_sink.clone(), "PanicHook").critical(ErrorCode::IngestReadFailed, msg);
            }));
            let _guard = LifecycleGuard::new(sink.clone());
            let cli_audit = FormAudit::new(sink.clone(), "Cli");

            let files_to_run: Vec<PathBuf> = if !batch && file.len() > 1 {
                let last = file.last().cloned().unwrap();
                cli_audit.warn(
                    ErrorCode::IngestMultiFileSkipped,
                    format!("Single-file policy active: keeping last file '{}' only.", last.display()),
                );
                vec![last]
            } else {
                file
            };

            let mut loaded_tpl: Option<RuleTemplate> = match &template {
                Some(p) => Some(load_template(p)?),
                None => None,
            };

            for path in files_to_run {
                // Check mandatory column mismatch guard if template is supplied
                if let (Some(tpl_path), Some(tpl)) = (&template, loaded_tpl.as_mut()) {
                    let preview_ds = load_dataset(&path)?;
                    let mismatch = check_template_compatibility(tpl, &preview_ds.headers);
                    if mismatch.has_mismatch() {
                        println!("WARNING: Column mismatch between template '{}' v{} and '{}'", tpl.name, tpl.version, preview_ds.file_name);
                        if !mismatch.missing_from_file.is_empty() {
                            println!("  Missing from file: {}", mismatch.missing_from_file.join(", "));
                        }
                        if !mismatch.extra_in_file.is_empty() {
                            println!("  New in file:       {}", mismatch.extra_in_file.join(", "));
                        }
                        let proceed = if overwrite_template {
                            true
                        } else {
                            print!("Continue and overwrite template (c) or Abort and close (a)? [c/a]: ");
                            let _ = io::stdout().flush();
                            let mut input = String::new();
                            let _ = io::stdin().read_line(&mut input);
                            input.trim().eq_ignore_ascii_case("c")
                        };
                        if !proceed {
                            cli_audit.warn(ErrorCode::TemplateAbortShutdown, "User aborted due to template column mismatch. Closing CleanQuery-FileScrub.");
                            return Err(CleanQueryError::Aborted("Column mismatch — user chose Abort & Close.".to_string()));
                        }
                        tpl.version += 1;
                        tpl.updated_at = Utc::now().to_rfc3339();
                        tpl.cast_rules = build_default_cast_rules(&preview_ds);
                        tpl.pk_columns.retain(|c| preview_ds.headers.contains(c));
                        if tpl.pk_columns.is_empty() {
                            tpl.pk_columns = preview_ds.headers.iter().take(1).cloned().collect();
                        }
                        save_template(tpl_path, tpl)?;
                        cli_audit.action(format!("Overwrote template '{}' to v{} from '{}'.", tpl.name, tpl.version, preview_ds.file_name));
                    }
                }

                let res = run_pipeline(&path, &cfg, sink.clone(), loaded_tpl.as_ref(), &out, &format, allow_lossy)?;
                println!("\\nCompleted: {} ({} rows x {} cols)", res.dataset_name, res.total_rows, res.total_columns);
                println!("  Clean rows:     {}", res.cast_summary.clean_rows);
                println!("  Rejected rows:  {}", res.cast_summary.rejected_rows);
                println!("  Deduped rows:   {}", res.cast_summary.deduped_rows);
                println!("  Lossy cells:    {}", res.cast_summary.lossy_conversions);
                println!("  Cleaned output: {}", res.artifacts.cleaned_file.display());
                if let Some(m) = &res.artifacts.manifest_file {
                    println!("  Manifest:       {}", m.display());
                }
                if let Some(q) = &res.artifacts.quarantine_file {
                    println!("  Quarantine:     {}", q.display());
                }
                println!("  Run report:     {}", res.artifacts.report_md.display());
                println!("  Audit bundle:   {}", res.artifacts.audit_bundle.display());
                println!("  Audit log:      {}", sink.log_path().display());
            }
            Ok(())
        }
        Commands::GenerateSamples { out, rows } => {
            let files = cleanquery_formats::writers::generate_all_sample_files(&out, rows)?;
            println!("Generated {} sample files ({rows} rows each, good & bad, 5-level nested) in {}", files.len(), out.display());
            for p in files {
                println!("  - {}", p.display());
            }
            Ok(())
        }
        Commands::Serve { port, config } => {
            let cfg = RuntimeConfig::load_or_default(&config)?;
            let sink = HashChainAuditSink::from_config(&cfg)?;
            let _guard = LifecycleGuard::new(sink.clone());
            web_ui::serve(port, cfg, sink).map_err(|source| CleanQueryError::Io {
                context: "running local web server".to_string(),
                source,
            })
        }
    }
}
`,
  };
}
