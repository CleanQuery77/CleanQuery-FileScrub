import JSZip from 'jszip';
import { EngineConfig, RuleTemplate } from '../types';
import { generateTestCsvString } from './fileEngine';
import { addSampleDataFolder } from './sampleDataGenerator';
import {
  getAuditCrateFiles,
  getConfigCrateFiles,
  getCoreCrateFiles,
  getFormatsCrateFiles,
  getReadmeMd,
  getRootCargoToml,
} from './rustCratesCore';
import {
  getCliCrateFiles,
  getEngineCrateFiles,
  getRulesCrateFiles,
} from './rustCratesEngine';
import { getDesktopCrateFiles } from './rustDesktopCrate';

function configToToml(cfg: EngineConfig): string {
  return `# Generated from your active CleanQuery-FileScrub Engine Config
max_ram_mb = ${cfg.maxRamMb}
max_file_size_mb = ${cfg.maxFileSizeMb}
worker_threads = ${cfg.workerThreads}
yield_ms = ${cfg.yieldMs}
audit_dir = ${JSON.stringify(cfg.auditDir)}
templates_dir = ${JSON.stringify(cfg.templatesDir || './templates')}
audit_format = ${JSON.stringify(cfg.auditFormat)}
audit_rotation_mb = ${cfg.auditRotationMb}
audit_retention_days = ${cfg.auditRetentionDays}
audit_mask_pii = ${cfg.auditMaskPii}
spill_dir = ${JSON.stringify(cfg.spillDir)}
quarantine_dir = ${JSON.stringify(cfg.quarantineDir)}
strict_mode = ${cfg.strictMode}
sample_preview_rows = ${cfg.samplePreviewRows}
default_encoding = ${JSON.stringify(cfg.defaultEncoding)}
max_error_threshold = ${cfg.maxErrorThreshold}
read_only_source = ${cfg.readOnlySource}
export_checksum_sidecar = ${cfg.exportChecksumSidecar}
ui_font_size = ${cfg.uiFontSize ?? 16}
ui_button_scale = ${cfg.uiButtonScale === 'xlarge' ? 1.5 : cfg.uiButtonScale === 'normal' ? 1.0 : 1.25}
`;
}

function defaultOrdersTemplateJson(): RuleTemplate {
  const now = new Date().toISOString();
  return {
    id: 'tpl-orders-sample',
    name: 'Orders Sample Ledger',
    version: 1,
    description: 'Starter CleanQuery-FileScrub template matching sample_data/orders_sample.csv',
    createdAt: now,
    updatedAt: now,
    pkColumns: ['order_id', 'line_no'],
    dedupPolicy: 'keep_first',
    customRules: [
      {
        id: 'rule-email',
        column: 'customer_email',
        type: 'regex',
        label: 'Valid customer email format',
        paramA: '^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$',
        enabled: true,
      },
      {
        id: 'rule-status',
        column: 'status',
        type: 'enum',
        label: 'Allowed order statuses',
        paramA: 'settled,pending,refunded,hold',
        enabled: true,
      },
    ],
    castRules: [],
  };
}

