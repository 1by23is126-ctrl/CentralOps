const { v4: uuidv4 } = require('uuid');
const dbService = require('../utils/dbService');
const realtimeService = require('./realtimeService');
const notificationService = require('./notificationService');
const auditService = require('./auditService');
const ScopedContextService = require('./ai/scopedContextService');

const COLLECTION = 'summons';
const DEFAULT_ESCALATE_MINUTES = 5;
const VALID_RESPONSES = ['acknowledged', 'on_my_way', 'unavailable'];

class SummonService {
  async _resolveAuthorizedRecipients(actor, { recipientId, recipientIds, department, targetRole }) {
    if (!actor || !['admin', 'manager'].includes(actor.role)) {
      const err = new Error('Unauthorized: only administrators and managers can summon employees.');
      err.statusCode = 403;
      throw err;
    }

    const users = (await dbService.findAll('users')) || [];
    const employees = (await dbService.findAll('employees')) || [];
    const activeUsersMap = new Map(
      users.filter((u) => u.isActive !== false).map((u) => [String(u.id), u])
    );
    const empByUserId = new Map(employees.map((e) => [String(e.userId), e]));

    let requestedUserIds = [];
    if (recipientId) requestedUserIds.push(String(recipientId));
    if (Array.isArray(recipientIds)) {
      requestedUserIds.push(...recipientIds.map(String));
    }

    if (department) {
      const deptLower = String(department).trim().toLowerCase();
      const deptEmps = employees.filter(
        (e) =>
          String(e.department || '').trim().toLowerCase() === deptLower &&
          activeUsersMap.has(String(e.userId))
      );
      requestedUserIds.push(...deptEmps.map((e) => String(e.userId)));
    }

    if (targetRole) {
      if (actor.role !== 'admin') {
        const err = new Error('Only administrators can summon users by system role.');
        err.statusCode = 403;
        throw err;
      }
      const roleUsers = users.filter(
        (u) => u.isActive !== false && String(u.role) === String(targetRole)
      );
      requestedUserIds.push(...roleUsers.map((u) => String(u.id)));
    }

    // Deduplicate and exclude self
    requestedUserIds = [...new Set(requestedUserIds.filter((id) => id && id !== String(actor.id)))];

    if (requestedUserIds.length === 0) {
      const err = new Error('No valid target employee specified for summon.');
      err.statusCode = 400;
      throw err;
    }

    // Validate all requested users exist and are active
    for (const uid of requestedUserIds) {
      if (!activeUsersMap.has(uid)) {
        const err = new Error(`Target employee (${uid}) not found or inactive.`);
        err.statusCode = 404;
        throw err;
      }
    }

    // Manager scope enforcement
    if (actor.role === 'manager') {
      const scoped = await ScopedContextService.loadScopedWorkspaceData(actor);
      const allowedSet = new Set((scoped.employees || []).map((e) => String(e.userId)));
      const unauthorized = requestedUserIds.filter((uid) => !allowedSet.has(uid));
      if (unauthorized.length > 0) {
        const err = new Error(
          'Access denied: managers can only summon employees within their authorized scope.'
        );
        err.statusCode = 403;
        throw err;
      }
    }

    return requestedUserIds.map((uid) => {
      const u = activeUsersMap.get(uid);
      const emp = empByUserId.get(uid);
      return {
        userId: uid,
        name: emp?.name || u.name,
        email: u.email,
        role: u.role,
        department: emp?.department || null,
        employeeId: emp?.employeeId || null
      };
    });
  }

