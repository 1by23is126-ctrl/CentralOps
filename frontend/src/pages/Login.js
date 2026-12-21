import React, { useState, useCallback, useEffect, useRef } from 'react';
import { motion } from 'framer-motion';
import { useAuth } from '../context/AuthContext';
import { useNavigate } from 'react-router-dom';
import { Lock, Mail, Eye, EyeOff, Shield, Briefcase, User, Copy, Check } from 'lucide-react';
import authService from '../services/authService';
import { useTheme } from '../context/ThemeContext';
import { isReducedMotionActive, MOTION_SPRING } from '../lib/motion';
import BrandLogo from '../components/BrandLogo';

const PUBLIC_BASE = process.env.PUBLIC_URL || '';

const HERO_PILLARS = [
  {
    title: 'AI Operations Copilot',
    description: 'Explainable risk scoring, workload balancing and grounded daily briefings.',
  },
  {
    title: 'Enterprise Security',
    description: 'Role-based controls across Admin, Manager and Employee workflows.',
  },
  {
    title: 'Unified Execution',
    description: 'Coordinate teams, tasks, meetings and compliance in one workspace.',
  },
];

const Login = () => {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [quickAccessEnabled, setQuickAccessEnabled] = useState(false);
  const [quickAccessAccounts, setQuickAccessAccounts] = useState([]);
  const { login, demoLogin } = useAuth();
  const { isDark, toggleTheme } = useTheme();
  const navigate = useNavigate();

  useEffect(() => {
    let active = true;
    Promise.resolve(
      typeof authService.getQuickAccessConfig === 'function'
        ? authService.getQuickAccessConfig()
        : { enabled: false, accounts: [] }
    )
      .then((cfg) => {
        if (active) {
          setQuickAccessEnabled(Boolean(cfg?.enabled));
          setQuickAccessAccounts(Array.isArray(cfg?.accounts) ? cfg.accounts : []);
        }
      })
      .catch(() => {
        if (active) {
          setQuickAccessEnabled(false);
          setQuickAccessAccounts([]);
        }
      });
    return () => {
      active = false;
    };
  }, []);

  const handleSubmit = useCallback(async (e) => {
    e.preventDefault();
    setError('');
    setLoading(true);

    try {
      await login(email, password);
      navigate('/dashboard');
    } catch (err) {
      if (err.code === 'ECONNABORTED') {
        setError('Authentication server timed out while waking up. Please try again in a few seconds.');
      } else if (!err.response) {
        setError('Unable to reach the authentication server. Check that the backend is online and allows this origin.');
      } else if (err.response.status >= 502) {
        setError(`Authentication server is temporarily unavailable (${err.response.status}). Please retry shortly.`);
      } else {
        setError(err.response?.data?.message || 'Login failed. Please try again.');
      }
    } finally {
      setLoading(false);
    }
  }, [email, password, login, navigate]);

  const quickLogin = useCallback(async (role) => {
    setError('');
    setLoading(true);
    try {
      await demoLogin(role);
      navigate('/dashboard');
    } catch (err) {
      setError(err.response?.data?.message || 'Demo Quick Access is currently unavailable.');
    } finally {
      setLoading(false);
    }
  }, [demoLogin, navigate]);

  const fillCredentials = useCallback((acc) => {
    if (acc?.email) setEmail(acc.email);
    if (acc?.password) setPassword(acc.password);
  }, []);

  return (
    <div className="min-h-screen login-page-bg flex items-center justify-center p-4 sm:p-6 pt-16 lg:p-6 relative overflow-x-hidden">
      <button
        type="button"
        onClick={toggleTheme}
        className="absolute top-4 right-4 sm:top-6 sm:right-6 z-20 px-3 py-1.5 rounded-lg border app-border surface-bg text-secondary text-xs font-semibold hover:text-primary hover:border-[#d4af37]/40 transition-colors"
      >
        {isDark ? 'Light Mode' : 'Dark Mode'}
      </button>

      <div className="w-full max-w-[1320px] grid lg:grid-cols-[minmax(0,1.4fr)_minmax(0,0.8fr)] gap-8 xl:gap-10 items-center relative z-10">
        <HeroPlate isDark={isDark} />

        <div className="login-auth-col max-w-[410px] w-full mx-auto">
          <FormIntro />

          <div className="login-form-card p-7 sm:p-8">
            {error && <ErrorMessage message={error} />}

            <form onSubmit={handleSubmit} className="space-y-4">
              <EmailInput value={email} onChange={setEmail} />
              <PasswordInput
                value={password}
                onChange={setPassword}
                showPassword={showPassword}
                onTogglePassword={() => setShowPassword((prev) => !prev)}
              />
              <SubmitButton loading={loading} />
            </form>

            <QuickLoginButtons
            enabled={quickAccessEnabled}
            accounts={quickAccessAccounts}
            onSelectAccount={fillCredentials}
            onQuickLogin={quickLogin}
          />
          </div>

          <Footer />
        </div>
      </div>
    </div>
  );
};

