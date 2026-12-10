const scopedContextService = require('./scopedContextService');
const taskService = require('../taskService');
const alertService = require('../alertService');
const dbService = require('../../utils/dbService');

function resolveDependencyTask(depId, taskById) {
  const raw = String(depId || '').trim();
  if (!raw) return null;
  if (taskById.has(raw)) return taskById.get(raw);
  const taskMatch = raw.match(/^TASK-0*(\d+)$/i);
  if (taskMatch && taskById.has(taskMatch[1])) {
    return taskById.get(taskMatch[1]);
  }
  return null;
}

class PredictiveAlertService {
  async generatePredictiveAlerts(user, preloadedData = null) {
    const data = preloadedData || (await scopedContextService.loadScopedWorkspaceData(user));
    const now = Date.now();
    const candidates = [];

    const activeTasks = data.tasks.filter((t) => t.status !== 'completed' && t.status !== 'cancelled');
    const taskById = new Map(data.tasks.map((t) => [String(t.id), t]));

    // 1. Overdue & critical deadline risks
    const overdueTasks = activeTasks.filter(
      (t) => t.status === 'overdue' || (t.deadline && new Date(t.deadline).getTime() < now)
    );
    if (overdueTasks.length > 0) {
      candidates.push({
        sourceKey: `predictive:overdue:${user.role}`,
        title: `${overdueTasks.length} Overdue Task(s) Requiring Immediate Action`,
        severity: 'high',
        category: 'deadline_risk',
        reason: 'Active tasks have passed their scheduled deadline without reaching completed status.',
        basisExplanation: `Detected ${overdueTasks.length} non-completed task(s) with deadline timestamps earlier than ${new Date(now).toISOString().split('T')[0]}.`,
        supportingData: {
          count: overdueTasks.length,
          tasks: overdueTasks.slice(0, 5).map((t) => ({
            id: t.id,
            title: t.title,
            deadline: t.deadline,
            assignee: data.employeeNameByUserId.get(String(t.assignedTo)) || 'Unassigned'
          }))
        },
        recommendedAction: 'Escalate overdue deliverables, remove blockers, or confirm updated deadlines in Tasks.',
        moduleRoute: '/priority-queue'
      });
    }

    // 2. Upcoming 48h deadlines at low progress
    const dueSoon = activeTasks.filter((t) => {
      if (!t.deadline) return false;
      const diffHours = (new Date(t.deadline).getTime() - now) / (1000 * 60 * 60);
      return diffHours >= 0 && diffHours <= 48 && Number(t.progress || 0) < 60;
    });
    if (dueSoon.length > 0) {
      candidates.push({
        sourceKey: `predictive:due48h:${user.role}`,
        title: `${dueSoon.length} Task(s) Due Within 48 Hours Below 60% Progress`,
        severity: 'high',
        category: 'upcoming_deadline',
        reason: 'Remaining time window is under 48 hours while reported completion progress remains under 60%.',
        basisExplanation: `Cross-checked task deadlines within the next 48 hours against current task.progress values.`,
        supportingData: {
          count: dueSoon.length,
          tasks: dueSoon.slice(0, 5).map((t) => ({ id: t.id, title: t.title, progress: Number(t.progress || 0), deadline: t.deadline }))
        },
        recommendedAction: 'Check progress with assignees today and clear competing assignments.',
        moduleRoute: '/tasks'
      });
    }

    // 3. Critical unassigned tasks or blocked dependencies
    const unassignedCritical = activeTasks.filter(
      (t) =>
        !t.assignedTo &&
        (t.priority === 'high' || t.priority === 'critical' || taskService.evaluateTaskDelayRisk(t).delayRisk === 'critical')
    );
    if (unassignedCritical.length > 0) {
      candidates.push({
        sourceKey: `predictive:unassigned:${user.role}`,
        title: `${unassignedCritical.length} High-Priority Unassigned Task(s)`,
        severity: 'high',
        category: 'unassigned_critical',
        reason: 'High-priority or deadline-sensitive tasks have no assigned owner.',
        basisExplanation: 'Inspected active tasks where assignedTo is empty and priority is high or delay risk is critical.',
        supportingData: {
          count: unassignedCritical.length,
          tasks: unassignedCritical.map((t) => ({ id: t.id, title: t.title, deadline: t.deadline }))
        },
        recommendedAction: 'Use the AI Assignment Advisor in Tasks to assign the best-balanced owner.',
        moduleRoute: '/tasks'
      });
    }

    const blockedTasks = activeTasks.filter(
      (t) =>
        t.status === 'blocked' ||
        (t.dependencies || []).some((depId) => {
          const dep = resolveDependencyTask(depId, taskById);
          return dep && dep.status !== 'completed';
        })
    );
    if (blockedTasks.length > 0) {
      candidates.push({
        sourceKey: `predictive:blocked:${user.role}`,
        title: `${blockedTasks.length} Task(s) Blocked by Unfinished Dependencies`,
        severity: 'medium',
        category: 'bottleneck',
        reason: 'Downstream tasks depend on upstream tasks that are not yet marked completed.',
        basisExplanation: 'Evaluated task.dependencies arrays against linked task completion statuses.',
        supportingData: {
          count: blockedTasks.length,
          tasks: blockedTasks.slice(0, 5).map((t) => ({ id: t.id, title: t.title, dependencies: t.dependencies }))
        },
        recommendedAction: 'Prioritize upstream dependency tasks in AI Priority Queue.',
        moduleRoute: '/priority-queue'
      });
    }

    // 4. Overloaded employees (admin & manager scope only)
    if (user.role !== 'employee') {
      const overloaded = data.employees
        .map((emp) => {
          const empTasks = activeTasks.filter((t) => String(t.assignedTo) === String(emp.userId));
          const hours = empTasks.reduce((s, t) => s + (Number(t.estimatedHours) || 0), 0);
          return { userId: emp.userId, name: emp.name, count: empTasks.length, hours };
        })
        .filter((e) => e.count >= 8 || e.hours >= 45);

      if (overloaded.length > 0) {
        candidates.push({
          sourceKey: `predictive:overload:${user.role}`,
          title: `${overloaded.length} Overloaded Employee(s) Detected`,
          severity: 'medium',
          category: 'workload_overload',
          reason: 'Assignees exceed the capacity threshold (>= 8 active tasks or >= 45 estimated hours).',
          basisExplanation: 'Aggregated non-completed tasks and estimatedHours per active employee.',
          supportingData: { employees: overloaded },
          recommendedAction: 'Rebalance assignments using Analytics & Task Assignment Advisor.',
          moduleRoute: '/analytics'
        });
      }
    }

    // 5. Projects at risk of missing deadlines
    const projectRisks = {};
    for (const t of activeTasks) {
      const pName = t.projectName || 'General Operations';
      const evalRes = taskService.evaluateTaskDelayRisk(t);
      if (evalRes.delayRisk === 'high' || evalRes.delayRisk === 'critical') {
        if (!projectRisks[pName]) projectRisks[pName] = [];
        projectRisks[pName].push({ id: t.id, title: t.title, delayRisk: evalRes.delayRisk });
      }
    }
    for (const [projectName, riskyTasks] of Object.entries(projectRisks)) {
      candidates.push({
        sourceKey: `predictive:project:${projectName}`,
        title: `Project "${projectName}" At Risk (${riskyTasks.length} Flagged Task(s))`,
        severity: riskyTasks.some((t) => t.delayRisk === 'critical') ? 'high' : 'medium',
        category: 'project_risk',
        reason: `Project contains ${riskyTasks.length} active task(s) evaluated at high or critical delay risk.`,
        basisExplanation: 'Aggregated multi-factor task delay risk evaluations grouped by projectName.',
        supportingData: { projectName, riskyTasks: riskyTasks.slice(0, 5) },
        recommendedAction: `Schedule a targeted review meeting for ${projectName} or reallocate effort.`,
        moduleRoute: '/analytics'
      });
    }

    // 6. Unresolved high-severity alerts / overdue meeting action items (exclude self-generated predictive alerts)
    const unresolvedCriticalAlerts = data.alerts.filter(
      (a) =>
        a.status === 'active' &&
        (a.severity === 'high' || a.severity === 'critical') &&
        !a.acknowledged &&
        a.type !== 'AI_PREDICTIVE_ALERT'
    );
    if (unresolvedCriticalAlerts.length > 0) {
      candidates.push({
        sourceKey: `predictive:unack-alerts:${user.role}`,
        title: `${unresolvedCriticalAlerts.length} Unacknowledged High-Severity Alert(s)`,
        severity: 'high',
        category: 'unresolved_alert',
        reason: 'High-severity operational alerts remain unacknowledged.',
        basisExplanation: 'Checked active alerts where severity === "high" and acknowledged === false.',
        supportingData: {
          alerts: unresolvedCriticalAlerts.slice(0, 5).map((a) => ({ id: a.id, title: a.title, createdAt: a.createdAt }))
        },
        recommendedAction: 'Review and acknowledge active high-severity alerts in the Alerts Center.',
        moduleRoute: '/alerts'
      });
    }

    const pendingActionItems = [];
    for (const m of data.meetings) {
      for (const item of m.actionItems || []) {
        if (item.status !== 'completed') {
          pendingActionItems.push({ meetingId: m.id, meetingTitle: m.title, task: item.title, ownerName: item.ownerName || 'Unassigned', dueDate: item.dueDate || null });
        }
      }
    }
    if (pendingActionItems.length > 0) {
      candidates.push({
        sourceKey: `predictive:meeting-actions:${user.role}`,
        title: `${pendingActionItems.length} Unresolved Meeting Action Item(s)`,
        severity: 'low',
        category: 'meeting_followup',
        reason: 'Extracted meeting action items have not yet been marked completed.',
        basisExplanation: 'Scanned actionItems arrays stored on scoped meeting records.',
        supportingData: { items: pendingActionItems.slice(0, 5) },
        recommendedAction: 'Track and close pending meeting follow-ups on the Meetings page.',
        moduleRoute: '/meetings'
      });
    }

    // Deduplicate by sourceKey within candidate set
    const seen = new Set();
    const predictiveAlerts = candidates.filter((c) => {
      if (seen.has(c.sourceKey)) return false;
      seen.add(c.sourceKey);
      return true;
    });

    return {
      scope: data.scope,
      evaluatedAt: new Date().toISOString(),
      count: predictiveAlerts.length,
      predictiveAlerts
    };
  }

