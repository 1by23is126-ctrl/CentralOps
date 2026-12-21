import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';
import { MotionConfig } from 'framer-motion';

let mockUser = { id: '1', name: 'Arjun Rao', email: 'arjun.rao@nexoratech.in', role: 'admin' };
const mockLogout = jest.fn();
const mockToggleTheme = jest.fn();
const mockOpenAssistantWithPrompt = jest.fn();
const mockApiGet = jest.fn();
const mockApiPost = jest.fn();
const mockApiPut = jest.fn();
const mockApiDelete = jest.fn();

jest.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: mockUser,
    logout: mockLogout
  })
}));

jest.mock('../context/ThemeContext', () => ({
  useTheme: () => ({
    isDark: true,
    toggleTheme: mockToggleTheme
  })
}));

jest.mock('../context/AIAssistantContext', () => ({
  useAIAssistant: () => ({
    openAssistantWithPrompt: mockOpenAssistantWithPrompt
  })
}));

jest.mock('../context/NotificationContext', () => ({
  useNotifications: () => ({
    notifications: [],
    unreadCount: 0,
    connected: true,
    refreshNotifications: () => Promise.resolve(),
    fetchNotifications: () => Promise.resolve(),
    markAsRead: () => Promise.resolve(),
    markAllAsRead: () => Promise.resolve(),
    deleteNotification: () => Promise.resolve()
  })
}));

jest.mock('../services/api', () => ({
  __esModule: true,
  default: {
    get: (...args) => mockApiGet(...args),
    post: (...args) => mockApiPost(...args),
    put: (...args) => mockApiPut(...args),
    delete: (...args) => mockApiDelete(...args)
  }
}));

jest.mock('framer-motion', () => {
  const React = require('react');
  const cache = {};
  const motion = new Proxy(
    {},
    {
      get: (_, tag) => {
        if (!cache[tag]) {
          cache[tag] = React.forwardRef(
            ({ initial, animate, exit, transition, whileHover, whileTap, variants, ...props }, ref) =>
              React.createElement(tag, { ...props, ref })
          );
        }
        return cache[tag];
      }
    }
  );
  return {
    __esModule: true,
    motion,
    AnimatePresence: ({ children }) => <>{children}</>,
    MotionConfig: ({ children }) => <>{children}</>
  };
});

import Navbar from '../components/Navbar';

global.IS_REACT_ACT_ENVIRONMENT = true;

const RouteProbe = () => {
  const loc = useLocation();
  return (
    <div data-testid="route-probe">
      {loc.pathname}::{loc.state?.activeTab || ''}
    </div>
  );
};

