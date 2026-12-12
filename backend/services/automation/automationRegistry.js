const dbService = require('../../utils/dbService');
const notificationService = require('../notificationService');
const { incidentService, SEVERITY_LEVELS } = require('../incidentService');
const scopedContextService = require('../ai/scopedContextService');
const reportService = require('../ai/reportService');
const systemConfigService = require('../systemConfigService');

const WEEKDAY_MAP = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };

function isValidTimeZone(tz) {
  if (!tz || typeof tz !== 'string') return false;
  try {
    Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date());
    return true;
  } catch {
    return false;
  }
}

/**
 * Extracts wall-clock date/time components in a given IANA timezone without external deps.
 */
function getZonedParts(dateMs, timeZone = 'Asia/Kolkata') {
  const dt = new Date(dateMs);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23'
  }).formatToParts(dt);

  const map = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }

  return {
    year: Number(map.year),
    month: Number(map.month),
    day: Number(map.day),
    hour: Number(map.hour === '24' ? 0 : map.hour),
    minute: Number(map.minute),
    dayOfWeek: WEEKDAY_MAP[String(map.weekday || '').slice(0, 3).toLowerCase()] ?? 0,
    dateStr: `${map.year}-${map.month}-${map.day}`,
    timeStr: `${String(Number(map.hour === '24' ? 0 : map.hour)).padStart(2, '0')}:${map.minute}`
  };
}

function matchCronField(expr, value, min, max) {
  const raw = String(expr || '*').trim();
  if (raw === '*') return true;

  const segments = raw.split(',').map((s) => s.trim()).filter(Boolean);
  for (const seg of segments) {
    const [rangePart, stepPart] = seg.split('/');
    const step = stepPart ? Number(stepPart) : 1;
    if (!Number.isInteger(step) || step <= 0) return false;

    if (rangePart === '*') {
      if ((value - min) % step === 0) return true;
      continue;
    }

    if (rangePart.includes('-')) {
      const [aStr, bStr] = rangePart.split('-');
      const a = Number(aStr);
      const b = Number(bStr);
      if (Number.isInteger(a) && Number.isInteger(b) && value >= Math.max(min, a) && value <= Math.min(max, b)) {
        if ((value - a) % step === 0) return true;
      }
      continue;
    }

    const num = Number(rangePart);
    if (Number.isInteger(num) && num === value) return true;
  }
  return false;
}

function validateCronExpression(cronExpression) {
  const parts = String(cronExpression || '').trim().split(/\s+/);
  if (parts.length !== 5) return false;
  const bounds = [
    [0, 59],
    [0, 23],
    [1, 31],
    [1, 12],
    [0, 6]
  ];
  return parts.every((field, idx) => {
    const [min, max] = bounds[idx];
    for (let v = min; v <= max; v += 1) {
      if (matchCronField(field, v, min, max)) return true;
    }
    return false;
  });
}

function matchesCronAtMs(cronExpression, ms, timeZone = 'Asia/Kolkata') {
  const parts = String(cronExpression || '').trim().split(/\s+/);
  if (parts.length !== 5) return false;
  const z = getZonedParts(ms, timeZone);
  return (
    matchCronField(parts[0], z.minute, 0, 59) &&
    matchCronField(parts[1], z.hour, 0, 23) &&
    matchCronField(parts[2], z.day, 1, 31) &&
    matchCronField(parts[3], z.month, 1, 12) &&
    matchCronField(parts[4], z.dayOfWeek, 0, 6)
  );
}

/**
 * Computes the next scheduled ISO timestamp strictly after `afterMs` in the rule's IANA timezone.
 */
