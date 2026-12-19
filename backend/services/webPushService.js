const fs = require('fs');
const path = require('path');
const webpush = require('web-push');
const dbService = require('../utils/dbService');

const COLLECTION = 'pushSubscriptions';

class WebPushService {
  constructor() {
    this.configured = false;
    this.publicKey = null;
  }

  _getKeyFilePath() {
    const baseDir = process.env.CENTRALOPS_DATA_DIR
      ? path.dirname(process.env.CENTRALOPS_DATA_DIR)
      : path.join(__dirname, '..', 'config');
    return path.join(baseDir, 'vapidKeys.json');
  }

  ensureConfigured() {
    if (this.configured && this.publicKey) return true;

    let publicKey = process.env.VAPID_PUBLIC_KEY;
    let privateKey = process.env.VAPID_PRIVATE_KEY;
    const subject = process.env.VAPID_SUBJECT || 'mailto:ops@centralops.local';

    if (!publicKey || !privateKey) {
      const keyFile = this._getKeyFilePath();
      try {
        if (fs.existsSync(keyFile)) {
          const parsed = JSON.parse(fs.readFileSync(keyFile, 'utf8'));
          publicKey = parsed.publicKey;
          privateKey = parsed.privateKey;
        }
      } catch (_) {}

      if (!publicKey || !privateKey) {
        const keys = webpush.generateVAPIDKeys();
        publicKey = keys.publicKey;
        privateKey = keys.privateKey;
        try {
          fs.mkdirSync(path.dirname(keyFile), { recursive: true });
          fs.writeFileSync(keyFile, JSON.stringify({ publicKey, privateKey }, null, 2));
        } catch (_) {}
      }
    }

    webpush.setVapidDetails(subject, publicKey, privateKey);
    this.publicKey = publicKey;
    this.configured = true;
    return true;
  }

  getPublicKey() {
    this.ensureConfigured();
    return this.publicKey;
  }

  async subscribe(userId, subscription, userAgent = '') {
    if (!subscription || !subscription.endpoint || !subscription.keys) {
      const err = new Error('Invalid Web Push subscription payload.');
      err.statusCode = 400;
      throw err;
    }

    return dbService.withCollectionLock(COLLECTION, async () => {
      const all = (await dbService._readFileRaw(COLLECTION)) || [];
      const existingIdx = all.findIndex(
        (s) => String(s.userId) === String(userId) && s.endpoint === subscription.endpoint
      );
      const record = {
        id: existingIdx >= 0 ? all[existingIdx].id : `${userId}:${Date.now()}`,
        userId: String(userId),
        endpoint: subscription.endpoint,
        subscription,
        userAgent: String(userAgent || '').slice(0, 200),
        updatedAt: new Date().toISOString(),
        createdAt: existingIdx >= 0 ? all[existingIdx].createdAt : new Date().toISOString()
      };

      if (existingIdx >= 0) all[existingIdx] = record;
      else all.push(record);

      await dbService._writeFileRaw(COLLECTION, all);
      return record;
    });
  }

  async unsubscribe(userId, endpoint) {
    return dbService.withCollectionLock(COLLECTION, async () => {
      const all = (await dbService._readFileRaw(COLLECTION)) || [];
      const filtered = all.filter(
        (s) => !(String(s.userId) === String(userId) && (!endpoint || s.endpoint === endpoint))
      );
      await dbService._writeFileRaw(COLLECTION, filtered);
    });
  }

  async sendNotificationPush(userId, notification) {
    this.ensureConfigured();
    const notificationService = require('./notificationService');
    const prefs = await notificationService.getPreferences(userId);
    const isMandatory = notification.priority === 'critical' || notification.category === 'summon';
    if (!isMandatory && prefs.desktopPushEnabled === false) {
      return { skipped: true, reason: 'user_disabled_desktop_push' };
    }

    const all = (await dbService.readFile(COLLECTION)) || [];
    const userSubs = all.filter((s) => String(s.userId) === String(userId));
    if (userSubs.length === 0) return { sent: 0 };

    const payload = JSON.stringify({
      id: notification.id,
      title: notification.title,
      body: notification.message,
      category: notification.category,
      priority: notification.priority,
      actionUrl: notification.actionUrl || '/alerts',
      requireInteraction: isMandatory
    });

    let sent = 0;
    const expiredEndpoints = [];

    for (const subRec of userSubs) {
      try {
        await webpush.sendNotification(subRec.subscription, payload);
        sent += 1;
      } catch (err) {
        if (err.statusCode === 404 || err.statusCode === 410) {
          expiredEndpoints.push(subRec.endpoint);
        }
      }
    }

    if (expiredEndpoints.length > 0) {
      await dbService.withCollectionLock(COLLECTION, async () => {
        const rows = (await dbService._readFileRaw(COLLECTION)) || [];
        const cleaned = rows.filter(
          (s) => !(String(s.userId) === String(userId) && expiredEndpoints.includes(s.endpoint))
        );
        await dbService._writeFileRaw(COLLECTION, cleaned);
      });
    }

    return { sent };
  }
}

module.exports = new WebPushService();
