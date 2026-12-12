const { v4: uuidv4 } = require('uuid');
const dbService = require('../utils/dbService');
const auditService = require('./auditService');
const notificationService = require('./notificationService');
const scopedContextService = require('./ai/scopedContextService');
const automationOutbox = require('./automation/automationOutbox');

const COLLECTION = 'alerts';

const INCIDENT_LIFECYCLE_STATUSES = [
  'open',
  'acknowledged',
  'investigating',
  'in-progress',
  'resolved',
  'closed',
  'reopened'
];

const SEVERITY_LEVELS = ['low', 'medium', 'high', 'critical'];

const DEFAULT_SLA_HOURS = {
  critical: { responseHours: 1, resolutionHours: 4 },
  high: { responseHours: 4, resolutionHours: 12 },
  medium: { responseHours: 8, resolutionHours: 24 },
  low: { responseHours: 24, resolutionHours: 72 }
};

const VALID_TRANSITIONS = {
  open: new Set(['acknowledged', 'investigating', 'in-progress', 'resolved', 'closed']),
  acknowledged: new Set(['investigating', 'in-progress', 'resolved', 'closed']),
  investigating: new Set(['in-progress', 'resolved', 'closed', 'acknowledged']),
  'in-progress': new Set(['investigating', 'resolved', 'closed']),
  resolved: new Set(['closed', 'reopened']),
  closed: new Set(['reopened']),
  reopened: new Set(['acknowledged', 'investigating', 'in-progress', 'resolved', 'closed'])
};

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'over', 'after',
  'before', 'about', 'incident', 'alert', 'issue', 'error', 'high', 'medium', 'low', 'critical'
]);

function formatDurationMs(ms) {
  const abs = Math.abs(ms);
  const mins = Math.round(abs / 60000);
  if (mins < 60) return `${mins}m`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  if (hours < 24) return remMins > 0 ? `${hours}h ${remMins}m` : `${hours}h`;
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `${days}d ${remHours}h` : `${days}d`;
}

class IncidentService {
  getSlaTargets(severity = 'high', customConfig = {}) {
    const normSeverity = SEVERITY_LEVELS.includes(String(severity).toLowerCase())
      ? String(severity).toLowerCase()
      : 'high';
    const base = DEFAULT_SLA_HOURS[normSeverity] || DEFAULT_SLA_HOURS.high;
    return {
      responseHours: Number(customConfig.responseHours) || base.responseHours,
      resolutionHours: Number(customConfig.resolutionHours) || base.resolutionHours
    };
  }

  deriveLifecycleStatus(record) {
    const raw = String(record?.lifecycleStatus || '').toLowerCase();
    if (INCIDENT_LIFECYCLE_STATUSES.includes(raw)) return raw;
    if (record?.status === 'resolved') return 'resolved';
    if (record?.acknowledged) return 'acknowledged';
    return 'open';
  }

