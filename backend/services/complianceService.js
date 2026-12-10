const dbService = require('../utils/dbService');
const auditService = require('./auditService');
const alertService = require('./alertService');

const COLLECTION = 'compliance';

class ComplianceService {
  async createPolicy(policyData, createdBy) {
    try {
      const policy = {
        title: policyData.title,
        description: policyData.description,
        category: policyData.category,
        content: policyData.content,
        version: policyData.version || '1.0',
        effectiveDate: policyData.effectiveDate,
        expiryDate: policyData.expiryDate || null,
        status: 'active',
        requiresAcknowledgment: policyData.requiresAcknowledgment || true,
        acknowledgedBy: []
      };

      const createdPolicy = await dbService.create(COLLECTION, policy);

      // Log audit
      await auditService.log({
        action: 'POLICY_CREATED',
        performedBy: createdBy,
        targetResource: 'compliance',
        targetId: createdPolicy.id,
        details: { title: policy.title, category: policy.category }
      });

      return createdPolicy;
    } catch (error) {
      throw error;
    }
  }

  async getAllPolicies(filters = {}) {
    try {
      let policies = await dbService.findAll(COLLECTION);

      if (filters.category) {
        policies = policies.filter(p => p.category === filters.category);
      }

      if (filters.status) {
        policies = policies.filter(p => p.status === filters.status);
      }

      return policies;
    } catch (error) {
      throw error;
    }
  }

  async getPolicyById(id) {
    try {
      const policy = await dbService.findById(COLLECTION, id);

      if (!policy) {
        const error = new Error('Policy not found');
        error.statusCode = 404;
        throw error;
      }

      return policy;
    } catch (error) {
      throw error;
    }
  }

  async updatePolicy(id, updates, updatedBy) {
    try {
      await this.getPolicyById(id);

      const updatedPolicy = await dbService.update(COLLECTION, id, updates);

      // Log audit
      await auditService.log({
        action: 'POLICY_UPDATED',
        performedBy: updatedBy,
        targetResource: 'compliance',
        targetId: id,
        details: { updates }
      });

      return updatedPolicy;
    } catch (error) {
      throw error;
    }
  }

  async acknowledgePolicy(policyId, userId) {
    try {
      const policy = await this.getPolicyById(policyId);

      if (policy.acknowledgedBy.includes(userId)) {
        return policy; // Already acknowledged
      }

      const updatedAcknowledgments = [...policy.acknowledgedBy, userId];

      const updatedPolicy = await dbService.update(COLLECTION, policyId, {
        acknowledgedBy: updatedAcknowledgments
      });

      // Log audit
      await auditService.log({
        action: 'POLICY_ACKNOWLEDGED',
        performedBy: userId,
        targetResource: 'compliance',
        targetId: policyId,
        details: { policyTitle: policy.title }
      });

      return updatedPolicy;
    } catch (error) {
      throw error;
    }
  }

  async deletePolicy(id, deletedBy) {
    try {
      const policy = await this.getPolicyById(id);

      await dbService.delete(COLLECTION, id);

      // Log audit
      await auditService.log({
        action: 'POLICY_DELETED',
        performedBy: deletedBy,
        targetResource: 'compliance',
        targetId: id,
        details: { title: policy.title }
      });

      return { message: 'Policy deleted successfully' };
    } catch (error) {
      throw error;
    }
  }

  async getComplianceStats() {
    try {
      const policies = await dbService.findAll(COLLECTION);

      const stats = {
        totalPolicies: policies.length,
        activePolicies: policies.filter(p => p.status === 'active').length,
        expiredPolicies: policies.filter(p => {
          if (!p.expiryDate) return false;
          return new Date(p.expiryDate) < new Date();
        }).length,
        byCategory: {}
      };

      policies.forEach(policy => {
        if (!stats.byCategory[policy.category]) {
          stats.byCategory[policy.category] = 0;
        }
        stats.byCategory[policy.category]++;
      });

      return stats;
    } catch (error) {
      throw error;
    }
  }

