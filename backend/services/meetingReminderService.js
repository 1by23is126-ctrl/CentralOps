const dbService = require('../utils/dbService');
const notificationService = require('./notificationService');
const googleCalendarService = require('./googleCalendarService');
const meetingService = require('./meetingService');

const DEFAULT_REMINDER_MINUTES = [1440, 60, 15, 5];

function formatReminderLabel(minutes) {
  if (minutes <= 0) return 'now';
  if (minutes >= 1440) {
    const days = Math.round(minutes / 1440);
    return `${days} day${days > 1 ? 's' : ''}`;
  }
  if (minutes >= 60) {
    const hours = Math.round(minutes / 60);
    return `${hours} hour${hours > 1 ? 's' : ''}`;
  }
  return `${minutes} minutes`;
}

class MeetingReminderService {
  /**
   * Checks scheduled meetings and dispatches due reminders (24h, 1h, 15m, 5m before start)
   * plus the "YOUR MEETING IS STARTING NOW" alert at start time, without duplicating reminders.
   */
  async processDueReminders(now = new Date()) {
    const meetings = await dbService.findAll('meetings');
    const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
    const sentLog = [];

    for (const m of meetings) {
      if (m.status !== 'scheduled' || !m.date || !m.startTime) continue;

      const startMs = new Date(`${String(m.date).slice(0, 10)}T${m.startTime}:00`).getTime();
      if (!Number.isFinite(startMs)) continue;

      const diffMinutes = (startMs - nowMs) / 60000;
      // Skip meetings that started more than 3 minutes ago
      if (diffMinutes < -3) continue;

      const configured =
        Array.isArray(m.reminders) && m.reminders.length > 0
          ? m.reminders
          : DEFAULT_REMINDER_MINUTES;
      const alreadySent = new Set((m.sentReminders || []).map((r) => Number(r.minutesBefore)));
      const newlySent = [];

      const meetingUrl = `/meetings?meetingId=${m.id}`;
      const hasMeetLink = Boolean(m.meetingLink);
      const locationDisplay = hasMeetLink
        ? `Google Meet: ${m.meetingLink}`
        : m.location
        ? `Location: ${m.location}`
        : 'Check meeting details';

      // 1. Pre-meeting reminders (24h, 1h, 15m, 5m)
      if (diffMinutes > 0) {
        for (const remMin of configured) {
          const minNum = Number(remMin);
          if (!Number.isFinite(minNum) || minNum <= 0 || alreadySent.has(minNum)) continue;

          const windowFloor = Math.max(
            0,
            minNum - Math.min(15, Math.max(2, Math.floor(minNum * 0.25)))
          );
          if (diffMinutes <= minNum && diffMinutes >= windowFloor) {
            const recipients = Array.from(
              new Set([String(m.organizer), ...(m.participants || []).map(String)].filter(Boolean))
            );
            const label = formatReminderLabel(minNum);
            const deliveryResults = [];

            for (const uid of recipients) {
              try {
                const notif = await notificationService.createNotification(uid, {
                  type: 'info',
                  category: 'meeting_reminder',
                  priority: minNum <= 15 ? 'high' : 'normal',
                  title: `Meeting Reminder (${label}): ${m.title}`,
                  message: `"${m.title}" starts in ${label} (${m.date} at ${m.startTime}) · ${locationDisplay}`,
                  actionUrl: meetingUrl,
                  actions: [
                    { label: 'VIEW MEETING', action: 'navigate', url: meetingUrl },
                    ...(hasMeetLink
                      ? [{ label: 'JOIN MEETING', action: 'external_link', url: m.meetingLink }]
                      : [])
                  ],
                  idempotencyKey: `meeting_rem:${m.id}:${minNum}:${m.date}:${m.startTime}`,
                  metadata: {
                    meetingId: String(m.id),
                    minutesBefore: minNum,
                    meetingLink: m.meetingLink || null,
                    location: m.location || null
                  }
                });
                deliveryResults.push({
                  userId: uid,
                  status: 'delivered',
                  notificationId: notif?.id || null
                });
              } catch (err) {
                deliveryResults.push({ userId: uid, status: 'failed', error: err.message });
              }
            }

            newlySent.push({
              minutesBefore: minNum,
              sentAt: new Date(nowMs).toISOString(),
              deliveryCount: deliveryResults.filter((d) => d.status === 'delivered').length,
              deliveryResults
            });
            alreadySent.add(minNum);
          }
        }
      }

      // 2. "YOUR MEETING IS STARTING NOW" (within 1 minute before to 2 minutes after start)
      if (diffMinutes <= 1 && diffMinutes >= -2 && !alreadySent.has(0)) {
        const recipients = Array.from(
          new Set([String(m.organizer), ...(m.participants || []).map(String)].filter(Boolean))
        );
        const deliveryResults = [];
        for (const uid of recipients) {
          try {
            const notif = await notificationService.createNotification(uid, {
              type: 'warning',
              category: 'meeting_reminder',
              priority: 'high',
              title: `YOUR MEETING IS STARTING NOW: ${m.title}`,
              message: `"${m.title}" (${m.startTime}–${m.endTime || ''}) is starting now · ${locationDisplay}`,
              actionUrl: meetingUrl,
              actions: [
                ...(hasMeetLink
                  ? [{ label: 'JOIN MEETING', action: 'external_link', url: m.meetingLink }]
                  : []),
                { label: 'VIEW MEETING', action: 'navigate', url: meetingUrl }
              ],
              idempotencyKey: `meeting_starting_now:${m.id}:${m.date}:${m.startTime}`,
              metadata: {
                meetingId: String(m.id),
                minutesBefore: 0,
                startingNow: true,
                meetingLink: m.meetingLink || null,
                location: m.location || null
              }
            });
            deliveryResults.push({
              userId: uid,
              status: 'delivered',
              notificationId: notif?.id || null
            });
          } catch (err) {
            deliveryResults.push({ userId: uid, status: 'failed', error: err.message });
          }
        }

        newlySent.push({
          minutesBefore: 0,
          sentAt: new Date(nowMs).toISOString(),
          deliveryCount: deliveryResults.filter((d) => d.status === 'delivered').length,
          deliveryResults
        });
        alreadySent.add(0);
      }

      if (newlySent.length > 0) {
        const updatedSent = [...(m.sentReminders || []), ...newlySent];
        await dbService.update('meetings', m.id, { sentReminders: updatedSent });
        sentLog.push({ meetingId: String(m.id), title: m.title, reminders: newlySent });
      }
    }

    return { processedAt: new Date(nowMs).toISOString(), dispatchedCount: sentLog.length, sentLog };
  }

  /**
   * Runs incremental two-way Google Calendar sync across connected users.
   */
  async runPeriodicGoogleSync() {
    const tokens = await googleCalendarService.readAllUserTokens();
    const results = [];
    for (const [userId, rec] of Object.entries(tokens || {})) {
      if (!rec?.refresh_token && !rec?.access_token) continue;
      try {
        const syncRes = await meetingService.syncFromGoogleCalendar(userId);
        results.push({ userId, status: 'ok', syncedCount: syncRes.syncedCount });
      } catch (err) {
        results.push({ userId, status: 'error', error: err.message });
      }
    }
    return results;
  }
}

module.exports = new MeetingReminderService();
