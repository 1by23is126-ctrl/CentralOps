const dbService = require('../utils/dbService');
const auditService = require('./auditService');
const bcrypt = require('bcrypt');

const COLLECTION = 'employees';
const USER_COLLECTION = 'users';

class EmployeeService {
  async createEmployee(employeeData, createdBy) {
    try {
      // Check if email already exists
      const existingUser = await dbService.findOne(USER_COLLECTION, { email: employeeData.email });
      
      if (existingUser) {
        const error = new Error('Email already exists');
        error.statusCode = 400;
        throw error;
      }

      // Create user account first
      const hashedPassword = await bcrypt.hash(employeeData.password || 'Welcome@123', 10);
      
      const userData = {
        name: employeeData.name,
        email: employeeData.email,
        password: hashedPassword,
        role: employeeData.role || 'employee',
        isActive: true,
        failedLoginAttempts: 0,
        lockedUntil: null,
        lastLogin: null
      };

      const user = await dbService.create(USER_COLLECTION, userData);

      // Create employee profile
      const employeeProfile = {
        userId: user.id,
        name: employeeData.name,
        email: employeeData.email,
        department: employeeData.department,
        position: employeeData.position,
        phone: employeeData.phone || null,
        joinDate: employeeData.joinDate || new Date().toISOString(),
        managerId: employeeData.managerId || null,
        skills: employeeData.skills || [],
        status: 'active',
        performance: {
          rating: 0,
          completedTasks: 0,
          pendingTasks: 0,
          overdueTasks: 0
        }
      };

      const employee = await dbService.create(COLLECTION, employeeProfile);

      // Log audit
      await auditService.log({
        action: 'EMPLOYEE_CREATED',
        performedBy: createdBy,
        targetResource: 'employees',
        targetId: employee.id,
        details: { name: employee.name, email: employee.email }
      });

      return employee;
    } catch (error) {
      throw error;
    }
  }

  async getAllEmployees(filters = {}) {
    try {
      let employees = await dbService.findAll(COLLECTION);

      // Apply filters
      if (filters.department) {
        employees = employees.filter(emp => emp.department === filters.department);
      }

      if (filters.status) {
        employees = employees.filter(emp => emp.status === filters.status);
      }

      if (filters.managerId) {
        employees = employees.filter(emp => emp.managerId === filters.managerId);
      }

      return employees;
    } catch (error) {
      throw error;
    }
  }

  async getEmployeeById(id) {
    try {
      const employee = await dbService.findById(COLLECTION, id);

      if (!employee) {
        const error = new Error('Employee not found');
        error.statusCode = 404;
        throw error;
      }

      return employee;
    } catch (error) {
      throw error;
    }
  }

  async getEmployeeByUserId(userId) {
    try {
      const employee = await dbService.findOne(COLLECTION, { userId });
      return employee;
    } catch (error) {
      throw error;
    }
  }

  async updateEmployee(id, updates, updatedBy) {
    try {
      const employee = await this.getEmployeeById(id);

      // Don't allow updating userId or critical fields directly
      delete updates.userId;
      delete updates.createdAt;

      const updatedEmployee = await dbService.update(COLLECTION, id, updates);

      // Log audit
      await auditService.log({
        action: 'EMPLOYEE_UPDATED',
        performedBy: updatedBy,
        targetResource: 'employees',
        targetId: id,
        details: { updates }
      });

      return updatedEmployee;
    } catch (error) {
      throw error;
    }
  }

  async deleteEmployee(id, deletedBy) {
    try {
      const employee = await this.getEmployeeById(id);

      // Soft delete - update status to inactive
      const updatedEmployee = await dbService.update(COLLECTION, id, { 
        status: 'inactive' 
      });

      // Also deactivate user account and revoke active sessions
      const authService = require('./authService');
      await dbService.update(USER_COLLECTION, employee.userId, { 
        isActive: false 
      });
      await authService.invalidateAllSessions(employee.userId, 'account_deactivated');

      // Log audit
      await auditService.log({
        action: 'EMPLOYEE_DELETED',
        performedBy: deletedBy,
        targetResource: 'employees',
        targetId: id,
        details: { name: employee.name }
      });

      return updatedEmployee;
    } catch (error) {
      throw error;
    }
  }

  async updatePerformance(employeeId, performanceData) {
    try {
      const employee = await this.getEmployeeById(employeeId);

      const updatedEmployee = await dbService.update(COLLECTION, employeeId, {
        performance: {
          ...employee.performance,
          ...performanceData
        }
      });

      return updatedEmployee;
    } catch (error) {
      throw error;
    }
  }

  async getTeamMembers(managerId) {
    try {
      const teamMembers = await dbService.findAll(COLLECTION, { 
        managerId,
        status: 'active'
      });

      return teamMembers;
    } catch (error) {
      throw error;
    }
  }

  async getEmployeeStats() {
    try {
      const employees = await dbService.findAll(COLLECTION);

      const stats = {
        total: employees.length,
        active: employees.filter(e => e.status === 'active').length,
        inactive: employees.filter(e => e.status === 'inactive').length,
        byDepartment: {},
        byPosition: {}
      };

      // Count by department
      employees.forEach(emp => {
        if (emp.status === 'active') {
          stats.byDepartment[emp.department] = (stats.byDepartment[emp.department] || 0) + 1;
          stats.byPosition[emp.position] = (stats.byPosition[emp.position] || 0) + 1;
        }
      });

      return stats;
    } catch (error) {
      throw error;
    }
  }
}

module.exports = new EmployeeService();
