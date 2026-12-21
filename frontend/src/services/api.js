import axios from 'axios';
import { API_URL } from '../config/api';

const api = axios.create({
  baseURL: API_URL,
  timeout: 60000,
  withCredentials: true,
  headers: {
    'Content-Type': 'application/json'
  }
});

api.interceptors.request.use(
  (config) => {
    const token = localStorage.getItem('token');
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => Promise.reject(error)
);

let refreshPromise = null;

function clearAuthAndRedirect() {
  localStorage.removeItem('token');
  localStorage.removeItem('refreshToken');
  localStorage.removeItem('user');
  if (window.location.pathname !== '/login') {
    window.location.href = '/login';
  }
}

api.interceptors.response.use(
  (response) => {
    const contentType = String(response?.headers?.['content-type'] || '').toLowerCase();
    if (contentType.includes('text/html') && typeof response?.data === 'string' && response.data.includes('<!doctype html')) {
      return Promise.reject(
        new Error('Backend API returned HTML instead of JSON. Configure REACT_APP_BACKEND_URL or an /api reverse proxy.')
      );
    }
    return response;
  },
  async (error) => {
    const originalRequest = error.config || {};
    const status = error.response?.status;
    const url = String(originalRequest.url || '');

    const isAuthLifecycleEndpoint =
      url.includes('/auth/login') ||
      url.includes('/auth/refresh') ||
      url.includes('/auth/logout') ||
      url.includes('/auth/register');

    if (status === 401 && !originalRequest._retry && !isAuthLifecycleEndpoint) {
      originalRequest._retry = true;
      try {
        if (!refreshPromise) {
          const legacyRefresh = localStorage.getItem('refreshToken');
          refreshPromise = axios
            .post(
              `${API_URL}/auth/refresh`,
              legacyRefresh ? { refreshToken: legacyRefresh } : {},
              { withCredentials: true }
            )
            .finally(() => {
              refreshPromise = null;
            });
        }
        const refreshRes = await refreshPromise;
        const nextAccess = refreshRes.data?.data?.accessToken;
        if (nextAccess) {
          localStorage.removeItem('token');
          localStorage.removeItem('refreshToken');
          return api(originalRequest);
        }
      } catch (_refreshErr) {
        clearAuthAndRedirect();
        return Promise.reject(error);
      }
      clearAuthAndRedirect();
    }

    return Promise.reject(error);
  }
);

export default api;
