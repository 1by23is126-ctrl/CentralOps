import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import Navbar from '../Navbar';

global.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock('framer-motion', () => {
  const React = require('react');
  return {
    ...jest.requireActual('framer-motion'),
    AnimatePresence: ({ children }) => <>{children}</>
  };
});

const mockNavigate = jest.fn();
const mockMarkAsRead = jest.fn();
const mockMarkAllAsRead = jest.fn();
const mockDeleteNotification = jest.fn();

jest.mock('react-router-dom', () => ({
  ...jest.requireActual('react-router-dom'),
  useNavigate: () => mockNavigate,
  useLocation: () => ({ pathname: '/dashboard' })
}));

jest.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: '1', name: 'Arjun Rao', email: 'arjun@nexoratech.in', role: 'admin' },
    logout: jest.fn()
  })
}));

jest.mock('../../context/ThemeContext', () => ({
  useTheme: () => ({ isDark: true, toggleTheme: jest.fn() })
}));

jest.mock('../../context/AIAssistantContext', () => ({
  useAIAssistant: () => ({ openAssistantWithPrompt: jest.fn() })
}));

jest.mock('../../context/NotificationContext', () => ({
  useNotifications: () => ({
    notifications: [
      {
        id: 'n1',
        title: 'Task Assigned',
        message: 'Prepare Q4 operational review',
        category: 'task',
        priority: 'high',
        read: false,
        actionUrl: '/tasks?taskId=1',
        createdAt: new Date().toISOString()
      }
    ],
    unreadCount: 1,
    connected: true,
    markAsRead: mockMarkAsRead,
    markAllAsRead: mockMarkAllAsRead,
    deleteNotification: mockDeleteNotification
  })
}));

describe('Navbar Central Popover & Click-Outside Behaviour', () => {
  let container;
  let root;

  beforeEach(() => {
    jest.clearAllMocks();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });

  const renderNavbar = () => {
    act(() => {
      root.render(
        <MemoryRouter>
          <div>
            <div data-testid="outside-dashboard">Dashboard Area</div>
            <Navbar onMenuClick={jest.fn()} />
          </div>
        </MemoryRouter>
      );
    });
  };

  const q = (testId) => container.querySelector(`[data-testid="${testId}"]`);

  const click = (el) => {
    act(() => {
      el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
      el.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
  };

  test('1. Open Notifications -> click outside -> closes', () => {
    renderNavbar();
    click(q('notifications-bell'));
    expect(q('notifications-dropdown')).not.toBeNull();

    act(() => {
      q('outside-dashboard').dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    });
    expect(q('notifications-dropdown')).toBeNull();
  });

  test('2. Open Notifications -> click trigger again -> closes', () => {
    renderNavbar();
    click(q('notifications-bell'));
    expect(q('notifications-dropdown')).not.toBeNull();

    click(q('notifications-bell'));
    expect(q('notifications-dropdown')).toBeNull();
  });

  test('3. Open Notifications -> click Profile -> Notifications closes and Profile opens', () => {
    renderNavbar();
    click(q('notifications-bell'));
    expect(q('notifications-dropdown')).not.toBeNull();

    click(q('profile-menu-btn'));
    expect(q('notifications-dropdown')).toBeNull();
    expect(q('profile-menu-popover')).not.toBeNull();
  });

  test('4 & 5. Open Quick Actions / Profile -> click outside -> closes', () => {
    renderNavbar();
    click(q('quick-actions-btn'));
    expect(q('quick-actions-menu')).not.toBeNull();
    act(() => {
      q('outside-dashboard').dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    });
    expect(q('quick-actions-menu')).toBeNull();

    click(q('profile-menu-btn'));
    expect(q('profile-menu-popover')).not.toBeNull();
    act(() => {
      q('outside-dashboard').dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    });
    expect(q('profile-menu-popover')).toBeNull();
  });

  test('6. Open Notifications -> click Mark All Read -> executes without premature close', () => {
    renderNavbar();
    click(q('notifications-bell'));
    click(q('mark-all-read-btn'));
    expect(mockMarkAllAsRead).toHaveBeenCalledTimes(1);
  });

  test('7. Open Notifications -> click a notification -> marks read and navigates', () => {
    renderNavbar();
    click(q('notifications-bell'));
    click(q('notif-n1'));
    expect(mockMarkAsRead).toHaveBeenCalledWith('n1');
    expect(mockNavigate).toHaveBeenCalledWith('/tasks?taskId=1');
  });

  test('8. Open any popover -> press Escape -> closes', () => {
    renderNavbar();
    click(q('notifications-bell'));
    expect(q('notifications-dropdown')).not.toBeNull();

    act(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(q('notifications-dropdown')).toBeNull();
  });
});
