# CENTRALOPS — REPAIR & ENGINEERING OVERHAUL ROADMAP

## Phase 1 — Critical Correctness, Security & Broken Tests
1. **Auth & Security Hardening**:
   - Gate `DEMO_CREDENTIALS` behind `process.env.NODE_ENV !== 'production' && process.env.REACT_APP_ENABLE_DEMO_LOGIN === 'true'` in `frontend/src/config/constants.js` and `Login.js` (zero plaintext passwords in production builds).
   - Add `httpOnly`, `SameSite=Lax` cookie-based refresh/session support in `backend/controllers/authController.js` + `auth.js` middleware (`withCredentials: true` in `api.js`), keeping Bearer header compatibility for API/mobile/test clients while removing `refreshToken` from `localStorage` when cookie mode is active.
   - Add HTML/non-JSON API response detection in `frontend/src/services/api.js` for misconfigured static deployments.
2. **Repair AI Execution & Gemini Function Calling**:
   - Fix `sanitizeGeminiSchema` in `aiProvider.js` (ensure `array` always has valid `items`, strip unsupported proto fields recursively, set valid default model `gemini-2.5-flash`).
   - Fix `create_automation_rule` schema (`actions` array `items`) and add automated Gemini schema validation test across **all 109 registered tools**.
   - Stop silent masking of `400` schema/provider errors; expose `executionMode` / `providerWarning` transparently.
   - Fix the 5 AI routing/follow-up bugs: pronoun resolution (`"she"`/`"he"` in `search_tasks`), `clarification_needed` `"Confirm"` guard, `"Escalate the overdue tasks..."` → `escalate_delayed_tasks`, `"Find employees who are overloaded"` → `compare_workloads_and_capacity`, and `"Compare Engineering workload..."` routing.
3. **Fix `quickActions.test.js` & `Settings.js` CSV Export**.

## Phase 2 — Database & Backend Reliability
1. **ACID Relational Storage (`node:sqlite` + PostgreSQL Schema)**:
   - Upgrade `backend/utils/dbService.js` to use Node's built-in `node:sqlite` (`DatabaseSync` in WAL mode, `PRAGMA foreign_keys = ON`, indexed `records` + relational/indexed lookup, ACID `BEGIN IMMEDIATE` transactions) with automatic one-time migration from `backend/data/*.json` (preserving 100% of IDs/records) + rollback/backup & restore utilities (`backend/scripts/backupRestoreDb.js`), plus documented `backend/db/schema.sql` for PostgreSQL deployments.
2. **Health & Readiness Endpoints**:
   - Upgrade `/api/health` and add `/api/ready` checking database connectivity and scheduler status.

## Phase 3 — UI Defects, Responsive Fixes & Performance Overhaul
1. **Frontend Code Splitting**: Lazy-load route pages in `frontend/src/App.js` with `React.lazy` + `<Suspense>` to slash initial JS bundle size.
2. **Fix All Live UI Defects**:
   - `Dashboard.js`: Fix blank **Status** chart, fix missing first X-axis label (`interval={0}`), prevent KPI sub-label truncation.
   - `index.css`: Increase `.liquid-glass-surface` / popover opacity to stop underlying text bleed-through; scope theme transitions instead of laggy global transitions.
   - `Alerts.js`: Fix `390px` mobile `474px` horizontal overflow (`min-w-0`, scrollable/wrappable tab strip) and `1280px` tab clipping.
   - `AIHub.js`: Auto-collapse left history drawer when right Context Sheet opens below `1440px` so center chat never compresses to `230px`.
   - `Tasks.js`: Fix Table View `1280px` horizontal clipping (`overflow-x-auto` + compact columns).
   - `Meetings.js`: Fix Calendar Grid `+1 more` cell clipping.
   - `Layout.js` / `AIAssistantWidget.js`: Add `pb-20` bottom clearance on main content so the floating `Ask CentralOps AI` FAB never obscures bottom-right action buttons.

## Phase 4 — Comprehensive Regression, Performance & Final Audit
1. Add regression tests for Gemini schema validation across all 109 tools, AI 50-command/edge-case matrix, SQLite ACID concurrency & JSON migration, and frontend UI fixes.
2. Re-measure backend p50/p95 latencies, frontend bundle sizes, and run full backend + frontend test suites + production build.
3. Produce `CENTRALOPS_IMPLEMENTATION_LOG.md`, `CENTRALOPS_TEST_RESULTS.md`, `CENTRALOPS_PERFORMANCE_REPORT.md`, and `CENTRALOPS_FINAL_ENGINEERING_AUDIT.md`.
