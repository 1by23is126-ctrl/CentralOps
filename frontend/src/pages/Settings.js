import React, { useEffect, useState } from 'react';
import { motion } from 'framer-motion';
import { useAuth } from '../context/AuthContext';
import { useTheme } from '../context/ThemeContext';
import api from '../services/api';
import { PageHeader, OpsTabs } from '../components/OpsUI';
import {
  SunIcon,
  MoonIcon,
  BellIcon,
  ShieldCheckIcon,
  ArrowDownTrayIcon,
  ClockIcon,
  DocumentTextIcon,
  Cog6ToothIcon,
  SparklesIcon,
} from '@heroicons/react/24/outline';

const defaultPrefs = {
  reducedMotion: false,
  emailNotifications: true,
  pushNotifications: true,
  weeklyDigest: true,
  exportFormat: 'json'
};

const tabConfig = [
  { id: 'Preferences', icon: Cog6ToothIcon, roles: ['admin', 'manager', 'employee'] },
  { id: 'Notifications', icon: BellIcon, roles: ['admin', 'manager', 'employee'] },
  { id: 'Account', icon: ShieldCheckIcon, roles: ['admin', 'manager', 'employee'] },
  { id: 'AI Engine', icon: SparklesIcon, roles: ['admin', 'manager', 'employee'] },
  { id: 'Sessions', icon: ClockIcon, roles: ['admin', 'manager', 'employee'] },
  { id: 'Export', icon: ArrowDownTrayIcon, roles: ['admin', 'manager', 'employee'] },
  { id: 'Activity Logs', icon: DocumentTextIcon, roles: ['admin'] },
];