function computeNextRunAt(triggerConfig = {}, timezone = 'Asia/Kolkata', afterMs = Date.now()) {
  const tz = isValidTimeZone(timezone) ? timezone : 'Asia/Kolkata';
  const cfg = triggerConfig || {};

  if (cfg.intervalMinutes) {
    const mins = Math.max(1, Number(cfg.intervalMinutes) || 15);
    return new Date(afterMs + mins * 60000).toISOString();
  }

  let cronExpr = cfg.cronExpression ? String(cfg.cronExpression).trim() : null;
  if (!cronExpr && cfg.dailyAt) {
    const m = String(cfg.dailyAt).match(/^(\d{1,2}):(\d{2})$/);
    if (m) {
      cronExpr = `${Number(m[2])} ${Number(m[1])} * * *`;
    }
  } else if (!cronExpr && cfg.weeklyAt && typeof cfg.weeklyAt === 'object') {
    const m = String(cfg.weeklyAt.time || '09:00').match(/^(\d{1,2}):(\d{2})$/);
    const dow = Number(cfg.weeklyAt.dayOfWeek);
    if (m && Number.isInteger(dow) && dow >= 0 && dow <= 6) {
      cronExpr = `${Number(m[2])} ${Number(m[1])} * * ${dow}`;
    }
  }

  if (!cronExpr) {
    // Default threshold polling cadence if used for threshold triggers
    const mins = Math.max(1, Number(cfg.pollIntervalMinutes) || 5);
    return new Date(afterMs + mins * 60000).toISOString();
  }

  // Scan minute-by-minute up to 35 days (handles DST & month boundaries cleanly in O(1) ms for daily/weekly)
  const startMinuteMs = Math.floor(afterMs / 60000) * 60000 + 60000;
  const maxMinutes = 35 * 24 * 60;
  for (let i = 0; i < maxMinutes; i += 1) {
    const candidateMs = startMinuteMs + i * 60000;
    if (matchesCronAtMs(cronExpr, candidateMs, tz)) {
      return new Date(candidateMs).toISOString();
    }
  }
  return new Date(afterMs + 24 * 3600000).toISOString();
}

function getScheduleWindowKey(rule, targetMs) {
  const tz = isValidTimeZone(rule.timezone) ? rule.timezone : 'Asia/Kolkata';
  const cfg = rule.triggerConfig || {};
  if (cfg.intervalMinutes) {
    const stepMs = Math.max(1, Number(cfg.intervalMinutes)) * 60000;
    const bucket = Math.floor(targetMs / stepMs);
    return `sched:${rule.id}:int:${bucket}`;
  }
  const z = getZonedParts(targetMs, tz);
  return `sched:${rule.id}:${z.dateStr}T${z.timeStr}:${tz}`;
}

// ==================== TRIGGER & CONDITION REGISTRY ====================
const SUPPORTED_TRIGGERS = {
  scheduled: {
    type: 'scheduled',
    description: 'Executes on a recurring schedule or cron expression in a configured timezone.'
  },
  event: {
    type: 'event',
    supportedEvents: [
      'incident.created',
      'incident.status_changed',
      'incident.escalated',
      'task.created',
      'task.updated',
      'task.completed'
    ],
    description: 'Executes reliably via the persistent domain event outbox.'
  },
  threshold: {
    type: 'threshold',
    supportedMetrics: [
      'sla_approaching',
      'sla_breached',
      'overdue_tasks',
      'upcoming_task_deadlines',
      'recurring_incidents'
    ],
    description: 'Evaluates workspace SLA, task deadline, or incident recurrence thresholds within RBAC scope.'
  }
};

function matchesListCondition(actual, allowed) {
  if (!allowed) return true;
  const list = Array.isArray(allowed) ? allowed : [allowed];
  if (list.length === 0) return true;
  return list.map((v) => String(v).toLowerCase()).includes(String(actual || '').toLowerCase());
}

/**
 * Evaluates matched entities for any rule trigger (event, threshold, or scheduled).
 * Always reads strictly through RBAC-scoped workspace data loaded for the live owner.
 */
