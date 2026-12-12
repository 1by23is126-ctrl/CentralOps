const { v4: uuidv4 } = require('uuid');
const { automationStore } = require('./automationStore');

/**
 * Lightweight persistent outbox for important CentralOps domain events (incidents & tasks).
 * Intentionally avoids importing incidentService / taskService so domain services can emit
 * durable outbox events cleanly without circular dependencies.
 */
class AutomationOutbox {
  constructor() {
    this._onEnqueuedListener = null;
  }

  /**
   * Optional non-blocking listener registered by automationEngine at runtime.
   */
  setOnEnqueuedListener(fn) {
    this._onEnqueuedListener = typeof fn === 'function' ? fn : null;
  }

  async enqueueEvent(eventType, payload = {}, { eventKey = null, nowMs = Date.now() } = {}) {
    const nowIso = new Date(nowMs).toISOString();
    const record = {
      id: uuidv4(),
      eventType: String(eventType),
      eventKey: eventKey || `${eventType}:${payload?.entityId || payload?.incidentId || payload?.taskId || uuidv4()}:${uuidv4()}`,
      payload,
      status: 'pending',
      attempts: 0,
      lockOwner: null,
      lockExpiresAt: null,
      recoveredAfterRestart: false,
      lastError: null,
      createdAt: nowIso,
      processedAt: null
    };

    const saved = await automationStore.appendOutboxEvent(record);

    if (this._onEnqueuedListener && saved.status === 'pending') {
      setImmediate(() => {
        Promise.resolve(this._onEnqueuedListener(saved)).catch(() => {});
      });
    }

    return saved;
  }
}

module.exports = new AutomationOutbox();
