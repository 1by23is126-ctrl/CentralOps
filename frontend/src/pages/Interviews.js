import React, { useState, useEffect, useCallback, useMemo } from 'react';
import api from '../services/api';
import {
  PageHeader,
  SectionCard,
  StatusPill,
  LoadingState,
  ErrorBanner,
  EmptyState,
  OpsModal,
  OpsDrawer
} from '../components/OpsUI';
import { BriefcaseIcon, PlusIcon } from '@heroicons/react/24/outline';

const Interviews = () => {
  const [interviews, setInterviews] = useState([]);
  const [aiInsightsById, setAiInsightsById] = useState({});
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [sortByScore, setSortByScore] = useState(true);
  const [showSchedule, setShowSchedule] = useState(false);
  const [feedbackTarget, setFeedbackTarget] = useState(null);
  const [selectedInterview, setSelectedInterview] = useState(null);

  const fetchInterviews = useCallback(async () => {
    setError('');
    try {
      const [intRes, aiRes] = await Promise.all([
        api.get('/interviews'),
        api.get('/ai/overview').catch(() => null),
      ]);
      setInterviews(intRes.data.data.interviews || []);
      const insightList = aiRes?.data?.data?.overview?.interviewInsights || [];
      const map = {};
      insightList.forEach((item) => {
        map[item.id] = item;
      });
      setAiInsightsById(map);
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to load interviews.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchInterviews();
  }, [fetchInterviews]);

  const sortedInterviews = useMemo(() => {
    const list = [...interviews];
    if (sortByScore) {
      list.sort((a, b) => (b.aiScore || 0) - (a.aiScore || 0));
    }
    return list;
  }, [interviews, sortByScore]);

  const updateStatus = async (id, status) => {
    try {
      await api.put(`/interviews/${id}`, { status });
      fetchInterviews();
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to update interview status.');
    }
  };

  if (loading) return <LoadingState label="Loading interviews..." />;

  const scoreTone = (s) => (s >= 70 ? 'success' : s >= 50 ? 'warning' : 'danger');

  return (
    <div className="space-y-5" data-testid="interviews-page">
      <PageHeader
        icon={BriefcaseIcon}
        eyebrow="Talent Pipeline"
        title="Interviews"
        subtitle={`${interviews.length} candidate interview(s) with explainable AI fit scoring`}
        actions={
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => setSortByScore((p) => !p)} className="ops-btn-secondary px-3 py-1.5 rounded-lg text-xs">
              Sort: {sortByScore ? 'AI Score' : 'Date'}
            </button>
            <button type="button" onClick={() => setShowSchedule(true)} className="ops-btn-primary px-3.5 py-1.5 rounded-lg text-xs flex items-center gap-1.5">
              <PlusIcon className="w-3.5 h-3.5" /> Schedule Interview
            </button>
          </div>
        }
      />

      <ErrorBanner message={error} onRetry={fetchInterviews} />

      {sortedInterviews.length === 0 ? (
        <EmptyState icon={BriefcaseIcon} title="No interviews scheduled" description="Schedule an interview to track panel feedback and AI fit scores." />
      ) : (
        <SectionCard>
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead>
                <tr className="border-b app-border text-[11px] font-medium text-muted">
                  <th className="px-5 py-3">Candidate</th>
                  <th className="px-5 py-3">Role</th>
                  <th className="px-5 py-3">Schedule</th>
                  <th className="px-5 py-3">AI Fit</th>
                  <th className="px-5 py-3">Status</th>
                  <th className="px-5 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y app-border text-xs sm:text-sm">
                {sortedInterviews.map((interview) => (
                  <tr
                    key={interview.id}
                    onClick={() => setSelectedInterview(interview)}
                    className="hover:bg-[color:var(--bg-muted)]/60 cursor-pointer transition-colors"
                  >
                    <td className="px-5 py-3.5">
                      <p className="font-medium text-primary">{interview.candidateName}</p>
                      <p className="text-[11px] text-muted">{interview.candidateEmail}</p>
                    </td>
                    <td className="px-5 py-3.5 text-xs text-secondary">
                      {interview.position} · {interview.department}
                    </td>
                    <td className="px-5 py-3.5 whitespace-nowrap text-xs text-secondary">
                      {new Date(interview.date).toLocaleDateString()} · {interview.time}
                    </td>
                    <td className="px-5 py-3.5 whitespace-nowrap">
                      <div className="flex items-center gap-2.5">
                        <StatusPill label={`${interview.aiScore}/100`} tone={scoreTone(interview.aiScore)} />
                        <div className="w-16 h-1.5 rounded-full muted-bg overflow-hidden hidden sm:block">
                          <div
                            className="h-full bg-gradient-to-r from-[#e8cf88] to-[#a88224] rounded-full"
                            style={{ width: `${Math.min(100, Math.max(0, interview.aiScore || 0))}%` }}
                          />
                        </div>
                      </div>
                    </td>
                    <td className="px-5 py-3.5 whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                      <select
                        value={interview.status}
                        onChange={(e) => updateStatus(interview.id, e.target.value)}
                        aria-label={`Status for ${interview.candidateName}`}
                        className="px-2 py-1 rounded-md text-xs ops-input capitalize"
                      >
                        <option value="scheduled">Scheduled</option>
                        <option value="completed">Completed</option>
                        <option value="selected">Selected</option>
                        <option value="rejected">Rejected</option>
                      </select>
                    </td>
                    <td className="px-5 py-3.5 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                      <button type="button" onClick={() => setFeedbackTarget(interview)} className="text-xs text-[#d4af37] hover:underline">
                        Add Feedback
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </SectionCard>
      )}

      <OpsDrawer
        open={Boolean(selectedInterview)}
        onClose={() => setSelectedInterview(null)}
        title={selectedInterview?.candidateName || 'Candidate'}
        subtitle={selectedInterview ? `${selectedInterview.position} · ${selectedInterview.department}` : undefined}
      >
        {selectedInterview && (
          <div className="space-y-5 text-xs sm:text-sm">
            <div className="grid grid-cols-2 gap-3 p-3.5 rounded-lg muted-bg border app-border text-xs">
              <div><p className="text-muted">AI Fit Score</p><p className="font-semibold text-primary mt-0.5">{selectedInterview.aiScore}/100</p></div>
              <div><p className="text-muted">Type</p><p className="font-semibold text-primary mt-0.5 capitalize">{selectedInterview.interviewType}</p></div>
              <div><p className="text-muted">Date</p><p className="font-semibold text-primary mt-0.5">{new Date(selectedInterview.date).toLocaleDateString()}</p></div>
              <div><p className="text-muted">Time</p><p className="font-semibold text-primary mt-0.5">{selectedInterview.time}</p></div>
            </div>

            {aiInsightsById[selectedInterview.id]?.factors?.length > 0 && (
              <div>
                <h4 className="text-xs font-medium text-muted mb-2">AI Score Breakdown</h4>
                <div className="divide-y app-border rounded-lg border app-border">
                  {aiInsightsById[selectedInterview.id].factors.map((f, idx) => (
                    <div key={idx} className="px-3.5 py-2 flex items-center justify-between text-xs">
                      <span className="text-secondary">{f.label}</span>
                      <span className="font-medium text-primary">{f.impact >= 0 ? `+${f.impact}` : f.impact}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="pt-3 border-t app-border flex justify-end">
              <button
                type="button"
                onClick={() => {
                  const target = selectedInterview;
                  setSelectedInterview(null);
                  setFeedbackTarget(target);
                }}
                className="ops-btn-primary px-3.5 py-2 rounded-lg text-xs"
              >
                Add Feedback
              </button>
            </div>
          </div>
        )}
      </OpsDrawer>

      <ScheduleInterviewModal
        open={showSchedule}
        onClose={() => setShowSchedule(false)}
        onSuccess={() => {
          setShowSchedule(false);
          fetchInterviews();
        }}
      />

      <FeedbackModal
        open={Boolean(feedbackTarget)}
        interview={feedbackTarget}
        onClose={() => setFeedbackTarget(null)}
        onSuccess={() => {
          setFeedbackTarget(null);
          fetchInterviews();
        }}
      />
    </div>
  );
};

const ScheduleInterviewModal = ({ open, onClose, onSuccess }) => {
  const [form, setForm] = useState({
    candidateName: '',
    candidateEmail: '',
    position: '',
    department: '',
    date: '',
    time: '14:00',
    interviewType: 'technical',
  });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setForm({
      candidateName: '',
      candidateEmail: '',
      position: '',
      department: '',
      date: '',
      time: '14:00',
      interviewType: 'technical',
    });
    setError('');
  }, [open]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      await api.post('/interviews', form);
      onSuccess();
    } catch (err) {
      setError(err.response?.data?.errors?.[0]?.msg || err.response?.data?.message || 'Failed to schedule interview.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <OpsModal open={open} onClose={onClose} title="Schedule Interview">
      {error && <div className="mb-3 p-2.5 rounded-lg bg-red-500/10 border border-red-500/20 text-xs text-red-400">{error}</div>}
      <form onSubmit={handleSubmit} className="space-y-3">
        <div>
          <label className="block text-xs font-medium text-secondary mb-1">Candidate Name</label>
          <input required className="w-full px-3 py-2 text-sm ops-input" value={form.candidateName} onChange={(e) => setForm({ ...form, candidateName: e.target.value })} />
        </div>
        <div>
          <label className="block text-xs font-medium text-secondary mb-1">Candidate Email</label>
          <input type="email" required className="w-full px-3 py-2 text-sm ops-input" value={form.candidateEmail} onChange={(e) => setForm({ ...form, candidateEmail: e.target.value })} />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-secondary mb-1">Position</label>
            <input required className="w-full px-3 py-2 text-sm ops-input" value={form.position} onChange={(e) => setForm({ ...form, position: e.target.value })} />
          </div>
          <div>
            <label className="block text-xs font-medium text-secondary mb-1">Department</label>
            <input required className="w-full px-3 py-2 text-sm ops-input" value={form.department} onChange={(e) => setForm({ ...form, department: e.target.value })} />
          </div>
        </div>
        <div className="grid grid-cols-3 gap-2">
          <div>
            <label className="block text-xs font-medium text-secondary mb-1">Date</label>
            <input type="date" required className="w-full px-2.5 py-2 text-xs ops-input" value={form.date} onChange={(e) => setForm({ ...form, date: e.target.value })} />
          </div>
          <div>
            <label className="block text-xs font-medium text-secondary mb-1">Time</label>
            <input type="time" required className="w-full px-2.5 py-2 text-xs ops-input" value={form.time} onChange={(e) => setForm({ ...form, time: e.target.value })} />
          </div>
          <div>
            <label className="block text-xs font-medium text-secondary mb-1">Type</label>
            <select className="w-full px-2.5 py-2 text-xs ops-input" value={form.interviewType} onChange={(e) => setForm({ ...form, interviewType: e.target.value })}>
              <option value="technical">Technical</option>
              <option value="behavioral">Behavioral</option>
              <option value="hr">HR Screen</option>
              <option value="final">Final</option>
            </select>
          </div>
        </div>
        <div className="flex gap-2 pt-2">
          <button type="button" onClick={onClose} className="flex-1 py-2 rounded-lg text-xs ops-btn-secondary">Cancel</button>
          <button type="submit" disabled={saving} className="flex-1 py-2 rounded-lg text-xs ops-btn-primary">{saving ? 'Scheduling...' : 'Schedule'}</button>
        </div>
      </form>
    </OpsModal>
  );
};

const FeedbackModal = ({ open, interview, onClose, onSuccess }) => {
  const [form, setForm] = useState({ rating: 4, recommendation: 'hire', comments: '' });
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setForm({ rating: 4, recommendation: 'hire', comments: '' });
    setError('');
  }, [open, interview]);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!interview) return;
    setSaving(true);
    setError('');
    try {
      await api.post(`/interviews/${interview.id}/feedback`, { ...form, rating: Number(form.rating) });
      onSuccess();
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to submit feedback.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <OpsModal open={open && Boolean(interview)} onClose={onClose} title={interview ? `Feedback: ${interview.candidateName}` : 'Feedback'}>
      {error && <div className="mb-3 p-2.5 rounded-lg bg-red-500/10 border border-red-500/20 text-xs text-red-400">{error}</div>}
      <form onSubmit={handleSubmit} className="space-y-3">
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-secondary mb-1">Rating</label>
            <select className="w-full px-3 py-2 text-sm ops-input" value={form.rating} onChange={(e) => setForm({ ...form, rating: e.target.value })}>
              {[5, 4, 3, 2, 1].map((n) => <option key={n} value={n}>{n} / 5</option>)}
            </select>
          </div>
          <div>
            <label className="block text-xs font-medium text-secondary mb-1">Recommendation</label>
            <select className="w-full px-3 py-2 text-sm ops-input" value={form.recommendation} onChange={(e) => setForm({ ...form, recommendation: e.target.value })}>
              <option value="strong-hire">Strong Hire</option>
              <option value="hire">Hire</option>
              <option value="hold">Hold</option>
              <option value="no-hire">No Hire</option>
            </select>
          </div>
        </div>
        <div>
          <label className="block text-xs font-medium text-secondary mb-1">Comments</label>
          <textarea rows="3" required className="w-full px-3 py-2 text-sm ops-input" value={form.comments} onChange={(e) => setForm({ ...form, comments: e.target.value })} />
        </div>
        <div className="flex gap-2 pt-2">
          <button type="button" onClick={onClose} className="flex-1 py-2 rounded-lg text-xs ops-btn-secondary">Cancel</button>
          <button type="submit" disabled={saving} className="flex-1 py-2 rounded-lg text-xs ops-btn-primary">{saving ? 'Saving...' : 'Submit'}</button>
        </div>
      </form>
    </OpsModal>
  );
};

export default Interviews;
