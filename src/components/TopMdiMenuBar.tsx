import React, { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, FileArchive } from 'lucide-react';
import { FormId, TopView } from '../types';

interface TopMdiMenuBarProps {
  topView: TopView;
  auditCount: number;
  logoUrl: string;
  exportingRust: boolean;
  onSelectTopView: (view: TopView) => void;
  onOpenForm: (id: FormId) => void;
  onExportRustProject: () => void;
}

type MenuKey = 'file' | 'validation' | 'output' | 'governance' | 'views' | 'about';

export const TopMdiMenuBar: React.FC<TopMdiMenuBarProps> = ({
  topView,
  auditCount,
  logoUrl,
  exportingRust,
  onSelectTopView,
  onOpenForm,
  onExportRustProject,
}) => {
  const [openMenu, setOpenMenu] = useState<MenuKey | null>(null);
  const barRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const onDocDown = (e: MouseEvent) => {
      if (barRef.current && !barRef.current.contains(e.target as Node)) {
        setOpenMenu(null);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenu(null);
    };
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  const runAndClose = (fn: () => void) => {
    setOpenMenu(null);
    fn();
  };

  const triggerClass = (key: MenuKey) =>
    `inline-flex items-center gap-1 px-2.5 py-1.5 text-[13.5px] font-semibold rounded-md border transition-colors whitespace-nowrap shrink-0 ${
      openMenu === key
        ? 'bg-[#065f46] text-white border-[#10B981]'
        : 'text-white/95 border-transparent hover:bg-[#065f46] hover:border-[#10B981]/80'
    }`;

  const itemClass =
    'w-full flex items-center justify-between gap-3 px-3 py-2 text-[13.5px] font-medium text-slate-800 hover:bg-emerald-50 hover:text-[#047857] rounded transition-colors text-left whitespace-nowrap';

  return (
    <header
      ref={barRef}
      className="min-h-14 flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 px-4 py-1.5 bg-[#047857] border-b-2 border-[#10B981] shrink-0 relative z-40 shadow-sm"
    >
      {/* Left: Developer-managed Brand Logo + Top MDI Menus (no Window menu) */}
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 min-w-0">
        <button
          type="button"
          onClick={() => runAndClose(() => onSelectTopView('workbench'))}
          className="flex items-center gap-2.5 shrink-0 cursor-pointer group"
          aria-label="CleanQuery-FileScrub Home"
        >
          <div className="h-9 w-9 p-0.5 bg-white rounded-md border border-[#10B981] flex items-center justify-center shadow-sm overflow-hidden shrink-0">
            <img
              src={logoUrl}
              alt="CleanQuery"
              className="h-full w-full object-contain"
            />
          </div>
          <div className="flex flex-col leading-none text-left">
            <span className="text-[14px] font-bold tracking-tight text-white group-hover:text-emerald-100">
              CleanQuery
            </span>
            <span className="text-[10.5px] font-semibold tracking-wide text-emerald-200/95">
              FileScrub
            </span>
          </div>
        </button>

        <nav className="flex flex-wrap items-center gap-0.5" aria-label="Primary MDI Menu">
          {/* File Menu */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setOpenMenu((m) => (m === 'file' ? null : 'file'))}
              className={triggerClass('file')}
            >
              File
              <ChevronDown className="w-3.5 h-3.5 opacity-80" />
            </button>
            {openMenu === 'file' && (
              <div className="absolute left-0 top-full mt-1.5 w-64 bg-white border border-[#047857]/40 rounded-md shadow-xl p-1.5 space-y-0.5 z-50">
                <button type="button" className={itemClass} onClick={() => runAndClose(() => onOpenForm('ingest'))}>
                  <span>Ingest &amp; Queue</span>
                </button>
                <button type="button" className={itemClass} onClick={() => runAndClose(() => onOpenForm('health'))}>
                  <span>File Health Check</span>
                </button>
                <button type="button" className={itemClass} onClick={() => runAndClose(() => onOpenForm('summary'))}>
                  <span>File Summary &amp; Profile</span>
                </button>
              </div>
            )}
          </div>

          {/* Validation Menu */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setOpenMenu((m) => (m === 'validation' ? null : 'validation'))}
              className={triggerClass('validation')}
            >
              Validation
              <ChevronDown className="w-3.5 h-3.5 opacity-80" />
            </button>
            {openMenu === 'validation' && (
              <div className="absolute left-0 top-full mt-1.5 w-64 bg-white border border-[#047857]/40 rounded-md shadow-xl p-1.5 space-y-0.5 z-50">
                <button type="button" className={itemClass} onClick={() => runAndClose(() => onOpenForm('pk_checks'))}>
                  <span>Primary Key &amp; Custom Checks</span>
                </button>
                <button type="button" className={itemClass} onClick={() => runAndClose(() => onOpenForm('schema_cast'))}>
                  <span>Schema &amp; Type Casting</span>
                </button>
              </div>
            )}
          </div>

          {/* Output Menu */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setOpenMenu((m) => (m === 'output' ? null : 'output'))}
              className={triggerClass('output')}
            >
              Output
              <ChevronDown className="w-3.5 h-3.5 opacity-80" />
            </button>
            {openMenu === 'output' && (
              <div className="absolute left-0 top-full mt-1.5 w-56 bg-white border border-[#047857]/40 rounded-md shadow-xl p-1.5 space-y-0.5 z-50">
                <button type="button" className={itemClass} onClick={() => runAndClose(() => onOpenForm('export'))}>
                  <span>Export Cleaned File</span>
                </button>
                <button type="button" className={itemClass} onClick={() => runAndClose(() => onOpenForm('report'))}>
                  <span>Overall Run Report</span>
                </button>
              </div>
            )}
          </div>

          {/* Governance Menu */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setOpenMenu((m) => (m === 'governance' ? null : 'governance'))}
              className={triggerClass('governance')}
            >
              Governance
              <ChevronDown className="w-3.5 h-3.5 opacity-80" />
            </button>
            {openMenu === 'governance' && (
              <div className="absolute left-0 top-full mt-1.5 w-56 bg-white border border-[#047857]/40 rounded-md shadow-xl p-1.5 space-y-0.5 z-50">
                <button type="button" className={itemClass} onClick={() => runAndClose(() => onOpenForm('audit'))}>
                  <span>Audit Log Viewer</span>
                  <span className="font-mono text-[12px] text-[#047857]">{auditCount}</span>
                </button>
                <button type="button" className={itemClass} onClick={() => runAndClose(() => onOpenForm('config'))}>
                  <span>Engine Config</span>
                </button>
              </div>
            )}
          </div>

          {/* Docs / Views Menu */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setOpenMenu((m) => (m === 'views' ? null : 'views'))}
              className={triggerClass('views')}
            >
              Docs
              <ChevronDown className="w-3.5 h-3.5 opacity-80" />
            </button>
            {openMenu === 'views' && (
              <div className="absolute left-0 top-full mt-1.5 w-52 bg-white border border-[#047857]/40 rounded-md shadow-xl p-1.5 space-y-0.5 z-50">
                {(
                  [
                    { id: 'workbench', label: 'MDI Workbench' },
                    { id: 'architecture', label: 'Architecture' },
                    { id: 'formats', label: 'Formats' },
                    { id: 'stack', label: 'Stack & Risks' },
                  ] as const
                ).map((v) => (
                  <button
                    key={v.id}
                    type="button"
                    className={itemClass}
                    onClick={() => runAndClose(() => onSelectTopView(v.id))}
                  >
                    <span>{v.label}</span>
                    {topView === v.id && <Check className="w-3.5 h-3.5 text-[#047857] shrink-0" />}
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* About Menu */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setOpenMenu((m) => (m === 'about' ? null : 'about'))}
              className={triggerClass('about')}
            >
              About
              <ChevronDown className="w-3.5 h-3.5 opacity-80" />
            </button>
            {openMenu === 'about' && (
              <div className="absolute left-0 top-full mt-1.5 w-72 bg-white border border-[#047857]/40 rounded-md shadow-xl p-1.5 space-y-0.5 z-50">
                <button type="button" className={itemClass} onClick={() => runAndClose(() => onOpenForm('about_app'))}>
                  <span>About CleanQuery-FileScrub</span>
                </button>
                <button type="button" className={itemClass} onClick={() => runAndClose(() => onOpenForm('about_us'))}>
                  <span>About Us</span>
                </button>
                <div className="my-1 border-t border-slate-100" />
                <button type="button" className={itemClass} onClick={() => runAndClose(() => onOpenForm('about_architecture'))}>
                  <span>Architecture</span>
                </button>
                <button type="button" className={itemClass} onClick={() => runAndClose(() => onOpenForm('about_file_types'))}>
                  <span>Supported File Types</span>
                </button>
                <button type="button" className={itemClass} onClick={() => runAndClose(() => onOpenForm('about_help'))}>
                  <span>Screen Help Guide</span>
                </button>
              </div>
            )}
          </div>
        </nav>
      </div>

      {/* Right: Export Rust Project */}
      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          disabled={exportingRust}
          onClick={onExportRustProject}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-[13px] font-semibold text-white bg-[#10B981] hover:bg-[#059669] border border-white/85 rounded-md transition-colors disabled:opacity-50 whitespace-nowrap"
        >
          <FileArchive className="w-4 h-4 shrink-0" />
          <span>{exportingRust ? 'Packaging ZIP...' : 'Export Rust'}</span>
        </button>
      </div>
    </header>
  );
};
