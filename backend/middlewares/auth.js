const jwt = require('jsonwebtoken');
const authService = require('../services/authService');
const { getAccessTokenSecret } = require('../utils/jwtConfig');

function extractCookieToken(req, name) {
  const raw = req.headers?.cookie;
  if (!raw) return null;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

const authenticate = async (req, res, next) => {
  try {
    const authHeader = req.headers.authorization;
    const token =
      authHeader && authHeader.startsWith('Bearer ')
        ? authHeader.substring(7)
        : extractCookieToken(req, 'co_access_token');

    if (!token) {
      return res.status(401).json({
        status: 'error',
        message: 'No token provided'
      });
    }

    try {
      const decoded = jwt.verify(token, getAccessTokenSecret());

      const user = await authService.getUserById(decoded.userId);
      if (!user) {
        return res.status(401).json({
          status: 'error',
          message: 'User not found'
        });
      }

      if (!user.isActive) {
        return res.status(403).json({
          status: 'error',
          message: 'Account is inactive'
        });
      }

      // Check tokenVersion revocation cleanly while preserving valid pre-6A tv=0 sessions
      const currentTv = authService.getUserTokenVersion(user);
      if (decoded.tv !== undefined && Number(decoded.tv) !== currentTv) {
        return res.status(401).json({
          status: 'error',
          message: 'Session has been revoked'
        });
      }
      if (decoded.tv === undefined && currentTv > 0) {
        return res.status(401).json({
          status: 'error',
          message: 'Session has been revoked'
        });
      }

      // Check per-token revocation list (single-session logout)
      if (decoded.jti && (await authService.isAccessTokenRevoked(decoded.jti))) {
        return res.status(401).json({
          status: 'error',
          message: 'Token has been revoked'
        });
      }

      const isDemo = Boolean(decoded.isDemo || user.isDemo);

      req.user = {
        id: user.id,
        email: user.email,
        role: user.role,
        name: user.name,
        isDemo
      };
      req.auth = {
        jti: decoded.jti || null,
        exp: decoded.exp || null,
        tv: decoded.tv !== undefined ? Number(decoded.tv) : 0,
        isDemo
      };

      // Demo Quick Access session isolation: read-only & blocked from real system internals
      if (isDemo) {
        const reqPath = String(req.originalUrl || req.url || '');
        const isLogout = reqPath.startsWith('/api/auth/logout');
        const isRestrictedInternal =
          reqPath.startsWith('/api/observability') ||
          reqPath.startsWith('/api/audits') ||
          reqPath.startsWith('/api/ai/diagnostics') ||
          reqPath.startsWith('/api/auth/users');

        if (isRestrictedInternal) {
          return res.status(403).json({
            status: 'error',
            code: 'DEMO_RESTRICTED',
            message: 'Demo Quick Access sessions cannot access internal system or audit data.'
          });
        }

        if (!isLogout && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
          return res.status(403).json({
            status: 'error',
            code: 'DEMO_READ_ONLY',
            message: 'Demo Quick Access sessions are read-only and cannot modify production records.'
          });
        }
      }

      next();
    } catch (error) {
      if (error.name === 'TokenExpiredError') {
        return res.status(401).json({
          status: 'error',
          message: 'Token expired'
        });
      }

      return res.status(401).json({
        status: 'error',
        message: 'Invalid token'
      });
    }
  } catch (error) {
    next(error);
  }
};

const authorize = (...roles) => {
  return (req, res, next) => {
    if (!req.user) {
      return res.status(401).json({
        status: 'error',
        message: 'Not authenticated'
      });
    }

    if (!roles.includes(req.user.role)) {
      return res.status(403).json({
        status: 'error',
        message: 'Insufficient permissions'
      });
    }

    next();
  };
};

module.exports = {
  authenticate,
  authorize
};