async function evaluateRuleMatches(rule, actorUser, { event = null, nowMs = Date.now() } = {}) {
  const scopedData = await scopedContextService.loadScopedWorkspaceData(actorUser);
  const cond = rule.conditions || {};
  const triggerCfg = rule.triggerConfig || {};
  const deptFilter = cond.department || (rule.scope !== 'organization' ? rule.department : null);

  // 1. Event-driven evaluation
  if (rule.triggerType === 'event') {
    if (!event) return { matched: false, targets: [], scopedData, summary: 'No event payload provided.' };
    if (triggerCfg.eventType && String(triggerCfg.eventType) !== String(event.eventType)) {
      return { matched: false, targets: [], scopedData, summary: 'Event type mismatch.' };
    }

    const p = event.payload || {};
    if (String(event.eventType).startsWith('incident.') && p.incidentId) {
      let inc;
      try {
        inc = await incidentService.getIncidentById(String(p.incidentId), actorUser);
      } catch {
        return { matched: false, targets: [], scopedData, summary: 'Incident outside actor scope or missing.' };
      }
      if (!matchesListCondition(inc.severity, cond.severity)) return { matched: false, targets: [], scopedData };
      if (!matchesListCondition(inc.lifecycleStatus, cond.lifecycleStatus)) return { matched: false, targets: [], scopedData };
      if (deptFilter && String(inc.department || '').toLowerCase() !== String(deptFilter).toLowerCase()) {
        return { matched: false, targets: [], scopedData };
      }
      if (cond.slaStatus && !matchesListCondition(inc.sla?.overallSlaStatus, cond.slaStatus)) {
        return { matched: false, targets: [], scopedData };
      }
      return {
        matched: true,
        targets: [{ targetType: 'incident', targetId: String(inc.id), record: inc }],
        scopedData,
        summary: `Event ${event.eventType} matched incident #${inc.id} (${inc.title}).`
      };
    }

    if (String(event.eventType).startsWith('task.') && p.taskId) {
      const task = scopedData.tasks.find((t) => String(t.id) === String(p.taskId));
      if (!task) return { matched: false, targets: [], scopedData, summary: 'Task outside actor scope.' };
      if (!matchesListCondition(task.priority, cond.priority)) return { matched: false, targets: [], scopedData };
      if (!matchesListCondition(task.status, cond.status)) return { matched: false, targets: [], scopedData };
      return {
        matched: true,
        targets: [{ targetType: 'task', targetId: String(task.id), record: task }],
        scopedData,
        summary: `Event ${event.eventType} matched task #${task.id} (${task.title}).`
      };
    }

    return { matched: false, targets: [], scopedData };
  }

  // 2. Threshold evaluation
  if (rule.triggerType === 'threshold') {
    const metric = String(triggerCfg.metric || cond.metric || '');

    if (metric === 'sla_approaching' || metric === 'sla_breached') {
      const incidents = await incidentService.listIncidents(
        {
          department: deptFilter || null,
          includeAllAlerts: false
        },
        actorUser,
        scopedData
      );
      const matchedIncidents = incidents.filter((rawInc) => {
        if (['resolved', 'closed'].includes(rawInc.lifecycleStatus)) return false;
        const sla = incidentService.evaluateIncidentSLA(rawInc, nowMs);
        if (!matchesListCondition(rawInc.severity, cond.severity)) return false;
        if (metric === 'sla_approaching') {
          if (sla.overallSlaStatus !== 'approaching_breach') return false;
          if (cond.maxMinutesToDeadline !== undefined) {
            const minsLeft = Math.min(sla.responseRemainingMs, sla.resolutionRemainingMs) / 60000;
            if (minsLeft > Number(cond.maxMinutesToDeadline)) return false;
          }
          return true;
        }
        // sla_breached
        if (sla.overallSlaStatus !== 'breached') return false;
        if (cond.minMinutesPastDeadline !== undefined) {
          const pastMins = Math.abs(Math.min(0, sla.resolutionRemainingMs)) / 60000;
          if (pastMins < Number(cond.minMinutesPastDeadline)) return false;
        }
        if (cond.maxEscalationLevel !== undefined && Number(rawInc.escalationLevel || 0) >= Number(cond.maxEscalationLevel)) {
          return false;
        }
        return true;
      });
      return {
        matched: matchedIncidents.length > 0,
        targets: matchedIncidents.map((i) => ({ targetType: 'incident', targetId: String(i.id), record: i })),
        scopedData,
        summary: `${matchedIncidents.length} incident(s) matched ${metric} threshold.`
      };
    }

    if (metric === 'overdue_tasks' || metric === 'upcoming_task_deadlines') {
      const empByUid = new Map((scopedData.employees || []).map((e) => [String(e.userId), e]));
      const activeTasks = (scopedData.tasks || []).filter((t) => {
        if (t.status === 'completed' || t.status === 'cancelled') return false;
        if (!matchesListCondition(t.priority, cond.priority)) return false;
        if (deptFilter) {
          const emp = empByUid.get(String(t.assignedTo));
          if (!emp || String(emp.department || '').toLowerCase() !== String(deptFilter).toLowerCase()) return false;
        }
        return true;
      });

      const matchedTasks = activeTasks.filter((t) => {
        const deadlineMs = t.deadline ? new Date(t.deadline).getTime() : NaN;
        if (metric === 'overdue_tasks') {
          const isOverdue = t.status === 'overdue' || (!Number.isNaN(deadlineMs) && deadlineMs < nowMs);
          if (!isOverdue) return false;
          if (cond.minHoursOverdue !== undefined && !Number.isNaN(deadlineMs)) {
            return (nowMs - deadlineMs) / 3600000 >= Number(cond.minHoursOverdue);
          }
          return true;
        }
        // upcoming_task_deadlines
        if (Number.isNaN(deadlineMs)) return false;
        const hoursLeft = (deadlineMs - nowMs) / 3600000;
        const windowHours = Number(cond.hoursUntilDeadline ?? triggerCfg.hoursUntilDeadline ?? 48);
        return hoursLeft >= 0 && hoursLeft <= windowHours;
      });

      return {
        matched: matchedTasks.length > 0,
        targets: matchedTasks.map((t) => ({ targetType: 'task', targetId: String(t.id), record: t })),
        scopedData,
        summary: `${matchedTasks.length} task(s) matched ${metric} threshold.`
      };
    }

    if (metric === 'recurring_incidents') {
      const rec = await incidentService.analyzeRecurrence(actorUser, { department: deptFilter || null }, scopedData);
      const minOcc = Math.max(2, Number(cond.minOccurrences ?? triggerCfg.minOccurrences ?? 2));
      const matchedAreas = (rec.recurringAreas || []).filter((a) => a.count >= minOcc);
      return {
        matched: matchedAreas.length > 0,
        targets: matchedAreas.map((a) => ({
          targetType: 'operational_area',
          targetId: String(a.area),
          record: a
        })),
        scopedData,
        summary: `${matchedAreas.length} operational area(s) reached >= ${minOcc} recurring incidents.`
      };
    }

    return { matched: false, targets: [], scopedData };
  }

  // 3. Scheduled evaluation
  if (rule.triggerType === 'scheduled') {
    return {
      matched: true,
      targets: [{ targetType: 'schedule', targetId: rule.id, record: { scope: scopedData.scope, department: deptFilter || null } }],
      scopedData,
      summary: `Scheduled trigger due for ${rule.name}.`
    };
  }

  return { matched: false, targets: [], scopedData };
}

