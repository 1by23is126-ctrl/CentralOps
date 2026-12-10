# CentralOps — Premium Enterprise SaaS PRD

## Original Problem Statement
Modify the existing CentralOps project into a premium enterprise SaaS platform with an elegant modern UI (matte black, gold, grey), strict role separation (Admin, Manager, Employee), and a scalable frontend structure. Preserve existing backend logic.

- **Admin**: Add employees, full system control.
- **Manager**: Create meetings, create teams, assign tasks, assign roles for each employee.
- **Employee**: View personal dashboard, team section, tasks. No access to global employee list.
- **Features**: Enhanced notifications, improved profile, Vercel/Linear design inspiration.

## Architecture
- **Frontend**: React (Create React App) + TailwindCSS, matte black + gold theme
- **Backend**: Node.js + Express, JWT auth, JSON file-based DB (`/app/backend/data/*.json`)
- **Routing**: All backend routes prefixed with `/api`. Frontend uses `REACT_APP_BACKEND_URL`
- **RBAC**: Enforced both frontend (Sidebar filter + route guards) and backend (`authenticate` + `authorize` middleware)

## Test Credentials (also in /app/memory/test_credentials.md)
- Admin: `admin@centralops.com` / `admin123` (userId=1)
- Manager: `manager@centralops.com` / `manager123` (userId=2)
- Employee: `employee@centralops.com` / `employee123` (userId=3)

## Implementation Log

### Feb 2026 — P0 + P1 Frontend Batch (this session)
- **Teams page**: Full-featured — CreateTeamModal with member multi-select + per-member role (member/lead/contributor); TeamDetailModal with progress stats, add/remove member, delete team
- **Tasks page**: Assign Task modal for admin/manager with assignee picker from employees; RBAC filter shows employee only their own tasks; delete-task action for managers
- **Meetings page**: Create Meeting modal with participant picker; `/meetings/my-meetings` endpoint for employees; delete-meeting action for managers
- **Navbar**: Bell dropdown (polls every 30s) with unread badge, mark-as-read, mark-all-read, delete. Profile menu now navigates to `/profile`
- **Alerts page**: Redesigned as Notification Center with tabs (Notifications + AI Alerts)
- **Profile page (new)**: 3 tabs — Personal Details (edit), Security (change password), Activity (audit log history)
- **Sidebar**: Teams menu item visible to all roles (label "My Team" for employee, "Teams" for admin/manager); profile card now links to `/profile`
- **App.js**: Added `/teams` and `/profile` routes
- **Backend notification hooks**: `createTeam`, `addTeamMember`, `createTask`, `createMeeting` now push notifications to affected users
- **profileService.getActivity**: Fixed to filter audit logs by `performedBy` field (was `userId`)
- **Critical fix by testing agent**: Added `DBService.prototype.read/write` compatibility shim in `/app/backend/utils/dbService.js` (services used `read('file.json')` / `write('file.json', data)` while the class only exposed `readFile`/`writeFile`)

### Earlier (previous session)
- Premium matte black + gold UI theme across all pages
- Backend APIs/controllers/services for Teams, Profile, Notifications
- Rate limiter fix; added `uuid` dependency
- RBAC: removed employee access to global employees list

## Testing Status
- **Backend**: 26/26 pytest tests passing (auth, RBAC negatives, full Teams CRUD with member add/remove, Task assign + employee filter, Meeting create with participants, Profile GET/PUT/change-password/activity, Notifications list/unread-count/mark-all-read/delete)
- **Frontend**: All critical flows verified via testing agent on public preview URL (Sidebar RBAC, notification bell, profile page, alerts tabs, all modal triggers)
- **Test suite**: `/app/backend/tests/test_centralops_backend.py`

## Roadmap

### P0 — Done
- [x] Wire Teams.js into routing + sidebar
- [x] CreateTeamModal with member picker
- [x] Team detail modal with member management
- [x] Manager Meeting creation modal
- [x] Manager Task assignment modal
- [x] RBAC: Employees only see own tasks/meetings

### P1 — Done
- [x] Notification bell dropdown in Navbar
- [x] Alerts page as Notification Center with tabs
- [x] Profile page (Details / Security / Activity)
- [x] Backend notification hooks on team/task/meeting creation

### P2 — Backlog
- [ ] Migrate JWT from localStorage → httpOnly cookies (XSS hardening)
- [ ] Split large components (Compliance/Alerts/Dashboard if they grow)
- [ ] Align services to use `readFile`/`writeFile` directly (or keep the compatibility shim)
- [ ] Real-time notifications via websockets (replace 30s polling)
- [ ] Per-team task filtering on Tasks page (currently all or mine)
- [ ] Avatar upload for Profile
- [ ] Email notifications (Resend/SendGrid)

## Key API Endpoints
- Auth: `POST /api/auth/login`, `POST /api/auth/register`
- Teams: `GET|POST /api/teams`, `GET|PUT|DELETE /api/teams/:id`, `POST|DELETE /api/teams/:id/members[/:memberId]`, `GET /api/teams/:id/progress`, `GET /api/teams/my/team`
- Tasks: `GET|POST /api/tasks`, `PUT|DELETE /api/tasks/:id`, `GET /api/tasks/stats`
- Meetings: `GET|POST /api/meetings`, `GET /api/meetings/my-meetings`, `GET /api/meetings/upcoming`, `PUT|DELETE /api/meetings/:id`
- Profile: `GET|PUT /api/profile/me`, `PUT /api/profile/change-password`, `GET /api/profile/activity`
- Notifications: `GET /api/notifications`, `GET /api/notifications/unread-count`, `PUT /api/notifications/:id/read`, `PUT /api/notifications/mark-all-read`, `DELETE /api/notifications/:id`
- Alerts (AI): `GET /api/alerts`, `PUT /api/alerts/:id/acknowledge`
- Employees: `GET|POST /api/employees`, `GET|PUT|DELETE /api/employees/:id`

## Key Data Models (JSON files)
- `users.json` — id, name, email, password (bcrypt), role, isActive
- `employees.json` — id, userId, name, email, department, position, phone, managerId, skills, status, performance
- `teams.json` — id, name, description, managerId, managerName, members: [{userId, role, joinedAt}]
- `tasks.json` — id, title, description, assignedTo (userId), assignedBy, priority, status, deadline, estimatedHours, delayRisk
- `meetings.json` — id, title, date, startTime, endTime, location, organizer, participants[], status
- `notifications.json` — id, userId, type, title, message, category, priority, read, createdAt
- `auditLogs.json` — id, action, performedBy, targetResource, targetId, details, timestamp