  evaluateIncidentSLA(rawRecord, nowMs = Date.now()) {
    const severity = SEVERITY_LEVELS.includes(String(rawRecord?.severity || '').toLowerCase())
      ? String(rawRecord.severity).toLowerCase()
      : 'medium';
    const lifecycleStatus = this.deriveLifecycleStatus(rawRecord);
    const createdMs = new Date(rawRecord?.createdAt || nowMs).getTime();
    const safeCreatedMs = Number.isNaN(createdMs) ? nowMs : createdMs;

    const slaPolicy = this.getSlaTargets(severity, rawRecord?.slaConfig);
    const responseDeadlineMs = rawRecord?.responseDeadline
      ? new Date(rawRecord.responseDeadline).getTime()
      : safeCreatedMs + slaPolicy.responseHours * 3600000;
    const resolutionDeadlineMs = rawRecord?.resolutionDeadline
      ? new Date(rawRecord.resolutionDeadline).getTime()
      : safeCreatedMs + slaPolicy.resolutionHours * 3600000;

    const respondedAt =
      rawRecord?.firstRespondedAt ||
      rawRecord?.acknowledgedAt ||
      (['investigating', 'in-progress', 'resolved', 'closed', 'reopened'].includes(lifecycleStatus)
        ? rawRecord?.firstResolvedAt || rawRecord?.resolvedAt || rawRecord?.updatedAt
        : null);

    const isResolvedOrClosed = lifecycleStatus === 'resolved' || lifecycleStatus === 'closed';
    const resolvedAt = isResolvedOrClosed ? rawRecord?.resolvedAt || rawRecord?.updatedAt || null : null;
    const slaHistory = Array.isArray(rawRecord?.slaHistory) ? rawRecord.slaHistory : [];
    const firstResolvedAt = rawRecord?.firstResolvedAt || (isResolvedOrClosed ? resolvedAt : null) || null;
    const lastResolvedAt = rawRecord?.lastResolvedAt || (isResolvedOrClosed ? resolvedAt : null) || null;
    const hadPriorResolutionBreach = slaHistory.some(
      (entry) => entry && entry.event === 'resolved' && entry.resolutionBreached === true
    );

    const responseRemainingMs = responseDeadlineMs - nowMs;
    const resolutionRemainingMs = resolutionDeadlineMs - nowMs;

    const responseWindowMs = Math.max(1, responseDeadlineMs - safeCreatedMs);
    const resolutionWindowMs = Math.max(1, resolutionDeadlineMs - safeCreatedMs);

    const responseBreached = respondedAt
      ? new Date(respondedAt).getTime() > responseDeadlineMs
      : responseRemainingMs < 0;
    const resolutionBreached = resolvedAt
      ? new Date(resolvedAt).getTime() > resolutionDeadlineMs
      : resolutionRemainingMs < 0;

    const responseThresholdMs = Math.max(15 * 60000, Math.min(3600000, Math.max(responseWindowMs, slaPolicy.responseHours * 3600000) * 0.25));
    const resolutionThresholdMs = Math.max(30 * 60000, Math.min(2 * 3600000, Math.max(resolutionWindowMs, slaPolicy.resolutionHours * 3600000) * 0.25));

    const responseApproaching =
      !respondedAt && !responseBreached && responseRemainingMs <= responseThresholdMs;
    const resolutionApproaching =
      !isResolvedOrClosed && !resolutionBreached && resolutionRemainingMs <= resolutionThresholdMs;

    const responseStatus = respondedAt
      ? responseBreached
        ? 'breached'
        : 'met'
      : responseBreached
        ? 'breached'
        : responseApproaching
          ? 'at_risk'
          : 'on_track';

    const resolutionStatus = isResolvedOrClosed
      ? resolutionBreached
        ? 'breached'
        : 'met'
      : resolutionBreached
        ? 'breached'
        : resolutionApproaching
          ? 'at_risk'
          : 'on_track';

    let overallSlaStatus = 'on_track';
    if (isResolvedOrClosed) {
      overallSlaStatus = resolutionBreached || responseBreached ? 'breached' : 'met';
    } else if (responseBreached || resolutionBreached) {
      overallSlaStatus = 'breached';
    } else if (responseApproaching || resolutionApproaching) {
      overallSlaStatus = 'approaching_breach';
    }

    return {
      policy: slaPolicy,
      responseDeadline: new Date(responseDeadlineMs).toISOString(),
      resolutionDeadline: new Date(resolutionDeadlineMs).toISOString(),
      firstRespondedAt: respondedAt || null,
      resolvedAt,
      firstResolvedAt,
      lastResolvedAt,
      reopenedCount: Number(rawRecord?.reopenedCount) || 0,
      slaHistory,
      hadPriorResolutionBreach,
      hadAnySlaBreach: Boolean(responseBreached || resolutionBreached || hadPriorResolutionBreach),
      responseStatus,
      resolutionStatus,
      overallSlaStatus,
      isOverdue: !isResolvedOrClosed && (responseBreached || resolutionBreached),
      approachingBreach: !isResolvedOrClosed && (responseApproaching || resolutionApproaching),
      responseRemainingMs,
      resolutionRemainingMs,
      responseRemainingHuman: responseBreached ? `Overdue by ${formatDurationMs(responseRemainingMs)}` : `${formatDurationMs(responseRemainingMs)} left`,
      resolutionRemainingHuman: isResolvedOrClosed
        ? resolutionBreached
          ? `Completed ${formatDurationMs(resolutionDeadlineMs - new Date(resolvedAt).getTime())} past SLA`
          : 'Completed within SLA'
        : resolutionBreached
          ? `Overdue by ${formatDurationMs(resolutionRemainingMs)}`
          : `${formatDurationMs(resolutionRemainingMs)} left`
    };
  }

  enrichIncidentRecord(raw, peopleMaps = {}, nowMs = Date.now()) {
    const lifecycleStatus = this.deriveLifecycleStatus(raw);
    const sla = this.evaluateIncidentSLA(raw, nowMs);
    const nameById = peopleMaps.nameById || new Map();

    const assignedTo = raw.assignedTo || raw.userId || null;
    const responsibleManagerId = raw.responsibleManagerId || null;
    const escalationOwnerId = raw.escalationOwnerId || responsibleManagerId || null;

    return {
      ...raw,
      isIncident: raw.type === 'INCIDENT_REPORT' || raw.category !== undefined || raw.lifecycleStatus !== undefined,
      lifecycleStatus,
      priority: raw.priority || raw.severity || 'medium',
      severity: raw.severity || 'medium',
      category: raw.category || (raw.type === 'INCIDENT_REPORT' ? 'operations' : String(raw.type || 'general').toLowerCase()),
      operationalArea: raw.operationalArea || raw.department || 'Operations',
      assignedTo: assignedTo ? String(assignedTo) : null,
      assignedToName: raw.assignedToName || (assignedTo ? nameById.get(String(assignedTo)) || null : null),
      responsibleManagerId: responsibleManagerId ? String(responsibleManagerId) : null,
      responsibleManagerName:
        raw.responsibleManagerName || (responsibleManagerId ? nameById.get(String(responsibleManagerId)) || null : null),
      escalationOwnerId: escalationOwnerId ? String(escalationOwnerId) : null,
      escalationOwnerName:
        raw.escalationOwnerName || (escalationOwnerId ? nameById.get(String(escalationOwnerId)) || null : null),
      escalationLevel: Number(raw.escalationLevel) || 0,
      escalationHistory: Array.isArray(raw.escalationHistory) ? raw.escalationHistory : [],
      reopenedCount: Number(raw.reopenedCount) || 0,
      timeline: Array.isArray(raw.timeline) ? raw.timeline : [],
      comments: Array.isArray(raw.comments) ? raw.comments : [],
      resolutionNotes: raw.resolutionNotes || null,
      sla
    };
  }

  async _loadPeopleMaps() {
    const employees = await dbService.findAll('employees');
    const nameById = new Map(employees.map((e) => [String(e.userId), e.name]));
    const byUserId = new Map(employees.map((e) => [String(e.userId), e]));
    return { employees, nameById, byUserId };
  }

