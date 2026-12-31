# Meet CleanQuery-FileScrub: Why We Built a Local-First, Rust-Powered Data Cleaning Engine (No More Spreadsheet Horror Stories!)

> **TL;DR**: Every data team has survived the *Friday 4:55 PM Dirty CSV Incident*. We built **CleanQuery-FileScrub** — a local-first, zero-upload data scrubbing & audit workbench backed by an **8-crate pure-Rust engine** and a **React/TypeScript interactive workbench** — so your data never leaves your laptop, bad rows never sneak into production, and every single click is locked in a tamper-evident SHA-256 audit chain.

---

## Episode 1: The Friday 4:55 PM Horror Movie

Picture this. You just received a "final_final_v3_REAL.xlsx" file from a partner.

You open it expecting tidy rows. Instead, **The Dirty Data Villains** jump straight out of your screen:

![Comic chaos: an overwhelmed analyst surrounded by Nullzilla, Duppy the Clone, and the Format Goblin](./images/comic_chaos.jpg)

### Meet the Villains

| Villain | Superpower | Signature Catchphrase | Damage Done |
|---|---|---|---|
| **Nullzilla** | Injects invisible `NULL`, `N/A`, `""`, and whitespace-only zombies into required IDs & amounts | *"Is that empty… or is it a string saying `'null'`?"* | Breaks joins, skews KPIs, triggers `NOT NULL` crashes downstream |
| **Duppy the Clone** | Multiplies order `#1042` three times with slightly different timestamps | *"Double the rows, double the revenue!"* | Inflates financial totals and poisons composite primary keys |
| **Format Goblin** | Mixes `2026-12-31`, `31/12/2026`, `Dec 31`, `($99.50)`, *and* raw Excel serials like `45292` or Unix ints `1704067200` in the *exact same column* | *"Good luck guessing if `45292` is a row ID or New Year's Day!"* | Silent date swaps, 1900 vs. 1904 Mac Excel off-by-4-year shifts, broken numeric casts |
| **Mr. Silent Corruption** | Truncates ZIP archives, swaps encodings, or quietly flips a value during a manual edit | *"Nobody will notice until the audit!"* | Unreproducible numbers and zero trail of who changed what |

---

## Episode 2: Enter CleanQuery-FileScrub & The Quality Squad

Instead of writing another throwaway 400-line Python script (that only works on *one* file until someone changes a column name), we built **CleanQuery-FileScrub** — *"Clean Data. Clear Answers."*

![CleanQuery-FileScrub transforming chaotic raw rows into crisp verified cards sealed with a golden SHA-256 padlock](./images/comic_hero.jpg)

### Meet the Core Modules

| Module | Role in CleanQuery-FileScrub | Superpower |
|---|---|---|
| **CleanQuery-FileScrub Core** (`cleanquery-engine`) | Single-Pass Rust Scrubbing Engine | Streams CSV, Excel, Parquet, Avro, ORC, Arrow, JSON, XML, and SQLite with **constant-memory safety**, trims extra spaces, applies defaults, casts types, and routes bad rows cleanly to quarantine |
| **Inspector Gate** (`cleanquery-rules` + `cleanquery-config`) | Pre-Flight Validation & Policy Guard | Checks file integrity, locks reusable **Rule Templates**, enforces `NOT NULL`, `REGEX`, `MIN/MAX`, composite Primary Keys, and deduplication policies *before* a single dirty row escapes |
| **Hash-Chain Hound** (`cleanquery-audit`) | Tamper-Evident Audit Sentinel | Logs **every action — good, bad, and ugly** (file opens, integrity errors, column-level renames/defaults/trims, rule hits, grouped rejection reasons, template decisions) into a **SHA-256 hash-chained NDJSON audit log** |

### Comic Storyboard: Before vs. After

