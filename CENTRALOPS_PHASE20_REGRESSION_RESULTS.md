# CENTRALOPS — PHASE 20: REGRESSION TEST RESULTS

**Date:** 2026-12-21  
**Post-Final-Edit Status:** All runs below reflect the workspace state after the final edits to `backend/services/ai/chatOrchestrator.js`, `backend/tests/phase10RealtimeNotificationsAndSummons.test.js`, and `backend/tests/phase2WorkflowsAndFreeBusy.test.js`.

---

## 1. Backend Test Suite (25 Files — Sandboxed)

**Command Log:** `task-2194.log` (`Command exited with code 0`, duration `1m54s`, `0` `FAILED:` matches)

| Test File | Passed | Failed | Skipped | Notes |
|---|---:|---:|---:|---|
| `aiIntegration.test.js` | 4 | 0 | 0 | |
| `aiOperator.test.js` | 5 | 0 | 0 | |
| `aiUnit.test.js` | 3 | 0 | 0 | |
| `appFeatures.test.js` | 4 | 0 | 0 | |
| `cors.test.js` | 2 | 0 | 0 | |
| `googleMeet.test.js` | 5 | 0 | 0 | |
| `openaiIntegration.test.js` | 5 | 0 | 0 | |
| `phase1ReliabilityAndRbac.test.js` | 4 | 0 | 0 | `search_alerts` enum passing |
| `phase2WorkflowsAndFreeBusy.test.js` | 4 | 0 | 0 | Fixed date collision (`2027-01-15`/`16`) |
| `phase3IncidentsAndIntelligence.test.js` | 6 | 0 | 0 | MoM calculation passing |
| `phase4AutomationEngine.test.js` | 5 | 0 | 0 | |
| `phase6ASecurityHardening.test.js` | 10 | 0 | 0 | |
| `phase7EnterpriseOperatorRepair.test.js` | 5 | 0 | 0 | |
| `phase8MeetingAutomation.test.js` | 3 | 0 | 0 | |
| `phase9GoogleOAuthErrorHandling.test.js` | 3 | 0 | 0 | |
| `phase10RealtimeNotificationsAndSummons.test.js` | 3 | 0 | 0 | Fixed UTC-vs-local midnight bug |
| `phase11NluAndContentIntelligence.test.js` | 6 | 0 | 0 | |
| `phase12UniversalIntelligenceScorecard.test.js` | 3 | 0 | 0 | |
| `phase13GeminiIntegration.test.js` | 2 | 0 | 1 | Live Gemini test skipped in sandbox |
| `phase14VoiceSummon.test.js` | 3 | 0 | 0 | |
| `phase15VoiceTasks.test.js` | 2 | 0 | 0 | |
| `phase16SpeechRecognition.test.js` | 3 | 0 | 0 | |
| `phase17OverhaulVerification.test.js` | 5 | 0 | 0 | |
| `phase18AiArchitectureRestoration.test.js` | 6 | 0 | 1 | Live test skipped in sandbox (see §2) |
| `phase19MultiActionReliability.test.js` | 3 | 0 | 2 | Live tests skipped in sandbox (see §2) |
| **Total (25 files)** | **106** | **0** | **4** | **110 total tests** |

---

## 2. Live Gemini Verification (`RUN_LIVE_GEMINI=true`)

**Command:** `cd backend; $env:RUN_LIVE_GEMINI='true'; node tests/phase18AiArchitectureRestoration.test.js; node tests/phase19MultiActionReliability.test.js` (`BypassSandbox: true`)

| Suite | Passed | Failed | Skipped | Duration | Live Provider Evidence |
|---|---:|---:|---:|---:|---|
| `phase18AiArchitectureRestoration.test.js` | 7 | 0 | 0 | `5025.55 ms` | Live Gemini function calling test: `3485.44 ms` |
| `phase19MultiActionReliability.test.js` | 5 | 0 | 0 | `8908.02 ms` | Live Gemini W8: `2107.24 ms`; Live Gemini Compound Task+Meeting: `5771.05 ms` |

---

## 3. Frontend Test Suite & Build

- **Jest Suite:** `cd frontend; npm test -- --watchAll=false`
  - **Suites:** `8/8` passed
  - **Tests:** `35/35` passed
  - **Duration:** `5.491 s`
- **Production Build:**
  - `main.js`: `265.3 kB` (gzip)
  - `main.css`: `19.87 kB` (gzip)
  - **Warnings:** `0`
  - *Note:* Verified prior to the backend-only edit to `backend/services/ai/chatOrchestrator.js`; no frontend files were modified afterward.

---

## 4. Browser Web Vitals & Untested Areas

| Metric / Check | Status | Reason |
|---|---|---|
| `FCP`, `LCP`, `CLS`, `TBT`, `INP` | **NOT TESTED** | `webview_browser` does not support `page.evaluate()` |
| Render Persistent Disk Restart | **NOT TESTED** | Requires live Render deployment environment |
| `phase13GeminiIntegration.test.js` live case | **SKIPPED (1)** | Not re-run with `RUN_LIVE_GEMINI=true` in Phase 20 |
