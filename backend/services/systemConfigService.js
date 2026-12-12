const dbService = require('../utils/dbService');
const auditService = require('./auditService');

const COLLECTION = 'systemConfig';
const GLOBAL_ID = 'global';

const DEFAULT_CONFIG = {
  id: GLOBAL_ID,
  aiEnabled: true,
  automationEnabled: true,
  killSwitchReason: null,
  updatedBy: null,
  updatedByName: null,
  updatedAt: null
};

class SystemConfigService {
  async getConfig() {
    const records = await dbService.findAll(COLLECTION);
    const existing = Array.isArray(records)
      ? records.find((r) => String(r.id) === GLOBAL_ID) || records[0]
      : null;

    if (!existing) {
      return { ...DEFAULT_CONFIG };
    }

    return {
      ...DEFAULT_CONFIG,
      ...existing,
      aiEnabled: existing.aiEnabled !== false,
      automationEnabled: existing.automationEnabled !== false
    };
  }

  async setKillSwitch({ aiEnabled, automationEnabled, reason = null }, actingUser) {
    if (!actingUser || actingUser.role !== 'admin') {
      const err = new Error('Only administrators can modify the AI and automation kill switch.');
      err.statusCode = 403;
      throw err;
    }

    const current = await this.getConfig();
    const nextPatch = {
      id: GLOBAL_ID,
      aiEnabled: aiEnabled !== undefined ? Boolean(aiEnabled) : current.aiEnabled,
      automationEnabled:
        automationEnabled !== undefined ? Boolean(automationEnabled) : current.automationEnabled,
      killSwitchReason:
        reason !== undefined ? (reason ? String(reason).trim().slice(0, 300) : null) : current.killSwitchReason,
      updatedBy: String(actingUser.id),
      updatedByName: actingUser.name || 'Admin',
      updatedAt: new Date().toISOString()
    };

    const existing = await dbService.findById(COLLECTION, GLOBAL_ID);
    const saved = existing
      ? await dbService.update(COLLECTION, GLOBAL_ID, nextPatch)
      : await dbService.create(COLLECTION, nextPatch);

    await auditService.log({
      action: 'SYSTEM_KILL_SWITCH_UPDATED',
      performedBy: actingUser.id,
      performedByName: actingUser.name,
      targetResource: 'system_config',
      targetId: GLOBAL_ID,
      details: {
        aiEnabled: saved.aiEnabled,
        automationEnabled: saved.automationEnabled,
        reason: saved.killSwitchReason
      }
    });

    return saved;
  }

  async assertAIEnabled() {
    const cfg = await this.getConfig();
    if (!cfg.aiEnabled) {
      const err = new Error(
        cfg.killSwitchReason
          ? `CentralOps AI Command Center is temporarily disabled by an administrator: ${cfg.killSwitchReason}`
          : 'CentralOps AI Command Center is currently disabled by an administrator kill switch.'
      );
      err.statusCode = 503;
      err.code = 'AI_DISABLED_BY_ADMIN';
      throw err;
    }
    return cfg;
  }

  async assertAutomationEnabled() {
    const cfg = await this.getConfig();
    if (!cfg.automationEnabled) {
      const err = new Error('Proactive automation is currently paused by an administrator kill switch.');
      err.statusCode = 503;
      err.code = 'AUTOMATION_DISABLED_BY_ADMIN';
      throw err;
    }
    return cfg;
  }
}

module.exports = new SystemConfigService();
