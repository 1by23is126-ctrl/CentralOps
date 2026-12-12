const rateLimit = require('express-rate-limit');

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: Math.max(5, Number(process.env.LOGIN_RATE_LIMIT_MAX || 15)),
  keyGenerator: (req) => {
    const email = req.body?.email ? String(req.body.email).trim().toLowerCase() : '';
    return email ? `${req.ip}:${email}` : req.ip;
  },
  message: {
    status: 'error',
    message: 'Too many authentication attempts, please try again after 15 minutes'
  },
  standardHeaders: true,
  legacyHeaders: false
});

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: Math.max(20, Number(process.env.AUTH_RATE_LIMIT_MAX || 60)),
  message: {
    status: 'error',
    message: 'Too many authentication requests, please try again later'
  },
  standardHeaders: true,
  legacyHeaders: false
});

const apiLimiter = rateLimit({
  windowMs: 1 * 60 * 1000, // 1 minute
  max: Math.max(
    30,
    Number(process.env.API_RATE_LIMIT_MAX || (process.env.NODE_ENV === 'production' ? 200 : 1000))
  ),
  message: {
    status: 'error',
    message: 'Too many requests, please try again later'
  },
  standardHeaders: true,
  legacyHeaders: false
});

const aiLimiter = rateLimit({
  windowMs: 1 * 60 * 1000, // 1 minute
  max: Math.max(10, Number(process.env.AI_RATE_LIMIT_MAX || 60)),
  keyGenerator: (req) => (req.user?.id ? `user:${req.user.id}` : req.ip),
  message: {
    status: 'error',
    message: 'AI rate limit exceeded. Please wait a moment before sending more AI requests.'
  },
  standardHeaders: true,
  legacyHeaders: false
});

module.exports = {
  loginLimiter,
  authLimiter,
  apiLimiter,
  aiLimiter
};
