# CleanQuery-FileScrub — Installation Guide

Version: 0.1.0  
Tagline: *Clean Data. Clear Answers.*  
GitHub Repository (replace placeholder after pushing): `https://github.com/<your-username>/cleanquery-filescrub`

---

## 1. System Requirements

| Platform | Minimum Version | Disk Space | Notes |
|---|---|---|---|
| **Windows Desktop App** | Windows 10 / 11 (64-bit) | ~120 MB | Native Rust GUI — no Electron/Node.js required |
| **Apple macOS Desktop App** | macOS 11 (Big Sur) or later | ~120 MB | Native `.dmg` for Apple Silicon (M1–M4) and Intel |
| **Local Web App** | Node.js 18+ + Modern Browser | ~250 MB | Chrome, Edge, Firefox, or Safari |
| **Build from Source (Rust)** | Rust 1.78+ (`rustup`) | ~1.5 GB build cache | Includes Parquet, Excel, SQLite, Avro, ORC, Arrow |

---

## 2. Installing on Windows (`.exe` or `.msi`)

1. Open the repository's **GitHub Releases** page (`https://github.com/<your-username>/cleanquery-filescrub/releases`).
2. Download either:
   - **`cleanquery-filescrub-setup.exe`** — standard wizard installer (recommended for individual users).
   - **`cleanquery-filescrub.msi`** — enterprise Windows Installer package (great for IT deployment).
3. Double-click the downloaded file and follow the wizard prompts.
4. **Windows SmartScreen Note**: If Windows displays *"Windows protected your PC"* for an unsigned community build, click **More info** -> **Run anyway**.
5. Launch **CleanQuery-FileScrub** from the Start Menu or Desktop shortcut.

### Silent Enterprise Install (Optional)
```powershell
msiexec /i cleanquery-filescrub.msi /qn
```

---

## 3. Installing on Apple macOS (`.dmg`)

1. Open the repository's **GitHub Releases** page.
2. Pick the right image for your Mac:
   - **Apple Silicon (M1 / M2 / M3 / M4)**: download the `aarch64` `.dmg`.
   - **Intel Mac**: download the `x86_64` `.dmg`.
3. Double-click the `.dmg` file to mount it.
4. Drag **CleanQuery-FileScrub.app** into your **Applications** folder.
5. **macOS Gatekeeper Note**: On first launch of an unsigned open-source build, right-click the app in **Applications** -> click **Open** -> confirm **Open**. If macOS still warns that the app is damaged or unverified, run:
   ```bash
   xattr -cr /Applications/CleanQuery-FileScrub.app
   ```
6. Launch **CleanQuery-FileScrub** from Launchpad or Spotlight.

---

## 4. Running the Local Web App

1. Install **Node.js 18+** from `https://nodejs.org/`.
2. Open a terminal inside the project folder and run:
   ```bash
   npm install
   npm run dev
   ```
3. Visit **`http://localhost:3000`** in your browser.
4. For a static production build:
   ```bash
   npm run build
   npm run preview
   ```

All processing in the web app stays local inside your browser—your files never leave your machine. Settings and templates stay in browser `localStorage`.

---

## 5. Building Native Installers from Source

### Prerequisites
- Install Rust via `https://rustup.rs/`
- Install `cargo-packager`:
  ```bash
  cargo install cargo-packager --locked
  ```

### Run Directly (Fastest Dev Loop)
```bash
cargo run --release
```

### Package Windows Installers (`.exe` + `.msi`)
```powershell
.\installers\windows\build_windows.ps1
```

### Package macOS Installers (`.app` + `.dmg`)
```bash
chmod +x installers/macos/build_macos.sh
./installers/macos/build_macos.sh
# Optional: include Intel x86_64 cross-build
BUILD_INTEL=1 ./installers/macos/build_macos.sh
```

### Automated GitHub Actions Releases
Push a tag like `v0.1.0` to trigger `.github/workflows/release.yml`, which compiles Windows (`.exe`/`.msi`) and macOS (Apple Silicon & Intel `.dmg`) installers automatically and uploads them to **GitHub Releases**.

---

## 6. First-Run Checklist & Audit Verification

1. Open **Governance -> Engine Config** to verify `templates_dir`, `audit_dir`, `quarantine_dir`, `max_ram_mb`, font size, and button scale.
2. Click **File -> Ingest & Queue**, choose a Rule Template mode (**Use Existing**, **Create New Template**, or **No Template**), then open your file.
3. Inspect **File Health Check** and **File Summary**, then configure **Primary Key & Custom Checks** and **Schema & Type Casting**.
4. Export via **Output -> Export Cleaned File** to produce the cleaned output, quarantine CSV, SHA-256 manifest sidecar, and audit log.
5. Verify the tamper-evident SHA-256 audit hash chain via the **Audit Log Viewer -> Verify Chain** button or the CLI:
   ```bash
   cleanquery-filescrub audit-verify --log ./logs/cleanquery_filescrub_audit.ndjson
   ```

---

## 7. Quick Troubleshooting

- **Windows SmartScreen / macOS Gatekeeper warning**: Expected for unsigned community builds; follow the steps in Sections 2 and 3.
- **Large binary files (Parquet, Excel, Avro, ORC, Arrow, SQLite)**: Use the native Rust desktop app or CLI (`cleanquery-cli`).
- **Config validation errors**: Check `cleanquery-filescrub.toml` or reset bounds in **Governance -> Engine Config**.
