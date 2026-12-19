import React, { useState } from 'react';
import { useNotifications } from '../../context/NotificationContext';
import { SectionCard } from '../OpsUI';
import { enableBrowserPush, getNotificationPermission } from '../../utils/pushManager';
import soundEngine from '../../utils/soundEngine';

const MUTABLE_CATEGORIES = [
  { id: 'task', label: 'Task Updates' },
  { id: 'meeting', label: 'Meeting Updates' },
  { id: 'reminder', label: 'General Reminders' },
  { id: 'announcement', label: 'Announcements' },
  { id: 'system', label: 'System Notices' }
];

export default function NotificationPreferencesPanel() {
  const { preferences, updatePreferences } = useNotifications();
  const [pushStatus, setPushStatus] = useState(getNotificationPermission());
  const [saving, setSaving] = useState(false);

  const togglePref = async (key) => {
    setSaving(true);
    try {
      await updatePreferences({ [key]: !preferences[key] });
    } finally {
      setSaving(false);
    }
  };

  const toggleMuted = async (catId) => {
    const current = preferences.mutedCategories || [];
    const next = current.includes(catId) ? current.filter((c) => c !== catId) : [...current, catId];
    setSaving(true);
    try {
      await updatePreferences({ mutedCategories: next });
    } finally {
      setSaving(false);
    }
  };

  const handleEnablePush = async () => {
    const res = await enableBrowserPush({ userInitiated: true });
    setPushStatus(res.permission);
  };

  return (
    <SectionCard
      title="Notification Preferences"
      subtitle="Configure sound, pop-ups, and browser push notifications. Critical alerts and employee summons remain mandatory."
    >
      <div className="space-y-5">
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <label className="flex items-center justify-between p-4 rounded-xl border border-[var(--border-color)] bg-[var(--surface-subtle)] cursor-pointer">
            <div>
              <p className="text-sm font-medium text-primary">Notification Sounds</p>
              <p className="text-xs text-secondary">Distinct chimes per category</p>
            </div>
            <input
              type="checkbox"
              checked={preferences.soundEnabled !== false}
              disabled={saving}
              onChange={() => togglePref('soundEnabled')}
              className="w-4 h-4 accent-[#d4af37]"
            />
          </label>

          <label className="flex items-center justify-between p-4 rounded-xl border border-[var(--border-color)] bg-[var(--surface-subtle)] cursor-pointer">
            <div>
              <p className="text-sm font-medium text-primary">Floating Pop-up Toasts</p>
              <p className="text-xs text-secondary">Instant dashboard pop-ups</p>
            </div>
            <input
              type="checkbox"
              checked={preferences.toastEnabled !== false}
              disabled={saving}
              onChange={() => togglePref('toastEnabled')}
              className="w-4 h-4 accent-[#d4af37]"
            />
          </label>

          <div className="flex items-center justify-between p-4 rounded-xl border border-[var(--border-color)] bg-[var(--surface-subtle)]">
            <div>
              <p className="text-sm font-medium text-primary">Desktop Web Push</p>
              <p className="text-xs text-secondary">
                Status: <span className="font-semibold uppercase">{pushStatus}</span>
              </p>
            </div>
            {pushStatus === 'granted' ? (
              <span className="px-2.5 py-1 rounded-lg bg-emerald-500/15 text-emerald-400 text-xs font-semibold">
                Enabled
              </span>
            ) : pushStatus === 'denied' ? (
              <span className="px-2.5 py-1 rounded-lg bg-red-500/15 text-red-400 text-xs font-semibold">
                Blocked in Browser
              </span>
            ) : (
              <button
                type="button"
                onClick={handleEnablePush}
                className="px-3 py-1.5 rounded-lg bg-[#d4af37] text-slate-950 text-xs font-semibold"
              >
                Enable Push
              </button>
            )}
          </div>
        </div>

        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={() => soundEngine.playForNotification({ category: 'summon', priority: 'high' })}
            className="px-3 py-1.5 rounded-lg border border-[var(--border-color)] text-xs font-medium text-primary hover:bg-[var(--surface-subtle)]"
          >
            Test Summon Sound
          </button>
          <button
            type="button"
            onClick={() => soundEngine.playForNotification({ category: 'meeting', priority: 'normal' })}
            className="px-3 py-1.5 rounded-lg border border-[var(--border-color)] text-xs font-medium text-primary hover:bg-[var(--surface-subtle)]"
          >
            Test Meeting Sound
          </button>
        </div>

        <div>
          <p className="text-xs font-semibold uppercase tracking-wider text-secondary mb-2">
            Mute Non-Critical Categories
          </p>
          <div className="flex flex-wrap gap-2">
            {MUTABLE_CATEGORIES.map((cat) => {
              const isMuted = (preferences.mutedCategories || []).includes(cat.id);
              return (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => toggleMuted(cat.id)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition ${
                    isMuted
                      ? 'bg-red-500/15 border-red-500/40 text-red-400'
                      : 'bg-[var(--surface-subtle)] border-[var(--border-color)] text-primary'
                  }`}
                >
                  {cat.label}: {isMuted ? 'Muted' : 'Active'}
                </button>
              );
            })}
          </div>
        </div>
      </div>
    </SectionCard>
  );
}
