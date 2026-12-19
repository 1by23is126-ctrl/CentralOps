const express = require('express');
const router = express.Router();
const { authenticate, authorize } = require('../middlewares/auth');
const notificationController = require('../controllers/notificationController');

router.use(authenticate);

router.get('/', notificationController.getNotifications);
router.get('/unread-count', notificationController.getUnreadCount);
router.get('/preferences', notificationController.getPreferences);
router.put('/preferences', notificationController.updatePreferences);

router.get('/stats', authorize('admin', 'manager'), notificationController.getDeliveryStats);
router.get('/audit', authorize('admin', 'manager'), notificationController.getAuditTrail);
router.post('/send', authorize('admin', 'manager'), notificationController.sendTargetedNotification);

router.put('/mark-all-read', notificationController.markAllAsRead);
router.delete('/clear', notificationController.clearHistory);
router.put('/:id/read', notificationController.markAsRead);
router.put('/:id/delivered', notificationController.markDelivered);
router.put('/:id/seen', notificationController.markSeen);
router.put('/:id/acknowledge', notificationController.acknowledgeNotification);
router.put('/:id/archive', notificationController.archiveNotification);
router.delete('/:id', notificationController.deleteNotification);

module.exports = router;
