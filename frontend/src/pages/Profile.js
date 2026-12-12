import React, { useState, useEffect, useCallback } from 'react';
import { motion } from 'framer-motion';
import { useAuth } from '../context/AuthContext';
import api from '../services/api';
import authService from '../services/authService';
import { LoadingState, ErrorBanner, OpsTabs } from '../components/OpsUI';
import { MOTION_DURATION, MOTION_EASE } from '../lib/motion';
import {
  UserCircleIcon,
  EnvelopeIcon,
  PhoneIcon,
  KeyIcon,
  CheckCircleIcon,
  ExclamationCircleIcon,
  PencilSquareIcon,
  ShieldCheckIcon,
} from '@heroicons/react/24/outline';

const Profile = () => {
  const { user } = useAuth();
  const [profile, setProfile] = useState(null);
  const [activity, setActivity] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [activeTab, setActiveTab] = useState('details');

  const fetchProfile = useCallback(async () => {
    setError('');
    try {
      const [profileRes, activityRes] = await Promise.all([
        api.get('/profile/me'),
        api.get('/profile/activity').catch(() => ({ data: { data: { activity: [] } } })),
      ]);
      setProfile(profileRes.data.data.profile);
      setActivity(activityRes.data.data.activity || []);
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to load profile.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchProfile();
  }, [fetchProfile]);

  if (loading) return <LoadingState label="Loading profile..." />;
  if (!profile) return <ErrorBanner message={error || 'Unable to load profile.'} onRetry={fetchProfile} />;

  return (
    <div className="space-y-6" data-testid="profile-page">
      <ProfileHeader profile={profile} role={user?.role} />

      <OpsTabs
        layoutGroup="profile-tabs"
        activeTab={activeTab}
        onChange={setActiveTab}
        tabs={[
          { id: 'details', label: 'Personal Details', testId: 'profile-tab-details' },
          { id: 'security', label: 'Security', testId: 'profile-tab-security' },
          { id: 'activity', label: 'Activity', testId: 'profile-tab-activity' },
        ]}
      />

      <motion.div
        key={activeTab}
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: MOTION_DURATION.fast, ease: MOTION_EASE }}
      >
        {activeTab === 'details' && <ProfileDetails profile={profile} onUpdate={fetchProfile} />}
        {activeTab === 'security' && <ProfileSecurity />}
        {activeTab === 'activity' && <ProfileActivity activity={activity} />}
      </motion.div>
    </div>
  );
};

const ProfileHeader = ({ profile, role }) => (
  <div className="luxury-card-featured rounded-xl p-5 sm:p-6">
    <div className="flex flex-col sm:flex-row sm:items-center gap-4">
      <div className="w-16 h-16 rounded-full avatar-navy flex items-center justify-center flex-shrink-0 shadow-md">
        <span className="font-semibold text-xl">
          {profile.name?.charAt(0).toUpperCase()}
        </span>
      </div>
      <div className="flex-1 min-w-0">
        <div className="flex items-center gap-2.5 flex-wrap">
          <h1 className="text-xl sm:text-2xl font-semibold text-primary truncate tracking-tight">{profile.name}</h1>
          <span className="px-2.5 py-0.5 rounded-full bg-[#d4af37]/12 border border-[#d4af37]/30 text-[#e8cf88] text-[11px] font-medium uppercase tracking-wider">
            {role}
          </span>
          {profile.isActive && (
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-500/10 border border-emerald-500/25 text-emerald-300 text-[11px] font-medium">
              <CheckCircleIcon className="w-3 h-3" /> Active
            </span>
          )}
        </div>
        <p className="text-xs sm:text-sm text-secondary mt-1 truncate">{profile.email}</p>
      </div>
    </div>
  </div>
);

