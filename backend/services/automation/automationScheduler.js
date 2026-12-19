const { automationEngine } = require('./automationEngine');
const meetingReminderService = require('../meetingReminderService');
const summonService = require('../summonService');
const reminderService = require('../reminderService');

class AutomationScheduler {
  constructor() {
    this.timerId = null;
    this.isStarted = false;
    this.isTickRunning = false;
    this.pollIntervalMs = Math.max(5000, Number(process.env.AUTOMATION_POLL_INTERVAL_MS) || 30000);
  }

  async tick({ nowMs = Date.now() } = {}) {
    if (this.isTickRunning) {
      return { skipped: true, reason: 'overlapping_tick_prevented' };
    }
    this.isTickRunning = true;
    try {
      const now = new Date(nowMs);
      await meetingReminderService.processDueReminders(now).catch(() => {});
      await summonService.processEscalations(now).catch(() => {});
      await reminderService.processDueReminders(now).catch(() => {});
      await reminderService.processTaskReminders(now).catch(() => {});
      return await automationEngine.runScheduledAndThresholdCycle({ nowMs });
    } finally {
      this.isTickRunning = false;
    }
  }

  async start() {
    if (this.isStarted || process.env.DISABLE_AUTOMATION_SCHEDULER === 'true') {
      return;
    }
    this.isStarted = true;
    try {
      await automationEngine.recoverOnStartup({ nowMs: Date.now() });
    } catch (err) {
      console.error('Automation startup recovery failed:', err.message);
    }

    this.timerId = setInterval(() => {
      this.tick({ nowMs: Date.now() }).catch((err) => {
        console.error('Automation scheduler tick failed:', err.message);
      });
    }, this.pollIntervalMs);
    if (typeof this.timerId.unref === 'function') {
      this.timerId.unref();
    }
  }

  stop() {
    if (this.timerId) {
      clearInterval(this.timerId);
      this.timerId = null;
    }
    this.isStarted = false;
  }
}

module.exports = new AutomationScheduler();
