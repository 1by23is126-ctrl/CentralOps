# CENTRALOPS — PHASE 21: BACKEND STABILIZATION

**Date:** 2026-12-21  
**Scope:** Root-cause resolution of the remaining backend test failures, classification and live execution of skipped tests, and full 25-file backend regression verification.

---

## 1. Resolved Backend Test Failures

### 1.1 `backend/tests/phase10RealtimeNotificationsAndSummons.test.js` (lines 237–240)
- **Failure Symptom:** Upcoming-meeting reminder test failed near UTC midnight when local time (`+05:30`) and UTC date differed.
- **Root Cause:** Test fixture computed `meetingDate` via `in5Min.toISOString().slice(0, 10)` (UTC date) while computing `meetingTime` via `in5Min.toTimeString().slice(0, 5)` (local time).
- **Underlying Fix:** Updated the fixture date calculation to use local `YYYY-MM-DD` matching `toTimeString()`.
- **Verification:** `3/3` tests passing (`0` failures).

### 1.2 `backend/tests/phase2WorkflowsAndFreeBusy.test.js` (lines 182, 257–258, 354–362)
- **Failure Symptom:** Meeting scheduling and Free/Busy conflict assertions failed due to unexpected overlapping meetings on `2026-12-22` / `2026-12-23`.
- **Root Cause:** Test fixture used hardcoded dates `'2026-12-22'` and `'2026-12-23'`, which began colliding with `seedDatabase.js` `daysFromNow(1..2)` seeded meetings as the calendar date reached `2026-12-21`.
- **Underlying Fix:** Moved isolated test fixture dates to `'2027-01-15'` and `'2027-01-16'` without weakening any conflict or Free/Busy assertions.
- **Verification:** `4/4` tests passing (`0` failures).

---

## 2. Investigation & Classification of the 4 Skipped Tests

All 4 skipped tests in the sandboxed 25-file backend run were inspected and executed outside the sandbox with `RUN_LIVE_GEMINI=true` (`task-2257`):

| Test File | Test Name | Classification | Live Execution Result |
|---|---|---|---|
| `phase13GeminiIntegration.test.js` (L111) | `Live Gemini API: structured JSON output and CentralOps tool calling` | **Environment-dependent** (blocked in sandbox by lack of outbound network to `generativelanguage.googleapis.com`) | **PASSED** (`7256.5918 ms`, 3/3 pass, 0 skipped) |
| `phase18AiArchitectureRestoration.test.js` (L372) | `7. Live Gemini provider test (runs when GEMINI_API_KEY is configured and RUN_LIVE_GEMINI=true)` | **Intentionally skipped by env flag / Environment-dependent** (`RUN_LIVE_GEMINI !== 'true'`) | **PASSED** (`3042.6418 ms`, 7/7 pass, 0 skipped) |
| `phase19MultiActionReliability.test.js` (L230) | `11. LIVE GEMINI W8: "Create two tasks for the release. Assign UI polish to Ananya and API docs to Vikram."` | **Intentionally skipped by env flag / Environment-dependent** (`RUN_LIVE_GEMINI !== 'true'`) | **PASSED** (`2142.8914 ms`, 5/5 pass, 0 skipped) |
| `phase19MultiActionReliability.test.js` (L262) | `12. LIVE GEMINI COMPOUND: Create a task for Ananya and schedule a meeting with Kabir in one request` | **Intentionally skipped by env flag / Environment-dependent** (`RUN_LIVE_GEMINI !== 'true'`) | **PASSED** (`3631.5635 ms`, 5/5 pass, 0 skipped) |

---

## 3. Google Calendar and Meet Audit

### Code-Level Architecture (`backend/services/googleCalendarService.js`)
- **OAuth Connection & State Validation:** `createAuthUrl()` enforces offline access, consent prompt, signed JWT state (`10m` expiry, `purpose: 'google-calendar-oauth'`), and `classifyOAuthError()` handles `access_denied`, `redirect_uri_mismatch`, `invalid_client`, and `invalid_state`.
- **Token Encryption & Refresh:** Tokens are encrypted at rest in `googleOAuthStore.json` (path configurable via `GOOGLE_OAUTH_STORE_PATH`) and `getConnectionStatus()` checks `refresh_token` / `access_token` validity and decryption status.
- **FreeBusy Least-Privilege Scope:** `hasFreeBusyScope()` validates `https://www.googleapis.com/auth/calendar.events.freebusy` (or `calendar.freebusy`), and `queryFreeBusy()` surfaces missing scope / 403 errors explicitly.
- **Event Creation, Meet Link Generation, Updates & Cancellation:** `createOrSyncEvent()` provisions `conferenceData`, `extractMeetDetails()` avoids fake URLs when conference provisioning is pending, rescheduling updates existing `googleEventId` without duplicates, and `deleteCalendarEvent()` removes cancelled events.
- **Deployment Persistence Fix (Phase 21):** Added `GOOGLE_OAUTH_STORE_PATH: /var/data/googleOAuthStore.json` to `render.yaml` so OAuth tokens reside on the persistent `/var/data` disk rather than ephemeral `backend/config/googleOAuthStore.json`.

### Code-Level vs. Live Google API Verification
- **Verified (Code-Level / Mocked Suites):** `googleMeet.test.js` (`5/5`), `phase8MeetingAutomation.test.js` (`3/3`), `phase9GoogleOAuthErrorHandling.test.js` (`3/3`).
- **Configured Credentials:** `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET` are present in `backend/.env`.
- **Not Executed:** Interactive browser OAuth consent flow against live Google Calendar APIs was not executed in this automated CLI session.
