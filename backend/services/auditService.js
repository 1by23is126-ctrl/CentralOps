const dbService = require('../utils/dbService');

const COLLECTION = 'auditLogs';

class AuditService {
  async log(auditData) {
    try {
      const auditLog = {
        action: auditData.action,
        performedBy: auditData.performedBy,
        performedByName: auditData.performedByName || null,
        targetResource: auditData.targetResource,
        targetId: auditData.targetId,
        details: auditData.details || {},
        ipAddress: auditData.ipAddress || null,
        timestamp: new Date().toISOString()
      };

      await dbService.create(COLLECTION, auditLog);
      return auditLog;
    } catch (error) {
      console.error('Audit logging failed:', error);
      // Don't throw - audit logging should not break the main flow
    }
  }

  async getAuditLogs(filters = {}) {
    try {
      let logs = await dbService.findAll(COLLECTION);

      // Apply filters
      if (filters.action) {
        logs = logs.filter(log => log.action === filters.action);
      }

      if (filters.performedBy) {
        logs = logs.filter(log => log.performedBy === filters.performedBy);
      }

      if (filters.targetResource) {
        logs = logs.filter(log => log.targetResource === filters.targetResource);
      }

      if (filters.startDate) {
        logs = logs.filter(log => new Date(log.timestamp) >= new Date(filters.startDate));
      }

      if (filters.endDate) {
        logs = logs.filter(log => new Date(log.timestamp) <= new Date(filters.endDate));
      }

      // Sort by timestamp descending
      logs.sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp));

      return logs;
    } catch (error) {
      console.error('Failed to get audit logs:', error);
      return [];
    }
  }

  async getRecentActivity(limit = 50) {
    const logs = await this.getAuditLogs();
    return logs.slice(0, limit);
  }

  async getUserActivity(userId) {
    return await this.getAuditLogs({ performedBy: userId });
  }
}

module.exports = new AuditService();
