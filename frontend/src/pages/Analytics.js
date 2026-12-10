import React, { useState, useEffect, useCallback } from 'react';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import api from '../services/api';
import {
  PageHeader,
  MetricStrip,
  SectionCard,
  StatusPill,
  LoadingState,
  ErrorBanner,
  OpsTabs
} from '../components/OpsUI';
import { MarkdownBlock } from '../components/AIMessageRenderer';
import {
  ChartBarIcon,
  DocumentArrowDownIcon,
  PaperAirplaneIcon,
  ArrowPathIcon,
  UsersIcon,
  CheckCircleIcon,
  ExclamationTriangleIcon,
  ShieldCheckIcon
} from '@heroicons/react/24/outline';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid
} from 'recharts';

const REPORT_TYPES = [
  { id: 'weekly_operations', label: 'Weekly Operations Report' },
  { id: 'monthly_performance', label: 'Monthly Performance Report', restricted: ['admin', 'manager'] },
  { id: 'employee_performance', label: 'Employee Performance Report' },
  { id: 'department_performance', label: 'Department Performance Report', restricted: ['admin', 'manager'] },
  { id: 'project_status', label: 'Project Status Report', restricted: ['admin', 'manager'] },
  { id: 'task_completion', label: 'Task Completion Report' },
  { id: 'executive_summary', label: 'Executive Summary', restricted: ['admin', 'manager'] }
];

