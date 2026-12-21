# CENTRALOPS — PHASE 22: LIVE DEPLOYMENT REPORT

**Date:** 2026-12-21  
**Status:** **BLOCKED** (Local production-mode verified; live Render deployment not executed from this environment)

---

## 1. `render.yaml` Audit & Hardening

Inspected `render.yaml` against `backend/.env.example` and `backend/server.js`:
- **Service:** `centralops-backend` (`runtime: node`, `rootDir: backend`, `plan: starter`, `numInstances: 1`)
- **Build & Start:** `npm install` / `node server.js`
- **Health Check:** `/api/ready`
- **Persistent Disk:** `centralops-sqlite-data` mounted at `/var/data` (`sizeGB: 1`)
- **Persistence Paths:**
  - `CENTRALOPS_DB_PATH=/var/data/centralops.db`
  - `CENTRALOPS_DATA_DIR=/var/data`
  - `CENTRALOPS_BACKUP_DIR=/var/data/backups`
  - `GOOGLE_OAUTH_STORE_PATH=/var/data/googleOAuthStore.json`
- **Added in Phase 22 (`render.yaml`):** Declared `GEMINI_MODEL=gemini-3.5-flash-lite` and `sync: false` Blueprint prompts for `JWT_SECRET`, `JWT_REFRESH_SECRET`, `GOOGLE_TOKEN_ENCRYPTION_KEY`, `GEMINI_API_KEY`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, `CORS_ORIGINS`, and `FRONTEND_URL`.

---

## 2. Live Render Deployment & Persistence Status

| Requirement | Status | Details / Blocker |
|---|---|---|
| Deploy to Render & verify hosted URL | **BLOCKED** | No Render CLI (`render`), `gh` CLI, Render API token, or `RENDER_EXTERNAL_URL` is configured in this workspace; `git` lacks `safe.directory` ownership configuration and remote push credentials here. |
| Live persistence on hosted Render `/var/data` | **BLOCKED** | Dependent on live Render deployment. *(Local `NODE_ENV=production` restart persistence was verified in Phase 21 via `smoke_production.js`.)* |
| Live Gemini operations against hosted URL | **BLOCKED** | Dependent on live Render deployment. *(Local live Gemini operations passed `15/15` in Phase 21 `task-2257` and `smoke_production.js` `task-2309`.)* |

---

## 3. Required Manual Steps to Complete Render Deployment

1. Push the repository (including updated `render.yaml`) to the Git repository connected to Render.
2. In Render Dashboard (or Blueprint deploy), populate all `sync: false` secrets and URLs (`JWT_SECRET`, `JWT_REFRESH_SECRET`, `GOOGLE_TOKEN_ENCRYPTION_KEY`, `GEMINI_API_KEY`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, `CORS_ORIGINS`, `FRONTEND_URL`).
3. Verify `GET https://<service>.onrender.com/api/ready` returns `{ "status": "ready", "database": true, "schedulerStarted": true }`.
4. Create a task and meeting, trigger a manual Render redeploy/restart, and confirm both records remain in SQLite on `/var/data`.
