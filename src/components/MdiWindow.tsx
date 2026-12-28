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
      <div className="flex items-center justify-between gap-3 px-4 py-2.5 border-b select-none shrink-0 bg-[#047857] text-white border-[#065f46]">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-6 h-6 rounded-[3px] bg-white border border-white/70 overflow-hidden shrink-0 flex items-center justify-center p-0.5">
            <img
              src="/assets/aistudio/Logo_Square_-_Cropped-no-metadata_91eea6a4.jpg"
              alt=""
              className="w-full h-full object-contain"
            />
          </div>
          <h2 className="text-[16px] font-semibold tracking-tight truncate">{win.title}</h2>
        </div>

        <button
          type="button"
          title="Close form"
          onClick={() => onClose(win.id)}
          className="p-1.5 rounded transition-colors hover:bg-red-600 text-emerald-50 hover:text-white border border-transparent hover:border-white/40"
        >
          <X className="w-4 h-4" />
        </button>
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
      <div className="flex-1 overflow-auto p-6 bg-white mdi-form-body">{children}</div>
    </section>
  );
};