  async _resolveResponsibleManagerForScope(department, assignedToId, creatorUser, employees = []) {
    if (assignedToId) {
      const emp = employees.find((e) => String(e.userId) === String(assignedToId));
      if (emp?.managerId) {
        const mgr = employees.find((e) => String(e.userId) === String(emp.managerId));
        if (mgr) return { id: String(mgr.userId), name: mgr.name };
      }
    }
    if (department && department !== 'all') {
      const deptMgr = employees.find(
        (e) =>
          e.status !== 'inactive' &&
          String(e.department).toLowerCase() === String(department).toLowerCase() &&
          /manager|lead/i.test(e.position || '')
      );
      if (deptMgr) return { id: String(deptMgr.userId), name: deptMgr.name };
    }
    if (creatorUser && ['admin', 'manager'].includes(creatorUser.role)) {
      return { id: String(creatorUser.id), name: creatorUser.name };
    }
    return { id: null, name: null };
  }

  buildTimelineEntry(type, actor, summary, details = {}) {
    return {
      id: uuidv4(),
      type,
      timestamp: new Date().toISOString(),
      actorId: actor?.id ? String(actor.id) : null,
      actorName: actor?.name || 'System',
      actorRole: actor?.role || 'system',
      summary,
      details
    };
  }

  async assertCanAccessIncident(incident, user) {
    if (!user || user.role === 'admin') return true;
    const scoped = await scopedContextService.loadScopedWorkspaceData(user);
    const allowedAlerts = new Set(scoped.alerts.map((a) => String(a.id)));
    if (allowedAlerts.has(String(incident.id))) return true;
    const err = new Error('You do not have authorization to access this incident outside your scope.');
    err.statusCode = 403;
    err.isAuthorizationDenied = true;
    throw err;
  }

  assertCanModifyIncident(incident, user) {
    if (!user) {
      const err = new Error('Authentication required');
      err.statusCode = 401;
      throw err;
    }
    if (user.role === 'admin' || user.role === 'manager') return true;
    // Employees may only acknowledge/comment on incidents directly assigned to them
    if (user.role === 'employee') {
      const uid = String(user.id);
      if (String(incident.assignedTo || '') === uid || String(incident.userId || '') === uid) {
        return true;
      }
    }
    const err = new Error('You do not have authorization to modify this incident.');
    err.statusCode = 403;
    err.isAuthorizationDenied = true;
    throw err;
  }

  async listIncidents(filters = {}, user, preloadedData = null) {
    const [scoped, peopleMaps] = await Promise.all([
      preloadedData ? Promise.resolve(preloadedData) : scopedContextService.loadScopedWorkspaceData(user),
      this._loadPeopleMaps()
    ]);

    const includeAlerts = filters.includeAllAlerts === true;
    let items = (scoped.alerts || []).filter((a) =>
      includeAlerts ? true : a.type === 'INCIDENT_REPORT' || a.lifecycleStatus !== undefined
    );

    let enriched = items.map((item) => this.enrichIncidentRecord(item, peopleMaps));

    if (filters.lifecycleStatus) {
      const target = String(filters.lifecycleStatus).toLowerCase();
      enriched = enriched.filter((i) => i.lifecycleStatus === target);
    }
    if (filters.severity) {
      const sev = String(filters.severity).toLowerCase();
      enriched = enriched.filter((i) => String(i.severity).toLowerCase() === sev);
    }
    if (filters.department) {
      const dept = String(filters.department).toLowerCase();
      enriched = enriched.filter((i) => String(i.department || '').toLowerCase() === dept);
    }
    if (filters.slaStatus) {
      const s = String(filters.slaStatus).toLowerCase();
      enriched = enriched.filter((i) => i.sla.overallSlaStatus === s);
    }
    if (filters.onlyOverdueOrAtRisk) {
      enriched = enriched.filter(
        (i) => i.sla.overallSlaStatus === 'breached' || i.sla.overallSlaStatus === 'approaching_breach'
      );
    }
    if (filters.query) {
      const q = String(filters.query).toLowerCase();
      enriched = enriched.filter((i) =>
        `${i.title} ${i.message} ${i.department || ''} ${i.category || ''}`.toLowerCase().includes(q)
      );
    }

    enriched.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    return enriched;
  }

  async getIncidentById(incidentId, user) {
    const raw = await dbService.findById(COLLECTION, incidentId);
    if (!raw) {
      const err = new Error(`Incident #${incidentId} not found.`);
      err.statusCode = 404;
      throw err;
    }
    await this.assertCanAccessIncident(raw, user);
    const peopleMaps = await this._loadPeopleMaps();
    return this.enrichIncidentRecord(raw, peopleMaps);
  }

