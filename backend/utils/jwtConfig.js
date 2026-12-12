const { isWeakOrPlaceholderSecret } = require('./envConfig');

const defaults = {
  accessSecret: 'centralops-dev-access-secret',
  refreshSecret: 'centralops-dev-refresh-secret'
};

const getJwtSecret = (envVarName, fallbackValue) => {
  const value = process.env[envVarName];
  const trimmed = value ? value.trim() : '';

  if (process.env.NODE_ENV === 'production') {
    if (!trimmed || isWeakOrPlaceholderSecret(trimmed)) {
      throw new Error(`${envVarName} must be a strong secret (>= 24 chars, non-placeholder) in production`);
    }
    return trimmed;
  }

  if (trimmed) {
    return trimmed;
  }

  console.warn(`${envVarName} is not set. Using a development fallback secret.`);
  return fallbackValue;
};

module.exports = {
  getAccessTokenSecret: () => getJwtSecret('JWT_SECRET', defaults.accessSecret),
  getRefreshTokenSecret: () => getJwtSecret('JWT_REFRESH_SECRET', defaults.refreshSecret)
};
