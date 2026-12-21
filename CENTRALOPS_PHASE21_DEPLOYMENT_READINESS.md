# CENTRALOPS — PHASE 21: DEPLOYMENT READINESS

**Date:** 2026-12-21  
**Target Platform:** Render (`render.yaml`)  
**Runtime Verified:** Node.js `v24.15.0` (`node:sqlite` `DatabaseSync`)

---

## 1. Render Persistent Disk & Configuration (`render.yaml`)

- **Service Type:** `web` (`centralops-backend`), `plan: starter`, `numInstances: 1` (enforces SQLite WAL single-instance constraint).
- **Health Check:** `/api/ready` (verified returning `{ status: "ready", database: true, schedulerStarted: true }`).
- **Persistent Disk:** `centralops-sqlite-data` mounted at `/var/data` (`sizeGB: 1`).
- **Environment Variables:**
  - `NODE_ENV=production`
  - `CENTRALOPS_DB_PATH=/var/data/centralops.db`
  - `CENTRALOPS_DATA_DIR=/var/data`
  - `CENTRALOPS_BACKUP_DIR=/var/data/backups`
  - `GOOGLE_OAUTH_STORE_PATH=/var/data/googleOAuthStore.json` *(added in Phase 21 so encrypted Google OAuth tokens persist across deploys)*
  - `AI_PROVIDER=auto`

---

## 2. SQLite Persistence, WAL, Backup & Concurrency Verification

Executed against `backend/utils/dbService.js` in an isolated temp directory with custom `CENTRALOPS_DB_PATH`:
- **`CENTRALOPS_DB_PATH` Respected:** `true` (automatically creates parent directories).
- **WAL Mode (`PRAGMA journal_mode`):** `wal`
- **Busy Timeout (`PRAGMA busy_timeout`):** `5000` ms
- **Foreign Keys (`PRAGMA foreign_keys`):** `1` (enabled)
- **Concurrent Writes:** `20/20` parallel `dbService.create()` inserts succeeded without `SQLITE_BUSY` errors.
- **Interrupted Write / Transaction Rollback:** Simulated `BEGIN IMMEDIATE` + failure + `ROLLBACK` cleanly rolled back (`badRowAbsent: true`).
- **Backup & Restore (`VACUUM INTO`):** Backup DB created at `backups/centralops-backup.db` and verified `20/20` records intact.
- **Restart Retention:** Closed `dbService` and reopened `DatabaseSync(dbFile)` directly; `20/20` records retained.

---

## 3. Production Smoke Test (`NODE_ENV=production`)

Executed against a spawned `node backend/server.js` instance (`PORT=5099`, `NODE_ENV=production`, isolated `CENTRALOPS_DB_PATH` + `CENTRALOPS_DATA_DIR`, seeded via `backend/seedDatabase.js`, then killed and restarted against the same DB):

| Check | Result | Notes |
|---|---|---|
| `/api/ready` | **PASS** | `{ status: "ready", database: true, schedulerStarted: true }` |
| Admin Login (`arjun.rao@nexoratech.in`) | **PASS** | HTTP 200, `httpOnly` cookie session established |
| RBAC Enforcement (Employee `POST /api/employees`) | **PASS** | HTTP `403` |
| Dashboard Analytics (`/api/analytics/overview`) | **PASS** | HTTP `200` (verified in `task-2290`) |
| Employees (`GET /api/employees`) | **PASS** | HTTP `200` |
| Compliance (`GET /api/compliance`) | **PASS** | HTTP `200` |
| Notifications (`GET /api/notifications`) | **PASS** | HTTP `200` |
| Task Creation (`POST /api/tasks`) | **PASS** | HTTP `201` |
| Meeting Scheduling (`POST /api/meetings`) | **PASS** | HTTP `201` |
| AI Read Execution (`POST /api/ai/chat`) | **PASS** | HTTP `200` |
| AI Mutation Proposal + Cancellation (`/api/ai/chat` + `/api/ai/actions/confirm`) | **PASS** | Gemini `gemini-3.5-flash-lite` proposed `create_task`, cancelled via `confirmationId` + `conversationId` |
| Logout & Session Invalidation (`POST /api/auth/logout`) | **PASS** | Subsequent `/api/employees` returned HTTP `401` |
| **Restart Persistence (Kill & Respawn `server.js`)** | **PASS** | Created task and meeting persisted across process restart |

---

## 4. Remaining Production Blockers / Verification Gaps

1. **Live Render Deployment Restart Test:** Local process-restart persistence is verified, but an actual Render service deploy/restart on `/var/data` must be verified after pushing to Render.
2. **Live Google OAuth Interactive Consent:** `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are configured in `.env`, and all code-level OAuth/Meet tests pass (`11/11` across `googleMeet`, `phase8`, `phase9`), but interactive Google OAuth consent + live Calendar API roundtrip requires a user browser session.
3. **Browser Web Vitals (`FCP`, `LCP`, `CLS`, `TBT`, `INP`):** `NOT TESTED` in this environment (`webview_browser` lacks `page.evaluate()`).