// ==================== ACTION EXECUTOR REGISTRY ====================
function resolveManagersForTargets(targets = [], scopedData = {}, actorUser) {
  const empByUid = new Map((scopedData.employees || []).map((e) => [String(e.userId), e]));
  const mgrIds = new Set();

  for (const t of targets) {
    const rec = t.record || {};
    if (t.targetType === 'incident') {
      if (rec.responsibleManagerId && empByUid.has(String(rec.responsibleManagerId))) {
        mgrIds.add(String(rec.responsibleManagerId));
      } else if (rec.department) {
        const deptMgr = (scopedData.employees || []).find(
          (e) =>
            e.status !== 'inactive' &&
            String(e.department || '').toLowerCase() === String(rec.department).toLowerCase() &&
            /manager|lead|head/i.test(e.position || '')
        );
        if (deptMgr) mgrIds.add(String(deptMgr.userId));
      }
    } else if (t.targetType === 'task') {
      if (rec.assignedBy && empByUid.has(String(rec.assignedBy))) {
        mgrIds.add(String(rec.assignedBy));
      }
      const emp = empByUid.get(String(rec.assignedTo));
      if (emp?.managerId && empByUid.has(String(emp.managerId))) {
        mgrIds.add(String(emp.managerId));
      }
    } else if (t.targetType === 'operational_area') {
      const deptMgr = (scopedData.employees || []).find(
        (e) =>
          e.status !== 'inactive' &&
          String(e.department || '').toLowerCase() === String(rec.area || '').toLowerCase() &&
          /manager|lead|head/i.test(e.position || '')
      );
      if (deptMgr) mgrIds.add(String(deptMgr.userId));
    }
  }

  if (mgrIds.size === 0 && ['admin', 'manager'].includes(actorUser?.role)) {
    mgrIds.add(String(actorUser.id));
  }

  return Array.from(mgrIds).filter((uid) => {
    const e = empByUid.get(uid);
    return e && e.status !== 'inactive';
  });
}

