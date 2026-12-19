/**
 * Web Audio API Sound Engine for CentralOps Notifications
 * Respects browser autoplay restrictions by unlocking AudioContext on user gesture.
 */
class SoundEngine {
  constructor() {
    this.ctx = null;
    this.unlocked = false;
    this._bindUnlock();
  }

  _bindUnlock() {
    if (typeof window === 'undefined') return;
    const unlock = () => {
      try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        if (!this.ctx) this.ctx = new AudioCtx();
        if (this.ctx.state === 'suspended') {
          this.ctx.resume().catch(() => {});
        }
        this.unlocked = true;
      } catch (_) {}
    };
    window.addEventListener('pointerdown', unlock, { once: true, passive: true });
    window.addEventListener('keydown', unlock, { once: true, passive: true });
  }

  _getContext() {
    if (typeof window === 'undefined') return null;
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    if (!this.ctx) {
      try {
        this.ctx = new AudioCtx();
      } catch (_) {
        return null;
      }
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  _playTone(freq, startOffset, duration, type = 'sine', peakGain = 0.14) {
    const ctx = this._getContext();
    if (!ctx || ctx.state === 'suspended') return;
    try {
      const now = ctx.currentTime + startOffset;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = type;
      osc.frequency.setValueAtTime(freq, now);
      gain.gain.setValueAtTime(0.001, now);
      gain.gain.exponentialRampToValueAtTime(peakGain, now + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, now + duration);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + duration + 0.02);
    } catch (_) {}
  }

  playForNotification(notification) {
    if (!notification) return;
    const category = String(notification.category || '').toLowerCase();
    const priority = String(notification.priority || '').toLowerCase();

    if (priority === 'critical') {
      // Authoritative two-tone critical alert
      this._playTone(880, 0, 0.18, 'triangle', 0.18);
      this._playTone(660, 0.2, 0.18, 'triangle', 0.18);
      this._playTone(880, 0.42, 0.25, 'triangle', 0.2);
      return;
    }

    if (category === 'summon') {
      // Distinct 3-note rising attention chime
      this._playTone(587.33, 0, 0.16, 'sine', 0.16);
      this._playTone(739.99, 0.14, 0.16, 'sine', 0.16);
      this._playTone(987.77, 0.28, 0.28, 'sine', 0.18);
      return;
    }

    if (category === 'meeting' || category === 'meeting_reminder') {
      // Warm calendar double-bell
      this._playTone(523.25, 0, 0.18, 'sine', 0.13);
      this._playTone(659.25, 0.16, 0.24, 'sine', 0.13);
      return;
    }

    if (category === 'task' || priority === 'high') {
      // Crisp task ping
      this._playTone(698.46, 0, 0.14, 'sine', 0.1);
    }
  }
}

export const soundEngine = new SoundEngine();
export default soundEngine;
