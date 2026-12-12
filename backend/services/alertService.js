const dbService = require('../utils/dbService');
const notificationService = require('./notificationService');

const COLLECTION = 'alerts';

class AlertService {
  async createAlert(alertData) {
    try {
      const alert = {
        type: alertData.type,
        severity: alertData.severity || 'medium',
        priority: alertData.priority || alertData.severity || 'medium',
        title: alertData.title || 'Operational Alert',
        message: alertData.message,
        userId: alertData.userId || null,
        department: alertData.department || 'all',
        tags: alertData.tags || [],
        incidentId: alertData.incidentId || null,
        createdBy: alertData.createdBy || null,
        createdByName: alertData.createdByName || 'System',
        createdByRole: alertData.createdByRole || 'system',
        metadata: alertData.metadata || {},
        status: 'active',
        acknowledged: false,
        acknowledgedBy: null,
        acknowledgedAt: null,
        dismissedBy: [],
        readBy: []
      };

      const createdAlert = await dbService.create(COLLECTION, alert);
      await this.createAlertNotifications(createdAlert);
      return createdAlert;
    } catch (error) {
      console.error('Failed to create alert:', error);
      throw error;
    }
  }

  async createAlertNotifications(alert) {
    const users = await dbService.findAll('users');
    const recipientIds = users.filter((u) => u.isActive).map((u) => u.id);

    await notificationService.createNotificationsForUsers(recipientIds, {
      type: alert.severity === 'high' || alert.severity === 'critical' ? 'warning' : 'info',
      title: alert.title || 'Operational Alert',
      message: alert.message,
      category: 'alerts',
      priority: alert.priority || 'normal'
    });
  }

  async getAlerts(filters = {}) {
    try {
      let alerts = await dbService.findAll(COLLECTION);

      // Apply filters
      if (filters.type) {
        alerts = alerts.filter(alert => alert.type === filters.type);
      }

      if (filters.severity) {
        alerts = alerts.filter(alert => alert.severity === filters.severity);
      }

      if (filters.status) {
        alerts = alerts.filter(alert => alert.status === filters.status);
      }

      if (filters.userId) {
        alerts = alerts.filter(alert => alert.userId === filters.userId);
      }

      // Sort by creation date descending
      alerts.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

      return alerts;
    } catch (error) {
      console.error('Failed to get alerts:', error);
      return [];
    }
  }

  async getActiveAlerts() {
    return await this.getAlerts({ status: 'active' });
  }

  async acknowledgeAlert(alertId, acknowledgedBy) {
    try {
      const alert = await dbService.findById(COLLECTION, alertId);

      if (!alert) {
        const error = new Error('Alert not found');
        error.statusCode = 404;
        throw error;
      }

      const nowIso = new Date().toISOString();
      const timeline = Array.isArray(alert.timeline) ? [...alert.timeline] : [];
      if (alert.type === 'INCIDENT_REPORT' || alert.lifecycleStatus) {
        timeline.push({
          id: `tl-ack-${Date.now()}`,
          type: 'status_change',
          timestamp: nowIso,
          actorId: String(acknowledgedBy),
          actorName: null,
          actorRole: null,
          summary: 'Acknowledged via Alert Center.',
          details: { to: 'acknowledged' }
        });
      }

      const updatedAlert = await dbService.update(COLLECTION, alertId, {
        acknowledged: true,
        acknowledgedBy,
        acknowledgedAt: nowIso,
        ...(alert.type === 'INCIDENT_REPORT' || alert.lifecycleStatus
          ? {
              lifecycleStatus:
                ['investigating', 'in-progress', 'resolved', 'closed'].includes(alert.lifecycleStatus)
                  ? alert.lifecycleStatus
                  : 'acknowledged',
              firstRespondedAt: alert.firstRespondedAt || nowIso,
              timeline
            }
          : {})
      });

      return updatedAlert;
    } catch (error) {
      throw error;
    }
  }

  async resolveAlert(alertId) {
    try {
      const alert = await dbService.findById(COLLECTION, alertId);

      if (!alert) {
        const error = new Error('Alert not found');
        error.statusCode = 404;
        throw error;
      }

      const nowIso = new Date().toISOString();
      const updatedAlert = await dbService.update(COLLECTION, alertId, {
        status: 'resolved',
        resolvedAt: alert.resolvedAt || nowIso,
        ...(alert.type === 'INCIDENT_REPORT' || alert.lifecycleStatus ? { lifecycleStatus: 'resolved' } : {})
      });

      return updatedAlert;
    } catch (error) {
      throw error;
    }
  }

  async deleteAlert(alertId) {
    try {
      const deleted = await dbService.delete(COLLECTION, alertId);
      
      if (!deleted) {
        const error = new Error('Alert not found');
        error.statusCode = 404;
        throw error;
      }

      return { message: 'Alert deleted successfully' };
    } catch (error) {
      throw error;
    }
  }

  async getAlertStats() {
    const alerts = await dbService.findAll(COLLECTION);

    const stats = {
      total: alerts.length,
      active: alerts.filter(a => a.status === 'active').length,
      resolved: alerts.filter(a => a.status === 'resolved').length,
      bySeverity: {
        critical: alerts.filter(a => a.severity === 'critical' && a.status === 'active').length,
        high: alerts.filter(a => a.severity === 'high' && a.status === 'active').length,
        medium: alerts.filter(a => a.severity === 'medium' && a.status === 'active').length,
        low: alerts.filter(a => a.severity === 'low' && a.status === 'active').length
      },
      byType: {}
    };

    // Count by type
    alerts.forEach(alert => {
      if (!stats.byType[alert.type]) {
        stats.byType[alert.type] = 0;
      }
      if (alert.status === 'active') {
        stats.byType[alert.type]++;
      }
    });

    return stats;
  }
}

module.exports = new AlertService();
