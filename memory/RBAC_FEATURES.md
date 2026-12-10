# CentralOPS - Role-Based Access Control (RBAC)

## Admin Role
**Full system control and oversight**

### Capabilities:
- ✅ Manage employees/managers (Create, Read, Update, Delete)
- ✅ Manage departments
- ✅ Access all analytics and dashboards
- ✅ Configure system permissions
- ✅ Manage payroll structure
- ✅ Access audit logs and system settings
- ✅ Create and assign tasks to anyone
- ✅ Schedule and manage interviews
- ✅ Approve/reject all leaves
- ✅ View all compliance records
- ✅ Manage all meetings
- ✅ Send system-wide announcements
- ✅ View security alerts
- ✅ Monitor all employee performance

---

## Manager Role
**Team leadership and project management**

### Capabilities:
- ✅ Manage team tasks (Create, Assign, Update)
- ✅ Assign tasks to team members
- ✅ Approve/reject team member leaves
- ✅ View department analytics
- ✅ Monitor employee performance (team only)
- ✅ Send team announcements
- ✅ Schedule team meetings
- ✅ Conduct interviews (with approval)
- ✅ View team compliance status
- ✅ Access workload analysis
- ✅ Track task completion rates
- ✅ View risk alerts for team

### Restrictions:
- ❌ Cannot manage other departments
- ❌ Cannot access global system settings
- ❌ Cannot manage admin accounts
- ❌ Cannot access full audit logs
- ❌ Cannot configure permissions

---

## Employee Role
**Personal productivity and compliance**

### Capabilities:
- ✅ View personal dashboard
- ✅ View assigned tasks
- ✅ Update task status (own tasks only)
- ✅ View attendance records
- ✅ Apply for leave
- ✅ View salary/payroll information
- ✅ View announcements
- ✅ Edit limited profile details
- ✅ View scheduled meetings
- ✅ Acknowledge compliance policies
- ✅ View personal performance metrics
- ✅ Access task history

### Restrictions:
- ❌ Cannot create tasks
- ❌ Cannot assign tasks to others
- ❌ Cannot view other employees' data
- ❌ Cannot access analytics
- ❌ Cannot manage interviews
- ❌ Cannot approve leaves
- ❌ Cannot send announcements
- ❌ Cannot access audit logs
- ❌ Cannot view system alerts

---

## Implementation Status

### ✅ Implemented:
- Authentication with JWT
- Role-based middleware
- Protected routes
- User role validation
- Dashboard role separation
- Task viewing/updating permissions
- Compliance acknowledgment
- Meeting viewing
- Alert viewing
- Interview viewing (admin/manager only)

### 🔄 Current Limitations:
- Task assignment UI (manager/admin)
- Leave approval system
- Announcement system
- Department management
- Payroll management
- Permission configuration UI

---

## Technical Implementation

### Middleware:
```javascript
authenticate() - Verifies JWT token
authorize(...roles) - Checks role permissions
```

### Route Protection:
- All routes require authentication
- Specific routes require role authorization
- Frontend role-based UI rendering
- Backend API permission validation

---

## Test Credentials

**Admin:**
- Email: admin@centralops.com
- Password: admin123

**Manager:**
- Email: manager@centralops.com
- Password: manager123

**Employee:**
- Email: employee@centralops.com
- Password: employee123
