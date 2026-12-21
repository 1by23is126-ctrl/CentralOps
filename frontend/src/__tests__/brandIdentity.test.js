import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';

import authService from '../services/authService';

let mockIsDark = true;
const mockToggleTheme = jest.fn();
const mockLogin = jest.fn();
const mockDemoLogin = jest.fn();

jest.mock('../services/authService', () => ({
  __esModule: true,
  default: {
    getQuickAccessConfig: jest.fn(),
  },
}));

jest.mock('../context/ThemeContext', () => ({
  useTheme: () => ({
    theme: mockIsDark ? 'dark' : 'light',
    isDark: mockIsDark,
    toggleTheme: mockToggleTheme,
  }),
}));

jest.mock('../context/AuthContext', () => ({
  useAuth: () => ({
    user: { id: '1', name: 'Arjun Rao', email: 'arjun.rao@nexoratech.in', role: 'admin' },
    login: mockLogin,
    demoLogin: mockDemoLogin,
    logout: jest.fn(),
  }),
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
            ({ initial, animate, exit, transition, whileHover, whileTap, variants, layoutId, ...props }, ref) =>
              React.createElement(tag, { ...props, ref })
          );
        }
        return cache[tag];
      },
    }
  );
  return {
    __esModule: true,
    motion,
    AnimatePresence: ({ children }) => <>{children}</>,
    MotionConfig: ({ children }) => <>{children}</>,
  };
});

import BrandLogo from '../components/BrandLogo';
import Sidebar from '../components/Sidebar';
import Login from '../pages/Login';

global.IS_REACT_ACT_ENVIRONMENT = true;

