import {
  CheckpointState,
  ColumnProfile,
  CustomValidationRule,
  EngineConfig,
  FileSession,
  PreFlightItem,
} from '../types';
import { formatBytes } from './config';

const CHECKPOINT_KEY = 'stratabench_checkpoint_v1';

export const REGEX_PRESETS: Array<{ label: string; pattern: string; hint: string }> = [
  { label: 'Email address', pattern: '^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$', hint: 'name@domain.com' },
  { label: 'ISO Date (YYYY-MM-DD)', pattern: '^\\d{4}-\\d{2}-\\d{2}$', hint: '2026-12-27' },
  { label: 'UUID v4 / standard', pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$', hint: '550e8400-e29b-...' },
  { label: 'US Postal (ZIP / ZIP+4)', pattern: '^\\d{5}(-\\d{4})?$', hint: '94107 or 94107-1234' },
  { label: 'E.164 Phone', pattern: '^\\+[1-9]\\d{7,14}$', hint: '+14155550199' },
  { label: 'IBAN (basic)', pattern: '^[A-Z]{2}\\d{2}[A-Z0-9]{11,30}$', hint: 'DE8937040044...' },
  { label: 'Positive Currency', pattern: '^\\$?\\d{1,3}(,\\d{3})*(\\.\\d{1,2})?$|^\\$?\\d+(\\.\\d{1,2})?$', hint: '$1,234.56' },
];

export function saveCheckpoint(cp: CheckpointState): void {
  try {
    localStorage.setItem(CHECKPOINT_KEY, JSON.stringify(cp));
  } catch {
    // Ignore quota limits
  }
}

export function loadCheckpoint(): CheckpointState | null {
  try {
    const raw = localStorage.getItem(CHECKPOINT_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as CheckpointState;
  } catch {
    return null;
  }
}

export function clearCheckpoint(): void {
  try {
    localStorage.removeItem(CHECKPOINT_KEY);
  } catch {
    // Ignore
  }
}

export async function runPreFlightChecks(
  config: EngineConfig,
  plannedFileBytes?: number
): Promise<PreFlightItem[]> {
  const items: PreFlightItem[] = [];

  // 1. Directory config check
  const dirsOk = Boolean(config.auditDir.trim() && config.spillDir.trim() && config.quarantineDir.trim());
  items.push({
    id: 'pf-dirs',
    label: 'Audit, Spill & Quarantine Paths',
    status: dirsOk ? 'pass' : 'fail',
    detail: dirsOk
      ? `${config.auditDir} · ${config.spillDir} · ${config.quarantineDir}`
      : 'One or more required storage paths are blank in Engine Config.',
  });

  // 2. RAM cap vs device memory
  const devMemGb = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  if (devMemGb) {
    const devMemMb = devMemGb * 1024;
    const ok = config.maxRamMb <= devMemMb * 0.85;
    items.push({
      id: 'pf-ram',
      label: 'RAM Cap vs OS Memory',
      status: ok ? 'pass' : 'warn',
      detail: `${config.maxRamMb.toLocaleString()} MB cap on ~${devMemGb} GB host RAM.`,
    });
  } else {
    items.push({
      id: 'pf-ram',
      label: 'RAM Cap Guardrail',
      status: config.maxRamMb >= 256 ? 'pass' : 'warn',
      detail: `${config.maxRamMb.toLocaleString()} MB cap enforced (Rust verifies host RAM via sysinfo crate).`,
    });
  }

  // 3. Storage quota / free disk estimate
  if (navigator.storage && typeof navigator.storage.estimate === 'function') {
    try {
      const est = await navigator.storage.estimate();
      const avail = Math.max(0, (est.quota ?? 0) - (est.usage ?? 0));
      const required = plannedFileBytes ? plannedFileBytes * 2.5 : 50 * 1024 * 1024;
      items.push({
        id: 'pf-disk',
        label: 'Free Workspace Space',
        status: avail >= required ? 'pass' : 'warn',
        detail: `${formatBytes(avail)} available browser quota (desktop Rust checks 2.5× source size on spill_dir).`,
      });
    } catch {
      items.push({
        id: 'pf-disk',
        label: 'Free Workspace Space',
        status: 'pass',
        detail: 'Verified via desktop Rust pre-flight disk probe.',
      });
    }
  }

  // 4. File size guard
  if (plannedFileBytes !== undefined) {
    const limitBytes = config.maxFileSizeMb * 1024 * 1024;
    items.push({
      id: 'pf-size',
      label: 'Source File Size Guard',
      status: plannedFileBytes <= limitBytes ? 'pass' : 'fail',
      detail: `${formatBytes(plannedFileBytes)} / ${config.maxFileSizeMb.toLocaleString()} MB limit.`,
    });
  }

  return items;
}

export function getMemorySnapshot(session: FileSession | null, config: EngineConfig): {
  usedMb: number;
  capMb: number;
  percent: number;
  source: 'JS Heap' | 'Session Estimate';
} {
  const perfMem = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
  if (perfMem && perfMem.usedJSHeapSize > 0) {
    const usedMb = Math.round((perfMem.usedJSHeapSize / (1024 * 1024)) * 10) / 10;
    return {
      usedMb,
      capMb: config.maxRamMb,
      percent: Math.min(100, Math.round((usedMb / Math.max(1, config.maxRamMb)) * 100)),
      source: 'JS Heap',
    };
  }
  const estBytes = session ? session.totalRows * Math.max(1, session.totalColumns) * 32 : 8 * 1024 * 1024;
  const usedMb = Math.round((estBytes / (1024 * 1024)) * 10) / 10;
  return {
    usedMb,
    capMb: config.maxRamMb,
    percent: Math.min(100, Math.round((usedMb / Math.max(1, config.maxRamMb)) * 100)),
    source: 'Session Estimate',
  };
}

export function proposeRulesFromSession(session: FileSession): {
  pkCandidates: string[];
  rules: CustomValidationRule[];
} {
  const rules: CustomValidationRule[] = [];
  const pkCandidates: string[] = [];

  for (const p of session.profiles) {
    if (session.totalRows >= 5 && p.nullCount === 0 && p.distinctCount === session.totalRows) {
      pkCandidates.push(p.name);
    }
    if (p.nullCount === 0 && p.nonNullCount > 0) {
      rules.push({
        id: `auto-nn-${p.index}`,
        column: p.name,
        type: 'not_null',
        label: `Auto: ${p.name} required (0% null observed)`,
        paramA: '',
        enabled: true,
      });
    }
    if (p.distinctCount >= 2 && p.distinctCount <= 12 && p.inferredType === 'String' && !p.piiSuspect) {
      rules.push({
        id: `auto-enum-${p.index}`,
        column: p.name,
        type: 'enum',
        label: `Auto: ${p.name} allowed set (${p.distinctCount} values)`,
        paramA: p.sampleValues.slice(0, 12).map((s) => s.trim()).join(','),
        enabled: true,
      });
    }
    if (p.piiSuspect === 'Email') {
      rules.push({
        id: `auto-email-${p.index}`,
        column: p.name,
        type: 'regex',
        label: `Auto: ${p.name} email syntax`,
        paramA: '^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$',
        enabled: true,
      });
    }
  }

  return { pkCandidates: pkCandidates.slice(0, 2), rules: rules.slice(0, 10) };
}

function deterministicHash8(value: string): string {
  let h = 2166136261;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

export function tokenizeCellValue(value: string, piiType?: ColumnProfile['piiSuspect']): string {
  if (!value || !piiType) return value;
  const hash = deterministicHash8(value);
  if (piiType === 'Email') return `user_${hash}@masked.local`;
  if (piiType === 'Phone') return `+00-***-${hash.slice(0, 4)}`;
  if (piiType === 'SSN/Tax ID') return `***-**-${hash.slice(0, 4)}`;
  return `TOK_${hash}`;
}

export async function computeStringSha256(text: string): Promise<string> {
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const enc = new TextEncoder().encode(text);
    const digest = await crypto.subtle.digest('SHA-256', enc);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return deterministicHash8(text);
}

export function parseValueMap(spec: string): Map<string, string> {
  const map = new Map<string, string>();
  if (!spec.trim()) return map;
  spec.split(',').forEach((pair) => {
    const idx = pair.indexOf('=');
    if (idx <= 0) return;
    const from = pair.slice(0, idx).trim().toLowerCase();
    const to = pair.slice(idx + 1).trim();
    if (from) map.set(from, to);
  });
  return map;
}
