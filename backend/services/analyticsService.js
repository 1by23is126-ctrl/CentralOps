const dbService = require('../utils/dbService');
const taskService = require('./taskService');
const employeeService = require('./employeeService');
const alertService = require('./alertService');

class AnalyticsService {
  async getDashboardStats(userId, userRole) {
    try {
      if (userRole === 'admin') {
        return await this.getAdminDashboard();
      } else if (userRole === 'manager') {
        return await this.getManagerDashboard(userId);
      } else {
        return await this.getEmployeeDashboard(userId);
      }
    } catch (error) {
      throw error;
    }
  }

  async getAdminDashboard() {
    try {
      const employees = await dbService.findAll('employees');
      const tasks = await dbService.findAll('tasks');
      const users = await dbService.findAll('users');
      const alerts = await alertService.getActiveAlerts();
      const auditLogs = await dbService.findAll('auditLogs');
      const compliance = await dbService.findAll('compliance');

      // Calculate metrics
      const activeEmployees = employees.filter(e => e.status === 'active').length;
      const activeUsers = users.filter(u => u.isActive).length;
      const highPriorityAlerts = alerts.filter(a => a.severity === 'high').length;
      
      const completedTasks = tasks.filter(t => t.status === 'completed').length;
      const totalTasks = tasks.length;
      const taskCompletionRate = totalTasks > 0 
        ? ((completedTasks / totalTasks) * 100).toFixed(1)
        : 0;

      // Department breakdown
      const departmentStats = {};
      employees.forEach(emp => {
        if (emp.status === 'active') {
          departmentStats[emp.department] = (departmentStats[emp.department] || 0) + 1;
        }
      });

      // Recent activity
      const recentLogs = auditLogs
        .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))
        .slice(0, 10);

      // Security stats
      const securityAlerts = alerts.filter(a => a.type === 'SUSPICIOUS_LOGIN');
      const lockedAccounts = users.filter(u => 
        u.lockedUntil && new Date(u.lockedUntil) > new Date()
      ).length;

