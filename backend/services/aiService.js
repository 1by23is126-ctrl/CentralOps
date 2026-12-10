const dbService = require('../utils/dbService');
const taskService = require('./taskService');
const interviewService = require('./interviewService');
const complianceService = require('./complianceService');
const scopedContextService = require('./ai/scopedContextService');

const ENGINE_CONFIG = {
  engineMode: 'explainable-context-retrieval',
  externalProviderConfigured: Boolean(process.env.OPENAI_API_KEY || process.env.GEMINI_API_KEY),
  modelLabel: 'CentralOps Operations Intelligence Engine v1',
  methodology: 'Deterministic multi-factor risk scoring and RBAC-scoped record retrieval over live workspace collections',
  disclaimer:
    'Insights are grounded in current workspace records using explainable heuristics. No external LLM credentials are required, and employee data is never used for model training.'
};

class AIService {
  getConfig(user) {
    return {
      ...ENGINE_CONFIG,
      rbacScope: user.role,
      capabilities: [
        'Operations Health Scoring',
        'Multi-Factor Task Delay Risk Analysis',
        'Workload & Capacity Rebalancing',
        'Compliance Gap Detection',
        ...(user.role !== 'employee' ? ['Candidate Fit Breakdown', 'Operational Brief Drafting', 'Automated Risk Scans'] : [])
      ]
    };
  }

  async loadScopedWorkspaceData(user) {
    return scopedContextService.loadScopedWorkspaceData(user);
  }

  evaluateTasks(tasks, employeeNameByUserId) {
    const activeTasks = tasks.filter((t) => t.status !== 'completed' && t.status !== 'cancelled');
    const summary = { critical: 0, high: 0, medium: 0, none: 0, activeTotal: activeTasks.length, total: tasks.length };

    const evaluated = activeTasks.map((task) => {
      const evalResult = taskService.evaluateTaskDelayRisk(task);
      summary[evalResult.delayRisk] = (summary[evalResult.delayRisk] || 0) + 1;
      const assigneeName = employeeNameByUserId.get(String(task.assignedTo)) || 'Unassigned';

      let recommendation = 'Continue tracking against scheduled milestone.';
      if (evalResult.delayRisk === 'critical') {
        recommendation = 'Escalate immediately, remove blockers, or renegotiate deadline.';
      } else if (evalResult.delayRisk === 'high') {
        recommendation = 'Check progress with assignee today and reprioritize competing work.';
      } else if (evalResult.delayRisk === 'medium') {
        recommendation = 'Schedule a quick progress check before deadline enters 48-hour window.';
      }

      return {
        id: task.id,
        title: task.title,
        status: task.status,
        priority: task.priority,
        deadline: task.deadline,
        progress: Number(task.progress || 0),
        estimatedHours: task.estimatedHours || null,
        assigneeName,
        assignedTo: task.assignedTo,
        delayRisk: evalResult.delayRisk,
        riskScore: evalResult.score,
        daysUntilDeadline: evalResult.daysUntilDeadline,
        factors: evalResult.factors,
        recommendation
      };
    });

    evaluated.sort((a, b) => b.riskScore - a.riskScore);
    return { summary, evaluated };
  }

  evaluateWorkload(employees, tasks, userRole) {
    const activeTasks = tasks.filter((t) => t.status !== 'completed' && t.status !== 'cancelled');

    const members = employees.map((emp) => {
      const empTasks = activeTasks.filter((t) => String(t.assignedTo) === String(emp.userId));
      const estimatedHours = empTasks.reduce((sum, t) => sum + (Number(t.estimatedHours) || 0), 0);
      const highPriorityCount = empTasks.filter((t) => t.priority === 'high' || t.priority === 'critical').length;
      const count = empTasks.length;

      let loadStatus = 'balanced';
      if (count >= 8 || estimatedHours >= 45) loadStatus = 'overloaded';
      else if (count >= 5 || estimatedHours >= 30) loadStatus = 'high';
      else if (count <= 1 && estimatedHours <= 8) loadStatus = 'available';

      return {
        userId: emp.userId,
        name: emp.name,
        department: emp.department,
        position: emp.position,
        activeTasks: count,
        highPriorityTasks: highPriorityCount,
        estimatedHours,
        loadStatus
      };
    });

    members.sort((a, b) => b.activeTasks - a.activeTasks);

    const rebalancingSuggestions = [];
    if (userRole !== 'employee' && members.length > 1) {
      const overloaded = members.filter((m) => m.loadStatus === 'overloaded' || m.loadStatus === 'high');
      const available = members.filter((m) => m.loadStatus === 'available' || m.activeTasks <= 2);

      for (const heavy of overloaded) {
        const candidate =
          available.find((a) => a.userId !== heavy.userId && a.department === heavy.department) ||
          available.find((a) => a.userId !== heavy.userId);
        if (candidate) {
          rebalancingSuggestions.push({
            fromUserId: heavy.userId,
            fromName: heavy.name,
            fromActiveTasks: heavy.activeTasks,
            toUserId: candidate.userId,
            toName: candidate.name,
            toActiveTasks: candidate.activeTasks,
            reason: `${heavy.name} carries ${heavy.activeTasks} active task(s) while ${candidate.name} has ${candidate.activeTasks} active task(s).`
          });
        }
      }
    }

    return {
      members,
      overloadedCount: members.filter((m) => m.loadStatus === 'overloaded').length,
      highLoadCount: members.filter((m) => m.loadStatus === 'high').length,
      availableCount: members.filter((m) => m.loadStatus === 'available').length,
      rebalancingSuggestions
    };
  }

