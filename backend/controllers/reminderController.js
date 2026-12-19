const reminderService = require('../services/reminderService');

const getReminders = async (req, res) => {
  try {
    const reminders = await reminderService.getReminders(req.user);
    res.status(200).json({ status: 'success', data: { reminders } });
  } catch (error) {
    res.status(error.statusCode || 400).json({ status: 'error', message: error.message });
  }
};

const createReminder = async (req, res) => {
  try {
    const reminder = await reminderService.createReminder({
      actor: req.user,
      ...(req.body || {})
    });
    res.status(201).json({ status: 'success', data: { reminder } });
  } catch (error) {
    res.status(error.statusCode || 400).json({ status: 'error', message: error.message });
  }
};

const cancelReminder = async (req, res) => {
  try {
    const reminder = await reminderService.cancelReminder(req.params.id, req.user);
    res.status(200).json({ status: 'success', data: { reminder } });
  } catch (error) {
    res.status(error.statusCode || 400).json({ status: 'error', message: error.message });
  }
};

module.exports = { getReminders, createReminder, cancelReminder };
