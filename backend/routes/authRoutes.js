const express = require('express');
const { body } = require('express-validator');
const authController = require('../controllers/authController');
const { authenticate, authorize } = require('../middlewares/auth');
const { loginLimiter } = require('../middlewares/rateLimiter');

const router = express.Router();

const registerValidation = [
  body('name').trim().notEmpty().withMessage('Name is required'),
  body('email').isEmail().normalizeEmail().withMessage('Valid email is required'),
  body('password').isLength({ min: 8 }).withMessage('Password must be at least 8 characters')
];

const adminCreateUserValidation = [
  body('name').trim().notEmpty().withMessage('Name is required'),
  body('email').isEmail().normalizeEmail().withMessage('Valid email is required'),
  body('password').isLength({ min: 8 }).withMessage('Password must be at least 8 characters'),
  body('role').optional().isIn(['admin', 'manager', 'employee']).withMessage('Invalid role')
];

const loginValidation = [
  body('email').isEmail().normalizeEmail().withMessage('Valid email is required'),
  body('password').notEmpty().withMessage('Password is required')
];

const changePasswordValidation = [
  body('oldPassword').notEmpty().withMessage('Current password is required'),
  body('newPassword').isLength({ min: 8 }).withMessage('New password must be at least 8 characters')
];

const demoLoginValidation = [
  body('role')
    .trim()
    .toLowerCase()
    .isIn(['admin', 'manager', 'employee'])
    .withMessage('Valid demo role is required (admin, manager, or employee)')
];

// Public auth routes with strict brute-force rate limiting
router.get('/quick-access-config', authController.getQuickAccessConfig);
router.post('/demo-login', loginLimiter, demoLoginValidation, authController.demoLogin);
router.post('/register', loginLimiter, registerValidation, authController.register);
router.post('/login', loginLimiter, loginValidation, authController.login);
router.post('/refresh', loginLimiter, authController.refreshToken);

// Authenticated session & user management routes
router.post('/logout', authenticate, authController.logout);
router.post('/logout-all', authenticate, authController.logoutAll);
router.post('/users', authenticate, authorize('admin'), adminCreateUserValidation, authController.createUserByAdmin);
router.get('/profile', authenticate, authController.getProfile);
router.put('/change-password', authenticate, changePasswordValidation, authController.changePassword);

module.exports = router;
