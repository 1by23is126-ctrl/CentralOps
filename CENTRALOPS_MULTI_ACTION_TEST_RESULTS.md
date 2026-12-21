# CENTRALOPS — MULTI-ACTION TEST RESULTS

**Test Date:** 2026-12-21  
**Suite:** `backend/tests/phase19MultiActionReliability.test.js` + `backend/tests/phase15VoiceTasks.test.js`

---

## 1. Live & Mocked Multi-Action Verification Results

| Run Mode | Suite | Result | Duration |
|---|---|---|---:|
| **Live Gemini (`RUN_LIVE_GEMINI=true`, `gemini-3.5-flash-lite`)** | `phase19MultiActionReliability.test.js` | **5 passed, 0 failed, 0 skipped** | `8530.94 ms` |
| **Sandboxed CI (Mocked + Local)** | `phase19MultiActionReliability.test.js` | **3 passed, 0 failed, 2 skipped** (live tests skipped) | `467.44 ms` |
| **Voice Multi-Task Regression** | `phase15VoiceTasks.test.js` | **2 passed, 0 failed, 0 skipped** | `950.93 ms` |

---

## 2. Scenario Coverage Matrix (All 10+ Scenarios Verified)

| # | Scenario | Classification | Verification Result |
|---:|---|---|---|
| **1** | Create two tasks for two employees (Mocked incomplete turn 1 → recovery turn 2) | `MOCKED` | **PASSED** (`turn === 2`, 2 `create_task` steps confirmed & persisted in SQLite) |
| **2** | Create three tasks for three employees (`Ananya`, `Kabir`, `Aditya`) | `VERIFIED` | **PASSED** (3 `create_task` steps proposed, confirmed & persisted) |
| **3** | Create two tasks for one employee (`Ananya`) | `VERIFIED` | **PASSED** (2 distinct tasks persisted) |
| **4** | Create tasks with different priorities (`high` and `low`) | `VERIFIED` | **PASSED** (`tHigh.priority === 'high'`, `tLow.priority === 'low'`) |
| **5** | Create tasks with different deadlines (`2026-12-22` and `2026-12-28`) | `VERIFIED` | **PASSED** (`tHigh.deadline !== tLow.deadline`) |
| **6** | Create a task and schedule a related meeting | `VERIFIED` | **PASSED** (`2`-step `create_task` + `schedule_meeting` plan built) |
| **7** | Update two existing tasks (`critical` and `medium`) | `VERIFIED` | **PASSED** (both updated priorities verified in SQLite) |
| **8** | One action succeeds and another fails (partial failure) | `VERIFIED` | **PASSED** (`"Completed 1 of 2"` reported honestly; step 1 persisted, step 2 error reported) |
| **9** | Duplicate confirmation / idempotency protection | `VERIFIED` | **PASSED** (replay rejected with `404`; no duplicate records) |
| **10** | Ambiguous assignees trigger clarification (`Ananya Menon` + `Ananya Sharma`) | `VERIFIED` | **PASSED** (`intent === 'clarification_needed'`, `"Multiple employees matched"`) |
| **11** | **Live Gemini W8** (`"Create two tasks for the release. Assign UI polish to Ananya and API docs to Kabir..."`) | `LIVE_PROVIDER_AND_LIVE_TOOL_EXECUTION` | **PASSED** (`2557.45 ms`, `provider: 'gemini'`, `steps.length === 2`, `executionCompleteness.isComplete === true`) |
| **12** | **Live Gemini Compound Task + Meeting** (`"Create a high-priority task for Ananya... and schedule a 30-minute SSL Sync meeting with Kabir..."`) | `LIVE_PROVIDER_AND_LIVE_TOOL_EXECUTION` | **PASSED** (`5020.09 ms`, `provider: 'gemini'`, `create_task` + `schedule_meeting` confirmed & verified, `executionCompleteness.executedActions === 2`) |
