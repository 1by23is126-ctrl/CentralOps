const { validationResult } = require('express-validator');
const authService = require('../services/authService');

function getCookieValue(req, name) {
  const raw = req.headers?.cookie;
  if (!raw) return null;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    const k = part.slice(0, idx).trim();
    if (k === name) return decodeURIComponent(part.slice(idx + 1).trim());
  }
  return null;
}

function setAuthCookies(res, { accessToken, refreshToken }) {
  const isProd = process.env.NODE_ENV === 'production';
  const baseOpts = {
    httpOnly: true,
    sameSite: isProd ? 'none' : 'lax',
    secure: isProd,
    path: '/'
  };
  if (accessToken) {
    res.cookie('co_access_token', accessToken, { ...baseOpts, maxAge: 60 * 60 * 1000 });
  }
  if (refreshToken) {
    res.cookie('co_refresh_token', refreshToken, { ...baseOpts, maxAge: 7 * 24 * 60 * 60 * 1000 });
  }
}

function clearAuthCookies(res) {
  const isProd = process.env.NODE_ENV === 'production';
  const baseOpts = {
    httpOnly: true,
    sameSite: isProd ? 'none' : 'lax',
    secure: isProd,
    path: '/'
  };
  res.clearCookie('co_access_token', baseOpts);
  res.clearCookie('co_refresh_token', baseOpts);
}

class AuthController {
  async register(req, res, next) {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          status: 'error',
          errors: errors.array()
        });
      }

      // Public registration NEVER grants privileged roles
      const user = await authService.register(req.body, { allowPrivilegedRole: false });

      res.status(201).json({
        status: 'success',
        message: 'User registered successfully',
        data: { user }
      });
    } catch (error) {
      next(error);
    }
  }

  async createUserByAdmin(req, res, next) {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          status: 'error',
          errors: errors.array()
        });
      }

      const user = await authService.register(req.body, { allowPrivilegedRole: true });

      res.status(201).json({
        status: 'success',
        message: 'User created by administrator',
        data: { user }
      });
    } catch (error) {
      next(error);
    }
  }

  async login(req, res, next) {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          status: 'error',
          errors: errors.array()
        });
      }

      const { email, password } = req.body;
      const result = await authService.login(email, password);
      if (result.user?.isDemo) {
        const isProd = process.env.NODE_ENV === 'production';
        const cookieOpts = {
          httpOnly: true,
          sameSite: isProd ? 'none' : 'lax',
          secure: isProd,
          path: '/'
        };
        res.clearCookie('co_refresh_token', cookieOpts);
        res.cookie('co_access_token', result.accessToken, {
          ...cookieOpts,
          maxAge: (result.expiresInSeconds || 1800) * 1000
        });
        return res.status(200).json({
          status: 'success',
          message: 'Demo login successful',
          data: {
            user: result.user,
            isDemo: true,
            expiresInSeconds: result.expiresInSeconds
          }
        });
      }

      setAuthCookies(res, result);

      res.status(200).json({
        status: 'success',
        message: 'Login successful',
        data: result
      });
    } catch (error) {
      next(error);
    }
  }

  getQuickAccessConfig(req, res) {
    const enabled = authService.isDemoQuickAccessEnabled();
    const accounts = enabled
      ? authService.getDemoAccountsConfig().map(({ role, label, name, email, password }) => ({
          role,
          label,
          name,
          email,
          password
        }))
      : [];
    res.status(200).json({
      status: 'success',
      data: {
        enabled,
        roles: enabled ? ['admin', 'manager', 'employee'] : [],
        accounts
      }
    });
  }

  async demoLogin(req, res, next) {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          status: 'error',
          errors: errors.array()
        });
      }

      const result = await authService.demoLogin(req.body.role);
      const isProd = process.env.NODE_ENV === 'production';
      const cookieOpts = {
        httpOnly: true,
        sameSite: isProd ? 'none' : 'lax',
        secure: isProd,
        path: '/'
      };
      res.clearCookie('co_refresh_token', cookieOpts);
      res.cookie('co_access_token', result.accessToken, {
        ...cookieOpts,
        maxAge: result.expiresInSeconds * 1000
      });

      res.status(200).json({
        status: 'success',
        message: 'Demo quick access session started',
        data: {
          user: result.user,
          isDemo: true,
          expiresInSeconds: result.expiresInSeconds
        }
      });
    } catch (error) {
      next(error);
    }
  }

  async refreshToken(req, res, next) {
    try {
      const refreshToken = req.body?.refreshToken || getCookieValue(req, 'co_refresh_token');

      if (!refreshToken) {
        return res.status(400).json({
          status: 'error',
          message: 'Refresh token is required'
        });
      }

      const result = await authService.refreshAccessToken(refreshToken);
      setAuthCookies(res, result);

      res.status(200).json({
        status: 'success',
        data: result
      });
    } catch (error) {
      next(error);
    }
  }

  async logout(req, res, next) {
    try {
      const result = await authService.logout(req.user.id, {
        accessJti: req.auth?.jti || null,
        accessExpSeconds: req.auth?.exp || null,
        refreshToken: req.body?.refreshToken || getCookieValue(req, 'co_refresh_token') || null
      });
      clearAuthCookies(res);

      res.status(200).json({
        status: 'success',
        message: result.message
      });
    } catch (error) {
      next(error);
    }
  }

  async logoutAll(req, res, next) {
    try {
      await authService.invalidateAllSessions(req.user.id, 'user_logout_all');
      clearAuthCookies(res);
      res.status(200).json({
        status: 'success',
        message: 'All sessions revoked across devices'
      });
    } catch (error) {
      next(error);
    }
  }

  async getProfile(req, res, next) {
    try {
      const user = await authService.getUserById(req.user.id);

      if (!user) {
        return res.status(404).json({
          status: 'error',
          message: 'User not found'
        });
      }

      const { password, ...userWithoutPassword } = user;

      res.status(200).json({
        status: 'success',
        data: { user: userWithoutPassword }
      });
    } catch (error) {
      next(error);
    }
  }

  async changePassword(req, res, next) {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          status: 'error',
          errors: errors.array()
        });
      }

      const { oldPassword, newPassword } = req.body;
      const result = await authService.changePassword(req.user.id, oldPassword, newPassword);

      res.status(200).json({
        status: 'success',
        message: result.message,
        data: {
          accessToken: result.accessToken,
          refreshToken: result.refreshToken
        }
      });
    } catch (error) {
      next(error);
    }
  }
}

module.exports = new AuthController();