  async createSummon({
    actor,
    recipientId = null,
    recipientIds = [],
    department = null,
    targetRole = null,
    message,
    priority = 'high',
    location = null,
    requestedArrival = null,
    escalateAfterMinutes = DEFAULT_ESCALATE_MINUTES
  }) {
    const cleanMessage = String(message || '').trim() || 'Please report to me immediately.';
    const normalizedPriority = notificationService.normalizePriority(priority || 'high');
    const escMinutes = Math.max(1, Math.min(60, Number(escalateAfterMinutes) || DEFAULT_ESCALATE_MINUTES));

    const recipients = await this._resolveAuthorizedRecipients(actor, {
      recipientId,
      recipientIds,
      department,
      targetRole
    });

    const now = new Date();
    const nowIso = now.toISOString();
    const expiresAt = new Date(now.getTime() + escMinutes * 60 * 1000).toISOString();
    const createdSummons = [];

    for (const rec of recipients) {
      const summonId = uuidv4();
      const isOnline = realtimeService.isUserOnline(rec.userId);
      const initialStatus = isOnline ? 'delivered' : 'sending';

      const summonRecord = {
        id: summonId,
        requesterId: String(actor.id),
        requesterName: actor.name,
        requesterRole: actor.role,
        recipientId: rec.userId,
        recipientName: rec.name,
        recipientEmail: rec.email,
        recipientDepartment: rec.department,
        recipientEmployeeId: rec.employeeId,
        message: cleanMessage,
        location: location || null,
        requestedArrival: requestedArrival ? String(requestedArrival).trim() : null,
        priority: normalizedPriority,
        status: initialStatus,
        sentAt: nowIso,
        deliveredAt: isOnline ? nowIso : null,
        seenAt: null,
        respondedAt: null,
        responseTimeSeconds: null,
        responseNote: null,
        escalateAfterMinutes: escMinutes,
        expiresAt,
        escalatedAt: null,
        resendCount: 0,
        lastResentAt: null,
        notificationId: null,
        history: [
          {
            status: 'sending',
            timestamp: nowIso,
            actorId: String(actor.id),
            note: 'Summon initiated'
          },
          ...(isOnline
            ? [
                {
                  status: 'delivered',
                  timestamp: nowIso,
                  actorId: 'system',
                  note: 'Delivered to active dashboard session'
                }
              ]
            : [])
        ],
        createdAt: nowIso,
        updatedAt: nowIso
      };

      const notif = await notificationService.createNotification(rec.userId, {
        type: 'summon',
        category: 'summon',
        priority: normalizedPriority,
        title: `ATTENTION REQUIRED — Summon from ${actor.name}`,
        message: cleanMessage,
        requiresAcknowledgement: true,
        actionUrl: '/dashboard',
        sender: { id: String(actor.id), name: actor.name, role: actor.role },
        actions: [
          { label: 'ACKNOWLEDGE', action: 'summon_ack', status: 'acknowledged' },
          { label: "I'M ON MY WAY", action: 'summon_on_my_way', status: 'on_my_way' },
          { label: 'UNAVAILABLE', action: 'summon_unavailable', status: 'unavailable' }
        ],
        metadata: {
          summonId,
          requesterId: String(actor.id),
          requesterName: actor.name,
          location: location || null,
          requestedArrival: requestedArrival ? String(requestedArrival).trim() : null,
          escalateAfterMinutes: escMinutes
        }
      });

      summonRecord.notificationId = notif?.id || null;

      await dbService.withCollectionLock(COLLECTION, async () => {
        const all = (await dbService._readFileRaw(COLLECTION)) || [];
        all.push(summonRecord);
        await dbService._writeFileRaw(COLLECTION, all);
      });

      // Emit dedicated real-time summon events
      realtimeService.emitToUser(rec.userId, 'summon:incoming', summonRecord);
      realtimeService.emitToUser(actor.id, 'summon:created', summonRecord);

      await auditService.log({
        action: 'SUMMON_CREATED',
        performedBy: actor.id,
        performedByName: actor.name,
        targetResource: 'summon',
        targetId: summonId,
        details: {
          recipientId: rec.userId,
          recipientName: rec.name,
          priority: normalizedPriority,
          message: cleanMessage,
          initialStatus
        }
      });

      createdSummons.push(summonRecord);
    }

    return createdSummons;
  }

  async getActiveSummonsForRecipient(userId) {
    const all = (await dbService.readFile(COLLECTION)) || [];
    const uid = String(userId);
    const active = all
      .filter(
        (s) =>
          String(s.recipientId) === uid &&
          ['sending', 'delivered', 'seen'].includes(s.status)
      )
      .sort((a, b) => new Date(b.sentAt) - new Date(a.sentAt));

    // Mark any 'sending' summons as 'delivered' since user just connected
    const nowIso = new Date().toISOString();
    const toMarkDelivered = active.filter((s) => s.status === 'sending');
    if (toMarkDelivered.length > 0) {
      await dbService.withCollectionLock(COLLECTION, async () => {
        const rows = (await dbService._readFileRaw(COLLECTION)) || [];
        for (const s of toMarkDelivered) {
          const idx = rows.findIndex((r) => r.id === s.id);
          if (idx !== -1 && rows[idx].status === 'sending') {
            rows[idx].status = 'delivered';
            rows[idx].deliveredAt = nowIso;
            rows[idx].updatedAt = nowIso;
            rows[idx].history = [
              ...(rows[idx].history || []),
              {
                status: 'delivered',
                timestamp: nowIso,
                actorId: 'system',
                note: 'Delivered upon reconnection'
              }
            ];
            s.status = 'delivered';
            s.deliveredAt = nowIso;
            realtimeService.emitToUser(rows[idx].requesterId, 'summon:status_update', rows[idx]);
          }
        }
        await dbService._writeFileRaw(COLLECTION, rows);
      });
    }

    return active;
  }

