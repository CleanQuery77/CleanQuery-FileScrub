import React, { useState } from 'react';
import { FileSession } from '../../types';
import { audit } from '../../engine/audit';

const formAudit = audit.forForm('HealthCheck');

interface HealthCheckFormProps {
  session: FileSession | null;
}

export const HealthCheckForm: React.FC<HealthCheckFormProps> = ({ session }) => {
  const [filter, setFilter] = useState<'all' | 'pass' | 'warn' | 'fail'>('all');

  if (!session) {
    return (
      <div className="py-12 text-center space-y-2">
        <p className="text-slate-700 font-medium">Load a file once to inspect encoding, schema, structure, and integrity checks.</p>
        <p className="text-slate-500 italic">Open <strong>File → Ingest &amp; Queue</strong> from the top MDI menu bar to load a dataset.</p>
      </div>
    );
  }

  const passCount = session.healthChecks.filter((h) => h.status === 'pass').length;
  const warnCount = session.healthChecks.filter((h) => h.status === 'warn').length;
  const failCount = session.healthChecks.filter((h) => h.status === 'fail').length;
  const items = session.healthChecks.filter((h) => filter === 'all' || h.status === filter);

  return (
    <div className="space-y-4 text-[13px]">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
        <div className="flex items-center gap-4 text-[13px] tabular-nums">
          <span className="font-medium text-emerald-700">{passCount} Passed</span>
          <span className="text-slate-300">/</span>
          <span className="font-medium text-amber-700">{warnCount} Warnings</span>
          <span className="text-slate-300">/</span>
          <span className="font-medium text-red-700">{failCount} Failed</span>
        </div>

        <div className="flex items-center gap-1 p-0.5 bg-slate-100 rounded-md">
          {(['all', 'fail', 'warn', 'pass'] as const).map((k) => (
            <button
              key={k}
              type="button"
              onClick={() => {
                if (filter !== k) {
                  formAudit.action(`Changed health check filter: "${filter}" → "${k}".`);
                  setFilter(k);
                }
              }}
              className={`px-2.5 py-1 text-[12px] font-medium rounded transition-colors capitalize ${
                filter === k ? 'bg-white text-[#047857] font-semibold shadow-sm' : 'text-slate-600 hover:text-[#065f46]'
              }`}
            >
              {k}
            </button>
          ))}
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="bg-emerald-50/50 border-b border-emerald-200/80 text-[12px] text-[#065f46]">
              <th className="py-2 pl-2 pr-3 font-medium">Result</th>
              <th className="py-2 pr-3 font-medium">Check</th>
              <th className="py-2 pr-3 font-medium">Category</th>
              <th className="py-2 pr-3 font-medium">Finding</th>
              <th className="py-2 font-medium">Recommended Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {items.map((h) => (
              <tr key={h.id} className="hover:bg-emerald-50/40 align-top">
                <td className="py-2.5 pl-2 pr-3 whitespace-nowrap font-mono text-[12px] font-medium">
                  {h.status === 'pass' && <span className="text-emerald-700">PASS</span>}
                  {h.status === 'warn' && <span className="text-amber-700">WARN</span>}
                  {h.status === 'fail' && <span className="text-red-700">FAIL</span>}
                </td>
                <td className="py-2.5 pr-3">
                  <div className="font-medium text-slate-900">{h.name}</div>
                  <div className="text-[12px] text-slate-500 font-mono tabular-nums mt-0.5">{h.metric}</div>
                </td>
                <td className="py-2.5 pr-3 text-slate-600 whitespace-nowrap">{h.category}</td>
                <td className="py-2.5 pr-3 text-slate-700 leading-relaxed max-w-xs">{h.detail}</td>
                <td className="py-2.5 text-slate-600 leading-relaxed max-w-xs">{h.remediation}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
