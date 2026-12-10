import React, { useState, useEffect, useCallback } from 'react';
import { useAuth } from '../context/AuthContext';
import api from '../services/api';
import {
  PageHeader,
  MetricStrip,
  SectionCard,
  StatusPill,
  LoadingState,
  ErrorBanner,
  EmptyState,
  OpsModal
} from '../components/OpsUI';
import { DocumentCheckIcon, PlusIcon, ArrowDownTrayIcon, ShieldCheckIcon, CheckCircleIcon, ExclamationTriangleIcon } from '@heroicons/react/24/outline';

const Compliance = () => {
  const { user } = useAuth();
  const [policies, setPolicies] = useState([]);
  const [myStatus, setMyStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [report, setReport] = useState(null);
  const [expandedId, setExpandedId] = useState(null);
  const [showCreate, setShowCreate] = useState(false);

  const canManage = user?.role === 'admin' || user?.role === 'manager';
  const isAdmin = user?.role === 'admin';

  const loadAll = useCallback(async () => {
    setError('');
    try {
      const [polRes, statusRes, repRes] = await Promise.all([
        api.get('/compliance'),
        api.get('/compliance/my-status'),
        canManage ? api.get('/compliance/report').catch(() => null) : Promise.resolve(null),
      ]);
      setPolicies(polRes.data.data.policies || []);
      setMyStatus(statusRes.data.data.complianceStatus || null);
      setReport(repRes?.data?.data?.report || null);
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to load compliance policies.');
    } finally {
      setLoading(false);
    }
  }, [canManage]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const acknowledgePolicy = async (policyId) => {
    setError('');
    try {
      await api.post(`/compliance/${policyId}/acknowledge`);
      loadAll();
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to acknowledge policy.');
    }
  };

  const downloadComplianceReport = async () => {
    try {
      const response = await api.get('/compliance/report');
      const blob = new Blob([JSON.stringify(response.data.data.report, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `compliance-report-${Date.now()}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to download compliance report.');
    }
  };

  if (loading) return <LoadingState label="Loading compliance..." />;

  return (
    <div className="space-y-6" data-testid="compliance-page">
      <PageHeader
        icon={ShieldCheckIcon}
        eyebrow="Governance"
        title="Compliance"
        subtitle="Company policies, acknowledgments, and risk posture"
        actions={
          <div className="flex items-center gap-2">
            {canManage && (
              <button type="button" onClick={downloadComplianceReport} className="ops-btn-secondary px-3 py-1.5 rounded-lg text-xs flex items-center gap-1.5">
                <ArrowDownTrayIcon className="w-3.5 h-3.5" /> Export Report
              </button>
            )}
            {isAdmin && (
              <button type="button" onClick={() => setShowCreate(true)} className="ops-btn-primary px-3.5 py-1.5 rounded-lg text-xs flex items-center gap-1.5">
                <PlusIcon className="w-3.5 h-3.5" /> New Policy
              </button>
            )}
          </div>
        }
      />

      <ErrorBanner message={error} onRetry={loadAll} />

      {myStatus && (
        <MetricStrip
          items={[
            { label: 'Compliance Rate', value: `${myStatus.complianceRate}%`, tone: 'gold', icon: ShieldCheckIcon },
            { label: 'Acknowledged', value: myStatus.acknowledged, tone: 'emerald', icon: CheckCircleIcon },
            { label: 'Pending', value: myStatus.pending, tone: myStatus.pending > 0 ? 'warning' : 'emerald', icon: ExclamationTriangleIcon },
            { label: 'Active Policies', value: policies.length, tone: 'blue', icon: DocumentCheckIcon }
          ]}
        />
      )}

      <SectionCard title="Company Policies">
        {policies.length === 0 ? (
          <EmptyState icon={DocumentCheckIcon} title="No policies available" description="Active policies will appear here." />
        ) : (
          <div className="divide-y app-border">
            {policies.map((policy) => {
              const isAcknowledged = policy.acknowledgedBy?.includes(user.id);
              const isExpanded = expandedId === policy.id;
              return (
                <div key={policy.id} className="px-5 py-4 space-y-2">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <h3 className="text-sm font-medium text-primary">{policy.title}</h3>
                        <StatusPill label={policy.category} dot={false} />
                        <StatusPill label={isAcknowledged ? 'Acknowledged' : 'Pending'} tone={isAcknowledged ? 'success' : 'warning'} />
                      </div>
                      <p className="text-xs text-secondary mt-1">{policy.description}</p>
                      <div className="flex items-center gap-3 mt-1.5 text-[11px] text-muted">
                        <span>Effective {new Date(policy.effectiveDate).toLocaleDateString()}</span>
                        <button type="button" onClick={() => setExpandedId(isExpanded ? null : policy.id)} className="text-[#d4af37] hover:underline">
                          {isExpanded ? 'Hide policy' : 'Read policy'}
                        </button>
                      </div>
                    </div>

                    {!isAcknowledged && (
                      <button type="button" onClick={() => acknowledgePolicy(policy.id)} className="ops-btn-primary px-3.5 py-1.5 rounded-lg text-xs self-start sm:self-center">
                        Acknowledge
                      </button>
                    )}
                  </div>

                  {isExpanded && (
                    <div className="p-3.5 rounded-lg muted-bg border app-border text-xs text-secondary whitespace-pre-line leading-relaxed">
                      {policy.content || 'No additional policy text provided.'}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </SectionCard>

      {report && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <SectionCard title="Compliance Checklists">
            <div className="divide-y app-border">
              {(report.checklists || []).map((row) => (
                <div key={row.id} className="px-5 py-3 flex items-center justify-between gap-3 text-xs">
                  <div>
                    <p className="font-medium text-primary">{row.title}</p>
                    <p className="text-[11px] text-muted">Completion: {row.completionScore}%</p>
                  </div>
                  <StatusPill
                    label={`${row.riskLevel} risk`}
                    tone={row.riskLevel === 'high' ? 'danger' : row.riskLevel === 'medium' ? 'warning' : 'success'}
                  />
                </div>
              ))}
            </div>
          </SectionCard>

          <SectionCard title="Open Violations & Recent Events">
            <div className="divide-y app-border text-xs">
              {(report.violations || []).length === 0 ? (
                <p className="px-5 py-4 text-emerald-400">No open compliance violations found.</p>
              ) : (
                report.violations.map((v) => (
                  <div key={v.policyId} className="px-5 py-3 flex items-center justify-between">
                    <span className="font-medium text-red-400">{v.title}</span>
                    <span className="text-muted">{v.pending} pending</span>
                  </div>
                ))
              )}
              {(report.history || []).slice(0, 5).map((entry) => (
                <div key={entry.id || entry.timestamp} className="px-5 py-2.5 flex items-center justify-between">
                  <span className="text-secondary capitalize">{entry.action.replace(/_/g, ' ').toLowerCase()}</span>
                  <span className="text-[11px] text-muted">{new Date(entry.timestamp).toLocaleString()}</span>
                </div>
              ))}
            </div>
          </SectionCard>
        </div>
      )}

      {showCreate && (
        <CreatePolicyModal
          onClose={() => setShowCreate(false)}
          onSuccess={() => {
            setShowCreate(false);
            loadAll();
          }}
        />
      )}
    </div>
  );
};

const CreatePolicyModal = ({ onClose, onSuccess }) => {
  const [form, setForm] = useState({
    title: '',
    description: '',
    category: 'Security',
    content: '',
    effectiveDate: new Date().toISOString().split('T')[0],
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      await api.post('/compliance', form);
      onSuccess();
    } catch (err) {
      setError(err.response?.data?.errors?.[0]?.msg || err.response?.data?.message || 'Failed to create policy.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <OpsModal onClose={onClose} title="Create Compliance Policy">
      {error && <div className="mb-3 p-2.5 rounded-lg bg-red-500/10 border border-red-500/20 text-xs text-red-400">{error}</div>}
      <form onSubmit={handleSubmit} className="space-y-3">
        <div>
          <label className="block text-xs font-medium text-secondary mb-1">Policy Title</label>
          <input required className="w-full px-3 py-2 text-sm ops-input" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-secondary mb-1">Category</label>
            <input required className="w-full px-3 py-2 text-sm ops-input" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} />
          </div>
          <div>
            <label className="block text-xs font-medium text-secondary mb-1">Effective Date</label>
            <input type="date" required className="w-full px-3 py-2 text-sm ops-input" value={form.effectiveDate} onChange={(e) => setForm({ ...form, effectiveDate: e.target.value })} />
          </div>
        </div>
        <div>
          <label className="block text-xs font-medium text-secondary mb-1">Summary</label>
          <input required className="w-full px-3 py-2 text-sm ops-input" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
        </div>
        <div>
          <label className="block text-xs font-medium text-secondary mb-1">Content</label>
          <textarea rows="4" required className="w-full px-3 py-2 text-sm ops-input" value={form.content} onChange={(e) => setForm({ ...form, content: e.target.value })} />
        </div>
        <div className="flex gap-2 pt-2">
          <button type="button" onClick={onClose} className="flex-1 py-2 rounded-lg text-xs ops-btn-secondary">Cancel</button>
          <button type="submit" disabled={saving} className="flex-1 py-2 rounded-lg text-xs ops-btn-primary">
            {saving ? 'Publishing...' : 'Publish Policy'}
          </button>
        </div>
      </form>
    </OpsModal>
  );
};

export default Compliance;
