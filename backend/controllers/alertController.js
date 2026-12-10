const { validationResult } = require('express-validator');
const alertService = require('../services/alertService');

class AlertController {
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

      // Remove undefined filters
      Object.keys(filters).forEach(key => 
        filters[key] === undefined && delete filters[key]
      );

      const alerts = await alertService.getAlerts(filters);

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
      const alerts = await alertService.getActiveAlerts();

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
      const stats = await alertService.getAlertStats();

      res.status(200).json({
        status: 'success',
        data: { stats }
      });
    } catch (error) {
      next(error);
    }
  }
}

module.exports = new AlertController();
