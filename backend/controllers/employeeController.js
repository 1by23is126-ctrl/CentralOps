const { validationResult } = require('express-validator');
const employeeService = require('../services/employeeService');
const scopedContextService = require('../services/ai/scopedContextService');

class EmployeeController {
  async createEmployee(req, res, next) {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          status: 'error',
          errors: errors.array()
        });
      }

      const payload = { ...req.body };
      if (req.user.role === 'manager') {
        if (payload.role && payload.role !== 'employee') {
          return res.status(403).json({
            status: 'error',
            message: 'Managers cannot create administrator or manager accounts'
          });
        }
        payload.role = 'employee';
        payload.managerId = payload.managerId || req.user.id;
        const scoped = await scopedContextService.loadScopedWorkspaceData(req.user);
        const allowedDepts = new Set((scoped.departments || []).map((d) => d.name));
        if (allowedDepts.size > 0 && payload.department && !allowedDepts.has(payload.department)) {
          return res.status(403).json({
            status: 'error',
            message: `Managers can only onboard employees into managed departments (${[...allowedDepts].join(', ')})`
          });
        }
      }

      const employee = await employeeService.createEmployee(payload, req.user.id);
      const safeEmployee =
        req.user.role === 'admin' ? employee : scopedContextService.sanitizeEmployee(employee);

      res.status(201).json({
        status: 'success',
        message: 'Employee created successfully',
        data: { employee: safeEmployee }
      });
    } catch (error) {
      next(error);
    }
  }

  async getAllEmployees(req, res, next) {
    try {
      const filters = {
        department: req.query.department,
        status: req.query.status,
        managerId: req.query.managerId
      };

      // Remove undefined filters
      Object.keys(filters).forEach((key) => filters[key] === undefined && delete filters[key]);

      let employees = await employeeService.getAllEmployees(filters);

      if (req.user.role === 'manager') {
        const scoped = await scopedContextService.loadScopedWorkspaceData(req.user);
        const allowedIds = new Set(scoped.allEmployees.map((e) => String(e.id)));
        employees = employees
          .filter((e) => allowedIds.has(String(e.id)))
          .map((e) => scopedContextService.sanitizeEmployee(e));
      } else if (req.user.role !== 'admin') {
        return res.status(403).json({
          status: 'error',
          message: 'Insufficient permissions'
        });
      }

      res.status(200).json({
        status: 'success',
        data: { employees, count: employees.length }
      });
    } catch (error) {
      next(error);
    }
  }

  async getEmployeeById(req, res, next) {
    try {
      const { id } = req.params;
      const employee = await employeeService.getEmployeeById(id);

      if (req.user.role === 'employee') {
        if (String(employee.userId) !== String(req.user.id)) {
          return res.status(403).json({
            status: 'error',
            message: 'Employees can only view their own employee record'
          });
        }
        return res.status(200).json({
          status: 'success',
          data: { employee: scopedContextService.sanitizeEmployee(employee) }
        });
      }

      if (req.user.role === 'manager') {
        const scoped = await scopedContextService.loadScopedWorkspaceData(req.user);
        const allowedIds = new Set(scoped.allEmployees.map((e) => String(e.id)));
        if (!allowedIds.has(String(employee.id))) {
          return res.status(403).json({
            status: 'error',
            message: 'You can only view employees within your managed scope'
          });
        }
        return res.status(200).json({
          status: 'success',
          data: { employee: scopedContextService.sanitizeEmployee(employee) }
        });
      }

      res.status(200).json({
        status: 'success',
        data: { employee }
      });
    } catch (error) {
      next(error);
    }
  }

  async updateEmployee(req, res, next) {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          status: 'error',
          errors: errors.array()
        });
      }

      const { id } = req.params;
      const updates = { ...req.body };

      if (req.user.role === 'manager') {
        const scoped = await scopedContextService.loadScopedWorkspaceData(req.user);
        const allowedIds = new Set(scoped.allEmployees.map((e) => String(e.id)));
        if (!allowedIds.has(String(id))) {
          return res.status(403).json({
            status: 'error',
            message: 'You can only update employees within your managed scope'
          });
        }
        delete updates.role;
        delete updates.salary;
        delete updates.salaryCurrency;
      }

      const employee = await employeeService.updateEmployee(id, updates, req.user.id);
      const safeEmployee =
        req.user.role === 'admin' ? employee : scopedContextService.sanitizeEmployee(employee);

      res.status(200).json({
        status: 'success',
        message: 'Employee updated successfully',
        data: { employee: safeEmployee }
      });
    } catch (error) {
      next(error);
    }
  }

  async deleteEmployee(req, res, next) {
    try {
      const { id } = req.params;
      await employeeService.deleteEmployee(id, req.user.id);

      res.status(200).json({
        status: 'success',
        message: 'Employee deleted successfully'
      });
    } catch (error) {
      next(error);
    }
  }

  async getTeamMembers(req, res, next) {
    try {
      const { managerId } = req.params;
      if (req.user.role === 'manager' && String(managerId) !== String(req.user.id)) {
        return res.status(403).json({
          status: 'error',
          message: 'Managers can only view their own direct team members'
        });
      }

      const teamMembers = await employeeService.getTeamMembers(managerId);
      const safeMembers =
        req.user.role === 'admin'
          ? teamMembers
          : teamMembers.map((e) => scopedContextService.sanitizeEmployee(e));

      res.status(200).json({
        status: 'success',
        data: { teamMembers: safeMembers, count: safeMembers.length }
      });
    } catch (error) {
      next(error);
    }
  }

  async getEmployeeStats(req, res, next) {
    try {
      if (req.user.role === 'manager') {
        const scoped = await scopedContextService.loadScopedWorkspaceData(req.user);
        const employees = scoped.allEmployees || [];
        const stats = {
          total: employees.length,
          active: employees.filter((e) => e.status === 'active').length,
          inactive: employees.filter((e) => e.status === 'inactive').length,
          byDepartment: {},
          byPosition: {}
        };
        employees.forEach((emp) => {
          if (emp.status === 'active') {
            stats.byDepartment[emp.department] = (stats.byDepartment[emp.department] || 0) + 1;
            stats.byPosition[emp.position] = (stats.byPosition[emp.position] || 0) + 1;
          }
        });
        return res.status(200).json({
          status: 'success',
          data: { stats }
        });
      }

      const stats = await employeeService.getEmployeeStats();

      res.status(200).json({
        status: 'success',
        data: { stats }
      });
    } catch (error) {
      next(error);
    }
  }
}

module.exports = new EmployeeController();
