import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import { useAIAssistant } from '../context/AIAssistantContext';
import api from '../services/api';
import { motion } from 'framer-motion';
import {
  SectionCard,
  StatusPill,
  ErrorBanner,
  SpotlightCard,
  AnimatedCounter,
  CircularProgress
} from '../components/OpsUI';
import { staggerContainerVariants, staggerItemVariants, MOTION_DURATION, MOTION_EASE } from '../lib/motion';
import {
  SparklesIcon,
  ArrowRightIcon,
  UsersIcon,
  CheckCircleIcon,
  BellAlertIcon,
  ClipboardDocumentListIcon,
  CalendarIcon,
  ExclamationTriangleIcon,
  ShieldCheckIcon,
  ClockIcon,
  ChartBarIcon,
  BoltIcon
} from '@heroicons/react/24/outline';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  AreaChart,
  Area,
  PieChart,
  Pie,
  Cell,
  XAxis,
  YAxis,
  Tooltip,
  CartesianGrid
} from 'recharts';

const DONUT_COLORS = ['#34d399', '#e8cf88', '#38bdf8', '#64748b'];

const getGreeting = () => {
  const hr = new Date().getHours();
  if (hr < 12) return 'Good morning';
  if (hr < 18) return 'Good afternoon';
  return 'Good evening';
};

const CustomChartTooltip = ({ active, payload, label }) => {
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-xl border border-[color:var(--border-strong)] surface-bg/95 backdrop-blur-md px-3.5 py-2.5 shadow-xl text-xs">
      <p className="font-semibold text-primary mb-1">{label}</p>
      {payload.map((entry) => (
        <div key={entry.dataKey || entry.name} className="flex items-center justify-between gap-4 text-secondary">
          <span className="flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full" style={{ backgroundColor: entry.color }} />
            {entry.name}
          </span>
          <span className="font-semibold text-primary kpi-number">{entry.value}</span>
        </div>
      ))}
    </div>
  );
};

const DashboardSkeleton = () => (
  <div className="space-y-4 lg:space-y-5" role="status" aria-label="Loading executive dashboard">
    <div className="h-32 rounded-2xl shimmer-block border app-border" />
    <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5 lg:gap-4">
      {[1, 2, 3, 4].map((i) => (
        <div key={i} className="h-32 rounded-xl shimmer-block border app-border" />
      ))}
    </div>
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 lg:gap-5">
      <div className="lg:col-span-7 h-80 rounded-xl shimmer-block border app-border" />
      <div className="lg:col-span-5 h-80 rounded-xl shimmer-block border app-border" />
    </div>
  </div>
);