  evaluateCompliance(compliance, employees, user) {
    if (user.role === 'employee') {
      const required = compliance.filter((p) => p.requiresAcknowledgment);
      const pendingPolicies = required.filter((p) => !(p.acknowledgedBy || []).includes(user.id));
      const acknowledgedCount = required.length - pendingPolicies.length;
      const rate = required.length > 0 ? Math.round((acknowledgedCount / required.length) * 100) : 100;

      return {
        scope: 'personal',
        totalPolicies: required.length,
        acknowledged: acknowledgedCount,
        pending: pendingPolicies.length,
        complianceRate: rate,
        gaps: pendingPolicies.map((p) => ({
          id: p.id,
          title: p.title,
          category: p.category,
          pendingCount: 1,
          rate: 0
        }))
      };
    }

    const headcount = Math.max(1, employees.length);
    const policyEvaluations = compliance.map((p) => {
      const ackCount = (p.acknowledgedBy || []).length;
      const rate = Math.min(100, Math.round((ackCount / headcount) * 100));
      return {
        id: p.id,
        title: p.title,
        category: p.category,
        acknowledgedCount: ackCount,
        pendingCount: Math.max(0, headcount - ackCount),
        rate
      };
    });

    const avgRate =
      policyEvaluations.length > 0
        ? Math.round(policyEvaluations.reduce((s, p) => s + p.rate, 0) / policyEvaluations.length)
        : 100;

    return {
      scope: 'organization',
      totalPolicies: policyEvaluations.length,
      complianceRate: avgRate,
      gaps: policyEvaluations.filter((p) => p.rate < 80)
    };
  }

  computeHealthScore({ taskEval, complianceEval, alerts, workload }) {
    const totalTasks = taskEval.summary.total;
    const activeTotal = taskEval.summary.activeTotal;
    const criticalOrHigh = taskEval.summary.critical + taskEval.summary.high;
    const activeAlerts = alerts.filter((a) => a.status === 'active' && !a.acknowledged);
    const highAlerts = activeAlerts.filter((a) => a.severity === 'high' || a.severity === 'critical').length;

    const deliveryScore =
      activeTotal === 0
        ? 100
        : Math.max(25, Math.round(100 - (criticalOrHigh / activeTotal) * 65 - (taskEval.summary.medium / activeTotal) * 20));
    const complianceScore = complianceEval.complianceRate;
    const alertScore = Math.max(30, 100 - highAlerts * 18 - (activeAlerts.length - highAlerts) * 7);
    const workloadScore = Math.max(40, 100 - workload.overloadedCount * 22 - workload.highLoadCount * 8);

    const overall = Math.round(
      deliveryScore * 0.35 +
      complianceScore * 0.25 +
      alertScore * 0.2 +
      workloadScore * 0.2
    );

    const healthLabel = overall >= 80 ? 'Healthy' : overall >= 60 ? 'Attention Needed' : 'At Risk';

    return {
      overall,
      healthLabel,
      factors: [
        {
          label: 'Task Delivery & Deadlines',
          score: deliveryScore,
          weight: '35%',
          detail: totalTasks === 0 ? 'No tasks logged yet' : `${criticalOrHigh} high/critical risk across ${activeTotal} active task(s)`
        },
        {
          label: 'Compliance Posture',
          score: complianceScore,
          weight: '25%',
          detail: `${complianceEval.complianceRate}% policy acknowledgment coverage`
        },
        {
          label: 'Alert Pressure',
          score: alertScore,
          weight: '20%',
          detail: `${activeAlerts.length} unacknowledged active alert(s)`
        },
        {
          label: 'Workload Balance',
          score: workloadScore,
          weight: '20%',
          detail: `${workload.overloadedCount} overloaded, ${workload.highLoadCount} high-load member(s)`
        }
      ]
    };
  }

