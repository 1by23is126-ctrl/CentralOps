const express = require('express');
const automationController = require('../controllers/automationController');
const { authenticate, authorize } = require('../middlewares/auth');

const router = express.Router();

router.use(authenticate);

router.get('/metadata', authorize('admin', 'manager'), automationController.getMetadata);
router.get('/kill-switch', automationController.getKillSwitch);
router.put('/kill-switch', authorize('admin'), automationController.updateKillSwitch);

router.get('/runs', authorize('admin', 'manager'), automationController.listRuns);
router.post('/runs/:runId/approve', authorize('admin', 'manager'), automationController.approveRun);
router.post('/runs/:runId/reject', authorize('admin', 'manager'), automationController.rejectRun);

router.get('/', authorize('admin', 'manager'), automationController.listRules);
router.post('/', authorize('admin', 'manager'), automationController.createRule);
router.get('/:id', authorize('admin', 'manager'), automationController.getRuleById);
router.put('/:id', authorize('admin', 'manager'), automationController.updateRule);
router.put('/:id/toggle', authorize('admin', 'manager'), automationController.toggleRule);
router.post('/:id/run', authorize('admin', 'manager'), automationController.runRuleNow);
router.delete('/:id', authorize('admin', 'manager'), automationController.deleteRule);

module.exports = router;