  async markSummonSeen(summonId, recipientId) {
    const updated = await dbService.withCollectionLock(COLLECTION, async () => {
      const all = (await dbService._readFileRaw(COLLECTION)) || [];
      const idx = all.findIndex(
        (s) => String(s.id) === String(summonId) && String(s.recipientId) === String(recipientId)
      );
      if (idx === -1) return null;
      const current = all[idx];
      if (!['sending', 'delivered'].includes(current.status)) return current;
      const nowIso = new Date().toISOString();
      all[idx] = {
        ...current,
        status: 'seen',
        deliveredAt: current.deliveredAt || nowIso,
        seenAt: nowIso,
        updatedAt: nowIso,
        history: [
          ...(current.history || []),
          { status: 'seen', timestamp: nowIso, actorId: String(recipientId), note: 'Displayed on dashboard' }
        ]
      };
      await dbService._writeFileRaw(COLLECTION, all);
      return all[idx];
    });

    if (updated) {
      realtimeService.emitToUser(updated.requesterId, 'summon:status_update', updated);
    }
    return updated;
  }

  async respondToSummon(summonId, actor, { status, note = '' }) {
    const normalizedStatus = String(status || '').trim().toLowerCase();
    if (!VALID_RESPONSES.includes(normalizedStatus)) {
      const err = new Error(`Invalid summon response status. Must be one of: ${VALID_RESPONSES.join(', ')}`);
      err.statusCode = 400;
      throw err;
    }

    const updated = await dbService.withCollectionLock(COLLECTION, async () => {
      const all = (await dbService._readFileRaw(COLLECTION)) || [];
      const idx = all.findIndex((s) => String(s.id) === String(summonId));
      if (idx === -1) {
        const err = new Error('Summon request not found.');
        err.statusCode = 404;
        throw err;
      }
      const current = all[idx];
      if (String(current.recipientId) !== String(actor.id)) {
        const err = new Error('Only the summoned employee can respond to this summon.');
        err.statusCode = 403;
        throw err;
      }

      const now = new Date();
      const nowIso = now.toISOString();
      const sentMs = new Date(current.sentAt).getTime();
      const responseTimeSeconds = Number.isFinite(sentMs)
        ? Math.max(1, Math.round((now.getTime() - sentMs) / 1000))
        : null;

      all[idx] = {
        ...current,
        status: normalizedStatus,
        deliveredAt: current.deliveredAt || nowIso,
        seenAt: current.seenAt || nowIso,
        respondedAt: nowIso,
        responseTimeSeconds,
        responseNote: note ? String(note).trim() : null,
        updatedAt: nowIso,
        history: [
          ...(current.history || []),
          {
            status: normalizedStatus,
            timestamp: nowIso,
            actorId: String(actor.id),
            note: note ? String(note).trim() : `Employee responded: ${normalizedStatus}`
          }
        ]
      };
      await dbService._writeFileRaw(COLLECTION, all);
      return all[idx];
    });

    // Acknowledge linked notification
    if (updated.notificationId) {
      try {
        await notificationService.acknowledgeNotification(
          updated.notificationId,
          actor.id,
          normalizedStatus
        );
      } catch (_) {}
    }

    // Notify requester in real-time
    realtimeService.emitToUser(updated.requesterId, 'summon:status_update', updated);
    realtimeService.emitToUser(updated.recipientId, 'summon:status_update', updated);

    const friendlyStatus =
      normalizedStatus === 'on_my_way'
        ? "I'm on my way"
        : normalizedStatus === 'unavailable'
        ? 'Unavailable'
        : 'Acknowledged';

    await notificationService.createNotification(updated.requesterId, {
      type: 'info',
      category: 'summon',
      priority: 'normal',
      title: `Summon Response: ${updated.recipientName}`,
      message: `${updated.recipientName} responded "${friendlyStatus}"${
        updated.responseNote ? ` (${updated.responseNote})` : ''
      }${updated.responseTimeSeconds ? ` in ${updated.responseTimeSeconds}s` : ''}.`,
      requiresAcknowledgement: false,
      actionUrl: '/alerts',
      sender: { id: String(actor.id), name: actor.name, role: actor.role },
      metadata: { summonId: updated.id, responseStatus: normalizedStatus }
    });

    await auditService.log({
      action: 'SUMMON_RESPONDED',
      performedBy: actor.id,
      performedByName: actor.name,
      targetResource: 'summon',
      targetId: updated.id,
      details: {
        status: normalizedStatus,
        responseTimeSeconds: updated.responseTimeSeconds,
        requesterId: updated.requesterId
      }
    });

    return updated;
  }

