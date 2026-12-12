const dbService = require('../utils/dbService');
const authService = require('./authService');

const getProfile = async (userId) => {
  const user = await dbService.findById('users', userId);
  if (!user) throw new Error('User not found');

  const { password, ...profile } = user;
  return profile;
};

const updateProfile = async (userId, data) => {
  // Email changes require admin workflow / verification; self-profile allows only non-privileged display fields
  const allowedFields = ['name', 'phone', 'bio', 'avatar'];

  return dbService.mutate('users', (users) => {
    const index = users.findIndex((u) => String(u.id) === String(userId));
    if (index === -1) throw new Error('User not found');

    const updates = {};
    allowedFields.forEach((field) => {
      if (data[field] !== undefined) updates[field] = data[field];
    });

    users[index] = {
      ...users[index],
      ...updates,
      id: users[index].id,
      role: users[index].role,
      isActive: users[index].isActive,
      updatedAt: new Date().toISOString()
    };

    const { password, ...profile } = users[index];
    return { nextRecords: users, result: profile };
  });
};

const changePassword = async (userId, data) => {
  const { currentPassword, newPassword } = data || {};
  return authService.changePassword(userId, currentPassword, newPassword);
};

const getActivity = async (userId) => {
  const logs = await dbService.findAll('auditLogs');
  return logs
    .filter((log) => String(log.performedBy) === String(userId))
    .sort((a, b) => new Date(b.timestamp || b.createdAt) - new Date(a.timestamp || a.createdAt))
    .slice(0, 20);
};

module.exports = { getProfile, updateProfile, changePassword, getActivity };
