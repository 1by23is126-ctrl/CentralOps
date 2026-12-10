import React, { useState, useEffect, useCallback } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { useAuth } from '../context/AuthContext';
import api from '../services/api';
import {
  PageHeader,
  SectionCard,
  MetricStrip,
  SpotlightCard,
  OpsTabs,
  AnimatedCounter,
  StatusPill,
  LoadingState,
  ErrorBanner,
  EmptyState,
  OpsModal,
  OpsDrawer
} from '../components/OpsUI';
import { staggerContainerVariants, staggerItemVariants, MOTION_DURATION, MOTION_EASE } from '../lib/motion';
import {
  UsersIcon,
  PlusIcon,
  UserPlusIcon,
  TrashIcon,
  ChevronDownIcon,
  ChevronUpIcon,
} from '@heroicons/react/24/outline';

const Teams = () => {
  const { user } = useAuth();
  const [teams, setTeams] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [viewMode, setViewMode] = useState('cards');
  const [expandedTeamId, setExpandedTeamId] = useState(null);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [selectedTeamId, setSelectedTeamId] = useState(null);

  const isManager = user?.role === 'admin' || user?.role === 'manager';

  const fetchTeams = useCallback(async () => {
    setError('');
    try {
      const response = await api.get('/teams');
      setTeams(response.data?.data?.teams || []);
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to load teams.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchTeams();
  }, [fetchTeams]);

  if (loading) return <LoadingState label="Loading teams..." />;

  return (
    <div className="space-y-6" data-testid="teams-page">
      <PageHeader
        icon={UsersIcon}
        eyebrow="Organization"
        title={isManager ? 'Teams' : 'My Team'}
        subtitle={`${teams.length} team(s) in your workspace`}
        actions={
          isManager && (
            <button
              type="button"
              data-testid="create-team-btn"
              onClick={() => setShowCreateModal(true)}
              className="ops-btn-primary px-3.5 py-1.5 rounded-lg text-xs flex items-center gap-1.5"
            >
              <PlusIcon className="w-3.5 h-3.5" /> Create Team
            </button>
          )
        }
      />

      <ErrorBanner message={error} onRetry={fetchTeams} />

      {user?.role === 'employee' ? (
        <EmployeeTeamView teams={teams} />
      ) : teams.length === 0 ? (
        <div data-testid="teams-empty">
          <EmptyState
            icon={UsersIcon}
            title="No teams created yet"
            description='Click "Create Team" to organize team members and track shared progress.'
          />
        </div>
      ) : (
        <div className="space-y-4">
          <OpsTabs
            layoutGroup="teams-view-tabs"
            activeTab={viewMode}
            onChange={setViewMode}
            tabs={[
              { id: 'cards', label: 'Team Cards' },
              { id: 'table', label: 'Table View' },
            ]}
          />

          {viewMode === 'cards' ? (
            <motion.div
              variants={staggerContainerVariants}
              initial="initial"
              animate="animate"
              className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4"
            >
              {teams.map((team) => {
                const isExpanded = expandedTeamId === team.id;
                const memberCount = team.members?.length || 0;
                return (
                  <motion.div key={team.id} variants={staggerItemVariants}>
                    <SpotlightCard
                      className="p-5 flex flex-col gap-3.5 cursor-pointer h-full"
                      data-testid={`team-card-${team.id}`}
                      onClick={() => setSelectedTeamId(team.id)}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <h3 className="text-sm font-semibold text-primary truncate">{team.name}</h3>
                          <p className="text-[11px] text-muted mt-0.5 truncate">
                            Manager: {team.managerName || '—'}
                          </p>
                        </div>
                        <StatusPill label={memberCount ? 'active' : 'empty'} tone={memberCount ? 'success' : 'neutral'} />
                      </div>

                      {team.description && (
                        <p className="text-xs text-secondary line-clamp-2 leading-relaxed">{team.description}</p>
                      )}

                      <div className="flex items-center justify-between pt-2 border-t app-border text-xs">
                        <div className="flex items-center gap-2">
                          <span className="text-muted">Members:</span>
                          <span className="font-semibold text-primary kpi-number">
                            <AnimatedCounter value={memberCount} />
                          </span>
                        </div>
                        <div className="flex items-center gap-3" onClick={(e) => e.stopPropagation()}>
                          {memberCount > 0 && (
                            <button
                              type="button"
                              onClick={() => setExpandedTeamId(isExpanded ? null : team.id)}
                              className="text-[11px] text-muted hover:text-primary inline-flex items-center gap-1"
                            >
                              Roster {isExpanded ? <ChevronUpIcon className="w-3 h-3" /> : <ChevronDownIcon className="w-3 h-3" />}
                            </button>
                          )}
                          <button
                            type="button"
                            data-testid={`view-team-${team.id}`}
                            onClick={() => setSelectedTeamId(team.id)}
                            className="text-xs text-[#d4af37] hover:underline font-medium"
                          >
                            Manage →
                          </button>
                        </div>
                      </div>

                      <AnimatePresence>
                        {isExpanded && team.members?.length > 0 && (
                          <motion.div
                            initial={{ opacity: 0, height: 0 }}
                            animate={{ opacity: 1, height: 'auto' }}
                            exit={{ opacity: 0, height: 0 }}
                            transition={{ duration: MOTION_DURATION.fast, ease: MOTION_EASE }}
                            className="overflow-hidden border-t app-border pt-2.5 space-y-1.5"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {team.members.slice(0, 5).map((member) => (
                              <div key={member.userId} className="flex items-center justify-between text-[11px]">
                                <span className="text-primary truncate">{member.name || `User ${member.userId}`}</span>
                                <span className="text-muted capitalize">{member.role}</span>
                              </div>
                            ))}
                            {team.members.length > 5 && (
                              <p className="text-[10px] text-muted">+{team.members.length - 5} more members</p>
                            )}
                          </motion.div>
                        )}
                      </AnimatePresence>
                    </SpotlightCard>
                  </motion.div>
                );
              })}
            </motion.div>
          ) : (
            <SectionCard>
              <div className="overflow-x-auto">
                <table className="w-full text-left">
                  <thead>
                    <tr className="border-b app-border text-[11px] font-medium text-muted">
                      <th className="px-5 py-3">Team</th>
                      <th className="px-5 py-3">Manager</th>
                      <th className="px-5 py-3">Members</th>
                      <th className="px-5 py-3">Status</th>
                      <th className="px-5 py-3 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y app-border text-xs sm:text-sm">
                    {teams.map((team) => (
                      <tr
                        key={team.id}
                        data-testid={`team-card-${team.id}`}
                        onClick={() => setSelectedTeamId(team.id)}
                        className="hover:bg-[color:var(--bg-muted)]/60 cursor-pointer transition-colors"
                      >
                        <td className="px-5 py-3.5">
                          <p className="font-medium text-primary">{team.name}</p>
                          {team.description && <p className="text-[11px] text-muted truncate max-w-md">{team.description}</p>}
                        </td>
                        <td className="px-5 py-3.5 text-xs text-secondary">{team.managerName || '—'}</td>
                        <td className="px-5 py-3.5 text-xs text-secondary">{team.members?.length || 0}</td>
                        <td className="px-5 py-3.5 whitespace-nowrap">
                          <StatusPill label={team.members?.length ? 'active' : 'empty'} tone={team.members?.length ? 'success' : 'neutral'} />
                        </td>
                        <td className="px-5 py-3.5 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            data-testid={`view-team-${team.id}`}
                            onClick={() => setSelectedTeamId(team.id)}
                            className="text-xs text-[#d4af37] hover:underline"
                          >
                            Manage →
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </SectionCard>
          )}
        </div>
      )}

      <CreateTeamModal
        open={showCreateModal}
        onClose={() => setShowCreateModal(false)}
        onSuccess={() => {
          fetchTeams();
          setShowCreateModal(false);
        }}
      />

      <TeamDetailDrawer
        open={Boolean(selectedTeamId)}
        teamId={selectedTeamId}
        onClose={() => setSelectedTeamId(null)}
        onUpdated={fetchTeams}
        canManage={isManager}
      />
    </div>
  );
};

const EmployeeTeamView = ({ teams }) => {
  const myTeam = teams[0];
  if (!myTeam) {
    return (
      <EmptyState
        icon={UsersIcon}
        title="Not assigned to a team yet"
        description="Once a manager adds you to a team, your teammates and progress will appear here."
      />
    );
  }

  return (
    <div className="space-y-5">
      <SectionCard title={myTeam.name} subtitle={`${myTeam.description || 'Operations team'} · Manager: ${myTeam.managerName}`}>
        {myTeam.progress && (
          <MetricStrip
            items={[
              { label: 'Total Tasks', value: myTeam.progress.totalTasks, tone: 'blue' },
              { label: 'Completed', value: myTeam.progress.completed, tone: 'emerald' },
              { label: 'In Progress', value: myTeam.progress.inProgress, tone: 'amber' },
              { label: 'Completion Rate', value: `${myTeam.progress.completionRate}%`, tone: 'gold' }
            ]}
          />
        )}
      </SectionCard>

      <SectionCard title={`Members (${myTeam.members?.length || 0})`}>
        {!myTeam.members?.length ? (
          <p className="px-5 py-6 text-xs text-muted">No members yet.</p>
        ) : (
          <div className="divide-y app-border">
            {myTeam.members.map((member) => (
              <div key={member.userId} className="px-5 py-3 flex items-center justify-between text-xs">
                <span className="font-medium text-primary">{member.name || `User ${member.userId}`}</span>
                <span className="text-muted capitalize">{member.role}</span>
              </div>
            ))}
          </div>
        )}
      </SectionCard>
    </div>
  );
};

const CreateTeamModal = ({ open, onClose, onSuccess }) => {
  const [formData, setFormData] = useState({ name: '', description: '' });
  const [employees, setEmployees] = useState([]);
  const [selected, setSelected] = useState({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) return;
    setFormData({ name: '', description: '' });
    setSelected({});
    setError('');
    api.get('/employees').then((r) => setEmployees(r.data.data.employees || [])).catch(() => {});
  }, [open]);

  const toggleMember = (userId) => {
    setSelected((prev) => {
      const next = { ...prev };
      if (next[userId]) delete next[userId];
      else next[userId] = 'member';
      return next;
    });
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    try {
      const members = Object.entries(selected).map(([userId, role]) => ({ userId, role }));
      await api.post('/teams', { ...formData, members });
      onSuccess();
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to create team');
    } finally {
      setLoading(false);
    }
  };

  return (
    <OpsModal open={open} onClose={onClose} title="Create Team" testId="create-team-modal">
      {error && <div className="mb-3 p-2.5 bg-red-500/10 border border-red-500/20 rounded-lg text-xs text-red-400">{error}</div>}
      <form onSubmit={handleSubmit} className="space-y-3.5">
        <div>
          <label className="block text-xs font-medium text-secondary mb-1">Team Name</label>
          <input data-testid="team-name-input" type="text" required className="w-full px-3 py-2 text-sm ops-input" value={formData.name} onChange={(e) => setFormData({ ...formData, name: e.target.value })} />
        </div>
        <div>
          <label className="block text-xs font-medium text-secondary mb-1">Description</label>
          <textarea data-testid="team-description-input" rows="2" className="w-full px-3 py-2 text-sm ops-input" value={formData.description} onChange={(e) => setFormData({ ...formData, description: e.target.value })} />
        </div>
        <div>
          <label className="block text-xs font-medium text-secondary mb-1">Members ({Object.keys(selected).length} selected)</label>
          <div className="max-h-48 overflow-y-auto divide-y app-border rounded-lg border app-border">
            {employees.map((emp) => {
              const isSelected = !!selected[emp.userId];
              return (
                <div key={emp.id} className="px-3 py-2 flex items-center gap-2.5 text-xs">
                  <input data-testid={`select-member-${emp.userId}`} type="checkbox" checked={isSelected} onChange={() => toggleMember(emp.userId)} className="accent-[#d4af37]" />
                  <span className="flex-1 text-primary font-medium truncate">{emp.name}</span>
                  {isSelected && (
                    <select
                      data-testid={`role-member-${emp.userId}`}
                      value={selected[emp.userId]}
                      onChange={(e) => setSelected((p) => ({ ...p, [emp.userId]: e.target.value }))}
                      className="px-2 py-1 text-xs ops-input"
                    >
                      <option value="member">Member</option>
                      <option value="lead">Lead</option>
                      <option value="contributor">Contributor</option>
                    </select>
                  )}
                </div>
              );
            })}
          </div>
        </div>
        <div className="flex gap-2 pt-2">
          <button type="button" onClick={onClose} className="flex-1 py-2 rounded-lg text-xs ops-btn-secondary">Cancel</button>
          <button type="submit" disabled={loading} data-testid="submit-create-team" className="flex-1 py-2 rounded-lg text-xs ops-btn-primary">
            {loading ? 'Creating...' : 'Create Team'}
          </button>
        </div>
      </form>
    </OpsModal>
  );
};

const TeamDetailDrawer = ({ open, teamId, onClose, onUpdated, canManage }) => {
  const [team, setTeam] = useState(null);
  const [progress, setProgress] = useState(null);
  const [employees, setEmployees] = useState([]);
  const [loading, setLoading] = useState(true);
  const [showAddMember, setShowAddMember] = useState(false);
  const [addForm, setAddForm] = useState({ userId: '', role: 'member' });
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    if (!teamId) return;
    setLoading(true);
    try {
      const [teamRes, progRes, empRes] = await Promise.all([
        api.get(`/teams/${teamId}`),
        api.get(`/teams/${teamId}/progress`).catch(() => null),
        api.get('/employees').catch(() => ({ data: { data: { employees: [] } } })),
      ]);
      setTeam(teamRes.data.data.team);
      setProgress(progRes?.data?.data?.progress || null);
      setEmployees(empRes.data.data.employees || []);
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  }, [teamId]);

  useEffect(() => {
    if (open && teamId) refresh();
  }, [open, teamId, refresh]);

  const addMember = async (e) => {
    e.preventDefault();
    if (!addForm.userId) return;
    setBusy(true);
    try {
      await api.post(`/teams/${teamId}/members`, addForm);
      setShowAddMember(false);
      setAddForm({ userId: '', role: 'member' });
      await refresh();
      onUpdated();
    } catch (err) {
      alert(err.response?.data?.message || 'Failed to add member');
    } finally {
      setBusy(false);
    }
  };

  const removeMember = async (userId) => {
    if (!window.confirm('Remove this member from the team?')) return;
    setBusy(true);
    try {
      await api.delete(`/teams/${teamId}/members/${userId}`);
      await refresh();
      onUpdated();
    } catch (err) {
      alert(err.response?.data?.message || 'Failed to remove');
    } finally {
      setBusy(false);
    }
  };

  const deleteTeam = async () => {
    if (!window.confirm('Delete this team permanently?')) return;
    try {
      await api.delete(`/teams/${teamId}`);
      onUpdated();
      onClose();
    } catch (err) {
      alert(err.response?.data?.message || 'Failed to delete');
    }
  };

  const availableEmployees = team
    ? employees.filter((e) => !team.members?.some((m) => m.userId === e.userId))
    : [];

  return (
    <OpsDrawer
      open={open}
      onClose={onClose}
      title={team?.name || 'Team Details'}
      subtitle={team ? `Manager: ${team.managerName} · ${team.members?.length || 0} member(s)` : undefined}
      testId="team-detail-modal"
    >
      {loading || !team ? (
        <LoadingState label="Loading team..." />
      ) : (
        <div className="space-y-5 text-xs sm:text-sm">
          {team.description && <p className="text-secondary">{team.description}</p>}

          {progress && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 p-3 rounded-lg muted-bg border app-border text-xs">
              <div><p className="text-muted">Total</p><p className="font-semibold text-primary mt-0.5">{progress.totalTasks}</p></div>
              <div><p className="text-muted">Done</p><p className="font-semibold text-primary mt-0.5">{progress.completed}</p></div>
              <div><p className="text-muted">Active</p><p className="font-semibold text-primary mt-0.5">{progress.inProgress}</p></div>
              <div><p className="text-muted">Rate</p><p className="font-semibold text-[#d4af37] mt-0.5">{progress.completionRate}%</p></div>
            </div>
          )}

          <div>
            <div className="flex items-center justify-between mb-2.5">
              <h4 className="text-xs font-medium text-muted">Members ({team.members?.length || 0})</h4>
              {canManage && !showAddMember && availableEmployees.length > 0 && (
                <button
                  type="button"
                  data-testid="add-member-btn"
                  onClick={() => setShowAddMember(true)}
                  className="text-xs text-[#d4af37] hover:underline flex items-center gap-1"
                >
                  <UserPlusIcon className="w-3.5 h-3.5" /> Add Member
                </button>
              )}
            </div>

            {showAddMember && (
              <form onSubmit={addMember} className="mb-3 p-3 rounded-lg muted-bg border app-border flex gap-2 flex-wrap">
                <select
                  data-testid="add-member-select"
                  value={addForm.userId}
                  onChange={(e) => setAddForm({ ...addForm, userId: e.target.value })}
                  className="flex-1 min-w-[160px] px-2.5 py-1.5 text-xs ops-input"
                  required
                >
                  <option value="">Select employee...</option>
                  {availableEmployees.map((emp) => (
                    <option key={emp.id} value={emp.userId}>{emp.name}</option>
                  ))}
                </select>
                <select value={addForm.role} onChange={(e) => setAddForm({ ...addForm, role: e.target.value })} className="px-2.5 py-1.5 text-xs ops-input">
                  <option value="member">Member</option>
                  <option value="lead">Lead</option>
                  <option value="contributor">Contributor</option>
                </select>
                <button type="submit" disabled={busy} data-testid="confirm-add-member" className="ops-btn-primary px-3 py-1.5 rounded-md text-xs">Add</button>
                <button type="button" onClick={() => setShowAddMember(false)} className="ops-btn-secondary px-3 py-1.5 rounded-md text-xs">Cancel</button>
              </form>
            )}

            <div className="divide-y app-border rounded-lg border app-border">
              {!team.members?.length ? (
                <p className="px-4 py-5 text-xs text-muted text-center">No members assigned.</p>
              ) : (
                team.members.map((member) => {
                  const emp = employees.find((e) => e.userId === member.userId);
                  return (
                    <div key={member.userId} className="px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs">
                      <div className="min-w-0">
                        <p className="font-medium text-primary truncate">{emp?.name || `User ${member.userId}`}</p>
                        <p className="text-[11px] text-muted capitalize">{member.role}</p>
                      </div>
                      {canManage && (
                        <button
                          type="button"
                          data-testid={`remove-member-${member.userId}`}
                          onClick={() => removeMember(member.userId)}
                          disabled={busy}
                          className="p-1 text-muted hover:text-red-400"
                        >
                          <TrashIcon className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          </div>

          {canManage && (
            <div className="pt-4 border-t app-border flex justify-end">
              <button
                type="button"
                onClick={deleteTeam}
                data-testid="delete-team-btn"
                className="px-3.5 py-2 bg-red-500/10 border border-red-500/20 text-red-400 rounded-lg text-xs"
              >
                Delete Team
              </button>
            </div>
          )}
        </div>
      )}
    </OpsDrawer>
  );
};

export default Teams;