  buildRecommendations({ taskEval, workload, complianceEval, alerts, interviews, meetings, user }) {
    const recommendations = [];

    const topRisk = taskEval.evaluated.find((t) => t.delayRisk === 'critical' || t.delayRisk === 'high');
    if (topRisk) {
      recommendations.push({
        id: `risk-${topRisk.id}`,
        priority: topRisk.delayRisk === 'critical' ? 'high' : 'medium',
        category: 'delivery',
        title: `Unblock "${topRisk.title}"`,
        description: `${topRisk.assigneeName} · ${topRisk.factors.join(' · ')}. ${topRisk.recommendation}`,
        route: '/tasks',
        actionLabel: 'Review Task',
        confidence: 'high'
      });
    }

    if (workload.rebalancingSuggestions.length > 0 && user.role !== 'employee') {
      const suggestion = workload.rebalancingSuggestions[0];
      recommendations.push({
        id: `rebalance-${suggestion.fromUserId}`,
        priority: 'medium',
        category: 'workload',
        title: `Rebalance tasks from ${suggestion.fromName}`,
        description: `${suggestion.reason} Consider moving pending lower-priority items to ${suggestion.toName}.`,
        route: '/tasks',
        actionLabel: 'Rebalance Tasks',
        confidence: 'medium'
      });
    }

    if (complianceEval.gaps.length > 0) {
      const gap = complianceEval.gaps[0];
      recommendations.push({
        id: `compliance-${gap.id}`,
        priority: 'high',
        category: 'compliance',
        title: user.role === 'employee' ? `Acknowledge "${gap.title}"` : `Close compliance gap on "${gap.title}"`,
        description:
          user.role === 'employee'
            ? `Policy "${gap.title}" (${gap.category}) is pending your acknowledgment.`
            : `${gap.pendingCount} team member(s) still need to acknowledge "${gap.title}" (${gap.rate}% complete).`,
        route: '/compliance',
        actionLabel: 'Open Compliance',
        confidence: 'high'
      });
    }

    const unackHighAlerts = alerts.filter(
      (a) => a.status === 'active' && !a.acknowledged && (a.severity === 'high' || a.severity === 'critical')
    );
    if (unackHighAlerts.length > 0) {
      recommendations.push({
        id: `alert-${unackHighAlerts[0].id}`,
        priority: 'high',
        category: 'alerts',
        title: `Triage ${unackHighAlerts.length} high-severity active alert(s)`,
        description: unackHighAlerts[0].message || unackHighAlerts[0].title,
        route: '/alerts',
        actionLabel: 'Open Alert Center',
        confidence: 'high'
      });
    }

    if (user.role !== 'employee' && interviews.length > 0) {
      const noFeedback = interviews.filter(
        (i) => i.status !== 'rejected' && (!i.feedback || i.feedback.length === 0)
      );
      if (noFeedback.length > 0) {
        recommendations.push({
          id: `interview-${noFeedback[0].id}`,
          priority: 'low',
          category: 'hiring',
          title: `Collect interview feedback for ${noFeedback[0].candidateName}`,
          description: `Candidate for ${noFeedback[0].position} currently has a preliminary score (${noFeedback[0].aiScore}/100) with 0 feedback entries.`,
          route: '/interviews',
          actionLabel: 'Review Candidate',
          confidence: 'medium'
        });
      }
    }

    const now = new Date();
    const upcomingMeetings = meetings.filter(
      (m) => m.status === 'scheduled' && new Date(`${m.date}T${m.startTime || '09:00'}`) > now
    );
    if (upcomingMeetings.length > 0) {
      const next = upcomingMeetings[0];
      recommendations.push({
        id: `meeting-${next.id}`,
        priority: 'low',
        category: 'meetings',
        title: `Prepare for "${next.title}"`,
        description: `Scheduled on ${new Date(next.date).toLocaleDateString()} at ${next.startTime} (${next.location || 'Virtual'}).`,
        route: '/meetings',
        actionLabel: 'View Schedule',
        confidence: 'high'
      });
    }

    if (recommendations.length === 0) {
      recommendations.push({
        id: 'steady-state',
        priority: 'low',
        category: 'operations',
        title: 'Operations running smoothly',
        description: 'No overdue tasks, high-severity unacknowledged alerts, or compliance gaps detected in your current scope.',
        route: '/dashboard',
        actionLabel: 'View Dashboard',
        confidence: 'high'
      });
    }

    return recommendations;
  }

