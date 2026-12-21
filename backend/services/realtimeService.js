const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const { getAccessTokenSecret } = require('../utils/jwtConfig');
const authService = require('./authService');
const dbService = require('../utils/dbService');

class RealtimeService {
  constructor() {
    this.io = null;
    this.onlineUsers = new Map(); // userId -> Set<socketId>
    this.socketHandlers = new Map();
    this.redisInitialized = false;
  }

  /**
   * Initialize Socket.IO on an HTTP server with JWT auth, user/department/org rooms,
   * optional Redis adapter for multi-instance deployments, and reconnect recovery.
   */
  init(httpServer, { isOriginAllowed } = {}) {
    if (this.io) return this.io;

    const io = new Server(httpServer, {
      cors: {
        origin: (origin, callback) => {
          if (typeof isOriginAllowed === 'function') {
            return callback(null, isOriginAllowed(origin));
          }
          return callback(null, true);
        },
        credentials: true,
        methods: ['GET', 'POST']
      },
      pingTimeout: 20000,
      pingInterval: 25000,
      transports: ['websocket', 'polling']
    });

    this._setupOptionalRedisAdapter(io);

    // Authenticated WebSocket middleware
    io.use(async (socket, next) => {
      try {
        const rawCookieHeader = String(socket.handshake.headers?.cookie || '');
        const cookieMatch = rawCookieHeader.match(/(?:^|;\s*)co_access_token=([^;]+)/);
        const cookieToken = cookieMatch ? decodeURIComponent(cookieMatch[1]) : '';
        const rawAuth =
          socket.handshake.auth?.token ||
          socket.handshake.headers?.authorization ||
          socket.handshake.query?.token ||
          cookieToken ||
          '';
        const token = String(rawAuth).replace(/^Bearer\s+/i, '').trim();
        if (!token) {
          return next(new Error('Authentication token required'));
        }

        const decoded = jwt.verify(token, getAccessTokenSecret());
        const user = await authService.getUserById(decoded.userId);
        if (!user || !user.isActive) {
          return next(new Error('Invalid or inactive user'));
        }

        const currentTv = authService.getUserTokenVersion(user);
        const tokenTv = Number.isInteger(decoded.tv) ? decoded.tv : 0;
        if (tokenTv !== currentTv) {
          return next(new Error('Session expired'));
        }

        if (decoded.jti && (await authService.isAccessTokenRevoked(decoded.jti))) {
          return next(new Error('Token revoked'));
        }

        const employees = (await dbService.findAll('employees')) || [];
        const emp = employees.find((e) => String(e.userId) === String(user.id));

        socket.user = {
          id: String(user.id),
          name: user.name,
          email: user.email,
          role: user.role,
          department: emp?.department || null,
          employeeId: emp?.employeeId || null
        };
        return next();
      } catch (err) {
        return next(new Error('Authentication failed'));
      }
    });

    io.on('connection', async (socket) => {
      const user = socket.user;
      const uid = String(user.id);

      // Track active connections
      if (!this.onlineUsers.has(uid)) {
        this.onlineUsers.set(uid, new Set());
      }
      this.onlineUsers.get(uid).add(socket.id);

      // Join user, role, department, and organization rooms
      socket.join(`user:${uid}`);
      if (user.role) socket.join(`role:${user.role}`);
      if (user.department) {
        socket.join(`department:${String(user.department).trim().toLowerCase()}`);
      }
      socket.join('org:all');

      socket.emit('presence:connected', {
        userId: uid,
        role: user.role,
        department: user.department,
        activeConnections: this.onlineUsers.get(uid).size,
        serverTime: new Date().toISOString()
      });

      // Broadcast presence update to managers/admins
      this._emitPresenceChange(uid, true);

      // Deliver missed / unacknowledged notifications on connect/reconnect
      try {
        const notificationService = require('./notificationService');
        const pending = await notificationService.getPendingForRecovery(uid);
        if (pending.length > 0) {
          socket.emit('notifications:missed', { notifications: pending });
        }
      } catch (err) {
        console.error('[RealtimeService] Missed notification recovery error:', err.message);
      }

      // Deliver any active pending summons on connect/reconnect
      try {
        const summonService = require('./summonService');
        const activeSummons = await summonService.getActiveSummonsForRecipient(uid);
        if (activeSummons.length > 0) {
          socket.emit('summons:pending', { summons: activeSummons });
        }
      } catch (err) {
        // summonService may not be loaded yet during partial tests
      }

      // Delivery / Seen / Acknowledgement events from client
      socket.on('notification:delivered', async (payload = {}) => {
        if (!payload.notificationId) return;
        try {
          const notificationService = require('./notificationService');
          await notificationService.markDelivered(payload.notificationId, uid, socket.id);
        } catch (_) {}
      });

      socket.on('notification:seen', async (payload = {}) => {
        if (!payload.notificationId) return;
        try {
          const notificationService = require('./notificationService');
          await notificationService.markSeen(payload.notificationId, uid);
        } catch (_) {}
      });

      socket.on('notification:ack', async (payload = {}, cb) => {
        if (!payload.notificationId) return;
        try {
          const notificationService = require('./notificationService');
          const updated = await notificationService.acknowledgeNotification(
            payload.notificationId,
            uid,
            payload.response || null
          );
          if (typeof cb === 'function') cb({ status: 'ok', notification: updated });
        } catch (err) {
          if (typeof cb === 'function') cb({ status: 'error', message: err.message });
        }
      });

      socket.on('notifications:sync', async (payload = {}, cb) => {
        try {
          const notificationService = require('./notificationService');
          const missed = await notificationService.getMissedSince(uid, payload.since || null);
          if (typeof cb === 'function') cb({ status: 'ok', notifications: missed });
          else socket.emit('notifications:missed', { notifications: missed });
        } catch (err) {
          if (typeof cb === 'function') cb({ status: 'error', message: err.message });
        }
      });

      socket.on('summon:seen', async (payload = {}) => {
        if (!payload.summonId) return;
        try {
          const summonService = require('./summonService');
          await summonService.markSummonSeen(payload.summonId, uid);
        } catch (_) {}
      });

      socket.on('summon:respond', async (payload = {}, cb) => {
        if (!payload.summonId || !payload.status) return;
        try {
          const summonService = require('./summonService');
          const updated = await summonService.respondToSummon(payload.summonId, user, {
            status: payload.status,
            note: payload.note || ''
          });
          if (typeof cb === 'function') cb({ status: 'ok', summon: updated });
        } catch (err) {
          if (typeof cb === 'function') cb({ status: 'error', message: err.message });
        }
      });

      socket.on('disconnect', () => {
        const set = this.onlineUsers.get(uid);
        if (set) {
          set.delete(socket.id);
          if (set.size === 0) {
            this.onlineUsers.delete(uid);
            this._emitPresenceChange(uid, false);
          }
        }
      });
    });

    this.io = io;
    return io;
  }