  async createIncident(payload, actorUser) {
    if (!payload?.title || !payload?.message) {
      const err = new Error('Incident title and description are required.');
      err.statusCode = 400;
      throw err;
    }

    const severity = SEVERITY_LEVELS.includes(String(payload.severity || '').toLowerCase())
      ? String(payload.severity).toLowerCase()
      : 'high';
    const priority = SEVERITY_LEVELS.includes(String(payload.priority || '').toLowerCase())
      ? String(payload.priority).toLowerCase()
      : severity;

    const { employees, nameById, byUserId } = await this._loadPeopleMaps();
    const assignedTo = payload.assignedTo ? String(payload.assignedTo) : null;
    if (assignedTo && !byUserId.has(assignedTo)) {
      const err = new Error(`Assigned employee ID "${assignedTo}" does not exist.`);
      err.statusCode = 400;
      throw err;
    }

    let department = payload.department ? String(payload.department).trim() : null;
    if (actorUser?.role === 'manager') {
      const scoped = await scopedContextService.loadScopedWorkspaceData(actorUser);
      const allowedIds = new Set(scoped.employees.map((e) => String(e.userId)));
      if (assignedTo && !allowedIds.has(assignedTo)) {
        const err = new Error('Managers can only assign incidents within their authorized team.');
        err.statusCode = 403;
        err.isAuthorizationDenied = true;
        throw err;
      }
      const allowedDepts = new Set(
        [
          ...(scoped.departments || []).map((d) => String(d.name).toLowerCase()),
          ...scoped.employees.map((e) => String(e.department || '').toLowerCase()).filter(Boolean)
        ]
      );
      if (department && allowedDepts.size > 0 && !allowedDepts.has(department.toLowerCase())) {
        const err = new Error('Managers can only create incidents within their authorized department.');
        err.statusCode = 403;
        err.isAuthorizationDenied = true;
        throw err;
      }
      if (!department) {
        department = scoped.departments?.[0]?.name || 'Operations';
      }
    }
    department = department || 'Operations';
    const defaultMgr = await this._resolveResponsibleManagerForScope(department, assignedTo, actorUser, employees);
    const responsibleManagerId = payload.responsibleManagerId ? String(payload.responsibleManagerId) : defaultMgr.id;
    const responsibleManagerName = responsibleManagerId
      ? nameById.get(responsibleManagerId) || defaultMgr.name || null
      : null;

    const escalationOwnerId = payload.escalationOwnerId ? String(payload.escalationOwnerId) : responsibleManagerId;
    const escalationOwnerName = escalationOwnerId ? nameById.get(escalationOwnerId) || responsibleManagerName : null;

    const nowMs = Date.now();
    const slaTargets = this.getSlaTargets(severity, payload.slaConfig);
    const responseDeadline = payload.responseDeadline || new Date(nowMs + slaTargets.responseHours * 3600000).toISOString();
    const resolutionDeadline = payload.resolutionDeadline || new Date(nowMs + slaTargets.resolutionHours * 3600000).toISOString();

    const timeline = [
      this.buildTimelineEntry(
        'created',
        actorUser,
        `Incident created at ${severity} severity (${priority} priority).`,
        { severity, priority, department, category: payload.category || 'operations' }
      )
    ];
    if (assignedTo) {
      timeline.push(
        this.buildTimelineEntry(
          'assigned',
          actorUser,
          `Assigned to ${nameById.get(assignedTo) || `User ${assignedTo}`}.`,
          { assignedTo }
        )
      );
    }

    const record = {
      type: 'INCIDENT_REPORT',
      severity,
      priority,
      category: String(payload.category || 'operations').toLowerCase(),
      operationalArea: payload.operationalArea || department,
      title: String(payload.title).trim().slice(0, 200),
      message: String(payload.message).trim().slice(0, 4000),
      userId: assignedTo,
      assignedTo,
      assignedToName: assignedTo ? nameById.get(assignedTo) || null : null,
      responsibleManagerId,
      responsibleManagerName,
      escalationOwnerId,
      escalationOwnerName,
      escalationLevel: 0,
      escalationHistory: [],
      department,
      tags: Array.isArray(payload.tags) ? payload.tags : [],
      restricted: Boolean(payload.restricted || payload.visibility === 'restricted'),
      visibility: payload.visibility === 'restricted' || payload.restricted ? 'restricted' : 'standard',
      metadata: payload.metadata || {},
      status: 'active',
      lifecycleStatus: 'open',
      slaConfig: slaTargets,
      responseDeadline,
      resolutionDeadline,
      firstRespondedAt: null,
      resolvedAt: null,
      firstResolvedAt: null,
      lastResolvedAt: null,
      slaHistory: [],
      reopenedCount: 0,
      acknowledged: false,
      acknowledgedBy: null,
      acknowledgedAt: null,
      resolutionNotes: null,
      comments: [],
      timeline,
      dismissedBy: [],
      readBy: [],
      createdBy: actorUser?.id ? String(actorUser.id) : null,
      createdByName: actorUser?.name || 'System',
      createdByRole: actorUser?.role || 'system'
    };

    const created = await dbService.create(COLLECTION, record);

    const notifyTargets = new Set();
    if (assignedTo) notifyTargets.add(assignedTo);
    if (responsibleManagerId) notifyTargets.add(responsibleManagerId);
    if (notifyTargets.size === 0) {
      const users = await dbService.findAll('users');
      users.filter((u) => u.isActive && u.role !== 'employee').forEach((u) => notifyTargets.add(String(u.id)));
    }
    if (notifyTargets.size > 0) {
      await notificationService.createNotificationsForUsers(Array.from(notifyTargets), {
        type: severity === 'critical' || severity === 'high' ? 'warning' : 'info',
        title: `New ${severity.toUpperCase()} Incident: ${created.title}`,
        message: created.message,
        category: 'incidents',
        priority: severity
      });
    }

    await auditService.log({
      action: 'INCIDENT_CREATED',
      performedBy: actorUser?.id || null,
      performedByName: actorUser?.name || 'System',
      targetResource: 'incidents',
      targetId: created.id,
      details: { severity, priority, department, assignedTo, responsibleManagerId }
    });

    await automationOutbox
      .enqueueEvent(
        'incident.created',
        { incidentId: String(created.id), severity, priority, department, assignedTo, responsibleManagerId },
        { eventKey: `incident.created:${created.id}` }
      )
      .catch(() => {});

    return this.enrichIncidentRecord(created, { nameById });
  }

