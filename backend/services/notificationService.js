const dbService = require('../utils/dbService');
const { v4: uuidv4 } = require('uuid');
const realtimeService = require('./realtimeService');
const auditService = require('./auditService');

const COLLECTION = 'notifications';
const PREFS_COLLECTION = 'notificationPreferences';

const VALID_PRIORITIES = ['informational', 'normal', 'high', 'critical'];
const VALID_CATEGORIES = [
  'summon',
  'meeting',
  'meeting_reminder',
  'task',
  'reminder',
  'announcement',
  'alert',
  'system',
  'general'
];

function normalizePriority(raw) {
  const val = String(raw || 'normal').trim().toLowerCase();
  if (val === 'low' || val === 'info' || val === 'informational') return 'informational';
  if (val === 'medium' || val === 'normal') return 'normal';
  if (val === 'high') return 'high';
  if (val === 'critical' || val === 'urgent' || val === 'emergency') return 'critical';
  return VALID_PRIORITIES.includes(val) ? val : 'normal';
}

function normalizeCategory(raw) {
  const val = String(raw || 'general').trim().toLowerCase();
  if (val === 'alerts') return 'alert';
  if (val === 'tasks') return 'task';
  if (val === 'meetings') return 'meeting';
  if (val === 'reminders') return 'reminder';
  if (val === 'summons') return 'summon';
  if (val === 'announcements') return 'announcement';
  if (val === 'reports' || val === 'automation') return 'system';
  return VALID_CATEGORIES.includes(val) ? val : 'general';
}

function buildNotification(userId, data = {}) {
  const now = new Date().toISOString();
  const priority = normalizePriority(data.priority);
  const category = normalizeCategory(data.category);
  const requiresAcknowledgement =
    typeof data.requiresAcknowledgement === 'boolean'
      ? data.requiresAcknowledgement
      : priority === 'critical' || category === 'summon';

  return {
    id: data.id || uuidv4(),
    userId: String(userId),
    type: data.type || (priority === 'critical' ? 'error' : priority === 'high' ? 'warning' : 'info'),
    title: data.title || 'CentralOps Notification',
    message: data.message || '',
    category,
    priority,
    actionUrl: data.actionUrl || data.metadata?.actionUrl || null,
    actions: Array.isArray(data.actions) ? data.actions : [],
    sender: data.sender || null,
    scope: data.scope || 'individual',
    department: data.department || null,
    groupKey:
      data.groupKey ||
      (data.metadata?.taskId
        ? `task:${data.metadata.taskId}`
        : data.metadata?.meetingId
        ? `meeting:${data.metadata.meetingId}`
        : data.metadata?.summonId
        ? `summon:${data.metadata.summonId}`
        : null),
    idempotencyKey: data.idempotencyKey ? `${String(userId)}:${String(data.idempotencyKey)}` : null,
    metadata: data.metadata && typeof data.metadata === 'object' ? data.metadata : {},
    read: false,
    readAt: null,
    archived: false,
    archivedAt: null,
    deliveryStatus: 'created',
    deliveredAt: null,
    deliveredSessionId: null,
    seenAt: null,
    requiresAcknowledgement,
    acknowledged: false,
    acknowledgedAt: null,
    ackResponse: null,
    retryCount: 0,
    lastError: null,
    createdAt: now,
    updatedAt: now
  };
}

function dispatchRealtimeAndPush(notification) {
  if (!notification || !notification.userId) return;
  try {
    realtimeService.emitToUser(notification.userId, 'notification:new', notification);
  } catch (err) {
    console.error('[NotificationService] Realtime emit error:', err.message);
  }

  // Trigger Web Push asynchronously (best effort, never blocks creation)
  setImmediate(async () => {
    try {
      const webPushService = require('./webPushService');
      await webPushService.sendNotificationPush(notification.userId, notification);
    } catch (_) {
      // webPushService optional or no subscriptions
    }
  });
}

const createNotification = async (userId, data = {}) => {
  if (!userId) return null;
  const uid = String(userId);
  const scopedKey = data.idempotencyKey ? `${uid}:${String(data.idempotencyKey)}` : null;

  const result = await dbService.withCollectionLock(COLLECTION, async () => {
    const notifications = (await dbService._readFileRaw(COLLECTION)) || [];
    if (scopedKey) {
      const existing = notifications.find((n) => n.idempotencyKey === scopedKey);
      if (existing) {
        return { notification: existing, deduplicated: true };
      }
    }
    const notification = buildNotification(uid, data);
    notifications.push(notification);
    await dbService._writeFileRaw(COLLECTION, notifications);
    return { notification, deduplicated: false };
  });

  if (!result.deduplicated) {
    dispatchRealtimeAndPush(result.notification);
  }
  return result.notification;
};