  async syncPredictiveAlerts(user) {
    if (user.role === 'employee') {
      const error = new Error('Only managers and administrators can publish predictive alerts');
      error.statusCode = 403;
      throw error;
    }

    const { predictiveAlerts } = await this.generatePredictiveAlerts(user);
    const existingActive = await dbService.findAll('alerts', { status: 'active' });
    const existingSourceKeys = new Set(
      existingActive.map((a) => a.metadata?.sourceKey).filter(Boolean)
    );

    const created = [];
    const skippedDuplicates = [];
    for (const pred of predictiveAlerts) {
      if (existingSourceKeys.has(pred.sourceKey)) {
        skippedDuplicates.push(pred.title);
        continue;
      }
      const alert = await alertService.createAlert({
        type: 'AI_PREDICTIVE_ALERT',
        severity: pred.severity,
        priority: pred.severity,
        title: pred.title,
        message: `${pred.reason} Recommended action: ${pred.recommendedAction}`,
        createdBy: user.id,
        createdByName: user.name,
        createdByRole: user.role,
        tags: ['ai-predictive', pred.category],
        metadata: {
          source: 'ai-predictive-engine',
          sourceKey: pred.sourceKey,
          moduleRoute: pred.moduleRoute,
          basisExplanation: pred.basisExplanation,
          supportingData: pred.supportingData
        }
      });
      created.push(alert);
      existingSourceKeys.add(pred.sourceKey);
    }

    return {
      evaluated: predictiveAlerts.length,
      createdCount: created.length,
      skippedDuplicatesCount: skippedDuplicates.length,
      createdAlerts: created
    };
  }
}

module.exports = new PredictiveAlertService();