const ProfileDetails = ({ profile, onUpdate }) => {
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({
    name: profile.name || '',
    email: profile.email || '',
    phone: profile.phone || '',
    bio: profile.bio || '',
  });
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState(null);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSaving(true);
    setMsg(null);
    try {
      await api.put('/profile/me', form);
      setMsg({ type: 'success', text: 'Profile updated successfully' });
      setEditing(false);
      onUpdate();
    } catch (err) {
      setMsg({ type: 'error', text: err.response?.data?.message || 'Update failed' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="surface-bg rounded-xl border app-border p-6">
      <div className="flex items-center justify-between mb-6">
        <h2 className="text-base sm:text-lg font-bold text-primary">Personal Information</h2>
        {!editing && (
          <button
            type="button"
            data-testid="profile-edit-btn"
            onClick={() => setEditing(true)}
            className="flex items-center gap-2 px-4 py-2 rounded-lg text-xs ops-btn-secondary"
          >
            <PencilSquareIcon className="w-4 h-4" /> Edit
          </button>
        )}
      </div>

      {msg && (
        <div
          className={`mb-4 p-3 rounded-lg border text-xs sm:text-sm ${
            msg.type === 'success'
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400'
              : 'bg-red-500/10 border-red-500/30 text-red-400'
          }`}
        >
          {msg.text}
        </div>
      )}

      {editing ? (
        <form onSubmit={handleSubmit} className="space-y-4">
          <Field label="Full Name" value={form.name} onChange={(v) => setForm({ ...form, name: v })} testId="profile-name" />
          <Field label="Email" type="email" value={form.email} onChange={(v) => setForm({ ...form, email: v })} testId="profile-email" />
          <Field label="Phone" value={form.phone} onChange={(v) => setForm({ ...form, phone: v })} testId="profile-phone" required={false} />
          <div>
            <label className="block text-xs font-semibold text-secondary mb-1.5">Bio</label>
            <textarea
              data-testid="profile-bio"
              rows="3"
              className="w-full px-3.5 py-2.5 text-sm ops-input"
              value={form.bio}
              onChange={(e) => setForm({ ...form, bio: e.target.value })}
            />
          </div>
          <div className="flex gap-3 pt-2">
            <button type="button" onClick={() => setEditing(false)} className="px-5 py-2.5 rounded-lg text-xs ops-btn-secondary">
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              data-testid="profile-save-btn"
              className="px-5 py-2.5 rounded-lg text-xs ops-btn-primary"
            >
              {saving ? 'Saving...' : 'Save Changes'}
            </button>
          </div>
        </form>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <InfoRow icon={UserCircleIcon} label="Full Name" value={profile.name} />
          <InfoRow icon={EnvelopeIcon} label="Email" value={profile.email} />
          <InfoRow icon={PhoneIcon} label="Phone" value={profile.phone || 'Not set'} />
          <InfoRow icon={ShieldCheckIcon} label="Role" value={profile.role} uppercase />
          {profile.bio && (
            <div className="md:col-span-2 p-4 muted-bg rounded-xl border app-border">
              <div className="text-xs text-muted uppercase tracking-wider mb-1.5">Bio</div>
              <p className="text-sm text-secondary">{profile.bio}</p>
            </div>
          )}
        </div>
      )}
    </div>
  );
};

const Field = ({ label, value, onChange, type = 'text', testId, required = true }) => (
  <div>
    <label className="block text-xs font-semibold text-secondary mb-1.5">{label}</label>
    <input
      data-testid={testId}
      type={type}
      required={required}
      className="w-full px-3.5 py-2.5 text-sm ops-input"
      value={value}
      onChange={(e) => onChange(e.target.value)}
    />
  </div>
);

const InfoRow = ({ icon: Icon, label, value, uppercase }) => (
  <div className="p-4 muted-bg rounded-xl border app-border flex items-start gap-3">
    <Icon className="w-5 h-5 text-[#d4af37] flex-shrink-0 mt-0.5" />
    <div className="flex-1 min-w-0">
      <div className="text-xs text-muted uppercase tracking-wider mb-1">{label}</div>
      <p className={`text-sm text-primary font-medium truncate ${uppercase ? 'uppercase' : ''}`}>{value}</p>
    </div>
  </div>
);

const ProfileSecurity = () => {
  const [form, setForm] = useState({ currentPassword: '', newPassword: '', confirmPassword: '' });
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState(null);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setMsg(null);
    if (form.newPassword !== form.confirmPassword) {
      setMsg({ type: 'error', text: 'New passwords do not match' });
      return;
    }
    if (form.newPassword.length < 8) {
      setMsg({ type: 'error', text: 'Password must be at least 8 characters' });
      return;
    }
    setSaving(true);
    try {
      const res = await api.put('/profile/change-password', {
        currentPassword: form.currentPassword,
        newPassword: form.newPassword,
      });
      authService.syncSessionTokens(res.data?.data);
      setMsg({ type: 'success', text: 'Password updated successfully' });
      setForm({ currentPassword: '', newPassword: '', confirmPassword: '' });
    } catch (err) {
      setMsg({ type: 'error', text: err.response?.data?.message || 'Failed to update password' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="surface-bg rounded-xl border app-border p-6 max-w-2xl">
      <div className="flex items-center gap-3 mb-6">
        <div className="w-10 h-10 rounded-lg bg-[#d4af37]/12 border border-[#d4af37]/30 flex items-center justify-center">
          <KeyIcon className="w-5 h-5 text-[#d4af37]" />
        </div>
        <div>
          <h2 className="text-base sm:text-lg font-bold text-primary">Change Password</h2>
          <p className="text-xs text-muted">Use a strong password with at least 8 characters</p>
        </div>
      </div>

      {msg && (
        <div
          className={`mb-4 p-3 rounded-lg border text-xs sm:text-sm flex items-center gap-2 ${
            msg.type === 'success'
              ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400'
              : 'bg-red-500/10 border-red-500/30 text-red-400'
          }`}
        >
          {msg.type === 'success' ? <CheckCircleIcon className="w-4 h-4" /> : <ExclamationCircleIcon className="w-4 h-4" />}
          {msg.text}
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-4">
        <Field
          label="Current Password"
          type="password"
          value={form.currentPassword}
          onChange={(v) => setForm({ ...form, currentPassword: v })}
          testId="current-password"
        />
        <Field
          label="New Password"
          type="password"
          value={form.newPassword}
          onChange={(v) => setForm({ ...form, newPassword: v })}
          testId="new-password"
        />
        <Field
          label="Confirm New Password"
          type="password"
          value={form.confirmPassword}
          onChange={(v) => setForm({ ...form, confirmPassword: v })}
          testId="confirm-password"
        />
        <button
          type="submit"
          disabled={saving}
          data-testid="change-password-btn"
          className="px-5 py-2.5 rounded-lg text-xs ops-btn-primary"
        >
          {saving ? 'Updating...' : 'Update Password'}
        </button>
      </form>
    </div>
  );
};

const ProfileActivity = ({ activity }) => (
  <div className="surface-bg rounded-xl border app-border p-6">
    <h2 className="text-base sm:text-lg font-bold text-primary mb-5">Recent Activity</h2>
    {activity.length === 0 ? (
      <p className="text-sm text-muted text-center py-8">No recent activity</p>
    ) : (
      <div className="space-y-2.5">
        {activity.map((log, idx) => (
          <div key={log.id || idx} className="flex items-start gap-3 p-3.5 muted-bg rounded-xl border app-border">
            <div className="w-2 h-2 rounded-full bg-[#d4af37] mt-1.5 flex-shrink-0" />
            <div className="flex-1 min-w-0">
              <p className="text-xs sm:text-sm text-primary font-medium">{log.action?.replace(/_/g, ' ')}</p>
              <p className="text-xs text-muted mt-1">{new Date(log.timestamp || log.createdAt).toLocaleString()}</p>
            </div>
          </div>
        ))}
      </div>
    )}
  </div>
);

export default Profile;