const Dashboard = () => {
  const { user } = useAuth();
  const { isDark } = useTheme();
  const location = useLocation();
  const { openAssistantWithPrompt } = useAIAssistant();
  const chartGold = isDark ? '#e8cf88' : '#b88412';
  const chartGoldEnd = isDark ? '#a88224' : '#855c06';
  const chartEmerald = isDark ? '#34d399' : '#059669';
  const chartSky = isDark ? '#38bdf8' : '#0284c7';
  const donutPalette = isDark ? DONUT_COLORS : ['#059669', '#b88412', '#0284c7', '#64748b'];

  const [dashboardData, setDashboardData] = useState(null);
  const [aiOverview, setAiOverview] = useState(null);
  const [biData, setBiData] = useState(null);
  const [priorityQueue, setPriorityQueue] = useState(null);
  const [analyticsMode, setAnalyticsMode] = useState('overview');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const fetchDashboardData = useCallback(async () => {
    setError('');
    try {
      const [dashRes, aiRes, biRes, pqRes] = await Promise.all([
        api.get('/analytics/dashboard'),
        api.get('/ai/overview').catch(() => null),
        api.get('/ai/analytics/bi').catch(() => null),
        api.get('/ai/priority-queue').catch(() => null)
      ]);
      setDashboardData(dashRes.data?.data?.dashboard || null);
      setAiOverview(aiRes?.data?.data?.overview || null);
      setBiData(biRes?.data?.data || null);
      setPriorityQueue(pqRes?.data?.data || null);
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to load executive dashboard.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchDashboardData();
  }, [fetchDashboardData, location.state?.refreshAt]);

  const calc = useMemo(() => biData?.calculatedMetrics || {}, [biData]);
  const trends = useMemo(() => calc.completionTrends || [], [calc]);
  const hasMultiPeriodTrend = trends.length >= 2;

  const timelineEvents = useMemo(() => {
    const items = [];

    (aiOverview?.upcomingMeetings || []).forEach((m) => {
      items.push({
        id: `mtg-${m.id}`,
        kind: 'meeting',
        dotClass: 'bg-[color:var(--chart-gold)]',
        title: m.title,
        meta: `${m.date} · ${m.startTime}–${m.endTime}${m.location ? ` · ${m.location}` : ''}`,
        sortTime: new Date(`${m.date}T${m.startTime || '09:00'}`).getTime(),
        route: '/meetings',
        actionText: 'Schedule'
      });
    });

    (priorityQueue?.queue || []).slice(0, 3).forEach((t) => {
      if (!t.deadline) return;
      items.push({
        id: `task-due-${t.id}`,
        kind: 'deadline',
        dotClass: t.urgencyLabel === 'critical' ? 'bg-rose-400' : 'bg-amber-400',
        title: `Due: ${t.title}`,
        meta: `${t.assigneeName} · ${new Date(t.deadline).toLocaleDateString()}`,
        sortTime: new Date(t.deadline).getTime(),
        route: '/priority-queue',
        actionText: 'Queue'
      });
    });

    (dashboardData?.recentActivity || []).slice(0, 4).forEach((log) => {
      items.push({
        id: `log-${log.id || log.timestamp}`,
        kind: 'activity',
        dotClass: 'bg-sky-400',
        title: log.action.replace(/_/g, ' ').toLowerCase(),
        meta: `${log.targetResource || 'workspace'} · ${new Date(log.timestamp).toLocaleString()}`,
        sortTime: new Date(log.timestamp).getTime(),
        route: '/audit-logs',
        actionText: 'Log'
      });
    });

    items.sort((a, b) => b.sortTime - a.sortTime);
    return items.slice(0, 6);
  }, [aiOverview, priorityQueue, dashboardData]);

  if (loading) return <DashboardSkeleton />;
  if (!dashboardData) {
    return <ErrorBanner message={error || 'Failed to load dashboard.'} onRetry={fetchDashboardData} />;
  }

  const todayLabel = new Date().toLocaleDateString('en-US', {
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric'
  });

  const healthOverall = aiOverview?.health?.overall;
  const healthLabel = aiOverview?.health?.healthLabel || 'Operational';
  const healthFactors = aiOverview?.health?.factors || [];
  const recommendations = aiOverview?.recommendations || [];
  const workloadMembers = aiOverview?.workloadInsights?.members || [];
  const queueItems = priorityQueue?.queue || [];

  const scopeLabel =
    user.role === 'admin'
      ? 'Organization Command'
      : user.role === 'manager'
        ? 'Team Command'
        : 'Personal Command';

  const heroSummary =
    user.role === 'admin'
      ? `${dashboardData.overview?.activeEmployees ?? 0} active employees, ${dashboardData.overview?.taskCompletionRate ?? 0}% task completion, and ${dashboardData.alerts?.total ?? 0} active alert(s).`
      : user.role === 'manager'
        ? `${dashboardData.teamOverview?.totalMembers ?? 0} team member(s), ${dashboardData.teamOverview?.teamPerformance ?? 0}% team completion, and ${dashboardData.delayRisks?.count ?? 0} task(s) flagged at risk.`
        : `${dashboardData.overview?.myTasks ?? 0} assigned task(s), ${dashboardData.overview?.myPerformance ?? 0}% completion rate, and ${dashboardData.overview?.upcomingMeetings ?? 0} upcoming meeting(s).`;

  const kpiCards =
    user.role === 'admin'
      ? [
          {
            id: 'workforce',
            label: 'Active Workforce',
            value: dashboardData.overview?.activeEmployees ?? 0,
            detail: `${dashboardData.overview?.activeUsers ?? 0} active user accounts`,
            icon: UsersIcon,
            accent: 'from-sky-400/20 via-sky-500/5 to-transparent',
            barColor: 'bg-sky-400',
            iconColor: 'text-sky-300',
            sparkKey: hasMultiPeriodTrend ? 'created' : null,
            sparkColor: chartSky
          },
          {
            id: 'completion',
            label: 'Task Completion',
            value: `${dashboardData.overview?.taskCompletionRate ?? 0}%`,
            detail: `${dashboardData.overview?.completedTasks ?? 0} of ${dashboardData.overview?.totalTasks ?? 0} completed`,
            icon: CheckCircleIcon,
            accent: 'from-emerald-400/20 via-emerald-500/5 to-transparent',
            barColor: 'bg-emerald-400',
            iconColor: 'text-emerald-300',
            progress: dashboardData.overview?.taskCompletionRate ?? 0,
            sparkKey: hasMultiPeriodTrend ? 'completed' : null,
            sparkColor: chartEmerald
          },
          {
            id: 'alerts',
            label: 'Operational Alerts',
            value: dashboardData.alerts?.total ?? 0,
            detail: `${dashboardData.alerts?.high ?? 0} high severity · ${aiOverview?.alertSummary?.unacknowledged ?? 0} unack`,
            icon: BellAlertIcon,
            accent:
              (dashboardData.alerts?.high ?? 0) > 0
                ? 'from-rose-400/20 via-rose-500/5 to-transparent'
                : 'from-amber-400/20 via-amber-500/5 to-transparent',
            barColor: (dashboardData.alerts?.high ?? 0) > 0 ? 'bg-rose-400' : 'bg-amber-400',
            iconColor: (dashboardData.alerts?.high ?? 0) > 0 ? 'text-rose-300' : 'text-amber-300'
          },
          {
            id: 'health',
            label: 'Operations Health',
            value: healthOverall !== undefined ? `${healthOverall}` : '—',
            suffix: healthOverall !== undefined ? '/100' : '',
            detail: healthLabel,
            icon: ShieldCheckIcon,
            accent: 'from-[#e8cf88]/22 via-[#d4af37]/5 to-transparent',
            barColor: 'bg-[color:var(--chart-gold)]',
            iconColor: 'text-[#e8cf88]',
            factors: healthFactors
          }
        ]
      : user.role === 'manager'
        ? [
            {
              id: 'team-members',
              label: 'Team Members',
              value: dashboardData.teamOverview?.totalMembers ?? 0,
              detail: `${dashboardData.teamOverview?.inProgressTasks ?? 0} active tasks in flight`,
              icon: UsersIcon,
              accent: 'from-sky-400/20 via-sky-500/5 to-transparent',
              barColor: 'bg-sky-400',
              iconColor: 'text-sky-300'
            },
            {
              id: 'team-completion',
              label: 'Team Completion',
              value: `${dashboardData.teamOverview?.teamPerformance ?? 0}%`,
              detail: `${dashboardData.teamOverview?.completedTasks ?? 0} of ${dashboardData.teamOverview?.totalTasks ?? 0} completed`,
              icon: CheckCircleIcon,
              accent: 'from-emerald-400/20 via-emerald-500/5 to-transparent',
              barColor: 'bg-emerald-400',
              iconColor: 'text-emerald-300',
              progress: dashboardData.teamOverview?.teamPerformance ?? 0
            },
            {
              id: 'risk',
              label: 'Tasks at Risk',
              value: dashboardData.delayRisks?.count ?? 0,
              detail: `${calc.overdueTasks ?? 0} overdue deliverables`,
              icon: ExclamationTriangleIcon,
              accent:
                (dashboardData.delayRisks?.count ?? 0) > 0
                  ? 'from-rose-400/20 via-rose-500/5 to-transparent'
                  : 'from-amber-400/20 via-amber-500/5 to-transparent',
              barColor: (dashboardData.delayRisks?.count ?? 0) > 0 ? 'bg-rose-400' : 'bg-amber-400',
              iconColor: (dashboardData.delayRisks?.count ?? 0) > 0 ? 'text-rose-300' : 'text-amber-300'
            },
            {
              id: 'health',
              label: 'Team Health Index',
              value: healthOverall !== undefined ? `${healthOverall}` : '—',
              suffix: healthOverall !== undefined ? '/100' : '',
              detail: healthLabel,
              icon: ShieldCheckIcon,
              accent: 'from-[#e8cf88]/22 via-[#d4af37]/5 to-transparent',
              barColor: 'bg-[color:var(--chart-gold)]',
              iconColor: 'text-[#e8cf88]',
              factors: healthFactors
            }
          ]
        : [
            {
              id: 'my-tasks',
              label: 'My Assigned Tasks',
              value: dashboardData.overview?.myTasks ?? 0,
              detail: `${dashboardData.overview?.inProgressTasks ?? 0} currently active`,
              icon: ClipboardDocumentListIcon,
              accent: 'from-sky-400/20 via-sky-500/5 to-transparent',
              barColor: 'bg-sky-400',
              iconColor: 'text-sky-300'
            },
            {
              id: 'my-completion',
              label: 'Completion Rate',
              value: `${dashboardData.overview?.myPerformance ?? 0}%`,
              detail: `${dashboardData.overview?.completedTasks ?? 0} task(s) finished`,
              icon: CheckCircleIcon,
              accent: 'from-emerald-400/20 via-emerald-500/5 to-transparent',
              barColor: 'bg-emerald-400',
              iconColor: 'text-emerald-300',
              progress: dashboardData.overview?.myPerformance ?? 0
            },
            {
              id: 'my-meetings',
              label: 'Upcoming Meetings',
              value: dashboardData.overview?.upcomingMeetings ?? 0,
              detail: 'Scheduled sessions',
              icon: CalendarIcon,
              accent: 'from-violet-400/20 via-violet-500/5 to-transparent',
              barColor: 'bg-violet-400',
              iconColor: 'text-violet-300'
            },
            {
              id: 'my-compliance',
              label: 'Policy Compliance',
              value: `${dashboardData.compliance?.complianceRate ?? 100}%`,
              detail: `${dashboardData.compliance?.pending ?? 0} pending acknowledgment`,
              icon: ShieldCheckIcon,
              accent: 'from-[#e8cf88]/22 via-[#d4af37]/5 to-transparent',
              barColor: 'bg-[color:var(--chart-gold)]',
              iconColor: 'text-[#e8cf88]',
              progress: dashboardData.compliance?.complianceRate ?? 100
            }
          ];

  const statusData =
    calc.statusDistribution ||
    [
      { name: 'Completed', value: dashboardData.tasksByStatus?.completed ?? dashboardData.overview?.completedTasks ?? 0 },
      { name: 'In Progress', value: dashboardData.tasksByStatus?.inProgress ?? dashboardData.overview?.inProgressTasks ?? 0 },
      { name: 'Pending', value: dashboardData.tasksByStatus?.pending ?? dashboardData.teamOverview?.pendingTasks ?? 0 },
      { name: 'Cancelled', value: dashboardData.tasksByStatus?.cancelled ?? 0 }
    ];

  const deptData = calc.departmentPerformance || [];
  const showDeptChart = user.role !== 'employee' && deptData.length > 0 && analyticsMode === 'overview';

  return (
    <motion.div
      className="space-y-4 lg:space-y-5"
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.22 }}
      data-testid="dashboard-page"
    >
      {/* 1. EXECUTIVE HERO COMMAND SECTION */}
      <section className="luxury-card-featured rounded-2xl p-5 sm:p-6 overflow-hidden">
        <div
          className="absolute -top-20 right-0 w-72 h-72 rounded-full pointer-events-none opacity-45"
          style={{ background: 'radial-gradient(circle, rgba(232,207,136,0.14) 0%, transparent 70%)' }}
        />
        <div className="relative flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1.5 max-w-2xl">
            <div className="flex items-center gap-2.5 flex-wrap">
              <span className="text-[11px] font-semibold uppercase tracking-[0.16em] text-[#e8cf88]">
                {scopeLabel}
              </span>
              <span className="text-muted text-xs">·</span>
              <span className="text-[13px] text-secondary">{todayLabel}</span>
            </div>
            <h1 className="text-2xl sm:text-[28px] font-semibold text-primary tracking-tight">
              {getGreeting()}, {user?.name?.split(' ')[0] || 'Executive'}
            </h1>
            <p className="text-sm text-secondary leading-relaxed">{heroSummary}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => openAssistantWithPrompt('Give me today’s executive operations briefing')}
              className="ops-btn-primary px-4 py-2 rounded-xl text-[13px] flex items-center gap-2"
            >
              <SparklesIcon className="w-4 h-4" />
              Brief Me with CentralOps AI
            </button>
            <Link to="/priority-queue" className="ops-btn-secondary px-3.5 py-2 rounded-xl text-[13px] flex items-center gap-1.5">
              <BoltIcon className="w-3.5 h-3.5 text-[#e8cf88]" />
              Priority Queue
            </Link>
            <Link to="/analytics" className="ops-btn-secondary px-3.5 py-2 rounded-xl text-[13px] flex items-center gap-1.5">
              <ChartBarIcon className="w-3.5 h-3.5" />
              Reports & BI
            </Link>
          </div>
        </div>
      </section>

      <ErrorBanner message={error} onRetry={fetchDashboardData} />

      {/* 2. SIGNATURE KPI CARDS */}
      <motion.section
        variants={staggerContainerVariants}
        initial="initial"
        animate="animate"
        className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 lg:gap-4"
      >
        {kpiCards.map((card) => {
          const Icon = card.icon;
          const rawStr = String(card.value ?? '');
          const isPct = rawStr.endsWith('%');
          const numVal = parseFloat(rawStr);
          return (
            <motion.div key={card.id} variants={staggerItemVariants}>
              <SpotlightCard className="p-4 sm:p-5 overflow-hidden flex flex-col justify-between min-h-[132px] h-full">
                <div className={`absolute inset-0 bg-gradient-to-br ${card.accent} pointer-events-none opacity-65`} />
                <div className="relative flex items-start justify-between gap-2">
                  <span className="text-xs font-medium uppercase tracking-[0.07em] text-secondary">
                    {card.label}
                  </span>
                  <div className="w-8 h-8 rounded-lg subtle-bg border app-border flex items-center justify-center flex-shrink-0">
                    <Icon className={`w-4 h-4 ${card.iconColor}`} />
                  </div>
                </div>

                <div className="relative mt-2.5 flex items-end justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex items-baseline gap-1">
                      <span className="text-[34px] xl:text-[36px] font-semibold text-primary kpi-number leading-none">
                        {!Number.isNaN(numVal) && rawStr !== '—' ? (
                          <AnimatedCounter value={numVal} suffix={isPct ? '%' : ''} />
                        ) : (
                          card.value
                        )}
                      </span>
                      {card.suffix && (
                        <span className="text-sm font-medium text-secondary kpi-number">{card.suffix}</span>
                      )}
                    </div>
                    <p className="text-[13px] text-secondary mt-1.5 leading-snug line-clamp-2">{card.detail}</p>
                  </div>

                  {card.sparkKey && (
                    <div className="w-20 h-10 flex-shrink-0">
                      <ResponsiveContainer width="100%" height="100%">
                        <AreaChart data={trends}>
                          <Area
                            type="monotone"
                            dataKey={card.sparkKey}
                            stroke={card.sparkColor}
                            strokeWidth={1.75}
                            fill={card.sparkColor}
                            fillOpacity={0.18}
                          />
                        </AreaChart>
                      </ResponsiveContainer>
                    </div>
                  )}

                  {card.factors && card.factors.length > 0 && (
                    <div className="flex items-end gap-1 h-8 flex-shrink-0" title="Health factor scores">
                      {card.factors.map((f) => (
                        <motion.div
                          key={f.label}
                          initial={{ height: '15%' }}
                          animate={{ height: `${Math.max(20, Math.min(100, Number(f.score) || 0))}%` }}
                          transition={{ duration: MOTION_DURATION.chart, ease: MOTION_EASE }}
                          className="w-1.5 rounded-full bg-[#e8cf88]/85"
                        />
                      ))}
                    </div>
                  )}
                </div>

                {card.progress !== undefined && (
                  <div className="relative mt-3 h-1 rounded-full track-bg overflow-hidden">
                    <motion.div
                      initial={{ width: 0 }}
                      animate={{ width: `${Math.min(100, Math.max(0, Number(card.progress) || 0))}%` }}
                      transition={{ duration: MOTION_DURATION.chart, ease: MOTION_EASE }}
                      className={`h-full rounded-full ${card.barColor}`}
                    />
                  </div>
                )}
              </SpotlightCard>
            </motion.div>
          );
        })}
      </motion.section>

      {/* 3. ANALYTICS SHOWCASE & CENTRALOPS AI INTELLIGENCE */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-4 lg:gap-5 items-stretch">
        {/* Left: Stripe-inspired Analytics Area */}
        <div className="lg:col-span-7">
          <SectionCard
            className="h-full"
            title={
              showDeptChart
                ? 'Department Performance & Completion'
                : hasMultiPeriodTrend
                  ? 'Recorded Task Velocity'
                  : 'Task Lifecycle Distribution'
            }
            subtitle={
              showDeptChart
                ? 'Real completion rate (%) and active workload across departments'
                : hasMultiPeriodTrend
                  ? 'Created vs completed tasks by recorded period'
                  : 'Current workspace task counts by status'
            }
            action={
              <div className="flex items-center gap-1 rounded-lg muted-bg p-0.5 border app-border">
                <button
                  type="button"
                  onClick={() => setAnalyticsMode('overview')}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors ${
                    analyticsMode === 'overview' ? 'bg-[#d4af37]/15 text-[#e8cf88]' : 'text-muted hover:text-primary'
                  }`}
                >
                  Primary
                </button>
                <button
                  type="button"
                  onClick={() => setAnalyticsMode('status')}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-medium transition-colors ${
                    analyticsMode === 'status' ? 'bg-[#d4af37]/15 text-[#e8cf88]' : 'text-muted hover:text-primary'
                  }`}
                >
                  Status
                </button>
              </div>
            }
          >
            <div className="p-4 sm:p-5 flex flex-col justify-between h-full">
              <div className="h-60 xl:h-64 w-full">
                {showDeptChart ? (
                  <ResponsiveContainer width="100%" height={240}>
                    <BarChart data={deptData} margin={{ top: 8, right: 12, bottom: 8, left: -16 }}>
                      <defs>
                        <linearGradient id="execDeptGold" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor={chartGold} stopOpacity={0.95} />
                          <stop offset="100%" stopColor={chartGoldEnd} stopOpacity={0.7} />
                        </linearGradient>
                        <linearGradient id="execDeptEmerald" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor={chartEmerald} stopOpacity={0.9} />
                          <stop offset="100%" stopColor="#059669" stopOpacity={0.6} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" stroke="var(--grid-stroke)" vertical={false} />
                      <XAxis dataKey="department" interval={0} stroke="var(--text-muted)" tick={{ fontSize: 11, fill: 'var(--text-secondary)' }} axisLine={false} tickLine={false} />
                      <YAxis stroke="var(--text-muted)" tick={{ fontSize: 11, fill: 'var(--text-secondary)' }} axisLine={false} tickLine={false} />
                      <Tooltip content={<CustomChartTooltip />} cursor={{ fill: 'var(--gold-soft)' }} />
                      <Bar name="Completion %" dataKey="completionRate" fill="url(#execDeptGold)" radius={[6, 6, 0, 0]} maxBarSize={36} />
                      <Bar name="Completed Tasks" dataKey="completedTasks" fill="url(#execDeptEmerald)" radius={[6, 6, 0, 0]} maxBarSize={36} />
                    </BarChart>
                  </ResponsiveContainer>
                ) : hasMultiPeriodTrend && analyticsMode === 'overview' ? (
                  <ResponsiveContainer width="100%" height={240}>
                    <AreaChart data={trends} margin={{ top: 8, right: 12, bottom: 0, left: -16 }}>
                      <defs>
                        <linearGradient id="execTrendComp" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor={chartEmerald} stopOpacity={0.32} />
                          <stop offset="95%" stopColor={chartEmerald} stopOpacity={0} />
                        </linearGradient>
                        <linearGradient id="execTrendCrea" x1="0" y1="0" x2="0" y2="1">
                          <stop offset="5%" stopColor={chartGold} stopOpacity={0.28} />
                          <stop offset="95%" stopColor={chartGold} stopOpacity={0} />
                        </linearGradient>
                      </defs>
                      <CartesianGrid strokeDasharray="3 3" stroke="var(--grid-stroke)" vertical={false} />
                      <XAxis dataKey="period" interval={0} stroke="var(--text-muted)" tick={{ fontSize: 11, fill: 'var(--text-secondary)' }} axisLine={false} tickLine={false} />
                      <YAxis allowDecimals={false} stroke="var(--text-muted)" tick={{ fontSize: 11, fill: 'var(--text-secondary)' }} axisLine={false} tickLine={false} />
                      <Tooltip content={<CustomChartTooltip />} />
                      <Area name="Completed" type="monotone" dataKey="completed" stroke={chartEmerald} strokeWidth={2} fill="url(#execTrendComp)" />
                      <Area name="Created" type="monotone" dataKey="created" stroke={chartGold} strokeWidth={2} fill="url(#execTrendCrea)" />
                    </AreaChart>
                  </ResponsiveContainer>
                ) : (
                  <div className="flex flex-col items-center justify-center h-full">
                    <ResponsiveContainer width="100%" height={200}>
                      <PieChart>
                        <Pie
                          data={statusData.filter((s) => Number(s.value) > 0)}
                          dataKey="value"
                          nameKey="name"
                          cx="50%"
                          cy="50%"
                          innerRadius={50}
                          outerRadius={80}
                          paddingAngle={3}
                          stroke="none"
                          isAnimationActive={false}
                        >
                          {statusData
                            .filter((s) => Number(s.value) > 0)
                            .map((entry, idx) => (
                              <Cell key={entry.name} fill={donutPalette[idx % donutPalette.length]} />
                            ))}
                        </Pie>
                        <Tooltip content={<CustomChartTooltip />} />
                      </PieChart>
                    </ResponsiveContainer>
                    <div className="flex flex-wrap items-center justify-center gap-3 text-[11px] text-secondary mt-1">
                      {statusData.map((entry, idx) => (
                        <span key={entry.name} className="inline-flex items-center gap-1.5">
                          <span
                            className="w-2 h-2 rounded-full"
                            style={{ backgroundColor: donutPalette[idx % donutPalette.length] }}
                          />
                          <span>{entry.name}: {entry.value}</span>
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              {/* Compact Team Workload Distribution Strip */}
              {user.role !== 'employee' && workloadMembers.length > 0 && (
                <div className="mt-4 pt-3.5 border-t app-border space-y-2.5">
                  <div className="flex items-center justify-between text-[13px]">
                    <span className="font-medium text-secondary">Team Workload Balance</span>
                    <Link to="/analytics" className="text-[#e8cf88] hover:underline">Full breakdown →</Link>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    {workloadMembers.slice(0, 4).map((m) => (
                      <div key={m.userId} className="px-3 py-2 rounded-lg subtle-bg border app-border flex items-center justify-between gap-2 text-sm">
                        <div className="min-w-0">
                          <p className="font-medium text-primary truncate">{m.name}</p>
                          <p className="text-xs text-secondary">{m.activeTasks} active · {m.estimatedHours}h</p>
                        </div>
                        <StatusPill
                          label={m.loadStatus}
                          tone={m.loadStatus === 'overloaded' ? 'danger' : m.loadStatus === 'high' ? 'warning' : 'success'}
                        />
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </SectionCard>
        </div>

        {/* Right: Operational Health & CentralOps AI Signature Panel */}
        <div className="lg:col-span-5">
          <SectionCard
            featured
            className="h-full"
            title="CentralOps AI Intelligence"
            subtitle="Recommendations separated from verified workspace state"
            action={<StatusPill label="AI Insights" tone="gold" dot={false} />}
          >
            <div className="p-4 sm:p-5 space-y-3.5">
              {/* Verified System Health Readout */}
              {aiOverview?.health && (
                <div className="p-3.5 rounded-xl inset-bg border app-border flex items-center gap-3.5">
                  <CircularProgress value={healthOverall || 0} size={76} strokeWidth={6} label="Health" />
                  <div className="flex-1 min-w-0 space-y-2">
                    <div className="flex items-center justify-between">
                      <p className="text-[13px] font-semibold text-[#e8cf88]">{healthLabel}</p>
                      <Link to="/ai-assistant" className="text-xs text-secondary hover:text-primary">
                        Copilot →
                      </Link>
                    </div>
                    <div className="grid grid-cols-2 gap-x-3 gap-y-1.5">
                      {healthFactors.map((f) => (
                        <div key={f.label} className="space-y-0.5">
                          <div className="flex justify-between text-[11px]">
                            <span className="text-secondary truncate">{f.label}</span>
                            <span className="font-semibold text-primary kpi-number">{f.score}%</span>
                          </div>
                          <div className="h-1 rounded-full track-bg overflow-hidden">
                            <motion.div
                              initial={{ width: 0 }}
                              animate={{ width: `${f.score}%` }}
                              transition={{ duration: MOTION_DURATION.chart, ease: MOTION_EASE }}
                              className="h-full bg-gradient-to-r from-[#e8cf88] to-[#a88224] rounded-full"
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </div>
              )}

              {/* Generated AI Recommendations */}
              <div className="space-y-2.5">
                <p className="text-[11px] uppercase tracking-wider text-[#e8cf88]/90 font-semibold">
                  AI-Recommended Actions
                </p>
                {recommendations.slice(0, 3).map((rec) => (
                  <div
                    key={rec.id}
                    className="p-3 rounded-xl subtle-bg border app-border hover:border-[color:var(--border-strong)] transition-colors space-y-1.5"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-sm font-semibold text-primary">{rec.title}</p>
                      <StatusPill
                        label={rec.priority}
                        tone={rec.priority === 'high' ? 'danger' : rec.priority === 'medium' ? 'warning' : 'gold'}
                      />
                    </div>
                    <p className="text-sm text-secondary leading-relaxed">{rec.description}</p>
                    <div className="flex items-center justify-between pt-0.5">
                      <button
                        type="button"
                        onClick={() => openAssistantWithPrompt(`Explain and help me resolve: ${rec.title}`)}
                        className="text-xs font-medium text-[#e8cf88] hover:underline flex items-center gap-1"
                      >
                        <SparklesIcon className="w-3.5 h-3.5" /> Ask AI
                      </button>
                      {rec.route && (
                        <Link to={rec.route} className="text-xs text-secondary hover:text-primary flex items-center gap-1">
                          {rec.actionLabel || 'Open'} <ArrowRightIcon className="w-3 h-3" />
                        </Link>
                      )}
                    </div>
                  </div>
                ))}
              </div>

              {aiOverview?.missingSignals?.length > 0 && (
                <p className="text-xs text-muted pt-1 border-t app-border">
                  Data signal note: {aiOverview.missingSignals[0]}
                </p>
              )}
            </div>
          </SectionCard>
        </div>
      </section>

      {/* 4. PRIORITY ATTENTION FEED & ACTIVITY TIMELINE */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-4 lg:gap-5 items-stretch">
        <div className="lg:col-span-7">
          <SectionCard
            className="h-full"
            title="Priority Attention Feed"
            subtitle="Urgent deliverables, overdue work, and dependency blockers"
            action={
              <Link to="/priority-queue" className="text-[13px] font-medium text-[#e8cf88] hover:underline whitespace-nowrap">
                View Queue →
              </Link>
            }
          >
            {queueItems.length === 0 ? (
              <div className="px-5 py-8 text-center space-y-2">
                <CheckCircleIcon className="w-7 h-7 text-emerald-400/80 mx-auto" />
                <p className="text-sm font-medium text-primary">All active priorities are clear</p>
                <p className="text-xs text-secondary">No overdue or urgent active tasks are flagged in your scope.</p>
              </div>
            ) : (
              <div className="divide-y app-border">
                {queueItems.slice(0, 5).map((item) => {
                  const barTone =
                    item.urgencyLabel === 'critical'
                      ? 'border-l-rose-400'
                      : item.urgencyLabel === 'urgent'
                        ? 'border-l-amber-400'
                        : 'border-l-sky-400';
                  return (
                    <div
                      key={item.id}
                      className={`px-4 sm:px-5 py-3 border-l-2 ${barTone} flex items-center justify-between gap-4 hover-surface transition-colors`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <p className="text-sm font-medium text-primary truncate">{item.title}</p>
                          <StatusPill
                            label={`${item.urgencyLabel} · ${item.priorityScore}`}
                            tone={item.urgencyLabel === 'critical' ? 'danger' : item.urgencyLabel === 'urgent' ? 'warning' : 'info'}
                          />
                        </div>
                        <p className="text-xs text-secondary mt-0.5">
                          {item.assigneeName} · Due {item.deadline ? new Date(item.deadline).toLocaleDateString() : '—'} ·{' '}
                          {item.reasons[0]}
                        </p>
                      </div>
                      <Link to="/priority-queue" className="ops-btn-secondary px-3 py-1.5 rounded-lg text-xs whitespace-nowrap">
                        Inspect
                      </Link>
                    </div>
                  );
                })}
              </div>
            )}
          </SectionCard>
        </div>

        <div className="lg:col-span-5">
          <SectionCard
            className="h-full"
            title="Activity & Upcoming Timeline"
            subtitle="Meetings, deadlines, and operational events"
            action={
              <Link to="/meetings" className="text-[13px] text-secondary hover:text-primary whitespace-nowrap">
                Schedule →
              </Link>
            }
          >
            {timelineEvents.length === 0 ? (
              <div className="px-5 py-8 text-center space-y-2">
                <ClockIcon className="w-7 h-7 text-muted mx-auto" />
                <p className="text-sm font-medium text-primary">No upcoming events</p>
                <p className="text-xs text-secondary">Scheduled meetings and operational events will appear here.</p>
              </div>
            ) : (
              <div className="p-4 sm:p-5">
                <div className="relative pl-5 border-l app-border space-y-3.5">
                  {timelineEvents.map((ev) => (
                    <div key={ev.id} className="relative">
                      <span className={`absolute -left-[25px] top-1.5 w-2.5 h-2.5 rounded-full ring-4 ring-[color:var(--bg-surface)] ${ev.dotClass}`} />
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-primary capitalize truncate">{ev.title}</p>
                          <p className="text-xs text-secondary mt-0.5 truncate">{ev.meta}</p>
                        </div>
                        <Link to={ev.route} className="text-xs text-[#e8cf88] hover:underline whitespace-nowrap">
                          {ev.actionText} →
                        </Link>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </SectionCard>
        </div>
      </section>
    </motion.div>
  );
};

export default Dashboard;
