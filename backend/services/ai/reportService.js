const scopedContextService = require('./scopedContextService');
const intelligenceService = require('./intelligenceService');
const predictiveAlertService = require('./predictiveAlertService');
const { aiProvider, sanitizeForPrompt } = require('./aiProvider');

const REPORT_TYPES = [
  'weekly_operations',
  'monthly_performance',
  'employee_performance',
  'department_performance',
  'project_status',
  'task_completion',
  'executive_summary'
];

class ReportService {
  async generateReport({ reportType = 'weekly_operations', targetUserId = null, department = null }, user, preloadedData = null) {
    if (!REPORT_TYPES.includes(reportType)) {
      const error = new Error(`Unsupported report type: ${reportType}`);
      error.statusCode = 400;
      throw error;
    }

    if (
      user.role === 'employee' &&
      !['task_completion', 'weekly_operations', 'employee_performance'].includes(reportType)
    ) {
      const error = new Error('Employees can only generate personal task or performance summaries');
      error.statusCode = 403;
      throw error;
    }

    const data = preloadedData || (await scopedContextService.loadScopedWorkspaceData(user));
    const [bi, priorityQueue, predictive] = await Promise.all([
      intelligenceService.getBusinessIntelligence(user, { department }, data),
      intelligenceService.getPriorityQueue(user, data),
      predictiveAlertService.generatePredictiveAlerts(user, data)
    ]);

    const m = bi.calculatedMetrics;
    const generatedAt = new Date().toISOString();
    const dateLabel = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

    let title = `CentralOps Report — ${dateLabel}`;
    let keyMetrics = [
      { label: 'Total Tasks', value: m.totalTasks },
      { label: 'Completed Tasks', value: `${m.completedTasks} (${m.completionRate}%)` },
      { label: 'Overdue Active Tasks', value: m.overdueTasks },
      { label: 'Compliance Coverage', value: `${m.complianceRate}%` }
    ];
    let supportingData = {};

    if (reportType === 'employee_performance') {
      const targetId = user.role === 'employee' ? user.id : targetUserId;
      const targetRows = targetId
        ? m.employeeProductivity.filter((e) => String(e.userId) === String(targetId))
        : m.employeeProductivity;
      title = `Employee Performance Report — ${dateLabel}`;
      keyMetrics = [
        { label: 'Employees Evaluated', value: targetRows.length },
        { label: 'Completed Tasks', value: targetRows.reduce((s, r) => s + r.completedTasks, 0) },
        { label: 'Active Tasks', value: targetRows.reduce((s, r) => s + r.activeTasks, 0) },
        { label: 'Overdue Tasks', value: targetRows.reduce((s, r) => s + r.overdueTasks, 0) }
      ];
      supportingData = { employees: targetRows };
    } else if (reportType === 'department_performance') {
      title = `Department Performance Report — ${dateLabel}`;
      supportingData = { departments: m.departmentPerformance };
    } else if (reportType === 'project_status') {
      title = `Project Status Report — ${dateLabel}`;
      keyMetrics = [
        { label: 'Tracked Projects', value: m.projectProgress.length },
        { label: 'At-Risk Projects', value: m.projectProgress.filter((p) => p.health === 'at-risk').length },
        { label: 'Task Completion', value: `${m.completionRate}%` },
        { label: 'Overdue Tasks', value: m.overdueTasks }
      ];
      supportingData = { projects: m.projectProgress };
    } else if (reportType === 'task_completion') {
      title = `Task Completion Report — ${dateLabel}`;
      supportingData = {
        statusDistribution: m.statusDistribution,
        priorityQueueTop: priorityQueue.queue.slice(0, 8)
      };
    } else if (reportType === 'monthly_performance') {
      title = `Monthly Performance Report — ${dateLabel}`;
      supportingData = {
        completionTrends: m.completionTrends,
        monthOverMonth: m.monthOverMonth,
        teamProductivity: m.teamProductivity,
        departments: m.departmentPerformance,
        employees: m.employeeProductivity.slice(0, 10)
      };
    } else if (reportType === 'executive_summary') {
      title = `Executive Operations Summary — ${dateLabel}`;
      supportingData = {
        departments: m.departmentPerformance,
        teamProductivity: m.teamProductivity,
        incidentAnalytics: m.incidentAnalytics,
        operationalRisks: m.operationalRisks,
        projects: m.projectProgress,
        meetingsCount: data.meetings.length
      };
    } else {
      title = `Weekly Operations Report — ${dateLabel}`;
      supportingData = {
        projects: m.projectProgress,
        priorityQueueTop: priorityQueue.queue.slice(0, 5),
        upcomingMeetings: data.meetings.filter((mt) => mt.status !== 'cancelled').slice(0, 5)
      };
    }

    const trends = m.completionTrends.map(
      (t) => `${t.period}: ${t.completed} completed out of ${t.created} recorded tasks (${t.active} active)`
    );
    const findings = bi.aiInterpretations.keyFindings;
    const risks = predictive.predictiveAlerts.map((a) => `[${a.severity.toUpperCase()}] ${a.title} — ${a.reason}`);
    let recommendations = bi.aiInterpretations.recommendations;
    let narrativeSummary = bi.aiInterpretations.executiveSummary;

    const cfg = aiProvider.getConfig();
    if (cfg.externalLLMConfigured) {
      try {
        const res = await aiProvider.generate({
          systemPrompt: [
            `Write a concise executive narrative paragraph for a ${reportType} report using ONLY numbers inside <workspace_data>.`,
            sanitizeForPrompt({ keyMetrics, findings, risks, recommendations })
          ].join('\n'),
          messages: [{ role: 'user', content: `Summarize ${title}` }]
        });
        if (res?.text) narrativeSummary = res.text;
      } catch {
        // Preserve grounded summary
      }
    }

    const markdownExport = [
      `# ${title}`,
      `Generated: ${generatedAt} | Scope: ${bi.scope.toUpperCase()} | Role: ${user.role.toUpperCase()}`,
      '',
      '## Executive Summary',
      narrativeSummary,
      '',
      '## Key Calculated Metrics',
      ...keyMetrics.map((k) => `- **${k.label}**: ${k.value}`),
      '',
      '## Trends',
      ...(trends.length ? trends.map((t) => `- ${t}`) : ['- Insufficient historical task periods recorded yet.']),
      '',
      '## Important Findings',
      ...findings.map((f) => `- ${f}`),
      '',
      '## Identified Risks',
      ...(risks.length ? risks.map((r) => `- ${r}`) : ['- No active predictive risks detected.']),
      '',
      '## Recommendations',
      ...recommendations.map((r) => `- ${r}`)
    ].join('\n');

    return {
      reportType,
      title,
      scope: bi.scope,
      generatedAt,
      provider: cfg.activeProvider,
      model: cfg.activeModel,
      narrativeSummary,
      keyMetrics,
      trends,
      findings,
      risks,
      recommendations,
      supportingData,
      markdownExport
    };
  }
}

module.exports = new ReportService();
