import React, { useState, useCallback } from 'react';
import { useAuth } from '../context/AuthContext';
import { useNavigate } from 'react-router-dom';
import { motion } from 'framer-motion';
import { LockClosedIcon, EnvelopeIcon, EyeIcon, EyeSlashIcon } from '@heroicons/react/24/outline';
import { DEMO_CREDENTIALS } from '../config/constants';
import { useTheme } from '../context/ThemeContext';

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
      setError(err.response?.data?.message || 'Login failed. Please try again.');
    } finally {
      setLoading(false);
    }
  }, [email, password, login, navigate, setError, setLoading]);

  const quickLogin = useCallback((role) => {
    const credentials = DEMO_CREDENTIALS[role];
    if (credentials) {
      setEmail(credentials.email);
      setPassword(credentials.password);
    }
  }, [setEmail, setPassword]);

  return (
    <div className="min-h-screen app-bg flex items-center justify-center p-4 relative overflow-hidden corporate-pattern">
      {/* Premium Background Effects */}
      <div className="absolute inset-0 overflow-hidden">
        <div className="absolute top-0 left-1/4 w-96 h-96 bg-[#d4af37] rounded-full mix-blend-multiply filter blur-3xl opacity-5 animate-pulse"></div>
        <div className="absolute bottom-0 right-1/4 w-96 h-96 bg-[#f4e4c1] rounded-full mix-blend-multiply filter blur-3xl opacity-5 animate-pulse" style={{animationDelay: '2s'}}></div>
        <div className="absolute top-1/2 left-1/2 transform -translate-x-1/2 -translate-y-1/2 w-[800px] h-[800px] border border-[#d4af37]/5 rounded-full"></div>
        <div className="absolute top-1/2 left-1/2 transform -translate-x-1/2 -translate-y-1/2 w-[600px] h-[600px] border border-[#d4af37]/5 rounded-full"></div>
      </div>

      <motion.div
        className="w-full max-w-5xl grid lg:grid-cols-2 gap-8 items-center relative z-10"
        initial={{ opacity: 0, y: 24 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: 0.45, ease: [0.22, 1, 0.36, 1] }}
      >
        <motion.div
          className="hidden lg:block rounded-3xl p-10 border app-border glass-panel relative overflow-hidden"
          initial={{ opacity: 0, x: -20 }}
          animate={{ opacity: 1, x: 0 }}
          transition={{ delay: 0.1, duration: 0.5 }}
        >
          <div className="absolute inset-0 bg-gradient-to-br from-[#d4af37]/10 via-transparent to-transparent pointer-events-none" />
          <LoginHeader compact={false} />
          <div className="mt-8 space-y-4">
            <FeaturePoint title="AI Operations Copilot" value="Explainable risk scoring, workload balancing, and grounded daily briefings." />
            <FeaturePoint title="Enterprise Security" value="Role-based controls across Admin, Manager, and Employee workflows." />
            <FeaturePoint title="Unified Execution" value="Coordinate teams, tasks, meetings, and compliance in one workspace." />
          </div>
        </motion.div>

        <button
          type="button"
          onClick={toggleTheme}
          className="absolute -top-14 right-0 px-3 py-1.5 rounded-lg border app-border surface-bg text-secondary text-xs font-semibold hover:text-primary hover:border-[#d4af37]/30"
        >
          {isDark ? 'Light Mode' : 'Dark Mode'}
        </button>
        <div className="max-w-md w-full mx-auto">
          {/* Login Intro */}
          <FormIntro />

          {/* Login Card */}
          <motion.div
            className="rounded-2xl border app-border p-8 relative overflow-hidden glow-gold premium-card backdrop-blur-md glass-panel"
            whileHover={{ y: -3, scale: 1.005 }}
            transition={{ duration: 0.25, ease: [0.22, 1, 0.36, 1] }}
          >
            <div className="absolute top-0 left-0 right-0 h-[1px] bg-gradient-to-r from-transparent via-[#d4af37] to-transparent"></div>
            
            {error && <ErrorMessage message={error} />}

            <form onSubmit={handleSubmit} className="space-y-6">
              <EmailInput value={email} onChange={setEmail} />
              <PasswordInput 
                value={password} 
                onChange={setPassword}
                showPassword={showPassword}
                onTogglePassword={() => setShowPassword(!showPassword)}
              />
              <SubmitButton loading={loading} />
            </form>

            <QuickLoginButtons onQuickLogin={quickLogin} />
            
            <div className="absolute bottom-0 left-0 right-0 h-[1px] bg-gradient-to-r from-transparent via-[#d4af37] to-transparent"></div>
          </motion.div>

          <Footer />
        </div>
      </motion.div>
    </div>
  );
};

// Extracted sub-components for better code organization
const LoginHeader = ({ compact = true }) => (
  <div className={`text-center ${compact ? 'mb-10' : 'mb-4 text-left'}`}>
    <div className="inline-flex items-center justify-center w-20 h-20 bg-gradient-to-br from-[#d4af37] via-[#f4e4c1] to-[#d4af37] rounded-2xl mb-6 shadow-2xl glow-gold-strong relative group">
      <span className="text-black font-bold text-3xl tracking-tight group-hover:scale-105 transition-transform">CO</span>
      <div className="absolute inset-0 rounded-2xl bg-gradient-to-br from-transparent via-white/20 to-transparent"></div>
    </div>
    <h1 className={`${compact ? 'text-4xl' : 'text-5xl'} font-semibold gold-text mb-2 tracking-[0.12em]`}>
      CentralOPS
    </h1>
    <p className="text-secondary text-sm tracking-[0.35em] uppercase">Enterprise Operations Command</p>
    <div className="mt-6 w-24 h-[1px] bg-gradient-to-r from-transparent via-[#d4af37] to-transparent mx-auto"></div>
  </div>
);

