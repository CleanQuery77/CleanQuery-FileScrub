import React, { useMemo, useState } from 'react';
import { Download } from 'lucide-react';
import { AuditEvent, AuditSeverity, EngineConfig } from '../../types';
import { audit } from '../../engine/audit';
import { downloadTextFile } from '../../engine/fileEngine';

interface AuditLogFormProps {
  events: AuditEvent[];
  config: EngineConfig;
}

const SEVERITIES: Array<'ALL' | AuditSeverity> = ['ALL', 'ACTION', 'INFO', 'WARN', 'ERROR', 'CRITICAL'];

export const AuditLogForm: React.FC<AuditLogFormProps> = ({ events, config }) => {
  const [sevFilter, setSevFilter] = useState<'ALL' | AuditSeverity>('ALL');
  const [producerFilter, setProducerFilter] = useState<string>('ALL');
  const [search, setSearch] = useState('');

  const producers = useMemo(() => {
    const set = new Set<string>(events.map((e) => e.producer));
    return ['ALL', ...Array.from(set).sort()];
  }, [events]);

  const filtered = useMemo(() => {
    return [...events]
      .reverse()
      .filter((e) => sevFilter === 'ALL' || e.severity === sevFilter)
      .filter((e) => producerFilter === 'ALL' || e.producer === producerFilter)
      .filter((e) => {
        if (!search.trim()) return true;
        const q = search.toLowerCase();
        return (
          e.message.toLowerCase().includes(q) ||
          e.producer.toLowerCase().includes(q) ||
          (e.fileName?.toLowerCase().includes(q) ?? false) ||
          (e.filePath?.toLowerCase().includes(q) ?? false) ||
          (e.errorCode?.toLowerCase().includes(q) ?? false) ||
          e.correlationId.toLowerCase().includes(q)
        );
      });
  }, [events, sevFilter, producerFilter, search]);

  const viewerAudit = useMemo(() => audit.forForm('AuditLogViewer'), []);

  const handleDownload = (fmt: 'readable' | 'ndjson') => {
    const content = fmt === 'readable' ? audit.exportAsReadableLog() : audit.exportAsNdjson();
    const ext = fmt === 'readable' ? 'log' : 'ndjson';
    downloadTextFile(`cleanquery_filescrub_audit.${ext}`, content, fmt === 'readable' ? 'text/plain;charset=utf-8' : 'application/x-ndjson');
    viewerAudit.action(`Exported audit log as cleanquery_filescrub_audit.${ext} (${events.length} event(s)).`);
  };

  return (
    <div className="space-y-3 text-[13px]">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
        <div className="text-[12px] text-slate-600">
          Target path: <span className="font-mono text-slate-900">{config.auditDir}</span>
          <span aria-hidden="true"> · </span>
          Format: <span className="font-mono text-slate-900">{config.auditFormat}</span>
          <span aria-hidden="true"> · </span>
          PII masking: <span className="font-medium text-slate-900">{config.auditMaskPii ? 'ON' : 'OFF'}</span>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => handleDownload('readable')}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-[12px] border border-slate-300 rounded hover:bg-slate-50 text-slate-700 font-medium"
          >
            <Download className="w-3.5 h-3.5" />
            .log
          </button>
          <button
            type="button"
            onClick={() => handleDownload('ndjson')}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-[12px] border border-slate-300 rounded hover:bg-slate-50 text-slate-700 font-medium"
          >
            <Download className="w-3.5 h-3.5" />
            .ndjson
          </button>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="flex items-center gap-0.5 p-0.5 bg-slate-100 rounded-md overflow-x-auto">
          {SEVERITIES.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => {
                if (sevFilter !== s) {
                  viewerAudit.action(`Changed Audit severity filter: "${sevFilter}" → "${s}".`);
                  setSevFilter(s);
                }
              }}
              className={`px-2 py-1 text-[11px] font-medium rounded whitespace-nowrap transition-colors ${
                sevFilter === s ? 'bg-white text-[#047857] font-semibold shadow-sm' : 'text-slate-600 hover:text-[#065f46]'
              }`}
            >
              {s}
            </button>
          ))}
        </div>

        <select
          value={producerFilter}
          onChange={(e) => {
            viewerAudit.action(`Changed Audit producer filter: "${producerFilter}" → "${e.target.value}".`);
            setProducerFilter(e.target.value);
          }}
          className="px-2 py-1 text-[12px] border border-slate-300 rounded bg-white font-mono"
        >
          {producers.map((p) => (
            <option key={p} value={p}>
              {p === 'ALL' ? 'All producers' : p}
            </option>
          ))}
        </select>

        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search message, file name, path, code, correlation ID..."
          className="flex-1 min-w-[180px] px-2.5 py-1 text-[12px] border border-slate-300 rounded"
        />
      </div>

      <div className="overflow-x-auto border border-slate-200 rounded-md">
        <table className="w-full text-left border-collapse text-[11.5px]">
          <thead>
            <tr className="bg-emerald-50/50 border-b border-emerald-200/80 text-[#065f46]">
              <th className="py-1.5 px-2 font-medium whitespace-nowrap">When (UTC)</th>
              <th className="py-1.5 px-2 font-medium whitespace-nowrap">Level</th>
              <th className="py-1.5 px-2 font-medium whitespace-nowrap">Actor</th>
              <th className="py-1.5 px-2 font-medium whitespace-nowrap">Producer</th>
              <th className="py-1.5 px-2 font-medium whitespace-nowrap">File Name</th>
              <th className="py-1.5 px-2 font-medium whitespace-nowrap">File Path</th>
              <th className="py-1.5 px-2 font-medium">Message</th>
              <th className="py-1.5 px-2 font-medium text-right whitespace-nowrap">Chain Hash</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
            {filtered.map((e) => (
              <tr key={`${e.seq}-${e.hash}`} className="hover:bg-emerald-50/40 align-top">
                <td className="py-1.5 px-2 text-slate-500 whitespace-nowrap">{e.timestamp.replace('T', ' ').slice(0, 19)}</td>
                <td
                  className={`py-1.5 px-2 font-semibold whitespace-nowrap ${
                    e.severity === 'ERROR' || e.severity === 'CRITICAL'
                      ? 'text-red-700'
                      : e.severity === 'WARN'
                      ? 'text-amber-700'
                      : e.severity === 'ACTION'
                      ? 'text-[#047857]'
                      : 'text-slate-500'
                  }`}
                >
                  {e.severity}
                </td>
                <td className="py-1.5 px-2 text-slate-600 whitespace-nowrap">{e.actor}</td>
                <td className="py-1.5 px-2 text-slate-800 whitespace-nowrap">{e.producer}</td>
                <td className="py-1.5 px-2 text-[#065f46] font-medium whitespace-nowrap">{e.fileName || '—'}</td>
                <td className="py-1.5 px-2 text-slate-500 max-w-[220px] truncate" title={e.filePath || ''}>
                  {e.filePath || '—'}
                </td>
                <td className="py-1.5 px-2 font-sans text-[12px] text-slate-800 max-w-md">
                  {e.errorCode && <span className="font-mono text-[11px] text-red-700 mr-1.5">[{e.errorCode}]</span>}
                  {e.message}
                  {e.context && <span className="text-slate-500 ml-1">({e.context})</span>}
                </td>
                <td className="py-1.5 px-2 text-right text-slate-400 whitespace-nowrap">{e.hash}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
