# CENTRALOPS — PHASE 22.1: GOOGLE OAUTH PRODUCTION SETUP

**Production Callback URI:**  
`https://YOUR-RENDER-DOMAIN/api/meetings/google/oauth/callback`

---

## 1. Google Cloud Console Changes Required

1. **OAuth 2.0 Client (`APIs & Services → Credentials`):**
   - **Authorized redirect URIs:** Add `https://YOUR-RENDER-DOMAIN/api/meetings/google/oauth/callback` (replace `YOUR-RENDER-DOMAIN` with your actual `.onrender.com` hostname).
   - **Authorized JavaScript origins:** Add `https://YOUR-FRONTEND-DOMAIN` and `https://YOUR-RENDER-DOMAIN` (if using browser-origin checks).
2. **OAuth Consent Screen (`APIs & Services → OAuth consent screen`):**
   - Set **App name** (`CentralOps`), **User support email**, and **Developer contact information**.
   - **Publishing status:** While in **Testing** mode, add every authorized test Google account email under **Test users** (or submit for Google verification for general **Production** access).
3. **Required Calendar Scopes (`backend/services/googleCalendarService.js`):**
   - `https://www.googleapis.com/auth/calendar.events` (create, update, cancel events + Google Meet `conferenceData`)
   - `https://www.googleapis.com/auth/calendar.events.freebusy` (least-privilege Free/Busy availability check)

---

## 2. Live Verification Procedure (After Render Deploy)

1. Ensure `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_TOKEN_ENCRYPTION_KEY`, and `GOOGLE_REDIRECT_URI` are set in Render.
2. Open the deployed CentralOps frontend and click **Connect Google Calendar** in Meetings/Settings.
3. Sign in with an authorized Google test account and grant both Calendar scopes.
4. Confirm redirect back to `FRONTEND_URL` succeeds and `/api/meetings/google/status` reports `connected: true` and `freeBusyAuthorized: true`.
5. Schedule a meeting with participants, confirm FreeBusy check + Google Meet link generation, reschedule it (verify same `googleEventId` updated without duplicates), and cancel it (verify removal from Google Calendar).