describe('CentralOps Brand Identity Integration', () => {
  let container;
  let root;

  beforeEach(() => {
    mockIsDark = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  test('BrandLogo switches assets cleanly between dark and light themes and emblem variant', async () => {
    await act(async () => {
      root.render(<BrandLogo variant="full" testId="brand-full-dark" />);
    });
    const darkImg = container.querySelector('[data-testid="brand-full-dark"]');
    expect(darkImg).not.toBeNull();
    expect(darkImg.getAttribute('src')).toBe('/assets/brand/centralops-logo.png');
    expect(darkImg.getAttribute('alt')).toBe('CentralOps');

    mockIsDark = false;
    await act(async () => {
      root.render(<BrandLogo variant="full" testId="brand-full-light" />);
    });
    const lightImg = container.querySelector('[data-testid="brand-full-light"]');
    expect(lightImg.getAttribute('src')).toBe('/assets/brand/centralops-logo-light.png');

    await act(async () => {
      root.render(<BrandLogo variant="emblem" testId="brand-emblem" />);
    });
    const emblemImg = container.querySelector('[data-testid="brand-emblem"]');
    expect(emblemImg.getAttribute('src')).toBe('/assets/brand/centralops-emblem.png');
  });

  test('Sidebar shows full logo when expanded and emblem variant when collapsed', async () => {
    await act(async () => {
      root.render(
        <MemoryRouter>
          <Sidebar collapsed={false} onToggleCollapse={jest.fn()} onClose={jest.fn()} />
        </MemoryRouter>
      );
    });
    expect(container.querySelector('[data-testid="sidebar-logo-full"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="sidebar-logo-emblem"]')).toBeNull();

    await act(async () => {
      root.render(
        <MemoryRouter>
          <Sidebar collapsed={true} onToggleCollapse={jest.fn()} onClose={jest.fn()} />
        </MemoryRouter>
      );
    });
    expect(container.querySelector('[data-testid="sidebar-logo-emblem"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="sidebar-logo-emblem"]').getAttribute('src')).toBe(
      '/assets/brand/centralops-emblem.png'
    );
  });

  test('Login renders official full CentralOps logo, editorial hero pillars without numerals, and preserves auth controls', async () => {
    authService.getQuickAccessConfig.mockResolvedValue({
      enabled: true,
      roles: ['admin', 'manager', 'employee'],
      accounts: [
        { role: 'admin', label: 'Administrator', name: 'Arjun Rao', email: 'arjun.rao@nexoratech.in', password: 'Nexora@123' },
        { role: 'manager', label: 'Manager', name: 'Rohan Iyer', email: 'rohan.iyer@nexoratech.in', password: 'Nexora@123' },
        { role: 'employee', label: 'Employee', name: 'Ananya Menon', email: 'ananya.menon@nexoratech.in', password: 'Nexora@123' },
      ],
    });
    mockDemoLogin.mockResolvedValue({});
    await act(async () => {
      root.render(
        <MemoryRouter>
          <Login />
        </MemoryRouter>
      );
    });
    const desktopLogo = container.querySelector('[data-testid="login-brand-logo"]');
    const mobileLogo = container.querySelector('[data-testid="login-mobile-brand-logo"]');
    expect(desktopLogo).not.toBeNull();
    expect(mobileLogo).not.toBeNull();
    expect(desktopLogo.getAttribute('src')).toBe('/assets/brand/centralops-logo.png');
    expect(mobileLogo.getAttribute('src')).toBe('/assets/brand/centralops-logo.png');

    expect(container.textContent).toContain('Everything In');
    expect(container.textContent).toContain('sync.');
    expect(container.textContent).toContain('AI Operations Copilot');
    expect(container.textContent).toContain('Enterprise Security');
    expect(container.textContent).toContain('Unified Execution');
    expect(container.textContent).not.toMatch(/\b(i|ii|iii)\./);

    const emailInput = container.querySelector('#login-email');
    const passwordInput = container.querySelector('#login-password');
    const toggleBtn = container.querySelector('button[aria-label="Show password"]');
    const adminQuickBtn = container.querySelector('[data-testid="quick-access-admin"]');
    const managerQuickBtn = container.querySelector('[data-testid="quick-access-manager"]');
    const employeeQuickBtn = container.querySelector('[data-testid="quick-access-employee"]');
    const submitBtn = container.querySelector('button[type="submit"]');

    expect(container.textContent).not.toContain('Administrator Credentials');
    expect(container.textContent).not.toContain('Copy Credentials');
    expect(container.textContent).not.toContain('Arjun Rao');
    expect(container.textContent).not.toContain('Rohan Iyer');
    expect(container.textContent).not.toContain('Ananya Menon');
    expect(adminQuickBtn.textContent).toBe('ADMIN');
    expect(managerQuickBtn.textContent).toBe('MANAGER');
    expect(employeeQuickBtn.textContent).toBe('EMPLOYEE');

    await act(async () => {
      adminQuickBtn.click();
    });
    expect(mockDemoLogin).not.toHaveBeenCalled();
    expect(mockLogin).not.toHaveBeenCalled();
    expect(emailInput.value).toBe('arjun.rao@nexoratech.in');
    expect(passwordInput.value).toBe('Nexora@123');
    expect(adminQuickBtn.getAttribute('aria-checked')).toBe('true');

    await act(async () => {
      managerQuickBtn.click();
    });
    expect(mockDemoLogin).not.toHaveBeenCalled();
    expect(mockLogin).not.toHaveBeenCalled();
    expect(emailInput.value).toBe('rohan.iyer@nexoratech.in');
    expect(passwordInput.value).toBe('Nexora@123');
    expect(managerQuickBtn.getAttribute('aria-checked')).toBe('true');
    expect(adminQuickBtn.getAttribute('aria-checked')).toBe('false');

    await act(async () => {
      employeeQuickBtn.click();
    });
    expect(mockDemoLogin).not.toHaveBeenCalled();
    expect(mockLogin).not.toHaveBeenCalled();
    expect(emailInput.value).toBe('ananya.menon@nexoratech.in');
    expect(passwordInput.value).toBe('Nexora@123');
    expect(passwordInput.getAttribute('type')).toBe('password');

    await act(async () => {
      toggleBtn.click();
    });
    expect(passwordInput.getAttribute('type')).toBe('text');

    mockLogin.mockResolvedValue({});
    await act(async () => {
      submitBtn.click();
    });
    expect(mockLogin).toHaveBeenCalledWith('ananya.menon@nexoratech.in', 'Nexora@123');
  });
});
