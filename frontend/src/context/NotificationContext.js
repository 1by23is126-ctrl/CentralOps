import React, { createContext, useContext, useState, useEffect, useRef, useCallback } from 'react';
import { io } from 'socket.io-client';
import api from '../services/api';
import { API_URL } from '../config/api';
import { useAuth } from './AuthContext';
import soundEngine from '../utils/soundEngine';
import { enableBrowserPush, showFallbackDesktopNotification } from '../utils/pushManager';

const NotificationContext = createContext(null);

function getSocketBaseUrl() {
  try {
    if (API_URL.startsWith('http')) {
      return API_URL.replace(/\/api\/?$/, '');
    }
  } catch (_) {}
  return window.location.origin;
}

function isInQuietHours(quietHours) {
  if (!quietHours?.enabled || !quietHours.start || !quietHours.end) return false;
  const now = new Date();
  const curMin = now.getHours() * 60 + now.getMinutes();
  const [sh, sm] = String(quietHours.start).split(':').map(Number);
  const [eh, em] = String(quietHours.end).split(':').map(Number);
  if (!Number.isFinite(sh) || !Number.isFinite(eh)) return false;
  const startMin = sh * 60 + (sm || 0);
  const endMin = eh * 60 + (em || 0);
  if (startMin <= endMin) {
    return curMin >= startMin && curMin < endMin;
  }
  return curMin >= startMin || curMin < endMin;
}