```text
+------------------------------------------+      +------------------------------------------+
|          BEFORE (The Chaos Loop)         |      |        AFTER (CleanQuery-FileScrub)      |
+------------------------------------------+      +------------------------------------------+
|  [Partner sends dirty_orders.xlsx]       |      |  [Partner sends dirty_orders.xlsx]       |
|                 |                        |      |                 |                        |
|                 v                        |      |                 v                        |
|     Open in Excel -> Computer freezes    |      |   Inspector Gate checks file health      |
|                 |                        |      |   & locks Template Mode                  |
|                 v                        |      |                 |                        |
|    Find/Replace -> Silent corruption!    |      |                 v                        |
|    (Dates swapped, zeros vanished)       |      |  CleanQuery-FileScrub profiles & cleans  |
|                 |                        |      |   PK/dedup, validation & type casting    |
|                 v                        |      |                 |                        |
|     Upload to random "free online tool"  |      |        +--------+--------+               |
|     (Security team fainted!)             |      |        v                 v               |
|                 |                        |      |  [Clean Output]   [Quarantine CSV]       |
|                 v                        |      |  (verified types) (grouped reasons)      |
|   "Who edited row 4,912?" -> *Crickets*  |      |                 |                        |
+------------------------------------------+      |                 v                        |
                                                  |  Hash-Chain Hound seals SHA-256 Audit    |
                                                  |  (100% local, reproducible, verifiable)  |
                                                  +------------------------------------------+
```

---

## What CleanQuery-FileScrub Actually Does

CleanQuery-FileScrub is a **local-first desktop & browser workbench** organized as a clean, guided MDI workflow:

1. **Governance -> Engine Config**: Tune RAM cap (`max_ram_mb`), spill directory, output/audit/quarantine/templates folders, UI font size, and button scale — with plain-English bracketed `[help hints]` right beside every setting.
2. **File -> Ingest & Queue**: Pick a **Rule Template mode** (*No Template*, *Use Existing Template*, or *Create New Template*) and ingest files locally while automatically logging the exact template name and path before parsing even begins.
3. **File Health Check & Summary**: Catch truncated ZIP/Excel archives, bad encodings, and corrupt headers immediately — with the failing file's name and path logged accurately every time.
4. **Schema & Type Casting**: Rename columns, toggle extra-space trimming, assign validated default values, cast to **Date** or **Timestamp** with **15+ date presets** or a **Custom Format Pattern builder** (`YYYY YY MMMM MMM MM M DD D`) with live preview, pick the **Excel Numeric Serial Epoch (`1900` vs. `1904`)**, and inspect a live **side-by-side Column Profile table** on the right. Every single column-level tweak is logged to the audit trail.
5. **Primary Key & Custom Checks**: Configure composite PKs and dedup policies, evaluate `NOT NULL` / `REGEX` / `MIN-MAX` / custom rules via **`+ Evaluate Rule`**, view the **active-file Column Profile table**, and check a built-in **Validation Rule Reference Guide** table explaining sample values and supported data types.
6. **Output -> Export Cleaned File**: Produce clean output, a **Quarantine CSV** with rejected rows **grouped by reason (`[E-REJ-GRP]`)**, a **SHA-256 manifest sidecar**, and the complete audit log.
7. **Audit Log Viewer & About Help**: Trace every step from app load to exit/error, verify the SHA-256 hash chain, and open the single-screen **Screen Help Guide** organized by parent menu (*File*, *Validation*, *Output*, etc.).

![Four-stage flat infographic: Data Sources to Shield Gate to Single-Pass Rust Engine to Outputs](./images/architecture_infographic.jpg)

---

## Episode 3: How CleanQuery-FileScrub Defeated Excel's Hidden `45292` Date Trap (And Parquet, Avro & SQLite Too!)

Ever imported an `.xlsx` spreadsheet into a pipeline and wondered why `2024-01-01` suddenly became **`45292`** (or `45292.5` for noon)?

Welcome to the Format Goblin's favorite prank: **spreadsheets and binary analytics formats rarely store dates as text strings under the hood.** They store integers, floats, epoch offsets, or Julian Day numbers — and if your engine blindly calls `.to_string()`, you get cryptic numbers instead of dates!

![Format Goblin hurling raw Excel serials and binary timestamps while CleanQuery-FileScrub decodes them into clean custom-formatted dates](./images/comic_date_decoder.jpg)

