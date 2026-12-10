const defaults = {
  accessSecret: 'centralops-dev-access-secret',
  refreshSecret: 'centralops-dev-refresh-secret'
};

const getJwtSecret = (envVarName, fallbackValue) => {
  const value = process.env[envVarName];

  if (value && value.trim()) {
    return value.trim();
  }

  if (process.env.NODE_ENV === 'production') {
    throw new Error(`${envVarName} must be set in production`);
  }

  console.warn(`${envVarName} is not set. Using a development fallback secret.`);
  return fallbackValue;
};

module.exports = {
  getAccessTokenSecret: () => getJwtSecret('JWT_SECRET', defaults.accessSecret),
  getRefreshTokenSecret: () => getJwtSecret('JWT_REFRESH_SECRET', defaults.refreshSecret)
};