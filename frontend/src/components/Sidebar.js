import React from 'react';
import { NavLink, Link } from 'react-router-dom';
import { motion } from 'framer-motion';
import { useAuth } from '../context/AuthContext';
import { MOTION_SPRING } from '../lib/motion';
import BrandLogo from './BrandLogo';
import {
  LayoutDashboard,
  Sparkles,
  Zap,
  LineChart,
  ListChecks,
  CalendarDays,
  UsersRound,
  Building2,
  Briefcase,
  FileCheck2,
  BellRing,
  ShieldAlert,
  SlidersHorizontal,
  ChevronLeft,
  ChevronRight,
  X
} from 'lucide-react';

const Sidebar = ({ isOpen = false, onClose, collapsed = false, onToggleCollapse }) => {
  const { user } = useAuth();

  const menuSections = [
    {
      title: 'Command',
      items: [
        { path: '/dashboard', label: 'Dashboard', icon: LayoutDashboard, roles: ['admin', 'manager', 'employee'] },
        { path: '/ai-assistant', label: 'CentralOps AI', icon: Sparkles, roles: ['admin', 'manager', 'employee'] },
        { path: '/priority-queue', label: 'Priority Queue', icon: Zap, roles: ['admin', 'manager', 'employee'] },
        { path: '/analytics', label: 'Analytics & BI', icon: LineChart, roles: ['admin', 'manager', 'employee'] },
        { path: '/tasks', label: 'Tasks', icon: ListChecks, roles: ['admin', 'manager', 'employee'] },
        { path: '/meetings', label: 'Meetings', icon: CalendarDays, roles: ['admin', 'manager', 'employee'] },
      ]
    },
    {
      title: 'Organization',
      items: [
        { path: '/employees', label: 'Employees', icon: UsersRound, roles: ['admin', 'manager'] },
        { path: '/teams', label: user?.role === 'employee' ? 'My Team' : 'Teams', icon: Building2, roles: ['admin', 'manager', 'employee'] },
        { path: '/interviews', label: 'Interviews', icon: Briefcase, roles: ['admin', 'manager'] },
      ]
    },
    {
      title: 'Governance',
      items: [
        { path: '/compliance', label: 'Compliance', icon: FileCheck2, roles: ['admin', 'manager', 'employee'] },
        { path: '/alerts', label: 'Alerts', icon: BellRing, roles: ['admin', 'manager', 'employee'] },
        { path: '/audit-logs', label: 'Audit Logs', icon: ShieldAlert, roles: ['admin'] },
        { path: '/settings', label: 'Settings', icon: SlidersHorizontal, roles: ['admin', 'manager', 'employee'] },
      ]
    }
  ];

  return (
    <>
      {isOpen && (
        <div
          className="fixed inset-0 bg-black/55 backdrop-blur-sm z-40 lg:hidden"
          onClick={onClose}
          aria-hidden="true"
        />
      )}

      <aside
        aria-label="Primary navigation"
        className={`fixed left-0 top-0 h-screen w-60 lg:m-3 lg:h-[calc(100vh-1.5rem)] lg:rounded-2xl ${
          collapsed ? 'lg:w-[72px]' : 'lg:w-60'
        } liquid-glass-surface flex flex-col z-50 transition-[transform,width] duration-200 ease-out ${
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
            className="hidden lg:flex items-center justify-center w-6 h-6 rounded-full liquid-glass-surface text-muted hover:text-primary shadow-md absolute -right-3 top-5 z-10 transition-colors"
          >
            {collapsed ? (
              <ChevronRight className="w-3.5 h-3.5" strokeWidth={1.8} />
            ) : (
              <ChevronLeft className="w-3.5 h-3.5" strokeWidth={1.8} />
            )}
          </button>
        )}

        <div
          className={`h-14 border-b border-[color:var(--glass-border-subtle)] flex items-center ${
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
            className="p-1.5 rounded-full text-muted hover:text-primary hover:bg-[color:var(--glass-pill-hover)] lg:hidden transition-colors"
          >
            <X className="w-4 h-4" strokeWidth={1.8} />
          </button>
        </div>

        <nav className={`flex-1 py-3 overflow-y-auto space-y-4 ${collapsed ? 'px-2.5 lg:px-2' : 'px-2.5'}`}>
          {menuSections.map((section, sectionIdx) => {
            const visibleItems = section.items.filter((item) => item.roles.includes(user?.role));
            if (visibleItems.length === 0) return null;
            return (
              <div
                key={section.title}
                className={
                  collapsed && sectionIdx > 0
                    ? 'lg:pt-2.5 lg:border-t lg:border-[color:var(--glass-border-subtle)]'
                    : ''
                }
              >
                <p
                  className={`px-3 mb-1.5 text-[10.5px] font-semibold uppercase tracking-[0.14em] text-muted/85 ${
                    collapsed ? 'lg:sr-only' : ''
                  }`}
                >
                  {section.title}
                </p>
                <div className="space-y-1">
                  {visibleItems.map((item) => (
                    <NavLink
                      key={item.path}
                      to={item.path}
                      onClick={onClose}
                      title={collapsed ? item.label : undefined}
                      aria-label={item.label}
                      className={({ isActive }) =>
                        `group relative flex items-center gap-2.5 px-3 py-1.5 liquid-glass-pill text-[13.5px] font-medium border ${
                          collapsed ? 'lg:justify-center lg:px-0 lg:py-2' : ''
                        } ${
                          isActive
                            ? 'text-primary border-transparent'
                            : 'text-secondary hover:text-primary border-transparent'
                        }`
                      }
                    >
                      {({ isActive }) => (
                        <>
                          {isActive && (
                            <motion.span
                              layoutId="sidebar-active-glass-pill"
                              transition={MOTION_SPRING.snappy}
                              className="absolute inset-0 liquid-glass-pill-active rounded-full -z-10"
                              aria-hidden="true"
                            />
                          )}
                          <item.icon
                            strokeWidth={isActive ? 1.9 : 1.65}
                            className={`w-[16px] h-[16px] flex-shrink-0 transition-transform duration-200 group-hover:scale-[1.06] ${
                              isActive
                                ? 'text-primary'
                                : 'text-muted group-hover:text-primary'
                            }`}
                          />
                          <span className={`truncate ${collapsed ? 'lg:hidden' : ''}`}>
                            {item.label}
                          </span>
                          {isActive && !collapsed && (
                            <span
                              className="ml-auto w-1.5 h-1.5 rounded-full bg-[color:var(--gold-champagne)] shadow-[0_0_8px_rgba(212,175,55,0.65)]"
                              aria-hidden="true"
                            />
                          )}
                        </>
                      )}
                    </NavLink>
                  ))}
                </div>
              </div>
            );
          })}
        </nav>

        <div className="p-2.5 border-t border-[color:var(--glass-border-subtle)]">
          <Link
            to="/profile"
            onClick={onClose}
            title={collapsed ? `${user?.name || 'Profile'} (${user?.role || ''})` : undefined}
            className={`flex items-center gap-2.5 px-2.5 py-2 rounded-full liquid-glass-pill border border-transparent hover:border-[color:var(--glass-border)] ${
              collapsed ? 'lg:justify-center lg:px-0' : ''
            }`}
          >
            <div className="w-8 h-8 rounded-full avatar-navy flex items-center justify-center text-xs font-semibold flex-shrink-0 ring-1 ring-white/15">
              {user?.name?.charAt(0)?.toUpperCase() || 'U'}
            </div>
            <div className={`min-w-0 flex-1 ${collapsed ? 'lg:hidden' : ''}`}>
              <p className="text-[13px] font-semibold text-primary truncate">{user?.name}</p>
              <p className="text-[10.5px] uppercase tracking-wider text-muted truncate">{user?.role}</p>
            </div>
          </Link>
        </div>
      </aside>
    </>
  );
};

export default Sidebar;
