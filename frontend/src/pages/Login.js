import React, { useState, useCallback, useEffect, useRef } from 'react';
import { useAuth } from '../context/AuthContext';
import { useNavigate } from 'react-router-dom';
import { LockClosedIcon, EnvelopeIcon, EyeIcon, EyeSlashIcon } from '@heroicons/react/24/outline';
import { DEMO_CREDENTIALS } from '../config/constants';
import { useTheme } from '../context/ThemeContext';
import { isReducedMotionActive } from '../lib/motion';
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
  const { login } = useAuth();
  const { isDark, toggleTheme } = useTheme();
  const navigate = useNavigate();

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

  const quickLogin = useCallback((role) => {
    const credentials = DEMO_CREDENTIALS[role];
    if (credentials) {
      setEmail(credentials.email);
      setPassword(credentials.password);
    }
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

            <QuickLoginButtons onQuickLogin={quickLogin} />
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
      <EnvelopeIcon className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-muted group-focus-within:text-[#D8C078] transition-colors pointer-events-none" />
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
      <LockClosedIcon className="absolute left-3.5 top-1/2 -translate-y-1/2 w-4 h-4 text-muted group-focus-within:text-[#D8C078] transition-colors pointer-events-none" />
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
        {showPassword ? <EyeSlashIcon className="w-4 h-4" /> : <EyeIcon className="w-4 h-4" />}
      </button>
    </div>
  </div>
);

const SubmitButton = ({ loading }) => (
  <button
    type="submit"
    disabled={loading}
    className="w-full mt-1.5 py-3.5 px-4 bg-gradient-to-r from-[#D8C078] via-[#C6A43B] to-[#A98728] text-[#05060B] font-bold rounded-[10px] hover:brightness-105 active:scale-[0.985] focus:outline-none transition-all disabled:opacity-50 disabled:cursor-not-allowed shadow-[0_12px_28px_-12px_rgba(198,164,59,0.6)] tracking-[0.14em] uppercase text-[12.5px]"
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

const QuickLoginButtons = ({ onQuickLogin }) => {
  const [activeButton, setActiveButton] = React.useState(null);

  const handleQuickLogin = (role) => {
    setActiveButton(role);
    onQuickLogin(role);
  };

  const getButtonClass = (role) => {
    if (activeButton === role) {
      return 'px-2 py-2.5 text-[11px] font-bold text-[#05060B] bg-gradient-to-r from-[#C6A43B] to-[#A98728] border border-[#D8C078]/50 rounded-[9px] uppercase tracking-[0.07em] transition-all';
    }
    return 'px-2 py-2.5 text-[11px] font-bold text-secondary bg-[color:var(--surface-subtle)] border border-[color:var(--border-color)] rounded-[9px] hover:bg-gradient-to-r hover:from-[#C6A43B] hover:to-[#A98728] hover:text-[#05060B] hover:border-[#D8C078]/50 transition-all uppercase tracking-[0.07em]';
  };

  return (
    <div className="mt-6 pt-5 border-t app-border">
      <p className="text-[10.5px] font-semibold text-muted mb-3 tracking-[0.2em] uppercase text-center">
        Quick Access
      </p>
      <div className="grid grid-cols-3 gap-2.5">
        <button type="button" onClick={() => handleQuickLogin('admin')} className={getButtonClass('admin')}>
          Admin
        </button>
        <button type="button" onClick={() => handleQuickLogin('manager')} className={getButtonClass('manager')}>
          Manager
        </button>
        <button type="button" onClick={() => handleQuickLogin('employee')} className={getButtonClass('employee')}>
          Employee
        </button>
      </div>
    </div>
  );
};

const Footer = () => (
  <p className="text-center text-[10.5px] text-muted mt-5 tracking-[0.18em] uppercase opacity-75">
    © 2026 CentralOPS. All rights reserved.
  </p>
);

export default Login;