const FormIntro = () => (
  <div className="text-center mb-8">
    <div className="lg:hidden inline-flex items-center gap-2 mb-4">
      <div className="w-9 h-9 rounded-lg bg-gradient-to-br from-[#d4af37] via-[#f4e4c1] to-[#d4af37] flex items-center justify-center">
        <span className="text-black text-xs font-bold">CO</span>
      </div>
      <p className="text-sm tracking-[0.2em] text-primary font-semibold">CentralOPS</p>
    </div>
    <h2 className="text-3xl font-semibold text-primary tracking-wide">Sign In</h2>
    <p className="text-sm text-secondary mt-2">Secure access to the CentralOPS operations workspace.</p>
  </div>
);

const FeaturePoint = ({ title, value }) => (
  <div className="p-4 rounded-xl muted-bg border app-border">
    <p className="text-sm font-semibold text-primary">{title}</p>
    <p className="text-sm text-secondary mt-1">{value}</p>
  </div>
);

const ErrorMessage = ({ message }) => (
  <div className="mb-6 p-4 bg-red-500/10 border border-red-500/20 rounded-lg relative overflow-hidden">
    <div className="absolute top-0 left-0 right-0 h-[1px] bg-red-500"></div>
    <p className="text-sm text-red-400" role="alert" aria-live="polite">{message}</p>
  </div>
);

const EmailInput = ({ value, onChange }) => (
  <div>
    <label className="block text-sm font-semibold text-secondary mb-2 tracking-wide">
      Email Address
    </label>
    <div className="relative group">
      <EnvelopeIcon className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-muted group-focus-within:text-[#d4af37] transition-colors" />
      <input
        type="email"
        className="w-full pl-12 pr-4 py-3.5 bg-[color:var(--input-bg)] border app-border rounded-xl text-primary placeholder:text-muted focus:outline-none focus:border-[#d4af37]/50 transition-all"
        placeholder="Enter your email"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        required
      />
      <div className="absolute inset-0 rounded-xl bg-gradient-to-r from-[#d4af37]/0 via-[#d4af37]/5 to-[#d4af37]/0 opacity-0 group-focus-within:opacity-100 transition-opacity pointer-events-none"></div>
    </div>
  </div>
);

const PasswordInput = ({ value, onChange, showPassword, onTogglePassword }) => (
  <div>
    <label className="block text-sm font-semibold text-secondary mb-2 tracking-wide">
      Password
    </label>
    <div className="relative group">
      <LockClosedIcon className="absolute left-4 top-1/2 -translate-y-1/2 w-5 h-5 text-muted group-focus-within:text-[#d4af37] transition-colors" />
      <input
        type={showPassword ? 'text' : 'password'}
        className="w-full pl-12 pr-12 py-3.5 bg-[color:var(--input-bg)] border app-border rounded-xl text-primary placeholder:text-muted focus:outline-none focus:border-[#d4af37]/50 transition-all"
        placeholder="Enter your password"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        required
      />
      <button
        type="button"
        onClick={onTogglePassword}
        className="absolute right-4 top-1/2 -translate-y-1/2 text-muted hover:text-[#d4af37] transition-colors"
      >
        {showPassword ? <EyeSlashIcon className="w-5 h-5" /> : <EyeIcon className="w-5 h-5" />}
      </button>
      <div className="absolute inset-0 rounded-xl bg-gradient-to-r from-[#d4af37]/0 via-[#d4af37]/5 to-[#d4af37]/0 opacity-0 group-focus-within:opacity-100 transition-opacity pointer-events-none"></div>
    </div>
  </div>
);

const SubmitButton = ({ loading }) => (
  <button
    type="submit"
    disabled={loading}
    className="w-full py-3.5 bg-gradient-to-r from-[#d4af37] to-[#b8962e] text-black font-bold rounded-xl hover:from-[#f4e4c1] hover:to-[#d4af37] focus:outline-none transition-all disabled:opacity-50 disabled:cursor-not-allowed shadow-lg glow-gold tracking-wide uppercase text-sm"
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
      return "px-3 py-3 text-xs font-bold text-black bg-gradient-to-r from-[#d4af37] to-[#b8962e] border border-[#d4af37]/30 rounded-lg shadow-lg glow-gold uppercase tracking-wide transform scale-105";
    }
    return "px-3 py-3 text-xs font-bold text-secondary bg-gradient-to-r from-[color:var(--bg-muted)] to-[color:var(--bg-surface)] border border-[color:var(--border-color)] rounded-lg hover:from-[#d4af37] hover:to-[#b8962e] hover:text-black hover:border-[#d4af37]/30 transition-all shadow-md uppercase tracking-wide";
  };

  return (
    <div className="mt-8 pt-6 border-t app-border">
      <p className="text-sm font-semibold text-secondary mb-4 tracking-wide uppercase text-center">Quick Access</p>
      <div className="grid grid-cols-3 gap-3">
        <button
          type="button"
          onClick={() => handleQuickLogin('admin')}
          className={getButtonClass('admin')}
        >
          Admin
        </button>
        <button
          type="button"
          onClick={() => handleQuickLogin('manager')}
          className={getButtonClass('manager')}
        >
          Manager
        </button>
        <button
          type="button"
          onClick={() => handleQuickLogin('employee')}
          className={getButtonClass('employee')}
        >
          Employee
        </button>
      </div>
    </div>
  );
};

const Footer = () => (
  <p className="text-center text-sm text-muted mt-8 tracking-widest uppercase">
    © 2026 CentralOPS. All rights reserved.
  </p>
);

export default Login;