  async getOperationalOverview(user, preloadedData = null) {
    const data = preloadedData || (await this.loadScopedWorkspaceData(user));
    const taskEval = this.evaluateTasks(data.tasks, data.employeeNameByUserId);
    const workload = this.evaluateWorkload(data.employees, data.tasks, user.role);
    const complianceEval = this.evaluateCompliance(data.compliance, data.employees, user);
    const health = this.computeHealthScore({ taskEval, complianceEval, alerts: data.alerts, workload });

    const activeAlerts = data.alerts.filter((a) => a.status === 'active');
    const unacknowledgedAlerts = activeAlerts.filter((a) => !a.acknowledged);

    const now = new Date();
    const upcomingMeetings = data.meetings
      .filter((m) => m.status === 'scheduled' && new Date(`${m.date}T${m.startTime || '09:00'}`) >= now)
      .sort((a, b) => new Date(`${a.date}T${a.startTime}`) - new Date(`${b.date}T${b.startTime}`))
      .slice(0, 5);

    const interviewInsights =
      user.role === 'employee'
        ? null
        : data.interviews
            .map((interview) => {
              const breakdown = interviewService.evaluateCandidateScore(interview);
              return {
                id: interview.id,
                candidateName: interview.candidateName,
                position: interview.position,
                department: interview.department,
                status: interview.status,
                date: interview.date,
                aiScore: breakdown.score,
                confidence: breakdown.confidence,
                factors: breakdown.factors
              };
            })
            .sort((a, b) => b.aiScore - a.aiScore);

    const missingSignals = [];
    const tasksWithoutHours = data.tasks.filter((t) => t.status !== 'completed' && !t.estimatedHours).length;
    if (tasksWithoutHours > 0) {
      missingSignals.push(`${tasksWithoutHours} active task(s) lack estimatedHours; workload estimates fall back to active task count.`);
    }
    if (data.tasks.length === 0) {
      missingSignals.push('No tasks exist in this scope yet.');
    } else if (taskEval.summary.activeTotal === 0) {
      missingSignals.push('All tasks in this scope are completed or cancelled; no active tasks require delay risk tracking.');
    }
    if (user.role !== 'employee' && data.interviews.length === 0) {
      missingSignals.push('No candidate interviews scheduled.');
    }

    const recommendations = this.buildRecommendations({
      taskEval,
      workload,
      complianceEval,
      alerts: data.alerts,
      interviews: data.interviews,
      meetings: data.meetings,
      user
    });

    return {
      generatedAt: new Date().toISOString(),
      engine: this.getConfig(user),
      scope: data.scope,
      health,
      taskRiskAnalysis: {
        summary: taskEval.summary,
        flaggedTasks: taskEval.evaluated.slice(0, 8)
      },
      workloadInsights: workload,
      complianceInsights: complianceEval,
      alertSummary: {
        activeTotal: activeAlerts.length,
        unacknowledged: unacknowledgedAlerts.length,
        highSeverity: activeAlerts.filter((a) => a.severity === 'high' || a.severity === 'critical').length,
        recentAlerts: activeAlerts.slice(0, 5).map((a) => ({
          id: a.id,
          type: a.type,
          severity: a.severity,
          title: a.title || a.type?.replace(/_/g, ' '),
          message: a.message || 'Operational alert triggered without details.',
          acknowledged: Boolean(a.acknowledged),
          createdAt: a.createdAt
        }))
      },
      upcomingMeetings: upcomingMeetings.map((m) => ({
        id: m.id,
        title: m.title,
        date: m.date,
        startTime: m.startTime,
        endTime: m.endTime,
        location: m.location
      })),
      interviewInsights,
      recommendations,
      dataGrounding: {
        collectionsInspected: {
          employees: data.employees.length,
          teams: data.teams.length,
          tasks: data.tasks.length,
          meetings: data.meetings.length,
          compliance: data.compliance.length,
          alerts: data.alerts.length,
          ...(user.role !== 'employee' ? { interviews: data.interviews.length } : {}),
          ...(user.role === 'admin' ? { auditLogs: data.auditLogs.length } : {})
        },
        missingSignals
      }
    };
  }