  async _setupOptionalRedisAdapter(io) {
    if (this.redisInitialized || !process.env.REDIS_URL) return;
    this.redisInitialized = true;
    try {
      const { createAdapter } = require('@socket.io/redis-adapter');
      const { createClient } = require('redis');
      const pubClient = createClient({ url: process.env.REDIS_URL });
      const subClient = pubClient.duplicate();
      await Promise.all([pubClient.connect(), subClient.connect()]);
      io.adapter(createAdapter(pubClient, subClient));
      console.log('✅ Socket.IO Redis adapter connected');
    } catch (err) {
      console.warn('⚠️ Socket.IO Redis adapter unavailable, using in-memory adapter:', err.message);
    }
  }

  _emitPresenceChange(userId, online) {
    if (!this.io) return;
    const payload = { userId: String(userId), online, timestamp: new Date().toISOString() };
    this.io.to('role:admin').to('role:manager').emit('presence:update', payload);
  }

  isUserOnline(userId) {
    const set = this.onlineUsers.get(String(userId));
    return Boolean(set && set.size > 0);
  }

  getOnlineUserIds() {
    return Array.from(this.onlineUsers.keys());
  }

  emitToUser(userId, event, payload) {
    if (!this.io || !userId) return false;
    const uid = String(userId);
    this.io.to(`user:${uid}`).emit(event, payload);
    return this.isUserOnline(uid);
  }

  emitToUsers(userIds, event, payload) {
    if (!this.io || !Array.isArray(userIds)) return [];
    const results = [];
    for (const uid of userIds) {
      results.push({ userId: String(uid), online: this.emitToUser(uid, event, payload) });
    }
    return results;
  }

  emitToDepartment(department, event, payload) {
    if (!this.io || !department) return;
    this.io.to(`department:${String(department).trim().toLowerCase()}`).emit(event, payload);
  }

  emitToRole(role, event, payload) {
    if (!this.io || !role) return;
    this.io.to(`role:${String(role)}`).emit(event, payload);
  }

  emitToOrganization(event, payload) {
    if (!this.io) return;
    this.io.to('org:all').emit(event, payload);
  }
}

module.exports = new RealtimeService();
