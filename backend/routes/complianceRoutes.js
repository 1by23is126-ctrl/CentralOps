const express = require('express');
const { body } = require('express-validator');
const complianceController = require('../controllers/complianceController');
const { authenticate, authorize } = require('../middlewares/auth');

const router = express.Router();

const createPolicyValidation = [
  body('title').trim().notEmpty().withMessage('Title is required'),
  body('description').trim().notEmpty().withMessage('Description is required'),
  body('category').trim().notEmpty().withMessage('Category is required'),
  body('content').trim().notEmpty().withMessage('Content is required'),
  body('effectiveDate').isISO8601().toDate().withMessage('Valid effective date is required')
];

router.use(authenticate);

router.get('/my-status', complianceController.getMyComplianceStatus);
router.get('/stats', authorize('admin', 'manager'), complianceController.getComplianceStats);
router.get('/report', authorize('admin', 'manager'), complianceController.getComplianceReport);
router.post('/check', authorize('admin'), complianceController.checkCompliance);
router.get('/', complianceController.getAllPolicies);
router.get('/:id', complianceController.getPolicyById);
router.post('/', authorize('admin'), createPolicyValidation, complianceController.createPolicy);
router.put('/:id', authorize('admin'), complianceController.updatePolicy);
router.post('/:id/acknowledge', complianceController.acknowledgePolicy);
router.delete('/:id', authorize('admin'), complianceController.deletePolicy);

module.exports = router;
