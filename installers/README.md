# CleanQuery-FileScrub — Installers & Distribution Folder

This folder contains the packaging scripts and installation manual for **CleanQuery-FileScrub** (Windows & Apple macOS native desktop apps + CLI + local web app).

> **Why aren't compiled `.exe`/`.msi`/`.dmg` binaries committed directly inside this source folder?**
> Windows installers must be compiled on Windows (NSIS/WiX), and Apple macOS installers must be compiled on macOS (`hdiutil` / Xcode command-line tools). The repository's GitHub Actions workflow **`.github/workflows/release.yml`** builds **both** automatically on real Windows and macOS runners and attaches the ready-to-download installers straight to **GitHub Releases**.

## Folder Contents

| Path | Purpose |
|---|---|
| `CleanQuery-FileScrub_Installation_Guide.pdf` | Ready-to-share PDF installation manual (Windows, macOS, Web App, Source Build, Verification) |
| `INSTALLATION_GUIDE.md` | Editable Markdown source of the installation manual |
| `windows/build_windows.ps1` | PowerShell script to build signed-ready Windows `.exe` (NSIS) & `.msi` (WiX) installers |
| `macos/build_macos.sh` | Shell script to build Apple Silicon & Intel macOS `.app` & `.dmg` installers |

## Automated GitHub Release Downloads (Recommended for End Users)

1. Push the repository (including `Packager.toml` and `.github/workflows/release.yml`) to GitHub:
   ```bash
   git add .
   git commit -m "Add CleanQuery-FileScrub installers and installation guide"
   git push origin main
   ```
2. Create and push a version tag:
   ```bash
   git tag v0.1.0
   git push origin v0.1.0
   ```
3. Open **GitHub -> Releases -> `v0.1.0`** to download:
   - **Windows**: `*-setup.exe` (NSIS wizard) and `*.msi` (enterprise MSI installer)
   - **Apple macOS (Apple Silicon M1/M2/M3/M4)**: `*aarch64*.dmg`
   - **Apple macOS (Intel)**: `*x86_64*.dmg`
   - **Manual**: `CleanQuery-FileScrub_Installation_Guide.pdf`

## Building Installers Locally

- **Windows (PowerShell)**:
  ```powershell
  .\installers\windows\build_windows.ps1
  ```
- **Apple macOS (Terminal)**:
  ```bash
  chmod +x installers/macos/build_macos.sh
  ./installers/macos/build_macos.sh
  ```
