const auditService = require('../services/auditService');

class AuditController {
  async getAuditLogs(req, res, next) {
    try {
      const filters = {
        action: req.query.action,
        performedBy: req.query.performedBy,
        targetResource: req.query.targetResource,
        startDate: req.query.startDate,
        endDate: req.query.endDate
      };

      // Remove undefined filters
      Object.keys(filters).forEach(key => 
        filters[key] === undefined && delete filters[key]
      );

      const logs = await auditService.getAuditLogs(filters);

      res.status(200).json({
        status: 'success',
        data: { logs, count: logs.length }
      });
    } catch (error) {
      next(error);
    }
  }

  async getRecentActivity(req, res, next) {
    try {
      const limit = parseInt(req.query.limit) || 50;
      const logs = await auditService.getRecentActivity(limit);

      res.status(200).json({
        status: 'success',
        data: { logs }
      });
    } catch (error) {
      next(error);
    }
  }

  async getUserActivity(req, res, next) {
    try {
      const { userId } = req.params;
      const logs = await auditService.getUserActivity(userId);

      res.status(200).json({
        status: 'success',
        data: { logs }
      });
    } catch (error) {
      next(error);
    }
  }
}

module.exports = new AuditController();
