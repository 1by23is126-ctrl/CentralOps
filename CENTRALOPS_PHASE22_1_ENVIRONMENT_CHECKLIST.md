# CENTRALOPS — PHASE 22.1: ENVIRONMENT CHECKLIST

**Target:** Render Service `centralops-backend` (`render.yaml`)

---

## 1. Pre-Configured in `render.yaml`

| Variable | Value | Purpose |
|---|---|---|
| `NODE_ENV` | `production` | Enables production security (`Secure` cookies, strict CORS/JWT checks) |
| `CENTRALOPS_DB_PATH` | `/var/data/centralops.db` | Authoritative SQLite database on persistent disk |
| `CENTRALOPS_DATA_DIR` | `/var/data` | Persistent data directory |
| `CENTRALOPS_BACKUP_DIR` | `/var/data/backups` | SQLite backup directory on persistent disk |
| `GOOGLE_OAUTH_STORE_PATH` | `/var/data/googleOAuthStore.json` | Encrypted Google OAuth token store on persistent disk |
| `AI_PROVIDER` | `auto` | Prioritizes Gemini when `GEMINI_API_KEY` is configured |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | Verified active Gemini Flash-Lite model |

---

## 2. Required Owner Secrets & URLs (`sync: false` in `render.yaml`)

Generate strong secrets locally (`node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`) and set them in Render Dashboard:

| Variable | Requirement |
|---|---|
| `JWT_SECRET` | Random >=32-char secret (distinct from refresh secret) |
| `JWT_REFRESH_SECRET` | Random >=32-char secret (distinct from JWT secret) |
| `GOOGLE_TOKEN_ENCRYPTION_KEY` | 32-byte key (64 hex chars) for AES-256-GCM OAuth token encryption |
| `GEMINI_API_KEY` | Google Gemini API key (backend-only) |
| `GOOGLE_CLIENT_ID` | Google Cloud OAuth 2.0 Client ID |
| `GOOGLE_CLIENT_SECRET` | Google Cloud OAuth 2.0 Client Secret |
| `GOOGLE_REDIRECT_URI` | `https://<your-render-service>.onrender.com/api/meetings/google/oauth/callback` |
| `CORS_ORIGINS` | Comma-separated allowed frontend origins (e.g. `https://<your-frontend-domain>`) |
| `FRONTEND_URL` | Hosted frontend URL (used for OAuth callback redirects) |

---

## 3. Pre-Deploy Verification Checklist

- [ ] `render.yaml` has `numInstances: 1` and `/var/data` disk mounted.
- [ ] All 9 `sync: false` variables populated in Render Dashboard.
- [ ] `GOOGLE_REDIRECT_URI` matches the exact Render domain and Google Cloud Console entry.
- [ ] `CORS_ORIGINS` and `FRONTEND_URL` match the exact hosted frontend origin (HTTPS).
