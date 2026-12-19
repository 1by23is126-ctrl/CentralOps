const notificationService = require('../services/notificationService');

const getNotifications = async (req, res) => {
  try {
    const filters = {
      category: req.query.category,
      priority: req.query.priority,
      unreadOnly: req.query.unreadOnly === 'true',
      includeArchived: req.query.includeArchived === 'true',
      search: req.query.search
    };
    const notifications = await notificationService.getNotifications(req.user.id, filters);
    res.status(200).json({ status: 'success', data: { notifications } });
  } catch (error) {
    res.status(error.statusCode || 400).json({ status: 'error', message: error.message });
  }
};

const getUnreadCount = async (req, res) => {
  try {
    const count = await notificationService.getUnreadCount(req.user.id);
    res.status(200).json({ status: 'success', data: { count } });
  } catch (error) {
    res.status(error.statusCode || 400).json({ status: 'error', message: error.message });
  }
};

const markAsRead = async (req, res) => {
  try {
    const notification = await notificationService.markAsRead(req.params.id, req.user.id);
    res.status(200).json({ status: 'success', message: 'Notification marked as read', data: { notification } });
  } catch (error) {
    res.status(error.statusCode || 400).json({ status: 'error', message: error.message });
  }
};

const markDelivered = async (req, res) => {
  try {
    const notification = await notificationService.markDelivered(req.params.id, req.user.id);
    res.status(200).json({ status: 'success', data: { notification } });
  } catch (error) {
    res.status(error.statusCode || 400).json({ status: 'error', message: error.message });
  }
};

const markSeen = async (req, res) => {
  try {
    const notification = await notificationService.markSeen(req.params.id, req.user.id);
    res.status(200).json({ status: 'success', data: { notification } });
  } catch (error) {
    res.status(error.statusCode || 400).json({ status: 'error', message: error.message });
  }
};

const acknowledgeNotification = async (req, res) => {
  try {
    const notification = await notificationService.acknowledgeNotification(
      req.params.id,
      req.user.id,
      req.body?.response || null
    );
    res.status(200).json({ status: 'success', message: 'Notification acknowledged', data: { notification } });
  } catch (error) {
    res.status(error.statusCode || 400).json({ status: 'error', message: error.message });
  }
};

const markAllAsRead = async (req, res) => {
  try {
    await notificationService.markAllAsRead(req.user.id);
    res.status(200).json({ status: 'success', message: 'All notifications marked as read' });
  } catch (error) {
    res.status(error.statusCode || 400).json({ status: 'error', message: error.message });
  }
};

const archiveNotification = async (req, res) => {
  try {
    const notification = await notificationService.archiveNotification(req.params.id, req.user.id);
    res.status(200).json({ status: 'success', message: 'Notification archived', data: { notification } });
  } catch (error) {
    res.status(error.statusCode || 400).json({ status: 'error', message: error.message });
  }
};

const deleteNotification = async (req, res) => {
  try {
    await notificationService.deleteNotification(req.params.id, req.user.id);
    res.status(200).json({ status: 'success', message: 'Notification deleted' });
  } catch (error) {
    res.status(error.statusCode || 400).json({ status: 'error', message: error.message });
  }
};

const clearHistory = async (req, res) => {
  try {
    const onlyRead = req.query.onlyRead !== 'false';
    const result = await notificationService.clearHistory(req.user.id, { onlyRead });
    res.status(200).json({ status: 'success', data: result });
  } catch (error) {
    res.status(error.statusCode || 400).json({ status: 'error', message: error.message });
  }
};

const getPreferences = async (req, res) => {
  try {
    const preferences = await notificationService.getPreferences(req.user.id);
    res.status(200).json({ status: 'success', data: { preferences } });
  } catch (error) {
    res.status(error.statusCode || 400).json({ status: 'error', message: error.message });
  }
};

const updatePreferences = async (req, res) => {
  try {
    const preferences = await notificationService.updatePreferences(req.user.id, req.body || {});
    res.status(200).json({ status: 'success', data: { preferences } });
  } catch (error) {
    res.status(error.statusCode || 400).json({ status: 'error', message: error.message });
  }
};

const sendTargetedNotification = async (req, res) => {
  try {
    const result = await notificationService.sendTargetedNotification({
      actor: req.user,
      ...(req.body || {})
    });
    res.status(201).json({ status: 'success', data: result });
  } catch (error) {
    res.status(error.statusCode || 400).json({ status: 'error', message: error.message });
  }
};

const getDeliveryStats = async (req, res) => {
  try {
    const stats = await notificationService.getDeliveryStats(req.user);
    res.status(200).json({ status: 'success', data: { stats } });
  } catch (error) {
    res.status(error.statusCode || 400).json({ status: 'error', message: error.message });
  }
};

const getAuditTrail = async (req, res) => {
  try {
    const logs = await notificationService.getNotificationAuditTrail(req.user);
    res.status(200).json({ status: 'success', data: { logs } });
  } catch (error) {
    res.status(error.statusCode || 400).json({ status: 'error', message: error.message });
  }
};

module.exports = {
  getNotifications,
  getUnreadCount,
  markAsRead,
  markDelivered,
  markSeen,
  acknowledgeNotification,
  markAllAsRead,
  archiveNotification,
  deleteNotification,
  clearHistory,
  getPreferences,
  updatePreferences,
  sendTargetedNotification,
  getDeliveryStats,
  getAuditTrail
};