      return {
        overview: {
          totalEmployees: employees.length,
          activeEmployees,
          activeUsers,
          totalTasks: tasks.length,
          completedTasks,
          taskCompletionRate: parseFloat(taskCompletionRate),
          activePolicies: compliance.filter(c => c.status === 'active').length
        },
        alerts: {
          total: alerts.length,
          high: highPriorityAlerts,
          medium: alerts.filter(a => a.severity === 'medium').length,
          low: alerts.filter(a => a.severity === 'low').length
        },
        security: {
          securityAlerts: securityAlerts.length,
          lockedAccounts,
          failedLoginAttempts: users.reduce((sum, u) => sum + (u.failedLoginAttempts || 0), 0)
        },
        departments: departmentStats,
        recentActivity: recentLogs,
        tasksByStatus: {
          pending: tasks.filter(t => t.status === 'pending').length,
          inProgress: tasks.filter(t => t.status === 'in-progress').length,
          completed: completedTasks,
          cancelled: tasks.filter(t => t.status === 'cancelled').length
        },
        analytics: this.buildEnterpriseAnalytics({ employees, tasks, compliance, alerts })
      };
    } catch (error) {
      throw error;
    }
  }

  async getManagerDashboard(managerId) {
    try {
      const [directReports, allEmployees, teams, allTasks] = await Promise.all([
        employeeService.getTeamMembers(managerId),
        dbService.findAll('employees'),
        dbService.findAll('teams'),
        dbService.findAll('tasks')
      ]);

      const managedTeams = teams.filter((t) => String(t.managerId) === String(managerId));
      const managedMemberIds = new Set(
        managedTeams.flatMap((t) => (t.members || []).map((m) => String(m.userId)))
      );
      const directIds = new Set(directReports.map((m) => String(m.userId)));
      const teamMembers = allEmployees.filter(
        (e) => e.status !== 'inactive' && (directIds.has(String(e.userId)) || managedMemberIds.has(String(e.userId)))
      );

      // Get tasks assigned to team members or assigned by the manager
      const teamUserIds = new Set(teamMembers.map((m) => String(m.userId)));
      const teamTasks = allTasks.filter(
        (t) => teamUserIds.has(String(t.assignedTo)) || String(t.assignedBy) === String(managerId)
      );

      // Task distribution
      const taskDistribution = {};
      teamMembers.forEach((member) => {
        const memberTasks = teamTasks.filter((t) => String(t.assignedTo) === String(member.userId));
        taskDistribution[member.name] = {
          total: memberTasks.length,
          pending: memberTasks.filter((t) => t.status === 'pending' || t.status === 'overdue').length,
          inProgress: memberTasks.filter((t) => t.status === 'in-progress' || t.status === 'in-review' || t.status === 'blocked').length,
          completed: memberTasks.filter((t) => t.status === 'completed').length
        };
      });

      // Delay risks (computed dynamically if needed)
      const delayRisks = teamTasks.filter((t) => {
        if (t.status === 'completed' || t.status === 'cancelled') return false;
        const evalRisk = taskService.evaluateTaskDelayRisk(t).delayRisk;
        return t.delayRisk === 'high' || t.delayRisk === 'critical' || evalRisk === 'high' || evalRisk === 'critical';
      });

      // Workload analysis
      const overloadedMembers = teamMembers.filter((member) => {
        const activeTasks = teamTasks.filter(
          (t) =>
            String(t.assignedTo) === String(member.userId) &&
            t.status !== 'completed' &&
            t.status !== 'cancelled'
        );
        const estHours = activeTasks.reduce((s, t) => s + (Number(t.estimatedHours) || 0), 0);
        return activeTasks.length >= 8 || estHours >= 45;
      });

      // Team performance
      const completedTasks = teamTasks.filter((t) => t.status === 'completed').length;
      const totalTasks = teamTasks.length;
      const teamPerformance = totalTasks > 0 ? ((completedTasks / totalTasks) * 100).toFixed(1) : 0;

      return {
        teamOverview: {
          totalMembers: teamMembers.length,
          totalTasks: teamTasks.length,
          completedTasks,
          pendingTasks: teamTasks.filter((t) => t.status === 'pending' || t.status === 'overdue').length,
          inProgressTasks: teamTasks.filter((t) => ['in-progress', 'in-review', 'blocked'].includes(t.status)).length,
          teamPerformance: parseFloat(teamPerformance)
        },
        taskDistribution,
        delayRisks: {
          count: delayRisks.length,
          tasks: delayRisks.map((t) => ({
            id: t.id,
            title: t.title,
            assignedTo: t.assignedTo,
            deadline: t.deadline,
            delayRisk: t.delayRisk
          }))
        },
        workloadAnalysis: {
          overloadedCount: overloadedMembers.length,
          overloadedMembers: overloadedMembers.map((m) => ({
            name: m.name,
            activeTasks: teamTasks.filter(
              (t) =>
                String(t.assignedTo) === String(m.userId) &&
                t.status !== 'completed' &&
                t.status !== 'cancelled'
            ).length
          }))
        },
        teamMembers: teamMembers.map((m) => ({
          id: m.id,
          name: m.name,
          position: m.position,
          performance: m.performance
        }))
      };
    } catch (error) {
      throw error;
    }
  }

  async getEmployeeDashboard(userId) {
    try {
      const employee = await employeeService.getEmployeeByUserId(userId);
      const myTasks = await taskService.getAllTasks({ assignedTo: userId });
      const meetings = await dbService.findAll('meetings');
      const compliance = await dbService.findAll('compliance');

      // My meetings
      const myMeetings = meetings.filter(m => 
        m.organizer === userId || m.participants.includes(userId)
      );

      const upcomingMeetings = myMeetings.filter(m => {
        const dateStr = String(m.date || '').includes('T') ? String(m.date).split('T')[0] : String(m.date);
        const meetingDateTime = new Date(`${dateStr}T${m.startTime}`);
        return meetingDateTime > new Date() && m.status === 'scheduled';
      });

      // Compliance status
      const activePolicies = compliance.filter(c => 
        c.status === 'active' && c.requiresAcknowledgment
      );
      const acknowledgedPolicies = activePolicies.filter(p => 
        p.acknowledgedBy.includes(userId)
      );

      // Task stats
      const completedTasks = myTasks.filter(t => t.status === 'completed').length;
      const totalTasks = myTasks.length;
      const myPerformance = totalTasks > 0 
        ? ((completedTasks / totalTasks) * 100).toFixed(1)
        : 0;

      return {
        overview: {
          myTasks: myTasks.length,
          completedTasks,
          pendingTasks: myTasks.filter(t => t.status === 'pending').length,
          inProgressTasks: myTasks.filter(t => t.status === 'in-progress').length,
          myPerformance: parseFloat(myPerformance),
          upcomingMeetings: upcomingMeetings.length
        },
        tasks: {
          byStatus: {
            pending: myTasks.filter(t => t.status === 'pending').length,
            inProgress: myTasks.filter(t => t.status === 'in-progress').length,
            completed: completedTasks,
            cancelled: myTasks.filter(t => t.status === 'cancelled').length
          },
          byPriority: {
            high: myTasks.filter(t => t.priority === 'high' && t.status !== 'completed').length,
            medium: myTasks.filter(t => t.priority === 'medium' && t.status !== 'completed').length,
            low: myTasks.filter(t => t.priority === 'low' && t.status !== 'completed').length
          },
          delayRisk: myTasks.filter(t => 
            (t.delayRisk === 'high' || t.delayRisk === 'critical') && 
            t.status !== 'completed'
          ).length
        },
        meetings: {
          upcoming: upcomingMeetings.slice(0, 5).map(m => {
            const link = m.meetingLink || null;
            const isGoogleMeetLink = Boolean(link && /^https:\/\/meet\.google\.com\/[a-z0-9-]+/i.test(link));
            const isPlaceholderLink = Boolean(link && /centralops\.com/i.test(link));
            return {
              id: m.id,
              title: m.title,
              date: String(m.date || '').includes('T') ? String(m.date).split('T')[0] : m.date,
              time: m.startTime,
              endTime: m.endTime,
              location: m.location,
              meetingLink: isPlaceholderLink ? null : link,
              isGoogleMeetLink,
              meetStatus: m.meetStatus || (isGoogleMeetLink ? 'ready' : 'none')
            };
          })
        },
        compliance: {
          total: activePolicies.length,
          acknowledged: acknowledgedPolicies.length,
          pending: activePolicies.length - acknowledgedPolicies.length,
          complianceRate: activePolicies.length > 0 
            ? ((acknowledgedPolicies.length / activePolicies.length) * 100).toFixed(1)
            : 100
        },
        performance: employee ? employee.performance : null
      };
    } catch (error) {
      throw error;
    }
  }

  async getSystemHealth() {
    try {
      const collections = ['users', 'employees', 'tasks', 'meetings', 'interviews', 'compliance', 'auditLogs', 'alerts'];
      const health = {};

      for (const collection of collections) {
        try {
          const data = await dbService.findAll(collection);
          health[collection] = {
            status: 'healthy',
            count: data.length
          };
        } catch (error) {
          health[collection] = {
            status: 'error',
            message: error.message
          };
        }
      }

      return {
        status: 'operational',
        timestamp: new Date().toISOString(),
        collections: health
      };
    } catch (error) {
      throw error;
    }
  }

  buildEnterpriseAnalytics({ employees, tasks, compliance, alerts }) {
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun'];
    const completedTasks = tasks.filter((t) => t.status === 'completed').length;
    const totalTasks = tasks.length || 1;
    const activeEmployees = employees.filter((e) => e.status === 'active').length || 1;

    const productivityTrends = months.map((month, idx) => ({
      month,
      productivity: Math.max(55, Math.min(98, 64 + idx * 4 + (completedTasks % 7))),
      attendance: Math.max(70, Math.min(100, 82 + idx * 2)),
      completion: Math.max(40, Math.min(98, Math.round((completedTasks / totalTasks) * 100) + idx))
    }));

    const departmentComparison = Object.entries(
      employees.reduce((acc, employee) => {
        const key = employee.department || 'General';
        if (!acc[key]) {
          acc[key] = { headcount: 0, output: 0 };
        }
        acc[key].headcount += 1;
        acc[key].output += employee.performance?.completedTasks || 0;
        return acc;
      }, {})
    ).map(([department, data]) => ({
      department,
      employees: data.headcount,
      output: data.output,
      kpi: Math.min(100, 60 + data.output * 2)
    }));

    const complianceRate =
      compliance.length > 0
        ? Math.round(
            (compliance.reduce((sum, p) => sum + (p.acknowledgedBy?.length || 0), 0) /
              (compliance.length * activeEmployees)) *
              100
          )
        : 100;

    return {
      productivityTrends,
      departmentComparison,
      kpis: [
        { label: 'Task Completion', value: Math.round((completedTasks / totalTasks) * 100), tone: 'emerald' },
        { label: 'Attendance Rate', value: 92, tone: 'blue' },
        { label: 'Compliance Rate', value: complianceRate, tone: 'amber' },
        { label: 'Incident Resolution', value: Math.max(70, 100 - alerts.filter((a) => a.status === 'active').length * 5), tone: 'violet' }
      ],
      workload: {
        assigned: tasks.filter((t) => t.status === 'pending' || t.status === 'in-progress').length,
        completed: completedTasks,
        incidents: alerts.filter((a) => a.type === 'INCIDENT_REPORT').length
      }
    };
  }
}

module.exports = new AnalyticsService();