const createNotificationsForUsers = async (userIds, data = {}) => {
  const uniqueIds = [...new Set((userIds || []).filter(Boolean).map(String))];
  if (uniqueIds.length === 0) return [];

  const created = await dbService.withCollectionLock(COLLECTION, async () => {
    const notifications = (await dbService._readFileRaw(COLLECTION)) || [];
    const newlyCreated = [];

    for (const uid of uniqueIds) {
      const scopedKey = data.idempotencyKey ? `${uid}:${String(data.idempotencyKey)}` : null;
      if (scopedKey && notifications.some((n) => n.idempotencyKey === scopedKey)) {
        continue;
      }
      const notif = buildNotification(uid, data);
      notifications.push(notif);
      newlyCreated.push(notif);
    }

    if (newlyCreated.length > 0) {
      await dbService._writeFileRaw(COLLECTION, notifications);
    }
    return newlyCreated;
  });

  for (const notif of created) {
    dispatchRealtimeAndPush(notif);
  }
  return created;
};

const getNotifications = async (userId, filters = {}) => {
  const notifications = (await dbService.readFile(COLLECTION)) || [];
  let list = notifications.filter((n) => String(n.userId) === String(userId));

  if (!filters.includeArchived) {
    list = list.filter((n) => !n.archived);
  }
  if (filters.category && filters.category !== 'all') {
    const cat = normalizeCategory(filters.category);
    list = list.filter((n) => normalizeCategory(n.category) === cat);
  }
  if (filters.priority && filters.priority !== 'all') {
    const prio = normalizePriority(filters.priority);
    list = list.filter((n) => normalizePriority(n.priority) === prio);
  }
  if (filters.unreadOnly) {
    list = list.filter((n) => !n.read);
  }
  if (filters.search) {
    const q = String(filters.search).trim().toLowerCase();
    list = list.filter(
      (n) =>
        String(n.title || '').toLowerCase().includes(q) ||
        String(n.message || '').toLowerCase().includes(q) ||
        String(n.sender?.name || '').toLowerCase().includes(q)
    );
  }

  return list.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
};

const getUnreadCount = async (userId) => {
  const notifications = (await dbService.readFile(COLLECTION)) || [];
  return notifications.filter(
    (n) => String(n.userId) === String(userId) && !n.read && !n.archived
  ).length;
};

const getPendingForRecovery = async (userId) => {
  const notifications = (await dbService.readFile(COLLECTION)) || [];
  const uid = String(userId);
  return notifications
    .filter(
      (n) =>
        String(n.userId) === uid &&
        !n.archived &&
        (n.deliveryStatus === 'created' ||
          (n.requiresAcknowledgement && !n.acknowledged) ||
          (!n.read && (n.priority === 'critical' || n.priority === 'high')))
    )
    .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
};

const getMissedSince = async (userId, sinceIso) => {
  const notifications = (await dbService.readFile(COLLECTION)) || [];
  const uid = String(userId);
  const sinceMs = sinceIso ? new Date(sinceIso).getTime() : 0;
  return notifications
    .filter((n) => {
      if (String(n.userId) !== uid || n.archived) return false;
      if (!sinceMs) return !n.read || n.deliveryStatus === 'created';
      return new Date(n.createdAt).getTime() > sinceMs;
    })
    .sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt));
};

const markDelivered = async (id, userId, sessionId = null) => {
  return dbService.withCollectionLock(COLLECTION, async () => {
    const notifications = (await dbService._readFileRaw(COLLECTION)) || [];
    const idx = notifications.findIndex(
      (n) => String(n.id) === String(id) && String(n.userId) === String(userId)
    );
    if (idx === -1) return null;
    if (notifications[idx].deliveryStatus === 'created') {
      const now = new Date().toISOString();
      notifications[idx] = {
        ...notifications[idx],
        deliveryStatus: 'delivered',
        deliveredAt: now,
        deliveredSessionId: sessionId || notifications[idx].deliveredSessionId,
        updatedAt: now
      };
      await dbService._writeFileRaw(COLLECTION, notifications);
    }
    return notifications[idx];
  });
};

