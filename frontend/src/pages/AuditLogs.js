import React, { useState, useEffect, useCallback, useMemo } from 'react';
import api from '../services/api';
import {
  PageHeader,
  SectionCard,
  StatusPill,
  LoadingState,
  ErrorBanner,
  EmptyState
} from '../components/OpsUI';
import { DocumentTextIcon, MagnifyingGlassIcon } from '@heroicons/react/24/outline';

const AuditLogs = () => {
  const [logs, setLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [resourceFilter, setResourceFilter] = useState('all');

  const fetchLogs = useCallback(async () => {
    setError('');
    try {
      const response = await api.get('/audits');
      setLogs(response.data.data.logs || []);
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to load audit logs.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchLogs();
  }, [fetchLogs]);

  const resources = useMemo(() => {
    const set = new Set(logs.map((l) => l.targetResource).filter(Boolean));
    return ['all', ...Array.from(set)];
  }, [logs]);

  const filteredLogs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return logs.filter((log) => {
      const matchSearch =
        !q ||
        `${log.action} ${log.targetResource} ${log.performedBy} ${JSON.stringify(log.details || {})}`
          .toLowerCase()
          .includes(q);
      const matchResource = resourceFilter === 'all' || log.targetResource === resourceFilter;
      return matchSearch && matchResource;
    });
  }, [logs, search, resourceFilter]);

  if (loading) return <LoadingState label="Loading audit logs..." />;

  return (
    <div className="space-y-5" data-testid="audit-logs-page">
      <PageHeader
        icon={DocumentTextIcon}
        eyebrow="Security & Governance"
        title="Audit Logs"
        subtitle={`${logs.length} immutable activity record(s)`}
      />

      <ErrorBanner message={error} onRetry={fetchLogs} />

      <div className="flex flex-col sm:flex-row gap-2.5">
        <div className="relative flex-1">
          <MagnifyingGlassIcon className="w-4 h-4 text-muted absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search action, actor ID, or resource..."
            aria-label="Search audit logs"
            className="w-full pl-9 pr-3 py-2 text-xs sm:text-sm ops-input"
          />
        </div>
        <select
          value={resourceFilter}
          onChange={(e) => setResourceFilter(e.target.value)}
          aria-label="Filter by resource"
          className="px-3 py-2 text-xs sm:text-sm ops-input"
        >
          {resources.map((r) => (
            <option key={r} value={r}>
              {r === 'all' ? 'All Resources' : r}
            </option>
          ))}
        </select>
      </div>

      {filteredLogs.length === 0 ? (
        <EmptyState icon={DocumentTextIcon} title="No matching audit logs" description="Adjust your search or resource filter." />
      ) : (
        <SectionCard>
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead>
                <tr className="border-b app-border text-[11px] font-medium text-muted">
                  <th className="px-5 py-3">Action</th>
                  <th className="px-5 py-3">Resource</th>
                  <th className="px-5 py-3">Performed By</th>
                  <th className="px-5 py-3 text-right">Timestamp</th>
                </tr>
              </thead>
              <tbody className="divide-y app-border text-xs">
                {filteredLogs.slice(0, 100).map((log) => (
                  <tr key={log.id || `${log.action}-${log.timestamp}`} className="hover:bg-[color:var(--bg-muted)]/50">
                    <td className="px-5 py-3 font-medium text-primary capitalize">
                      {log.action.replace(/_/g, ' ').toLowerCase()}
                    </td>
                    <td className="px-5 py-3">
                      <StatusPill label={log.targetResource || 'system'} dot={false} />
                    </td>
                    <td className="px-5 py-3 text-secondary">
                      {log.performedByName || `User ${log.performedBy || 'system'}`}
                    </td>
                    <td className="px-5 py-3 text-right text-muted whitespace-nowrap">
                      {new Date(log.timestamp).toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </SectionCard>
      )}
    </div>
  );
};

export default AuditLogs;
