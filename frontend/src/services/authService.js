import api from './api';

const API_URL = process.env.REACT_APP_BACKEND_URL || 'http://localhost:5000/api';

const syncSessionTokens = (data) => {
  if (!data) return;
  if (data.accessToken) {
    localStorage.setItem('token', data.accessToken);
  }
  if (data.refreshToken) {
    localStorage.setItem('refreshToken', data.refreshToken);
  }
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

  register: async (userData) => {
    const response = await api.post('/auth/register', userData);
    return response.data;
  },

  logout: () => {
    const token = localStorage.getItem('token');
    const refreshToken = localStorage.getItem('refreshToken');
    localStorage.removeItem('token');
    localStorage.removeItem('refreshToken');
    localStorage.removeItem('user');

    if (token && typeof fetch === 'function') {
      fetch(`${API_URL}/auth/logout`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ refreshToken: refreshToken || null }),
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
