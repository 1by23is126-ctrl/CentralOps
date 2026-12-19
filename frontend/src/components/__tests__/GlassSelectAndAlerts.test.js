import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { GlassSelect } from '../ui/LiquidGlass';
import SummonManagerPanel from '../notifications/SummonManagerPanel';
import AdminDispatchPanel from '../notifications/AdminDispatchPanel';

global.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock('framer-motion', () => {
  const React = require('react');
  return {
    ...jest.requireActual('framer-motion'),
    AnimatePresence: ({ children }) => <>{children}</>
  };
});

jest.mock('../../context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: 'admin-1', name: 'Arjun Rao', email: 'arjun@nexoratech.in', role: 'admin' }
  })
}));

jest.mock('../../context/NotificationContext', () => ({
  useNotifications: () => ({
    sentSummons: [],
    onlineUserIds: ['u-2'],
    sendSummon: jest.fn(),
    resendSummon: jest.fn()
  })
}));

jest.mock('../../services/api', () => ({
  __esModule: true,
  default: {
    get: jest.fn(),
    post: jest.fn()
  }
}));

import api from '../../services/api';

describe('GlassSelect and Alerts dropdowns', () => {
  let container;
  let root;

  beforeEach(() => {
    api.get.mockImplementation((url) => {
      if (url === '/employees') {
        return Promise.resolve({
          data: {
            employees: [
              { _id: 'emp-1', userId: 'u-2', name: 'Rahul Verma', role: 'Developer', department: 'Engineering' },
              { _id: 'emp-2', userId: 'u-3', name: 'Priya Nair', role: 'Manager', department: 'Operations' }
            ]
          }
        });
      }
      if (url === '/notifications/stats') {
        return Promise.resolve({
          data: { total: 12, deliveredCount: 10, acknowledgedCount: 7, activeOnlineUsers: 4 }
        });
      }
      if (url === '/notifications/audit') {
        return Promise.resolve({ data: { logs: [] } });
      }
      return Promise.resolve({ data: {} });
    });
    api.post.mockResolvedValue({ data: {} });

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
    jest.clearAllMocks();
  });

  test('GlassSelect opens, selects an option, and closes on Escape and outside click', async () => {
    const onChange = jest.fn();
    const options = [
      { value: 'all', label: 'All Priorities' },
      { value: 'critical', label: 'Critical' },
      { value: 'high', label: 'High' }
    ];

    await act(async () => {
      root.render(
        <GlassSelect
          testId="priority-select"
          ariaLabel="Priority"
          value="all"
          onChange={onChange}
          options={options}
        />
      );
    });

    const trigger = container.querySelector('[data-testid="priority-select"]');
    expect(trigger).not.toBeNull();
    expect(trigger.getAttribute('role')).toBe('combobox');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');

    // Open
    await act(async () => {
      trigger.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const listbox = container.querySelector('[role="listbox"]');
    expect(listbox).not.toBeNull();
    expect(listbox.className).toContain('liquid-glass-surface');

    // Select option
    const criticalOption = Array.from(listbox.querySelectorAll('[role="option"]')).find(
      (el) => el.textContent.includes('Critical')
    );
    expect(criticalOption).not.toBeNull();
    await act(async () => {
      criticalOption.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(onChange).toHaveBeenCalledWith('critical');
    expect(container.querySelector('[role="listbox"]')).toBeNull();

    // Re-open and close on Escape
    await act(async () => {
      trigger.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(container.querySelector('[role="listbox"]')).not.toBeNull();
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(container.querySelector('[role="listbox"]')).toBeNull();

    // Re-open and close on outside click
    await act(async () => {
      trigger.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    expect(container.querySelector('[role="listbox"]')).not.toBeNull();
    await act(async () => {
      document.body.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true }));
    });
    expect(container.querySelector('[role="listbox"]')).toBeNull();
  });

  test('SummonManagerPanel uses GlassSelect instead of native select elements', async () => {
    await act(async () => {
      root.render(
        <MemoryRouter>
          <SummonManagerPanel />
        </MemoryRouter>
      );
    });

    expect(container.querySelectorAll('select').length).toBe(0);
    expect(container.querySelector('[data-testid="summon-employee-select"]')).not.toBeNull();
    const priorityTrigger = container.querySelector('[data-testid="summon-priority-select"]');
    expect(priorityTrigger).not.toBeNull();

    await act(async () => {
      priorityTrigger.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    const listbox = container.querySelector('[role="listbox"]');
    expect(listbox).not.toBeNull();
    expect(listbox.textContent).toContain('High Priority');
    expect(listbox.textContent).toContain('Critical (Urgent)');
  });

  test('AdminDispatchPanel uses GlassSelect instead of native select elements', async () => {
    await act(async () => {
      root.render(
        <MemoryRouter>
          <AdminDispatchPanel />
        </MemoryRouter>
      );
    });

    expect(container.querySelectorAll('select').length).toBe(0);
    expect(container.querySelector('[data-testid="dispatch-scope-select"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="dispatch-priority-select"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="dispatch-category-select"]')).not.toBeNull();

    const priorityTrigger = container.querySelector('[data-testid="dispatch-priority-select"]');
    await act(async () => {
      priorityTrigger.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    });
    const listbox = container.querySelector('[role="listbox"]');
    expect(listbox).not.toBeNull();
    expect(listbox.textContent).toContain('Critical (Requires Ack)');
  });
});
