# CENTRALOPS — TEST RESULTS

**Verification Date:** 2026-12-20  
**Environment:** Windows, Node `v24.15.0` (`node:sqlite`), React Scripts / Jest

---

## 1. Backend Test Suite (23 Files)

Executed sequentially per file via `node tests/<file>.test.js` (`DISABLE_AUTOMATION_SCHEDULER=true` in test suites):

| Test File | Total | Passed | Failed | Skipped | Notes |
|---|---:|---:|---:|---:|---|
| `aiIntegration.test.js` | 4 | 4 | 0 | 0 | Verified after `operatorPlanner.js` regex refinement |
| `aiOperator.test.js` | 5 | 5 | 0 | 0 | — |
| `aiUnit.test.js` | 3 | 3 | 0 | 0 | — |
| `appFeatures.test.js` | 4 | 4 | 0 | 0 | — |
| `cors.test.js` | 2 | 2 | 0 | 0 | — |
| `googleMeet.test.js` | 5 | 5 | 0 | 0 | Verified after `seedDatabase.js` SQLite sync fix |
| `openaiIntegration.test.js` | 5 | 5 | 0 | 0 | — |
| `phase1ReliabilityAndRbac.test.js` | 4 | 4 | 0 | 0 | — |
| `phase2WorkflowsAndFreeBusy.test.js` | 4 | 4 | 0 | 0 | — |
| `phase3IncidentsAndIntelligence.test.js` | 6 | 6 | 0 | 0 | — |
| `phase4AutomationEngine.test.js` | 5 | 5 | 0 | 0 | Verified after `automationStore.js` SQLite unification |
| `phase6ASecurityHardening.test.js` | 10 | 10 | 0 | 0 | Verified after `_checkSimulatedWriteFailure` fix |
| `phase7EnterpriseOperatorRepair.test.js` | 5 | 5 | 0 | 0 | — |
| `phase8MeetingAutomation.test.js` | 3 | 3 | 0 | 0 | — |
| `phase9GoogleOAuthErrorHandling.test.js` | 3 | 3 | 0 | 0 | — |
| `phase10RealtimeNotificationsAndSummons.test.js` | 3 | 3 | 0 | 0 | — |
| `phase11NluAndContentIntelligence.test.js` | 6 | 6 | 0 | 0 | — |
| `phase12UniversalIntelligenceScorecard.test.js` | 3 | 3 | 0 | 0 | — |
| `phase13GeminiIntegration.test.js` | 3 | 2 | 0 | 1 | Live Gemini API call skipped when `GEMINI_API_KEY` is absent in test env |
| `phase14VoiceSummon.test.js` | 3 | 3 | 0 | 0 | — |
| `phase15VoiceTasks.test.js` | 2 | 2 | 0 | 0 | — |
| `phase16SpeechRecognition.test.js` | 3 | 3 | 0 | 0 | — |
| `phase17OverhaulVerification.test.js` | 5 | 5 | 0 | 0 | New overhaul regression suite |
| **Total** | **98** | **97** | **0** | **1** | **0 failures across all 23 files** |

---

## 2. Frontend Test Suite (`cd frontend; npm test -- --watchAll=false`)

- **Test Suites:** `8 passed, 8 total`
- **Tests:** `35 passed, 35 total` (previously `quickActions.test.js` failed due to missing `NotificationContext` mock; now `5/5` pass)
- **Duration:** `7.089 s`

---

## 3. Production Frontend Build (`cd frontend; npm run build`)

- **Status:** `Compiled successfully.` (**0 errors, 0 warnings**)
- **Initial Main JS (gzip):** `265.31 kB` (split across 17 lazy route chunks)
- **Main CSS (gzip):** `19.87 kB`
