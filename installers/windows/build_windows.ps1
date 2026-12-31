# CleanQuery-FileScrub — Windows Installer Builder (.exe NSIS + .msi WiX)
# Run from the repository root (the folder containing Cargo.toml and Packager.toml).
param(
    [switch]$SkipToolInstall
)

$ErrorActionPreference = "Stop"

Write-Host "==> CleanQuery-FileScrub Windows Installer Build" -ForegroundColor Green

if (-not (Test-Path "Cargo.toml")) {
    throw "Cargo.toml not found. Export/open the Rust workspace root before running this script."
}

if (-not (Test-Path "Packager.toml")) {
    throw "Packager.toml not found in repository root."
}

if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) {
    throw "Rust/Cargo not found. Install from https://rustup.rs/ and reopen PowerShell."
}

if (-not $SkipToolInstall -and -not (Get-Command cargo-packager -ErrorAction SilentlyContinue)) {
    Write-Host "==> Installing cargo-packager..." -ForegroundColor Cyan
    cargo install cargo-packager --locked
}

Write-Host "==> Building Windows NSIS (.exe) and WiX (.msi) installers..." -ForegroundColor Cyan
cargo packager --config Packager.toml --release --formats nsis --formats wix

$outDir = "installers\windows\dist"
New-Item -ItemType Directory -Force -Path $outDir | Out-Null

Get-ChildItem -Path "dist" -Recurse -Include *.exe, *.msi | ForEach-Object {
    Copy-Item $_.FullName -Destination $outDir -Force
    Write-Host "    Packaged: $outDir\$($_.Name)" -ForegroundColor Green
}

Write-Host "==> Done! Share the .exe / .msi files from $outDir (or publish via GitHub Releases)." -ForegroundColor Green
