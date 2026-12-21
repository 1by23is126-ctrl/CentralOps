# CENTRALOPS — POST-OVERHAUL PRODUCTION READINESS REPORT

**Verification Date:** 2026-12-20  
**Runtime:** Windows, Node `v24.15.0` (`node:sqlite`), React 18 (`react-scripts build`)  
**Overall Verdict:** **CONDITIONAL / NOT YET READY FOR UNATTENDED MULTI-INSTANCE PRODUCTION** — Core AI (live Gemini 3.5), SQLite WAL persistence, and Frontend build are strong, but **3 backend test failures**, **missing Render persistent disk config (`render.yaml`)**, and **`localStorage` access-token persistence** must be addressed before production deployment.

---

## 1. Readiness Scorecard by Area

| Area | Classification | Summary |
|---|---|---|
| **Live Gemini API Integration** | **VERIFIED** | Real `gemini-3.5-flash-lite` calls succeeded across Read, Write+Confirm, Multi-step, Pronoun Follow-up, and Failure Honesty (after fixing `thoughtSignature` preservation in `aiProvider.js` & `chatOrchestrator.js`). |
| **SQLite WAL Persistence & Integrity** | **VERIFIED** | `node:sqlite` supported on `v24.15.0`; restart retention, 5x concurrent writes, transaction rollback, and `backupRestoreDb.js` verified. |
| **Cloud / Render Persistent Deployment** | **BLOCKED** | No `render.yaml` exists; default `backend/data/centralops.db` on ephemeral container disks is wiped on redeploy unless a persistent disk is mounted via `CENTRALOPS_DB_PATH`. Multi-instance scaling is unsupported on SQLite. |
| **Auth Cookies, RBAC & Secret Hygiene** | **VERIFIED** (with 1 Medium Finding) | `httpOnly`, `SameSite`, `Secure` (prod) cookies, RBAC (`ADMIN`/`MANAGER`/`EMPLOYEE`), and 0 API keys/demo passwords in `frontend/build`. **Finding:** `accessToken` is still written to `localStorage` for Bearer fallback. |
| **Frontend Suite & Production Build** | **VERIFIED** | `8/8` Jest suites (`35/35` tests) passed; `npm run build` compiled with `0` errors/warnings (`265.31 kB` `main.js` gzip). |
| **Full Backend Regression Suite (24 files)** | **FAILED** | `99` passed, **`3` failed**, `2` skipped across 24 files (`phase1ReliabilityAndRbac`, `phase3IncidentsAndIntelligence`, `openaiIntegration`). |
| **Live Browser Dashboard Load / TTI / Mobile** | **NOT TESTED** | Not measured in a live browser during this post-overhaul verification pass (only bundle sizes, API latencies, and Jest component tests were run). |

---

## 2. Live Gemini API Evidence (`gemini-3.5-flash-lite`)

Executed directly against `generativelanguage.googleapis.com` with `AI_PROVIDER=gemini` in an isolated temp SQLite database (no secrets logged):

- **Note on Fix Applied During Verification:** Live multi-turn function calling initially failed with HTTP 400 (`"Function call is missing a thought_signature in functionCall parts"`). Preserved `thoughtSignature` across `aiProvider.js` and `chatOrchestrator.js`, after which all 5 live probes passed:
  1. **Simple Read (`"Show me all overdue tasks."`):** `provider=gemini`, `model=gemini-3.5-flash-lite`, `intent=operator_query_executed`, `isDeterministicFallback=false`, `latencyMs=4501ms` — returned the exact 3 overdue tasks (`#8`, `#9`, etc.).
  2. **Consequential Write + Confirmation (`"Assign Ananya a high-priority task to verify SSL certificate renewal by Friday."` → `"Confirm"`):** Proposed `operator_action_proposed` (`latencyMs=1470ms`) without mutating DB; after `"Confirm"`, persisted Task `#29` (`DB_PERSISTED_TASK: true 29`).
  3. **Multi-Step Request (`"Analyse the overdue tasks, compare Engineering workload, and recommend reassignment."`):** `provider=gemini`, `model=gemini-3.5-flash-lite`, `intent=operator_query_executed`, `latencyMs=2635ms`.
  4. **Follow-Up & Pronoun Resolution (`"List tasks for Ananya."` → `"What other tasks does she have?"`):** `provider=gemini`, `model=gemini-3.5-flash-lite`, `latencyMs=3728ms` / `2077ms` — resolved `"she"` to Ananya Menon (`9` active tasks).
  5. **Provider Failure Honesty (`invalid-test-key-000`):** Threw `AIProviderError` (`code=INVALID_API_KEY`, `statusCode=401`) without falling back to `local-engine`.

---

## 3. Exact Performance Measurements

Measured on Windows, Node `v24.15.0`, 20 loopback requests/endpoint (and 50 iterations for direct SQLite `findAll`):

