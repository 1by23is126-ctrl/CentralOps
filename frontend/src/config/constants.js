// Demo credentials are strictly disabled in production unless explicitly enabled via build-time env vars.
// Never bundle hardcoded fallback demo credentials into production builds.
const isDevEnvironment = process.env.NODE_ENV !== 'production';
const isExplicitDemoEnabled = process.env.REACT_APP_ENABLE_DEMO_LOGIN === 'true';

const buildEnvDemoCredentials = () => {
  const adminEmail = process.env.REACT_APP_DEMO_ADMIN_EMAIL;
  const adminPassword = process.env.REACT_APP_DEMO_ADMIN_PASSWORD;
  const managerEmail = process.env.REACT_APP_DEMO_MANAGER_EMAIL;
  const managerPassword = process.env.REACT_APP_DEMO_MANAGER_PASSWORD;
  const employeeEmail = process.env.REACT_APP_DEMO_EMPLOYEE_EMAIL;
  const employeePassword = process.env.REACT_APP_DEMO_EMPLOYEE_PASSWORD;
  if (!adminEmail || !adminPassword || !managerEmail || !managerPassword || !employeeEmail || !employeePassword) {
    return null;
  }
  return {
    admin: { email: adminEmail, password: adminPassword },
    manager: { email: managerEmail, password: managerPassword },
    employee: { email: employeeEmail, password: employeePassword }
  };
};

export const DEMO_CREDENTIALS =
  process.env.NODE_ENV !== 'production'
    ? {
        admin: {
          email: process.env.REACT_APP_DEMO_ADMIN_EMAIL || 'arjun.rao@nexoratech.in',
          password: process.env.REACT_APP_DEMO_ADMIN_PASSWORD || 'Nexora@123'
        },
        manager: {
          email: process.env.REACT_APP_DEMO_MANAGER_EMAIL || 'rohan.iyer@nexoratech.in',
          password: process.env.REACT_APP_DEMO_MANAGER_PASSWORD || 'Nexora@123'
        },
        employee: {
          email: process.env.REACT_APP_DEMO_EMPLOYEE_EMAIL || 'ananya.menon@nexoratech.in',
          password: process.env.REACT_APP_DEMO_EMPLOYEE_PASSWORD || 'Nexora@123'
        }
      }
    : isExplicitDemoEnabled
    ? buildEnvDemoCredentials()
    : null;

export const IS_DEMO_QUICK_ACCESS_ENABLED =
  (isDevEnvironment || isExplicitDemoEnabled) && Boolean(DEMO_CREDENTIALS);

// Role constants
export const ROLES = {
  ADMIN: 'admin',
  MANAGER: 'manager',
  EMPLOYEE: 'employee'
};

// Role arrays for route protection
export const ADMIN_ONLY = [ROLES.ADMIN];
export const ADMIN_MANAGER = [ROLES.ADMIN, ROLES.MANAGER];
export const ALL_ROLES = [ROLES.ADMIN, ROLES.MANAGER, ROLES.EMPLOYEE];