const ACTION_REGISTRY = {
  notify_managers: {
    type: 'notify_managers',
    label: 'Notify Responsible Managers',
    highImpact: false,
    allowedRoles: ['admin', 'manager'],
    async execute({ actionConfig, rule, targets, scopedData, actorUser }) {
      const recipientIds = resolveManagersForTargets(targets, scopedData, actorUser);
      if (recipientIds.length === 0) {
        return { actionType: 'notify_managers', status: 'skipped', reason: 'No active authorized managers resolved.' };
      }

      const targetSummary = targets
        .slice(0, 5)
        .map((t) =>
          t.targetType === 'operational_area'
            ? `${t.record.area} (${t.record.count} incidents)`
            : `#${t.targetId} ${t.record?.title || ''}`.trim()
        )
        .join('; ');

      const created = await notificationService.createNotificationsForUsers(recipientIds, {
        type: actionConfig?.notificationType || 'warning',
        category: actionConfig?.category || 'automation',
        priority: actionConfig?.priority || 'high',
        title: actionConfig?.title || `Automation Alert: ${rule.name}`,
        message:
          (actionConfig?.messagePrefix ? `${actionConfig.messagePrefix} ` : '') +
          `${targets.length} item(s): ${targetSummary} [Rule: ${rule.name}]`
      });

      return {
        actionType: 'notify_managers',
        status: 'succeeded',
        notifiedUserIds: recipientIds,
        notificationsCreated: created.length
      };
    }
  },

  notify_assignees: {
    type: 'notify_assignees',
    label: 'Notify Assigned Employees',
    highImpact: false,
    allowedRoles: ['admin', 'manager'],
    async execute({ actionConfig, rule, targets, scopedData }) {
      const empByUid = new Map((scopedData.employees || []).map((e) => [String(e.userId), e]));
      const results = [];

      // Group matched targets by assignee so each employee receives an accurate summary notice
      const byAssignee = new Map();
      for (const t of targets) {
        const uid = t.record?.assignedTo ? String(t.record.assignedTo) : null;
        if (!uid) continue;
        const emp = empByUid.get(uid);
        if (!emp || emp.status === 'inactive') continue;
        if (!byAssignee.has(uid)) byAssignee.set(uid, []);
        byAssignee.get(uid).push(t);
      }

      if (byAssignee.size === 0) {
        return { actionType: 'notify_assignees', status: 'skipped', reason: 'No active assignees in scope.' };
      }

      for (const [uid, items] of byAssignee.entries()) {
        const titles = items.slice(0, 4).map((i) => `#${i.targetId} ${i.record?.title || ''}`.trim()).join('; ');
        const note = await notificationService.createNotification(uid, {
          type: actionConfig?.notificationType || 'warning',
          category: actionConfig?.category || 'task',
          priority: actionConfig?.priority || 'high',
          title: actionConfig?.title || `Deadline Reminder: ${rule.name}`,
          message: `Action needed on ${items.length} item(s): ${titles}`
        });
        results.push({ userId: uid, notificationId: note.id });
      }

      return {
        actionType: 'notify_assignees',
        status: 'succeeded',
        notifiedUserIds: Array.from(byAssignee.keys()),
        notificationsCreated: results.length
      };
    }
  },

  notify_users: {
    type: 'notify_users',
    label: 'Notify Specified Authorized Users',
    highImpact: false,
    allowedRoles: ['admin', 'manager'],
    async execute({ actionConfig, rule, targets, scopedData }) {
      const requested = Array.isArray(actionConfig?.userIds) ? actionConfig.userIds.map(String) : [];
      const activeIds = new Set(
        (scopedData.employees || []).filter((e) => e.status !== 'inactive').map((e) => String(e.userId))
      );
      const validIds = [...new Set(requested)].filter((id) => activeIds.has(id));
      if (validIds.length === 0) {
        return { actionType: 'notify_users', status: 'skipped', reason: 'No valid active users within actor scope.' };
      }

      const created = await notificationService.createNotificationsForUsers(validIds, {
        type: actionConfig?.notificationType || 'info',
        category: 'automation',
        priority: actionConfig?.priority || 'normal',
        title: actionConfig?.title || `Automation Notice: ${rule.name}`,
        message: actionConfig?.message || `Triggered for ${targets.length} item(s) by rule "${rule.name}".`
      });

      return {
        actionType: 'notify_users',
        status: 'succeeded',
        notifiedUserIds: validIds,
        notificationsCreated: created.length
      };
    }
  },

  escalate_incident: {
    type: 'escalate_incident',
    label: 'Escalate Unresolved Incident',
    highImpact: true,
    allowedRoles: ['admin', 'manager'],
    async execute({ actionConfig, rule, targets, actorUser }) {
      const incidentTargets = targets.filter((t) => t.targetType === 'incident');
      if (incidentTargets.length === 0) {
        return { actionType: 'escalate_incident', status: 'skipped', reason: 'No incident targets to escalate.' };
      }

      const maxEscalationLevel = Math.min(3, Math.max(1, Number(actionConfig?.maxEscalationLevel || 3)));
      const escalatedIds = [];
      const skipped = [];

      for (const target of incidentTargets) {
        // Re-fetch live incident state immediately before escalation to enforce escalation safety
        const live = await dbService.findById('alerts', target.targetId);
        if (!live) {
          skipped.push({ incidentId: target.targetId, reason: 'incident_not_found' });
          continue;
        }
        await incidentService.assertCanAccessIncident(live, actorUser);
        const liveStatus = incidentService.deriveLifecycleStatus(live);
        if (['resolved', 'closed'].includes(liveStatus)) {
          skipped.push({ incidentId: target.targetId, reason: `incident_already_${liveStatus}` });
          continue;
        }

        const currentLevel = Number(live.escalationLevel || 0);
        if (currentLevel >= maxEscalationLevel) {
          skipped.push({ incidentId: target.targetId, reason: `escalation_cap_reached_L${currentLevel}` });
          continue;
        }

        // Prevent repeated escalation at the same automation level if targetLevel already met
        const minTargetLevel = actionConfig?.targetLevel ? Number(actionConfig.targetLevel) : null;
        if (minTargetLevel && currentLevel >= minTargetLevel) {
          skipped.push({ incidentId: target.targetId, reason: `already_at_or_above_L${minTargetLevel}` });
          continue;
        }

        // Prevent duplicate escalation for same currentLevel by this automation rule
        const alreadyEscalatedByRuleAtLevel = (live.escalationHistory || []).some(
          (h) =>
            h.reason &&
            h.reason.includes(`[Rule:${rule.id}]`) &&
            Number(h.level) === currentLevel + 1
        );
        if (alreadyEscalatedByRuleAtLevel) {
          skipped.push({ incidentId: target.targetId, reason: `already_escalated_by_rule_L${currentLevel}` });
          continue;
        }

        const updated = await incidentService.escalateIncident(
          String(live.id),
          {
            severity: actionConfig?.targetSeverity || null,
            escalateToUserId: actionConfig?.escalateToUserId || live.escalationOwnerId || live.responsibleManagerId || null,
            reason: `${actionConfig?.reason || 'Automated SLA threshold escalation'} [Rule:${rule.id}]`
          },
          actorUser
        );
        escalatedIds.push({ incidentId: String(updated.id), newLevel: updated.escalationLevel, severity: updated.severity });
      }

      return {
        actionType: 'escalate_incident',
        status: escalatedIds.length > 0 ? 'succeeded' : 'skipped',
        escalated: escalatedIds,
        skipped,
        reason: escalatedIds.length === 0 ? 'All candidate incidents were ineligible or already escalated.' : null
      };
    }
  },

  generate_operational_summary: {
    type: 'generate_operational_summary',
    label: 'Generate Scheduled Operational Summary',
    highImpact: false,
    allowedRoles: ['admin', 'manager'],
    async execute({ actionConfig, rule, scopedData, actorUser }) {
      if (actionConfig?.useAiSummary) {
        await systemConfigService.assertAIEnabled();
      }
      const reportType = actionConfig?.reportType || 'executive_summary';
      const report = await reportService.generateReport(reportType, actorUser);
      const recipientIds =
        Array.isArray(actionConfig?.recipientIds) && actionConfig.recipientIds.length > 0
          ? actionConfig.recipientIds.filter((uid) =>
              (scopedData.employees || []).some((e) => e.status !== 'inactive' && String(e.userId) === String(uid))
            )
          : [String(actorUser.id)];

      if (recipientIds.length > 0) {
        await notificationService.createNotificationsForUsers(recipientIds, {
          type: 'info',
          category: 'reports',
          priority: 'normal',
          title: actionConfig?.title || `Scheduled Operational Summary: ${rule.name}`,
          message: report.summary || `Generated ${report.title || reportType} for ${scopedData.scope} scope.`
        });
      }

      return {
        actionType: 'generate_operational_summary',
        status: 'succeeded',
        reportType,
        generatedAt: report.generatedAt,
        notifiedUserIds: recipientIds
      };
    }
  }
};

module.exports = {
  SUPPORTED_TRIGGERS,
  ACTION_REGISTRY,
  isValidTimeZone,
  getZonedParts,
  validateCronExpression,
  matchesCronAtMs,
  computeNextRunAt,
  getScheduleWindowKey,
  evaluateRuleMatches,
  SEVERITY_LEVELS
};
