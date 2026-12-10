const dbService = require('../utils/dbService');
const bcrypt = require('bcrypt');

const getProfile = async (userId) => {
  const users = await dbService.read('users.json') || [];
  const user = users.find(u => u.id === userId);
  
  if (!user) throw new Error('User not found');
  
  const { password, ...profile } = user;
  return profile;
};

const updateProfile = async (userId, data) => {
  const users = await dbService.read('users.json') || [];
  const index = users.findIndex(u => u.id === userId);
  
  if (index === -1) throw new Error('User not found');
  
  const allowedFields = ['name', 'email', 'phone', 'bio', 'avatar'];
  const updates = {};
  allowedFields.forEach(field => {
    if (data[field] !== undefined) updates[field] = data[field];
  });
  
  users[index] = { ...users[index], ...updates, updatedAt: new Date().toISOString() };
  await dbService.write('users.json', users);
  
  const { password, ...profile } = users[index];
  return profile;
};

const changePassword = async (userId, data) => {
  const { currentPassword, newPassword } = data;
  const users = await dbService.read('users.json') || [];
  const index = users.findIndex(u => u.id === userId);
  
  if (index === -1) throw new Error('User not found');
  
  const isValid = await bcrypt.compare(currentPassword, users[index].password);
  if (!isValid) throw new Error('Current password is incorrect');
  
  users[index].password = await bcrypt.hash(newPassword, 10);
  users[index].updatedAt = new Date().toISOString();
  await dbService.write('users.json', users);
};

const getActivity = async (userId) => {
  const logs = await dbService.read('auditLogs.json') || [];
  return logs
    .filter(log => log.performedBy === userId)
    .sort((a, b) => new Date(b.timestamp || b.createdAt) - new Date(a.timestamp || a.createdAt))
    .slice(0, 20);
};

module.exports = { getProfile, updateProfile, changePassword, getActivity };
