const { redactSensitive } = require('../utils/cryptoUtil');

const EXPOSABLE_5XX_CODES = new Set([
  'AI_DISABLED_BY_ADMIN',
  'AUTOMATION_DISABLED_BY_ADMIN',
  'PROVIDER_NOT_CONFIGURED',
  'GOOGLE_OAUTH_NOT_CONFIGURED',
  'OAUTH_ENCRYPTION_KEY_MISSING',
  'OAUTH_ENCRYPTION_KEY_INVALID',
  'OAUTH_TOKEN_DECRYPT_FAILED',
  'EXECUTION_TIMEOUT',
  'ABORTED',
  'INVALID_API_KEY',
  'RATE_LIMITED'
]);

const errorHandler = (err, req, res, next) => {
  const statusCode = err.statusCode || 500;
  const isDev = process.env.NODE_ENV === 'development';

  console.error(
    JSON.stringify({
      level: 'error',
      method: req?.method,
      path: req?.originalUrl,
      statusCode,
      code: err.code || null,
      message: redactSensitive(err.message),
      ...(isDev && err.stack ? { stack: err.stack } : {})
    })
  );

  const canExposeMessage =
    statusCode < 500 ||
    err.expose === true ||
    EXPOSABLE_5XX_CODES.has(err.code) ||
    isDev;

  const clientMessage = canExposeMessage
    ? err.message || 'Request failed'
    : 'An unexpected internal error occurred. Please try again later.';

  res.status(statusCode).json({
    status: 'error',
    statusCode,
    ...(err.code ? { code: err.code } : {}),
    message: clientMessage,
    ...(isDev && { stack: err.stack })
  });
};

module.exports = errorHandler;
