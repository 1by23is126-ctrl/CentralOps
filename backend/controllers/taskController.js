const { validationResult } = require('express-validator');
const taskService = require('../services/taskService');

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
      Object.keys(filters).forEach(key => 
        filters[key] === undefined && delete filters[key]
      );

      const tasks = await taskService.getAllTasks(filters);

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

      Object.keys(filters).forEach(key => 
        filters[key] === undefined && delete filters[key]
      );

      const stats = await taskService.getTaskStats(filters);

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