  async answerQuery(rawQuery, user) {
    const query = String(rawQuery || '').trim();
    const lower = query.toLowerCase();
    const data = await this.loadScopedWorkspaceData(user);
    const overview = await this.getOperationalOverview(user, data);

    // Check RBAC restricted queries for employees
    const restrictedPatterns = /\b(interview|candidate|hiring|audit\s*log|salary|payroll|compensation|other\s*employee|everyone|all\s+employees)\b/i;
    if (user.role === 'employee' && restrictedPatterns.test(lower)) {
      return {
        query,
        intent: 'rbac_boundary',
        answer:
          'Your Employee account is scoped to your personal tasks, meetings, team membership, and compliance policies. Organization-wide candidate interviews, other employees’ performance, and audit logs are restricted to Manager or Admin roles.',
        citations: [
          { type: 'scope', title: 'Your Current Operations Health', detail: `Score: ${overview.health.overall}/100 (${overview.health.healthLabel})`, route: '/dashboard' }
        ],
        uncertainty: 'Access restricted by CentralOps Role-Based Access Control (RBAC).',
        suggestedFollowUps: [
          'What are my upcoming deadlines?',
          'Do I have any pending compliance policies?',
          'Summarize my current operations briefing'
        ],
        generatedAt: new Date().toISOString()
      };
    }

    const citations = [];
    let intent = 'general_briefing';
    let answer = '';
    let uncertainty = null;

    if (/\b(delay|risk|overdue|deadline|late|blocked|task|tasks)\b/.test(lower)) {
      intent = 'task_risk';
      const flagged = overview.taskRiskAnalysis.flaggedTasks;
      const risky = flagged.filter((t) => t.delayRisk !== 'none');

      if (overview.taskRiskAnalysis.summary.activeTotal === 0) {
        answer = `There are currently 0 active (pending or in-progress) tasks in your ${overview.scope} scope (${overview.taskRiskAnalysis.summary.total} total historical tasks).`;
        uncertainty = 'No active tasks available to evaluate for delay risk.';
      } else if (risky.length === 0) {
        answer = `All ${overview.taskRiskAnalysis.summary.activeTotal} active task(s) in your ${overview.scope} scope currently show low/no delay risk based on deadlines and progress.`;
      } else {
        const lines = risky.slice(0, 4).map(
          (t) => `• "${t.title}" (${t.delayRisk.toUpperCase()}, score ${t.riskScore}/100) — assigned to ${t.assigneeName}: ${t.factors.join('; ')}.`
        );
        answer = `Found ${risky.length} active task(s) with elevated delay risk out of ${overview.taskRiskAnalysis.summary.activeTotal} active:\n${lines.join('\n')}`;
      }

      flagged.slice(0, 4).forEach((t) => {
        citations.push({
          type: 'task',
          id: t.id,
          title: t.title,
          detail: `${t.delayRisk.toUpperCase()} risk · Due ${new Date(t.deadline).toLocaleDateString()} · ${t.assigneeName}`,
          route: '/tasks'
        });
      });
    } else if (/\b(workload|overload|capacity|burnout|rebalance|assign|team|bandwidth)\b/.test(lower)) {
      intent = 'workload';
      const { members, overloadedCount, highLoadCount, rebalancingSuggestions } = overview.workloadInsights;

      if (user.role === 'employee') {
        const self = members[0];
        answer = self
          ? `You currently have ${self.activeTasks} active task(s) (${self.highPriorityTasks} high priority, ${self.estimatedHours} estimated hours logged), placing your workload status at "${self.loadStatus}".`
          : 'No active workload records found for your profile.';
      } else if (members.length === 0) {
        answer = 'No active team members found in your current scope.';
        uncertainty = 'Employee roster in this scope is empty.';
      } else {
        const topLoaded = members.slice(0, 4).map((m) => `• ${m.name} (${m.department}): ${m.activeTasks} active task(s), status: ${m.loadStatus}`);
        const rebalanceLine =
          rebalancingSuggestions.length > 0
            ? `\nRecommended rebalance: ${rebalancingSuggestions[0].reason}`
            : '\nNo immediate rebalancing conflicts detected.';
        answer = `Workload overview across ${members.length} member(s) (${overloadedCount} overloaded, ${highLoadCount} high load):\n${topLoaded.join('\n')}${rebalanceLine}`;
      }

      if (overview.dataGrounding.missingSignals.some((s) => s.includes('estimatedHours'))) {
        uncertainty = 'Some active tasks are missing estimatedHours, so capacity relies primarily on active task counts.';
      }

      citations.push({
        type: 'team',
        title: user.role === 'employee' ? 'My Team & Workload' : 'Team Capacity Overview',
        detail: `${members.length} member(s) evaluated`,
        route: '/teams'
      });
    } else if (/\b(compliance|policy|policies|violation|acknowledge|acknowledgment)\b/.test(lower)) {
      intent = 'compliance';
      const comp = overview.complianceInsights;
      if (comp.totalPolicies === 0) {
        answer = 'There are no active compliance policies requiring acknowledgment right now.';
        uncertainty = 'No active policy records found.';
      } else if (comp.gaps.length === 0) {
        answer = `Compliance posture is healthy at ${comp.complianceRate}% across ${comp.totalPolicies} active policy/policies, with no open gaps.`;
      } else {
        const gapList = comp.gaps.slice(0, 4).map((g) => `• "${g.title}" (${g.category}) — ${g.rate}% acknowledged (${g.pendingCount} pending)`);
        answer = `Overall compliance rate is ${comp.complianceRate}% across ${comp.totalPolicies} active policies. Attention needed on:\n${gapList.join('\n')}`;
      }

      citations.push({
        type: 'compliance',
        title: 'Compliance Center',
        detail: `${comp.complianceRate}% coverage · ${comp.gaps.length} gap(s)`,
        route: '/compliance'
      });
    } else if (/\b(meeting|meetings|schedule|calendar|agenda|sync)\b/.test(lower)) {
      intent = 'meetings';
      const upcoming = overview.upcomingMeetings;
      if (upcoming.length === 0) {
        answer = `No upcoming scheduled meetings found in your ${overview.scope} scope (${data.meetings.length} total meeting records).`;
        uncertainty = 'All existing meetings are in the past or none are scheduled.';
      } else {
        const list = upcoming.map((m) => `• "${m.title}" on ${new Date(m.date).toLocaleDateString()} at ${m.startTime} (${m.location || 'Virtual'})`);
        answer = `You have ${upcoming.length} upcoming scheduled meeting(s):\n${list.join('\n')}`;
      }

      upcoming.slice(0, 3).forEach((m) => {
        citations.push({
          type: 'meeting',
          id: m.id,
          title: m.title,
          detail: `${new Date(m.date).toLocaleDateString()} at ${m.startTime}`,
          route: '/meetings'
        });
      });
    } else if (/\b(interview|candidate|candidates|hiring|recruit|score)\b/.test(lower)) {
      intent = 'interviews';
      const candidates = overview.interviewInsights || [];
      if (candidates.length === 0) {
        answer = 'There are no candidates currently in the interview pipeline.';
        uncertainty = 'Interview collection is empty.';
      } else {
        const top = candidates.slice(0, 3).map((c) => {
          const topFactor = c.factors[1]?.label || c.factors[0]?.label;
          return `• ${c.candidateName} (${c.position}) — Score ${c.aiScore}/100 (${c.confidence} confidence; key factor: ${topFactor})`;
        });
        answer = `Top ranked candidates across ${candidates.length} interview(s):\n${top.join('\n')}`;
        candidates.slice(0, 3).forEach((c) => {
          citations.push({
            type: 'interview',
            id: c.id,
            title: `${c.candidateName} · ${c.position}`,
            detail: `AI Fit Score: ${c.aiScore}/100 (${c.confidence})`,
            route: '/interviews'
          });
        });
      }
    } else if (/\b(alert|alerts|incident|security|suspicious|warning)\b/.test(lower)) {
      intent = 'alerts';
      const { activeTotal, unacknowledged, highSeverity, recentAlerts } = overview.alertSummary;
      if (activeTotal === 0) {
        answer = 'There are currently 0 active operational or security alerts.';
      } else {
        const items = recentAlerts.map((a) => `• [${a.severity.toUpperCase()}] ${a.title}: ${a.message}`);
        answer = `There are ${activeTotal} active alert(s) (${unacknowledged} unacknowledged, ${highSeverity} high severity):\n${items.join('\n')}`;
      }
      if (user.role === 'admin') {
        const failedLogins = data.auditLogs.filter((l) => String(l.action).includes('LOGIN')).length;
        answer += `\nAudit snapshot: ${data.auditLogs.length} total logged events (${failedLogins} login events).`;
      }
      citations.push({
        type: 'alert',
        title: 'Notification & Alert Center',
        detail: `${activeTotal} active · ${unacknowledged} unacknowledged`,
        route: '/alerts'
      });
    } else if (/\b(brief|briefing|summary|overview|status|health|today|standup|report|hello|hi|help)\b/.test(lower)) {
      intent = 'general_briefing';
      const topRec = overview.recommendations[0];
      answer =
        `Operations Health Score: ${overview.health.overall}/100 (${overview.health.healthLabel}) across your ${overview.scope} scope.\n` +
        `• Tasks: ${overview.taskRiskAnalysis.summary.activeTotal} active (${overview.taskRiskAnalysis.summary.critical + overview.taskRiskAnalysis.summary.high} high/critical delay risk).\n` +
        `• Compliance: ${overview.complianceInsights.complianceRate}% coverage (${overview.complianceInsights.gaps.length} gap(s)).\n` +
        `• Alerts: ${overview.alertSummary.activeTotal} active (${overview.alertSummary.unacknowledged} unacknowledged).\n` +
        `• Top priority: ${topRec.title} — ${topRec.description}`;

      overview.recommendations.slice(0, 3).forEach((rec) => {
        citations.push({
          type: rec.category,
          title: rec.title,
          detail: rec.description,
          route: rec.route
        });
      });
    } else {
      // Keyword fallback search across titles/names in allowed records
      const tokens = lower.split(/\s+/).filter((t) => t.length >= 3);
      const matchedTasks = data.tasks.filter((t) =>
        tokens.some((tok) => `${t.title} ${t.description} ${t.projectName || ''}`.toLowerCase().includes(tok))
      );
      const matchedPolicies = data.compliance.filter((p) =>
        tokens.some((tok) => `${p.title} ${p.description} ${p.category}`.toLowerCase().includes(tok))
      );
      const matchedMeetings = data.meetings.filter((m) =>
        tokens.some((tok) => `${m.title} ${m.description}`.toLowerCase().includes(tok))
      );

      if (matchedTasks.length + matchedPolicies.length + matchedMeetings.length > 0) {
        intent = 'keyword_retrieval';
        const parts = [];
        if (matchedTasks.length) {
          parts.push(`Tasks (${matchedTasks.length}): ${matchedTasks.slice(0, 3).map((t) => `"${t.title}" [${t.status}]`).join(', ')}`);
          matchedTasks.slice(0, 2).forEach((t) => citations.push({ type: 'task', id: t.id, title: t.title, detail: `Status: ${t.status}`, route: '/tasks' }));
        }
        if (matchedPolicies.length) {
          parts.push(`Policies (${matchedPolicies.length}): ${matchedPolicies.slice(0, 2).map((p) => `"${p.title}"`).join(', ')}`);
          matchedPolicies.slice(0, 2).forEach((p) => citations.push({ type: 'compliance', id: p.id, title: p.title, detail: p.category, route: '/compliance' }));
        }
        if (matchedMeetings.length) {
          parts.push(`Meetings (${matchedMeetings.length}): ${matchedMeetings.slice(0, 2).map((m) => `"${m.title}"`).join(', ')}`);
          matchedMeetings.slice(0, 2).forEach((m) => citations.push({ type: 'meeting', id: m.id, title: m.title, detail: m.date, route: '/meetings' }));
        }
        answer = `Found matching workspace records for "${query}":\n• ${parts.join('\n• ')}`;
      } else {
        intent = 'unmatched';
        answer = `I couldn't find specific records matching "${query}" in your ${overview.scope} workspace data. I can answer grounded questions about task delay risks, team workload, compliance policies, upcoming meetings, active alerts${user.role !== 'employee' ? ', and candidate rankings' : ''}.`;
        uncertainty = 'Query did not match known operational domains or record titles; no assumptions were fabricated.';
      }
    }

    const suggestedFollowUps =
      user.role === 'employee'
        ? [
            'Which of my tasks are at risk of delay?',
            'Do I have any pending compliance policies?',
            'What are my upcoming meetings?'
          ]
        : [
            'Which tasks have critical or high delay risk?',
            'Who is overloaded and how should we rebalance?',
            'Summarize compliance gaps and active alerts'
          ];

    return {
      query,
      intent,
      answer,
      citations,
      uncertainty,
      suggestedFollowUps,
      engineMode: ENGINE_CONFIG.engineMode,
      generatedAt: new Date().toISOString()
    };
  }

