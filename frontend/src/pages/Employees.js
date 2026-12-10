import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { useAuth } from '../context/AuthContext';
import api from '../services/api';
import { motion, AnimatePresence } from 'framer-motion';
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
  UsersIcon,
  PlusIcon,
  TrashIcon,
  MagnifyingGlassIcon,
  ExclamationTriangleIcon,
  ChevronDownIcon
} from '@heroicons/react/24/outline';
import { MOTION_DURATION, MOTION_EASE } from '../lib/motion';

const Employees = () => {
  const { user } = useAuth();
  const [employees, setEmployees] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [search, setSearch] = useState('');
  const [departmentFilter, setDepartmentFilter] = useState('all');
  const [viewMode, setViewMode] = useState('cards');
  const [expandedId, setExpandedId] = useState(null);
  const [showAddModal, setShowAddModal] = useState(false);
  const [drawerEmployee, setDrawerEmployee] = useState(null);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  const fetchEmployees = useCallback(async () => {
    setError('');
    try {
      const response = await api.get('/employees');
      setEmployees(response.data?.data?.employees || []);
    } catch (err) {
      setError(err.response?.data?.message || 'Failed to load employee directory.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchEmployees();
  }, [fetchEmployees]);

  const departments = useMemo(() => {
    const set = new Set(employees.map((e) => e.department).filter(Boolean));
    return ['all', ...Array.from(set)];
  }, [employees]);

  const filteredEmployees = useMemo(() => {
    const q = search.trim().toLowerCase();
    return employees.filter((emp) => {
      const matchesQuery = !q || `${emp.name} ${emp.email} ${emp.department} ${emp.position}`.toLowerCase().includes(q);
      const matchesDept = departmentFilter === 'all' || emp.department === departmentFilter;
      return matchesQuery && matchesDept;
    });
  }, [employees, search, departmentFilter]);

  const confirmDelete = async () => {
    if (!deleteTarget) return;
    setDeleteLoading(true);
    setDeleteError('');
    try {
      await api.delete(`/employees/${deleteTarget.id}`);
      setEmployees((prev) => prev.filter((emp) => emp.id !== deleteTarget.id));
      if (drawerEmployee?.id === deleteTarget.id) setDrawerEmployee(null);
      setDeleteTarget(null);
    } catch (err) {
      setDeleteError(err.response?.data?.message || 'Failed to remove employee');
    } finally {
      setDeleteLoading(false);
    }
  };

  if (loading) return <LoadingState label="Loading directory..." />;

  return (
    <div className="space-y-5" data-testid="employees-page">
      <PageHeader
        icon={UsersIcon}
        eyebrow="Workforce"
        title="Employees"
        subtitle={`${employees.length} team member(s) across ${Math.max(1, departments.length - 1)} department(s)`}
        actions={
          user?.role === 'admin' && (
            <button
              type="button"
              onClick={() => setShowAddModal(true)}
              className="ops-btn-primary px-3.5 py-1.5 rounded-lg text-xs flex items-center gap-1.5"
            >
              <PlusIcon className="w-3.5 h-3.5" /> Add Employee
            </button>
          )
        }
      />

      <ErrorBanner message={error} onRetry={fetchEmployees} />

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <OpsTabs
          activeTab={viewMode}
          onChange={setViewMode}
          layoutGroup="employees-view-tabs"
          tabs={[
            { id: 'cards', label: 'Profile Cards' },
            { id: 'table', label: 'Directory Table' }
          ]}
        />

        <div className="flex flex-col sm:flex-row gap-2 flex-1 sm:max-w-lg">
          <div className="relative flex-1">
            <MagnifyingGlassIcon className="w-4 h-4 text-muted absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search by name, role, or email..."
              aria-label="Search employees"
              className="w-full pl-9 pr-3 py-2 text-xs sm:text-sm ops-input"
            />
          </div>
          <select
            value={departmentFilter}
            onChange={(e) => setDepartmentFilter(e.target.value)}
            aria-label="Filter by department"
            className="px-3 py-2 text-xs sm:text-sm ops-input"
          >
            {departments.map((d) => (
              <option key={d} value={d}>
                {d === 'all' ? 'All Departments' : d}
              </option>
            ))}
          </select>
        </div>
      </div>

      {filteredEmployees.length === 0 ? (
        <EmptyState
          icon={UsersIcon}
          title="No employees found"
          description="Try adjusting your search or department filter."
        />
      ) : viewMode === 'cards' ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filteredEmployees.map((emp) => {
            const done = emp.performance?.completedTasks || 0;
            const pending = emp.performance?.pendingTasks || 0;
            const total = Math.max(1, done + pending);
            const donePct = done + pending > 0 ? Math.round((done / total) * 100) : 0;
            const isExpanded = expandedId === emp.id;

            return (
              <SpotlightCard key={emp.id} className="p-5 space-y-3.5">
                <div className="flex items-start justify-between gap-3">
                  <button
                    type="button"
                    onClick={() => setDrawerEmployee(emp)}
                    className="flex items-center gap-3 min-w-0 text-left"
                  >
                    <div className="w-11 h-11 rounded-full avatar-navy flex items-center justify-center text-sm font-semibold flex-shrink-0">
                      {emp.name?.charAt(0)?.toUpperCase()}
                    </div>
                    <div className="min-w-0">
                      <p className="text-sm font-semibold text-primary truncate">{emp.name}</p>
                      <p className="text-xs text-muted truncate">{emp.position} · {emp.department}</p>
                    </div>
                  </button>
                  <StatusPill label={emp.status} tone={emp.status === 'active' ? 'success' : 'danger'} />
                </div>

                {/* Live Performance Bar */}
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-muted">Task Delivery ({done} done / {pending} pending)</span>
                    <span className="font-semibold text-primary kpi-number">{donePct}%</span>
                  </div>
                  <div className="h-1.5 rounded-full track-bg overflow-hidden">
                    <motion.div
                      initial={{ width: 0 }}
                      animate={{ width: `${donePct}%` }}
                      transition={{ duration: MOTION_DURATION.chart, ease: MOTION_EASE }}
                      className="h-full bg-gradient-to-r from-[#e8cf88] to-[#a88224] rounded-full"
                    />
                  </div>
                </div>

                <div className="flex items-center justify-between pt-2 border-t app-border text-xs">
                  <button
                    type="button"
                    onClick={() => setExpandedId(isExpanded ? null : emp.id)}
                    className="inline-flex items-center gap-1 text-secondary hover:text-primary"
                  >
                    <span>{isExpanded ? 'Hide skills' : 'Skills & email'}</span>
                    <ChevronDownIcon className={`w-3.5 h-3.5 transition-transform ${isExpanded ? 'rotate-180' : ''}`} />
                  </button>
                  <button
                    type="button"
                    onClick={() => setDrawerEmployee(emp)}
                    className="text-[#e8cf88] hover:underline font-medium"
                  >
                    Open Profile →
                  </button>
                </div>

                <AnimatePresence>
                  {isExpanded && (
                    <motion.div
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: 'auto' }}
                      exit={{ opacity: 0, height: 0 }}
                      className="overflow-hidden pt-2 space-y-2 text-[11px]"
                    >
                      <p className="text-muted truncate">{emp.email}</p>
                      {emp.skills?.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {emp.skills.map((s) => (
                            <StatusPill key={s} label={s} dot={false} />
                          ))}
                        </div>
                      )}
                    </motion.div>
                  )}
                </AnimatePresence>
              </SpotlightCard>
            );
          })}
        </div>
      ) : (
        <SectionCard>
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead>
                <tr className="border-b app-border text-[11px] font-medium text-muted">
                  <th className="px-5 py-3">Name</th>
                  <th className="px-5 py-3">Department</th>
                  <th className="px-5 py-3">Position</th>
                  <th className="px-5 py-3">Status</th>
                  <th className="px-5 py-3 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y app-border text-xs sm:text-sm">
                {filteredEmployees.map((emp) => (
                  <tr
                    key={emp.id}
                    onClick={() => setDrawerEmployee(emp)}
                    className="hover:bg-[color:var(--bg-muted)]/60 cursor-pointer transition-colors"
                  >
                    <td className="px-5 py-3.5">
                      <div className="flex items-center gap-3">
                        <div className="w-8 h-8 rounded-full avatar-navy flex items-center justify-center text-xs font-semibold flex-shrink-0">
                          {emp.name?.charAt(0)?.toUpperCase()}
                        </div>
                        <div className="min-w-0">
                          <p className="font-medium text-primary truncate">{emp.name}</p>
                          <p className="text-[11px] text-muted truncate">{emp.email}</p>
                        </div>
                      </div>
                    </td>
                    <td className="px-5 py-3.5 text-xs text-secondary">{emp.department}</td>
                    <td className="px-5 py-3.5 text-xs text-secondary">{emp.position}</td>
                    <td className="px-5 py-3.5 whitespace-nowrap">
                      <StatusPill
                        label={emp.status}
                        tone={emp.status === 'active' ? 'success' : 'danger'}
                      />
                    </td>
                    <td className="px-5 py-3.5 text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                      <div className="inline-flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setDrawerEmployee(emp)}
                          className="text-xs text-secondary hover:text-primary"
                        >
                          Profile
                        </button>
                        {user?.role === 'admin' && (
                          <button
                            type="button"
                            onClick={() => setDeleteTarget(emp)}
                            aria-label={`Remove ${emp.name}`}
                            className="p-1.5 text-muted hover:text-red-400 rounded-md"
                          >
                            <TrashIcon className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </SectionCard>
      )}

      {/* Employee Detail Drawer */}
      <OpsDrawer
        open={Boolean(drawerEmployee)}
        onClose={() => setDrawerEmployee(null)}
        title={drawerEmployee?.name || ''}
        subtitle={drawerEmployee ? `${drawerEmployee.position} · ${drawerEmployee.department}` : ''}
      >
        {drawerEmployee && (
          <div className="space-y-5 text-xs sm:text-sm">
            <div className="grid grid-cols-2 gap-3 p-3.5 rounded-lg muted-bg border app-border text-xs">
              <div>
                <p className="text-muted">Email</p>
                <p className="font-medium text-primary mt-0.5 truncate">{drawerEmployee.email}</p>
              </div>
              <div>
                <p className="text-muted">Status</p>
                <p className="font-medium text-primary mt-0.5 capitalize">{drawerEmployee.status}</p>
              </div>
              <div>
                <p className="text-muted">Completed Tasks</p>
                <p className="font-medium text-primary mt-0.5">{drawerEmployee.performance?.completedTasks || 0}</p>
              </div>
              <div>
                <p className="text-muted">Pending Tasks</p>
                <p className="font-medium text-primary mt-0.5">{drawerEmployee.performance?.pendingTasks || 0}</p>
              </div>
            </div>

            {drawerEmployee.skills?.length > 0 && (
              <div>
                <h4 className="text-xs font-medium text-muted mb-2">Skills</h4>
                <div className="flex flex-wrap gap-1.5">
                  {drawerEmployee.skills.map((s) => (
                    <StatusPill key={s} label={s} dot={false} />
                  ))}
                </div>
              </div>
            )}

            {user?.role === 'admin' && (
              <div className="pt-4 border-t app-border flex justify-end">
                <button
                  type="button"
                  onClick={() => setDeleteTarget(drawerEmployee)}
                  className="px-3.5 py-2 rounded-lg text-xs bg-rose-500/10 border border-rose-500/20 text-rose-400"
                >
                  Deactivate Employee
                </button>
              </div>
            )}
          </div>
        )}
      </OpsDrawer>

      {showAddModal && (
        <AddEmployeeModal
          onClose={() => setShowAddModal(false)}
          onSuccess={() => {
            fetchEmployees();
            setShowAddModal(false);
          }}
        />
      )}

      {deleteTarget && (
        <OpsModal onClose={() => setDeleteTarget(null)} title="Remove Employee" subtitle="Deactivates account while preserving records">
          <div className="flex items-center gap-3 mb-4 text-xs sm:text-sm text-secondary">
            <ExclamationTriangleIcon className="w-5 h-5 text-red-400 flex-shrink-0" />
            <p>
              Confirm deactivation for <span className="text-primary font-medium">{deleteTarget.name}</span>.
            </p>
          </div>
          {deleteError && <p className="text-xs text-red-400 mb-3">{deleteError}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={() => setDeleteTarget(null)} className="px-3.5 py-2 rounded-lg text-xs ops-btn-secondary">Cancel</button>
            <button type="button" onClick={confirmDelete} disabled={deleteLoading} className="px-3.5 py-2 bg-red-500 hover:bg-red-600 text-white text-xs font-medium rounded-lg disabled:opacity-50">
              {deleteLoading ? 'Removing...' : 'Remove'}
            </button>
          </div>
        </OpsModal>
      )}
    </div>
  );
};

const AddEmployeeModal = ({ onClose, onSuccess }) => {
  const [formData, setFormData] = useState({ name: '', email: '', password: '', department: '', position: '', role: 'employee' });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e) => {
    e.preventDefault();
    setLoading(true);
    setError('');
    try {
      await api.post('/employees', formData);
      onSuccess();
    } catch (err) {
      setError(err.response?.data?.errors?.[0]?.msg || err.response?.data?.message || 'Failed to add employee');
    } finally {
      setLoading(false);
    }
  };

  return (
    <OpsModal onClose={onClose} title="Add Employee" subtitle="Creates a user account and directory profile">
      {error && <div className="mb-3 p-2.5 bg-red-500/10 border border-red-500/20 rounded-lg text-xs text-red-400">{error}</div>}
      <form onSubmit={handleSubmit} className="space-y-3">
        <div>
          <label className="block text-xs font-medium text-secondary mb-1">Full Name</label>
          <input type="text" required className="w-full px-3 py-2 text-sm ops-input" value={formData.name} onChange={(e) => setFormData({ ...formData, name: e.target.value })} />
        </div>
        <div>
          <label className="block text-xs font-medium text-secondary mb-1">Email</label>
          <input type="email" required className="w-full px-3 py-2 text-sm ops-input" value={formData.email} onChange={(e) => setFormData({ ...formData, email: e.target.value })} />
        </div>
        <div>
          <label className="block text-xs font-medium text-secondary mb-1">Initial Password</label>
          <input type="password" required className="w-full px-3 py-2 text-sm ops-input" value={formData.password} onChange={(e) => setFormData({ ...formData, password: e.target.value })} />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-xs font-medium text-secondary mb-1">Department</label>
            <input type="text" required className="w-full px-3 py-2 text-sm ops-input" value={formData.department} onChange={(e) => setFormData({ ...formData, department: e.target.value })} />
          </div>
          <div>
            <label className="block text-xs font-medium text-secondary mb-1">Position</label>
            <input type="text" required className="w-full px-3 py-2 text-sm ops-input" value={formData.position} onChange={(e) => setFormData({ ...formData, position: e.target.value })} />
          </div>
        </div>
        <div>
          <label className="block text-xs font-medium text-secondary mb-1">Role</label>
          <select className="w-full px-3 py-2 text-sm ops-input" value={formData.role} onChange={(e) => setFormData({ ...formData, role: e.target.value })}>
            <option value="employee">Employee</option>
            <option value="manager">Manager</option>
            <option value="admin">Admin</option>
          </select>
        </div>
        <div className="flex gap-2 pt-2">
          <button type="button" onClick={onClose} className="flex-1 py-2 rounded-lg text-xs ops-btn-secondary">Cancel</button>
          <button type="submit" disabled={loading} className="flex-1 py-2 rounded-lg text-xs ops-btn-primary">
            {loading ? 'Adding...' : 'Add Employee'}
          </button>
        </div>
      </form>
    </OpsModal>
  );
};

export default Employees;
