import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { useAuth } from '../context/AuthContext';
import api from '../services/api';
import {
  PageHeader,
  SectionCard,
  StatusPill,
  LoadingState,
  ErrorBanner,
  EmptyState,
  OpsModal,
  OpsDrawer,
  OpsTabs,
  SpotlightCard
} from '../components/OpsUI';
import {
  CalendarIcon,
  PlusIcon,
  TrashIcon,
  ArrowTopRightOnSquareIcon,
  ArrowPathIcon,
  PencilSquareIcon,
  XCircleIcon,
  SparklesIcon,
  Cog6ToothIcon,
  ExclamationTriangleIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  VideoCameraIcon,
  ClipboardDocumentIcon,
  CheckIcon
} from '@heroicons/react/24/outline';
import { MOTION_DURATION, MOTION_EASE } from '../lib/motion';

const COMMON_TIMEZONES = [
  'UTC',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'Europe/London',
  'Europe/Berlin',
  'Asia/Kolkata',
  'Asia/Singapore',
  'Asia/Tokyo',
  'Australia/Sydney',
];

const getDefaultTimeZone = () => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
};

const isPlaceholderUrl = (url) => {
  if (!url) return true;
  return /centralops\.com|example\.com/i.test(String(url));
};

const isGoogleMeetUrl = (url) => {
  if (!url) return false;
  return /^https:\/\/meet\.google\.com\/[a-z0-9-]+/i.test(String(url).trim());
};

const copyTextToClipboard = async (text) => {
  if (!text) return false;
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    await navigator.clipboard.writeText(text);
    return true;
  }
  return false;
};

