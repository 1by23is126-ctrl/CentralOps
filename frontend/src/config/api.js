const configuredBackendUrl = (process.env.REACT_APP_BACKEND_URL || '').trim().replace(/\/+$/, '');

export const API_URL = configuredBackendUrl
  ? (configuredBackendUrl.endsWith('/api') ? configuredBackendUrl : `${configuredBackendUrl}/api`)
  : (process.env.NODE_ENV === 'production' ? '/api' : 'http://localhost:5000/api');
