const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { v4: uuidv4 } = require('uuid');
const dbService = require('../utils/dbService');
const auditService = require('./auditService');
const { getAccessTokenSecret, getRefreshTokenSecret } = require('../utils/jwtConfig');

const COLLECTION = 'users';
const REFRESH_TOKENS_COLLECTION = 'refreshTokens';
const REVOKED_TOKENS_COLLECTION = 'revokedTokens';
const DEMO_ROLES = new Set(['admin', 'manager', 'employee']);

class AuthService {
  isDemoQuickAccessEnabled() {
    return process.env.ENABLE_DEMO_QUICK_ACCESS !== 'false';
  }

  getDemoAccountsConfig() {
    if (!this.isDemoQuickAccessEnabled()) return [];
    return [
      {
        role: 'admin',
        label: 'Administrator',
        name: 'Demo Administrator',
        email: (process.env.DEMO_ADMIN_EMAIL || 'demo.admin@centralops.demo').trim().toLowerCase(),
        password: process.env.DEMO_ADMIN_PASSWORD || 'CentralOpsDemo@2026'
      },
      {
        role: 'manager',
        label: 'Manager',
        name: 'Demo Manager',
        email: (process.env.DEMO_MANAGER_EMAIL || 'demo.manager@centralops.demo').trim().toLowerCase(),
        password: process.env.DEMO_MANAGER_PASSWORD || 'CentralOpsDemo@2026'
      },
      {
        role: 'employee',
        label: 'Employee',
        name: 'Demo Employee',
        email: (process.env.DEMO_EMPLOYEE_EMAIL || 'demo.employee@centralops.demo').trim().toLowerCase(),
        password: process.env.DEMO_EMPLOYEE_PASSWORD || 'CentralOpsDemo@2026'
      }
    ];
  }

  async ensureDemoUser(role) {
    const cfg = this.getDemoAccountsConfig().find((a) => a.role === role);
    if (!cfg) return null;
    const demoId = `demo-${cfg.role}`;
    const hashedPassword = await bcrypt.hash(cfg.password, 10);
    let demoUser = await dbService.findById(COLLECTION, demoId);
    if (!demoUser) {
      demoUser = await dbService.create(COLLECTION, {
        id: demoId,
        name: cfg.name,
        email: cfg.email,
        password: hashedPassword,
        role: cfg.role,
        isDemo: true,
        isActive: true,
        tokenVersion: 0,
        failedLoginAttempts: 0,
        lockedUntil: null,
        lastLogin: null
      });
    } else {
      demoUser = await dbService.update(COLLECTION, demoId, {
        name: cfg.name,
        email: cfg.email,
        password: hashedPassword,
        role: cfg.role,
        isDemo: true,
        isActive: true,
        failedLoginAttempts: 0,
        lockedUntil: null
      });
    }
    return demoUser;
  }

  getUserTokenVersion(user) {
    return Number(user?.tokenVersion || 0);
  }

  async register(userData, { allowPrivilegedRole = false } = {}) {
    const requestedRole = userData.role ? String(userData.role).trim().toLowerCase() : null;

    if (!allowPrivilegedRole) {
      if (process.env.ALLOW_PUBLIC_REGISTRATION === 'false') {
        const error = new Error('Public registration is disabled. Contact an administrator.');
        error.statusCode = 403;
        throw error;
      }
      if (requestedRole && requestedRole !== 'employee') {
        await auditService.log({
          action: 'PRIVILEGE_ESCALATION_BLOCKED',
          performedBy: 'anonymous',
          targetResource: 'users',
          targetId: userData.email || 'unknown',
          details: { attemptedRole: requestedRole, email: userData.email }
        });
        const error = new Error('Privileged role assignment is not allowed during public registration.');
        error.statusCode = 403;
        throw error;
      }
    }

    const assignedRole = allowPrivilegedRole ? (requestedRole || 'employee') : 'employee';

    // Check if user already exists
    const existingUser = await dbService.findOne(COLLECTION, { email: userData.email });
    if (existingUser) {
      const error = new Error('User already exists');
      error.statusCode = 400;
      throw error;
    }

    const hashedPassword = await bcrypt.hash(userData.password, 10);

    const newUser = {
      name: userData.name,
      email: userData.email,
      password: hashedPassword,
      role: assignedRole,
      isActive: true,
      tokenVersion: 0,
      failedLoginAttempts: 0,
      lockedUntil: null,
      lastLogin: null
    };

    const user = await dbService.create(COLLECTION, newUser);

    await auditService.log({
      action: 'USER_REGISTERED',
      performedBy: user.id,
      targetResource: 'users',
      targetId: user.id,
      details: { email: user.email, role: user.role, adminProvisioned: allowPrivilegedRole }
    });

    const { password, ...userWithoutPassword } = user;
    return userWithoutPassword;
  }