  async transitionLifecycle(incidentId, { lifecycleStatus, comment = '', resolutionNotes = '' }, actorUser) {
    const nextStatus = String(lifecycleStatus || '').toLowerCase().trim();
    if (!INCIDENT_LIFECYCLE_STATUSES.includes(nextStatus)) {
      const err = new Error(
        `Invalid incident lifecycle status "${lifecycleStatus}". Allowed: ${INCIDENT_LIFECYCLE_STATUSES.join(', ')}.`
      );
      err.statusCode = 400;
      throw err;
    }

    const existing = await dbService.findById(COLLECTION, incidentId);
    if (!existing) {
      const err = new Error(`Incident #${incidentId} not found.`);
      err.statusCode = 404;
      throw err;
    }

    await this.assertCanAccessIncident(existing, actorUser);
    if (actorUser?.role === 'employee') {
      // Employees may acknowledge or comment on assigned incidents, not close/resolve/reopen workspace incidents
      if (!['acknowledged', 'in-progress', 'investigating'].includes(nextStatus)) {
        const err = new Error('Employees cannot resolve, close, or reopen incidents.');
        err.statusCode = 403;
        err.isAuthorizationDenied = true;
        throw err;
      }
      this.assertCanModifyIncident(existing, actorUser);
    }

    const currentStatus = this.deriveLifecycleStatus(existing);
    if (currentStatus === nextStatus) {
      const err = new Error(`Incident #${incidentId} is already in "${nextStatus}" status.`);
      err.statusCode = 400;
      throw err;
    }

    const allowedNext = VALID_TRANSITIONS[currentStatus];
    if (!allowedNext || !allowedNext.has(nextStatus)) {
      const err = new Error(
        `Invalid lifecycle transition from "${currentStatus}" to "${nextStatus}". Allowed next states: ${Array.from(allowedNext || []).join(', ')}.`
      );
      err.statusCode = 400;
      throw err;
    }

    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const existingTimeline = Array.isArray(existing.timeline) ? [...existing.timeline] : [];
    const existingComments = Array.isArray(existing.comments) ? [...existing.comments] : [];
    const existingSlaHistory = Array.isArray(existing.slaHistory) ? [...existing.slaHistory] : [];

    const patch = {
      lifecycleStatus: nextStatus,
      status: nextStatus === 'resolved' || nextStatus === 'closed' ? 'resolved' : 'active',
      timeline: existingTimeline,
      slaHistory: existingSlaHistory
    };

    if (nextStatus === 'acknowledged' || (!existing.firstRespondedAt && nextStatus !== 'open')) {
      patch.acknowledged = true;
      patch.acknowledgedBy = existing.acknowledgedBy || String(actorUser.id);
      patch.acknowledgedAt = existing.acknowledgedAt || nowIso;
      patch.firstRespondedAt =
        existing.firstRespondedAt || existing.acknowledgedAt || existing.firstResolvedAt || existing.resolvedAt || nowIso;
    }

    if (nextStatus === 'resolved' || nextStatus === 'closed') {
      const slaTargets = this.getSlaTargets(existing.severity, existing.slaConfig);
      const createdMs = new Date(existing.createdAt || nowMs).getTime();
      const resDeadlineMs = existing.resolutionDeadline
        ? new Date(existing.resolutionDeadline).getTime()
        : (Number.isNaN(createdMs) ? nowMs : createdMs) + slaTargets.resolutionHours * 3600000;
      const resolutionBreached = nowMs > resDeadlineMs;

      patch.resolvedAt = existing.resolvedAt || nowIso;
      patch.firstResolvedAt = existing.firstResolvedAt || patch.resolvedAt;
      patch.lastResolvedAt = patch.resolvedAt;
      if (resolutionNotes) patch.resolutionNotes = String(resolutionNotes).trim();

      if (!existing.resolvedAt || currentStatus === 'resolved') {
        // Record SLA checkpoint when entering a terminal cycle (avoid duplicating resolved -> closed same timestamp unless different cycle)
        const lastHist = existingSlaHistory[existingSlaHistory.length - 1];
        const currentCycle = (Number(existing.reopenedCount) || 0) + 1;
        if (!(lastHist && lastHist.event === 'resolved' && lastHist.cycle === currentCycle)) {
          patch.slaHistory.push({
            cycle: currentCycle,
            event: 'resolved',
            status: nextStatus,
            at: patch.resolvedAt,
            resolutionDeadline: new Date(resDeadlineMs).toISOString(),
            resolutionBreached,
            breachedByMs: Math.max(0, new Date(patch.resolvedAt).getTime() - resDeadlineMs),
            actorId: String(actorUser.id)
          });
        }
      }
    }

    if (nextStatus === 'reopened') {
      const priorResolvedAt = existing.resolvedAt || existing.lastResolvedAt || null;
      patch.firstRespondedAt =
        existing.firstRespondedAt || existing.acknowledgedAt || existing.firstResolvedAt || priorResolvedAt || existing.updatedAt || nowIso;
      patch.firstResolvedAt = existing.firstResolvedAt || priorResolvedAt;
      patch.lastResolvedAt = existing.lastResolvedAt || priorResolvedAt;
      patch.resolvedAt = null;
      patch.reopenedCount = (Number(existing.reopenedCount) || 0) + 1;
      patch.slaHistory.push({
        cycle: patch.reopenedCount,
        event: 'reopened',
        at: nowIso,
        priorResolvedAt,
        actorId: String(actorUser.id)
      });
    }

    const noteText = String(comment || resolutionNotes || '').trim();
    if (noteText) {
      existingComments.push({
        id: uuidv4(),
        authorId: String(actorUser.id),
        authorName: actorUser.name,
        text: noteText,
        timestamp: nowIso
      });
      patch.comments = existingComments;
    }

    patch.timeline.push(
      this.buildTimelineEntry(
        'status_change',
        actorUser,
        `Status changed from ${currentStatus} to ${nextStatus}${noteText ? ` — ${noteText}` : ''}.`,
        { from: currentStatus, to: nextStatus }
      )
    );

    const updated = await dbService.update(COLLECTION, incidentId, patch);
    await auditService.log({
      action: 'INCIDENT_STATUS_UPDATED',
      performedBy: actorUser.id,
      performedByName: actorUser.name,
      targetResource: 'incidents',
      targetId: incidentId,
      details: { from: currentStatus, to: nextStatus, comment: noteText || null }
    });

    await automationOutbox
      .enqueueEvent(
        'incident.status_changed',
        { incidentId: String(incidentId), from: currentStatus, to: nextStatus, department: updated.department },
        { eventKey: `incident.status_changed:${incidentId}:${nextStatus}:${(updated.timeline || []).length}` }
      )
      .catch(() => {});

    const peopleMaps = await this._loadPeopleMaps();
    return this.enrichIncidentRecord(updated, peopleMaps);
  }

