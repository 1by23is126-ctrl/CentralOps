import React, { useState } from 'react';
import { useNotifications } from '../../context/NotificationContext';
import { SectionCard } from '../OpsUI';
import { GlassToggle, GlassSegmentedControl } from '../ui/LiquidGlass';
import { enableBrowserPush, getNotificationPermission } from '../../utils/pushManager';
import soundEngine from '../../utils/soundEngine';

const CONFIGURABLE_CATEGORIES = [
  { id: 'task', label: 'Task Assignments & Updates' },
  { id: 'meeting', label: 'Meeting Scheduling & Changes' },
  { id: 'meeting_reminder', label: 'Meeting Reminders' },
  { id: 'announcement', label: 'Announcements' },
  { id: 'reminder', label: 'Operational Reminders' },
  { id: 'system', label: 'System Notices' }
];

const DURATION_OPTIONS = [
  { value: 4000, label: '4s' },
  { value: 5500, label: '5.5s' },
  { value: 8000, label: '8s' },
  { value: 10000, label: '10s' }
];

export default function NotificationPreferencesPanel() {
  const { preferences, updatePreferences } = useNotifications();
  const [pushStatus, setPushStatus] = useState(getNotificationPermission());
  const [saving, setSaving] = useState(false);

  const popupCategories = Array.isArray(preferences.popupCategories)
    ? preferences.popupCategories
    : ['summon', 'alert', 'meeting_reminder', 'meeting'];

  const quietHours = preferences.quietHours || { enabled: false, start: '22:00', end: '08:00' };

  const patchPref = async (patch) => {
    setSaving(true);
    try {
      await updatePreferences(patch);
    } finally {
      setSaving(false);
    }
  };

  const togglePopupCategory = async (catId) => {
    const has = popupCategories.includes(catId);
    const next = has ? popupCategories.filter((c) => c !== catId) : [...popupCategories, catId];
    await patchPref({ popupCategories: next });
  };

  const handleEnablePush = async () => {
    const res = await enableBrowserPush({ userInitiated: true });
    setPushStatus(res.permission);
  };

  return (
    <div className="space-y-5">
      <SectionCard
        title="Notification Preferences"
        subtitle="Control popups, quiet hours, grouping, and sound behaviour. Critical security alerts and employee summons remain mandatory."
      >
        <div className="p-5 space-y-6">
          {/* Core Controls */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3.5">
            <div className="flex items-center justify-between p-4 rounded-xl border border-[color:var(--glass-border-subtle)] bg-[var(--surface-subtle)]">
              <div>
                <p className="text-xs font-semibold text-primary">Floating Popups</p>
                <p className="text-[11px] text-secondary mt-0.5">Show important popups</p>
              </div>
              <GlassToggle
                label="Floating Popups"
                checked={preferences.toastEnabled !== false}
                disabled={saving}
                onChange={(val) => patchPref({ toastEnabled: val })}
              />
            </div>

            <div className="flex items-center justify-between p-4 rounded-xl border border-[color:var(--glass-border-subtle)] bg-[var(--surface-subtle)]">
              <div>
                <p className="text-xs font-semibold text-primary">Sound Cues</p>
                <p className="text-[11px] text-secondary mt-0.5">Subtle chimes per category</p>
              </div>
              <GlassToggle
                label="Sound Cues"
                checked={preferences.soundEnabled !== false}
                disabled={saving}
                onChange={(val) => patchPref({ soundEnabled: val })}
              />
            </div>

            <div className="flex items-center justify-between p-4 rounded-xl border border-[color:var(--glass-border-subtle)] bg-[var(--surface-subtle)]">
              <div>
                <p className="text-xs font-semibold text-primary">Group Related</p>
                <p className="text-[11px] text-secondary mt-0.5">Collapse duplicate updates</p>
              </div>
              <GlassToggle
                label="Group Related Notifications"
                checked={preferences.groupRelated !== false}
                disabled={saving}
                onChange={(val) => patchPref({ groupRelated: val })}
              />
            </div>

            <div className="flex items-center justify-between p-4 rounded-xl border border-[color:var(--glass-border-subtle)] bg-[var(--surface-subtle)]">
              <div>
                <p className="text-xs font-semibold text-primary">Desktop Web Push</p>
                <p className="text-[11px] text-secondary mt-0.5 uppercase">{pushStatus}</p>
              </div>
              {pushStatus === 'granted' ? (
                <span className="px-2.5 py-1 rounded-full bg-emerald-500/15 text-emerald-400 text-[11px] font-semibold">
                  Enabled
                </span>
              ) : pushStatus === 'denied' ? (
                <span className="px-2.5 py-1 rounded-full bg-rose-500/15 text-rose-400 text-[11px] font-semibold">
                  Blocked
                </span>
              ) : (
                <button
                  type="button"
                  onClick={handleEnablePush}
                  className="px-3 py-1 rounded-full ops-btn-primary text-[11px]"
                >
                  Enable
                </button>
              )}
            </div>
          </div>

          {/* Quiet Hours & Display Duration */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="p-4 rounded-xl border border-[color:var(--glass-border-subtle)] bg-[var(--surface-subtle)] space-y-3">
              <div className="flex items-center justify-between">
                <div>
                  <p className="text-xs font-semibold text-primary">Quiet Hours</p>
                  <p className="text-[11px] text-secondary">Suppress non-critical popups and sounds during focus hours</p>
                </div>
                <GlassToggle
                  label="Quiet Hours"
                  checked={Boolean(quietHours.enabled)}
                  disabled={saving}
                  onChange={(val) => patchPref({ quietHours: { ...quietHours, enabled: val } })}
                />
              </div>
              {quietHours.enabled && (
                <div className="flex items-center gap-3 pt-1">
                  <label className="text-[11px] text-secondary flex items-center gap-1.5">
                    From
                    <input
                      type="time"
                      value={quietHours.start || '22:00'}
                      onChange={(e) => patchPref({ quietHours: { ...quietHours, start: e.target.value } })}
                      className="ops-input px-2 py-1 text-xs"
                    />
                  </label>
                  <label className="text-[11px] text-secondary flex items-center gap-1.5">
                    To
                    <input
                      type="time"
                      value={quietHours.end || '08:00'}
                      onChange={(e) => patchPref({ quietHours: { ...quietHours, end: e.target.value } })}
                      className="ops-input px-2 py-1 text-xs"
                    />
                  </label>
                </div>
              )}
            </div>

            <div className="p-4 rounded-xl border border-[color:var(--glass-border-subtle)] bg-[var(--surface-subtle)] flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <p className="text-xs font-semibold text-primary">Popup Display Duration</p>
                <p className="text-[11px] text-secondary">Auto-dismiss timing for floating popups</p>
              </div>
              <GlassSegmentedControl
                layoutId="notif-duration-lens"
                ariaLabel="Popup Duration"
                value={Number(preferences.popupDurationMs) || 5500}
                onChange={(val) => patchPref({ popupDurationMs: val })}
                options={DURATION_OPTIONS}
              />
            </div>
          </div>

          {/* Per-Category Popup vs Centre-Only Routing */}
          <div>
            <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-muted mb-2.5">
              Category Delivery Behaviour
            </p>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {CONFIGURABLE_CATEGORIES.map((cat) => {
                const isPopup = popupCategories.includes(cat.id);
                return (
                  <button
                    key={cat.id}
                    type="button"
                    disabled={saving}
                    onClick={() => togglePopupCategory(cat.id)}
                    className="flex items-center justify-between px-3.5 py-2.5 rounded-xl border border-[color:var(--glass-border-subtle)] bg-[var(--surface-subtle)] hover:border-[color:var(--glass-border)] text-left transition-colors"
                  >
                    <span className="text-xs font-medium text-primary">{cat.label}</span>
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10.5px] font-semibold ${
                        isPopup
                          ? 'bg-[color:var(--gold-soft)] text-[color:var(--gold-champagne)]'
                          : 'muted-bg text-muted'
                      }`}
                    >
                      {isPopup ? 'Popup + Centre' : 'Centre Only'}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex items-center gap-2.5 pt-1">
            <button
              type="button"
              onClick={() => soundEngine.playForNotification({ category: 'summon', priority: 'high' })}
              className="px-3.5 py-1.5 rounded-full ops-btn-secondary text-xs"
            >
              Test Summon Chime
            </button>
            <button
              type="button"
              onClick={() => soundEngine.playForNotification({ category: 'meeting', priority: 'normal' })}
              className="px-3.5 py-1.5 rounded-full ops-btn-secondary text-xs"
            >
              Test Meeting Chime
            </button>
          </div>
        </div>
      </SectionCard>
    </div>
  );
}
