// Demo credentials are strictly disabled in production unless explicitly enabled
export const IS_DEMO_QUICK_ACCESS_ENABLED =
  process.env.NODE_ENV !== 'production' || process.env.REACT_APP_ENABLE_DEMO_LOGIN === 'true';

export const DEMO_CREDENTIALS = IS_DEMO_QUICK_ACCESS_ENABLED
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
  : null;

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