const markSeen = async (id, userId) => {
  return dbService.withCollectionLock(COLLECTION, async () => {
    const notifications = (await dbService._readFileRaw(COLLECTION)) || [];
    const idx = notifications.findIndex(
      (n) => String(n.id) === String(id) && String(n.userId) === String(userId)
    );
    if (idx === -1) return null;
    const now = new Date().toISOString();
    const current = notifications[idx];
    notifications[idx] = {
      ...current,
      deliveryStatus: current.acknowledged ? 'acknowledged' : 'seen',
      deliveredAt: current.deliveredAt || now,
      seenAt: current.seenAt || now,
      updatedAt: now
    };
    await dbService._writeFileRaw(COLLECTION, notifications);
    return notifications[idx];
  });
};

const acknowledgeNotification = async (id, userId, response = null) => {
  const updated = await dbService.withCollectionLock(COLLECTION, async () => {
    const notifications = (await dbService._readFileRaw(COLLECTION)) || [];
    const idx = notifications.findIndex(
      (n) => String(n.id) === String(id) && String(n.userId) === String(userId)
    );
    if (idx === -1) {
      const err = new Error('Notification not found');
      err.statusCode = 404;
      throw err;
    }
    const now = new Date().toISOString();
    const current = notifications[idx];
    notifications[idx] = {
      ...current,
      read: true,
      readAt: current.readAt || now,
      deliveryStatus: 'acknowledged',
      deliveredAt: current.deliveredAt || now,
      seenAt: current.seenAt || now,
      acknowledged: true,
      acknowledgedAt: now,
      ackResponse: response || current.ackResponse || 'acknowledged',
      updatedAt: now
    };
    await dbService._writeFileRaw(COLLECTION, notifications);
    return notifications[idx];
  });

  realtimeService.emitToUser(userId, 'notification:updated', updated);
  return updated;
};

const markAsRead = async (id, userId) => {
  const updated = await dbService.withCollectionLock(COLLECTION, async () => {
    const notifications = (await dbService._readFileRaw(COLLECTION)) || [];
    const index = notifications.findIndex(
      (n) => String(n.id) === String(id) && String(n.userId) === String(userId)
    );

    if (index === -1) {
      const error = new Error('Notification not found');
      error.statusCode = 404;
      throw error;
    }

    const now = new Date().toISOString();
    notifications[index] = {
      ...notifications[index],
      read: true,
      readAt: notifications[index].readAt || now,
      seenAt: notifications[index].seenAt || now,
      deliveryStatus:
        notifications[index].deliveryStatus === 'created' ||
        notifications[index].deliveryStatus === 'delivered'
          ? 'seen'
          : notifications[index].deliveryStatus,
      updatedAt: now
    };
    await dbService._writeFileRaw(COLLECTION, notifications);
    return notifications[index];
  });

  realtimeService.emitToUser(userId, 'notification:updated', updated);
  return updated;
};

const markAllAsRead = async (userId) => {
  await dbService.withCollectionLock(COLLECTION, async () => {
    const notifications = (await dbService._readFileRaw(COLLECTION)) || [];
    const now = new Date().toISOString();
    const updated = notifications.map((n) =>
      String(n.userId) === String(userId) && !n.read
        ? {
            ...n,
            read: true,
            readAt: now,
            seenAt: n.seenAt || now,
            deliveryStatus:
              n.deliveryStatus === 'created' || n.deliveryStatus === 'delivered'
                ? 'seen'
                : n.deliveryStatus,
            updatedAt: now
          }
        : n
    );
    await dbService._writeFileRaw(COLLECTION, updated);
  });
  realtimeService.emitToUser(userId, 'notification:all_read', { userId: String(userId) });
};

const archiveNotification = async (id, userId) => {
  const updated = await dbService.withCollectionLock(COLLECTION, async () => {
    const notifications = (await dbService._readFileRaw(COLLECTION)) || [];
    const index = notifications.findIndex(
      (n) => String(n.id) === String(id) && String(n.userId) === String(userId)
    );
    if (index === -1) {
      const error = new Error('Notification not found');
      error.statusCode = 404;
      throw error;
    }
    const now = new Date().toISOString();
    notifications[index] = {
      ...notifications[index],
      archived: true,
      archivedAt: now,
      read: true,
      readAt: notifications[index].readAt || now,
      updatedAt: now
    };
    await dbService._writeFileRaw(COLLECTION, notifications);
    return notifications[index];
  });
  realtimeService.emitToUser(userId, 'notification:archived', { id: String(id) });
  return updated;
};