const Meetings = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const [meetings, setMeetings] = useState([]);
  const [googleStatus, setGoogleStatus] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [banner, setBanner] = useState(null);
  const [showModal, setShowModal] = useState(false);
  const [showCalendarSettings, setShowCalendarSettings] = useState(false);
  const [editingMeeting, setEditingMeeting] = useState(null);
  const [detailMeetingId, setDetailMeetingId] = useState(null);
  const [connectingGoogle, setConnectingGoogle] = useState(false);
  const [syncingGoogle, setSyncingGoogle] = useState(false);
  const [retryingId, setRetryingId] = useState(null);
  const [copiedId, setCopiedId] = useState(null);
  const [viewMode, setViewMode] = useState('list');
  const [listFilter, setListFilter] = useState('all');
  const [calendarCursor, setCalendarCursor] = useState(() => {
    const d = new Date();
    return new Date(d.getFullYear(), d.getMonth(), 1);
  });
  const [selectedDayIso, setSelectedDayIso] = useState(() => new Date().toISOString().split('T')[0]);

  const canSchedule = user?.role === 'admin' || user?.role === 'manager';

  const canModifyMeeting = useCallback(
    (meeting) => {
      if (!meeting || !user) return false;
      if (user.role === 'admin') return true;
      if (user.role === 'manager') return String(meeting.organizer) === String(user.id);
      return false;
    },
    [user]
  );

  const fetchMeetings = useCallback(
    async ({ preserveError = false } = {}) => {
      if (!preserveError) setError('');
      try {
        const endpoint = canSchedule ? '/meetings' : '/meetings/my-meetings';
        const response = await api.get(endpoint);
        setMeetings(response.data?.data?.meetings || []);
      } catch (err) {
        if (!preserveError) {
          const message =
            err.response?.data?.message ||
            (err.response
              ? `Failed to load meetings (HTTP ${err.response.status}).`
              : 'Cannot reach backend server to load meetings.');
          setError(message);
        }
      } finally {
        setLoading(false);
      }
    },
    [canSchedule]
  );

  const fetchGoogleStatus = useCallback(
    async (verify = false) => {
      if (!canSchedule) return;
      try {
        const endpoint = verify ? '/meetings/google/status?verify=true' : '/meetings/google/status';
        const res = await api.get(endpoint);
        setGoogleStatus(res.data?.data?.googleCalendar || null);
      } catch {
        setGoogleStatus(null);
      }
    },
    [canSchedule]
  );

  useEffect(() => {
    fetchMeetings();
    fetchGoogleStatus(true);
  }, [fetchMeetings, fetchGoogleStatus]);

  useEffect(() => {
    const oauthState = searchParams.get('google_oauth');
    const reason = searchParams.get('reason');
    const detail = searchParams.get('detail');
    if (oauthState === 'success') {
      setBanner({ type: 'success', text: 'Google Calendar connected with Calendar Events and FreeBusy permissions.' });
      setShowCalendarSettings(false);
      fetchGoogleStatus();
      fetchMeetings({ preserveError: true });
      navigate('/meetings', { replace: true });
    } else if (oauthState === 'partial') {
      setBanner({
        type: 'error',
        text: 'Google Calendar connected, but FreeBusy permission (calendar.events.freebusy) was not granted. Participant availability will show as Unknown / Not Verified until re-authorized.'
      });
      fetchGoogleStatus();
      navigate('/meetings', { replace: true });
    } else if (oauthState === 'error') {
      const friendlyText = detail
        ? `Google Calendar authorization failed (${reason || 'error'}): ${detail}`
        : reason === 'access_denied'
          ? 'Google Calendar authorization was denied (access_denied). If the app is in Testing mode in Google Cloud Console, ensure your Google account is listed under OAuth Consent Screen -> Test Users, and approve all requested Calendar permissions.'
          : `Google Calendar authorization failed: ${reason || 'Unknown error'}`;
      setBanner({ type: 'error', text: friendlyText });
      navigate('/meetings', { replace: true });
    }
  }, [searchParams, navigate, fetchGoogleStatus, fetchMeetings]);

  const handleConnectGoogle = async () => {
    setConnectingGoogle(true);
    setError('');
    try {
      const res = await api.get('/meetings/google/oauth/url');
      const authUrl = res.data?.data?.authUrl;
      if (!authUrl) throw new Error('Missing OAuth authorization URL.');
      window.location.href = authUrl;
    } catch (err) {
      setError(err.response?.data?.message || 'Unable to start Google Calendar OAuth.');
      setConnectingGoogle(false);
    }
  };

  const handleDisconnectGoogle = async () => {
    if (!window.confirm('Disconnect your Google Calendar account? Existing internal meetings remain intact.')) return;
    try {
      await api.post('/meetings/google/disconnect');
      setBanner({ type: 'info', text: 'Google Calendar disconnected.' });
      fetchGoogleStatus();
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to disconnect Google Calendar.');
    }
  };

  const handleSyncFromGoogle = async () => {
    setSyncingGoogle(true);
    setError('');
    try {
      const res = await api.post('/meetings/google/sync');
      const d = res.data?.data;
      setBanner({
        type: 'success',
        text: res.data?.message || `Two-way Google Calendar sync complete (${d?.syncedCount || 0} change(s)).`
      });
      await fetchMeetings({ preserveError: true });
      await fetchGoogleStatus(false);
      setShowCalendarSettings(false);
      setDetailMeetingId(null);
      navigate('/meetings', { replace: true });
    } catch (err) {
      setError(err.response?.data?.message || 'Two-way Google Calendar sync failed.');
    } finally {
      setSyncingGoogle(false);
    }
  };

  const handleRetrySync = async (meetingId, e) => {
    if (e) e.stopPropagation();
    setRetryingId(meetingId);
    setError('');
    try {
      const res = await api.post(`/meetings/${meetingId}/calendar/retry`);
      setBanner({ type: 'success', text: res.data?.message || 'Meeting synchronized with Google Calendar.' });
      await fetchMeetings({ preserveError: true });
      await fetchGoogleStatus(false);
    } catch (err) {
      setError(err.response?.data?.message || 'Google Calendar synchronization failed.');
      await fetchMeetings({ preserveError: true });
      await fetchGoogleStatus(true);
    } finally {
      setRetryingId(null);
    }
  };

  const handleCancelMeeting = async (meeting, e) => {
    if (e) e.stopPropagation();
    if (!window.confirm(`Cancel "${meeting.title}"?`)) return;
    setError('');
    try {
      const res = await api.put(`/meetings/${meeting.id}`, { status: 'cancelled' });
      const warnings = res.data?.data?.warnings || [];
      setBanner({
        type: warnings.length ? 'info' : 'success',
        text: warnings.length ? warnings.join(' ') : 'Meeting cancelled.',
      });
      fetchMeetings();
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to cancel meeting.');
    }
  };

  const handleDelete = async (id, e) => {
    if (e) e.stopPropagation();
    if (!window.confirm('Delete this meeting permanently?')) return;
    setError('');
    try {
      const res = await api.delete(`/meetings/${id}`);
      const warnings = res.data?.data?.warnings || [];
      setBanner({
        type: warnings.length ? 'info' : 'success',
        text: warnings.length ? warnings.join(' ') : 'Meeting deleted.',
      });
      if (detailMeetingId === id) setDetailMeetingId(null);
      fetchMeetings();
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to delete meeting.');
    }
  };

  const handleCopyMeetLink = async (meeting, e) => {
    if (e) e.stopPropagation();
    if (!meeting?.meetingLink) return;
    try {
      const ok = await copyTextToClipboard(meeting.meetingLink);
      if (ok) {
        setCopiedId(meeting.id);
        setTimeout(() => {
          setCopiedId((prev) => (prev === meeting.id ? null : prev));
        }, 2000);
      }
    } catch {
      setError('Unable to copy meeting link to clipboard.');
    }
  };

  if (loading) return <LoadingState label="Loading meetings..." />;

  const syncTone = (s) => (s === 'SYNCED' ? 'success' : s === 'FAILED' ? 'danger' : 'warning');

  const calendarDays = (() => {
    const year = calendarCursor.getFullYear();
    const month = calendarCursor.getMonth();
    const firstWeekday = new Date(year, month, 1).getDay();
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const cells = [];
    for (let i = 0; i < firstWeekday; i += 1) cells.push(null);
    for (let day = 1; day <= daysInMonth; day += 1) {
      const iso = `${year}-${String(month + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
      cells.push({ day, iso });
    }
    return cells;
  })();

  const meetingsByDay = meetings.reduce((acc, m) => {
    const k = String(m.date || '').split('T')[0];
    if (!acc[k]) acc[k] = [];
    acc[k].push(m);
    return acc;
  }, {});

  const selectedDayMeetings = meetingsByDay[selectedDayIso] || [];
  const todayIso = new Date().toISOString().split('T')[0];

  const filteredListMeetings = (() => {
    const nowIso = new Date().toISOString();
    return meetings.filter((m) => {
      const mDate = String(m.date || '').split('T')[0];
      if (listFilter === 'today') return mDate === todayIso;
      if (listFilter === 'upcoming') return `${mDate}T${m.startTime || '00:00'}` >= nowIso.slice(0, 16) && m.status === 'scheduled';
      if (listFilter === 'past') return `${mDate}T${m.endTime || '23:59'}` < nowIso.slice(0, 16) || m.status === 'completed';
      if (listFilter === 'recurring') return Boolean(m.isRecurring || m.recurrence || m.seriesId);
      return true;
    });
  })();

  return (
    <div className="space-y-5" data-testid="meetings-page">
      <PageHeader
        icon={CalendarIcon}
        eyebrow="Scheduling & Calendar"
        title="Meetings"
        subtitle={`${meetings.length} meeting(s)${
          canSchedule && googleStatus
            ? ` · Google Calendar: ${googleStatus.connected ? 'Connected' : googleStatus.configured ? 'Not connected' : 'Not configured'}`
            : ''
        }`}
        actions={
          <div className="flex items-center gap-2 flex-wrap">
            {canSchedule && (
              <button
                type="button"
                data-testid="schedule-ai-btn"
                onClick={() => navigate('/ai-assistant?q=Schedule%20a%20meeting%20')}
                className="ops-btn-secondary px-3 py-1.5 rounded-lg text-xs flex items-center gap-1.5"
              >
                <SparklesIcon className="w-3.5 h-3.5 text-[#d4af37]" /> Schedule with AI
              </button>
            )}
            {canSchedule && googleStatus?.connected && (
              <button
                type="button"
                data-testid="two-way-sync-btn"
                onClick={handleSyncFromGoogle}
                disabled={syncingGoogle}
                className="ops-btn-secondary px-3 py-1.5 rounded-lg text-xs flex items-center gap-1.5 disabled:opacity-50"
              >
                <ArrowPathIcon className={`w-3.5 h-3.5 ${syncingGoogle ? 'animate-spin' : ''}`} />
                {syncingGoogle ? 'Syncing...' : 'Sync Calendar'}
              </button>
            )}
            {canSchedule && (
              <button
                type="button"
                onClick={() => setShowCalendarSettings(true)}
                className="ops-btn-secondary px-3 py-1.5 rounded-lg text-xs flex items-center gap-1.5"
              >
                <Cog6ToothIcon className="w-3.5 h-3.5" /> Calendar Settings
              </button>
            )}
            {canSchedule && (
              <button
                type="button"
                data-testid="create-meeting-btn"
                onClick={() => {
                  setEditingMeeting(null);
                  setShowModal(true);
                }}
                className="ops-btn-primary px-3.5 py-1.5 rounded-lg text-xs flex items-center gap-1.5"
              >
                <PlusIcon className="w-3.5 h-3.5" /> New Meeting
              </button>
            )}
          </div>
        }
      />

      {banner && (
        <div
          role="status"
          className={`px-4 py-2.5 rounded-lg border text-xs flex items-center justify-between gap-3 ${
            banner.type === 'success'
              ? 'bg-emerald-500/10 border-emerald-500/20 text-emerald-400'
              : banner.type === 'error'
              ? 'bg-red-500/10 border-red-500/20 text-red-400'
              : 'bg-amber-500/10 border-amber-500/20 text-amber-300'
          }`}
        >
          <span>{banner.text}</span>
          <button type="button" onClick={() => setBanner(null)} className="underline">Dismiss</button>
        </div>
      )}

      <ErrorBanner message={error} onRetry={fetchMeetings} />

      <OpsTabs
        activeTab={viewMode}
        onChange={setViewMode}
        layoutGroup="meetings-view-tabs"
        tabs={[
          { id: 'list', label: 'Schedule List' },
          { id: 'calendar', label: 'Calendar Grid' }
        ]}
      />

      {viewMode === 'calendar' ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <SectionCard
            className="lg:col-span-8"
            title={calendarCursor.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}
            action={
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setCalendarCursor(new Date(calendarCursor.getFullYear(), calendarCursor.getMonth() - 1, 1))}
                  className="ops-btn-secondary p-1.5 rounded-lg"
                  aria-label="Previous month"
                >
                  <ChevronLeftIcon className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const now = new Date();
                    setCalendarCursor(new Date(now.getFullYear(), now.getMonth(), 1));
                    setSelectedDayIso(todayIso);
                  }}
                  className="ops-btn-secondary px-2.5 py-1 rounded-lg text-xs"
                >
                  Today
                </button>
                <button
                  type="button"
                  onClick={() => setCalendarCursor(new Date(calendarCursor.getFullYear(), calendarCursor.getMonth() + 1, 1))}
                  className="ops-btn-secondary p-1.5 rounded-lg"
                  aria-label="Next month"
                >
                  <ChevronRightIcon className="w-4 h-4" />
                </button>
              </div>
            }
          >
            <div className="p-4">
              <div className="grid grid-cols-7 text-center text-[11px] font-medium text-muted pb-2">
                {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => (
                  <div key={d}>{d}</div>
                ))}
              </div>
              <motion.div
                key={`${calendarCursor.getFullYear()}-${calendarCursor.getMonth()}`}
                initial={{ opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: MOTION_DURATION.fast, ease: MOTION_EASE }}
                className="grid grid-cols-7 gap-1.5"
              >
                  {calendarDays.map((cell, idx) => {
                    if (!cell) return <div key={`empty-${idx}`} className="h-20 rounded-lg subtle-bg opacity-60" />;
                    const dayMtgs = meetingsByDay[cell.iso] || [];
                    const isSelected = cell.iso === selectedDayIso;
                    const isToday = cell.iso === todayIso;
                    return (
                      <button
                        key={cell.iso}
                        type="button"
                        onClick={() => setSelectedDayIso(cell.iso)}
                        className={`min-h-[92px] p-1.5 rounded-lg border text-left flex flex-col justify-between transition-colors ${
                          isSelected
                            ? 'border-[color:var(--gold)] bg-[color:var(--gold-soft)]'
                            : isToday
                              ? 'border-[color:var(--border-strong)] subtle-bg'
                              : 'app-border hover-surface'
                        }`}
                      >
                        <span className={`text-[11px] font-semibold kpi-number ${isToday ? 'text-[color:var(--gold-champagne)]' : 'text-secondary'}`}>
                          {cell.day}
                        </span>
                        <div className="space-y-0.5 overflow-hidden w-full">
                          {dayMtgs.slice(0, 2).map((m) => (
                            <div
                              key={m.id}
                              className={`px-1 py-0.5 rounded text-[9px] truncate ${
                                m.syncStatus === 'SYNCED'
                                  ? 'bg-[color:var(--tone-success-bg)] text-[color:var(--tone-success-text)]'
                                  : m.syncStatus === 'FAILED'
                                    ? 'bg-[color:var(--tone-danger-bg)] text-[color:var(--tone-danger-text)]'
                                    : 'bg-[color:var(--tone-warning-bg)] text-[color:var(--tone-warning-text)]'
                              }`}
                            >
                              {m.startTime} {m.title}
                            </div>
                          ))}
                          {dayMtgs.length > 2 && (
                            <span className="text-[9px] text-muted">+{dayMtgs.length - 2} more</span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </motion.div>
            </div>
          </SectionCard>

          <SectionCard
            className="lg:col-span-4"
            title={`Day Agenda · ${selectedDayIso}`}
            subtitle={`${selectedDayMeetings.length} meeting(s)`}
          >
            {selectedDayMeetings.length === 0 ? (
              <p className="px-5 py-10 text-xs text-muted text-center">No meetings scheduled for this date.</p>
            ) : (
              <div className="p-4 space-y-2.5">
                {selectedDayMeetings.map((m) => {
                  const dayLink = m.meetingLink && !isPlaceholderUrl(m.meetingLink) ? m.meetingLink : null;
                  return (
                    <SpotlightCard key={m.id} onClick={() => setDetailMeetingId(m.id)} className="p-3.5 cursor-pointer space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-xs font-semibold text-primary truncate">{m.title}</p>
                        <StatusPill label={m.syncStatus || 'PENDING'} tone={syncTone(m.syncStatus)} />
                      </div>
                      <p className="text-[11px] text-muted">
                        {m.startTime}–{m.endTime} · {m.location || 'Virtual'}
                      </p>
                      {dayLink && m.status !== 'cancelled' && (
                        <div className="pt-1" onClick={(e) => e.stopPropagation()}>
                          <a
                            href={dayLink}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="ops-btn-primary inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px]"
                          >
                            <VideoCameraIcon className="w-3.5 h-3.5" />
                            {isGoogleMeetUrl(dayLink) ? 'Join Google Meet' : 'Join Meeting'}
                          </a>
                        </div>
                      )}
                    </SpotlightCard>
                  );
                })}
              </div>
            )}
          </SectionCard>
        </div>
      ) : meetings.length === 0 ? (
        <EmptyState
          icon={CalendarIcon}
          title="No meetings scheduled"
          description={canSchedule ? 'Schedule a meeting to invite team members.' : 'Meetings you are invited to will appear here.'}
        />
      ) : (
        <SectionCard>
          <div className="px-5 py-3 border-b app-border flex items-center gap-1.5 flex-wrap">
            {[
              { id: 'all', label: 'All' },
              { id: 'today', label: 'Today' },
              { id: 'upcoming', label: 'Upcoming' },
              { id: 'past', label: 'Past' },
              { id: 'recurring', label: 'Recurring' }
            ].map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setListFilter(f.id)}
                className={`px-2.5 py-1 rounded-md text-xs font-medium transition-colors ${
                  listFilter === f.id
                    ? 'bg-[#d4af37]/15 text-[#e8cf88] border border-[#d4af37]/40'
                    : 'text-muted hover:text-primary border border-transparent'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
          <div className="divide-y app-border">
            {filteredListMeetings.map((meeting) => {
              const canModify = canModifyMeeting(meeting);
              const validLink = meeting.meetingLink && !isPlaceholderUrl(meeting.meetingLink) ? meeting.meetingLink : null;
              const isMeet = isGoogleMeetUrl(validLink);
              const meetPending = meeting.status !== 'cancelled' && meeting.meetStatus === 'pending' && !validLink;
              const meetFailed = meeting.status !== 'cancelled' && meeting.meetStatus === 'failed' && !validLink;
              const [sh, sm] = String(meeting.startTime || '00:00').split(':').map(Number);
              const [eh, em] = String(meeting.endTime || '00:00').split(':').map(Number);
              const durMin = Math.max(0, (eh * 60 + em) - (sh * 60 + sm));
              const durLabel = durMin >= 60 ? `${(durMin / 60).toFixed(durMin % 60 === 0 ? 0 : 1)}h` : `${durMin}m`;

              return (
                <div
                  key={meeting.id}
                  data-testid={`meeting-card-${meeting.id}`}
                  onClick={() => setDetailMeetingId(meeting.id)}
                  className="px-5 py-4 hover-surface cursor-pointer transition-colors space-y-2"
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex items-start gap-3.5 min-w-0">
                      <div className="w-11 h-11 rounded-xl muted-bg border border-[#d4af37]/25 flex flex-col items-center justify-center flex-shrink-0">
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-muted leading-none">
                          {new Date(`${meeting.date}T00:00:00`).toLocaleString('en-US', { month: 'short' })}
                        </span>
                        <span className="text-sm font-semibold text-[#e8cf88] kpi-number leading-tight mt-0.5">
                          {new Date(`${meeting.date}T00:00:00`).getDate()}
                        </span>
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2 flex-wrap">
                          <h3 className="text-sm font-semibold text-primary">{meeting.title}</h3>
                          <StatusPill label={meeting.status} tone={meeting.status === 'cancelled' ? 'danger' : 'info'} />
                          <StatusPill
                            label={meeting.syncStatus || 'PENDING'}
                            tone={syncTone(meeting.syncStatus)}
                            testId={`sync-status-${meeting.id}`}
                          />
                          {isMeet && meeting.status !== 'cancelled' && (
                            <StatusPill label="Google Meet" tone="success" />
                          )}
                          {(meeting.isRecurring || meeting.recurrence) && (
                            <StatusPill label="Recurring" tone="info" />
                          )}
                          {meetPending && (
                            <StatusPill label="Meet Pending" tone="warning" />
                          )}
                        </div>
                        <p className="text-xs text-muted mt-1">
                          {meeting.startTime}–{meeting.endTime} ({durLabel}) · {meeting.location || 'Virtual'} · {meeting.participants?.length || 0} attendee(s)
                          {meeting.organizerName ? ` · Organizer: ${meeting.organizerName}` : ''}
                          {meeting.googleEventId ? ` · GCal: ${String(meeting.googleEventId).slice(0, 12)}` : ''}
                        </p>
                        {validLink && meeting.status !== 'cancelled' && (
                          <div className="flex items-center gap-2 mt-1.5 flex-wrap" onClick={(e) => e.stopPropagation()}>
                            <VideoCameraIcon className="w-3.5 h-3.5 text-[#d4af37] flex-shrink-0" />
                            <a
                              href={validLink}
                              target="_blank"
                              rel="noopener noreferrer"
                              data-testid={`meet-url-${meeting.id}`}
                              className="text-[11px] text-[#e8cf88] hover:underline truncate max-w-[260px] sm:max-w-[360px]"
                            >
                              {validLink}
                            </a>
                            <button
                              type="button"
                              data-testid={`copy-meet-${meeting.id}`}
                              onClick={(e) => handleCopyMeetLink({ ...meeting, meetingLink: validLink }, e)}
                              className="ops-btn-secondary px-2 py-0.5 rounded text-[11px] inline-flex items-center gap-1"
                            >
                              {copiedId === meeting.id ? (
                                <>
                                  <CheckIcon className="w-3 h-3 text-emerald-400" /> Copied
                                </>
                              ) : (
                                <>
                                  <ClipboardDocumentIcon className="w-3 h-3" /> Copy Link
                                </>
                              )}
                            </button>
                          </div>
                        )}
                        {meetPending && (
                          <p className="text-[11px] text-amber-300 mt-1" data-testid={`meet-pending-${meeting.id}`}>
                            Google Meet conference link is provisioning… Open details or refresh shortly.
                          </p>
                        )}
                        {meetFailed && (
                          <p className="text-[11px] text-amber-400 mt-1" data-testid={`meet-failed-${meeting.id}`}>
                            Google Meet link could not be generated automatically.
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 flex-wrap" onClick={(e) => e.stopPropagation()}>
                      {meeting.syncStatus === 'FAILED' && canModify && meeting.status !== 'cancelled' && (
                        <button
                          type="button"
                          disabled={retryingId === meeting.id}
                          onClick={(e) => handleRetrySync(meeting.id, e)}
                          data-testid={`retry-sync-${meeting.id}`}
                          className="ops-btn-secondary px-2.5 py-1 rounded-md text-[11px] flex items-center gap-1"
                        >
                          <ArrowPathIcon className={`w-3.5 h-3.5 ${retryingId === meeting.id ? 'animate-spin' : ''}`} />
                          {retryingId === meeting.id ? 'Retrying...' : 'Retry Sync'}
                        </button>
                      )}
                      {meeting.googleCalendarHtmlLink && meeting.status !== 'cancelled' && (
                        <a
                          href={meeting.googleCalendarHtmlLink}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="ops-btn-secondary px-2.5 py-1 rounded-md text-[11px] flex items-center gap-1"
                        >
                          Calendar <ArrowTopRightOnSquareIcon className="w-3 h-3" />
                        </a>
                      )}
                      {validLink && meeting.status !== 'cancelled' && (
                        <a
                          href={validLink}
                          target="_blank"
                          rel="noopener noreferrer"
                          data-testid={`join-meet-${meeting.id}`}
                          className="ops-btn-primary px-3 py-1.5 rounded-md text-xs font-medium inline-flex items-center gap-1.5"
                        >
                          <VideoCameraIcon className="w-3.5 h-3.5" />
                          {isMeet ? 'Join Google Meet' : 'Join Meeting'}
                        </a>
                      )}
                      <button
                        type="button"
                        data-testid={`view-meeting-${meeting.id}`}
                        onClick={() => setDetailMeetingId(meeting.id)}
                        className="px-2 py-1 text-xs text-secondary hover:text-primary"
                      >
                        Details
                      </button>
                      {canModify && meeting.status !== 'cancelled' && (
                        <button
                          type="button"
                          data-testid={`edit-meeting-${meeting.id}`}
                          onClick={() => {
                            setEditingMeeting(meeting);
                            setShowModal(true);
                          }}
                          aria-label={`Edit ${meeting.title}`}
                          className="p-1.5 text-muted hover:text-[#e8cf88] rounded-md"
                        >
                          <PencilSquareIcon className="w-4 h-4" />
                        </button>
                      )}
                      {canModify && meeting.status === 'scheduled' && (
                        <button
                          type="button"
                          data-testid={`cancel-meeting-${meeting.id}`}
                          onClick={(e) => handleCancelMeeting(meeting, e)}
                          aria-label={`Cancel ${meeting.title}`}
                          className="p-1.5 text-muted hover:text-amber-400 rounded-md"
                        >
                          <XCircleIcon className="w-4 h-4" />
                        </button>
                      )}
                      {canModify && (
                        <button
                          type="button"
                          data-testid={`delete-meeting-${meeting.id}`}
                          onClick={(e) => handleDelete(meeting.id, e)}
                          aria-label={`Delete ${meeting.title}`}
                          className="p-1.5 text-muted hover:text-rose-400 rounded-md"
                        >
                          <TrashIcon className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>

                  {meeting.syncStatus === 'FAILED' && meeting.syncError && (
                    <p className="text-[11px] text-rose-400">{meeting.syncError}</p>
                  )}
                </div>
              );
            })}
          </div>
        </SectionCard>
      )}

      {/* Separated Integration Settings Modal */}
      <OpsModal
        open={showCalendarSettings && canSchedule}
        onClose={() => setShowCalendarSettings(false)}
        title="Google Calendar Integration"
        subtitle="Manage your personal OAuth connection for calendar sync"
      >
        {!googleStatus?.configured ? (
          <div className="p-3.5 rounded-lg bg-amber-500/10 border border-amber-500/20 text-xs text-secondary space-y-1.5">
            <p className="font-medium text-amber-400 flex items-center gap-1.5">
              <ExclamationTriangleIcon className="w-4 h-4" /> OAuth credentials missing
            </p>
            <p>
              Set <code className="text-amber-300">{googleStatus?.missingEnvVars?.join(', ')}</code> in <code>backend/.env</code>.
            </p>
          </div>
        ) : (
          <div className="space-y-4 text-xs">
            <div className="p-3.5 rounded-lg muted-bg border app-border space-y-1">
              <p className="font-medium text-primary">
                Status:{' '}
                {googleStatus.connected
                  ? googleStatus.needsReauthorization
                    ? 'Connected (FreeBusy Re-authorization Required)'
                    : 'Connected'
                  : 'Disconnected'}
              </p>
              <p className="text-muted">
                Calendar: {googleStatus.calendarId} · Default Zone: {googleStatus.defaultTimeZone}
              </p>
              {googleStatus.connected && googleStatus.needsReauthorization && (
                <p className="text-amber-400 pt-1">
                  FreeBusy permission (<code>calendar.events.freebusy</code>) is missing from your existing token. Re-authorize to verify participant calendar availability.
                </p>
              )}
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowCalendarSettings(false)} className="ops-btn-secondary px-3.5 py-2 rounded-lg">
                Close
              </button>
              {googleStatus.connected ? (
                <>
                  {googleStatus.needsReauthorization && (
                    <button type="button" onClick={handleConnectGoogle} disabled={connectingGoogle} className="ops-btn-primary px-3.5 py-2 rounded-lg">
                      {connectingGoogle ? 'Redirecting...' : 'Re-authorize FreeBusy'}
                    </button>
                  )}
                  <button type="button" onClick={handleDisconnectGoogle} className="px-3.5 py-2 rounded-lg bg-red-500/10 border border-red-500/20 text-red-400">
                    Disconnect
                  </button>
                </>
              ) : (
                <button type="button" onClick={handleConnectGoogle} disabled={connectingGoogle} className="ops-btn-primary px-3.5 py-2 rounded-lg">
                  {connectingGoogle ? 'Redirecting...' : 'Connect Google Calendar'}
                </button>
              )}
            </div>
          </div>
        )}
      </OpsModal>

      <MeetingFormModal
        open={showModal && canSchedule}
        initialMeeting={editingMeeting}
        googleConnected={Boolean(googleStatus?.connected)}
        userRole={user?.role}
        onClose={() => {
          setShowModal(false);
          setEditingMeeting(null);
        }}
        onSuccess={(successText, warnings = []) => {
          setShowModal(false);
          setEditingMeeting(null);
          setBanner({
            type: warnings.length > 0 ? 'info' : 'success',
            text: warnings.length > 0 ? `${successText} ${warnings.join(' ')}` : successText,
          });
          fetchMeetings();
        }}
      />

      <MeetingDetailDrawer
        open={Boolean(detailMeetingId)}
        meetingId={detailMeetingId}
        canModifyMeeting={canModifyMeeting}
        retrying={retryingId === detailMeetingId}
        onClose={() => setDetailMeetingId(null)}
        onRetrySync={handleRetrySync}
        onEdit={(m) => {
          setDetailMeetingId(null);
          setEditingMeeting(m);
          setShowModal(true);
        }}
        onCancel={handleCancelMeeting}
        onDelete={handleDelete}
      />
    </div>
  );
};

const MeetingDetailDrawer = ({
  open,
  meetingId,
  canModifyMeeting,
  retrying,
  onClose,
  onRetrySync,
  onEdit,
  onCancel,
  onDelete,
}) => {
  const [meeting, setMeeting] = useState(null);
  const [drawerTab, setDrawerTab] = useState('details');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [prep, setPrep] = useState(null);
  const [loadingPrep, setLoadingPrep] = useState(false);
  const [transcriptInput, setTranscriptInput] = useState('');
  const [analyzingNotes, setAnalyzingNotes] = useState(false);
  const [intelResult, setIntelResult] = useState(null);
  const [copiedLink, setCopiedLink] = useState(false);

  const loadDetail = useCallback(async ({ silent = false } = {}) => {
    if (!meetingId) return;
    if (!silent) setLoading(true);
    setError('');
    try {
      const res = await api.get(`/meetings/${meetingId}`);
      const m = res.data?.data?.meeting;
      setMeeting(m);
      setTranscriptInput(m?.notes || '');
      if (m?.aiSummary || m?.actionItems?.length) {
        setIntelResult({ summary: m.aiSummary, actionItems: m.actionItems || [] });
      } else {
        setIntelResult(null);
      }
    } catch (err) {
      setError(err.response?.data?.message || 'Unable to load meeting details.');
    } finally {
      setLoading(false);
    }
  }, [meetingId]);

  useEffect(() => {
    if (open && meetingId) {
      setDrawerTab('details');
      setPrep(null);
      setCopiedLink(false);
      loadDetail();
    }
  }, [open, meetingId, loadDetail]);

  useEffect(() => {
    if (!open || !meeting || meeting.status === 'cancelled') return undefined;
    if (meeting.meetStatus !== 'pending' || meeting.meetingLink) return undefined;
    const timer = setTimeout(() => {
      loadDetail({ silent: true });
    }, 2500);
    return () => clearTimeout(timer);
  }, [open, meeting, loadDetail]);

  const handleCopyDetailLink = async (link) => {
    if (!link) return;
    try {
      const ok = await copyTextToClipboard(link);
      if (ok) {
        setCopiedLink(true);
        setTimeout(() => setCopiedLink(false), 2000);
      }
    } catch {
      setError('Unable to copy meeting link to clipboard.');
    }
  };

  const loadPrep = async () => {
    setLoadingPrep(true);
    try {
      const res = await api.get(`/ai/meetings/${meetingId}/prep`);
      setPrep(res.data?.data || null);
    } catch (err) {
      setError(err.response?.data?.message || 'Unable to generate meeting prep.');
    } finally {
      setLoadingPrep(false);
    }
  };

  const analyzeTranscript = async () => {
    if (!transcriptInput.trim()) return;
    setAnalyzingNotes(true);
    try {
      const res = await api.post(`/ai/meetings/${meetingId}/intelligence`, {
        transcriptText: transcriptInput,
        saveToMeeting: true
      });
      setIntelResult(res.data?.data || null);
      await loadDetail();
    } catch (err) {
      setError(err.response?.data?.message || 'Unable to analyze meeting transcript.');
    } finally {
      setAnalyzingNotes(false);
    }
  };

  const toggleActionItem = async (item) => {
    const nextStatus = item.status === 'completed' ? 'pending' : 'completed';
    try {
      await api.put(`/ai/meetings/${meetingId}/action-items/${item.id}`, { status: nextStatus });
      await loadDetail();
    } catch (err) {
      setError(err.response?.data?.message || 'Unable to update follow-up status.');
    }
  };

  const canModify = canModifyMeeting(meeting);

  return (
    <OpsDrawer
      open={open}
      onClose={onClose}
      title={meeting?.title || 'Meeting Details'}
      subtitle={meeting ? `${meeting.date} · ${meeting.startTime}–${meeting.endTime} (${meeting.timeZone || 'UTC'})` : undefined}
      testId="meeting-detail-modal"
    >
      {loading ? (
        <LoadingState label="Loading meeting..." />
      ) : error ? (
        <ErrorBanner message={error} onRetry={loadDetail} />
      ) : meeting ? (
        <div className="space-y-5 text-xs sm:text-sm">
          <div className="flex gap-4 border-b app-border">
            {[
              { id: 'details', label: 'Details & Attendees' },
              { id: 'ai', label: 'AI Prep & Notes' }
            ].map((t) => (
              <button
                key={t.id}
                type="button"
                onClick={() => setDrawerTab(t.id)}
                className={`pb-2 text-xs font-medium border-b-2 -mb-px ${
                  drawerTab === t.id ? 'border-[#d4af37] text-primary' : 'border-transparent text-muted'
                }`}
              >
                {t.label}
              </button>
            ))}
          </div>

          {drawerTab === 'details' && (
            <div className="space-y-4">
              {meeting.description && <p className="text-secondary">{meeting.description}</p>}

              <div className="grid grid-cols-2 gap-3 p-3.5 rounded-lg muted-bg border app-border text-xs">
                <div>
                  <p className="text-muted">Date</p>
                  <p className="font-medium text-primary mt-0.5">{new Date(`${meeting.date}T00:00:00`).toLocaleDateString()}</p>
                </div>
                <div>
                  <p className="text-muted">Time</p>
                  <p className="font-medium text-primary mt-0.5">{meeting.startTime} - {meeting.endTime}</p>
                </div>
                <div>
                  <p className="text-muted">Location</p>
                  <p className="font-medium text-primary mt-0.5">{meeting.location || 'Virtual'}</p>
                </div>
                <div>
                  <p className="text-muted">Organizer</p>
                  <p className="font-medium text-primary mt-0.5">{meeting.organizerName || `User ${meeting.organizer}`}</p>
                </div>
              </div>

              {(() => {
                const detailLink =
                  meeting.meetingLink && !isPlaceholderUrl(meeting.meetingLink) ? meeting.meetingLink : null;
                const detailIsMeet = isGoogleMeetUrl(detailLink);
                const meetTone =
                  detailLink
                    ? 'success'
                    : meeting.meetStatus === 'pending'
                    ? 'warning'
                    : meeting.meetStatus === 'failed'
                    ? 'danger'
                    : 'neutral';
                const meetLabel = detailIsMeet
                  ? 'Ready'
                  : detailLink
                  ? 'Custom Link'
                  : meeting.meetStatus === 'pending'
                  ? 'Pending'
                  : meeting.meetStatus === 'failed'
                  ? 'Failed'
                  : 'Not Attached';

                return (
                  <div
                    className="p-3.5 rounded-lg muted-bg border app-border space-y-2.5 text-xs"
                    data-testid="meeting-detail-meet-section"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-medium text-primary inline-flex items-center gap-1.5">
                        <VideoCameraIcon className="w-4 h-4 text-[#d4af37]" />
                        Google Meet Video Conference
                      </span>
                      <StatusPill label={meetLabel} tone={meetTone} />
                    </div>

                    {meeting.status === 'cancelled' ? (
                      <p className="text-muted">This meeting is cancelled.</p>
                    ) : detailLink ? (
                      <div className="space-y-2.5">
                        <p
                          className="text-secondary break-all text-[11px] font-mono bg-black/10 px-2.5 py-1.5 rounded border app-border"
                          data-testid="detail-meet-url"
                        >
                          {detailLink}
                        </p>
                        <div className="flex items-center gap-2 flex-wrap">
                          <a
                            href={detailLink}
                            target="_blank"
                            rel="noopener noreferrer"
                            data-testid="detail-join-meet"
                            className="ops-btn-primary px-3.5 py-1.5 rounded-lg text-xs font-medium inline-flex items-center gap-1.5"
                          >
                            <VideoCameraIcon className="w-4 h-4" />
                            {detailIsMeet ? 'Join Google Meet' : 'Join Meeting'}
                          </a>
                          <button
                            type="button"
                            data-testid="detail-copy-meet"
                            onClick={() => handleCopyDetailLink(detailLink)}
                            className="ops-btn-secondary px-3 py-1.5 rounded-lg text-xs inline-flex items-center gap-1.5"
                          >
                            {copiedLink ? (
                              <>
                                <CheckIcon className="w-3.5 h-3.5 text-emerald-400" /> Copied Link
                              </>
                            ) : (
                              <>
                                <ClipboardDocumentIcon className="w-3.5 h-3.5" /> Copy Link
                              </>
                            )}
                          </button>
                          {meeting.googleCalendarHtmlLink && (
                            <a
                              href={meeting.googleCalendarHtmlLink}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="ops-btn-secondary px-3 py-1.5 rounded-lg text-xs inline-flex items-center gap-1"
                            >
                              Open in Calendar <ArrowTopRightOnSquareIcon className="w-3.5 h-3.5" />
                            </a>
                          )}
                        </div>
                      </div>
                    ) : meeting.meetStatus === 'pending' ? (
                      <div className="space-y-2">
                        <p className="text-amber-300">
                          Google Meet conference provisioning is pending. Checking Google Calendar automatically…
                        </p>
                        <button
                          type="button"
                          data-testid="detail-refresh-meet"
                          onClick={() => loadDetail()}
                          className="ops-btn-secondary px-3 py-1 rounded-md text-[11px] inline-flex items-center gap-1"
                        >
                          <ArrowPathIcon className="w-3.5 h-3.5" /> Refresh Status
                        </button>
                      </div>
                    ) : meeting.meetStatus === 'failed' ? (
                      <p className="text-red-400">
                        {meeting.syncError || 'Google Meet link generation failed. Use Retry Sync below to try again.'}
                      </p>
                    ) : (
                      <p className="text-muted">No Google Meet link is attached to this meeting.</p>
                    )}
                  </div>
                );
              })()}

              <div className="p-3.5 rounded-lg muted-bg border app-border space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <span className="font-medium text-primary">Calendar Sync</span>
                  <StatusPill
                    label={meeting.syncStatus || 'PENDING'}
                    tone={meeting.syncStatus === 'SYNCED' ? 'success' : meeting.syncStatus === 'FAILED' ? 'danger' : 'warning'}
                  />
                </div>
                {meeting.syncStatus === 'FAILED' && meeting.syncError && (
                  <p className="text-red-400">{meeting.syncError}</p>
                )}
                {meeting.syncStatus === 'FAILED' && canModify && meeting.status !== 'cancelled' && (
                  <button
                    type="button"
                    disabled={retrying}
                    onClick={async () => {
                      await onRetrySync(meeting.id);
                      loadDetail();
                    }}
                    className="ops-btn-secondary px-3 py-1 rounded-md text-[11px]"
                  >
                    {retrying ? 'Retrying...' : 'Retry Sync'}
                  </button>
                )}
              </div>

              <div>
                <h4 className="text-xs font-medium text-muted mb-2">
                  Attendees ({meeting.participantDetails?.length || 0})
                </h4>
                <div className="divide-y app-border rounded-lg border app-border">
                  {(meeting.participantDetails || []).map((p) => (
                    <div key={p.userId} className="px-3.5 py-2 flex items-center justify-between text-xs">
                      <span className="font-medium text-primary">{p.name}</span>
                      <span className="text-muted">{p.email || 'No email'}</span>
                    </div>
                  ))}
                </div>
              </div>

              {canModify && (
                <div className="pt-4 border-t app-border flex justify-end gap-2">
                  {meeting.status !== 'cancelled' && (
                    <button type="button" onClick={() => onEdit(meeting)} className="ops-btn-secondary px-3 py-1.5 rounded-lg text-xs">
                      Edit
                    </button>
                  )}
                  {meeting.status === 'scheduled' && (
                    <button
                      type="button"
                      onClick={async () => {
                        await onCancel(meeting);
                        loadDetail();
                      }}
                      className="px-3 py-1.5 rounded-lg text-xs bg-amber-500/10 border border-amber-500/20 text-amber-300"
                    >
                      Cancel Meeting
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onDelete(meeting.id)}
                    className="px-3 py-1.5 rounded-lg text-xs bg-red-500/10 border border-red-500/20 text-red-400"
                  >
                    Delete
                  </button>
                </div>
              )}
            </div>
          )}

          {drawerTab === 'ai' && (
            <div className="space-y-4 text-xs">
              <div className="flex items-center justify-between">
                <span className="font-medium text-primary">Meeting Agenda & Context</span>
                <button type="button" onClick={loadPrep} disabled={loadingPrep} className="ops-btn-secondary px-3 py-1 rounded-md">
                  {loadingPrep ? 'Preparing...' : 'Generate Prep'}
                </button>
              </div>

              {prep && (
                <div className="p-3.5 rounded-lg muted-bg border app-border space-y-2">
                  <ul className="space-y-1 text-secondary">
                    {prep.agenda.map((a) => <li key={a}>{a}</li>)}
                  </ul>
                  {prep.previousFollowUps?.length > 0 && (
                    <p className="text-amber-400 pt-1">Open follow-ups: {prep.previousFollowUps.map((f) => f.title).join('; ')}</p>
                  )}
                </div>
              )}

              <div className="space-y-2 pt-2 border-t app-border">
                <label className="block font-medium text-secondary">Notes / Transcript Text</label>
                <textarea
                  rows="4"
                  value={transcriptInput}
                  onChange={(e) => setTranscriptInput(e.target.value)}
                  placeholder="Paste meeting notes or transcript text (live audio recording is not enabled)..."
                  className="w-full px-3 py-2 text-xs ops-input"
                />
                <button
                  type="button"
                  onClick={analyzeTranscript}
                  disabled={analyzingNotes || !transcriptInput.trim()}
                  className="ops-btn-primary px-3.5 py-1.5 rounded-lg"
                >
                  {analyzingNotes ? 'Extracting...' : 'Extract Summary & Action Items'}
                </button>
              </div>

              {intelResult?.summary && (
                <div className="p-3.5 rounded-lg muted-bg border app-border space-y-2">
                  <p className="font-medium text-primary">Summary</p>
                  <p className="text-secondary">{intelResult.summary}</p>
                  {intelResult.actionItems?.length > 0 && (
                    <div className="space-y-1.5 pt-2 border-t app-border">
                      {intelResult.actionItems.map((item) => (
                        <label key={item.id} className="flex items-start gap-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={item.status === 'completed'}
                            onChange={() => toggleActionItem(item)}
                            className="mt-0.5 accent-[#d4af37]"
                          />
                          <span className={item.status === 'completed' ? 'line-through text-muted' : 'text-primary'}>
                            {item.title} — {item.ownerName} (due {item.dueDate})
                          </span>
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      ) : null}
    </OpsDrawer>
  );
};

const MeetingFormModal = ({ open, initialMeeting, googleConnected, userRole, onClose, onSuccess }) => {
  const isEditing = Boolean(initialMeeting);
  const detectedTz = getDefaultTimeZone();
  const tzOptions = useMemo(
    () => (COMMON_TIMEZONES.includes(detectedTz) ? COMMON_TIMEZONES : [detectedTz, ...COMMON_TIMEZONES]),
    [detectedTz]
  );

  const [form, setForm] = useState({
    title: initialMeeting?.title || '',
    description: initialMeeting?.description || '',
    date: initialMeeting?.date || '',
    startTime: initialMeeting?.startTime || '10:00',
    endTime: initialMeeting?.endTime || '11:00',
    timeZone: initialMeeting?.timeZone || detectedTz,
    location: initialMeeting?.location || 'Virtual',
    meetingLink: initialMeeting?.meetingLink && !isPlaceholderUrl(initialMeeting.meetingLink) ? initialMeeting.meetingLink : '',
    syncWithGoogle: initialMeeting ? Boolean(initialMeeting.googleEventId) : googleConnected,
    generateMeet: initialMeeting ? initialMeeting.generateMeet !== false : true,
  });
  const [employees, setEmployees] = useState([]);
  const [loadingInvitees, setLoadingInvitees] = useState(true);
  const [participants, setParticipants] = useState(() => {
    const initial = {};
    (initialMeeting?.participants || []).forEach((id) => {
      initial[String(id)] = true;
    });
    return initial;
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [slotAdvice, setSlotAdvice] = useState(null);
  const [suggestingSlots, setSuggestingSlots] = useState(false);

  useEffect(() => {
    if (!open) return;
    setForm({
      title: initialMeeting?.title || '',
      description: initialMeeting?.description || '',
      date: initialMeeting?.date || '',
      startTime: initialMeeting?.startTime || '10:00',
      endTime: initialMeeting?.endTime || '11:00',
      timeZone: initialMeeting?.timeZone || detectedTz,
      location: initialMeeting?.location || 'Virtual',
      meetingLink: initialMeeting?.meetingLink && !isPlaceholderUrl(initialMeeting.meetingLink) ? initialMeeting.meetingLink : '',
      syncWithGoogle: initialMeeting ? Boolean(initialMeeting.googleEventId) : googleConnected,
      generateMeet: initialMeeting ? initialMeeting.generateMeet !== false : true,
    });
    const initial = {};
    (initialMeeting?.participants || []).forEach((id) => {
      initial[String(id)] = true;
    });
    setParticipants(initial);
    setError('');
    setSlotAdvice(null);
    setLoadingInvitees(true);
    api.get('/meetings/invitees')
      .then((r) => setEmployees(r.data.data.employees || []))
      .catch(() => setEmployees([]))
      .finally(() => setLoadingInvitees(false));
  }, [open, initialMeeting, googleConnected, detectedTz]);

  const suggestAvailableSlots = async () => {
    setSuggestingSlots(true);
    try {
      const res = await api.post('/ai/meetings/suggest-slots', {
        query: form.title,
        date: form.date,
        startTime: form.startTime,
        endTime: form.endTime,
        timeZone: form.timeZone,
        participantIds: Object.keys(participants)
      });
      setSlotAdvice(res.data?.data || null);
    } catch (err) {
      setError(err.response?.data?.message || 'Unable to suggest meeting slots.');
    } finally {
      setSuggestingSlots(false);
    }
  };

  const toggle = (userId) => {
    setParticipants((prev) => {
      const next = { ...prev };
      if (next[userId]) delete next[userId];
      else next[userId] = true;
      return next;
    });
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setError('');
    if (!form.title.trim()) return setError('Meeting title is required.');
    if (!form.date) return setError('Meeting date is required.');
    if (form.endTime <= form.startTime) return setError('End time must be later than start time.');

    setLoading(true);
    try {
      const payload = { ...form, title: form.title.trim(), participants: Object.keys(participants) };
      const res = isEditing
        ? await api.put(`/meetings/${initialMeeting.id}`, payload)
        : await api.post('/meetings', payload);
      onSuccess(
        isEditing ? 'Meeting updated.' : 'Meeting scheduled.',
        res.data?.data?.warnings || []
      );
    } catch (err) {
      setError(err.response?.data?.errors?.[0]?.msg || err.response?.data?.message || 'Failed to save meeting');
    } finally {
      setLoading(false);
    }
  };

  return (
    <OpsModal
      open={open}
      onClose={onClose}
      title={isEditing ? 'Edit Meeting' : 'Schedule Meeting'}
      subtitle={userRole === 'manager' ? 'Invite direct reports or team members' : 'Invite assigned employees'}
      testId="create-meeting-modal"
      wide
    >
      {error && <div role="alert" className="mb-3 p-2.5 bg-red-500/10 border border-red-500/20 rounded-lg text-xs text-red-400">{error}</div>}
      <form onSubmit={handleSubmit} className="space-y-3.5">
        <div>
          <label className="block text-xs font-medium text-secondary mb-1">Title</label>
          <input data-testid="meeting-title" type="text" required className="w-full px-3 py-2 text-sm ops-input" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
        </div>
        <div>
          <label className="block text-xs font-medium text-secondary mb-1">Description</label>
          <textarea data-testid="meeting-description" rows="2" className="w-full px-3 py-2 text-sm ops-input" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-secondary mb-1">Date</label>
            <input data-testid="meeting-date" type="date" required className="w-full px-3 py-2 text-sm ops-input" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
          </div>
          <div>
            <label className="block text-xs font-medium text-secondary mb-1">Time Zone</label>
            <select className="w-full px-3 py-2 text-sm ops-input" value={form.timeZone} onChange={(e) => setForm({ ...form, timeZone: e.target.value })}>
              {tzOptions.map((tz) => <option key={tz} value={tz}>{tz}</option>)}
            </select>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-secondary mb-1">Start Time</label>
            <input data-testid="meeting-start" type="time" required className="w-full px-3 py-2 text-sm ops-input" value={form.startTime} onChange={(e) => setForm({ ...form, startTime: e.target.value })} />
          </div>
          <div>
            <label className="block text-xs font-medium text-secondary mb-1">End Time</label>
            <input data-testid="meeting-end" type="time" required className="w-full px-3 py-2 text-sm ops-input" value={form.endTime} onChange={(e) => setForm({ ...form, endTime: e.target.value })} />
          </div>
        </div>

        <div className="flex items-center justify-between text-xs">
          <button type="button" onClick={suggestAvailableSlots} disabled={suggestingSlots} className="text-[#d4af37] hover:underline flex items-center gap-1">
            <SparklesIcon className="w-3.5 h-3.5" />
            {suggestingSlots ? 'Checking schedule...' : 'Suggest available slots'}
          </button>
        </div>
        {slotAdvice && (
          <div className="p-3 rounded-lg muted-bg border app-border space-y-2 text-xs" data-testid="slot-advice-panel">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium text-primary">
                Availability:{' '}
                <span
                  className={
                    slotAdvice.availabilityStatus === 'verified_available'
                      ? 'text-emerald-400'
                      : slotAdvice.availabilityStatus === 'conflict'
                        ? 'text-red-400'
                        : 'text-amber-400'
                  }
                >
                  {slotAdvice.statusLabel ||
                    (slotAdvice.availabilityStatus === 'verified_available'
                      ? 'Verified Available'
                      : slotAdvice.availabilityStatus === 'conflict'
                        ? 'Conflict'
                        : 'Unknown / Not Verified')}
                </span>
              </span>
              {slotAdvice.needsReauthorization && (
                <span className="text-[11px] text-amber-400">
                  Re-authorize Google Calendar for FreeBusy scope
                </span>
              )}
            </div>
            {slotAdvice.note && <p className="text-[11px] text-muted">{slotAdvice.note}</p>}
            {Array.isArray(slotAdvice.participantStatuses) && slotAdvice.participantStatuses.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {slotAdvice.participantStatuses.map((p) => (
                  <span
                    key={p.userId}
                    title={p.verificationReason || p.statusLabel}
                    className={`px-2 py-0.5 rounded text-[11px] border ${
                      p.status === 'verified_available'
                        ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                        : p.status === 'conflict'
                          ? 'border-red-500/30 bg-red-500/10 text-red-300'
                          : 'border-amber-500/30 bg-amber-500/10 text-amber-300'
                    }`}
                  >
                    {p.name}: {p.statusLabel}
                  </span>
                ))}
              </div>
            )}
            <div className="flex flex-wrap gap-1.5">
              {(slotAdvice.slots || []).map((s) => {
                const isConflict = s.status === 'conflict' || s.available === false;
                const isVerified = s.status === 'verified_available' || s.available === true;
                return (
                  <button
                    key={`${s.date}-${s.startTime}`}
                    type="button"
                    disabled={isConflict}
                    onClick={() => setForm((p) => ({ ...p, date: s.date, startTime: s.startTime, endTime: s.endTime }))}
                    className={`px-2 py-1 rounded text-[11px] border ${
                      isConflict
                        ? 'opacity-45 border-red-500/20 text-muted line-through'
                        : isVerified
                          ? 'surface-bg border-emerald-500/40 text-primary'
                          : 'surface-bg border-amber-500/40 text-primary'
                    }`}
                    title={s.statusLabel || ''}
                  >
                    {s.date} · {s.startTime}–{s.endTime}{' '}
                    {isConflict ? '(Conflict)' : isVerified ? '(Verified)' : '(Unverified)'}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-secondary mb-1">Location</label>
            <input data-testid="meeting-location" type="text" className="w-full px-3 py-2 text-sm ops-input" value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} />
          </div>
          <div>
            <label className="block text-xs font-medium text-secondary mb-1">Custom Meeting Link (optional)</label>
            <input
              data-testid="meeting-link"
              type="text"
              placeholder="Auto-generated via Google Meet when blank"
              className="w-full px-3 py-2 text-sm ops-input"
              value={form.meetingLink}
              onChange={(e) => setForm({ ...form, meetingLink: e.target.value })}
            />
          </div>
        </div>

        <div className="space-y-2">
          <label className="flex items-center gap-2 text-xs text-secondary cursor-pointer">
            <input
              type="checkbox"
              data-testid="sync-google-checkbox"
              checked={form.syncWithGoogle}
              disabled={!googleConnected || (isEditing && Boolean(initialMeeting?.googleEventId))}
              onChange={(e) => setForm({ ...form, syncWithGoogle: e.target.checked })}
              className="accent-[#d4af37]"
            />
            <span>Sync with Google Calendar & send email invites ({googleConnected ? 'connected' : 'disconnected'})</span>
          </label>

          <label className="flex items-center gap-2 text-xs text-secondary cursor-pointer">
            <input
              type="checkbox"
              data-testid="generate-meet-checkbox"
              checked={Boolean(form.generateMeet)}
              disabled={!googleConnected || !form.syncWithGoogle}
              onChange={(e) => setForm({ ...form, generateMeet: e.target.checked })}
              className="accent-[#d4af37]"
            />
            <span>
              Automatically generate Google Meet link
              {form.meetingLink.trim() ? ' (leave Custom Meeting Link blank to use auto-generated link)' : ''}
            </span>
          </label>
        </div>

        <div>
          <label className="block text-xs font-medium text-secondary mb-1">
            Attendees ({Object.keys(participants).length} selected)
          </label>
          <div className="max-h-36 overflow-y-auto divide-y app-border rounded-lg border app-border">
            {loadingInvitees ? (
              <p className="text-xs text-muted p-2.5">Loading employees...</p>
            ) : employees.length === 0 ? (
              <p className="text-xs text-muted p-2.5">No eligible invitees found.</p>
            ) : (
              employees.map((emp) => (
                <label key={emp.id} className="flex items-center gap-2 px-3 py-2 hover:bg-[color:var(--bg-muted)] cursor-pointer text-xs">
                  <input
                    data-testid={`participant-${emp.userId}`}
                    type="checkbox"
                    checked={!!participants[emp.userId]}
                    onChange={() => toggle(emp.userId)}
                    className="accent-[#d4af37]"
                  />
                  <span className="text-primary font-medium flex-1 truncate">{emp.name}</span>
                  <span className="text-muted">{emp.position}</span>
                </label>
              ))
            )}
          </div>
        </div>

        <div className="flex gap-2 pt-2">
          <button type="button" onClick={onClose} className="flex-1 py-2 rounded-lg text-xs ops-btn-secondary">Cancel</button>
          <button type="submit" disabled={loading} data-testid="submit-create-meeting" className="flex-1 py-2 rounded-lg text-xs ops-btn-primary">
            {loading ? 'Saving...' : isEditing ? 'Save Changes' : 'Schedule Meeting'}
          </button>
        </div>
      </form>
    </OpsModal>
  );
};

export default Meetings;