function toRustTemplateJson(tpl: RuleTemplate): string {
  const mappedRuleType = (t: string) => {
    switch (t) {
      case 'not_null':
      case 'regex':
      case 'min_max':
      case 'enum':
      case 'length':
      case 'conditional':
      case 'compare':
        return t;
      default:
        return 'not_null';
    }
  };
  const mappedFailure = (f: string) => {
    switch (f) {
      case 'reject_row':
      case 'coerce_null':
      case 'default_value':
      case 'keep_raw':
      case 'abort_run':
        return f;
      default:
        return 'coerce_null';
    }
  };

  const normalized = {
    id: tpl.id,
    name: tpl.name,
    version: tpl.version,
    description: tpl.description,
    createdAt: tpl.createdAt,
    updatedAt: tpl.updatedAt,
    pkColumns: tpl.pkColumns,
    dedupPolicy: tpl.dedupPolicy ?? 'none',
    customRules: tpl.customRules
      .filter((r) => r.type !== 'lookup')
      .map((r) => ({
        id: r.id,
        column: r.column,
        type: mappedRuleType(r.type),
        label: r.label,
        paramA: r.paramA,
        paramB: r.paramB ?? null,
        paramC: r.paramC ?? null,
        paramD: r.paramD ?? null,
        enabled: r.enabled,
      })),
    castRules: tpl.castRules.map((c) => ({
      column: c.column,
      renameTo: c.renameTo || '',
      sourceType: c.sourceType,
      targetType: c.targetType,
      enabled: c.enabled,
      onFailure: mappedFailure(c.onFailure),
      fillBlanks: Boolean(c.fillBlanks),
      defaultValue: c.defaultValue,
      allowLossy: c.allowLossy,
      lossyReason: c.lossyReason,
      roundingMode: c.roundingMode,
      valueMap: c.valueMap,
      trimWhitespace: c.trimWhitespace,
      collapseWhitespace: c.collapseWhitespace ?? false,
      stripCurrencyAndCommas: c.stripCurrencyAndCommas,
      decimalSeparator: c.decimalSeparator,
      parenAsNegative: c.parenAsNegative,
      padWidth: c.padWidth,
      decimalPlaces: c.decimalPlaces,
      thousandsSeparator: c.thousandsSeparator,
      prefix: c.prefix,
      suffix: c.suffix,
      dateFormat: c.dateFormat,
      customDateFormat: c.customDateFormat ?? '',
      excelDateEpoch: c.excelDateEpoch ?? '1900',
      trueTokens: c.trueTokens,
      falseTokens: c.falseTokens,
    })),
  };

  return JSON.stringify(normalized, null, 2);
}

async function convertImageBufferToSquarePng(buf: ArrayBuffer, size = 512): Promise<ArrayBuffer> {
  if (typeof document === 'undefined') {
    throw new Error('Canvas image conversion requires a browser DOM.');
  }
  const blob = new Blob([buf], { type: 'image/png' });
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Failed to acquire 2D canvas context for icon.png conversion.');
  }

  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(blob);
    ctx.drawImage(bitmap, 0, 0, size, size);
    bitmap.close?.();
  } else {
    const url = URL.createObjectURL(blob);
    try {
      await new Promise<void>((resolve, reject) => {
        const img = new Image();
        img.onload = () => {
          ctx.drawImage(img, 0, 0, size, size);
          resolve();
        };
        img.onerror = () => reject(new Error('Failed loading logo_square.png for PNG conversion.'));
        img.src = url;
      });
    } finally {
      URL.revokeObjectURL(url);
    }
  }

  const pngBlob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((b) => {
      if (b) resolve(b);
      else reject(new Error('Failed encoding icon.png from canvas.'));
    }, 'image/png');
  });
  return pngBlob.arrayBuffer();
}

function getRootPackagerToml(): string {
  return `name = "cleanquery-filescrub-desktop"
version = "0.1.0"
product-name = "CleanQuery-FileScrub"
identifier = "com.cleanquery.filescrub"
description = "High-speed local data quality, schema casting, and audit workbench"
authors = ["CleanQuery-FileScrub Team"]

out-dir = "dist"
binaries-dir = "target/release"
before-packaging-command = "cargo build --release --workspace"

icons = ["crates/cleanquery-desktop/assets/icon.png"]
resources = [
  "cleanquery-filescrub.toml",
  "sample_data",
  "templates",
]

[[binaries]]
path = "cleanquery-filescrub-desktop"
main = true

[[binaries]]
path = "cleanquery-filescrub"
main = false

[nsis]
installer-mode = "currentUser"

[wix]
languages = ["en-US"]

[macos]
minimum-system-version = "11.0"
`;
}

