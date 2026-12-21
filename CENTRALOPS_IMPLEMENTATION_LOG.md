# CENTRALOPS — IMPLEMENTATION LOG

**Project:** CentralOps Enterprise Operations Platform  
**Scope:** Complete Functionality, Engineering & Performance Overhaul (Phases 1–3)

---

## 1. Security & Authentication Hardening
- **`frontend/src/config/constants.js` & `frontend/src/pages/Login.js`**
  - Gated `DEMO_CREDENTIALS` and `QuickLoginButtons` behind `IS_DEMO_QUICK_ACCESS_ENABLED` (`process.env.NODE_ENV !== 'production' || process.env.REACT_APP_ENABLE_DEMO_LOGIN === 'true'`) so demo credentials and one-click login buttons are disabled in production builds unless explicitly enabled.
- **`backend/controllers/authController.js` & `backend/middlewares/auth.js`**
  - Added `httpOnly`, `SameSite` `co_access_token` and `co_refresh_token` cookies on login, refresh, logout, and logout-all while preserving `Authorization: Bearer` header compatibility for API/socket clients.
- **`frontend/src/services/api.js` & `frontend/src/services/authService.js`**
  - Enabled `withCredentials: true` on the Axios client, removed `refreshToken` persistence from `localStorage`, cleaned up unused `refreshToken` references in `logout()`, and added HTML SPA-fallback detection on `/api/*` responses.

## 2. Database & Backend Reliability
- **`backend/utils/dbService.js`**
  - Migrated persistence from flat JSON files to built-in `node:sqlite` (`DatabaseSync`) with `WAL` journal mode, `PRAGMA foreign_keys = ON`, `PRAGMA busy_timeout = 5000`, `BEGIN IMMEDIATE` transactions, indexed `records(collection, id)`, one-time auto-migration from `backend/data/*.json`, JSON snapshot sync for legacy compatibility, `_checkSimulatedWriteFailure` fault-injection support, `ping()`, and `close()`.
  - Isolated temp test databases into `os.tmpdir()` when `CENTRALOPS_DATA_DIR` points to a temp directory to avoid Windows `EPERM` errors on directory cleanup.
- **`backend/services/automation/automationStore.js` & `backend/seedDatabase.js`**
  - Unified `automationStore._atomicWriteCollection` onto `dbService._writeFileRaw` so automation rules, runs, and outbox share the same SQLite WAL transaction boundary.
  - Updated `seedDatabase.js` to sync seeded collections into `dbService` when seeding the active `dataDir`.
- **`backend/db/schema.sql`**
  - Added target PostgreSQL relational schema for multi-node deployments.
- **`backend/scripts/backupRestoreDb.js`**
  - Added SQLite WAL checkpoint backup (`PRAGMA wal_checkpoint(TRUNCATE)`) and restore CLI utility.
- **`backend/server.js`**
  - Updated `/api/health` to verify `dbService.ping()` (`database: 'sqlite-wal'`) and added `/api/ready` checking both SQLite connectivity and `automationScheduler.isStarted`.

## 3. AI Provider, Schema Sanitization & Planner Routing
- **`backend/services/ai/aiProvider.js` & `backend/services/ai/tools/automationTools.js`**
  - Updated default Gemini model from `gemini-3.5-flash-lite` to `gemini-2.5-flash`.
  - Fixed `sanitizeGeminiSchema()` so `array` schemas always define `items`, empty `object` schemas include `{ note: { type: 'string' } }`, parameterless tools omit `parameters`, and `create_automation_rule.actions` has an explicit item schema.
- **`backend/services/ai/operatorPlanner.js` & `backend/services/ai/tools/workforceTaskExtendedTools.js`**
  - Fixed pronoun resolution (`"she"` / `"he"` in `search_tasks`), prevented `schedule_meeting` clarification from treating `"Confirm"` as a meeting title, routed `"escalate the overdue tasks"` to `escalate_delayed_tasks`, and routed `"Compare <dept> workload"` (excluding `"Compare the workload..."`) and `"overloaded"` queries to `compare_workloads_and_capacity`.

## 4. Frontend Performance, UI & Layout Fixes
- **`frontend/src/App.js`**
  - Converted all 14 authenticated route pages (`Dashboard`, `Employees`, `Tasks`, `Meetings`, `Interviews`, `Compliance`, `Alerts`, `AuditLogs`, `Teams`, `Profile`, `Settings`, `AIHub`, `PriorityQueue`, `Analytics`) to `React.lazy()` + `<Suspense>` with `Login` kept eager for first paint.
- **`frontend/src/components/Layout.js`**
  - Added `pb-24` bottom clearance on non-AIHub `<main>` containers so the fixed `Ask CentralOps AI` FAB does not overlap bottom-right page actions.
- **`frontend/src/pages/Dashboard.js`**
  - Fixed blank Status `PieChart` (explicit `height={200}`, `isAnimationActive={false}`, legend strip), fixed missing first X-axis label (`interval={0}` on `XAxis`), and replaced `truncate` on KPI sub-labels with `leading-snug line-clamp-2`.
- **`frontend/src/pages/Tasks.js`**
  - Added `min-w-[680px]` and tightened table header padding inside `overflow-x-auto` so `Deadline` and `Actions` columns do not clip at `1280x800`.
- **`frontend/src/pages/Settings.js`**
  - Fixed `exportSettings()` to generate `.csv` output when `prefs.exportFormat === 'csv'`.
- **`frontend/src/pages/Alerts.js`, `frontend/src/components/OpsUI.js`, & `frontend/src/components/ui/LiquidGlass.js`**
  - Updated `OpsTabs` to `flex-wrap w-fit max-w-full` and `GlassSegmentedControl` to `max-w-full overflow-x-auto`, and added `min-w-0 max-w-full overflow-x-hidden` to the Alerts page wrapper to eliminate `390px` mobile horizontal overflow and `1280px` tab clipping.
- **`frontend/src/pages/AIHub.js`**
  - Added auto-collapse of `historyOpen` when `sheetOpen` opens below `1440px` to prevent header button and drawer collisions.
- **`frontend/src/pages/Meetings.js` & `frontend/src/index.css`**
  - Changed calendar day cell height from `h-20` to `min-h-[92px]` so `+N more` overflow indicators are not clipped.
  - Raised `--glass-bg` (`rgba(13, 18, 29, 0.88)` dark / `rgba(255, 255, 255, 0.90)` light) and `--glass-bg-elevated` (`rgba(18, 25, 40, 0.94)` dark / `rgba(248, 247, 244, 0.96)` light) to prevent background text bleed-through in popovers.

## 5. Regression Tests Added & Updated
- **`backend/tests/phase17OverhaulVerification.test.js`** (New): 5 tests covering `/api/health` & `/api/ready`, `httpOnly` auth cookies, 109 Gemini tool schemas, AI planner routing/pronouns, and SQLite WAL backup & restore.
- **`backend/tests/phase13GeminiIntegration.test.js`**: Updated expected default Gemini model to `gemini-2.5-flash`.
- **`frontend/src/__tests__/quickActions.test.js`**: Added `NotificationContext` mock (`refreshNotifications`) so all 5 quick-action tests pass.