| Metric | Baseline (Flat JSON) | Post-Overhaul (SQLite WAL + Code Split) |
|---|---:|---|
| `/api/health` | `5.27 ms` p95 | `5.91 ms` p50 / `32.07 ms` p95 (with SQLite `ping()`) |
| `/api/ready` | N/A | `4.96 ms` p50 / `25.81 ms` p95 |
| `/api/tasks` | `5.57 ms` p95 | `5.58 ms` p50 / `13.98 ms` p95 |
| `/api/employees` | `3.67 ms` p95 | `5.26 ms` p50 / `8.69 ms` p95 |
| `/api/meetings` | `3.96 ms` p95 | `4.75 ms` p50 / `8.68 ms` p95 |
| `/api/notifications` | `4.76 ms` p95 | `9.81 ms` p50 / `13.44 ms` p95 |
| `/api/analytics/dashboard` | `8.49 ms` p95 | `8.63 ms` p50 / `32.40 ms` p95 |
| **Direct SQLite `findAll('tasks')`** | N/A | **`0.25 ms` p50 / `0.82 ms` p95** |
| **Node Process Memory** | Not recorded | `rss=242.2 MB`, `heapUsed=110.1 MB`, `heapTotal=219.0 MB` |
| **Initial `main.js` (gzip)** | `334.45 kB` | **`265.31 kB` (-20.7%)** |
| **`main.css` (gzip)** | `19.83 kB` | `19.87 kB` |
| **Largest Route Chunks (gzip)** | 0 chunks | `15.22 kB` (`911`), `15.13 kB` (`25`), `11.16 kB` (`479`) across 17 chunks |
| **Dashboard Initial Load / TTI** | Not measured | **NOT TESTED** in live browser in this pass |

---

## 4. Regression Test Results (Full Post-Overhaul Run)

- **Frontend (`cd frontend; npm test -- --watchAll=false`):** **VERIFIED** (`8/8` suites, `35/35` tests passed, `36.261 s`).
- **Frontend Production Build (`cd frontend; npm run build`):** **VERIFIED** (`0` errors, `0` warnings).
- **Backend (`24` test files run sequentially):** `99` passed, **`3` failed**, `2` skipped:
  1. **FAILED — `phase1ReliabilityAndRbac.test.js` (1/4 failed):** `"List active alerts"` returned `400`: `Invalid value "active" for "status" in Search Alerts, Incidents & Announcements. Allowed values: open, acknowledged, resolved, all.` (`search_alerts` schema enum omitted `'active'`).
  2. **FAILED — `phase3IncidentsAndIntelligence.test.js` (1/6 failed):** Multi-step SLA + Month-over-Month assertion did not match `/Month-over-Month/i`.
  3. **FAILED — `openaiIntegration.test.js` (1/5 failed):** Hit `502` because `backend/.env` contains `GEMINI_API_KEY`, so `AI_PROVIDER=auto` prioritized Gemini over OpenAI in the offline sandbox.

---

## 5. Security & Deployment Findings

1. **BLOCKER (Deployment):** No `render.yaml` or persistent disk mount is configured. Deploying SQLite (`backend/data/centralops.db`) to an ephemeral container filesystem will lose all data on restart/redeploy.
2. **BLOCKER (Scaling):** SQLite WAL supports **single-instance only**; horizontal scaling (`>1` web replica) requires migrating `dbService` to PostgreSQL using `backend/db/schema.sql`.
3. **MEDIUM SECURITY FINDING:** While `refreshToken` is strictly `httpOnly` cookie-only (`co_refresh_token`), `accessToken` (`token`) is still stored in `localStorage` (`frontend/src/services/authService.js`, `api.js`), leaving short-lived access tokens readable via XSS.
4. **LOW HYGIENE FINDING:** `arjun.rao@nexoratech.in` (Login email placeholder) appears in `frontend/build/static/js/main.03fdceae.js` (no passwords or API keys found in bundle).
5. **VERIFIED:** No services or controllers write directly to legacy JSON files (`automationStore.js` delegates to `dbService._writeFileRaw`).

---

## 6. Exact Recommended Fixes (Before Production Launch)

1. **Fix `search_alerts` status enum:** Add `'active'` to `search_alerts.parameters.properties.status.enum` (`['active', 'open', 'acknowledged', 'resolved', 'all']`) in `backend/services/ai/tools/meetingAlertExtendedTools.js` so `phase1ReliabilityAndRbac.test.js` passes.
2. **Fix `phase3IncidentsAndIntelligence.test.js` & `openaiIntegration.test.js`:** Ensure `openaiIntegration.test.js` deletes `GEMINI_API_KEY` or sets `AI_PROVIDER='openai'` when testing OpenAI fallback, and investigate the `Month-over-Month` response formatting mismatch in `phase3IncidentsAndIntelligence.test.js`.
3. **Add Render Persistent Disk (`render.yaml`):** Mount a persistent disk (e.g. `/var/data/centralops`) and set `CENTRALOPS_DB_PATH=/var/data/centralops/centralops.db` and `CENTRALOPS_DATA_DIR=/var/data/centralops`, keeping `numInstances: 1` (or migrate to PostgreSQL for multi-instance).
4. **Remove `localStorage.setItem('token', ...)`:** Rely exclusively on `httpOnly` cookies (`co_access_token` + `co_refresh_token`) for browser sessions so XSS cannot exfiltrate access tokens.
5. **Run a live browser smoke pass:** Measure actual Dashboard TTI/FCP and visually verify mobile responsiveness on `390x844` and `1280x800`.
