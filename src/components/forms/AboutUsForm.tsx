import React from 'react';
import { ShieldCheck } from 'lucide-react';

const BANNER_URL = '/assets/aistudio/CleanQueryBanner_logo_left_-no-metadata_69a080be.jpg';
const HERO_URL = '/assets/aistudio/image_8c1f3dbe-no-metadata_ff3e983f.jpg';
const LOGO_URL = '/assets/aistudio/Logo_Square_-_Cropped-no-metadata_91eea6a4.jpg';

export const AboutAppForm: React.FC = () => (
  <div className="max-w-4xl space-y-6 text-slate-800">
    <div className="rounded-md overflow-hidden border-2 border-[#10B981] shadow-sm bg-[#06281f]">
      <img
        src={BANNER_URL}
        alt="CleanQuery-FileScrub Banner"
        className="w-full h-40 object-cover object-left"
      />
    </div>

    <div className="flex flex-wrap items-center gap-5">
      <div className="w-24 h-24 rounded-md bg-white border-2 border-[#047857] p-2 shrink-0 flex items-center justify-center shadow-sm">
        <img src={LOGO_URL} alt="CleanQuery Logo" className="w-full h-full object-contain" />
      </div>
      <div className="space-y-1.5 min-w-0">
        <h3 className="text-[24px] font-bold text-[#047857] tracking-tight leading-tight">
          CleanQuery-FileScrub
        </h3>
        <p className="font-semibold text-slate-800">
          Version 0.1.0 · Pure Rust Native Windows MDI Workbench
        </p>
        <p className="text-slate-600">
          Built with <span className="font-mono">eframe / egui / rfd</span> — zero Node.js, WebView, or JavaScript runtime required.
        </p>
        <div className="inline-flex items-center gap-2 font-medium text-[#065f46] pt-1">
          <ShieldCheck className="w-4 h-4 text-[#10B981]" />
          <span>Config-Governed · Tamper-Evident SHA-256 Hash-Chain Audited</span>
        </div>
      </div>
    </div>

    <div className="rounded-md bg-emerald-50/70 border border-[#10B981]/60 p-5 space-y-2.5">
      <h4 className="font-bold text-[#065f46] text-[1.1em]">Core Capabilities</h4>
      <ul className="space-y-1.5 text-slate-700 list-disc pl-5">
        <li>Single-file read &amp; profiling with magic-byte sniffing and SHA-256 fingerprinting.</li>
        <li>Composite Primary Key checks, deduplication policies, and custom validation rules.</li>
        <li>Lossy-safe type casting with explicit approval reasons and live 6-row preview.</li>
        <li>Atomic temp-file + fsync + rename exports with manifest sidecars and quarantine CSV.</li>
        <li>Tamper-evident append-only audit logs with rolling SHA-256 hash-chain verification.</li>
      </ul>
    </div>
  </div>
);

export const AboutUsForm: React.FC = () => (
  <div className="max-w-4xl space-y-6 text-slate-800">
    <div className="rounded-md overflow-hidden border-2 border-[#10B981] shadow-sm bg-[#06281f]">
      <img src={HERO_URL} alt="CleanQuery-FileScrub Hero" className="w-full h-44 object-cover" />
    </div>

    <div className="flex flex-wrap items-center gap-5">
      <div className="w-24 h-24 rounded-md bg-white border-2 border-[#047857] p-2 shrink-0 flex items-center justify-center shadow-sm">
        <img src={LOGO_URL} alt="CleanQuery Logo" className="w-full h-full object-contain" />
      </div>
      <div className="space-y-1.5 min-w-0">
        <h3 className="text-[24px] font-bold text-[#047857] tracking-tight leading-tight">
          About Us
        </h3>
        <p className="font-semibold text-slate-800">CleanQuery-FileScrub Engineering Team</p>
        <p className="text-slate-600">
          Reliable, auditable, local-first data quality tooling built for Windows enterprises.
        </p>
      </div>
    </div>

    <div className="rounded-md bg-emerald-50/70 border border-[#10B981]/60 p-5 space-y-2">
      <h4 className="font-bold text-[#065f46] text-[1.1em]">Our Mission</h4>
      <p className="text-slate-700 leading-relaxed">
        CleanQuery-FileScrub empowers analysts and data engineers to inspect, validate, standardize,
        and export critical datasets locally — with full schema governance, explicit lossy-cast
        approvals, and verifiable SHA-256 audit trails.
      </p>
    </div>
  </div>
);
