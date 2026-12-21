# CENTRALOPS — PHASE 22.1: RENDER DEPLOYMENT & VERIFICATION GUIDE

**Date:** 2026-12-21  
**Target Service:** `centralops-backend` (`render.yaml`)  
**Git Remote:** `origin` (`git@github.com:1by23is126-ctrl/CentralOps.git`), branch `main`

---

## 1. Git & Repository Readiness

- **Exclusions Verified (`.gitignore`):** `node_modules/`, `.env`, `.env.*` (`!.env.example`), `dist/`, `build/`, `coverage/`, `*.log`, `backend/config/googleOAuthStore.json`, `*.db`, `*.db-wal`, `*.db-shm`, `backend/data/backups/`, `*.bak`, `*.tmp`.
- **Current Working Tree:** Contains uncommitted stabilization changes, `render.yaml`, `backend/db/`, `backend/scripts/backupRestoreDb.js`, and audit reports.
- **Manual Git Steps Required (Owner Terminal):**
  ```powershell
  git config --global --add safe.directory 'C:/Users/Marinank/OneDrive/Desktop/my personal projects/CentralOPs-main'
  git status -s
  git add .
  git commit -m "Phase 22.1: Harden Render deployment config and .gitignore"
  git push origin main
  ```

---

## 2. Render Blueprint & Service Configuration (`render.yaml`)

- **Runtime & Commands:** `runtime: node`, `rootDir: backend`, `buildCommand: npm install`, `startCommand: node server.js`.
- **Single-Instance SQLite Constraint:** `plan: starter`, `numInstances: 1` (required for SQLite WAL).
- **Persistent Disk:** `centralops-sqlite-data` mounted at `/var/data` (`sizeGB: 1`).
- **Health & Readiness:** `healthCheckPath: /api/ready` (`GET /api/ready` checks SQLite ping + scheduler).
- **Graceful Shutdown (`backend/server.js`):** Handles `SIGINT` and `SIGTERM` via `gracefulShutdown()`.
- **Backup Script:** `backend/scripts/backupRestoreDb.js` (with `CENTRALOPS_BACKUP_DIR=/var/data/backups`).

---

## 3. Manual Render Deployment Steps

1. **Connect Repository:** In Render Dashboard, choose **New → Blueprint** (or Web Service) and connect `1by23is126-ctrl/CentralOps` (`main` branch).
2. **Verify Disk & Plan:** Confirm `Starter` plan, `1` instance, and disk `centralops-sqlite-data` mounted at `/var/data` (`1 GB`).
3. **Populate Environment Variables:** Enter all `sync: false` secrets and URLs listed in `CENTRALOPS_PHASE22_1_ENVIRONMENT_CHECKLIST.md`.
4. **Deploy:** Trigger **Deploy latest commit** and wait for `/api/ready` to pass.
5. **Obtain Hosted URL:** Copy the Render URL (`https://<your-render-service>.onrender.com`) and set `GOOGLE_REDIRECT_URI` accordingly.
6. **Verify Health & Login:**
   - `curl https://<your-render-service>.onrender.com/api/ready` → `{ "status": "ready", "database": true, "schedulerStarted": true }`
   - Log in via `POST /api/auth/login` or the deployed frontend.
7. **Verify Restart Persistence:**
   - Create a test task and meeting.
   - Trigger **Manual Deploy → Clear build cache & deploy** (or Restart) in Render Dashboard.
   - Confirm both records remain present after the restart.

---

## 4. Repeatable Browser Performance (Lighthouse) Procedure

Once the frontend and backend are live:
```bash
npx lighthouse https://<your-frontend-url> --preset=desktop --output=html --output-path=./lighthouse-desktop.html
npx lighthouse https://<your-frontend-url> --output=html --output-path=./lighthouse-mobile.html
```
Record measured **FCP**, **LCP**, **CLS**, **TBT**, and **INP** for both Desktop and Mobile.