  async _storeRefreshToken({ jti, userId, tokenVersion, familyId, expiresInDays = 7 }) {
    const now = Date.now();
    const expiresAt = new Date(now + expiresInDays * 24 * 60 * 60 * 1000).toISOString();
    await dbService.mutate(REFRESH_TOKENS_COLLECTION, (list) => {
      // Prune tokens expired for more than 24h to prevent unbounded file growth
      const cutoff = now - 24 * 60 * 60 * 1000;
      const pruned = list.filter((t) => new Date(t.expiresAt || 0).getTime() > cutoff);
      pruned.push({
        id: jti,
        userId: String(userId),
        tokenVersion: Number(tokenVersion || 0),
        familyId: familyId || jti,
        expiresAt,
        revokedAt: null,
        replacedBy: null,
        createdAt: new Date(now).toISOString()
      });
      return { nextRecords: pruned, result: true };
    });
  }

  async login(email, password) {
    const normalizedEmail = String(email || '').trim().toLowerCase();
    if (this.isDemoQuickAccessEnabled()) {
      const demoMatch = this.getDemoAccountsConfig().find((a) => a.email === normalizedEmail);
      if (demoMatch) {
        const demoUser = await this.ensureDemoUser(demoMatch.role);
        const isMatch = await bcrypt.compare(String(password || ''), demoUser.password);
        if (!isMatch) {
          const error = new Error('Invalid credentials');
          error.statusCode = 401;
          throw error;
        }
        return this._issueDemoSession(demoUser, 'DEMO_CREDENTIAL_LOGIN');
      }
    }

    const user = await dbService.findOne(COLLECTION, { email });

    if (!user) {
      const error = new Error('Invalid credentials');
      error.statusCode = 401;
      throw error;
    }

    if (user.lockedUntil && new Date(user.lockedUntil) > new Date()) {
      const error = new Error('Account is temporarily locked due to multiple failed login attempts');
      error.statusCode = 403;
      throw error;
    }

    if (!user.isActive) {
      const error = new Error('Account is inactive');
      error.statusCode = 403;
      throw error;
    }

    const isPasswordValid = await bcrypt.compare(password, user.password);

    if (!isPasswordValid) {
      const failedAttempts = (user.failedLoginAttempts || 0) + 1;
      const updates = { failedLoginAttempts: failedAttempts };

      if (failedAttempts >= parseInt(process.env.MAX_LOGIN_ATTEMPTS || 5, 10)) {
        const lockTime = parseInt(process.env.LOCK_TIME || 15, 10);
        updates.lockedUntil = new Date(Date.now() + lockTime * 60 * 1000).toISOString();

        const alertService = require('./alertService');
        await alertService.createAlert({
          type: 'SUSPICIOUS_LOGIN',
          severity: 'high',
          message: `Account locked after ${failedAttempts} failed login attempts`,
          userId: user.id,
          metadata: { email: user.email, attempts: failedAttempts }
        });
      }

      await dbService.update(COLLECTION, user.id, updates);

      const error = new Error('Invalid credentials');
      error.statusCode = 401;
      throw error;
    }

    const updatedUser = await dbService.update(COLLECTION, user.id, {
      failedLoginAttempts: 0,
      lockedUntil: null,
      lastLogin: new Date().toISOString()
    });

    const accessToken = this.generateAccessToken(updatedUser || user);
    const refreshBundle = this.generateRefreshTokenWithMeta(updatedUser || user);
    await this._storeRefreshToken({
      jti: refreshBundle.jti,
      userId: user.id,
      tokenVersion: this.getUserTokenVersion(updatedUser || user)
    });

    await auditService.log({
      action: 'USER_LOGIN',
      performedBy: user.id,
      targetResource: 'auth',
      targetId: user.id,
      details: { email: user.email }
    });

    const { password: _, ...userWithoutPassword } = updatedUser || user;

    return {
      user: userWithoutPassword,
      accessToken,
      refreshToken: refreshBundle.token
    };
  }

