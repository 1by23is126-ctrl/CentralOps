const express = require('express');
const router = express.Router();
const { authenticate, authorize } = require('../middlewares/auth');
const summonController = require('../controllers/summonController');

router.use(authenticate);

router.post('/', authorize('admin', 'manager'), summonController.createSummon);
router.get('/sent', authorize('admin', 'manager'), summonController.getSentSummons);
router.get('/received', summonController.getReceivedSummons);
router.get('/active', summonController.getActiveSummons);

router.put('/:id/seen', summonController.markSeen);
router.put('/:id/respond', summonController.respondToSummon);
router.post('/:id/resend', authorize('admin', 'manager'), summonController.resendSummon);

module.exports = router;