function getGithubReleaseWorkflowYml(): string {
  return `name: Release Installers

on:
  push:
    tags:
      - 'v*'
  workflow_dispatch:

permissions:
  contents: write

jobs:
  package-windows:
    name: Windows (.exe & .msi)
    runs-on: windows-latest
    steps:
      - name: Checkout repository
        uses: actions/checkout@v4

      - name: Install Rust toolchain
        uses: dtolnay/rust-toolchain@stable

      - name: Install cargo-packager
        uses: taiki-e/install-action@v2
        with:
          tool: cargo-packager

      - name: Build Windows installers (NSIS .exe + WiX .msi)
        shell: pwsh
        run: cargo packager --config Packager.toml --release --formats nsis --formats wix

      - name: Upload Windows artifacts
        uses: actions/upload-artifact@v4
        with:
          name: installers-windows
          path: |
            dist/**/*.exe
            dist/**/*.msi

  package-macos:
    name: macOS (\${{ matrix.label }})
    runs-on: macos-latest
    strategy:
      fail-fast: false
      matrix:
        include:
          - label: Apple Silicon
            target: aarch64-apple-darwin
            native: true
          - label: Intel
            target: x86_64-apple-darwin
            native: false
    steps:
      - name: Checkout repository
        uses: actions/checkout@v4

      - name: Install Rust toolchain
        uses: dtolnay/rust-toolchain@stable
        with:
          targets: \${{ matrix.target }}

      - name: Install cargo-packager
        uses: taiki-e/install-action@v2
        with:
          tool: cargo-packager

      - name: Build macOS .app & .dmg (Native Apple Silicon)
        if: matrix.native
        run: cargo packager --config Packager.toml --release --formats app --formats dmg

      - name: Build macOS .app & .dmg (Intel x86_64)
        if: \${{ !matrix.native }}
        run: |
          sed -e 's|binaries-dir = "target/release"|binaries-dir = "target/x86_64-apple-darwin/release"|' \\
              -e 's|before-packaging-command = "cargo build --release --workspace"|before-packaging-command = "cargo build --release --workspace --target x86_64-apple-darwin"|' \\
              Packager.toml > Packager.intel.toml
          cargo packager --config Packager.intel.toml --release --target x86_64-apple-darwin --formats app --formats dmg

      - name: Upload macOS artifacts
        uses: actions/upload-artifact@v4
        with:
          name: installers-macos-\${{ matrix.target }}
          path: dist/**/*.dmg

  publish-release:
    name: Create GitHub Release
    needs: [package-windows, package-macos]
    runs-on: ubuntu-latest
    if: startsWith(github.ref, 'refs/tags/v')
    steps:
      - name: Download packaged installers
        uses: actions/download-artifact@v4
        with:
          path: release-assets
          merge-multiple: true

      - name: Publish GitHub Release
        uses: softprops/action-gh-release@v2
        with:
          files: |
            release-assets/**/*.exe
            release-assets/**/*.msi
            release-assets/**/*.dmg
        env:
          GITHUB_TOKEN: \${{ secrets.GITHUB_TOKEN }}
`;
}