  async assignIncident(incidentId, { assignedTo = undefined, responsibleManagerId = undefined, escalationOwnerId = undefined }, actorUser) {
    if (actorUser?.role === 'employee') {
      const err = new Error('Employees are not authorized to assign or reassign incidents.');
      err.statusCode = 403;
      err.isAuthorizationDenied = true;
      throw err;
    }

    const existing = await dbService.findById(COLLECTION, incidentId);
    if (!existing) {
      const err = new Error(`Incident #${incidentId} not found.`);
      err.statusCode = 404;
      throw err;
    }
    await this.assertCanAccessIncident(existing, actorUser);

    const { employees, nameById, byUserId } = await this._loadPeopleMaps();
    if (assignedTo && !byUserId.has(String(assignedTo))) {
      const err = new Error(`Employee "${assignedTo}" not found.`);
      err.statusCode = 400;
      throw err;
    }
    if (responsibleManagerId && !byUserId.has(String(responsibleManagerId))) {
      const err = new Error(`Manager "${responsibleManagerId}" not found.`);
      err.statusCode = 400;
      throw err;
    }

    if (actorUser.role === 'manager' && assignedTo) {
      const scoped = await scopedContextService.loadScopedWorkspaceData(actorUser);
      const allowedIds = new Set(scoped.employees.map((e) => String(e.userId)));
      if (!allowedIds.has(String(assignedTo))) {
        const err = new Error('Managers can only assign incidents to employees in their authorized team.');
        err.statusCode = 403;
        throw err;
      }
    }

    const patch = {
      timeline: Array.isArray(existing.timeline) ? [...existing.timeline] : []
    };
    const changes = [];

    if (assignedTo !== undefined) {
      const nextAssigned = assignedTo ? String(assignedTo) : null;
      patch.assignedTo = nextAssigned;
      patch.userId = nextAssigned;
      patch.assignedToName = nextAssigned ? nameById.get(nextAssigned) || null : null;
      changes.push(`assignee → ${patch.assignedToName || 'Unassigned'}`);

      if (responsibleManagerId === undefined && nextAssigned) {
        const autoMgr = await this._resolveResponsibleManagerForScope(existing.department, nextAssigned, actorUser, employees);
        if (autoMgr.id && !existing.responsibleManagerId) {
          patch.responsibleManagerId = autoMgr.id;
          patch.responsibleManagerName = autoMgr.name;
        }
      }
    }
    if (responsibleManagerId !== undefined) {
      const nextMgr = responsibleManagerId ? String(responsibleManagerId) : null;
      patch.responsibleManagerId = nextMgr;
      patch.responsibleManagerName = nextMgr ? nameById.get(nextMgr) || null : null;
      changes.push(`responsible manager → ${patch.responsibleManagerName || 'Unassigned'}`);
    }
    if (escalationOwnerId !== undefined) {
      const nextEsc = escalationOwnerId ? String(escalationOwnerId) : null;
      patch.escalationOwnerId = nextEsc;
      patch.escalationOwnerName = nextEsc ? nameById.get(nextEsc) || null : null;
      changes.push(`escalation owner → ${patch.escalationOwnerName || 'Unassigned'}`);
    }

    if (changes.length === 0) {
      const err = new Error('Specify at least one assignee, responsible manager, or escalation owner.');
      err.statusCode = 400;
      throw err;
    }

    patch.timeline.push(
      this.buildTimelineEntry(
        'assignment',
        actorUser,
        `Updated ownership: ${changes.join('; ')}.`,
        {
          assignedTo: patch.assignedTo ?? existing.assignedTo ?? null,
          responsibleManagerId: patch.responsibleManagerId ?? existing.responsibleManagerId ?? null
        }
      )
    );

    const updated = await dbService.update(COLLECTION, incidentId, patch);
    if (patch.assignedTo) {
      await notificationService.createNotification(patch.assignedTo, {
        type: 'info',
        category: 'incidents',
        priority: updated.severity || 'high',
        title: `Incident Assigned: #${updated.id} ${updated.title}`,
        message: `You were assigned incident #${updated.id} by ${actorUser.name}.`
      });
    }

    await auditService.log({
      action: 'INCIDENT_ASSIGNED',
      performedBy: actorUser.id,
      performedByName: actorUser.name,
      targetResource: 'incidents',
      targetId: incidentId,
      details: { changes }
    });

    return this.enrichIncidentRecord(updated, { nameById });
  }

