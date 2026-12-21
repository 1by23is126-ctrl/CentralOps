import api from './api';
import { API_URL } from '../config/api';

const syncSessionTokens = () => {
  // Access and refresh tokens are managed via httpOnly cookies; never persist tokens in localStorage
  localStorage.removeItem('token');
  localStorage.removeItem('refreshToken');
};

const authService = {
  syncSessionTokens,

  login: async (email, password) => {
    const response = await api.post('/auth/login', { email, password });
    syncSessionTokens(response.data?.data);
    if (response.data?.data?.user) {
      localStorage.setItem('user', JSON.stringify(response.data.data.user));
    }
    return response.data;
  },

  getQuickAccessConfig: async () => {
    const response = await api.get('/auth/quick-access-config');
    return response.data?.data || { enabled: false, roles: [] };
  },

  demoLogin: async (role) => {
    const response = await api.post('/auth/demo-login', { role });
    syncSessionTokens(response.data?.data);
    if (response.data?.data?.user) {
      localStorage.setItem('user', JSON.stringify(response.data.data.user));
    }
    return response.data;
  },

  register: async (userData) => {
    const response = await api.post('/auth/register', userData);
    return response.data;
  },

  logout: () => {
    const token = localStorage.getItem('token');
    localStorage.removeItem('token');
    localStorage.removeItem('refreshToken');
    localStorage.removeItem('user');

    if (token && typeof fetch === 'function') {
      fetch(`${API_URL}/auth/logout`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({}),
        keepalive: true
      }).catch(() => {});
    }
  },

  logoutAll: async () => {
    try {
      await api.post('/auth/logout-all');
    } finally {
      localStorage.removeItem('token');
      localStorage.removeItem('refreshToken');
      localStorage.removeItem('user');
    }
  },

  getProfile: async () => {
    const response = await api.get('/auth/profile');
    return response.data;
  },

  getCurrentUser: () => {
    const userStr = localStorage.getItem('user');
    if (!userStr) return null;
    try {
      return JSON.parse(userStr);
    } catch (_err) {
      localStorage.removeItem('user');
      return null;
    }
  },

  changePassword: async (oldPassword, newPassword) => {
    const response = await api.put('/auth/change-password', {
      oldPassword,
      newPassword
    });
    syncSessionTokens(response.data?.data);
    return response.data;
  }
};

export default authService;
