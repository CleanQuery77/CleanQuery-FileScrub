import React from 'react';
import { X } from 'lucide-react';
import { FileSession, MdiWindowState } from '../types';
import { formatBytes } from '../engine/config';

interface MdiWindowProps {
  win: MdiWindowState;
  session: FileSession | null;
  onClose: (id: MdiWindowState['id']) => void;
  children: React.ReactNode;
}

export const MdiWindow: React.FC<MdiWindowProps> = ({
  win,
  session,
  onClose,
  children,
}) => {
  if (!win.isOpen) return null;

  return (
    <section
      aria-label={win.title}
      className="absolute inset-2 z-20 flex flex-col bg-white border-2 border-[#047857] rounded-md overflow-hidden shadow-2xl shadow-slate-950/35 ring-1 ring-[#10B981]/50"
    >
      {/* Maximized Child Form Title Bar (menu-only navigation; no minimize/restore/drag) */}
      <div className="flex items-center justify-between gap-3 px-4 py-2 border-b select-none shrink-0 bg-[#047857] text-white border-[#065f46]">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-7 h-7 rounded-[4px] bg-white border border-white/80 overflow-hidden shrink-0 flex items-center justify-center p-0.5 shadow-sm">
            <img
              src="/assets/aistudio/01_CleanQuery_Square_Vertical_Logo_300x300_f28bec0c.png"
              alt="CleanQuery"
              className="w-full h-full object-contain"
            />
          </div>
          <h2 className="text-[16px] font-semibold tracking-tight truncate">{win.title}</h2>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <span className="hidden md:inline text-[11px] font-medium tracking-wide text-emerald-100/90">
            CleanQuery · Clean Data. Clear Answers.
          </span>
          <button
            type="button"
            title="Close form"
            onClick={() => onClose(win.id)}
            className="p-1.5 rounded transition-colors hover:bg-red-600 text-emerald-50 hover:text-white border border-transparent hover:border-white/40"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Persistent Active File Strip */}
      <div className="flex items-center justify-between gap-4 px-4 py-2 bg-emerald-50/40 border-b border-emerald-200/70 text-[13px] text-slate-600 shrink-0 min-w-0">
        <div className="flex items-center gap-2 min-w-0 truncate">
          <span className="font-semibold text-[#065f46] shrink-0">Active file:</span>
          {session ? (
            <span className="font-mono text-slate-900 truncate tabular-nums">
              {session.fileName}
            </span>
          ) : (
            <span className="text-slate-400 italic">No file loaded</span>
          )}
        </div>
        {session && (
          <div className="hidden sm:flex items-center gap-2 shrink-0 text-[12px] font-mono tabular-nums text-slate-500">
            <span>{session.formatLabel}</span>
            <span aria-hidden="true">·</span>
            <span>{formatBytes(session.fileSizeBytes)}</span>
            {session.isTextParsed && (
              <>
                <span aria-hidden="true">·</span>
                <span>{session.totalRows.toLocaleString()} rows</span>
                <span aria-hidden="true">·</span>
                <span>{session.totalColumns} cols</span>
              </>
            )}
          </div>
        )}
      </div>

      {/* Maximized Scrollable Form Body (scaled via CSS vars from Engine Config) */}
      <div className="flex-1 overflow-auto p-6 pb-32 bg-white mdi-form-body">{children}</div>

      {/* Consistent Form Branding Footer */}
      <div className="h-9 px-4 pr-36 bg-[#f8fafc] border-t border-emerald-200/80 flex items-center justify-between gap-3 shrink-0 overflow-hidden">
        <div className="flex items-center gap-2 min-w-0">
          <img
            src="/assets/aistudio/02_CleanQuery_LinkedIn_Profile_Logo_Square_300x300_bf7f0cbb.png"
            alt="CleanQuery"
            className="w-5 h-5 object-contain rounded-sm bg-white border border-slate-200 shrink-0"
          />
          <span className="text-[11.5px] font-semibold text-[#065f46] truncate">
            CleanQuery-FileScrub
          </span>
          <span className="hidden sm:inline text-[11px] text-slate-400">·</span>
          <span className="hidden sm:inline text-[11px] text-slate-500 truncate">
            Clean Data. Clear Answers.
          </span>
        </div>
        <a
          href="https://www.linkedin.com/company/cleanquery/"
          target="_blank"
          rel="noopener noreferrer"
          className="text-[11px] font-medium text-[#047857] hover:underline whitespace-nowrap shrink-0"
        >
          LinkedIn
        </a>
      </div>

      {/* Prominent Bottom-Right Square Logo Badge (all forms) */}
      <div className="pointer-events-none select-none absolute bottom-2 right-3 z-30 w-[124px] h-[124px] rounded-lg bg-white border-2 border-[#047857] p-1.5 shadow-xl flex items-center justify-center">
        <img
          src="/assets/aistudio/01_CleanQuery_Square_Vertical_Logo_300x300_f28bec0c.png"
          alt="CleanQuery Square Branding"
          className="w-full h-full object-contain"
        />
      </div>
    </section>
  );
};