export const NotificationProvider = ({ children }) => {
  const { user, isAuthenticated } = useAuth();
  const [connected, setConnected] = useState(false);
  const [notifications, setNotifications] = useState([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [preferences, setPreferences] = useState({
    soundEnabled: true,
    desktopPushEnabled: true,
    toastEnabled: true,
    popupCategories: ['summon', 'alert', 'meeting_reminder', 'meeting'],
    quietHours: { enabled: false, start: '22:00', end: '08:00' },
    groupRelated: true,
    popupDurationMs: 5500,
    mutedCategories: []
  });
  const [activeSummons, setActiveSummons] = useState([]);
  const [sentSummons, setSentSummons] = useState([]);
  const [criticalQueue, setCriticalQueue] = useState([]);
  const [toastQueue, setToastQueue] = useState([]);
  const [onlineUserIds, setOnlineUserIds] = useState(new Set());

  const socketRef = useRef(null);
  const seenIdsRef = useRef(new Set());
  const prefsRef = useRef(preferences);
  prefsRef.current = preferences;

  const dismissToast = useCallback((id) => {
    setToastQueue((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const shouldShowPopup = useCallback((notif, prefs) => {
    if (!notif || notif.read || notif.acknowledged) return false;
    const priority = String(notif.priority || 'normal').toLowerCase();
    const category = String(notif.category || 'general').toLowerCase();

    // Background / informational events NEVER interrupt with popups
    if (priority === 'informational' || priority === 'background') return false;
    if (prefs.toastEnabled === false) return false;
    if (isInQuietHours(prefs.quietHours)) return false;

    const muted = Array.isArray(prefs.mutedCategories) ? prefs.mutedCategories : [];
    if (muted.includes(category)) return false;

    if (priority === 'high') return true;
    // Normal priority only pops up if user enabled popups for that category
    const allowedCats = Array.isArray(prefs.popupCategories)
      ? prefs.popupCategories
      : ['summon', 'alert', 'meeting_reminder', 'meeting'];
    return allowedCats.includes(category);
  }, []);

  const handleIncomingNotification = useCallback(
    (notif, { isRecovery = false } = {}) => {
      if (!notif || !notif.id) return;

      setNotifications((prev) => {
        const exists = prev.some((n) => n.id === notif.id);
        if (exists) {
          return prev.map((n) => (n.id === notif.id ? notif : n));
        }
        return [notif, ...prev];
      });

      if (!notif.read) {
        setUnreadCount((prev) => (seenIdsRef.current.has(notif.id) ? prev : prev + 1));
      }

      const alreadyProcessed = seenIdsRef.current.has(notif.id);
      seenIdsRef.current.add(notif.id);

      if (socketRef.current?.connected) {
        socketRef.current.emit('notification:delivered', { notificationId: notif.id });
      }

      if (alreadyProcessed && !isRecovery) return;

      const prefs = prefsRef.current;
      const isMandatory = notif.priority === 'critical' || notif.category === 'summon';
      const quiet = isInQuietHours(prefs.quietHours);
      const isMuted =
        !isMandatory &&
        Array.isArray(prefs.mutedCategories) &&
        prefs.mutedCategories.includes(notif.category);

      if (!isMuted && (!quiet || isMandatory) && (prefs.soundEnabled !== false || isMandatory)) {
        if (isMandatory || notif.priority === 'high') {
          soundEngine.playForNotification(notif);
        }
      }

      if (!isMuted && (!quiet || isMandatory)) {
        showFallbackDesktopNotification(notif);
      }

      // Summons are handled by activeSummons overlay
      if (notif.category === 'summon' && notif.metadata?.summonId && !notif.acknowledged) {
        return;
      }

      // Critical notifications remain persistent until acknowledged
      if (notif.priority === 'critical' && !notif.acknowledged) {
        setCriticalQueue((prev) => (prev.some((c) => c.id === notif.id) ? prev : [...prev, notif]));
        if (socketRef.current?.connected) {
          socketRef.current.emit('notification:seen', { notificationId: notif.id });
        }
        return;
      }

      // Never re-pop non-critical toasts on reconnect recovery
      if (isRecovery) return;

      if (shouldShowPopup(notif, prefs)) {
        setToastQueue((prev) => {
          if (prev.some((t) => t.id === notif.id)) return prev;
          // Group related notifications if enabled
          if (prefs.groupRelated !== false && notif.groupKey) {
            const idx = prev.findIndex((t) => t.groupKey === notif.groupKey);
            if (idx !== -1) {
              const next = [...prev];
              next[idx] = notif;
              return next;
            }
          }
          // Cap at 2 simultaneous popups to prevent screen clutter
          return [notif, ...prev].slice(0, 2);
        });

        const duration = Math.min(12000, Math.max(3000, Number(prefs.popupDurationMs) || 5500));
        setTimeout(() => {
          setToastQueue((prev) => prev.filter((t) => t.id !== notif.id));
        }, notif.priority === 'high' ? Math.max(duration, 7500) : duration);
      }
    },
    [shouldShowPopup]
  );

  const fetchInitialData = useCallback(async () => {
    if (!isAuthenticated) return;
    try {
      const [notifRes, countRes, prefRes, activeSumRes] = await Promise.all([
        api.get('/notifications'),
        api.get('/notifications/unread-count'),
        api.get('/notifications/preferences').catch(() => ({ data: { data: {} } })),
        api.get('/summons/active').catch(() => ({ data: { data: { summons: [] } } }))
      ]);

      const list = notifRes.data?.data?.notifications || [];
      list.forEach((n) => seenIdsRef.current.add(n.id));
      setNotifications(list);
      setUnreadCount(countRes.data?.data?.count ?? list.filter((n) => !n.read).length);

      if (prefRes.data?.data?.preferences) {
        setPreferences((prev) => ({ ...prev, ...prefRes.data.data.preferences }));
      }

      const activeSums = activeSumRes.data?.data?.summons || [];
      setActiveSummons(activeSums);

      const unackCritical = list.filter((n) => n.priority === 'critical' && !n.acknowledged && !n.archived);
      if (unackCritical.length > 0) {
        setCriticalQueue(unackCritical);
      }

      if (user && ['admin', 'manager'].includes(user.role)) {
        const sentRes = await api.get('/summons/sent').catch(() => ({ data: { data: { summons: [] } } }));
        setSentSummons(sentRes.data?.data?.summons || []);
      }
    } catch (err) {
      console.error('Failed to load notifications:', err);
    }
  }, [isAuthenticated, user]);

  useEffect(() => {
    if (!isAuthenticated || !user) {
      if (socketRef.current) {
        socketRef.current.disconnect();
        socketRef.current = null;
      }
      setConnected(false);
      setNotifications([]);
      setUnreadCount(0);
      setActiveSummons([]);
      setSentSummons([]);
      setCriticalQueue([]);
      setToastQueue([]);
      seenIdsRef.current.clear();
      return;
    }

    fetchInitialData();
    enableBrowserPush({ userInitiated: false }).catch(() => {});

    const token = localStorage.getItem('token');
    const socket = io(getSocketBaseUrl(), {
      ...(token ? { auth: { token } } : {}),
      withCredentials: true,
      transports: ['websocket', 'polling'],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 10000
    });
    socketRef.current = socket;

    socket.on('connect', () => setConnected(true));
    socket.on('disconnect', () => setConnected(false));

    socket.on('notification:new', (notif) => {
      handleIncomingNotification(notif);
    });

    socket.on('notifications:missed', (payload = {}) => {
      const missed = payload.notifications || [];
      for (const n of missed) {
        handleIncomingNotification(n, { isRecovery: true });
      }
    });

    socket.on('notification:updated', (updated) => {
      setNotifications((prev) => prev.map((n) => (n.id === updated.id ? updated : n)));
      if (updated.read || updated.acknowledged) {
        setCriticalQueue((prev) => prev.filter((c) => c.id !== updated.id));
        setToastQueue((prev) => prev.filter((t) => t.id !== updated.id));
      }
      api
        .get('/notifications/unread-count')
        .then((res) => setUnreadCount(res.data?.data?.count ?? 0))
        .catch(() => {});
    });

    socket.on('notification:all_read', () => {
      setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
      setUnreadCount(0);
    });

    socket.on('notification:deleted', ({ id }) => {
      setNotifications((prev) => prev.filter((n) => n.id !== id));
      setToastQueue((prev) => prev.filter((t) => t.id !== id));
      setCriticalQueue((prev) => prev.filter((c) => c.id !== id));
    });

    socket.on('notification:cleared', ({ removedIds = [] }) => {
      const removed = new Set(removedIds.map(String));
      setNotifications((prev) => prev.filter((n) => !removed.has(String(n.id))));
    });

    socket.on('summon:incoming', (summon) => {
      setActiveSummons((prev) => [summon, ...prev.filter((s) => s.id !== summon.id)]);
      soundEngine.playForNotification({ category: 'summon', priority: summon.priority });
      socket.emit('summon:seen', { summonId: summon.id });
    });

    socket.on('summons:pending', ({ summons = [] }) => {
      if (summons.length > 0) {
        setActiveSummons(summons);
        soundEngine.playForNotification({ category: 'summon', priority: summons[0].priority });
        summons.forEach((s) => socket.emit('summon:seen', { summonId: s.id }));
      }
    });

    socket.on('summon:created', (summon) => {
      setSentSummons((prev) => [summon, ...prev.filter((s) => s.id !== summon.id)]);
    });

    socket.on('summon:status_update', (summon) => {
      setSentSummons((prev) => prev.map((s) => (s.id === summon.id ? summon : s)));
      if (!['sending', 'delivered', 'seen'].includes(summon.status)) {
        setActiveSummons((prev) => prev.filter((s) => s.id !== summon.id));
      }
    });

    socket.on('presence:update', ({ userId: uid, online }) => {
      setOnlineUserIds((prev) => {
        const next = new Set(prev);
        if (online) next.add(String(uid));
        else next.delete(String(uid));
        return next;
      });
    });

    return () => {
      socket.disconnect();
      socketRef.current = null;
    };
  }, [isAuthenticated, user, fetchInitialData, handleIncomingNotification]);

  const markAsRead = useCallback(async (id) => {
    await api.put(`/notifications/${id}/read`);
    setNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, read: true } : n)));
    setUnreadCount((prev) => Math.max(0, prev - 1));
  }, []);

  const markAllAsRead = useCallback(async () => {
    await api.put('/notifications/mark-all-read');
    setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
    setUnreadCount(0);
  }, []);

  const acknowledgeNotification = useCallback(async (id, response = 'acknowledged') => {
    const res = await api.put(`/notifications/${id}/acknowledge`, { response });
    const updated = res.data?.data?.notification;
    if (updated) {
      setNotifications((prev) => prev.map((n) => (n.id === id ? updated : n)));
    }
    setCriticalQueue((prev) => prev.filter((c) => c.id !== id));
    setToastQueue((prev) => prev.filter((t) => t.id !== id));
    setUnreadCount((prev) => Math.max(0, prev - 1));
    return updated;
  }, []);

  const archiveNotification = useCallback(async (id) => {
    await api.put(`/notifications/${id}/archive`);
    setNotifications((prev) => prev.filter((n) => n.id !== id));
    setToastQueue((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const deleteNotification = useCallback(async (id) => {
    await api.delete(`/notifications/${id}`);
    setNotifications((prev) => prev.filter((n) => n.id !== id));
    setToastQueue((prev) => prev.filter((t) => t.id !== id));
    setCriticalQueue((prev) => prev.filter((c) => c.id !== id));
  }, []);

  const clearHistory = useCallback(async ({ onlyRead = true } = {}) => {
    const res = await api.delete(`/notifications/clear?onlyRead=${onlyRead}`);
    await fetchInitialData();
    return res.data?.data;
  }, [fetchInitialData]);

  const respondToSummon = useCallback(async (summonId, status, note = '') => {
    const res = await api.put(`/summons/${summonId}/respond`, { status, note });
    const updated = res.data?.data?.summon;
    setActiveSummons((prev) => prev.filter((s) => s.id !== summonId));
    return updated;
  }, []);

  const sendSummon = useCallback(async (payload) => {
    const res = await api.post('/summons', payload);
    const created = res.data?.data?.summons || [];
    setSentSummons((prev) => [...created, ...prev]);
    return created;
  }, []);

  const resendSummon = useCallback(async (summonId) => {
    const res = await api.post(`/summons/${summonId}/resend`);
    const updated = res.data?.data?.summon;
    if (updated) {
      setSentSummons((prev) => prev.map((s) => (s.id === summonId ? updated : s)));
    }
    return updated;
  }, []);

  const updatePreferences = useCallback(async (patch) => {
    const res = await api.put('/notifications/preferences', patch);
    const prefs = res.data?.data?.preferences;
    if (prefs) setPreferences((prev) => ({ ...prev, ...prefs }));
    return prefs;
  }, []);

  const value = {
    connected,
    notifications,
    unreadCount,
    preferences,
    activeSummons,
    sentSummons,
    criticalQueue,
    toastQueue,
    onlineUserIds,
    refreshNotifications: fetchInitialData,
    markAsRead,
    markAllAsRead,
    acknowledgeNotification,
    archiveNotification,
    deleteNotification,
    clearHistory,
    respondToSummon,
    sendSummon,
    resendSummon,
    updatePreferences,
    dismissToast
  };

  return <NotificationContext.Provider value={value}>{children}</NotificationContext.Provider>;
};

export const useNotifications = () => {
  const ctx = useContext(NotificationContext);
  if (!ctx) {
    throw new Error('useNotifications must be used within NotificationProvider');
  }
  return ctx;
};
