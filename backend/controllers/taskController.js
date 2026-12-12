const { validationResult } = require('express-validator');
const taskService = require('../services/taskService');
const scopedContextService = require('../services/ai/scopedContextService');

const EMPLOYEE_ALLOWED_TASK_FIELDS = new Set(['status', 'progress', 'actualHours', 'comments', 'tags']);

class TaskController {
  async createTask(req, res, next) {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          status: 'error',
          errors: errors.array()
        });
      }

      if (req.user.role === 'manager') {
        const scoped = await scopedContextService.loadScopedWorkspaceData(req.user);
        const allowedEmpIds = new Set(scoped.employees.map((e) => String(e.userId)));
        if (!allowedEmpIds.has(String(req.body.assignedTo))) {
          return res.status(403).json({
            status: 'error',
            message: 'Managers can only assign tasks to employees within their managed team'
          });
        }
      }

      const task = await taskService.createTask(req.body, req.user.id);

      res.status(201).json({
        status: 'success',
        message: 'Task created successfully',
        data: { task }
      });
    } catch (error) {
      next(error);
    }
  }

  async getAllTasks(req, res, next) {
    try {
      const filters = {
        assignedTo: req.query.assignedTo,
        assignedBy: req.query.assignedBy,
        status: req.query.status,
        priority: req.query.priority,
        projectName: req.query.projectName
      };

      // Remove undefined filters
      Object.keys(filters).forEach((key) => filters[key] === undefined && delete filters[key]);

      if (req.user.role === 'employee') {
        filters.assignedTo = String(req.user.id);
      }

      let tasks = await taskService.getAllTasks(filters);

      if (req.user.role === 'manager') {
        const scoped = await scopedContextService.loadScopedWorkspaceData(req.user);
        const allowedTaskIds = new Set(scoped.tasks.map((t) => String(t.id)));
        tasks = tasks.filter((t) => allowedTaskIds.has(String(t.id)));
      }

      res.status(200).json({
        status: 'success',
        data: { tasks, count: tasks.length }
      });
    } catch (error) {
      next(error);
    }
  }

  async getTaskById(req, res, next) {
    try {
      const { id } = req.params;
      const task = await taskService.getTaskById(id);

      if (req.user.role === 'employee' && String(task.assignedTo) !== String(req.user.id)) {
        return res.status(403).json({
          status: 'error',
          message: 'Employees can only view tasks assigned to themselves'
        });
      }

      if (req.user.role === 'manager') {
        const scoped = await scopedContextService.loadScopedWorkspaceData(req.user);
        const allowedTaskIds = new Set(scoped.tasks.map((t) => String(t.id)));
        if (!allowedTaskIds.has(String(task.id))) {
          return res.status(403).json({
            status: 'error',
            message: 'You can only view tasks within your managed team scope'
          });
        }
      }

      res.status(200).json({
        status: 'success',
        data: { task }
      });
    } catch (error) {
      next(error);
    }
  }

  async updateTask(req, res, next) {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          status: 'error',
          errors: errors.array()
        });
      }

      const { id } = req.params;
      const existing = await taskService.getTaskById(id);

      if (req.user.role === 'employee') {
        if (String(existing.assignedTo) !== String(req.user.id)) {
          return res.status(403).json({
            status: 'error',
            message: 'Employees can only update tasks assigned to themselves'
          });
        }
        const disallowedKeys = Object.keys(req.body || {}).filter(
          (k) => !EMPLOYEE_ALLOWED_TASK_FIELDS.has(k) && req.body[k] !== undefined
        );
        if (disallowedKeys.length > 0) {
          return res.status(403).json({
            status: 'error',
            message: `Employees cannot modify restricted task fields: ${disallowedKeys.join(', ')}`
          });
        }
      } else if (req.user.role === 'manager') {
        const scoped = await scopedContextService.loadScopedWorkspaceData(req.user);
        const allowedTaskIds = new Set(scoped.tasks.map((t) => String(t.id)));
        if (!allowedTaskIds.has(String(id))) {
          return res.status(403).json({
            status: 'error',
            message: 'You can only update tasks within your managed team scope'
          });
        }
        if (req.body.assignedTo) {
          const allowedEmpIds = new Set(scoped.employees.map((e) => String(e.userId)));
          if (!allowedEmpIds.has(String(req.body.assignedTo))) {
            return res.status(403).json({
              status: 'error',
              message: 'Managers can only assign tasks to employees within their managed team'
            });
          }
        }
      }

      const task = await taskService.updateTask(id, req.body, req.user.id);

      res.status(200).json({
        status: 'success',
        message: 'Task updated successfully',
        data: { task }
      });
    } catch (error) {
      next(error);
    }
  }

  async deleteTask(req, res, next) {
    try {
      const { id } = req.params;

      if (req.user.role === 'manager') {
        const scoped = await scopedContextService.loadScopedWorkspaceData(req.user);
        const allowedTaskIds = new Set(scoped.tasks.map((t) => String(t.id)));
        if (!allowedTaskIds.has(String(id))) {
          return res.status(403).json({
            status: 'error',
            message: 'You can only delete tasks within your managed team scope'
          });
        }
      }

      await taskService.deleteTask(id, req.user.id);

      res.status(200).json({
        status: 'success',
        message: 'Task deleted successfully'
      });
    } catch (error) {
      next(error);
    }
  }

  async getTaskStats(req, res, next) {
    try {
      const filters = {
        assignedTo: req.query.assignedTo,
        projectName: req.query.projectName
      };

      Object.keys(filters).forEach((key) => filters[key] === undefined && delete filters[key]);

      if (req.user.role === 'employee') {
        filters.assignedTo = String(req.user.id);
      }

      let stats;
      if (req.user.role === 'manager') {
        const scoped = await scopedContextService.loadScopedWorkspaceData(req.user);
        let tasks = scoped.tasks || [];
        if (filters.assignedTo) tasks = tasks.filter((t) => String(t.assignedTo) === String(filters.assignedTo));
        if (filters.projectName) tasks = tasks.filter((t) => t.projectName === filters.projectName);
        stats = taskService.computeStatsFromTasks(tasks);
      } else {
        stats = await taskService.getTaskStats(filters);
      }

      res.status(200).json({
        status: 'success',
        data: { stats }
      });
    } catch (error) {
      next(error);
    }
  }

  async runAIAnalysis(req, res, next) {
    try {
      const result = await taskService.runAIAnalysis();

      res.status(200).json({
        status: 'success',
        data: result
      });
    } catch (error) {
      next(error);
    }
  }
}

module.exports = new TaskController();