### What Was Actually Happening Under the Hood (Across 6 Formats!)

While fixing Excel serial dates, our engineering team audited **every format CleanQuery-FileScrub supports** and closed the same family of silent date/time traps across both the **Web Workbench** and the **8-crate Rust engine**:

| Source Format | The Hidden Villain Trick | How CleanQuery-FileScrub Fixes It Now |
|---|---|---|
| **Excel (`.xlsx`, `.xlsm`, `.xlsb`, `.xls`, `.ods`)** | Stores dates as floating-point serial days since **`1900`** (with the infamous Lotus 1-2-3 fake `1900-02-29` leap-day bug!) or legacy Mac **`1904`**, plus pure `< 1.0` time fractions | `cleanquery-formats` converts `calamine 0.27` `Data::DateTime` serials via `dt.as_f64()` + `chrono::NaiveDate`, *and* lets users toggle **`1900` vs. `1904` Excel Serial Epoch** even when numbers arrive untagged (e.g., CSV exports of raw Excel serials)! |
| **Apache Parquet** | Binary columns store `Field::Date` (days since 1970-01-01), `TimestampMillis`, and `TimestampMicros` | Explicitly decoded in `parquet_io.rs` into exact calendar dates & timestamps instead of raw unit integers |
| **Apache Avro** | `Value::TimeMillis` / `Value::TimeMicros` serialize as raw strings like `45000ms` or `45000000us` | Normalized cleanly into `HH:MM:SS.mmm` and `HH:MM:SS.ffffff` alongside Avro `Date` offsets |
| **SQLite & Numeric Dumps** | Julian Day floats (`2460310.5`), compact `YYYYMMDD` ints (`20261231`), or Unix epochs in `s` / `ms` / `us` / `ns` | Smart numeric date/time detector uses exact `i64` `div_euclid`/`rem_euclid` arithmetic to decode all four Unix precisions, Julian Days, and `YYYYMMDD` ints cleanly |

### Your Rules, Your Date Format (15+ Presets + Custom Pattern Builder)

Need ISO `2026-01-15` for Postgres, `15/01/2026` for UK finance, `15 Jan 26` for executive reports, or `YYYYMMDD` for a legacy mainframe?

In **Schema & Type Casting** (for both **Date** and **Timestamp** columns, across both the Browser Workbench and Native Desktop App), you now get:
- **15+ instant presets** (`YYYY-MM-DD`, `DD/MM/YYYY`, `MM/DD/YYYY`, `DD MMM YYYY`, `DD MMM YY`, `MMM DD, YYYY`, `YYYYMMDD`, and more)
- A **Custom Format Pattern Builder** supporting `YYYY`, `YY`, `MMMM`, `MMM`, `MM`, `M`, `DD`, and `D` with a **live preview** right inside the form
- **Excel Numeric Serial Epoch (`1900` / `1904`)** selector saved straight into your **Rule Templates** and recorded in the **SHA-256 Audit Log**

---

## Architecture Deep Dive (Diagrams!)

### Diagram 1: Single-Pass Pipeline Architecture

```mermaid
flowchart LR
    A["Data Sources<br/>CSV · XLSX · Parquet<br/>Avro · ORC · Arrow<br/>JSON · XML · SQLite"] --> B["Shield Gate<br/>Engine Config &<br/>Template Policy Check"]
    B --> C["Health Check<br/>Integrity · Encoding<br/>Compression Sniffing"]
    C -->|Valid| D["Single-Pass Rust Engine<br/>Column Profile · PK & Dedup<br/>02. Validation Rules · Casting"]
    C -->|Corrupt / Truncated| E["Immediate Error Audit<br/>Exact File Name & Path<br/>Zero Silent Failures"]
    D -->|Pass Rows| F["Clean Output<br/>+ SHA-256 Manifest"]
    D -->|Reject Rows| G["Quarantine CSV<br/>Grouped by Reason"]
    D --> H["Tamper-Evident Audit Log<br/>NDJSON Hash Chain"]
    E --> H
```

### Diagram 2: The 8-Crate Pure-Rust Workspace

