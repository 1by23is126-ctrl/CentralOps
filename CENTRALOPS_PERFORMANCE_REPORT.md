# CENTRALOPS — PERFORMANCE REPORT

**Measurement Date:** 2026-12-20  
**Environment:** Windows, Node `v24.15.0`, SQLite WAL (`node:sqlite`), React production build (`react-scripts build`)

---

## 1. API Latency Comparison (20 Requests per Endpoint, Local Loopback)

| Endpoint | Baseline p95 (Flat JSON) | Post-Overhaul p50 (SQLite WAL) | Post-Overhaul p95 (SQLite WAL) |
|---|---:|---:|---:|
| `/api/health` | `5.27 ms` | `1.63 ms` | `6.02 ms` |
| `/api/ready` | N/A (new) | `1.09 ms` | `6.14 ms` |
| `/api/tasks` | `5.57 ms` | `1.82 ms` | `6.43 ms` |
| `/api/employees` | `3.67 ms` | `1.63 ms` | `2.77 ms` |
| `/api/meetings` | `3.96 ms` | `1.64 ms` | `3.10 ms` |
| `/api/notifications` | `4.76 ms` | `2.75 ms` | `5.52 ms` |
| `/api/analytics/dashboard` | `8.49 ms` | `2.69 ms` | `8.01 ms` |

> **Note:** Baseline measurements in `CENTRALOPS_ENGINEERING_BASELINE.md` recorded p95 latencies only. All post-overhaul endpoints remain well under `10 ms` p95 and `1.09–2.75 ms` p50 while providing ACID `BEGIN IMMEDIATE` transactions and indexed `records(collection, id)` lookups.

---

## 2. Frontend Bundle Size Comparison (Gzipped Production Build)

| Metric | Baseline | Post-Overhaul (Route Lazy Loading) | Delta |
|---|---:|---:|---:|
| Initial `main.js` (gzip) | `334.45 kB` | `265.31 kB` | **-69.14 kB (-20.7%)** |
| `main.css` (gzip) | `19.83 kB` | `19.87 kB` | `+0.04 kB` |
| Lazy Route Chunks | 0 | 17 chunks (`3.88 kB` – `15.22 kB` each) | Code-split authenticated routes |

---

## 3. Database & Persistence Improvements
- Replaced full-file JSON rewrites on every read/write with `node:sqlite` WAL (`PRAGMA journal_mode = WAL`, `PRAGMA synchronous = NORMAL`, `PRAGMA busy_timeout = 5000`).
- Added WAL checkpoint backup and restore script (`backend/scripts/backupRestoreDb.js`).
- Unified `automationStore` onto `dbService` SQLite transactions, eliminating dual-store drift between automation outbox/runs and core collections.
