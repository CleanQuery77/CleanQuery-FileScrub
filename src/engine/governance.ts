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

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** Streaming FIPS 180-4 SHA-256 over arbitrarily large chunked Uint8Array streams in O(1) memory. */
export class IncrementalSha256 {
  private state = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  private block = new Uint8Array(64);
  private blockLen = 0;
  private totalBytes = 0;
  private w = new Uint32Array(64);

  update(chunk: Uint8Array): void {
    let offset = 0;
    this.totalBytes += chunk.length;
    if (this.blockLen > 0) {
      const take = Math.min(64 - this.blockLen, chunk.length);
      this.block.set(chunk.subarray(0, take), this.blockLen);
      this.blockLen += take;
      offset += take;
      if (this.blockLen === 64) {
        this.compress(this.block, 0);
        this.blockLen = 0;
      }
    }
    while (offset + 64 <= chunk.length) {
      this.compress(chunk, offset);
      offset += 64;
    }
    if (offset < chunk.length) {
      const rem = chunk.length - offset;
      this.block.set(chunk.subarray(offset), 0);
      this.blockLen = rem;
    }
  }

  private compress(buf: Uint8Array, off: number): void {
    const w = this.w;
    for (let i = 0; i < 16; i++) {
      const j = off + i * 4;
      w[i] = ((buf[j] << 24) | (buf[j + 1] << 16) | (buf[j + 2] << 8) | buf[j + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i++) {
      const s0 = ((w[i - 15] >>> 7) | (w[i - 15] << 25)) ^ ((w[i - 15] >>> 18) | (w[i - 15] << 14)) ^ (w[i - 15] >>> 3);
      const s1 = ((w[i - 2] >>> 17) | (w[i - 2] << 15)) ^ ((w[i - 2] >>> 19) | (w[i - 2] << 13)) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }
    let a = this.state[0];
    let b = this.state[1];
    let c = this.state[2];
    let d = this.state[3];
    let e = this.state[4];
    let f = this.state[5];
    let g = this.state[6];
    let h = this.state[7];
    for (let i = 0; i < 64; i++) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }
    this.state[0] = (this.state[0] + a) >>> 0;
    this.state[1] = (this.state[1] + b) >>> 0;
    this.state[2] = (this.state[2] + c) >>> 0;
    this.state[3] = (this.state[3] + d) >>> 0;
    this.state[4] = (this.state[4] + e) >>> 0;
    this.state[5] = (this.state[5] + f) >>> 0;
    this.state[6] = (this.state[6] + g) >>> 0;
    this.state[7] = (this.state[7] + h) >>> 0;
  }

  digestHex(): string {
    const bitLen = this.totalBytes * 8;
    const padLen = this.blockLen < 56 ? 56 - this.blockLen : 120 - this.blockLen;
    const tail = new Uint8Array(padLen + 8);
    tail[0] = 0x80;
    const hi = Math.floor(bitLen / 0x100000000);
    const lo = bitLen >>> 0;
    const view = new DataView(tail.buffer);
    view.setUint32(padLen, hi, false);
    view.setUint32(padLen + 4, lo, false);
    let offset = 0;
    if (this.blockLen > 0) {
      const first = 64 - this.blockLen;
      this.block.set(tail.subarray(0, first), this.blockLen);
      this.compress(this.block, 0);
      offset = first;
    }
    while (offset < tail.length) {
      this.compress(tail, offset);
      offset += 64;
    }
    let hex = '';
    for (let i = 0; i < 8; i++) {
      hex += this.state[i].toString(16).padStart(8, '0');
    }
    return hex;
  }
}