const Analytics = () => {
  const { user } = useAuth();
  const { isDark } = useTheme();
  const chartGold = isDark ? '#e8cf88' : '#b88412';
  const chartGoldEnd = isDark ? '#a88224' : '#855c06';
  const chartEmerald = isDark ? '#34d399' : '#059669';
  const [bi, setBi] = useState(null);
  const [department, setDepartment] = useState('');
  const [activeTab, setActiveTab] = useState('overview');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const [question, setQuestion] = useState('');
  const [asking, setAsking] = useState(false);
  const [nlAnswer, setNlAnswer] = useState(null);

  const [reportType, setReportType] = useState('weekly_operations');
  const [report, setReport] = useState(null);
  const [generatingReport, setGeneratingReport] = useState(false);

  const loadBI = useCallback(async (deptFilter = department) => {
    setError('');
    try {
      const res = await api.get('/ai/analytics/bi', {
        params: deptFilter ? { department: deptFilter } : {}
      });
      setBi(res.data?.data || null);
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to load analytics.');
    } finally {
      setLoading(false);
    }
  }, [department]);

  useEffect(() => {
    loadBI(department);
  }, [department, loadBI]);

  const askAnalytics = async (e) => {
    e.preventDefault();
    if (!question.trim() || asking) return;
    setAsking(true);
    setError('');
    try {
      const res = await api.post('/ai/analytics/ask', { question: question.trim() });
      setNlAnswer(res.data?.data || null);
    } catch (err) {
      setError(err.response?.data?.message || 'Unable to answer analytics question.');
    } finally {
      setAsking(false);
    }
  };

  const generateReport = async () => {
    setGeneratingReport(true);
    setError('');
    try {
      const res = await api.post('/ai/reports/generate', {
        reportType,
        ...(department ? { department } : {})
      });
      setReport(res.data?.data?.report || null);
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to generate report.');
    } finally {
      setGeneratingReport(false);
    }
  };

  const downloadFile = (filename, content, mime) => {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (loading) return <LoadingState label="Computing business intelligence..." />;

  const m = bi?.calculatedMetrics || {};
  const interp = bi?.aiInterpretations || {};
  const allowedReports = REPORT_TYPES.filter((r) => !r.restricted || r.restricted.includes(user?.role));
  const departmentOptions = (m.departmentPerformance || []).map((d) => d.department);

  return (
    <div className="space-y-6" data-testid="analytics-bi-page">
      <PageHeader
        icon={ChartBarIcon}
        eyebrow="Business Intelligence"
        title="Analytics & Reports"
        subtitle="Verified operational metrics paired with clearly distinguished AI interpretations"
        actions={
          <div className="flex items-center gap-2">
            {user?.role !== 'employee' && (
              <select
                aria-label="Filter by department"
                value={department}
                onChange={(e) => setDepartment(e.target.value)}
                className="ops-input px-3 py-2 text-xs"
              >
                <option value="">All Departments</option>
                {departmentOptions.map((d) => (
                  <option key={d} value={d}>{d}</option>
                ))}
              </select>
            )}
            <button
              type="button"
              onClick={() => loadBI(department)}
              className="ops-btn-secondary px-3.5 py-2 rounded-lg text-xs flex items-center gap-1.5"
            >
              <ArrowPathIcon className="w-3.5 h-3.5" /> Refresh
            </button>
          </div>
        }
      />

      <ErrorBanner message={error} onRetry={() => loadBI(department)} />

      <MetricStrip
        items={[
          { label: 'Active Workforce', value: m.headcount ?? 0, detail: 'Calculated count', tone: 'blue', icon: UsersIcon },
          { label: 'Task Completion', value: `${m.completionRate ?? 0}%`, detail: `${m.completedTasks ?? 0}/${m.totalTasks ?? 0} done`, tone: 'emerald', icon: CheckCircleIcon },
          { label: 'Overdue Tasks', value: m.overdueTasks ?? 0, detail: 'Active deliverables', tone: (m.overdueTasks ?? 0) > 0 ? 'danger' : 'amber', icon: ExclamationTriangleIcon },
          { label: 'Compliance Coverage', value: `${m.complianceRate ?? 100}%`, detail: `${m.activeAlerts ?? 0} active alert(s)`, tone: 'gold', icon: ShieldCheckIcon }
        ]}
      />

      <OpsTabs
        activeTab={activeTab}
        onChange={setActiveTab}
        layoutGroup="analytics-tabs"
        tabs={[
          { id: 'overview', label: 'Metrics & Trends' },
          { id: 'projects', label: 'Projects & Bottlenecks' },
          { id: 'reports', label: 'Reports & Natural Language Q&A' }
        ]}
      />

      {activeTab === 'overview' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <SectionCard title="Department Completion (%)" subtitle="Calculated from assigned task completion">
              <div className="p-4 h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={m.departmentPerformance || []} margin={{ top: 10, right: 8, bottom: 0, left: -16 }}>
                    <defs>
                      <linearGradient id="biGoldBar" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor={chartGold} stopOpacity={0.95} />
                        <stop offset="100%" stopColor={chartGoldEnd} stopOpacity={0.7} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--grid-stroke)" vertical={false} />
                    <XAxis dataKey="department" stroke="var(--text-muted)" tick={{ fontSize: 11, fill: 'var(--text-secondary)' }} axisLine={false} tickLine={false} />
                    <YAxis domain={[0, 100]} stroke="var(--text-muted)" tick={{ fontSize: 11, fill: 'var(--text-secondary)' }} axisLine={false} tickLine={false} />
                    <Tooltip
                      cursor={{ fill: 'var(--gold-soft)' }}
                      contentStyle={{ backgroundColor: 'var(--tooltip-bg)', borderColor: 'var(--border-strong)', borderRadius: '10px', fontSize: '12px', color: 'var(--text-primary)' }}
                    />
                    <Bar dataKey="completionRate" fill="url(#biGoldBar)" radius={[6, 6, 0, 0]} maxBarSize={44} />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </SectionCard>

            <SectionCard title="Recorded Task Activity" subtitle="Created vs completed by recorded month">
              <div className="p-4 h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={m.completionTrends || []} margin={{ top: 10, right: 8, bottom: 0, left: -16 }}>
                    <defs>
                      <linearGradient id="biAreaCompleted" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor={chartEmerald} stopOpacity={0.32} />
                        <stop offset="95%" stopColor={chartEmerald} stopOpacity={0} />
                      </linearGradient>
                      <linearGradient id="biAreaCreated" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor={chartGold} stopOpacity={0.28} />
                        <stop offset="95%" stopColor={chartGold} stopOpacity={0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="var(--grid-stroke)" vertical={false} />
                    <XAxis dataKey="period" stroke="var(--text-muted)" tick={{ fontSize: 11, fill: 'var(--text-secondary)' }} axisLine={false} tickLine={false} />
                    <YAxis allowDecimals={false} stroke="var(--text-muted)" tick={{ fontSize: 11, fill: 'var(--text-secondary)' }} axisLine={false} tickLine={false} />
                    <Tooltip contentStyle={{ backgroundColor: 'var(--tooltip-bg)', borderColor: 'var(--border-strong)', borderRadius: '10px', fontSize: '12px', color: 'var(--text-primary)' }} />
                    <Area type="monotone" dataKey="completed" stroke={chartEmerald} strokeWidth={2} fill="url(#biAreaCompleted)" />
                    <Area type="monotone" dataKey="created" stroke={chartGold} strokeWidth={2} fill="url(#biAreaCreated)" />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </SectionCard>
          </div>

          <SectionCard
            featured
            title="AI Operational Interpretation"
            action={<StatusPill label="AI Interpretation" tone="gold" dot={false} />}
          >
            <div className="p-5 space-y-3 border-l-2 border-[color:var(--gold)]">
              <p className="text-xs sm:text-sm text-primary leading-relaxed">{interp.executiveSummary}</p>
              {interp.recommendations?.length > 0 && (
                <ul className="space-y-1.5 text-xs text-secondary">
                  {interp.recommendations.map((rec) => (
                    <li key={rec}>• {rec}</li>
                  ))}
                </ul>
              )}
              <p className="text-[11px] text-muted pt-2 border-t app-border">{interp.methodologyNote}</p>
            </div>
          </SectionCard>
        </div>
      )}

      {activeTab === 'projects' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          <SectionCard title="Project Progress" subtitle="Aggregated across workspace tasks">
            {!(m.projectProgress || []).length ? (
              <p className="px-5 py-6 text-xs text-muted">No project records found.</p>
            ) : (
              <div className="divide-y app-border">
                {m.projectProgress.map((proj) => (
                  <div key={proj.projectName} className="px-5 py-4 space-y-2">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <p className="text-xs sm:text-sm font-medium text-primary">{proj.projectName}</p>
                        <p className="text-[11px] text-muted">
                          {proj.completed}/{proj.total} done · {proj.overdue} overdue
                        </p>
                      </div>
                      <StatusPill label={proj.health} tone={proj.health === 'at-risk' ? 'danger' : 'success'} />
                    </div>
                    <div className="h-1.5 rounded-full muted-bg overflow-hidden">
                      <div className="h-full bg-gradient-to-r from-[#e8cf88] to-[#a88224] rounded-full" style={{ width: `${proj.avgProgress}%` }} />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </SectionCard>

          <SectionCard title="Detected Bottlenecks" subtitle="Workload, overdue tasks, and dependency blockers">
            {!m.bottlenecks?.length ? (
              <p className="px-5 py-6 text-xs text-muted">No bottlenecks detected in current records.</p>
            ) : (
              <div className="divide-y app-border">
                {m.bottlenecks.map((b, idx) => (
                  <div key={idx} className="px-5 py-4 space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-xs sm:text-sm font-medium text-primary">{b.title}</p>
                      <StatusPill label={b.severity} tone={b.severity === 'high' ? 'danger' : 'warning'} />
                    </div>
                    <p className="text-xs text-secondary">{b.detail}</p>
                  </div>
                ))}
              </div>
            )}
          </SectionCard>
        </div>
      )}

      {activeTab === 'reports' && (
        <div className="space-y-5">
          <SectionCard featured title="Ask Analytics" subtitle="Query live metrics in natural language">
            <div className="p-5 space-y-3">
              <form onSubmit={askAnalytics} className="flex flex-col sm:flex-row gap-2.5">
                <input
                  type="text"
                  value={question}
                  onChange={(e) => setQuestion(e.target.value)}
                  placeholder="e.g., Which department has the highest completion rate?"
                  className="flex-1 ops-input px-3.5 py-2.5 text-xs sm:text-sm"
                />
                <button type="submit" disabled={asking || !question.trim()} className="ops-btn-primary px-4 py-2.5 rounded-lg text-xs flex items-center gap-1.5">
                  <PaperAirplaneIcon className="w-4 h-4" />
                  {asking ? 'Analyzing...' : 'Ask BI'}
                </button>
              </form>
              {nlAnswer && (
                <div className="p-4 rounded-xl muted-bg border app-border">
                  <MarkdownBlock content={nlAnswer.answer} />
                </div>
              )}
            </div>
          </SectionCard>

          <SectionCard
            title="Report Generator"
            subtitle="Generate structured, exportable operational reports"
            action={
              <div className="flex items-center gap-2 flex-wrap">
                <select value={reportType} onChange={(e) => setReportType(e.target.value)} className="ops-input px-3 py-1.5 text-xs">
                  {allowedReports.map((r) => (
                    <option key={r.id} value={r.id}>{r.label}</option>
                  ))}
                </select>
                <button type="button" onClick={generateReport} disabled={generatingReport} className="ops-btn-primary px-3.5 py-1.5 rounded-lg text-xs">
                  {generatingReport ? 'Generating...' : 'Generate'}
                </button>
              </div>
            }
          >
            {!report ? (
              <p className="px-5 py-8 text-xs text-muted text-center">Choose a report type and click Generate.</p>
            ) : (
              <div className="p-5 space-y-4">
                <div className="flex items-center justify-between gap-2 flex-wrap border-b app-border pb-3">
                  <span className="text-xs font-semibold text-primary">{report.title}</span>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => downloadFile(`${report.reportType}-${Date.now()}.md`, report.markdownExport, 'text/markdown')}
                      className="ops-btn-secondary px-2.5 py-1.5 rounded-lg text-xs flex items-center gap-1"
                    >
                      <DocumentArrowDownIcon className="w-3.5 h-3.5" /> Markdown
                    </button>
                    <button
                      type="button"
                      onClick={() => downloadFile(`${report.reportType}-${Date.now()}.json`, JSON.stringify(report, null, 2), 'application/json')}
                      className="ops-btn-secondary px-2.5 py-1.5 rounded-lg text-xs flex items-center gap-1"
                    >
                      <DocumentArrowDownIcon className="w-3.5 h-3.5" /> JSON
                    </button>
                  </div>
                </div>
                <MarkdownBlock content={report.markdownExport} />
              </div>
            )}
          </SectionCard>
        </div>
      )}
    </div>
  );
};

export default Analytics;
