const express = require('express');
const { body } = require('express-validator');
const employeeController = require('../controllers/employeeController');
const { authenticate, authorize } = require('../middlewares/auth');

const router = express.Router();

// Validation rules
const createEmployeeValidation = [
  body('name').trim().notEmpty().withMessage('Name is required'),
  body('email').isEmail().normalizeEmail().withMessage('Valid email is required'),
  body('department').trim().notEmpty().withMessage('Department is required'),
  body('position').trim().notEmpty().withMessage('Position is required'),
  body('role').optional().isIn(['admin', 'manager', 'employee']).withMessage('Invalid role')
];

const updateEmployeeValidation = [
  body('name').optional().trim().notEmpty().withMessage('Name cannot be empty'),
  body('email').optional().isEmail().normalizeEmail().withMessage('Valid email required'),
  body('department').optional().trim().notEmpty().withMessage('Department cannot be empty'),
  body('position').optional().trim().notEmpty().withMessage('Position cannot be empty')
];

// All routes require authentication
router.use(authenticate);

// Routes
router.get('/stats', authorize('admin', 'manager'), employeeController.getEmployeeStats);
router.get('/team/:managerId', authorize('admin', 'manager'), employeeController.getTeamMembers);
router.get('/', authorize('admin', 'manager'), employeeController.getAllEmployees);
router.get('/:id', employeeController.getEmployeeById);
router.post('/', authorize('admin', 'manager'), createEmployeeValidation, employeeController.createEmployee);
router.put('/:id', authorize('admin', 'manager'), updateEmployeeValidation, employeeController.updateEmployee);
router.delete('/:id', authorize('admin'), employeeController.deleteEmployee);

module.exports = router;
