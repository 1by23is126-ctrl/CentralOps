const express = require('express');
const { body } = require('express-validator');
const taskController = require('../controllers/taskController');
const { authenticate, authorize } = require('../middlewares/auth');

const router = express.Router();

// Validation rules
const createTaskValidation = [
  body('title').trim().notEmpty().withMessage('Title is required'),
  body('description').trim().notEmpty().withMessage('Description is required'),
  body('assignedTo').trim().notEmpty().withMessage('Task must be assigned to someone'),
  body('deadline').isISO8601().withMessage('Valid deadline date is required'),
  body('priority').optional().isIn(['low', 'medium', 'high', 'critical']).withMessage('Invalid priority'),
  body('status').optional().isIn(['pending', 'in-progress', 'in-review', 'blocked', 'overdue', 'completed', 'cancelled']).withMessage('Invalid status')
];

const updateTaskValidation = [
  body('title').optional().trim().notEmpty().withMessage('Title cannot be empty'),
  body('description').optional().trim().notEmpty().withMessage('Description cannot be empty'),
  body('priority').optional().isIn(['low', 'medium', 'high', 'critical']).withMessage('Invalid priority'),
  body('status').optional().isIn(['pending', 'in-progress', 'in-review', 'blocked', 'overdue', 'completed', 'cancelled']).withMessage('Invalid status')
];

// All routes require authentication
router.use(authenticate);

// Routes
router.get('/stats', taskController.getTaskStats);
router.post('/ai-analysis', authorize('admin', 'manager'), taskController.runAIAnalysis);
router.get('/', taskController.getAllTasks);
router.get('/:id', taskController.getTaskById);
router.post('/', authorize('admin', 'manager'), createTaskValidation, taskController.createTask);
router.put('/:id', updateTaskValidation, taskController.updateTask);
router.delete('/:id', authorize('admin', 'manager'), taskController.deleteTask);

module.exports = router;