  async resendSummon(summonId, actor) {
    const updated = await dbService.withCollectionLock(COLLECTION, async () => {
      const all = (await dbService._readFileRaw(COLLECTION)) || [];
      const idx = all.findIndex((s) => String(s.id) === String(summonId));
      if (idx === -1) {
        const err = new Error('Summon request not found.');
        err.statusCode = 404;
        throw err;
      }
      const current = all[idx];
      if (String(current.requesterId) !== String(actor.id) && actor.role !== 'admin') {
        const err = new Error('Only the requesting manager or an administrator can resend this summon.');
        err.statusCode = 403;
        throw err;
      }

      const now = new Date();
      const nowIso = now.toISOString();
      const isOnline = realtimeService.isUserOnline(current.recipientId);
      const escMinutes = current.escalateAfterMinutes || DEFAULT_ESCALATE_MINUTES;

      all[idx] = {
        ...current,
        status: isOnline ? 'delivered' : 'sending',
        deliveredAt: isOnline ? nowIso : current.deliveredAt,
        expiresAt: new Date(now.getTime() + escMinutes * 60 * 1000).toISOString(),
        escalatedAt: null,
        resendCount: (current.resendCount || 0) + 1,
        lastResentAt: nowIso,
        updatedAt: nowIso,
        history: [
          ...(current.history || []),
          {
            status: 'resent',
            timestamp: nowIso,
            actorId: String(actor.id),
            note: `Summon resent (#${(current.resendCount || 0) + 1})`
          }
        ]
      };
      await dbService._writeFileRaw(COLLECTION, all);
      return all[idx];
    });

    realtimeService.emitToUser(updated.recipientId, 'summon:incoming', updated);
    realtimeService.emitToUser(updated.requesterId, 'summon:status_update', updated);

    await notificationService.createNotification(updated.recipientId, {
      type: 'summon',
      category: 'summon',
      priority: 'critical',
      title: `REMINDER: Summon from ${updated.requesterName}`,
      message: updated.message,
      requiresAcknowledgement: true,
      actionUrl: '/dashboard',
      sender: { id: String(actor.id), name: actor.name, role: actor.role },
      metadata: { summonId: updated.id, resent: true }
    });

    await auditService.log({
      action: 'SUMMON_RESENT',
      performedBy: actor.id,
      performedByName: actor.name,
      targetResource: 'summon',
      targetId: updated.id,
      details: { recipientId: updated.recipientId, resendCount: updated.resendCount }
    });

    return updated;
  }