  async _issueDemoSession(demoUser, auditAction = 'DEMO_QUICK_ACCESS_LOGIN') {
    await dbService.update(COLLECTION, demoUser.id, {
      lastLogin: new Date().toISOString(),
      isDemo: true,
      isActive: true
    });

    const tokenVersion = this.getUserTokenVersion(demoUser);
    const jti = uuidv4();
    const accessToken = jwt.sign(
      { userId: demoUser.id, role: demoUser.role, tv: tokenVersion, jti, isDemo: true },
      getAccessTokenSecret(),
      { expiresIn: '30m' }
    );

    await auditService.log({
      action: auditAction,
      performedBy: demoUser.id,
      targetResource: 'users',
      targetId: demoUser.id,
      details: { role: demoUser.role, isDemo: true, expiresInSeconds: 1800 }
    });

    return {
      user: {
        id: demoUser.id,
        name: demoUser.name,
        email: demoUser.email,
        role: demoUser.role,
        isDemo: true
      },
      accessToken,
      expiresInSeconds: 1800
    };
  }

  async demoLogin(requestedRole) {
    if (!this.isDemoQuickAccessEnabled()) {
      const error = new Error('Demo Quick Access is disabled.');
      error.statusCode = 403;
      error.code = 'DEMO_QUICK_ACCESS_DISABLED';
      throw error;
    }

    const role = String(requestedRole || '').trim().toLowerCase();
    if (!DEMO_ROLES.has(role)) {
      const error = new Error('Invalid demo role. Expected admin, manager, or employee.');
      error.statusCode = 400;
      throw error;
    }

    const demoUser = await this.ensureDemoUser(role);
    return this._issueDemoSession(demoUser, 'DEMO_QUICK_ACCESS_LOGIN');
  }

