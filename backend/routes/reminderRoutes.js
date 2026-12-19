const express = require('express');
const router = express.Router();
const { authenticate } = require('../middlewares/auth');
const reminderController = require('../controllers/reminderController');

router.use(authenticate);

router.get('/', reminderController.getReminders);
router.post('/', reminderController.createReminder);
router.put('/:id/cancel', reminderController.cancelReminder);

module.exports = router;