Every responsibility lives in its own focused crate — clean boundaries, zero spaghetti, easy to test and maintain:

```text
+-----------------------------------------------------------------------+
|                         cleanquery-filescrub                          |
|                         (Rust Cargo Workspace)                        |
+-----------------------------------------------------------------------+
|   UI & CLI Entrypoints                                                |
|   +-------------------------------+ +-------------------------------+ |
|   |      cleanquery-desktop       | |        cleanquery-cli         | |
|   |   eframe 0.29 / egui 0.29     | |            clap 4             | |
|   |   rfd 0.15 / image 0.25       | |  headless CI/CD & audit-verify| |
|   +---------------+---------------+ +---------------+---------------+ |
|                   |                                 |                 |
|                   +----------------+----------------+                 |
|                                    v                                  |
|   Orchestration                                                       |
|   +-----------------------------------------------------------------+ |
|   |                        cleanquery-engine                        | |
|   |     single-pass pipeline, spill-aware streaming, manifests      | |
|   +--------+-----------------------+-----------------------+--------+ |
|            |                       |                       |          |
|            v                       v                       v          |
|   +----------------+      +-----------------+      +----------------+ |
|   | cleanquery-    |      | cleanquery-     |      | cleanquery-    | |
|   | formats        |      | rules           |      | audit          | |
|   | parquet/arrow  |      | regex 1, PKs,   |      | sha2 0.10      | |
|   | avro, orc-rust |      | dedup, casting, |      | chrono 0.4     | |
|   | calamine, csv  |      | validation      |      | NDJSON chain   | |
|   | xlsxwriter,    |      +-----------------+      +----------------+ |
|   | rusqlite, xml, |                                                  |
|   | flate2/zstd/bz |                                                  |
|   +--------+-------+                                                  |
|            |                                                          |
|            +-----------------------+-----------------------+          |
|                                    v                                  |
|   Foundations                                                         |
|   +-------------------------------+ +-------------------------------+ |
|   |       cleanquery-config       | |        cleanquery-core        | |
|   |  toml 0.8, Engine Config &    | |  shared types, thiserror 1,   | |
|   |  rule template persistence    | |  serde/serde_json, uuid 1     | |
|   +-------------------------------+ +-------------------------------+ |
+-----------------------------------------------------------------------+
```

### Diagram 3: The Tamper-Evident SHA-256 Audit Hash Chain

Every user action and engine event links cryptographically to the previous line. Change *even one character* in an old log line and `audit-verify` immediately catches it!

```text
+--------------------------+      +--------------------------+      +--------------------------+
| Entry #1 (App Load)      |      | Entry #2 (Template Pick) |      | Entry #3 (Reject Group)  |
| prev: 00000000...GENESIS |      | prev: 9f8a1c3b...        |      | prev: 4d2e77a1...        |
| file: orders.xlsx        | ---> | msg: Existing Template   | ---> | code: [E-REJ-GRP]        |
| event: SESSION_START     |      |      C:\tpl\orders.json  |      | msg: NOT_NULL x14 rows   |
| hash: 9f8a1c3b...        |      | hash: 4d2e77a1...        |      | hash: b7c029fe...        |
+--------------------------+      +--------------------------+      +--------------------------+
                                              ^
                 Tamper with Entry #2? -------+---> Hash mismatch detected immediately!
```

### Diagram 4: Primary Key, Deduplication & Validation Flow

```text
                     [Incoming Row]
                           |
                           v
               +-----------------------+
               | 02. Validation Rules  |  (NOT NULL, REGEX, MIN/MAX, etc.)
               +-----------+-----------+
                           |
            +--------------+--------------+
            | FAIL                        | PASS
            v                             v
  [Quarantine CSV]            +-----------------------+
  + Grouped Reason            |  Composite PK Check   |
  [E-REJ-GRP] logged          +-----------+-----------+
                                          |
                           +--------------+--------------+
                           | DUPLICATE                   | UNIQUE
                           v                             v
               [Apply Dedup Policy]            [Keep Clean Row]
               (Keep First / Last /                      |
                Quarantine All Dupes)                    v
                           |                   +-------------------+
                           +-----------------> |   Clean Output    |
                                               |  + Manifest Hash  |
                                               +-------------------+
```

