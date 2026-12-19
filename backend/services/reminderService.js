const { v4: uuidv4 } = require('uuid');
const dbService = require('../utils/dbService');
const notificationService = require('./notificationService');
const auditService = require('./auditService');

const COLLECTION = 'reminders';

class ReminderService {
  async createReminder({
    actor,
    title,
    message,
    category = 'reminder',
    priority = 'normal',
    recipientIds = [],
    triggerAt,
    recurrence = null, // null | 'daily' | 'weekly' | { intervalMinutes: number }
    conditionType = null, // null | 'task_unacknowledged' | 'incident_unresolved' | 'task_stale'
    entityType = null, // 'task' | 'meeting' | 'incident' | 'announcement'
    entityId = null,
    maxRetries = 3,
    metadata = {}
  }) {
    if (!title && !message) {
      const err = new Error('Reminder title or message is required.');
      err.statusCode = 400;
      throw err;
    }

    const now = new Date();
    const triggerDate = triggerAt ? new Date(triggerAt) : new Date(now.getTime() + 15 * 60 * 1000);
    if (Number.isNaN(triggerDate.getTime())) {
      const err = new Error('Invalid triggerAt timestamp for reminder.');
      err.statusCode = 400;
      throw err;
    }

    const targets = [...new Set((recipientIds.length > 0 ? recipientIds : [actor?.id]).filter(Boolean).map(String))];
    const reminder = {
      id: uuidv4(),
      createdBy: actor?.id ? String(actor.id) : 'system',
      createdByName: actor?.name || 'CentralOps AI',
      title: title || 'Operational Reminder',
      message: message || title,
      category: notificationService.normalizeCategory(category),
      priority: notificationService.normalizePriority(priority),
      recipientIds: targets,
      triggerAt: triggerDate.toISOString(),
      nextRunAt: triggerDate.toISOString(),
      recurrence,
      conditionType,
      entityType,
      entityId: entityId ? String(entityId) : null,
      status: 'scheduled',
      runCount: 0,
      retryCount: 0,
      maxRetries: Math.max(1, Number(maxRetries) || 3),
      lastRunAt: null,
      lastError: null,
      metadata,
      createdAt: now.toISOString(),
      updatedAt: now.toISOString()
    };

    await dbService.withCollectionLock(COLLECTION, async () => {
      const all = (await dbService._readFileRaw(COLLECTION)) || [];
      all.push(reminder);
      await dbService._writeFileRaw(COLLECTION, all);
    });

    if (actor?.id) {
      await auditService.log({
        action: 'REMINDER_CREATED',
        performedBy: actor.id,
        performedByName: actor.name,
        targetResource: 'reminder',
        targetId: reminder.id,
        details: { title: reminder.title, triggerAt: reminder.nextRunAt, conditionType, entityType, entityId }
      });
    }

    return reminder;
  }

  async getReminders(actor) {
    const all = (await dbService.readFile(COLLECTION)) || [];
    const uid = String(actor.id);
    if (actor.role === 'admin') {
      return all.sort((a, b) => new Date(a.nextRunAt) - new Date(b.nextRunAt));
    }
    return all
      .filter((r) => String(r.createdBy) === uid || (r.recipientIds || []).map(String).includes(uid))
      .sort((a, b) => new Date(a.nextRunAt) - new Date(b.nextRunAt));
  }

  async cancelReminder(id, actor) {
    return dbService.withCollectionLock(COLLECTION, async () => {
      const all = (await dbService._readFileRaw(COLLECTION)) || [];
      const idx = all.findIndex((r) => String(r.id) === String(id));
      if (idx === -1) {
        const err = new Error('Reminder not found');
        err.statusCode = 404;
        throw err;
      }
      if (actor.role !== 'admin' && String(all[idx].createdBy) !== String(actor.id)) {
        const err = new Error('Access denied');
        err.statusCode = 403;
        throw err;
      }
      all[idx] = {
        ...all[idx],
        status: 'cancelled',
        updatedAt: new Date().toISOString()
      };
      await dbService._writeFileRaw(COLLECTION, all);
      return all[idx];
    });
  }

  async _evaluateCondition(reminder) {
    if (!reminder.conditionType) return true;

    if (reminder.conditionType === 'task_unacknowledged' && reminder.entityId) {
      const task = await dbService.findById('tasks', reminder.entityId);
      if (!task) return false;
      // Only fire if task is still pending / unacknowledged
      return task.status === 'pending' && !task.acknowledgedAt;
    }

    if (reminder.conditionType === 'incident_unresolved' && reminder.entityId) {
      const alert = await dbService.findById('alerts', reminder.entityId);
      if (!alert) return false;
      return alert.status !== 'resolved' && !alert.resolvedAt;
    }

    return true;
  }

  _computeNextRun(reminder, nowMs) {
    if (!reminder.recurrence) return null;
    if (reminder.recurrence === 'daily') {
      return new Date(nowMs + 24 * 60 * 60 * 1000).toISOString();
    }
    if (reminder.recurrence === 'weekly') {
      return new Date(nowMs + 7 * 24 * 60 * 60 * 1000).toISOString();
    }
    if (typeof reminder.recurrence === 'object' && Number(reminder.recurrence.intervalMinutes) > 0) {
      return new Date(nowMs + Number(reminder.recurrence.intervalMinutes) * 60 * 1000).toISOString();
    }
    return null;
  }

