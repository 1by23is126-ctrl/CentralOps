# CENTRALOPS — ENGINEERING BASELINE

**Recorded At**: 2026-12-20  
**Runtime**: Windows · Node.js `v24.15.0` (built-in `node:sqlite` available; `psql` not installed locally)

---

## 1. Automated Test Baseline

| Suite | Command | Result | Notes |
|---|---|---|---|
| **Backend (`npm test`)** | `cd backend; npm test` | **86 passed, 1 failed, 1 skipped** (88 total) | `tests/phase2WorkflowsAndFreeBusy.test.js` hit a Node `--test` worker IPC deserialization error; running `node tests/phase2WorkflowsAndFreeBusy.test.js` directly passed **4/4**. |
| **Frontend (`npm test`)** | `cd frontend; npm test -- --watchAll=false` | **7 suites passed, 1 failed** (**30 passed, 5 failed**, 35 total) | `src/__tests__/quickActions.test.js` failed (5/5) because `Navbar` calls `useNotifications()` without `NotificationProvider` mocked. |
| **Frontend Build** | `cd frontend; npm run build` | **Compiled successfully** (0 errors, 0 ESLint warnings) | Eagerly bundled all 15 pages: `main.032cbf56.js` (**334.45 kB** gzip), `main.82042ab7.css` (**19.83 kB** gzip). |

---

## 2. Backend API Latency Baseline (Seeded Temp `CENTRALOPS_DATA_DIR`, 15 Requests/Endpoint)

| Endpoint | Min (ms) | p50 (ms) | p95 (ms) |
|---|---:|---:|---:|
| `GET /api/health` | 0.84 | 1.45 | 5.27 |
| `GET /api/tasks` | 2.61 | 3.69 | 5.57 |
| `GET /api/employees` | 1.91 | 2.71 | 3.67 |
| `GET /api/meetings` | 2.59 | 3.12 | 3.96 |
| `GET /api/notifications` | 1.77 | 2.52 | 4.76 |
| `GET /api/analytics/dashboard` | 3.81 | 5.87 | 8.49 |

*Note: Measured on seeded dataset (16 employees, 28 tasks, 7 meetings, 18 notifications) with flat-file JSON storage; latency grows O(N) with full-file JSON serialization on writes.*

---

## 3. Baseline Defects & Architectural Findings

### Critical / High Defects
1. **Persistence (`dbService.js`)**: Flat JSON files (`backend/data/*.json`) with in-memory `writeQueues` `Map`; no SQL indexes, no ACID transactions across collections, no multi-process safety.
2. **Gemini Tool Schema (`aiProvider.js` & `automationTools.js`)**: `gemini-3.5-flash-lite` default model + `create_automation_rule` (`actions: { type: 'array' }` without `items`) causes live Gemini `400 INVALID_ARGUMENT` and silent fallback to `local-engine` (`58/109` tools also have empty `{}` parameter schemas).
3. **AI Routing & Follow-Up Bugs**: `"What other tasks does she have?"` returned all 29 tasks instead of filtering by `lastEmployeeIds`; `"Confirm"` after `clarification_needed` became a meeting title; `"Escalate the overdue tasks..."` listed tasks instead of escalating; `"Find employees who are overloaded"` returned headcount; `"Compare Engineering workload..."` misrouted to `project_detail`.
4. **Security Exposure**: `DEMO_CREDENTIALS` with plaintext password `Nexora@123` is bundled in `frontend/src/config/constants.js` → `Login.js`; JWT access/refresh tokens are stored in `localStorage`.
5. **Live UI & Functional Defects**:
   - Dashboard **Status** (`Recorded Task Velocity`) chart renders blank; first bar group X-axis label missing; KPI sub-labels truncate at `1280px`; navbar popovers bleed underlying text.
   - `/alerts` mobile (`390x844`) overflows `474px` horizontally (`864px` `<main>`); desktop `1280px` 6-tab bar clips `Preferences`.
   - `/ai-assistant` dual drawers compress center chat to `~230px` at `1280x800` and collide header buttons.
   - `/tasks` Table View clips Deadline and pushes Actions offscreen at `1280x800`.
   - Fixed bottom-right `Ask CentralOps AI` FAB overlaps action buttons on `/dashboard`, `/tasks`, `/meetings`, `/employees`, and `/alerts`.
   - `Settings.js` CSV export downloads `.json` instead of `.csv`.
   - `App.js` eagerly loads all 15 route pages without code splitting (`React.lazy`).
   - `frontend/src/config/api.js` lacks explicit HTML-fallback detection when `/api` is not proxied in static builds.
