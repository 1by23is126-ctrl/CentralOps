const { automationService } = require('../services/automation/automationService');
const { automationEngine } = require('../services/automation/automationEngine');
const { automationStore } = require('../services/automation/automationStore');
const systemConfigService = require('../services/systemConfigService');

class AutomationController {
  async getMetadata(_req, res, next) {
    try {
      const metadata = automationService.getRegistryMetadata();
      const config = await systemConfigService.getConfig();
      res.status(200).json({ status: 'success', data: { ...metadata, killSwitch: config } });
    } catch (err) {
      next(err);
    }
  }

  async listRules(req, res, next) {
    try {
      if (req.user?.role === 'employee') {
        return res.status(403).json({
          status: 'error',
          message: 'Employees are not authorized to view workspace automation rules.'
        });
      }
      const rules = await automationService.listRulesForUser(req.user);
      res.status(200).json({ status: 'success', data: { rules, count: rules.length } });
    } catch (err) {
      next(err);
    }
  }

  async getRuleById(req, res, next) {
    try {
      const rule = await automationService.getRuleByIdForUser(req.params.id, req.user);
      res.status(200).json({ status: 'success', data: { rule } });
    } catch (err) {
      next(err);
    }
  }

  async createRule(req, res, next) {
    try {
      const rule = await automationService.createRule(req.body || {}, req.user);
      res.status(201).json({ status: 'success', message: 'Automation rule created', data: { rule } });
    } catch (err) {
      next(err);
    }
  }

  async updateRule(req, res, next) {
    try {
      const rule = await automationService.updateRule(req.params.id, req.body || {}, req.user);
      res.status(200).json({ status: 'success', message: 'Automation rule updated', data: { rule } });
    } catch (err) {
      next(err);
    }
  }

  async toggleRule(req, res, next) {
    try {
      const enabled = req.body?.enabled !== undefined ? Boolean(req.body.enabled) : true;
      const rule = await automationService.toggleRule(req.params.id, enabled, req.user);
      res.status(200).json({ status: 'success', message: `Automation rule ${enabled ? 'enabled' : 'disabled'}`, data: { rule } });
    } catch (err) {
      next(err);
    }
  }

  async deleteRule(req, res, next) {
    try {
      const result = await automationService.deleteRule(req.params.id, req.user);
      res.status(200).json({ status: 'success', message: 'Automation rule deleted', data: result });
    } catch (err) {
      next(err);
    }
  }

  async runRuleNow(req, res, next) {
    try {
      const run = await automationEngine.runRuleManually(req.params.id, req.user);
      res.status(200).json({ status: 'success', data: { run } });
    } catch (err) {
      next(err);
    }
  }

  async listRuns(req, res, next) {
    try {
      if (req.user?.role === 'employee') {
        return res.status(403).json({
          status: 'error',
          message: 'Employees are not authorized to inspect workspace automation execution history.'
        });
      }
      const allowedRules = await automationService.listRulesForUser(req.user);
      const allowedRuleIds = new Set(allowedRules.map((r) => String(r.id)));
      const runs = (await automationStore.listRuns({
        ruleId: req.query.ruleId || null,
        status: req.query.status || null
      })).filter((run) => req.user.role === 'admin' || allowedRuleIds.has(String(run.ruleId)));

      res.status(200).json({ status: 'success', data: { runs, count: runs.length } });
    } catch (err) {
      next(err);
    }
  }

  async approveRun(req, res, next) {
    try {
      const run = await automationEngine.decideApproval(req.params.runId, 'approve', req.user, {
        notes: req.body?.notes || ''
      });
      res.status(200).json({ status: 'success', message: 'Automation execution approved', data: { run } });
    } catch (err) {
      next(err);
    }
  }

  async rejectRun(req, res, next) {
    try {
      const run = await automationEngine.decideApproval(req.params.runId, 'reject', req.user, {
        notes: req.body?.notes || ''
      });
      res.status(200).json({ status: 'success', message: 'Automation execution rejected', data: { run } });
    } catch (err) {
      next(err);
    }
  }

  async getKillSwitch(_req, res, next) {
    try {
      const config = await systemConfigService.getConfig();
      res.status(200).json({ status: 'success', data: { killSwitch: config } });
    } catch (err) {
      next(err);
    }
  }

  async updateKillSwitch(req, res, next) {
    try {
      const { automationEnabled, aiEnabled, reason } = req.body || {};
      const updated = await systemConfigService.setKillSwitch(
        { automationEnabled, aiEnabled, reason },
        req.user
      );
      res.status(200).json({
        status: 'success',
        message: 'Automation kill switch updated',
        data: { killSwitch: updated }
      });
    } catch (err) {
      next(err);
    }
  }
}

module.exports = new AutomationController();
