const analyticsService = require('../services/analyticsService');

class AnalyticsController {
  async getDashboard(req, res, next) {
    try {
      const stats = await analyticsService.getDashboardStats(req.user.id, req.user.role);

      res.status(200).json({
        status: 'success',
        data: { dashboard: stats }
      });
    } catch (error) {
      next(error);
    }
  }

  async getSystemHealth(req, res, next) {
    try {
      const health = await analyticsService.getSystemHealth();

      res.status(200).json({
        status: 'success',
        data: { health }
      });
    } catch (error) {
      next(error);
    }
  }
}

module.exports = new AnalyticsController();
