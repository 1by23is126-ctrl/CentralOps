const express = require('express');
const auditController = require('../controllers/auditController');
const { authenticate, authorize } = require('../middlewares/auth');

const router = express.Router();

// All audit routes require admin access
router.use(authenticate);
router.use(authorize('admin'));

router.get('/', auditController.getAuditLogs);
router.get('/recent', auditController.getRecentActivity);
router.get('/user/:userId', auditController.getUserActivity);

module.exports = router;
