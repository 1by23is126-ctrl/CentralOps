const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const dbService = require('../utils/dbService');
const auditService = require('./auditService');
const { getAccessTokenSecret, getRefreshTokenSecret } = require('../utils/jwtConfig');

const COLLECTION = 'users';

class AuthService {
  async register(userData) {
    // Check if user already exists
    const existingUser = await dbService.findOne(COLLECTION, { email: userData.email });
    
    if (existingUser) {
      const error = new Error('User already exists');
      error.statusCode = 400;
      throw error;
    }

    // Hash password
    const hashedPassword = await bcrypt.hash(userData.password, 10);

    // Create user
    const newUser = {
      name: userData.name,
      email: userData.email,
      password: hashedPassword,
      role: userData.role || 'employee',
      isActive: true,
      failedLoginAttempts: 0,
      lockedUntil: null,
      lastLogin: null
    };

    const user = await dbService.create(COLLECTION, newUser);

    // Log audit
    await auditService.log({
      action: 'USER_REGISTERED',
      performedBy: user.id,
      targetResource: 'users',
      targetId: user.id,
      details: { email: user.email, role: user.role }
    });

    // Remove password from response
    const { password, ...userWithoutPassword } = user;
    return userWithoutPassword;
  }

  async login(email, password) {
    const user = await dbService.findOne(COLLECTION, { email });

    if (!user) {
      const error = new Error('Invalid credentials');
      error.statusCode = 401;
      throw error;
    }

    // Check if account is locked
    if (user.lockedUntil && new Date(user.lockedUntil) > new Date()) {
      const error = new Error('Account is temporarily locked due to multiple failed login attempts');
      error.statusCode = 403;
      throw error;
    }

    // Check if account is active
    if (!user.isActive) {
      const error = new Error('Account is inactive');
      error.statusCode = 403;
      throw error;
    }

    // Verify password
    const isPasswordValid = await bcrypt.compare(password, user.password);

    if (!isPasswordValid) {
      // Increment failed attempts
      const failedAttempts = (user.failedLoginAttempts || 0) + 1;
      const updates = { failedLoginAttempts: failedAttempts };

      // Lock account after max attempts
      if (failedAttempts >= parseInt(process.env.MAX_LOGIN_ATTEMPTS || 5)) {
        const lockTime = parseInt(process.env.LOCK_TIME || 15);
        updates.lockedUntil = new Date(Date.now() + lockTime * 60 * 1000).toISOString();
        
        // Create security alert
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

    // Reset failed attempts and update last login
    await dbService.update(COLLECTION, user.id, {
      failedLoginAttempts: 0,
      lockedUntil: null,
      lastLogin: new Date().toISOString()
    });

    // Generate tokens
    const accessToken = this.generateAccessToken(user);
    const refreshToken = this.generateRefreshToken(user);

    // Log audit
    await auditService.log({
      action: 'USER_LOGIN',
      performedBy: user.id,
      targetResource: 'auth',
      targetId: user.id,
      details: { email: user.email }
    });

    // Remove password from response
    const { password: _, ...userWithoutPassword } = user;

    return {
      user: userWithoutPassword,
      accessToken,
      refreshToken
    };
  }

  async refreshAccessToken(refreshToken) {
    try {
      const decoded = jwt.verify(refreshToken, getRefreshTokenSecret());
      const user = await this.getUserById(decoded.userId);

      if (!user || !user.isActive) {
        const error = new Error('Invalid refresh token');
        error.statusCode = 401;
        throw error;
      }

      const newAccessToken = this.generateAccessToken(user);
      return { accessToken: newAccessToken };
    } catch (error) {
      const err = new Error('Invalid refresh token');
      err.statusCode = 401;
      throw err;
    }
  }

  async getUserById(userId) {
    return await dbService.findById(COLLECTION, userId);
  }

  generateAccessToken(user) {
    return jwt.sign(
      { 
        userId: user.id, 
        email: user.email, 
        role: user.role 
      },
      getAccessTokenSecret(),
      { expiresIn: process.env.JWT_EXPIRES_IN || '1h' }
    );
  }

  generateRefreshToken(user) {
    return jwt.sign(
      { userId: user.id },
      getRefreshTokenSecret(),
      { expiresIn: process.env.JWT_REFRESH_EXPIRES_IN || '7d' }
    );
  }

  async changePassword(userId, oldPassword, newPassword) {
    const user = await this.getUserById(userId);

    if (!user) {
      const error = new Error('User not found');
      error.statusCode = 404;
      throw error;
    }

    // Verify old password
    const isPasswordValid = await bcrypt.compare(oldPassword, user.password);
    
    if (!isPasswordValid) {
      const error = new Error('Current password is incorrect');
      error.statusCode = 401;
      throw error;
    }

    // Hash new password
    const hashedPassword = await bcrypt.hash(newPassword, 10);

    // Update password
    await dbService.update(COLLECTION, userId, { password: hashedPassword });

    // Log audit
    await auditService.log({
      action: 'PASSWORD_CHANGED',
      performedBy: userId,
      targetResource: 'users',
      targetId: userId,
      details: {}
    });

    return { message: 'Password changed successfully' };
  }
}

module.exports = new AuthService();