const deleteNotification = async (id, userId) => {
  await dbService.withCollectionLock(COLLECTION, async () => {
    const notifications = (await dbService._readFileRaw(COLLECTION)) || [];
    const filtered = notifications.filter(
      (n) => !(String(n.id) === String(id) && String(n.userId) === String(userId))
    );
    await dbService._writeFileRaw(COLLECTION, filtered);
  });
  realtimeService.emitToUser(userId, 'notification:deleted', { id: String(id) });
};

const clearHistory = async (userId, { onlyRead = true } = {}) => {
  const removedIds = [];
  await dbService.withCollectionLock(COLLECTION, async () => {
    const notifications = (await dbService._readFileRaw(COLLECTION)) || [];
    const uid = String(userId);
    const kept = notifications.filter((n) => {
      if (String(n.userId) !== uid) return true;
      // Never clear unacknowledged mandatory/critical items
      if (n.requiresAcknowledgement && !n.acknowledged) return true;
      if (onlyRead && !n.read) return true;
      removedIds.push(n.id);
      return false;
    });
    await dbService._writeFileRaw(COLLECTION, kept);
  });
  realtimeService.emitToUser(userId, 'notification:cleared', { removedIds, onlyRead });
  return { clearedCount: removedIds.length };
};

const DEFAULT_PREFERENCES = {
  soundEnabled: true,
  desktopPushEnabled: true,
  toastEnabled: true,
  emailDigestEnabled: false,
  popupCategories: ['summon', 'alert', 'meeting_reminder', 'meeting'],
  quietHours: {
    enabled: false,
    start: '22:00',
    end: '08:00'
  },
  groupRelated: true,
  popupDurationMs: 5500,
  soundProfiles: {
    critical: 'urgent_siren',
    summon: 'attention_chime',
    meeting: 'calendar_bell',
    task: 'soft_ping',
    normal: 'soft_ping'
  },
  mutedCategories: []
};

const MANDATORY_CATEGORIES = ['summon', 'alert'];

const getPreferences = async (userId) => {
  const all = (await dbService.readFile(PREFS_COLLECTION)) || [];
  const found = all.find((p) => String(p.userId) === String(userId));
  return {
    userId: String(userId),
    ...DEFAULT_PREFERENCES,
    ...(found || {}),
    soundProfiles: {
      ...DEFAULT_PREFERENCES.soundProfiles,
      ...(found?.soundProfiles || {})
    }
  };
};

const updatePreferences = async (userId, patch = {}) => {
  return dbService.withCollectionLock(PREFS_COLLECTION, async () => {
    const all = (await dbService._readFileRaw(PREFS_COLLECTION)) || [];
    const idx = all.findIndex((p) => String(p.userId) === String(userId));
    const current = idx >= 0 ? all[idx] : { userId: String(userId), ...DEFAULT_PREFERENCES };

    const muted = Array.isArray(patch.mutedCategories)
      ? patch.mutedCategories
          .map(normalizeCategory)
          .filter((cat) => !MANDATORY_CATEGORIES.includes(cat))
      : current.mutedCategories || [];

    const next = {
      ...current,
      ...(typeof patch.soundEnabled === 'boolean' ? { soundEnabled: patch.soundEnabled } : {}),
      ...(typeof patch.desktopPushEnabled === 'boolean'
        ? { desktopPushEnabled: patch.desktopPushEnabled }
        : {}),
      ...(typeof patch.toastEnabled === 'boolean' ? { toastEnabled: patch.toastEnabled } : {}),
      ...(typeof patch.emailDigestEnabled === 'boolean'
        ? { emailDigestEnabled: patch.emailDigestEnabled }
        : {}),
      ...(Array.isArray(patch.popupCategories)
        ? {
            popupCategories: [
              ...new Set([
                ...MANDATORY_CATEGORIES,
                ...patch.popupCategories.map(normalizeCategory)
              ])
            ]
          }
        : {}),
      ...(patch.quietHours && typeof patch.quietHours === 'object'
        ? {
            quietHours: {
              enabled: Boolean(patch.quietHours.enabled),
              start: String(patch.quietHours.start || '22:00').slice(0, 5),
              end: String(patch.quietHours.end || '08:00').slice(0, 5)
            }
          }
        : {}),
      ...(typeof patch.groupRelated === 'boolean' ? { groupRelated: patch.groupRelated } : {}),
      ...(Number.isFinite(Number(patch.popupDurationMs))
        ? { popupDurationMs: Math.min(12000, Math.max(3000, Number(patch.popupDurationMs))) }
        : {}),
      soundProfiles: {
        ...DEFAULT_PREFERENCES.soundProfiles,
        ...(current.soundProfiles || {}),
        ...(patch.soundProfiles && typeof patch.soundProfiles === 'object' ? patch.soundProfiles : {})
      },
      mutedCategories: [...new Set(muted)],
      updatedAt: new Date().toISOString()
    };

    if (idx >= 0) all[idx] = next;
    else all.push(next);

    await dbService._writeFileRaw(PREFS_COLLECTION, all);
    return next;
  });
};

