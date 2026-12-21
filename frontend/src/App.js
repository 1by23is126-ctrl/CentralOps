import React, { Suspense, lazy } from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate } from 'react-router-dom';
import { MotionConfig } from 'framer-motion';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ThemeProvider } from './context/ThemeContext';
import { NotificationProvider } from './context/NotificationContext';
import { AIAssistantProvider } from './context/AIAssistantContext';
import { ADMIN_ONLY, ADMIN_MANAGER } from './config/constants';
import Layout from './components/Layout';
import BrandLogo from './components/BrandLogo';

// Pages (Login eager for instant first paint; authenticated routes code-split)
import Login from './pages/Login';
const Dashboard = lazy(() => import('./pages/Dashboard'));
const Employees = lazy(() => import('./pages/Employees'));
const Tasks = lazy(() => import('./pages/Tasks'));
const Meetings = lazy(() => import('./pages/Meetings'));
const Interviews = lazy(() => import('./pages/Interviews'));
const Compliance = lazy(() => import('./pages/Compliance'));
const Alerts = lazy(() => import('./pages/Alerts'));
const AuditLogs = lazy(() => import('./pages/AuditLogs'));
const Teams = lazy(() => import('./pages/Teams'));
const Profile = lazy(() => import('./pages/Profile'));
const Settings = lazy(() => import('./pages/Settings'));
const AIHub = lazy(() => import('./pages/AIHub'));
const PriorityQueue = lazy(() => import('./pages/PriorityQueue'));
const Analytics = lazy(() => import('./pages/Analytics'));

const RouteSuspenseFallback = () => (
  <div className="flex items-center justify-center min-h-[40vh]">
    <div className="loading-spinner w-7 h-7" />
  </div>
);

// Protected Route Component
const ProtectedRoute = ({ children, allowedRoles }) => {
  const { isAuthenticated, user, loading } = useAuth();

  if (loading) {
    return (
      <div className="flex items-center justify-center h-screen app-bg">
        <div className="flex flex-col items-center gap-4">
          <BrandLogo variant="emblem" size="lg" />
          <div className="loading-spinner w-8 h-8" />
          <p className="text-sm text-secondary">Loading...</p>
        </div>
      </div>
    );
  }

  if (!isAuthenticated) {
    return <Navigate to="/login" replace />;
  }

  if (allowedRoles && !allowedRoles.includes(user?.role)) {
    return <Navigate to="/dashboard" replace />;
  }

  return children;
};

function AppRoutes() {
  const { isAuthenticated } = useAuth();

  return (
    <Suspense fallback={<RouteSuspenseFallback />}>
      <Routes>
      <Route 
        path="/login" 
        element={isAuthenticated ? <Navigate to="/dashboard" replace /> : <Login />} 
      />
      
      <Route path="/" element={<ProtectedRoute><Layout /></ProtectedRoute>}>
        <Route index element={<Navigate to="/dashboard" replace />} />
        <Route path="dashboard" element={<Dashboard />} />
        <Route path="ai-assistant" element={<AIHub />} />
        <Route path="priority-queue" element={<PriorityQueue />} />
        <Route path="analytics" element={<Analytics />} />
        <Route path="employees" element={<Employees />} />
        <Route path="teams" element={<Teams />} />
        <Route path="profile" element={<Profile />} />
        <Route path="settings" element={<Settings />} />
        <Route path="tasks" element={<Tasks />} />
        <Route path="meetings" element={<Meetings />} />
        <Route 
          path="interviews" 
          element={
            <ProtectedRoute allowedRoles={ADMIN_MANAGER}>
              <Interviews />
            </ProtectedRoute>
          } 
        />
        <Route path="compliance" element={<Compliance />} />
        <Route path="alerts" element={<Alerts />} />
        <Route 
          path="audit-logs" 
          element={
            <ProtectedRoute allowedRoles={ADMIN_ONLY}>
              <AuditLogs />
            </ProtectedRoute>
          } 
        />
      </Route>

      <Route path="*" element={<Navigate to="/dashboard" replace />} />
      </Routes>
    </Suspense>
  );
}

function App() {
  return (
    <MotionConfig reducedMotion="user">
      <Router future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <ThemeProvider>
          <AuthProvider>
            <NotificationProvider>
              <AIAssistantProvider>
                <AppRoutes />
              </AIAssistantProvider>
            </NotificationProvider>
          </AuthProvider>
        </ThemeProvider>
      </Router>
    </MotionConfig>
  );
}

export default App;
