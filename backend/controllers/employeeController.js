const { validationResult } = require('express-validator');
const employeeService = require('../services/employeeService');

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

      const employee = await employeeService.createEmployee(req.body, req.user.id);

      res.status(201).json({
        status: 'success',
        message: 'Employee created successfully',
        data: { employee }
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
      Object.keys(filters).forEach(key => 
        filters[key] === undefined && delete filters[key]
      );

      const employees = await employeeService.getAllEmployees(filters);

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
      const employee = await employeeService.updateEmployee(id, req.body, req.user.id);

      res.status(200).json({
        status: 'success',
        message: 'Employee updated successfully',
        data: { employee }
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
      const teamMembers = await employeeService.getTeamMembers(managerId);

      res.status(200).json({
        status: 'success',
        data: { teamMembers, count: teamMembers.length }
      });
    } catch (error) {
      next(error);
    }
  }

  async getEmployeeStats(req, res, next) {
    try {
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