### Diagram 5: Multi-Format Serial & Epoch Date Decoder Flow

```text
  [Excel Serial]    [Parquet Date/TS]    [Avro TimeMillis]    [SQLite Julian / Unix / YYYYMMDD]
   45292 / .5        days / ms / us       45000ms / us         2460310.5 / 1704067200 / 20261231
        |                   |                   |                              |
        +-------------------+-------------------+------------------------------+
                                                |
                                                v
                       +-------------------------------------------------+
                       |  Multi-Format Decoder (cleanquery-formats/rules)|
                       |  - Epoch Toggle: Excel 1900 (Lotus fix) / 1904  |
                       |  - Exact i64 div_euclid/rem_euclid Unix ns->s   |
                       |  - Julian Day & YYYYMMDD integer detection      |
                       +------------------------+------------------------+
                                                |
                                                v
                       +-------------------------------------------------+
                       |  User Output Pattern (Date & Timestamp Columns) |
                       |  - 15+ Presets OR Custom Tokens:                |
                       |    YYYY  YY  MMMM  MMM  MM  M  DD  D            |
                       |  - Saved in Rule Template + Audited in SHA-256  |
                       +------------------------+------------------------+
                                                |
                                                v
                          "2024-01-01"  |  "15 Jan 26"  |  "Dec 31, 2026"
```

---

## Tech Stack (Zero Hand-Waving, 100% Real Crates)

| Layer | Technologies & Exact Crates |
|---|---|
| **Interactive Web Workbench** | React 19, TypeScript, Vite, Tailwind CSS, JSZip (browser-local processing + `localStorage` persistence) |
| **Native Desktop GUI** | Rust, `eframe 0.29`, `egui 0.29`, `rfd 0.15` (native file dialogs), `image 0.25` |
| **CLI & Automation** | `clap 4` (`cleanquery-cli` for headless pipelines and `audit-verify`) |
| **Columnar & Big Data** | `parquet 53`, `arrow-array` / `arrow-cast` / `arrow-ipc` / `arrow-schema 53`, `apache-avro 0.17`, `orc-rust 0.5` |
| **Spreadsheets, Docs & DB** | `calamine 0.27` (Excel reader), `rust_xlsxwriter 0.79` (`constant_memory` writer), `rusqlite 0.32` (bundled SQLite), `csv 1`, `quick-xml 0.37` |
| **Compression & Streams** | `flate2 1` (gzip), `ruzstd 0.7` (zstd), `bzip2-rs 0.1`, `zip ~2.5` |
| **Rules, Config & Security** | `regex 1`, `sha2 0.10`, `hex 0.4`, `chrono 0.4`, `serde` / `serde_json`, `toml 0.8`, `thiserror 1`, `uuid 1` |
| **Cross-Platform Packaging** | `cargo-packager` (`Packager.toml`), `installers/windows/build_windows.ps1`, `installers/macos/build_macos.sh`, `.github/workflows/release.yml` |

---

## Why Rust Transformed the Architecture

Why not just ship another Electron + Python wrapper? Because **Rust changes the physics of a desktop data tool**:

1. **No Garbage-Collection Stutter**: Large batch scans and Excel/Parquet streams stay smooth and predictable without sudden GC pauses freezing the UI.
2. **Constant-Memory Streaming**: Combined with `rust_xlsxwriter` (`constant_memory`), Arrow/Parquet readers, and configurable spill thresholds (`max_ram_mb`), files don't blow up your laptop RAM.
3. **One Fast Native Binary (No Electron Bloat)**: No bundled Chromium browser, no Node runtime required for end users, instant cold start, ~120 MB footprint.
4. **Type & Memory Safety at the Parser Layer**: Malformed ZIPs, weird encodings, and corrupted spreadsheets surface as explicit `thiserror` failures — never segfaults or silent undefined behavior.
5. **Built-In Cryptographic Auditability**: `sha2` + `chrono` + `serde_json` live right inside the core workspace, so manifest hashing and the NDJSON audit hash chain are native, zero-overhead primitives.
6. **Same Engine Everywhere**: Both the `egui` desktop app (`cleanquery-desktop`) and the headless CLI (`cleanquery-cli`) share the exact same `cleanquery-engine`, `cleanquery-rules`, and `cleanquery-audit` crates — what you test visually is *byte-for-byte* what runs in CI/CD.

