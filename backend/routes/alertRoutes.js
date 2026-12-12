const express = require('express');
const { body } = require('express-validator');
const alertController = require('../controllers/alertController');
const { authenticate, authorize } = require('../middlewares/auth');

const router = express.Router();

const createAlertValidation = [
  body('title').trim().notEmpty().withMessage('Title is required').isLength({ max: 200 }).withMessage('Title must be 200 characters or fewer'),
  body('message').trim().notEmpty().withMessage('Details / message are required').isLength({ max: 4000 }).withMessage('Message must be 4000 characters or fewer'),
  body('severity').optional().isIn(['low', 'medium', 'high', 'critical']).withMessage('Severity must be low, medium, high, or critical'),
  body('type').optional().trim().notEmpty().withMessage('Type cannot be empty')
];

// All routes require authentication
router.use(authenticate);

router.post('/', authorize('admin', 'manager'), createAlertValidation, alertController.createAlert);
router.get('/', alertController.getAlerts);
router.get('/active', alertController.getActiveAlerts);
router.get('/stats', authorize('admin', 'manager'), alertController.getAlertStats);
router.put('/:id/acknowledge', alertController.acknowledgeAlert);
router.put('/:id/resolve', authorize('admin', 'manager'), alertController.resolveAlert);
router.delete('/:id', authorize('admin'), alertController.deleteAlert);

module.exports = router;
