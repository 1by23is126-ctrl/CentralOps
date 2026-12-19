const { getConfiguredRawKey, parseEncryptionKey } = require('./cryptoUtil');

const WEAK_SECRET_VALUES = new Set([
  'centralops-dev-access-secret',
  'centralops-dev-refresh-secret',
  'replace-with-strong-jwt-secret',
  'replace-with-strong-refresh-secret',
  'changeme',
  'secret',
  'password',
  'jwt_secret',
  'test-secret'
]);

function isWeakOrPlaceholderSecret(value) {
  const trimmed = String(value || '').trim();
  if (!trimmed || trimmed.length < 24) return true;
  const lower = trimmed.toLowerCase();
  if (WEAK_SECRET_VALUES.has(lower)) return true;
  if (lower.startsWith('replace-with-') || lower.startsWith('your-')) return true;
  return false;
}

function validateRuntimeSecurity({ env = process.env } = {}) {
  const isProd = env.NODE_ENV === 'production';
  const errors = [];
  const warnings = [];

  const jwtSecret = String(env.JWT_SECRET || '').trim();
  const refreshSecret = String(env.JWT_REFRESH_SECRET || '').trim();

  if (isProd) {
    if (!jwtSecret || isWeakOrPlaceholderSecret(jwtSecret)) {
      errors.push('JWT_SECRET must be at least 24 characters and not a placeholder or default secret in production.');
    }
    if (!refreshSecret || isWeakOrPlaceholderSecret(refreshSecret)) {
      errors.push('JWT_REFRESH_SECRET must be at least 24 characters and not a placeholder or default secret in production.');
    }
    if (jwtSecret && refreshSecret && jwtSecret === refreshSecret) {
      errors.push('JWT_SECRET and JWT_REFRESH_SECRET must be distinct in production.');
    }

    const corsOrigins = String(env.CORS_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
    if (corsOrigins.includes('*')) {
      errors.push('CORS_ORIGINS cannot include wildcard "*" with credentials enabled in production.');
    }

    const frontendUrl = String(env.FRONTEND_URL || '').trim();
    const googleRedirectUri = String(env.GOOGLE_REDIRECT_URI || '').trim();
    const googleOAuthEnabled = Boolean(String(env.GOOGLE_CLIENT_ID || '').trim() || String(env.GOOGLE_CLIENT_SECRET || '').trim());
    if (googleOAuthEnabled) {
      if (!frontendUrl) errors.push('FRONTEND_URL must be configured in production.');
      if (!googleRedirectUri) errors.push('GOOGLE_REDIRECT_URI must be configured in production.');
    }
  } else {
    if (!jwtSecret || isWeakOrPlaceholderSecret(jwtSecret)) {
      warnings.push('JWT_SECRET is missing or weak; acceptable only in local development.');
    }
    if (!refreshSecret || isWeakOrPlaceholderSecret(refreshSecret)) {
      warnings.push('JWT_REFRESH_SECRET is missing or weak; acceptable only in local development.');
    }
  }

  // Always validate encryption key format if configured; require it in production when Google OAuth is enabled
  const prevEncKey = process.env.GOOGLE_TOKEN_ENCRYPTION_KEY;
  const prevAltKey = process.env.OAUTH_ENCRYPTION_KEY;
  try {
    const rawKey = (env.GOOGLE_TOKEN_ENCRYPTION_KEY || env.OAUTH_ENCRYPTION_KEY || '').trim();
    if (rawKey) {
      parseEncryptionKey(rawKey);
    } else if (isProd && String(env.GOOGLE_CLIENT_ID || '').trim()) {
      errors.push('GOOGLE_TOKEN_ENCRYPTION_KEY must be configured in production when Google OAuth is enabled.');
    } else if (isProd && getConfiguredRawKey() === '') {
      warnings.push('GOOGLE_TOKEN_ENCRYPTION_KEY is unset; Google OAuth connections will be disabled until configured.');
    }
  } catch (err) {
    errors.push(err.message);
  } finally {
    if (prevEncKey !== undefined) process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = prevEncKey;
    if (prevAltKey !== undefined) process.env.OAUTH_ENCRYPTION_KEY = prevAltKey;
  }

  if (errors.length > 0) {
    const err = new Error(`Security configuration validation failed:\n- ${errors.join('\n- ')}`);
    err.code = 'INVALID_SECURITY_CONFIG';
    err.errors = errors;
    throw err;
  }

  return { valid: true, warnings };
}

module.exports = {
  isWeakOrPlaceholderSecret,
  validateRuntimeSecurity
};