---

## Pros of CleanQuery-FileScrub

- **100% Local-First & Private**: Zero cloud uploads, zero telemetry, zero SaaS lock-in.
- **Template-Driven Consistency**: Reuse cleaning schemas and validation rules across recurring vendor files with explicit pre-ingest audit tracking.
- **Glass-Box Observability**: Every click, config tweak, column default, rename, trim, rule evaluation, and grouped rejection reason lands in the audit log.
- **Dual Mode**: Try workflows immediately in the local **Web Workbench** (`npm run dev`), or run heavy binary formats (Parquet, Avro, ORC, Arrow, SQLite, big Excel) in the **native Rust desktop app / CLI**.
- **Built-In Guidance**: Bracketed Engine Config explanations, single-screen Screen Help Guide, live Column Profile tables, live custom date format previews, and a Validation Rule Reference Guide right inside the forms.
- **Battle-Tested Cross-Format Dates**: Decodes Excel `1900`/`1904` serials, Parquet/Avro binary dates, SQLite Julian Days, `YYYYMMDD` ints, and Unix epochs (`s`/`ms`/`us`/`ns`) consistently across Web, Desktop, and CLI.

---

## Download, Installers & GitHub Repo

- **GitHub Repository** *(replace placeholder with your organization's live repo URL after publishing)*:  
  `https://github.com/<your-org>/cleanquery-filescrub`
- **Windows & macOS Installer Pipeline**:
  ```text
  git tag v0.1.0 && git push origin v0.1.0
                 |
                 v
     [.github/workflows/release.yml]
       +----------+----------+
       |                     |
       v                     v
  [Windows Runner]     [macOS Runners]
  Packager.toml /      aarch64 (M1-M4) &
  build_windows.ps1    x86_64 (Intel)
       |                     |
       v                     v
  .exe / .msi          .app / .dmg
       |                     |
       +----------+----------+
                  v
          [GitHub Releases]
  ```
- **Included Installation Package (`installers/` folder)**:
  - `installers/CleanQuery-FileScrub_Installation_Guide.pdf` — printable PDF guide for Windows, macOS, Local Web App, Source Builds, First-Run Audit Verification, and Troubleshooting.
  - `installers/INSTALLATION_GUIDE.md` — Markdown edition of the guide.
  - `installers/windows/build_windows.ps1` — PowerShell packager script for `.exe` (NSIS) and `.msi` (WiX).
  - `installers/macos/build_macos.sh` — macOS packager script for `.app` / `.dmg`.
  - `installers/README.md` — quick overview of the release setup.

---

## Over to You — Help Shape v0.2!

We built CleanQuery-FileScrub to end spreadsheet nightmares and make trustworthy, local-first data scrubbing accessible to every data team — **and we'd love your brutally honest feedback!**

### Quick Poll Idea (for LinkedIn)
> **Which Dirty Data Villain ruins your week the most?**
> 1. Nullzilla (`NULL` / `N/A` / sneaky blanks)
> 2. Duppy the Clone (duplicate primary keys)
> 3. Format Goblin (mixed dates & currencies)
> 4. Mr. Silent Corruption (mystery edits & zero audit trail)

### Drop a Comment!
- Which **file format** or **validation rule** should **CleanQuery-FileScrub** tackle next?
- Would your team prefer a **portable no-install zip** alongside the `.exe`/`.msi`/`.dmg`?
- What's the **wildest dirty-data bug** your team has ever caught before it hit production?

*Clean Data. Clear Answers.*  
Contact our team: `cleanquery77@protonmail.com`

#RustLang #DataEngineering #DataQuality #OpenSource #LocalFirst #ETL #Analytics #SoftwareArchitecture #DataCleaning #DataGovernance
