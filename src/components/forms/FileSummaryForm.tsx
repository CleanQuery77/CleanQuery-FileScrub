import React, { useState } from 'react';
import { FileSession } from '../../types';
import { formatBytes } from '../../engine/config';
import { tokenizeCellValue } from '../../engine/governance';
import { audit } from '../../engine/audit';

const formAudit = audit.forForm('FileSummary');

interface FileSummaryFormProps {
  session: FileSession | null;
}

export const FileSummaryForm: React.FC<FileSummaryFormProps> = ({ session }) => {
  const [tab, setTab] = useState<'columns' | 'preview'>('columns');
  const [search, setSearch] = useState('');
  const [maskPii, setMaskPii] = useState(true);

  if (!session) {
    return (
      <div className="py-12 text-center space-y-2">
        <p className="text-slate-700 font-medium">No active file loaded. Summary reads directly from the cached single-pass session.</p>
        <p className="text-slate-500 italic">Open <strong>File → Ingest &amp; Queue</strong> from the top MDI menu bar to load a dataset.</p>
      </div>
    );
  }

  const filteredProfiles = session.profiles.filter((p) =>
    p.name.toLowerCase().includes(search.toLowerCase()) || p.inferredType.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="space-y-4 text-[13px]">
      {/* Key File Metadata Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-x-4 gap-y-2 pb-3 border-b border-slate-200">
        <div>
          <div className="text-[11px] text-slate-500">Rows</div>
          <div className="font-mono text-[14px] font-medium text-slate-900 tabular-nums">
            {session.isTextParsed ? session.totalRows.toLocaleString() : 'Native Rust'}
          </div>
        </div>
        <div>
          <div className="text-[11px] text-slate-500">Columns</div>
          <div className="font-mono text-[14px] font-medium text-slate-900 tabular-nums">
            {session.totalColumns}
          </div>
        </div>
        <div>
          <div className="text-[11px] text-slate-500">Size</div>
          <div className="font-mono text-[14px] font-medium text-slate-900 tabular-nums">
            {formatBytes(session.fileSizeBytes)}
          </div>
        </div>
        <div>
          <div className="text-[11px] text-slate-500">Delimiter</div>
          <div className="font-mono text-[14px] font-medium text-slate-900">{session.delimiter}</div>
        </div>
        <div>
          <div className="text-[11px] text-slate-500">Line Ending</div>
          <div className="font-mono text-[14px] font-medium text-slate-900">{session.lineEnding}</div>
        </div>
        <div>
          <div className="text-[11px] text-slate-500">Ingest Time</div>
          <div className="font-mono text-[14px] font-medium text-slate-900 tabular-nums">{session.elapsedMs} ms</div>
        </div>
      </div>

      {!session.isTextParsed ? (
        <div className="p-4 bg-slate-50 border border-slate-200 rounded-md space-y-2">
          <div className="font-semibold text-slate-900">Binary / Lakehouse Container Detected</div>
          <p className="text-slate-600 leading-relaxed">
            {session.encodingNote} Observed header magic bytes: <span className="font-mono text-slate-800">{session.magicBytesHex}</span>.
          </p>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-1 p-0.5 bg-slate-100 rounded-md">
              <button
                type="button"
                onClick={() => {
                  if (tab !== 'columns') {
                    formAudit.action('Switched File Summary tab: "preview" → "columns".');
                    setTab('columns');
                  }
                }}
                className={`px-3 py-1 text-[12px] font-medium rounded transition-colors ${
                  tab === 'columns' ? 'bg-white text-[#047857] font-semibold shadow-sm' : 'text-slate-600 hover:text-[#065f46]'
                }`}
              >
                Column Profile ({session.totalColumns})
              </button>
              <button
                type="button"
                onClick={() => {
                  if (tab !== 'preview') {
                    formAudit.action('Switched File Summary tab: "columns" → "preview".');
                    setTab('preview');
                  }
                }}
                className={`px-3 py-1 text-[12px] font-medium rounded transition-colors ${
                  tab === 'preview' ? 'bg-white text-[#047857] font-semibold shadow-sm' : 'text-slate-600 hover:text-[#065f46]'
                }`}
              >
                Raw Row Preview (first 25)
              </button>
            </div>
            {tab === 'columns' ? (
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Filter columns..."
                className="px-2.5 py-1.5 text-[12px] border border-slate-200 rounded-md bg-white text-slate-800 focus:outline-none focus:border-[#10B981] focus:ring-2 focus:ring-[#10B981]/25 w-52"
              />
            ) : (
              <label className="inline-flex items-center gap-2 text-[12px] text-slate-700 cursor-pointer">
                <input
                  type="checkbox"
                  checked={maskPii}
                  onChange={(e) => {
                    setMaskPii(e.target.checked);
                    formAudit.action(`Toggled PII masking in raw preview: ${String(maskPii)} → ${String(e.target.checked)}.`);
                  }}
                  className="rounded border-slate-300 accent-[#047857]"
                />
                <span>Mask detected PII in preview</span>
              </label>
            )}
          </div>

          {tab === 'columns' ? (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-emerald-50/50 border-b border-emerald-200/80 text-[12px] text-[#065f46]">
                    <th className="py-2 pl-2 pr-3 font-medium">#</th>
                    <th className="py-2 pr-3 font-medium">Header</th>
                    <th className="py-2 pr-3 font-medium">Inferred Type</th>
                    <th className="py-2 pr-3 font-medium text-right">Nulls</th>
                    <th className="py-2 pr-3 font-medium text-right">Distinct</th>
                    <th className="py-2 pr-3 font-medium text-right">Length Range</th>
                    <th className="py-2 font-medium">Sample Values / Notes</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredProfiles.map((p) => (
                    <tr key={p.name} className="hover:bg-emerald-50/40">
                      <td className="py-2 pl-2 pr-3 font-mono text-[12px] text-slate-400 tabular-nums">{p.index + 1}</td>
                      <td className="py-2 pr-3 font-mono font-medium text-slate-900">
                        {p.name}
                        {p.piiSuspect && (
                          <span className="ml-2 text-[11px] font-sans text-amber-700 font-medium">
                            ({p.piiSuspect})
                          </span>
                        )}
                      </td>
                      <td className="py-2 pr-3 font-mono text-[12px] text-slate-700">{p.inferredType}</td>
                      <td
                        className={`py-2 pr-3 font-mono text-[12px] text-right tabular-nums ${
                          p.nullCount > 0 ? 'text-amber-700 font-medium' : 'text-slate-500'
                        }`}
                      >
                        {p.nullCount.toLocaleString()}
                      </td>
                      <td className="py-2 pr-3 font-mono text-[12px] text-right text-slate-700 tabular-nums">
                        {p.distinctCount.toLocaleString()}
                      </td>
                      <td className="py-2 pr-3 font-mono text-[12px] text-right text-slate-500 tabular-nums">
                        {p.minLength}–{p.maxLength}
                      </td>
                      <td className="py-2 text-[12px] font-mono text-slate-600 truncate max-w-xs">
                        {p.sampleValues.slice(0, 3).join(', ') || '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="overflow-x-auto border border-slate-200 rounded-md">
              <table className="w-full text-left border-collapse text-[12px]">
                <thead>
                  <tr className="bg-emerald-50/50 border-b border-emerald-200/80 text-[#065f46]">
                    <th className="py-1.5 px-2 font-mono font-medium text-[#065f46]/70">Row</th>
                    {session.headers.map((h) => (
                      <th key={h} className="py-1.5 px-2 font-mono font-medium whitespace-nowrap">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                  {session.rows.slice(0, 25).map((row, idx) => (
                    <tr key={idx} className="hover:bg-emerald-50/40">
                      <td className="py-1.5 px-2 text-slate-400">{idx + 2}</td>
                      {row.map((cell, ci) => {
                        const piiType = session.profiles[ci]?.piiSuspect;
                        const displayVal = maskPii && piiType ? tokenizeCellValue(cell, piiType) : cell;
                        return (
                          <td key={ci} className="py-1.5 px-2 whitespace-nowrap text-slate-800 max-w-[180px] truncate">
                            {displayVal === '' ? <span className="text-slate-300">∅</span> : displayVal}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
};
