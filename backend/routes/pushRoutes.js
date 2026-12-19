const express = require('express');
const router = express.Router();
const { authenticate } = require('../middlewares/auth');
const webPushService = require('../services/webPushService');

router.use(authenticate);

router.get('/vapid-public-key', (req, res) => {
  try {
    const publicKey = webPushService.getPublicKey();
    res.status(200).json({ status: 'success', data: { publicKey } });
  } catch (error) {
    res.status(500).json({ status: 'error', message: error.message });
  }
});

router.post('/subscribe', async (req, res) => {
  try {
    const record = await webPushService.subscribe(
      req.user.id,
      req.body?.subscription,
      req.headers['user-agent']
    );
    res.status(201).json({ status: 'success', data: { subscriptionId: record.id } });
  } catch (error) {
    res.status(error.statusCode || 400).json({ status: 'error', message: error.message });
  }
});

router.post('/unsubscribe', async (req, res) => {
  try {
    await webPushService.unsubscribe(req.user.id, req.body?.endpoint);
    res.status(200).json({ status: 'success', message: 'Unsubscribed from push notifications' });
  } catch (error) {
    res.status(error.statusCode || 400).json({ status: 'error', message: error.message });
  }
});

module.exports = router;