  async escalateIncident(incidentId, { reason = '', severity = null, escalateToUserId = null }, actorUser) {
    if (actorUser?.role === 'employee') {
      const err = new Error('Only managers and administrators can escalate incidents.');
      err.statusCode = 403;
      err.isAuthorizationDenied = true;
      throw err;
    }

    const existing = await dbService.findById(COLLECTION, incidentId);
    if (!existing) {
      const err = new Error(`Incident #${incidentId} not found.`);
      err.statusCode = 404;
      throw err;
    }
    await this.assertCanAccessIncident(existing, actorUser);
    const liveStatus = this.deriveLifecycleStatus(existing);
    if (['resolved', 'closed'].includes(liveStatus)) {
      const err = new Error(`Cannot escalate incident #${incidentId} because it is already "${liveStatus}".`);
      err.statusCode = 400;
      throw err;
    }

    const { employees, nameById, byUserId } = await this._loadPeopleMaps();
    const sla = this.evaluateIncidentSLA(existing);

    const currentSevIdx = SEVERITY_LEVELS.indexOf(String(existing.severity || 'medium').toLowerCase());
    let nextSeverity = existing.severity || 'high';
    if (severity && SEVERITY_LEVELS.includes(String(severity).toLowerCase())) {
      nextSeverity = String(severity).toLowerCase();
    } else if (currentSevIdx >= 0 && currentSevIdx < SEVERITY_LEVELS.length - 1) {
      nextSeverity = SEVERITY_LEVELS[currentSevIdx + 1];
    }

    let nextEscOwnerId = escalateToUserId ? String(escalateToUserId) : existing.escalationOwnerId || existing.responsibleManagerId;
    if (!nextEscOwnerId) {
      const fallbackMgr = await this._resolveResponsibleManagerForScope(existing.department, existing.assignedTo, actorUser, employees);
      nextEscOwnerId = fallbackMgr.id;
    }
    if (nextEscOwnerId && !byUserId.has(nextEscOwnerId)) {
      const err = new Error(`Escalation owner "${nextEscOwnerId}" not found.`);
      err.statusCode = 400;
      throw err;
    }
    const nextEscOwnerName = nextEscOwnerId ? nameById.get(nextEscOwnerId) || null : null;
    const nextLevel = (Number(existing.escalationLevel) || 0) + 1;
    const nowIso = new Date().toISOString();

    const escalationEntry = {
      id: uuidv4(),
      level: nextLevel,
      escalatedAt: nowIso,
      escalatedBy: String(actorUser.id),
      escalatedByName: actorUser.name,
      fromSeverity: existing.severity || 'medium',
      toSeverity: nextSeverity,
      slaStatusAtEscalation: sla.overallSlaStatus,
      escalatedToId: nextEscOwnerId,
      escalatedToName: nextEscOwnerName,
      reason: String(reason || '').trim() || `Manual/SLA escalation (SLA: ${sla.overallSlaStatus})`
    };

    const timeline = Array.isArray(existing.timeline) ? [...existing.timeline] : [];
    timeline.push(
      this.buildTimelineEntry(
        'escalation',
        actorUser,
        `Escalated to level ${nextLevel} (${nextSeverity} severity${nextEscOwnerName ? `, owner: ${nextEscOwnerName}` : ''}). ${escalationEntry.reason}`,
        escalationEntry
      )
    );

    const updated = await dbService.update(COLLECTION, incidentId, {
      severity: nextSeverity,
      priority: nextSeverity,
      escalationLevel: nextLevel,
      escalationOwnerId: nextEscOwnerId,
      escalationOwnerName: nextEscOwnerName,
      escalationHistory: [...(existing.escalationHistory || []), escalationEntry],
      timeline
    });

    const notifyIds = Array.from(
      new Set([nextEscOwnerId, existing.responsibleManagerId].filter(Boolean).map(String))
    );
    if (notifyIds.length > 0) {
      await notificationService.createNotificationsForUsers(notifyIds, {
        type: 'warning',
        category: 'incidents',
        priority: 'critical',
        title: `Incident Escalated (L${nextLevel}): #${updated.id} ${updated.title}`,
        message: `Severity: ${nextSeverity.toUpperCase()} | SLA: ${sla.overallSlaStatus}. ${escalationEntry.reason}`
      });
    }

    await auditService.log({
      action: 'INCIDENT_ESCALATED',
      performedBy: actorUser.id,
      performedByName: actorUser.name,
      targetResource: 'incidents',
      targetId: incidentId,
      details: escalationEntry
    });

    await automationOutbox
      .enqueueEvent(
        'incident.escalated',
        { incidentId: String(incidentId), level: nextLevel, severity: nextSeverity, department: updated.department },
        { eventKey: `incident.escalated:${incidentId}:L${nextLevel}` }
      )
      .catch(() => {});

    return this.enrichIncidentRecord(updated, { nameById });
  }

