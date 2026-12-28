import React, { useState } from 'react';
import { FORMAT_SPECS } from '../../engine/formats';

export const FormatsView: React.FC = () => {
  const [originFilter, setOriginFilter] = useState<'all' | 'requested' | 'suggested'>('all');
  const [categoryFilter, setCategoryFilter] = useState<string>('ALL');

  const categories = ['ALL', 'Columnar', 'Row / Text', 'Lakehouse Table', 'Spreadsheet', 'Embedded DB'];

  const filtered = FORMAT_SPECS.filter((f) => {
    if (originFilter === 'requested' && !f.requestedByUser) return false;
    if (originFilter === 'suggested' && f.requestedByUser) return false;
    if (categoryFilter !== 'ALL' && f.category !== categoryFilter) return false;
    return true;
  });

  const requestedCount = FORMAT_SPECS.filter((f) => f.requestedByUser).length;
  const suggestedCount = FORMAT_SPECS.filter((f) => !f.requestedByUser).length;

  return (
    <div className="max-w-6xl mx-auto px-6 py-8 space-y-6">
      <div className="space-y-2 max-w-3xl">
        <h1 className="text-[28px] font-bold tracking-tight text-slate-900 leading-tight" style={{ textWrap: 'balance' }}>
          Format Compatibility &amp; Rust Streaming Strategy
        </h1>
        <p className="text-[15px] text-slate-600 leading-relaxed">
          All {FORMAT_SPECS.length} supported formats — your initial {requestedCount} plus the {suggestedCount} newly added enterprise formats (<strong>.gz/.zst</strong>, <strong>Fixed-Width</strong>, <strong>SQLite/DuckDB</strong>, and <strong>SAS/SPSS/Stata</strong>) — paired with exact Rust crates, memory profiles, and known edge-case traps.
        </p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-0.5 bg-slate-200/70 rounded-md">
          <button
            type="button"
            onClick={() => setOriginFilter('all')}
            className={`px-3 py-1.5 text-[12px] font-medium rounded transition-colors ${
              originFilter === 'all' ? 'bg-white text-[#047857] font-semibold shadow-sm' : 'text-slate-600 hover:text-[#065f46]'
            }`}
          >
            All ({FORMAT_SPECS.length})
          </button>
          <button
            type="button"
            onClick={() => setOriginFilter('requested')}
            className={`px-3 py-1.5 text-[12px] font-medium rounded transition-colors ${
              originFilter === 'requested' ? 'bg-white text-[#047857] font-semibold shadow-sm' : 'text-slate-600 hover:text-[#065f46]'
            }`}
          >
            Initial List ({requestedCount})
          </button>
          <button
            type="button"
            onClick={() => setOriginFilter('suggested')}
            className={`px-3 py-1.5 text-[12px] font-medium rounded transition-colors ${
              originFilter === 'suggested' ? 'bg-white text-[#047857] font-semibold shadow-sm' : 'text-slate-600 hover:text-[#065f46]'
            }`}
          >
            Added to Spec ({suggestedCount})
          </button>
        </div>

        <select
          value={categoryFilter}
          onChange={(e) => setCategoryFilter(e.target.value)}
          className="px-3 py-1.5 text-[12px] border border-slate-300 rounded-md bg-white text-slate-800"
        >
          {categories.map((c) => (
            <option key={c} value={c}>
              {c === 'ALL' ? 'All categories' : c}
            </option>
          ))}
        </select>
      </div>

      <div className="bg-white border border-slate-200 rounded-md overflow-x-auto">
        <table className="w-full text-left border-collapse text-[13px]">
          <thead>
            <tr className="bg-emerald-50/50 border-b border-emerald-200/80 text-[12px] text-[#065f46]">
              <th className="py-2.5 px-4 font-medium">Format</th>
              <th className="py-2.5 px-3 font-medium">Rust Crate(s)</th>
              <th className="py-2.5 px-3 font-medium">Streaming &amp; 5 GB</th>
              <th className="py-2.5 px-3 font-medium">Notes</th>
              <th className="py-2.5 px-4 font-medium">Key Pitfalls to Handle</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {filtered.map((f) => (
              <tr key={f.id} className="hover:bg-emerald-50/40 align-top">
                <td className="py-3 px-4 min-w-[180px]">
                  <div className="font-semibold text-slate-900">{f.name}</div>
                  <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                    {f.extensions.join(', ')}
                    {!f.requestedByUser && <span className="text-emerald-700 font-sans font-medium"> · Added</span>}
                  </div>
                  <div className="text-[11px] text-slate-400 mt-0.5">{f.category}</div>
                </td>
                <td className="py-3 px-3 font-mono text-[11.5px] text-slate-800 min-w-[170px]">
                  {f.rustCrate}
                  {f.magicBytes && (
                    <div className="text-[10.5px] text-slate-500 mt-1">Magic: {f.magicBytes}</div>
                  )}
                </td>
                <td className="py-3 px-3 whitespace-nowrap">
                  <div
                    className={`text-[12px] font-medium ${
                      f.fiveGbReady === 'Yes'
                        ? 'text-emerald-700'
                        : f.fiveGbReady === 'With caveats'
                        ? 'text-amber-700'
                        : 'text-red-700'
                    }`}
                  >
                    {f.fiveGbReady === 'Yes' ? 'Ready for 5 GB' : f.fiveGbReady}
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">{f.streaming}</div>
                  <div className="text-[11px] text-slate-400">RAM: {f.memoryProfile}</div>
                </td>
                <td className="py-3 px-3 text-slate-700 leading-relaxed max-w-xs">{f.notes}</td>
                <td className="py-3 px-4 text-slate-600 leading-relaxed max-w-xs">{f.gotchas}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