  async draftOperationalBrief(briefType, user) {
    const overview = await this.getOperationalOverview(user);
    const dateLabel = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

    if (briefType === 'risk_escalation') {
      const risky = overview.taskRiskAnalysis.flaggedTasks.filter((t) => t.delayRisk === 'critical' || t.delayRisk === 'high');
      const highAlerts = overview.alertSummary.recentAlerts.filter((a) => a.severity === 'high');
      return {
        briefType,
        title: `Risk Escalation Brief — ${dateLabel}`,
        suggestedType: 'OPS_ALERT',
        suggestedSeverity: risky.length > 0 || highAlerts.length > 0 ? 'high' : 'medium',
        body:
          `Operations Health: ${overview.health.overall}/100 (${overview.health.healthLabel})\n\n` +
          `High/Critical Delay Risks (${risky.length}):\n` +
          (risky.length > 0
            ? risky.slice(0, 5).map((t) => `- ${t.title} (${t.assigneeName}, due ${new Date(t.deadline).toLocaleDateString()}): ${t.factors.join('; ')}`).join('\n')
            : '- No high or critical task delay risks currently flagged.') +
          `\n\nActive High-Severity Alerts (${highAlerts.length}):\n` +
          (highAlerts.length > 0
            ? highAlerts.map((a) => `- ${a.title}: ${a.message}`).join('\n')
            : '- No high-severity active alerts.'),
        groundedIn: {
          tasksEvaluated: overview.taskRiskAnalysis.summary.activeTotal,
          alertsInspected: overview.alertSummary.activeTotal
        }
      };
    }

    if (briefType === 'compliance_reminder') {
      const gaps = overview.complianceInsights.gaps;
      return {
        briefType,
        title: `Compliance Acknowledgment Reminder — ${dateLabel}`,
        suggestedType: 'INTERNAL_ANNOUNCEMENT',
        suggestedSeverity: gaps.length > 0 ? 'medium' : 'low',
        body:
          `Current organization compliance coverage is ${overview.complianceInsights.complianceRate}% across ${overview.complianceInsights.totalPolicies} active policies.\n\n` +
          (gaps.length > 0
            ? `Policies requiring prompt acknowledgment:\n` +
              gaps.map((g) => `- ${g.title} (${g.category}): ${g.rate}% complete (${g.pendingCount} pending)`).join('\n') +
              `\n\nAction requested: Please review and acknowledge pending policies in the Compliance tab.`
            : 'All active policies are currently above the 80% acknowledgment threshold. Thank you for keeping compliance up to date.'),
        groundedIn: {
          policiesInspected: overview.complianceInsights.totalPolicies,
          openGaps: gaps.length
        }
      };
    }

    if (briefType === 'meeting_agenda') {
      const nextMeeting = overview.upcomingMeetings[0];
      const topRecs = overview.recommendations.slice(0, 3);
      return {
        briefType,
        title: nextMeeting ? `Agenda: ${nextMeeting.title} (${nextMeeting.date})` : `Operations Sync Agenda — ${dateLabel}`,
        suggestedType: 'INTERNAL_ANNOUNCEMENT',
        suggestedSeverity: 'low',
        body:
          (nextMeeting
            ? `Meeting: ${nextMeeting.title} · ${nextMeeting.date} at ${nextMeeting.startTime} (${nextMeeting.location})\n\n`
            : `Operations Sync Agenda (${dateLabel})\n\n`) +
          `1. Operations Health Check (${overview.health.overall}/100 — ${overview.health.healthLabel})\n` +
          `2. Delivery & Delay Risk Review (${overview.taskRiskAnalysis.summary.critical + overview.taskRiskAnalysis.summary.high} flagged task(s))\n` +
          `3. Priority Actions:\n` +
          topRecs.map((r) => `   - ${r.title}: ${r.description}`).join('\n') +
          `\n4. Open Blockers & Ownership Confirmations`,
        groundedIn: {
          upcomingMeetings: overview.upcomingMeetings.length,
          recommendations: topRecs.length
        }
      };
    }

    // Default: standup brief
    return {
      briefType: 'standup',
      title: `Daily Operations Standup Brief — ${dateLabel}`,
      suggestedType: 'INTERNAL_ANNOUNCEMENT',
      suggestedSeverity: 'low',
      body:
        `Health Score: ${overview.health.overall}/100 (${overview.health.healthLabel})\n` +
        `Active Tasks: ${overview.taskRiskAnalysis.summary.activeTotal} (${overview.taskRiskAnalysis.summary.critical} critical, ${overview.taskRiskAnalysis.summary.high} high risk)\n` +
        `Compliance Rate: ${overview.complianceInsights.complianceRate}%\n` +
        `Active Alerts: ${overview.alertSummary.activeTotal} (${overview.alertSummary.unacknowledged} unacknowledged)\n\n` +
        `Top Focus Areas:\n` +
        overview.recommendations.slice(0, 3).map((r, i) => `${i + 1}. ${r.title} — ${r.description}`).join('\n'),
      groundedIn: overview.dataGrounding.collectionsInspected
    };
  }

  async runOperationsScan(user) {
    const taskResult = await taskService.runAIAnalysis();
    const employees = await dbService.findAll('employees');
    const activeEmployees = employees.filter((e) => e.status === 'active');

    for (const emp of activeEmployees) {
      await taskService.checkWorkloadBalance(emp.userId);
    }

    const complianceResult = await complianceService.checkComplianceIssues();
    const overview = await this.getOperationalOverview(user);

    return {
      scannedAt: new Date().toISOString(),
      taskAnalysis: taskResult,
      employeesChecked: activeEmployees.length,
      complianceCheck: complianceResult,
      overview
    };
  }
}

module.exports = new AIService();
