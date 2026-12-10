const express = require('express');
const analyticsController = require('../controllers/analyticsController');
const { authenticate, authorize } = require('../middlewares/auth');

const router = express.Router();

router.use(authenticate);

router.get('/dashboard', analyticsController.getDashboard);
router.get('/health', authorize('admin'), analyticsController.getSystemHealth);

module.exports = router;