export async function exportRustProjectZip(params: {
  config: EngineConfig;
  templates: RuleTemplate[];
}): Promise<{ fileName: string; fileCount: number }> {
  const zip = new JSZip();
  const root = zip.folder('cleanquery-filescrub');
  if (!root) {
    throw new Error('Failed to initialize ZIP archive.');
  }

  root.file('Cargo.toml', getRootCargoToml());
  root.file('Packager.toml', getRootPackagerToml());
  root.file('README.md', getReadmeMd());
  root.file('cleanquery-filescrub.toml', configToToml(params.config));
  root.file('.gitignore', '/target\n/dist\n/logs\n/spill\n/quarantine\n/output\n');
  root.file('.github/workflows/release.yml', getGithubReleaseWorkflowYml());

  // Include ready-to-run starter sample + 2,000-row GOOD & BAD 5-level nested sample suite
  const sampleCsv = generateTestCsvString(250);
  root.file('sample_data/orders_sample.csv', sampleCsv);
  const sampleFileCount = await addSampleDataFolder(root, 2000);

  // Include user's saved templates (plus starter template if empty)
  const tplList = params.templates.length > 0 ? params.templates : [defaultOrdersTemplateJson()];
  const usedNames = new Set<string>();
  for (const tpl of tplList) {
    let slug = tpl.name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'template';
    while (usedNames.has(slug)) slug = `${slug}_v${tpl.version}`;
    usedNames.add(slug);
    root.file(`templates/${slug}.json`, toRustTemplateJson(tpl));
  }

  const allCrateFiles: Record<string, string> = {
    ...getCoreCrateFiles(),
    ...getConfigCrateFiles(),
    ...getAuditCrateFiles(),
    ...getFormatsCrateFiles(),
    ...getRulesCrateFiles(),
    ...getEngineCrateFiles(),
    ...getCliCrateFiles(),
    ...getDesktopCrateFiles(),
  };

  for (const [path, content] of Object.entries(allCrateFiles)) {
    root.file(path, content);
  }

  // Bundle default CleanQuery branding assets directly into the pure Rust desktop crate
  const assetMap: Array<{ url: string; dest: string }> = [
    { url: '/assets/aistudio/04_CleanQuery_LinkedIn_Article_Header_1920x1080_0d7908ed.png', dest: 'crates/cleanquery-desktop/assets/mdi_bg.png' },
    { url: '/assets/aistudio/03_CleanQuery_LinkedIn_Company_Cover_Banner_1128x191_5a2d19ed.png', dest: 'crates/cleanquery-desktop/assets/banner.png' },
    { url: '/assets/aistudio/02_CleanQuery_LinkedIn_Profile_Logo_Square_300x300_bf7f0cbb.png', dest: 'crates/cleanquery-desktop/assets/logo_horizontal.png' },
    { url: '/assets/aistudio/01_CleanQuery_Square_Vertical_Logo_300x300_f28bec0c.png', dest: 'crates/cleanquery-desktop/assets/logo_square.png' },
  ];

  let bundledAssetCount = 0;
  for (const asset of assetMap) {
    const resp = await fetch(asset.url);
    if (!resp.ok) {
      throw new Error(`Failed to bundle branding asset ${asset.url} (${resp.status})`);
    }
    const buf = await resp.arrayBuffer();
    root.file(asset.dest, buf);
    bundledAssetCount++;

    if (asset.dest.endsWith('logo_square.png')) {
      const iconPngBuf = await convertImageBufferToSquarePng(buf, 512);
      root.file('crates/cleanquery-desktop/assets/icon.png', iconPngBuf);
      bundledAssetCount++;
    }
  }

  root.file(
    'crates/cleanquery-desktop/assets/README.txt',
    [
      'CleanQuery-FileScrub Developer Branding Assets',
      '==============================================',
      'These images are compiled directly into the executable via include_bytes!',
      'so end users cannot alter or upload branding images at runtime.',
      'To update branding as a developer in RustRover, replace any file below',
      'and rebuild with `cargo run --release` or `cargo build --release`:',
      '',
      '  mdi_bg.png          -> Parent MDI workspace background (1920x1080)',
      '  banner.png          -> Cover banner for Ingest & About forms',
      '  logo_horizontal.png -> CleanQuery profile/footer logo mark',
      '  logo_square.png     -> Window/taskbar icon, top bar, and About logo mark',
      '  icon.png            -> 512x512 PNG installer/bundle icon for cargo-packager',
    ].join('\n')
  );

  const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
  const fileName = 'cleanquery-filescrub-rust.zip';
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);

  return {
    fileName,
    fileCount: Object.keys(allCrateFiles).length + 8 + sampleFileCount + bundledAssetCount + tplList.length,
  };
}
