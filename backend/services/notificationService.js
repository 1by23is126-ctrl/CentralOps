const dbService = require('../utils/dbService');
const { v4: uuidv4 } = require('uuid');

const COLLECTION = 'notifications';

const buildNotification = (userId, data) => ({
  id: uuidv4(),
  userId,
  type: data.type || 'info',
  title: data.title,
  message: data.message,
  category: data.category || 'general',
  priority: data.priority || 'normal',
  read: false,
  createdAt: new Date().toISOString()
});

const createNotification = async (userId, data) => {
  return dbService.withCollectionLock(COLLECTION, async () => {
    const notifications = (await dbService._readFileRaw(COLLECTION)) || [];
    const notification = buildNotification(userId, data);
    notifications.push(notification);
    await dbService._writeFileRaw(COLLECTION, notifications);
    return notification;
  });
};

const createNotificationsForUsers = async (userIds, data) => {
  const uniqueIds = [...new Set((userIds || []).filter(Boolean))];
  if (uniqueIds.length === 0) return [];

  return dbService.withCollectionLock(COLLECTION, async () => {
    const notifications = (await dbService._readFileRaw(COLLECTION)) || [];
    const created = uniqueIds.map((uid) => buildNotification(uid, data));
    notifications.push(...created);
    await dbService._writeFileRaw(COLLECTION, notifications);
    return created;
  });
};

const getNotifications = async (userId) => {
  const notifications = (await dbService.readFile(COLLECTION)) || [];
  return notifications
    .filter((n) => String(n.userId) === String(userId))
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
};

const getUnreadCount = async (userId) => {
  const notifications = (await dbService.readFile(COLLECTION)) || [];
  return notifications.filter((n) => String(n.userId) === String(userId) && !n.read).length;
};

const markAsRead = async (id, userId) => {
  return dbService.withCollectionLock(COLLECTION, async () => {
    const notifications = (await dbService._readFileRaw(COLLECTION)) || [];
    const index = notifications.findIndex(
      (n) => String(n.id) === String(id) && String(n.userId) === String(userId)
    );

    if (index === -1) {
      const error = new Error('Notification not found');
      error.statusCode = 404;
      throw error;
    }

    notifications[index].read = true;
    notifications[index].readAt = new Date().toISOString();
    await dbService._writeFileRaw(COLLECTION, notifications);
    return notifications[index];
  });
};

const markAllAsRead = async (userId) => {
  return dbService.withCollectionLock(COLLECTION, async () => {
    const notifications = (await dbService._readFileRaw(COLLECTION)) || [];
    const now = new Date().toISOString();
    const updated = notifications.map((n) =>
      String(n.userId) === String(userId) && !n.read
        ? { ...n, read: true, readAt: now }
        : n
    );
    await dbService._writeFileRaw(COLLECTION, updated);
  });
};

const deleteNotification = async (id, userId) => {
  return dbService.withCollectionLock(COLLECTION, async () => {
    const notifications = (await dbService._readFileRaw(COLLECTION)) || [];
    const filtered = notifications.filter(
      (n) => !(String(n.id) === String(id) && String(n.userId) === String(userId))
    );
    await dbService._writeFileRaw(COLLECTION, filtered);
  });
};

module.exports = {
  createNotification,
  createNotificationsForUsers,
  getNotifications,
  getUnreadCount,
  markAsRead,
  markAllAsRead,
  deleteNotification
};