/**
 * Admin/Manager targeted notification dispatch with RBAC scope validation & audit trail.
 */
const sendTargetedNotification = async ({
  actor,
  targetType = 'individual', // 'individual' | 'department' | 'organization' | 'role'
  targetIds = [],
  department = null,
  role = null,
  title,
  message,
  category = 'announcement',
  priority = 'normal',
  actionUrl = null,
  actions = [],
  requiresAcknowledgement = null,
  metadata = {}
}) => {
  if (!actor || !['admin', 'manager'].includes(actor.role)) {
    const err = new Error('Only administrators and managers can dispatch targeted notifications.');
    err.statusCode = 403;
    throw err;
  }
  if (!title || !message) {
    const err = new Error('Notification title and message are required.');
    err.statusCode = 400;
    throw err;
  }

  const employees = (await dbService.findAll('employees')) || [];
  const users = (await dbService.findAll('users')) || [];
  const activeUserIds = new Set(users.filter((u) => u.isActive !== false).map((u) => String(u.id)));

  let recipientIds = [];
  if (targetType === 'organization') {
    if (actor.role !== 'admin') {
      const err = new Error('Only administrators can send organization-wide notifications.');
      err.statusCode = 403;
      throw err;
    }
    recipientIds = Array.from(activeUserIds);
  } else if (targetType === 'department') {
    if (!department) {
      const err = new Error('Department name is required for department notifications.');
      err.statusCode = 400;
      throw err;
    }
    const deptLower = String(department).trim().toLowerCase();
    const deptMatches = employees.filter(
      (e) => String(e.department || '').trim().toLowerCase() === deptLower && activeUserIds.has(String(e.userId))
    );
    if (actor.role === 'manager') {
      const ScopedContextService = require('./ai/scopedContextService');
      const scoped = await ScopedContextService.loadScopedWorkspaceData(actor);
      const allowedSet = new Set((scoped.employees || []).map((e) => String(e.userId)));
      recipientIds = deptMatches
        .filter((e) => allowedSet.has(String(e.userId)))
        .map((e) => String(e.userId));
      if (recipientIds.length === 0) {
        const err = new Error(`You are not authorized to notify the ${department} department.`);
        err.statusCode = 403;
        throw err;
      }
    } else {
      recipientIds = deptMatches.map((e) => String(e.userId));
    }
  } else if (targetType === 'role') {
    if (actor.role !== 'admin') {
      const err = new Error('Only administrators can target notifications by system role.');
      err.statusCode = 403;
      throw err;
    }
    recipientIds = users
      .filter((u) => u.isActive !== false && String(u.role) === String(role))
      .map((u) => String(u.id));
  } else {
    // individual
    const requestedIds = [...new Set((targetIds || []).map(String).filter(Boolean))];
    if (requestedIds.length === 0) {
      const err = new Error('At least one recipient userId is required.');
      err.statusCode = 400;
      throw err;
    }
    if (actor.role === 'manager') {
      const ScopedContextService = require('./ai/scopedContextService');
      const scoped = await ScopedContextService.loadScopedWorkspaceData(actor);
      const allowedSet = new Set((scoped.employees || []).map((e) => String(e.userId)));
      const unauthorized = requestedIds.filter((uid) => !allowedSet.has(uid) && uid !== String(actor.id));
      if (unauthorized.length > 0) {
        const err = new Error('Managers can only notify employees within their authorized scope.');
        err.statusCode = 403;
        throw err;
      }
    }
    recipientIds = requestedIds.filter((uid) => activeUserIds.has(uid));
  }

  if (recipientIds.length === 0) {
    const err = new Error('No active recipients matched the target criteria.');
    err.statusCode = 404;
    throw err;
  }

  const created = await createNotificationsForUsers(recipientIds, {
    title,
    message,
    category,
    priority,
    actionUrl,
    actions,
    requiresAcknowledgement,
    scope: targetType,
    department,
    sender: { id: String(actor.id), name: actor.name, role: actor.role },
    metadata: { ...metadata, targetType, department, role }
  });

  await auditService.log({
    action: 'NOTIFICATION_DISPATCHED',
    performedBy: actor.id,
    performedByName: actor.name,
    targetResource: 'notification',
    targetId: created[0]?.id || 'batch',
    details: {
      targetType,
      department,
      role,
      recipientCount: created.length,
      recipientIds,
      category: normalizeCategory(category),
      priority: normalizePriority(priority),
      title
    }
  });

  return { sentCount: created.length, notifications: created };
};