  async processDueReminders(now = new Date()) {
    const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
    const nowIso = new Date(nowMs).toISOString();
    const dueList = [];

    const all = (await dbService.readFile(COLLECTION)) || [];
    for (const r of all) {
      if (r.status !== 'scheduled' || !r.nextRunAt) continue;
      const runMs = new Date(r.nextRunAt).getTime();
      if (Number.isFinite(runMs) && runMs <= nowMs) {
        dueList.push(r);
      }
    }

    const executed = [];
    for (const rem of dueList) {
      try {
        const shouldFire = await this._evaluateCondition(rem);
        if (shouldFire) {
          const actionUrl =
            rem.entityType === 'task' && rem.entityId
              ? `/tasks?taskId=${rem.entityId}`
              : rem.entityType === 'meeting' && rem.entityId
              ? `/meetings?meetingId=${rem.entityId}`
              : rem.entityType === 'incident'
              ? '/alerts'
              : null;

          await notificationService.createNotificationsForUsers(rem.recipientIds || [], {
            type: 'info',
            category: rem.category || 'reminder',
            priority: rem.priority || 'normal',
            title: rem.title,
            message: rem.message,
            actionUrl,
            idempotencyKey: `reminder:${rem.id}:run:${rem.runCount || 0}`,
            metadata: {
              reminderId: rem.id,
              entityType: rem.entityType,
              entityId: rem.entityId,
              ...(rem.metadata || {})
            }
          });
        }

        const nextRunAt = this._computeNextRun(rem, nowMs);
        await dbService.withCollectionLock(COLLECTION, async () => {
          const rows = (await dbService._readFileRaw(COLLECTION)) || [];
          const idx = rows.findIndex((x) => x.id === rem.id);
          if (idx !== -1) {
            rows[idx] = {
              ...rows[idx],
              runCount: (rows[idx].runCount || 0) + 1,
              lastRunAt: nowIso,
              nextRunAt: nextRunAt || rows[idx].nextRunAt,
              status: nextRunAt ? 'scheduled' : 'completed',
              lastError: null,
              updatedAt: nowIso
            };
            await dbService._writeFileRaw(COLLECTION, rows);
          }
        });
        executed.push({ id: rem.id, fired: shouldFire });
      } catch (err) {
        await dbService.withCollectionLock(COLLECTION, async () => {
          const rows = (await dbService._readFileRaw(COLLECTION)) || [];
          const idx = rows.findIndex((x) => x.id === rem.id);
          if (idx !== -1) {
            const nextRetry = (rows[idx].retryCount || 0) + 1;
            const exhausted = nextRetry >= (rows[idx].maxRetries || 3);
            rows[idx] = {
              ...rows[idx],
              retryCount: nextRetry,
              lastError: err.message,
              status: exhausted ? 'failed' : 'scheduled',
              nextRunAt: exhausted ? rows[idx].nextRunAt : new Date(nowMs + 60000).toISOString(),
              updatedAt: nowIso
            };
            await dbService._writeFileRaw(COLLECTION, rows);
          }
        });
      }
    }

    return { processedAt: nowIso, executedCount: executed.length, executed };
  }

  /**
   * Automatic operational task reminders: upcoming deadlines (<=24h) & overdue tasks.
   */
  async processTaskReminders(now = new Date()) {
    const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
    const dateKey = new Date(nowMs).toISOString().slice(0, 10);
    const tasks = (await dbService.findAll('tasks')) || [];
    let dispatched = 0;

    for (const t of tasks) {
      if (!t.assignedTo || ['completed', 'cancelled'].includes(t.status)) continue;
      if (!t.deadline) continue;
      const deadlineMs = new Date(t.deadline).getTime();
      if (!Number.isFinite(deadlineMs)) continue;

      const hoursLeft = (deadlineMs - nowMs) / (1000 * 60 * 60);
      if (hoursLeft < 0) {
        await notificationService.createNotification(t.assignedTo, {
          type: 'warning',
          category: 'task',
          priority: 'high',
          title: `Task Overdue: ${t.title}`,
          message: `Task "${t.title}" is past its deadline (${new Date(t.deadline).toLocaleDateString()}).`,
          actionUrl: `/tasks?taskId=${t.id}`,
          actions: [{ label: 'VIEW TASK', action: 'navigate', url: `/tasks?taskId=${t.id}` }],
          idempotencyKey: `task_overdue:${t.id}:${dateKey}`,
          metadata: { taskId: String(t.id), overdue: true }
        });
        dispatched += 1;
      } else if (hoursLeft <= 24) {
        await notificationService.createNotification(t.assignedTo, {
          type: 'info',
          category: 'task',
          priority: t.priority === 'critical' || t.priority === 'high' ? 'high' : 'normal',
          title: `Deadline Approaching: ${t.title}`,
          message: `Task "${t.title}" is due within 24 hours (${new Date(t.deadline).toLocaleString()}).`,
          actionUrl: `/tasks?taskId=${t.id}`,
          actions: [{ label: 'VIEW TASK', action: 'navigate', url: `/tasks?taskId=${t.id}` }],
          idempotencyKey: `task_upcoming:${t.id}:${dateKey}`,
          metadata: { taskId: String(t.id), upcoming: true }
        });
        dispatched += 1;
      }
    }

    return { dateKey, dispatched };
  }
}

module.exports = new ReminderService();