  async refreshAccessToken(refreshToken) {
    let decoded;
    try {
      decoded = jwt.verify(refreshToken, getRefreshTokenSecret());
    } catch (_error) {
      const err = new Error('Invalid refresh token');
      err.statusCode = 401;
      throw err;
    }

    const user = await this.getUserById(decoded.userId);
    if (!user || !user.isActive) {
      const error = new Error('Invalid refresh token');
      error.statusCode = 401;
      throw error;
    }

    const currentTv = this.getUserTokenVersion(user);
    if (decoded.tv !== undefined && Number(decoded.tv) !== currentTv) {
      const error = new Error('Session has been revoked');
      error.statusCode = 401;
      throw error;
    }
    if (decoded.tv === undefined && currentTv > 0) {
      const error = new Error('Session has been revoked');
      error.statusCode = 401;
      throw error;
    }

    const newRefreshBundle = this.generateRefreshTokenWithMeta(user);

    if (decoded.jti) {
      let reuseDetected = false;
      const rotationStatus = await dbService.mutate(REFRESH_TOKENS_COLLECTION, (list) => {
        const idx = list.findIndex((t) => String(t.id) === String(decoded.jti));
        if (idx === -1) {
          return { nextRecords: undefined, result: { valid: false, reason: 'not_found' } };
        }
        const rec = list[idx];
        if (rec.revokedAt) {
          reuseDetected = true;
          return { nextRecords: undefined, result: { valid: false, reason: 'reused' } };
        }
        const nowIso = new Date().toISOString();
        list[idx] = { ...rec, revokedAt: nowIso, replacedBy: newRefreshBundle.jti };
        list.push({
          id: newRefreshBundle.jti,
          userId: String(user.id),
          tokenVersion: currentTv,
          familyId: rec.familyId || rec.id,
          expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000).toISOString(),
          revokedAt: null,
          replacedBy: null,
          createdAt: nowIso
        });
        return { nextRecords: list, result: { valid: true } };
      });

      if (reuseDetected) {
        await this.invalidateAllSessions(user.id, 'refresh_token_reuse_detected');
        const err = new Error('Refresh token reuse detected. All sessions revoked.');
        err.statusCode = 401;
        throw err;
      }

      if (!rotationStatus.valid) {
        const err = new Error('Invalid refresh token');
        err.statusCode = 401;
        throw err;
      }
    } else {
      // Legacy pre-6A refresh token with tokenVersion === 0: upgrade into tracked rotation chain cleanly
      await this._storeRefreshToken({
        jti: newRefreshBundle.jti,
        userId: user.id,
        tokenVersion: currentTv
      });
    }