  async addComment(incidentId, { comment }, actorUser) {
    const clean = String(comment || '').trim();
    if (!clean) {
      const err = new Error('Comment text is required.');
      err.statusCode = 400;
      throw err;
    }

    const existing = await dbService.findById(COLLECTION, incidentId);
    if (!existing) {
      const err = new Error(`Incident #${incidentId} not found.`);
      err.statusCode = 404;
      throw err;
    }
    await this.assertCanAccessIncident(existing, actorUser);
    this.assertCanModifyIncident(existing, actorUser);

    const nowIso = new Date().toISOString();
    const comments = [
      ...(existing.comments || []),
      { id: uuidv4(), authorId: String(actorUser.id), authorName: actorUser.name, text: clean, timestamp: nowIso }
    ];
    const timeline = [
      ...(existing.timeline || []),
      this.buildTimelineEntry('comment', actorUser, `Comment added: ${clean.slice(0, 120)}`, { comment: clean })
    ];

    const updated = await dbService.update(COLLECTION, incidentId, { comments, timeline });
    await auditService.log({
      action: 'INCIDENT_COMMENT_ADDED',
      performedBy: actorUser.id,
      performedByName: actorUser.name,
      targetResource: 'incidents',
      targetId: incidentId,
      details: { commentLength: clean.length }
    });

    const peopleMaps = await this._loadPeopleMaps();
    return this.enrichIncidentRecord(updated, peopleMaps);
  }

  async inspectSlaStatus({ severity = null } = {}, user, preloadedData = null) {
    const incidents = await this.listIncidents(
      { ...(severity ? { severity } : {}), includeAllAlerts: false },
      user,
      preloadedData
    );
    const active = incidents.filter((i) => !['resolved', 'closed'].includes(i.lifecycleStatus));
    const breached = active.filter((i) => i.sla.overallSlaStatus === 'breached');
    const approachingBreach = active.filter((i) => i.sla.overallSlaStatus === 'approaching_breach');
    const onTrack = active.filter((i) => i.sla.overallSlaStatus === 'on_track');

    return {
      evaluatedAt: new Date().toISOString(),
      totalActiveIncidents: active.length,
      breachedCount: breached.length,
      approachingBreachCount: approachingBreach.length,
      onTrackCount: onTrack.length,
      breached,
      approachingBreach,
      onTrack
    };
  }

  async analyzeRecurrence(user, filters = {}, preloadedData = null) {
    const incidents = await this.listIncidents(
      { department: filters.department || null, includeAllAlerts: Boolean(filters.includeOperationalAlerts) },
      user,
      preloadedData
    );

    const byArea = {};
    const byCategory = {};
    const byKeywordSignature = {};
    const byAssignee = {};
    const reopenedIncidents = [];

    for (const inc of incidents) {
      const area = inc.operationalArea || inc.department || 'Operations';
      if (!byArea[area]) byArea[area] = { area, count: 0, activeCount: 0, reopenedTotal: 0, incidentIds: [] };
      byArea[area].count += 1;
      if (!['resolved', 'closed'].includes(inc.lifecycleStatus)) byArea[area].activeCount += 1;
      byArea[area].reopenedTotal += inc.reopenedCount;
      byArea[area].incidentIds.push(String(inc.id));

      const cat = inc.category || 'operations';
      if (!byCategory[cat]) byCategory[cat] = { category: cat, count: 0, incidentIds: [] };
      byCategory[cat].count += 1;
      byCategory[cat].incidentIds.push(String(inc.id));

      if (inc.assignedTo) {
        const key = String(inc.assignedTo);
        if (!byAssignee[key]) {
          byAssignee[key] = { userId: key, name: inc.assignedToName || `User ${key}`, associatedCount: 0, incidentIds: [] };
        }
        byAssignee[key].associatedCount += 1;
        byAssignee[key].incidentIds.push(String(inc.id));
      }

      if (inc.reopenedCount > 0) {
        reopenedIncidents.push({ id: inc.id, title: inc.title, reopenedCount: inc.reopenedCount, department: inc.department });
      }

      // Extract non-trivial keywords from title for repeat issue detection
      const tokens = String(inc.title || '')
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 4 && !STOP_WORDS.has(w));
      const uniqueTokens = Array.from(new Set(tokens)).slice(0, 6);
      for (const tok of uniqueTokens) {
        if (!byKeywordSignature[tok]) {
          byKeywordSignature[tok] = { pattern: tok, count: 0, incidents: [] };
        }
        byKeywordSignature[tok].count += 1;
        byKeywordSignature[tok].incidents.push({ id: inc.id, title: inc.title, severity: inc.severity, createdAt: inc.createdAt });
      }
    }

    const recurringPatterns = Object.values(byKeywordSignature)
      .filter((p) => p.count >= 2)
      .sort((a, b) => b.count - a.count)
      .slice(0, 10);

    const recurringAreas = Object.values(byArea)
      .filter((a) => a.count >= 2 || a.reopenedTotal > 0)
      .sort((a, b) => b.count - a.count);

    const recurringCategories = Object.values(byCategory)
      .filter((c) => c.count >= 2)
      .sort((a, b) => b.count - a.count);

    const associatedAssignees = Object.values(byAssignee)
      .filter((a) => a.associatedCount >= 2)
      .sort((a, b) => b.associatedCount - a.associatedCount);

    return {
      totalIncidentsAnalyzed: incidents.length,
      recurringPatterns,
      recurringAreas,
      recurringCategories,
      associatedAssignees,
      reopenedIncidents,
      neutralityNote: 'Counts represent historical associations in CentralOps incident records and do not assign individual fault.'
    };
  }
}

module.exports = {
  incidentService: new IncidentService(),
  INCIDENT_LIFECYCLE_STATUSES,
  SEVERITY_LEVELS,
  DEFAULT_SLA_HOURS
};