const Settings = () => {
  const { user } = useAuth();
  const { isDark, setTheme } = useTheme();
  const tabs = tabConfig.filter((t) => t.roles.includes(user?.role));
  const [activeTab, setActiveTab] = useState(tabs[0]?.id || 'Preferences');
  const [prefs, setPrefs] = useState(defaultPrefs);
  const [auditLogs, setAuditLogs] = useState([]);
  const [aiConfig, setAiConfig] = useState(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    const validIds = tabConfig.filter((t) => t.roles.includes(user?.role)).map((t) => t.id);
    if (!validIds.includes(activeTab)) setActiveTab(validIds[0] || 'Preferences');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    try {
      const stored = localStorage.getItem('centralops_settings');
      if (stored) setPrefs({ ...defaultPrefs, ...JSON.parse(stored) });
    } catch {
      // ignore malformed storage
    }
  }, []);

  useEffect(() => {
    localStorage.setItem('centralops_settings', JSON.stringify(prefs));
    document.documentElement.setAttribute('data-reduced-motion', prefs.reducedMotion ? 'true' : 'false');
  }, [prefs]);

  useEffect(() => {
    if (activeTab === 'Activity Logs' && user?.role === 'admin') {
      api.get('/audits/recent').then((res) => setAuditLogs(res.data.data.logs || [])).catch(() => setAuditLogs([]));
    }
    if (activeTab === 'AI Engine') {
      api.get('/ai/config').then((res) => setAiConfig(res.data.data.config || null)).catch(() => setAiConfig(null));
    }
  }, [activeTab, user?.role]);

  const onToggle = (key) => setPrefs((prev) => ({ ...prev, [key]: !prev[key] }));
  const hasToken = !!localStorage.getItem('token');

  const exportSettings = () => {
    const blob = new Blob([JSON.stringify({ settings: prefs, exportedAt: new Date().toISOString() }, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = 'centralops-settings-export.json'; a.click();
    URL.revokeObjectURL(url);
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  };

  return (
    <div className="max-w-4xl space-y-5">
      <PageHeader
        icon={Cog6ToothIcon}
        title="Settings"
        subtitle="Manage workspace appearance, notifications, AI transparency, and account controls"
      />

      <OpsTabs
        layoutGroup="settings-tabs"
        activeTab={activeTab}
        onChange={setActiveTab}
        tabs={tabs.map((t) => ({ id: t.id, label: t.id }))}
      />

      <motion.div
        key={activeTab}
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
      >
          {activeTab === 'Preferences' && (
            <div className="space-y-3">
              <SettingsCard title="Appearance" description="Choose your preferred visual theme.">
                <div className="flex gap-2 mt-3">
                  <ThemeButton active={isDark} onClick={() => setTheme('dark')} icon={MoonIcon} label="Dark" />
                  <ThemeButton active={!isDark} onClick={() => setTheme('light')} icon={SunIcon} label="Light" />
                </div>
              </SettingsCard>
              <SettingsCard title="Reduced Motion" description="Minimize non-essential UI animations for accessibility.">
                <Toggle enabled={prefs.reducedMotion} onToggle={() => onToggle('reducedMotion')} />
              </SettingsCard>
            </div>
          )}

          {activeTab === 'Notifications' && (
            <div className="space-y-3">
              <SettingsCard title="Email Notifications" description="Preference for incident and compliance summaries.">
                <Toggle enabled={prefs.emailNotifications} onToggle={() => onToggle('emailNotifications')} />
              </SettingsCard>
              <SettingsCard title="Push Notifications" description="Browser alerts for high-priority operational events.">
                <Toggle enabled={prefs.pushNotifications} onToggle={() => onToggle('pushNotifications')} />
              </SettingsCard>
              <SettingsCard title="Weekly Digest" description="Weekly summary of team and operational metrics.">
                <Toggle enabled={prefs.weeklyDigest} onToggle={() => onToggle('weeklyDigest')} />
              </SettingsCard>
            </div>
          )}

          {activeTab === 'Account' && (
            <div className="surface-bg border app-border rounded-xl overflow-hidden">
              <div className="px-5 py-4 border-b app-border">
                <p className="text-xs font-semibold text-secondary uppercase tracking-wide">Account Information</p>
              </div>
              {[
                { label: 'Name', value: user?.name || '—' },
                { label: 'Email', value: user?.email || '—' },
                { label: 'Role', value: (user?.role || '—').toUpperCase() },
                { label: 'Authentication', value: 'JWT-based session active' },
                { label: 'Access Level', value: user?.role === 'admin' ? 'Full administrative access' : user?.role === 'manager' ? 'Team management access' : 'Standard employee access' },
              ].map(({ label, value }, i) => (
                <div key={label} className={`flex items-center justify-between px-5 py-3.5 ${i > 0 ? 'border-t app-border' : ''}`}>
                  <p className="text-xs text-muted">{label}</p>
                  <p className="text-xs font-medium text-primary">{value}</p>
                </div>
              ))}
            </div>
          )}

          {activeTab === 'AI Engine' && (
            <div className="surface-bg border app-border rounded-xl p-5 space-y-4">
              <div>
                <h2 className="text-sm font-bold text-primary">AI Operations Intelligence Configuration</h2>
                <p className="text-xs text-muted mt-0.5">Transparent status of how CentralOps computes operational insights.</p>
              </div>
              {aiConfig ? (
                <div className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="p-3.5 muted-bg rounded-lg border app-border">
                      <p className="text-[11px] text-muted">Engine</p>
                      <p className="text-xs font-semibold text-primary mt-0.5">{aiConfig.modelLabel}</p>
                    </div>
                    <div className="p-3.5 muted-bg rounded-lg border app-border">
                      <p className="text-[11px] text-muted">RBAC Scope</p>
                      <p className="text-xs font-semibold text-[#d4af37] uppercase mt-0.5">{aiConfig.rbacScope}</p>
                    </div>
                  </div>
                  <div className="p-3.5 muted-bg rounded-lg border app-border">
                    <p className="text-[11px] text-muted">Methodology</p>
                    <p className="text-xs text-secondary mt-0.5">{aiConfig.methodology}</p>
                  </div>
                  <div className="p-3.5 rounded-lg bg-[#d4af37]/10 border border-[#d4af37]/25 text-xs text-primary">
                    {aiConfig.disclaimer}
                  </div>
                </div>
              ) : (
                <p className="text-xs text-muted">Loading AI configuration...</p>
              )}
            </div>
          )}

          {activeTab === 'Sessions' && (
            <div className="surface-bg border app-border rounded-xl overflow-hidden">
              <div className="px-5 py-4 border-b app-border">
                <p className="text-xs font-semibold text-secondary uppercase tracking-wide">Session Information</p>
              </div>
              {[
                { label: 'Status', value: hasToken ? 'Authenticated' : 'Not authenticated' },
                { label: 'Last Login', value: user?.lastLogin ? new Date(user.lastLogin).toLocaleString() : 'Current active session' },
                { label: 'Scope', value: 'Current browser session' },
              ].map(({ label, value }, i) => (
                <div key={label} className={`flex items-center justify-between px-5 py-3.5 ${i > 0 ? 'border-t app-border' : ''}`}>
                  <p className="text-xs text-muted">{label}</p>
                  <p className="text-xs font-medium text-primary">{value}</p>
                </div>
              ))}
            </div>
          )}

          {activeTab === 'Export' && (
            <div className="space-y-3">
              <SettingsCard title="Export Format" description="Choose the data format for settings export.">
                <div className="mt-3">
                  <select
                    value={prefs.exportFormat}
                    onChange={(e) => setPrefs((p) => ({ ...p, exportFormat: e.target.value }))}
                    className="px-3 py-2 text-xs ops-input"
                  >
                    <option value="json">JSON</option>
                    <option value="csv">CSV</option>
                  </select>
                </div>
              </SettingsCard>
              <button
                type="button"
                onClick={exportSettings}
                className={`flex items-center gap-2 px-4 py-2.5 rounded-lg text-xs font-semibold transition-all ${
                  saved
                    ? 'bg-emerald-500/15 text-emerald-400 border border-emerald-500/30'
                    : 'ops-btn-primary'
                }`}
              >
                <ArrowDownTrayIcon className="w-3.5 h-3.5" />
                {saved ? 'Exported!' : 'Export Settings Snapshot'}
              </button>
            </div>
          )}

          {activeTab === 'Activity Logs' && (
            <div className="space-y-2">
              {user?.role !== 'admin' && <p className="text-xs text-muted">Activity logs are visible to admins only.</p>}
              {user?.role === 'admin' && auditLogs.length === 0 && <p className="text-xs text-muted">No recent activity found.</p>}
              {user?.role === 'admin' && auditLogs.map((log) => (
                <div key={log.id || log.timestamp} className="flex items-center justify-between p-3 surface-bg rounded-lg border app-border hover:bg-[color:var(--bg-muted)] transition-colors">
                  <p className="text-xs text-primary">{log.action.replace(/_/g, ' ')}</p>
                  <p className="text-[11px] text-muted">{new Date(log.timestamp).toLocaleString()}</p>
                </div>
              ))}
            </div>
          )}
        </motion.div>
    </div>
  );
};

const SettingsCard = ({ title, description, children }) => (
  <div className="surface-bg border app-border rounded-xl p-4 flex items-start justify-between gap-4">
    <div className="flex-1">
      <p className="text-xs sm:text-sm font-semibold text-primary">{title}</p>
      <p className="text-xs text-muted mt-0.5">{description}</p>
      {children}
    </div>
  </div>
);

const Toggle = ({ enabled, onToggle }) => (
  <button
    type="button"
    onClick={onToggle}
    className={`mt-3 relative inline-flex h-5 w-9 items-center rounded-full transition-colors duration-200 focus:outline-none ${enabled ? 'bg-[#d4af37]' : 'bg-[color:var(--border-color)]'}`}
    role="switch"
    aria-checked={enabled}
  >
    <span
      className="inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow-sm transition-transform duration-200"
      style={{ transform: enabled ? 'translateX(18px)' : 'translateX(2px)' }}
    />
  </button>
);

const ThemeButton = ({ active, onClick, icon: Icon, label }) => (
  <button
    type="button"
    onClick={onClick}
    className={`flex items-center gap-2 px-4 py-2 rounded-lg text-xs font-medium border transition-all ${
      active
        ? 'bg-[#d4af37]/15 border-[#d4af37]/40 text-[#d4af37]'
        : 'border-[color:var(--border-color)] text-muted hover:text-secondary hover:border-[color:var(--text-muted)]'
    }`}
  >
    <Icon className="w-3.5 h-3.5" />
    {label}
  </button>
);

export default Settings;
