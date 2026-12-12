const { validationResult } = require('express-validator');
const { incidentService } = require('../services/incidentService');

class IncidentController {
  async listIncidents(req, res, next) {
    try {
      const filters = {
        lifecycleStatus: req.query.status,
        severity: req.query.severity,
        department: req.query.department,
        slaStatus: req.query.slaStatus,
        onlyOverdueOrAtRisk: req.query.atRisk === 'true',
        query: req.query.q
      };
      const incidents = await incidentService.listIncidents(filters, req.user);
      res.status(200).json({ status: 'success', data: { incidents, count: incidents.length } });
    } catch (error) {
      next(error);
    }
  }

  async getIncidentById(req, res, next) {
    try {
      const incident = await incidentService.getIncidentById(req.params.id, req.user);
      res.status(200).json({ status: 'success', data: { incident } });
    } catch (error) {
      next(error);
    }
  }

  async createIncident(req, res, next) {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          status: 'error',
          message: errors.array()[0]?.msg || 'Invalid incident payload',
          errors: errors.array()
        });
      }
      const incident = await incidentService.createIncident(req.body, req.user);
      res.status(201).json({ status: 'success', message: 'Incident logged', data: { incident } });
    } catch (error) {
      next(error);
    }
  }

  async updateLifecycle(req, res, next) {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ status: 'error', message: errors.array()[0]?.msg || 'Invalid status update' });
      }
      const incident = await incidentService.transitionLifecycle(req.params.id, req.body || {}, req.user);
      res.status(200).json({ status: 'success', message: 'Incident status updated', data: { incident } });
    } catch (error) {
      next(error);
    }
  }

  async assignIncident(req, res, next) {
    try {
      const incident = await incidentService.assignIncident(req.params.id, req.body || {}, req.user);
      res.status(200).json({ status: 'success', message: 'Incident ownership updated', data: { incident } });
    } catch (error) {
      next(error);
    }
  }

  async escalateIncident(req, res, next) {
    try {
      const incident = await incidentService.escalateIncident(req.params.id, req.body || {}, req.user);
      res.status(200).json({ status: 'success', message: 'Incident escalated', data: { incident } });
    } catch (error) {
      next(error);
    }
  }

  async addComment(req, res, next) {
    try {
      const incident = await incidentService.addComment(req.params.id, req.body || {}, req.user);
      res.status(200).json({ status: 'success', message: 'Comment added to incident timeline', data: { incident } });
    } catch (error) {
      next(error);
    }
  }

  async getSlaOverview(req, res, next) {
    try {
      const slaReport = await incidentService.inspectSlaStatus({ severity: req.query.severity || null }, req.user);
      res.status(200).json({ status: 'success', data: slaReport });
    } catch (error) {
      next(error);
    }
  }

  async getRecurrenceAnalysis(req, res, next) {
    try {
      const recurrence = await incidentService.analyzeRecurrence(
        req.user,
        { department: req.query.department || null }
      );
      res.status(200).json({ status: 'success', data: recurrence });
    } catch (error) {
      next(error);
    }
  }
}

module.exports = new IncidentController();