    const newAccessToken = this.generateAccessToken(user);
    return { accessToken: newAccessToken, refreshToken: newRefreshBundle.token };
  }

  async revokeAccessToken(jti, expSeconds = null) {
    if (!jti) return false;
    const now = Date.now();
    const expiresAt = expSeconds ? new Date(expSeconds * 1000).toISOString() : new Date(now + 2 * 60 * 60 * 1000).toISOString();
    return dbService.mutate(REVOKED_TOKENS_COLLECTION, (list) => {
      const active = list.filter((entry) => new Date(entry.expiresAt || 0).getTime() > now);
      if (!active.some((entry) => String(entry.id) === String(jti))) {
        active.push({ id: String(jti), expiresAt, revokedAt: new Date(now).toISOString() });
      }
      return { nextRecords: active, result: true };
    });
  }

  async isAccessTokenRevoked(jti) {
    if (!jti) return false;
    const now = Date.now();
    const revoked = await dbService.findById(REVOKED_TOKENS_COLLECTION, String(jti));
    if (!revoked) return false;
    return new Date(revoked.expiresAt || 0).getTime() > now;
  }

  async logout(userId, { accessJti = null, accessExpSeconds = null, refreshToken = null } = {}) {
    if (accessJti) {
      await this.revokeAccessToken(accessJti, accessExpSeconds);
    }

    if (refreshToken) {
      try {
        const decoded = jwt.verify(refreshToken, getRefreshTokenSecret());
        if (decoded?.jti && String(decoded.userId) === String(userId)) {
          await dbService.mutate(REFRESH_TOKENS_COLLECTION, (list) => {
            const idx = list.findIndex((t) => String(t.id) === String(decoded.jti));
            if (idx === -1) return { nextRecords: undefined, result: false };
            list[idx] = { ...list[idx], revokedAt: new Date().toISOString() };
            return { nextRecords: list, result: true };
          });
        }
      } catch (_err) {
        // Ignore expired/invalid refresh token on explicit logout
      }
    }

    await auditService.log({
      action: 'USER_LOGOUT',
      performedBy: userId,
      targetResource: 'auth',
      targetId: userId,
      details: {}
    });

    return { message: 'Logged out successfully' };
  }

  async invalidateAllSessions(userId, reason = 'logout_all') {
    const updatedUser = await dbService.mutate(COLLECTION, (list) => {
      const idx = list.findIndex((u) => String(u.id) === String(userId));
      if (idx === -1) return { nextRecords: undefined, result: null };
      const nextTv = Number(list[idx].tokenVersion || 0) + 1;
      list[idx] = {
        ...list[idx],
        tokenVersion: nextTv,
        updatedAt: new Date().toISOString()
      };
      return { nextRecords: list, result: list[idx] };
    });

    await dbService.mutate(REFRESH_TOKENS_COLLECTION, (list) => {
      const nowIso = new Date().toISOString();
      let changed = false;
      const next = list.map((t) => {
        if (String(t.userId) === String(userId) && !t.revokedAt) {
          changed = true;
          return { ...t, revokedAt: nowIso };
        }
        return t;
      });
      return { nextRecords: changed ? next : undefined, result: true };
    });

    await auditService.log({
      action: 'USER_SESSIONS_REVOKED',
      performedBy: userId,
      targetResource: 'auth',
      targetId: userId,
      details: { reason, tokenVersion: updatedUser ? updatedUser.tokenVersion : null }
    });

    return updatedUser;
  }

  async getUserById(userId) {
    return await dbService.findById(COLLECTION, userId);
  }

  generateAccessToken(user) {
    return jwt.sign(
      {
        userId: user.id,
        email: user.email,
        role: user.role,
        tv: this.getUserTokenVersion(user),
        jti: uuidv4()
      },
      getAccessTokenSecret(),
      { expiresIn: process.env.JWT_EXPIRES_IN || '1h' }
    );
  }

  generateRefreshTokenWithMeta(user) {
    const jti = uuidv4();
    const token = jwt.sign(
      {
        userId: user.id,
        tv: this.getUserTokenVersion(user),
        jti,
        type: 'refresh'
      },
      getRefreshTokenSecret(),
      { expiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '7d' }
    );
    return { token, jti };
  }

  generateRefreshToken(user) {
    return this.generateRefreshTokenWithMeta(user).token;
  }

  async changePassword(userId, oldPassword, newPassword) {
    const user = await this.getUserById(userId);

    if (!user) {
      const error = new Error('User not found');
      error.statusCode = 404;
      throw error;
    }

    const isPasswordValid = await bcrypt.compare(oldPassword, user.password);
    if (!isPasswordValid) {
      const error = new Error('Current password is incorrect');
      error.statusCode = 401;
      throw error;
    }

    const hashedPassword = await bcrypt.hash(newPassword, 10);

    const updatedUser = await dbService.mutate(COLLECTION, (list) => {
      const idx = list.findIndex((u) => String(u.id) === String(userId));
      if (idx === -1) return { nextRecords: undefined, result: null };
      const nextTv = Number(list[idx].tokenVersion || 0) + 1;
      list[idx] = {
        ...list[idx],
        password: hashedPassword,
        tokenVersion: nextTv,
        passwordChangedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
      };
      return { nextRecords: list, result: list[idx] };
    });

    await dbService.mutate(REFRESH_TOKENS_COLLECTION, (list) => {
      const nowIso = new Date().toISOString();
      let changed = false;
      const next = list.map((t) => {
        if (String(t.userId) === String(userId) && !t.revokedAt) {
          changed = true;
          return { ...t, revokedAt: nowIso };
        }
        return t;
      });
      return { nextRecords: changed ? next : undefined, result: true };
    });

    const accessToken = this.generateAccessToken(updatedUser || user);
    const refreshBundle = this.generateRefreshTokenWithMeta(updatedUser || user);
    await this._storeRefreshToken({
      jti: refreshBundle.jti,
      userId,
      tokenVersion: this.getUserTokenVersion(updatedUser || user)
    });

    await auditService.log({
      action: 'PASSWORD_CHANGED',
      performedBy: userId,
      targetResource: 'users',
      targetId: userId,
      details: { sessionsInvalidated: true }
    });

    return {
      message: 'Password changed successfully',
      accessToken,
      refreshToken: refreshBundle.token
    };
  }
}

module.exports = new AuthService();