  async getComplianceReport() {
    const policies = await dbService.findAll(COLLECTION);
    const employees = await dbService.findAll('employees');
    const auditLogs = await dbService.findAll('auditLogs');

    const activePolicies = policies.filter((p) => p.status === 'active');
    const employeeCount = employees.filter((e) => e.status === 'active').length || 1;

    const policyRows = activePolicies.map((policy) => {
      const acknowledged = Array.isArray(policy.acknowledgedBy) ? policy.acknowledgedBy.length : 0;
      const completionScore = Math.round((acknowledged / employeeCount) * 100);
      const riskLevel =
        completionScore < 60 ? 'high' : completionScore < 85 ? 'medium' : 'low';

      return {
        id: policy.id,
        title: policy.title,
        category: policy.category,
        dueDate: policy.expiryDate || null,
        acknowledged,
        pending: Math.max(employeeCount - acknowledged, 0),
        completionScore,
        riskLevel
      };
    });

    const violations = policyRows
      .filter((row) => row.riskLevel === 'high')
      .map((row) => ({
        policyId: row.id,
        title: row.title,
        category: row.category,
        completionScore: row.completionScore,
        pending: row.pending
      }));

    const departmentMetrics = employees.reduce((acc, employee) => {
      const department = employee.department || 'General';
      if (!acc[department]) {
        acc[department] = { total: 0, scoreTotal: 0 };
      }
      acc[department].total += 1;
      acc[department].scoreTotal += employee.performance?.rating ? employee.performance.rating * 20 : 70;
      return acc;
    }, {});

    const departmentSummary = Object.entries(departmentMetrics).map(([department, info]) => ({
      department,
      employees: info.total,
      complianceScore: Math.round(info.scoreTotal / info.total)
    }));

    const history = auditLogs
      .filter((log) => String(log.action || '').startsWith('POLICY_'))
      .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))
      .slice(0, 25);

    return {
      generatedAt: new Date().toISOString(),
      summary: {
        totalPolicies: activePolicies.length,
        averageCompletion:
          policyRows.length > 0
            ? Math.round(
                policyRows.reduce((sum, row) => sum + row.completionScore, 0) / policyRows.length
              )
            : 100,
        openViolations: violations.length
      },
      checklists: policyRows,
      violations,
      departmentMetrics: departmentSummary,
      history
    };
  }

  async getUserComplianceStatus(userId) {
    try {
      const policies = await dbService.findAll(COLLECTION);
      const activePolicies = policies.filter(p => 
        p.status === 'active' && p.requiresAcknowledgment
      );

      const acknowledgedPolicies = activePolicies.filter(p => 
        p.acknowledgedBy.includes(userId)
      );

      const pendingPolicies = activePolicies.filter(p => 
        !p.acknowledgedBy.includes(userId)
      );

      return {
        total: activePolicies.length,
        acknowledged: acknowledgedPolicies.length,
        pending: pendingPolicies.length,
        complianceRate: activePolicies.length > 0 
          ? ((acknowledgedPolicies.length / activePolicies.length) * 100).toFixed(2)
          : 100,
        pendingPolicies: pendingPolicies.map(p => ({
          id: p.id,
          title: p.title,
          category: p.category,
          effectiveDate: p.effectiveDate
        }))
      };
    } catch (error) {
      throw error;
    }
  }

  async checkComplianceIssues() {
    try {
      const policies = await dbService.findAll(COLLECTION);
      const users = await dbService.findAll('users');
      const existingAlerts = await alertService.getActiveAlerts();
      const totalUsers = users.filter(u => u.isActive).length || 1;
      let alertsCreated = 0;

      for (const policy of policies) {
        if (policy.status === 'active' && policy.requiresAcknowledgment) {
          const acknowledgedCount = policy.acknowledgedBy.length;
          const complianceRate = (acknowledgedCount / totalUsers) * 100;

          if (complianceRate < 80) {
            const alreadyActive = existingAlerts.find(
              (a) => a.type === 'COMPLIANCE_ISSUE' && a.metadata?.policyId === policy.id
            );
            if (!alreadyActive) {
              await alertService.createAlert({
                type: 'COMPLIANCE_ISSUE',
                severity: 'high',
                title: `Compliance Gap: ${policy.title}`,
                message: `Policy "${policy.title}" has low acknowledgment rate: ${complianceRate.toFixed(1)}% (${acknowledgedCount}/${totalUsers} active users).`,
                userId: null,
                metadata: {
                  policyId: policy.id,
                  policyTitle: policy.title,
                  complianceRate: complianceRate.toFixed(1),
                  acknowledged: acknowledgedCount,
                  total: totalUsers
                }
              });
              alertsCreated += 1;
            }
          }
        }
      }

      return { message: 'Compliance check completed', alertsCreated };
    } catch (error) {
      throw error;
    }
  }
}

module.exports = new ComplianceService();
