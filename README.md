# CentralOps

CentralOps uses a single backend stack:

- Backend: Node.js + Express (`backend/server.js`)
- Data storage: local JSON files in `backend/data`
- Frontend: React (`frontend`)

There is no Python/FastAPI backend in this project.

## Project Structure

- `backend/server.js` - main backend entrypoint
- `backend/routes` - API route modules
- `backend/controllers` - request handlers
- `backend/services` - business logic
- `backend/utils/dbService.js` - JSON file persistence
- `backend/data/*.json` - application data files
- `frontend/src/services/api.js` - frontend API base URL config

## Run Backend

```bash
cd backend
npm install
# Optional: copy .env.example to .env and customize secrets/ports
npm run dev
```

Backend runs at:

- `http://localhost:5000`
- API base: `http://localhost:5000/api`
- AI Operations Intelligence endpoints: `/api/ai/*` (uses built-in deterministic context retrieval over `backend/data/*.json`; no external AI API key required)
- Note: Use `npm run dev` during development so route/service edits hot-reload automatically; if using `npm start` (`node server.js`), restart the backend after code changes.

## Run Frontend

```bash
cd frontend
npm install
npm start
```

Frontend expects backend URL from `REACT_APP_BACKEND_URL`.
If not set, it defaults to `http://localhost:5000/api`.

## Notes

- Keep only one backend process running: Node (`server.js`).
- JSON data is persisted under `backend/data`.

## Google Calendar Integration (Phase 3)

Managers and Admins can connect their own isolated Google accounts so scheduled meetings synchronize (`insert`, `patch`, `delete`) with their primary Google Calendar and notify attendees (`sendUpdates: "all"`).

1. In Google Cloud Console, enable the **Google Calendar API**.
2. Configure the **OAuth consent screen** (External or Internal) and add the scope:
   - `https://www.googleapis.com/auth/calendar.events`
   - If the app is in Testing mode, add your Manager/Admin Google accounts under **Test users**.
3. Create an **OAuth 2.0 Client ID** (Web application) with Authorized redirect URI:
   - `http://localhost:5000/api/meetings/google/oauth/callback` (or your `GOOGLE_REDIRECT_URI`).
4. Copy `backend/.env.example` to `backend/.env` and set `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, `GOOGLE_CALENDAR_ID=primary`, `FRONTEND_URL=http://localhost:3000`, and `DEFAULT_TIMEZONE`.
5. Restart the backend, log in as a **Manager** or **Admin**, open **Meetings**, and click **Connect Google Calendar**.
