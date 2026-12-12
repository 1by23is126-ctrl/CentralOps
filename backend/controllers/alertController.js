const { validationResult } = require('express-validator');
const alertService = require('../services/alertService');
const { incidentService } = require('../services/incidentService');
const scopedContextService = require('../services/ai/scopedContextService');
const dbService = require('../utils/dbService');

class AlertController {
  async scopeAlertsForUser(alerts, user) {
    if (!user || user.role === 'admin') return alerts;
    const scoped = await scopedContextService.loadScopedWorkspaceData(user);
    const allowedIds = new Set((scoped.alerts || []).map((a) => String(a.id)));
    return alerts.filter((a) => allowedIds.has(String(a.id)));
  }

  async _assertAlertWritableByUser(id, user, { employeeAllowed = false } = {}) {
    const existing = await dbService.findById('alerts', id);
    if (!existing) return null;
    await incidentService.assertCanAccessIncident(existing, user);
    if (user?.role === 'employee') {
      if (!employeeAllowed) {
        const err = new Error('Employees are not authorized to perform this action.');
        err.statusCode = 403;
        throw err;
      }
      const uid = String(user.id);
      const isRestricted =
        existing.restricted === true ||
        existing.visibility === 'restricted' ||
        existing.metadata?.restricted === true;
      const assignedOwner = existing.assignedTo || existing.userId || null;
      if (isRestricted && String(assignedOwner || '') !== uid && String(existing.createdBy || '') !== uid) {
        const err = new Error('You are not authorized to access this restricted record.');
        err.statusCode = 403;
        throw err;
      }
      if (assignedOwner && String(assignedOwner) !== uid) {
        const err = new Error('You are not authorized to acknowledge another user’s alert or incident.');
        err.statusCode = 403;
        throw err;
      }
    }
    return existing;
  }

  async createAlert(req, res, next) {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          status: 'error',
          message: errors.array()[0]?.msg || 'Invalid alert payload',
          errors: errors.array()
        });
      }

      const payload = {
        ...req.body,
        type: req.body.type || 'OPS_ALERT',
        title: String(req.body.title).trim(),
        message: String(req.body.message).trim(),
        department: req.body.department ? String(req.body.department).trim() : 'all',
        createdBy: req.user.id,
        createdByName: req.user.name,
        createdByRole: req.user.role
      };
      const alert = await alertService.createAlert(payload);

      res.status(201).json({
        status: 'success',
        message: 'Alert created successfully',
        data: { alert }
      });
    } catch (error) {
      next(error);
    }
  }

  async getAlerts(req, res, next) {
    try {
      const filters = {
        type: req.query.type,
        severity: req.query.severity,
        status: req.query.status,
        userId: req.query.userId
      };

      Object.keys(filters).forEach((key) => filters[key] === undefined && delete filters[key]);

      const rawAlerts = await alertService.getAlerts(filters);
      const alerts = await this.scopeAlertsForUser(rawAlerts, req.user);

      res.status(200).json({
        status: 'success',
        data: { alerts, count: alerts.length }
      });
    } catch (error) {
      next(error);
    }
  }

  async getActiveAlerts(req, res, next) {
    try {
      const rawAlerts = await alertService.getActiveAlerts();
      const alerts = await this.scopeAlertsForUser(rawAlerts, req.user);

      res.status(200).json({
        status: 'success',
        data: { alerts }
      });
    } catch (error) {
      next(error);
    }
  }

  async acknowledgeAlert(req, res, next) {
    try {
      const { id } = req.params;
      await this._assertAlertWritableByUser(id, req.user, { employeeAllowed: true });
      const alert = await alertService.acknowledgeAlert(id, req.user.id);

      res.status(200).json({
        status: 'success',
        message: 'Alert acknowledged',
        data: { alert }
      });
    } catch (error) {
      next(error);
    }
  }

  async resolveAlert(req, res, next) {
    try {
      const { id } = req.params;
      await this._assertAlertWritableByUser(id, req.user, { employeeAllowed: false });
      const alert = await alertService.resolveAlert(id);

      res.status(200).json({
        status: 'success',
        message: 'Alert resolved',
        data: { alert }
      });
    } catch (error) {
      next(error);
    }
  }

  async deleteAlert(req, res, next) {
    try {
      const { id } = req.params;
      await this._assertAlertWritableByUser(id, req.user, { employeeAllowed: false });
      await alertService.deleteAlert(id);

      res.status(200).json({
        status: 'success',
        message: 'Alert deleted'
      });
    } catch (error) {
      next(error);
    }
  }

  async getAlertStats(req, res, next) {
    try {
      if (req.user?.role === 'admin') {
        const stats = await alertService.getAlertStats();
        return res.status(200).json({ status: 'success', data: { stats } });
      }
      const all = await alertService.getAlerts({});
      const scoped = await this.scopeAlertsForUser(all, req.user);
      const stats = {
        total: scoped.length,
        active: scoped.filter((a) => a.status === 'active').length,
        resolved: scoped.filter((a) => a.status === 'resolved').length,
        acknowledged: scoped.filter((a) => a.acknowledged).length,
        bySeverity: {
          critical: scoped.filter((a) => a.severity === 'critical' && a.status === 'active').length,
          high: scoped.filter((a) => a.severity === 'high' && a.status === 'active').length,
          medium: scoped.filter((a) => a.severity === 'medium' && a.status === 'active').length,
          low: scoped.filter((a) => a.severity === 'low' && a.status === 'active').length
        },
        byType: scoped.reduce((acc, a) => {
          if (a.status === 'active') acc[a.type] = (acc[a.type] || 0) + 1;
          return acc;
        }, {})
      };

      res.status(200).json({
        status: 'success',
        data: { stats }
      });
    } catch (error) {
      next(error);
    }
  }
}

const controller = new AlertController();
// Bind methods used directly as Express route handlers
controller.getAlerts = controller.getAlerts.bind(controller);
controller.getActiveAlerts = controller.getActiveAlerts.bind(controller);
controller.acknowledgeAlert = controller.acknowledgeAlert.bind(controller);

module.exports = controller;