  async processEscalations(now = new Date()) {
    const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
    const nowIso = new Date(nowMs).toISOString();
    const escalated = [];

    await dbService.withCollectionLock(COLLECTION, async () => {
      const all = (await dbService._readFileRaw(COLLECTION)) || [];
      let changed = false;

      for (let i = 0; i < all.length; i += 1) {
        const s = all[i];
        if (!['sending', 'delivered', 'seen'].includes(s.status)) continue;
        const expMs = s.expiresAt ? new Date(s.expiresAt).getTime() : 0;
        if (!expMs || nowMs < expMs) continue;

        if (!s.escalatedAt) {
          all[i] = {
            ...s,
            escalatedAt: nowIso,
            updatedAt: nowIso,
            history: [
              ...(s.history || []),
              {
                status: 'escalated',
                timestamp: nowIso,
                actorId: 'system',
                note: 'Unacknowledged within escalation window'
              }
            ]
          };
          changed = true;
          escalated.push(all[i]);
        } else if (nowMs >= expMs + (s.escalateAfterMinutes || DEFAULT_ESCALATE_MINUTES) * 60 * 1000) {
          all[i] = {
            ...s,
            status: 'expired',
            updatedAt: nowIso,
            history: [
              ...(s.history || []),
              {
                status: 'expired',
                timestamp: nowIso,
                actorId: 'system',
                note: 'Summon expired without response'
              }
            ]
          };
          changed = true;
          realtimeService.emitToUser(s.requesterId, 'summon:status_update', all[i]);
        }
      }

      if (changed) {
        await dbService._writeFileRaw(COLLECTION, all);
      }
    });

    for (const s of escalated) {
      realtimeService.emitToUser(s.requesterId, 'summon:escalated', s);
      realtimeService.emitToUser(s.requesterId, 'summon:status_update', s);
      await notificationService.createNotification(s.requesterId, {
        type: 'warning',
        category: 'summon',
        priority: 'high',
        title: `Unacknowledged Summon: ${s.recipientName}`,
        message: `${s.recipientName} has not acknowledged your summon ("${s.message}") within ${s.escalateAfterMinutes || DEFAULT_ESCALATE_MINUTES} minutes.`,
        requiresAcknowledgement: false,
        actionUrl: '/alerts',
        idempotencyKey: `summon_escalated:${s.id}:${s.resendCount || 0}`,
        metadata: { summonId: s.id, recipientId: s.recipientId, escalated: true }
      });

      await auditService.log({
        action: 'SUMMON_ESCALATED',
        performedBy: 'system',
        performedByName: 'CentralOps Escalation Engine',
        targetResource: 'summon',
        targetId: s.id,
        details: { recipientId: s.recipientId, requesterId: s.requesterId }
      });
    }

    return escalated;
  }

  async updateSummon(summonId, actor, { message, location, priority, requestedArrival } = {}) {
    if (!actor || !['admin', 'manager'].includes(actor.role)) {
      const err = new Error('Unauthorized: only administrators and managers can update summons.');
      err.statusCode = 403;
      throw err;
    }

    const updated = await dbService.withCollectionLock(COLLECTION, async () => {
      const all = (await dbService._readFileRaw(COLLECTION)) || [];
      const idx = all.findIndex((s) => String(s.id) === String(summonId));
      if (idx === -1) {
        const err = new Error('Summon request not found.');
        err.statusCode = 404;
        throw err;
      }
      const current = all[idx];
      if (String(current.requesterId) !== String(actor.id) && actor.role !== 'admin') {
        const err = new Error('Only the requesting manager or an administrator can update this summon.');
        err.statusCode = 403;
        throw err;
      }
      if (!['sending', 'delivered', 'seen'].includes(current.status)) {
        const err = new Error(`Cannot update a summon that is already "${current.status}".`);
        err.statusCode = 400;
        throw err;
      }

      const nowIso = new Date().toISOString();
      const nextLocation = location !== undefined ? (location ? String(location).trim() : null) : current.location;
      const nextArrival =
        requestedArrival !== undefined
          ? requestedArrival
            ? String(requestedArrival).trim()
            : null
          : current.requestedArrival || null;
      const nextPriority = priority ? notificationService.normalizePriority(priority) : current.priority;
      const nextMessage = message
        ? String(message).trim()
        : nextLocation && nextLocation !== current.location
        ? `Please report to ${nextLocation}${nextArrival ? ` (${nextArrival})` : ' immediately'}.`
        : current.message;

      all[idx] = {
        ...current,
        message: nextMessage,
        location: nextLocation,
        requestedArrival: nextArrival,
        priority: nextPriority,
        updatedAt: nowIso,
        history: [
          ...(current.history || []),
          {
            status: 'updated',
            timestamp: nowIso,
            actorId: String(actor.id),
            note: `Updated${nextLocation ? ` location to ${nextLocation}` : ''}`
          }
        ]
      };
      await dbService._writeFileRaw(COLLECTION, all);
      return all[idx];
    });

    realtimeService.emitToUser(updated.recipientId, 'summon:incoming', updated);
    realtimeService.emitToUser(updated.requesterId, 'summon:status_update', updated);

    const notif = await notificationService.createNotification(updated.recipientId, {
      type: 'summon',
      category: 'summon',
      priority: updated.priority || 'high',
      title: `UPDATED SUMMON — Request from ${updated.requesterName}`,
      message: updated.message,
      requiresAcknowledgement: true,
      actionUrl: '/dashboard',
      sender: { id: String(actor.id), name: actor.name, role: actor.role },
      actions: [
        { label: 'ACKNOWLEDGE', action: 'summon_ack', status: 'acknowledged' },
        { label: "I'M ON MY WAY", action: 'summon_on_my_way', status: 'on_my_way' },
        { label: 'UNAVAILABLE', action: 'summon_unavailable', status: 'unavailable' }
      ],
      metadata: {
        summonId: updated.id,
        requesterId: String(actor.id),
        requesterName: actor.name,
        location: updated.location || null,
        requestedArrival: updated.requestedArrival || null,
        updated: true
      }
    });

    await auditService.log({
      action: 'SUMMON_UPDATED',
      performedBy: actor.id,
      performedByName: actor.name,
      targetResource: 'summon',
      targetId: updated.id,
      details: {
        recipientId: updated.recipientId,
        location: updated.location,
        requestedArrival: updated.requestedArrival,
        message: updated.message,
        priority: updated.priority
      }
    });

    return { ...updated, updateNotificationId: notif?.id || null };
  }

