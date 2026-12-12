const { automationEngine } = require('./automationEngine');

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