const HeroPlate = ({ isDark }) => {
  const stageRef = useRef(null);
  const parallaxRef = useRef(null);
  const logoRef = useRef(null);

  useEffect(() => {
    if (isReducedMotionActive()) return undefined;

    let pointerX = 0;
    let smoothX = 0;
    let rafId = null;

    const handlePointerMove = (e) => {
      if (!window.innerWidth) return;
      pointerX = (e.clientX / window.innerWidth - 0.5) * 2;
    };

    const tick = () => {
      smoothX += (pointerX - smoothX) * 0.05;
      if (parallaxRef.current) {
        parallaxRef.current.style.transform = `translate3d(${(smoothX * 5).toFixed(2)}px, 0, 0)`;
      }
      if (stageRef.current) {
        stageRef.current.style.setProperty('--wx', `${(50 + smoothX * 16).toFixed(2)}%`);
      }
      if (logoRef.current) {
        logoRef.current.style.setProperty('--gp', `${(50 + smoothX * 42).toFixed(1)}%`);
      }
      rafId = requestAnimationFrame(tick);
    };

    window.addEventListener('pointermove', handlePointerMove, { passive: true });
    rafId = requestAnimationFrame(tick);

    return () => {
      window.removeEventListener('pointermove', handlePointerMove);
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, []);

  const logoMaskAsset = isDark
    ? `${PUBLIC_BASE}/assets/brand/centralops-logo.png`
    : `${PUBLIC_BASE}/assets/brand/centralops-logo-light.png`;

  return (
    <section className="hidden lg:block login-hero-plate" aria-label="CentralOps Overview">
      <div className="login-hero-stage" ref={stageRef}>
        <div className="login-hero-scene">
          <div className="login-hero-wash" aria-hidden="true" />

          <div className="login-hero-streak" aria-hidden="true">
            <i className="s3" />
            <i className="s2" />
            <i className="s1" />
          </div>

          <div className="login-hero-vig" aria-hidden="true" />

          <div className="login-hero-meta top-[26px] left-[34px]">
            <b>CentralOps</b> &nbsp;·&nbsp; Est. 2026
          </div>
          <div className="login-hero-meta top-[26px] right-[34px] text-right">
            Operations Command
          </div>

          <div className="login-hero-lpos">
            <div className="login-hero-lpar" ref={parallaxRef}>
              <div
                className="login-hero-logo"
                ref={logoRef}
                style={{ '--brand-logo-url': `url("${logoMaskAsset}")` }}
              >
                <BrandLogo
                  variant="full"
                  size="xl"
                  className="!h-full !w-full"
                  testId="login-brand-logo"
                />
                <div className="login-hero-sw" aria-hidden="true" />
                <div className="login-hero-gl" aria-hidden="true" />
              </div>
            </div>
          </div>

          <div className="login-hero-band">
            <div className="login-hero-big">
              <span className="login-hero-b1">Everything In</span>
              <span className="login-hero-b2">sync.</span>
            </div>
            <div className="login-hero-subrow">
              <span>Enterprise Operations Command</span>
              <i aria-hidden="true" />
              <span>01 / 03</span>
            </div>
          </div>

          <div className="login-hero-grain" aria-hidden="true" />
        </div>

        <div className="login-hero-slit" aria-hidden="true" />
      </div>

      <div className="login-hero-info">
        {HERO_PILLARS.map((pillar) => (
          <div key={pillar.title} className="login-hero-pillar">
            <h2 className="login-hero-pillar-title">{pillar.title}</h2>
            <p className="text-[11.5px] leading-[1.5] text-muted">{pillar.description}</p>
          </div>
        ))}
      </div>
    </section>
  );
};

const FormIntro = () => (
  <div className="text-center mb-6">
    <div className="lg:hidden flex justify-center mb-4">
      <BrandLogo
        variant="full"
        size="lg"
        className="h-20"
        testId="login-mobile-brand-logo"
      />
    </div>
    <h1 className="login-auth-title text-primary">Sign In</h1>
    <p className="text-[13px] text-muted mt-2">Secure access to the CentralOPS operations workspace.</p>
  </div>
);

const ErrorMessage = ({ message }) => (
  <div className="mb-5 p-3.5 bg-red-500/10 border border-red-500/20 rounded-lg relative overflow-hidden">
    <div className="absolute top-0 left-0 right-0 h-[1px] bg-red-500" />
    <p className="text-xs text-red-400" role="alert" aria-live="polite">{message}</p>
  </div>
);

const EmailInput = ({ value, onChange }) => (
  <div>
    <label
      htmlFor="login-email"
      className="block text-[11px] font-semibold text-secondary mb-2 tracking-[0.12em] uppercase"
    >
      Email Address
    </label>
    <div className="relative group">
      <Mail className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-muted group-focus-within:text-[#D8C078] transition-colors pointer-events-none" strokeWidth={1.75} />
      <input
        id="login-email"
        type="email"
        className="w-full pl-11 pr-4 py-3 rounded-[10px] text-[13.5px] login-form-input transition-all"
        placeholder="Enter your email"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        required
      />
    </div>
  </div>
);

const PasswordInput = ({ value, onChange, showPassword, onTogglePassword }) => (
  <div>
    <label
      htmlFor="login-password"
      className="block text-[11px] font-semibold text-secondary mb-2 tracking-[0.12em] uppercase"
    >
      Password
    </label>
    <div className="relative group">
      <Lock className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-muted group-focus-within:text-[#D8C078] transition-colors pointer-events-none" strokeWidth={1.75} />
      <input
        id="login-password"
        type={showPassword ? 'text' : 'password'}
        className="w-full pl-11 pr-11 py-3 rounded-[10px] text-[13.5px] login-form-input transition-all"
        placeholder="Enter your password"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        required
      />
      <button
        type="button"
        onClick={onTogglePassword}
        aria-label={showPassword ? 'Hide password' : 'Show password'}
        className="absolute right-3 top-1/2 -translate-y-1/2 text-muted hover:text-[#D8C078] transition-colors p-1"
      >
        {showPassword ? <EyeOff className="w-4 h-4" strokeWidth={1.75} /> : <Eye className="w-4 h-4" strokeWidth={1.75} />}
      </button>
    </div>
  </div>
);

const SubmitButton = ({ loading }) => (
  <button
    type="submit"
    disabled={loading}
    className="w-full mt-1.5 py-3.5 px-4 ops-btn-primary rounded-full focus:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--gold)] tracking-[0.14em] uppercase text-[12.5px]"
  >
    {loading ? (
      <span className="flex items-center justify-center gap-2">
        <div className="loading-spinner" />
        Signing in...
      </span>
    ) : (
      'Sign In'
    )}
  </button>
);

const QUICK_ACCESS_ROLES = [
  { id: 'admin', label: 'Admin', fullLabel: 'Administrator', icon: Shield },
  { id: 'manager', label: 'Manager', fullLabel: 'Manager', icon: Briefcase },
  { id: 'employee', label: 'Employee', fullLabel: 'Employee', icon: User }
];

const QuickLoginButtons = ({ enabled, accounts = [], onSelectAccount, onQuickLogin }) => {
  const [activeButton, setActiveButton] = React.useState('admin');
  const [copiedKey, setCopiedKey] = React.useState('');
  if (!enabled) return null;

  const selectedAccount = accounts.find((a) => a.role === activeButton) || accounts[0] || null;

  const handleSelectRole = (roleId) => {
    setActiveButton(roleId);
    const acc = accounts.find((a) => a.role === roleId);
    if (acc && onSelectAccount) {
      onSelectAccount(acc);
    }
    if (onQuickLogin) {
      onQuickLogin(roleId);
    }
  };

  const handleKeyDown = (e, idx) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      e.preventDefault();
      const next = QUICK_ACCESS_ROLES[(idx + 1) % QUICK_ACCESS_ROLES.length];
      handleSelectRole(next.id);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      e.preventDefault();
      const prev = QUICK_ACCESS_ROLES[(idx - 1 + QUICK_ACCESS_ROLES.length) % QUICK_ACCESS_ROLES.length];
      handleSelectRole(prev.id);
    }
  };

  const copyText = async (key, text) => {
    if (!text) return;
    try {
      if (navigator?.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
      }
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? '' : prev)), 1500);
    } catch {
      // ignore clipboard errors
    }
  };

  return (
    <div className="mt-6 pt-5 border-t app-border space-y-3">
      <p className="text-[10.5px] font-semibold text-muted tracking-[0.2em] uppercase text-center">
        Quick Access
      </p>
      <div
        role="radiogroup"
        aria-label="Quick Access Role Selector"
        data-testid="quick-access-lens-switch"
        className="relative grid grid-cols-3 p-1 liquid-glass-lens-track"
      >
        {QUICK_ACCESS_ROLES.map((role, idx) => {
          const isActive = activeButton === role.id;
          const Icon = role.icon;
          return (
            <button
              key={role.id}
              type="button"
              role="radio"
              aria-checked={isActive}
              data-testid={`quick-access-${role.id}`}
              onClick={() => handleSelectRole(role.id)}
              onKeyDown={(e) => handleKeyDown(e, idx)}
              className={`relative z-10 flex items-center justify-center gap-1.5 py-2.5 px-2 rounded-full text-[11px] font-semibold uppercase tracking-[0.08em] transition-colors duration-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-[color:var(--gold)] ${
                isActive ? 'text-primary' : 'text-secondary hover:text-primary'
              }`}
            >
              {isActive && (
                <motion.div
                  layoutId="quick-access-optical-lens"
                  transition={MOTION_SPRING.snappy}
                  className="absolute inset-0 liquid-glass-lens-thumb -z-10 overflow-hidden"
                  aria-hidden="true"
                >
                  <span className="pointer-events-none absolute inset-x-2 top-[2px] h-[42%] rounded-full bg-gradient-to-b from-white/30 to-transparent opacity-80" />
                  <span className="pointer-events-none absolute inset-0 bg-[radial-gradient(circle_at_50%_15%,rgba(212,175,55,0.22),transparent_70%)]" />
                </motion.div>
              )}
              <Icon
                strokeWidth={isActive ? 2 : 1.65}
                className={`w-3.5 h-3.5 flex-shrink-0 transition-transform duration-200 ${
                  isActive ? 'scale-105 text-[color:var(--gold-champagne)]' : 'text-muted'
                }`}
              />
              <span>{role.label}</span>
            </button>
          );
        })}
      </div>

      {selectedAccount && (selectedAccount.email || selectedAccount.password) && (
        <div className="p-3 rounded-xl surface-bg border app-border space-y-1.5 text-[11px]">
          <div className="flex items-center justify-between gap-2 pb-1 border-b app-border">
            <span className="font-semibold text-primary">
              {selectedAccount.label || selectedAccount.role} Credentials
            </span>
            <button
              type="button"
              onClick={() =>
                copyText(
                  `all-${selectedAccount.role}`,
                  `Email: ${selectedAccount.email}\nPassword: ${selectedAccount.password}`
                )
              }
              className="px-2 py-0.5 rounded border app-border text-[10px] text-secondary hover:text-primary flex items-center gap-1"
            >
              {copiedKey === `all-${selectedAccount.role}` ? (
                <Check className="w-2.5 h-2.5 text-emerald-400" />
              ) : (
                <Copy className="w-2.5 h-2.5" />
              )}
              <span>Copy Credentials</span>
            </button>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-secondary truncate">
              <span className="text-muted">Email: </span>
              <code className="text-primary font-mono">{selectedAccount.email}</code>
            </span>
            <button
              type="button"
              aria-label={`Copy ${selectedAccount.label || selectedAccount.role} email`}
              onClick={() => copyText(`email-${selectedAccount.role}`, selectedAccount.email)}
              className="px-1.5 py-0.5 rounded border app-border text-[10px] text-secondary hover:text-primary flex items-center gap-1 flex-shrink-0"
            >
              {copiedKey === `email-${selectedAccount.role}` ? (
                <Check className="w-2.5 h-2.5 text-emerald-400" />
              ) : (
                <Copy className="w-2.5 h-2.5" />
              )}
              <span>Copy</span>
            </button>
          </div>
          <div className="flex items-center justify-between gap-2">
            <span className="text-secondary truncate">
              <span className="text-muted">Password: </span>
              <code className="text-primary font-mono">{selectedAccount.password}</code>
            </span>
            <button
              type="button"
              aria-label={`Copy ${selectedAccount.label || selectedAccount.role} password`}
              onClick={() => copyText(`pwd-${selectedAccount.role}`, selectedAccount.password)}
              className="px-1.5 py-0.5 rounded border app-border text-[10px] text-secondary hover:text-primary flex items-center gap-1 flex-shrink-0"
            >
              {copiedKey === `pwd-${selectedAccount.role}` ? (
                <Check className="w-2.5 h-2.5 text-emerald-400" />
              ) : (
                <Copy className="w-2.5 h-2.5" />
              )}
              <span>Copy</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

const Footer = () => (
  <p className="text-center text-[10.5px] text-muted mt-5 tracking-[0.18em] uppercase opacity-75">
    © 2026 CentralOPS. All rights reserved.
  </p>
);

export default Login;
