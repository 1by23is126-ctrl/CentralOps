import api from '../services/api';

function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export function isPushSupported() {
  return (
    typeof window !== 'undefined' &&
    'Notification' in window &&
    'serviceWorker' in navigator &&
    'PushManager' in window
  );
}

export function getNotificationPermission() {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
  return window.Notification.permission;
}

export async function registerServiceWorker() {
  if (!('serviceWorker' in navigator)) return null;
  try {
    return await navigator.serviceWorker.register('/sw.js');
  } catch (err) {
    console.warn('Service worker registration failed:', err);
    return null;
  }
}

/**
 * Requests browser notification permission respectfully (never re-prompts if denied)
 * and subscribes to Web Push if supported.
 */
export async function enableBrowserPush({ userInitiated = false } = {}) {
  if (!isPushSupported()) return { supported: false, permission: 'unsupported' };

  let permission = window.Notification.permission;
  if (permission === 'denied') {
    return { supported: true, permission: 'denied' };
  }

  if (permission === 'default') {
    if (!userInitiated) {
      return { supported: true, permission: 'default' };
    }
    permission = await window.Notification.requestPermission();
  }

  if (permission !== 'granted') {
    return { supported: true, permission };
  }

  try {
    const reg = await registerServiceWorker();
    if (!reg || !reg.pushManager) {
      return { supported: true, permission, subscribed: false };
    }

    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      const keyRes = await api.get('/push/vapid-public-key');
      const publicKey = keyRes.data?.data?.publicKey;
      if (publicKey) {
        sub = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(publicKey)
        });
      }
    }

    if (sub) {
      await api.post('/push/subscribe', { subscription: sub.toJSON ? sub.toJSON() : sub });
    }
    return { supported: true, permission: 'granted', subscribed: Boolean(sub) };
  } catch (err) {
    console.warn('Web Push subscription error:', err);
    return { supported: true, permission, subscribed: false };
  }
}

export function showFallbackDesktopNotification(notification) {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (window.Notification.permission !== 'granted') return;
  if (document.visibilityState === 'visible') return; // In-app pop-up handles visible tabs

  try {
    const n = new window.Notification(notification.title, {
      body: notification.message,
      icon: '/logo192.png',
      tag: `centralops-${notification.id}`
    });
    n.onclick = () => {
      window.focus();
      n.close();
    };
  } catch (_) {}
}
