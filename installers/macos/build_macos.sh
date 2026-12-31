#!/usr/bin/env bash
# CleanQuery-FileScrub — Apple macOS Installer Builder (.app + .dmg)
# Builds native Apple Silicon (aarch64-apple-darwin) and optionally Intel (x86_64-apple-darwin).
set -euo pipefail

echo "==> CleanQuery-FileScrub macOS Installer Build"

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "ERROR: macOS installers must be built on macOS (or via .github/workflows/release.yml)." >&2
  exit 1
fi

if [[ ! -f "Cargo.toml" || ! -f "Packager.toml" ]]; then
  echo "ERROR: Run this script from the Rust workspace root (containing Cargo.toml and Packager.toml)." >&2
  exit 1
fi

if ! command -v cargo >/dev/null 2>&1; then
  echo "ERROR: Rust/Cargo not found. Install from https://rustup.rs/ first." >&2
  exit 1
fi

if ! command -v cargo-packager >/dev/null 2>&1; then
  echo "==> Installing cargo-packager..."
  cargo install cargo-packager --locked
fi

OUT_DIR="installers/macos/dist"
mkdir -p "$OUT_DIR"

echo "==> Building native macOS .app and .dmg..."
cargo packager --config Packager.toml --release --formats app --formats dmg

if [[ "${BUILD_INTEL:-0}" == "1" ]]; then
  echo "==> Cross-building Intel (x86_64-apple-darwin) .app and .dmg..."
  rustup target add x86_64-apple-darwin
  sed -e 's|binaries-dir = "target/release"|binaries-dir = "target/x86_64-apple-darwin/release"|' \
      -e 's|before-packaging-command = "cargo build --release --workspace"|before-packaging-command = "cargo build --release --workspace --target x86_64-apple-darwin"|' \
      Packager.toml > Packager.intel.toml
  cargo packager --config Packager.intel.toml --release --target x86_64-apple-darwin --formats app --formats dmg
  rm -f Packager.intel.toml
fi

find dist -type f \( -name "*.dmg" -o -name "*.zip" \) -exec cp -f {} "$OUT_DIR/" \;

echo "==> Done! Packaged macOS installers are in: $OUT_DIR"
ls -lh "$OUT_DIR"