describe('Quick Actions End-to-End Behaviour', () => {
  let container;
  let root;
  const originalCreateObjectURL = URL.createObjectURL;
  const originalRevokeObjectURL = URL.revokeObjectURL;

  beforeEach(() => {
    mockUser = { id: '1', name: 'Arjun Rao', email: 'arjun.rao@nexoratech.in', role: 'admin' };
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    mockApiGet.mockReset();
    mockApiPost.mockReset();
    mockApiPut.mockReset();
    mockApiDelete.mockReset();

    mockApiGet.mockImplementation((url) => {
      if (url === '/notifications') return Promise.resolve({ data: { data: { notifications: [] } } });
      if (url === '/notifications/unread-count') return Promise.resolve({ data: { data: { count: 0 } } });
      if (url === '/compliance/report') {
        return Promise.resolve({ data: { data: { report: { summary: { totalPolicies: 3 } } } } });
      }
      if (url === '/analytics/dashboard') {
        return Promise.resolve({ data: { data: { dashboard: { overview: { activeEmployees: 16 } } } } });
      }
      return Promise.resolve({ data: { data: {} } });
    });

    URL.createObjectURL = jest.fn(() => 'blob:mock-url');
    URL.revokeObjectURL = jest.fn();
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    URL.createObjectURL = originalCreateObjectURL;
    URL.revokeObjectURL = originalRevokeObjectURL;
  });

  const renderNavbar = async (initialPath = '/dashboard') => {
    await act(async () => {
      root.render(
        <MotionConfig reducedMotion="always">
          <MemoryRouter initialEntries={[initialPath]}>
            <Navbar onMenuClick={jest.fn()} />
            <Routes>
              <Route path="*" element={<RouteProbe />} />
            </Routes>
          </MemoryRouter>
        </MotionConfig>
      );
    });
  };

  test('renders role-appropriate Quick Actions for admin vs employee', async () => {
    await renderNavbar();

    const qaBtn = container.querySelector('[data-testid="quick-actions-btn"]');
    await act(async () => {
      qaBtn.click();
    });
    expect(container.querySelector('[data-testid="quick-action-create-alert"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="quick-action-incident-report"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="quick-action-compliance-report"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="quick-action-export-analytics"]')).not.toBeNull();

    // Switch to employee role in a fresh mount
    await act(async () => {
      root.unmount();
    });
    root = createRoot(container);
    mockUser = { id: '3', name: 'Ananya Menon', email: 'ananya.menon@nexoratech.in', role: 'employee' };
    await renderNavbar();
    await act(async () => {
      container.querySelector('[data-testid="quick-actions-btn"]').click();
    });

    expect(container.querySelector('[data-testid="quick-action-create-alert"]')).toBeNull();
    expect(container.querySelector('[data-testid="quick-action-compliance-report"]')).toBeNull();
    expect(container.querySelector('[data-testid="quick-action-smart-insights"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="quick-action-team-status"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="quick-action-performance-snapshot"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="quick-action-export-analytics"]')).not.toBeNull();
  });

  test('navigation Quick Actions route to AI Assistant, Teams, and Dashboard', async () => {
    await renderNavbar('/tasks');

    await act(async () => {
      container.querySelector('[data-testid="quick-actions-btn"]').click();
    });
    await act(async () => {
      container.querySelector('[data-testid="quick-action-smart-insights"]').click();
    });
    expect(container.querySelector('[data-testid="route-probe"]').textContent).toContain('/ai-assistant');

    await act(async () => {
      container.querySelector('[data-testid="quick-actions-btn"]').click();
    });
    await act(async () => {
      container.querySelector('[data-testid="quick-action-team-status"]').click();
    });
    expect(container.querySelector('[data-testid="route-probe"]').textContent).toContain('/teams');

    await act(async () => {
      container.querySelector('[data-testid="quick-actions-btn"]').click();
    });
    await act(async () => {
      container.querySelector('[data-testid="quick-action-performance-snapshot"]').click();
    });
    expect(container.querySelector('[data-testid="route-probe"]').textContent).toContain('/dashboard');
  });

  test('Create Alert, Incident Report, and Announcement modals render in document.body with max-h-[90vh], scrollable body, sticky footer, and cancel support', async () => {
    await renderNavbar('/dashboard');

    const cases = [
      { actionId: 'create-alert', expectedTitle: 'Create Operational Alert', defaultSeverity: 'medium' },
      { actionId: 'incident-report', expectedTitle: 'File Incident Report', defaultSeverity: 'high' },
      { actionId: 'internal-announcement', expectedTitle: 'Publish Announcement', defaultSeverity: 'low' }
    ];

    for (const c of cases) {
      await act(async () => {
        container.querySelector('[data-testid="quick-actions-btn"]').click();
      });
      await act(async () => {
        container.querySelector(`[data-testid="quick-action-${c.actionId}"]`).click();
      });

      const modal = document.body.querySelector('[data-testid="quick-action-modal"]');
      expect(modal).not.toBeNull();
      expect(container.querySelector('[data-testid="quick-action-modal"]')).toBeNull();
      expect(modal.textContent).toContain(c.expectedTitle);
      expect(modal.querySelector('[data-testid="quick-action-severity"]').value).toBe(c.defaultSeverity);
      expect(modal.innerHTML).toContain('max-h-[90vh]');
      expect(modal.innerHTML).toContain('overflow-y-auto');

      const cancelBtn = Array.from(modal.querySelectorAll('button')).find((b) => b.textContent.trim() === 'Cancel');
      expect(cancelBtn).toBeTruthy();
      await act(async () => {
        cancelBtn.click();
      });
      expect(document.body.querySelector('[data-testid="quick-action-modal"]')).toBeNull();
    }
  });

  test('Create Alert / Incident Report modal validates, handles errors, submits to POST /alerts, and routes to /alerts tab', async () => {
    mockApiPost
      .mockRejectedValueOnce({ response: { data: { message: 'Validation error from backend' } } })
      .mockResolvedValueOnce({ data: { data: { alert: { id: '99' } } } });

    await renderNavbar('/dashboard');

    await act(async () => {
      container.querySelector('[data-testid="quick-actions-btn"]').click();
    });
    await act(async () => {
      container.querySelector('[data-testid="quick-action-incident-report"]').click();
    });

    const modal = document.body.querySelector('[data-testid="quick-action-modal"]');
    expect(modal).not.toBeNull();
    expect(modal.textContent).toContain('File Incident Report');
    expect(modal.querySelector('[data-testid="quick-action-severity"]').value).toBe('high');

    const submitBtn = modal.querySelector('[data-testid="quick-action-submit"]');
    expect(submitBtn.disabled).toBe(true);

    const msgBox = modal.querySelector('[data-testid="quick-action-message"]');
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, 'value').set;
      setter.call(msgBox, 'Database connection pool saturated');
      msgBox.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(submitBtn.disabled).toBe(false);

    // First attempt fails -> modal stays open and displays error
    await act(async () => {
      msgBox.closest('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(modal.querySelector('[data-testid="quick-action-error"]').textContent).toContain('Validation error from backend');

    // Second attempt succeeds -> closes modal, shows feedback, navigates to /alerts with activeTab=alerts
    await act(async () => {
      msgBox.closest('form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(mockApiPost).toHaveBeenLastCalledWith('/alerts', {
      type: 'INCIDENT_REPORT',
      title: 'Incident Report',
      message: 'Database connection pool saturated',
      severity: 'high',
      priority: 'high',
      department: 'all',
      metadata: { source: 'quick-action' }
    });
    expect(document.body.querySelector('[data-testid="quick-action-modal"]')).toBeNull();
    expect(container.querySelector('[data-testid="quick-action-feedback"]').textContent).toContain('File Incident Report created');
    expect(container.querySelector('[data-testid="route-probe"]').textContent).toBe('/alerts::alerts');
  });

  test('Compliance Report & Export Analytics handle downloads and surface API failures', async () => {
    const clickSpy = jest.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    await renderNavbar('/dashboard');

    // Successful Compliance Report export
    await act(async () => {
      container.querySelector('[data-testid="quick-actions-btn"]').click();
    });
    await act(async () => {
      container.querySelector('[data-testid="quick-action-compliance-report"]').click();
    });
    expect(mockApiGet).toHaveBeenCalledWith('/compliance/report');
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[data-testid="quick-action-feedback"]').textContent).toContain('Compliance Report exported');

    // Failed Export Analytics surfaces clean error banner
    mockApiGet.mockImplementation((url) => {
      if (url === '/analytics/dashboard') {
        return Promise.reject({ response: { data: { message: 'Analytics service unavailable' } } });
      }
      return Promise.resolve({ data: { data: { notifications: [], count: 0 } } });
    });

    await act(async () => {
      container.querySelector('[data-testid="quick-actions-btn"]').click();
    });
    await act(async () => {
      container.querySelector('[data-testid="quick-action-export-analytics"]').click();
    });

    expect(container.querySelector('[data-testid="quick-action-feedback"]').textContent).toContain('Analytics service unavailable');
    clickSpy.mockRestore();
  });
});
