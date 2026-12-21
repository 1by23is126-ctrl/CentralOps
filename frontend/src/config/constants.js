// Demo Quick Access visibility and authentication are strictly controlled by the backend
// via ENABLE_DEMO_QUICK_ACCESS and GET /api/auth/quick-access-config.
// Never store demo usernames, passwords, or tokens in frontend JavaScript.
export const IS_DEMO_QUICK_ACCESS_ENABLED = false;
export const DEMO_CREDENTIALS = null;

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