const getDeliveryStats = async (actor) => {
  if (!actor || !['admin', 'manager'].includes(actor.role)) {
    const err = new Error('Access denied');
    err.statusCode = 403;
    throw err;
  }
  const notifications = (await dbService.readFile(COLLECTION)) || [];
  let scoped = notifications;
  if (actor.role === 'manager') {
    const ScopedContextService = require('./ai/scopedContextService');
    const data = await ScopedContextService.loadScopedWorkspaceData(actor);
    const allowedSet = new Set((data.employees || []).map((e) => String(e.userId)));
    allowedSet.add(String(actor.id));
    scoped = notifications.filter(
      (n) => allowedSet.has(String(n.userId)) || String(n.sender?.id) === String(actor.id)
    );
  }

  const total = scoped.length;
  const byStatus = { created: 0, delivered: 0, seen: 0, acknowledged: 0, failed: 0 };
  const byPriority = { informational: 0, normal: 0, high: 0, critical: 0 };
  const failedDeliveries = [];

  for (const n of scoped) {
    const st = n.deliveryStatus || 'created';
    if (byStatus[st] !== undefined) byStatus[st] += 1;
    const pr = normalizePriority(n.priority);
    byPriority[pr] += 1;
    if (st === 'failed') {
      failedDeliveries.push(n);
    }
  }

  return {
    total,
    unread: scoped.filter((n) => !n.read).length,
    acknowledgedCount: scoped.filter((n) => n.acknowledged).length,
    requiresAckPending: scoped.filter((n) => n.requiresAcknowledgement && !n.acknowledged).length,
    byStatus,
    byPriority,
    onlineUsersCount: realtimeService.getOnlineUserIds().length,
    failedDeliveries: failedDeliveries.slice(0, 50)
  };
};

const getNotificationAuditTrail = async (actor) => {
  if (!actor || !['admin', 'manager'].includes(actor.role)) {
    const err = new Error('Access denied');
    err.statusCode = 403;
    throw err;
  }
  const logs = (await dbService.readFile('auditLogs')) || [];
  const relevant = logs.filter((l) =>
    [
      'NOTIFICATION_DISPATCHED',
      'SUMMON_CREATED',
      'SUMMON_RESENT',
      'SUMMON_RESPONDED',
      'SUMMON_ESCALATED',
      'REMINDER_CREATED'
    ].includes(l.action)
  );
  if (actor.role === 'manager') {
    return relevant
      .filter((l) => String(l.performedBy) === String(actor.id))
      .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))
      .slice(0, 100);
  }
  return relevant
    .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))
    .slice(0, 150);
};

module.exports = {
  normalizePriority,
  normalizeCategory,
  createNotification,
  createNotificationsForUsers,
  getNotifications,
  getUnreadCount,
  getPendingForRecovery,
  getMissedSince,
  markDelivered,
  markSeen,
  acknowledgeNotification,
  markAsRead,
  markAllAsRead,
  archiveNotification,
  deleteNotification,
  clearHistory,
  getPreferences,
  updatePreferences,
  sendTargetedNotification,
  getDeliveryStats,
  getNotificationAuditTrail
};
