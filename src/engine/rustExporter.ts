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
      sourceType: c.sourceType,
      targetType: c.targetType,
      enabled: c.enabled,
      onFailure: mappedFailure(c.onFailure),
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
      trueTokens: c.trueTokens,
      falseTokens: c.falseTokens,
    })),
  };

  return JSON.stringify(normalized, null, 2);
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
  root.file('README.md', getReadmeMd());
  root.file('cleanquery-filescrub.toml', configToToml(params.config));
  root.file('.gitignore', '/target\n/logs\n/spill\n/quarantine\n/output\n');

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
    { url: '/assets/aistudio/image_8c1f3dbe-no-metadata_ff3e983f.jpg', dest: 'crates/cleanquery-desktop/assets/mdi_bg.jpg' },
    { url: '/assets/aistudio/CleanQueryBanner_logo_left_-no-metadata_69a080be.jpg', dest: 'crates/cleanquery-desktop/assets/banner.jpg' },
    { url: '/assets/aistudio/CleanQuery-no-metadata_90e8bca9.png', dest: 'crates/cleanquery-desktop/assets/logo_horizontal.png' },
    { url: '/assets/aistudio/Logo_Square_-_Cropped-no-metadata_91eea6a4.jpg', dest: 'crates/cleanquery-desktop/assets/logo_square.jpg' },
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
      '  mdi_bg.jpg          -> Parent MDI workspace background',
      '  banner.jpg          -> About CleanQuery-FileScrub & About Us hero banner',
      '  logo_horizontal.png -> Top menu bar brand logo',
      '  logo_square.jpg     -> Window/taskbar icon and About logo mark',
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
    fileCount: Object.keys(allCrateFiles).length + 6 + sampleFileCount + bundledAssetCount + tplList.length,
  };
}