  async cancelSummon(summonId, actor, reason = '') {
    if (!actor || !['admin', 'manager'].includes(actor.role)) {
      const err = new Error('Unauthorized: only administrators and managers can cancel summons.');
      err.statusCode = 403;
      throw err;
    }

    const updated = await dbService.withCollectionLock(COLLECTION, async () => {
      const all = (await dbService._readFileRaw(COLLECTION)) || [];
      const idx = all.findIndex((s) => String(s.id) === String(summonId));
      if (idx === -1) {
        const err = new Error('Summon request not found.');
        err.statusCode = 404;
        throw err;
      }
      const current = all[idx];
      if (String(current.requesterId) !== String(actor.id) && actor.role !== 'admin') {
        const err = new Error('Only the requesting manager or an administrator can cancel this summon.');
        err.statusCode = 403;
        throw err;
      }
      if (current.status === 'cancelled') {
        return current;
      }
      if (['acknowledged', 'on_my_way', 'unavailable', 'expired'].includes(current.status)) {
        const err = new Error(`Cannot cancel a summon that is already "${current.status}".`);
        err.statusCode = 400;
        throw err;
      }

      const nowIso = new Date().toISOString();
      all[idx] = {
        ...current,
        status: 'cancelled',
        cancelledAt: nowIso,
        cancelReason: reason ? String(reason).trim() : null,
        updatedAt: nowIso,
        history: [
          ...(current.history || []),
          {
            status: 'cancelled',
            timestamp: nowIso,
            actorId: String(actor.id),
            note: reason ? String(reason).trim() : 'Summon cancelled by requester'
          }
        ]
      };
      await dbService._writeFileRaw(COLLECTION, all);
      return all[idx];
    });

    if (updated.notificationId) {
      try {
        await notificationService.acknowledgeNotification(
          updated.notificationId,
          updated.recipientId,
          'cancelled'
        );
      } catch (_) {}
    }

    realtimeService.emitToUser(updated.recipientId, 'summon:cancelled', updated);
    realtimeService.emitToUser(updated.recipientId, 'summon:status_update', updated);
    realtimeService.emitToUser(updated.requesterId, 'summon:status_update', updated);

    await auditService.log({
      action: 'SUMMON_CANCELLED',
      performedBy: actor.id,
      performedByName: actor.name,
      targetResource: 'summon',
      targetId: updated.id,
      details: { recipientId: updated.recipientId, reason: updated.cancelReason }
    });

    return updated;
  }

  async getSentSummons(actor) {
    if (!actor || !['admin', 'manager'].includes(actor.role)) {
      const err = new Error('Access denied');
      err.statusCode = 403;
      throw err;
    }
    const all = (await dbService.readFile(COLLECTION)) || [];
    const filtered =
      actor.role === 'admin'
        ? all
        : all.filter((s) => String(s.requesterId) === String(actor.id));
    return filtered.sort((a, b) => new Date(b.sentAt) - new Date(a.sentAt));
  }

  async getReceivedSummons(actor) {
    const all = (await dbService.readFile(COLLECTION)) || [];
    return all
      .filter((s) => String(s.recipientId) === String(actor.id))
      .sort((a, b) => new Date(b.sentAt) - new Date(a.sentAt));
  }
}

module.exports = new SummonService();
