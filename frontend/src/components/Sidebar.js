import React from 'react';
import { NavLink, Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import { useAuth } from '../context/AuthContext';
import { MOTION_SPRING } from '../lib/motion';
import BrandLogo from './BrandLogo';
import {
  HomeIcon,
  SparklesIcon,
  UsersIcon,
  UserGroupIcon,
  ClipboardDocumentListIcon,
  CalendarIcon,
  BriefcaseIcon,
  DocumentCheckIcon,
  BellAlertIcon,
  DocumentTextIcon,
  Cog6ToothIcon,
  XMarkIcon,
  ChartBarIcon,
  BoltIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
} from '@heroicons/react/24/outline';

const Sidebar = ({ isOpen = false, onClose, collapsed = false, onToggleCollapse }) => {
  const { user } = useAuth();

  const menuSections = [
    {
      title: 'Command',
      items: [
        { path: '/dashboard', label: 'Dashboard', icon: HomeIcon, roles: ['admin', 'manager', 'employee'] },
        { path: '/ai-assistant', label: 'CentralOps AI', icon: SparklesIcon, roles: ['admin', 'manager', 'employee'] },
        { path: '/priority-queue', label: 'Priority Queue', icon: BoltIcon, roles: ['admin', 'manager', 'employee'] },
        { path: '/analytics', label: 'Analytics & BI', icon: ChartBarIcon, roles: ['admin', 'manager', 'employee'] },
        { path: '/tasks', label: 'Tasks', icon: ClipboardDocumentListIcon, roles: ['admin', 'manager', 'employee'] },
        { path: '/meetings', label: 'Meetings', icon: CalendarIcon, roles: ['admin', 'manager', 'employee'] },
      ]
    },
    {
      title: 'Organization',
      items: [
        { path: '/employees', label: 'Employees', icon: UsersIcon, roles: ['admin', 'manager'] },
        { path: '/teams', label: user?.role === 'employee' ? 'My Team' : 'Teams', icon: UserGroupIcon, roles: ['admin', 'manager', 'employee'] },
        { path: '/interviews', label: 'Interviews', icon: BriefcaseIcon, roles: ['admin', 'manager'] },
      ]
    },
    {
      title: 'Governance',
      items: [
        { path: '/compliance', label: 'Compliance', icon: DocumentCheckIcon, roles: ['admin', 'manager', 'employee'] },
        { path: '/alerts', label: 'Alerts', icon: BellAlertIcon, roles: ['admin', 'manager', 'employee'] },
        { path: '/audit-logs', label: 'Audit Logs', icon: DocumentTextIcon, roles: ['admin'] },
        { path: '/settings', label: 'Settings', icon: Cog6ToothIcon, roles: ['admin', 'manager', 'employee'] },
      ]
    }
  ];

  return (
    <>
      {isOpen && (
        <div
          className="fixed inset-0 bg-black/60 backdrop-blur-sm z-40 lg:hidden"
          onClick={onClose}
          aria-hidden="true"
        />
      )}

      <aside
        aria-label="Primary navigation"
        className={`fixed left-0 top-0 h-screen w-60 ${
          collapsed ? 'lg:w-[72px]' : 'lg:w-60'
        } rail-bg border-r app-border flex flex-col z-50 transition-[transform,width] duration-200 ease-out ${
          isOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'
        }`}
      >
        {onToggleCollapse && (
          <button
            type="button"
            onClick={onToggleCollapse}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            data-testid="sidebar-collapse-toggle"
            className="hidden lg:flex items-center justify-center w-6 h-6 rounded-full surface-bg border app-border text-muted hover:text-primary hover:border-[color:var(--border-strong)] shadow-sm absolute -right-3 top-4 z-10 transition-colors"
          >
            {collapsed ? (
              <ChevronRightIcon className="w-3.5 h-3.5" />
            ) : (
              <ChevronLeftIcon className="w-3.5 h-3.5" />
            )}
          </button>
        )}

        <div
          className={`h-14 border-b app-border flex items-center ${
            collapsed ? 'px-4 justify-between lg:px-2 lg:justify-center' : 'px-4 justify-between'
          }`}
        >
          <Link
            to="/dashboard"
            onClick={onClose}
            aria-label="CentralOps Dashboard"
            className={`flex items-center min-w-0 ${collapsed ? 'lg:justify-center' : ''}`}
          >
            <BrandLogo
              variant="full"
              size="sm"
              className={`h-10 ${collapsed ? 'lg:hidden' : ''}`}
              testId="sidebar-logo-full"
            />
            {collapsed && (
              <BrandLogo
                variant="emblem"
                size="sm"
                className="hidden lg:block h-9 w-9"
                testId="sidebar-logo-emblem"
              />
            )}
          </Link>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close navigation menu"
            className="p-1 rounded-md text-muted hover:text-primary lg:hidden"
          >
            <XMarkIcon className="w-5 h-5" />
          </button>
        </div>

        <nav className={`flex-1 py-3 overflow-y-auto space-y-3.5 ${collapsed ? 'px-3 lg:px-2' : 'px-3'}`}>
          {menuSections.map((section, sectionIdx) => {
            const visibleItems = section.items.filter((item) => item.roles.includes(user?.role));
            if (visibleItems.length === 0) return null;
            return (
              <div
                key={section.title}
                className={
                  collapsed && sectionIdx > 0 ? 'lg:pt-2.5 lg:border-t lg:app-border' : ''
                }
              >
                <p
                  className={`px-2.5 mb-1 text-[11px] font-semibold uppercase tracking-[0.14em] text-muted ${
                    collapsed ? 'lg:sr-only' : ''
                  }`}
                >
                  {section.title}
                </p>
                <div className="space-y-0.5">
                  {visibleItems.map((item) => (
                    <NavLink
                      key={item.path}
                      to={item.path}
                      onClick={onClose}
                      title={collapsed ? item.label : undefined}
                      aria-label={item.label}
                      className={({ isActive }) =>
                        `relative flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg text-[14px] font-medium transition-all ${
                          collapsed ? 'lg:justify-center lg:px-0 lg:py-2' : ''
                        } ${
                          isActive
                            ? 'bg-gradient-to-r from-[color:var(--gold-soft)] via-transparent to-transparent text-[color:var(--gold-champagne)] border border-[color:var(--border-strong)]'
                            : 'text-secondary hover:text-primary hover-surface border border-transparent'
                        }`
                      }
                    >
                      {({ isActive }) => (
                        <>
                          {isActive && (
                            <motion.span
                              layoutId="sidebar-active-pill"
                              transition={MOTION_SPRING.snappy}
                              className="absolute left-0 top-1.5 bottom-1.5 w-[2px] rounded-r-full bg-[color:var(--gold)]"
                            />
                          )}
                          <item.icon
                            className={`w-4 h-4 flex-shrink-0 ${
                              isActive ? 'text-[color:var(--gold-champagne)]' : 'text-muted'
                            }`}
                          />
                          <span className={`truncate ${collapsed ? 'lg:hidden' : ''}`}>
                            {item.label}
                          </span>
                        </>
                      )}
                    </NavLink>
                  ))}
                </div>
              </div>
            );
          })}
        </nav>

        <div className="p-2.5 border-t app-border">
          <Link
            to="/profile"
            onClick={onClose}
            title={collapsed ? `${user?.name || 'Profile'} (${user?.role || ''})` : undefined}
            className={`flex items-center gap-2.5 px-2.5 py-2 rounded-xl luxury-card luxury-card-interactive ${
              collapsed ? 'lg:justify-center lg:px-0' : ''
            }`}
          >
            <div className="w-8 h-8 rounded-full avatar-navy flex items-center justify-center text-xs font-semibold flex-shrink-0">
              {user?.name?.charAt(0)?.toUpperCase() || 'U'}
            </div>
            <div className={`min-w-0 flex-1 ${collapsed ? 'lg:hidden' : ''}`}>
              <p className="text-[13px] font-semibold text-primary truncate">{user?.name}</p>
              <p className="text-[11px] uppercase tracking-wider text-muted truncate">{user?.role}</p>
            </div>
          </Link>
        </div>
      </aside>
    </>
  );
};

export default Sidebar;
