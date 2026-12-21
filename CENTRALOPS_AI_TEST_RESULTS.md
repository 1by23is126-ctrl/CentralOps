# CENTRALOPS — AI TEST RESULTS

**Verification Date:** 2026-12-20

---

## 1. Phase 18 AI Restoration Suite (`backend/tests/phase18AiArchitectureRestoration.test.js`)

- **Live Gemini Run (`RUN_LIVE_GEMINI=true`):** **7 passed, 0 failed** (`5745.30 ms`)
  - Test 1: All 109 admin tools & 35 employee tools pass Gemini & OpenAI schema validation (`0` empty, `0` issues).
  - Test 2: Domain tool retrieval caps declarations `<= 24` and selects correct domain tools.
  - Test 3: Hybrid routing sends analytical & multi-step queries through mocked Gemini tool loop (`>= 2` turns, `<= 24` tools) with confirmation gate.
  - Test 4: Clarification guard prevents `"Confirm"` from becoming a meeting title; `"she"` filters Ananya tasks.
  - Test 5: Provider failure visibility throws `INVALID_API_KEY` and exposes error state on `GET /api/ai/diagnostics` (admin/manager only; employee `403`).
  - Test 6: **105 natural-language scenarios** across retrieval, analytics, mutations, RBAC, and edge cases (`105/105` resolved; employee RBAC boundary enforced).
  - Test 7: **Live Gemini provider (`gemini-3.5-flash-lite`)** executed end-to-end (`1951.60 ms`, `provider: 'gemini'`).
- **Sandboxed CI Run:** **6 passed, 0 failed, 1 skipped** (live network test skipped without `RUN_LIVE_GEMINI=true`).

---

## 2. Full Backend AI Regression Suites (Post-Restoration)

| Test Suite | Total | Passed | Failed | Skipped | Duration |
|---|---:|---:|---:|---:|---|
| `aiIntegration.test.js` | 4 | 4 | 0 | 0 | `4348.93 ms` |
| `aiOperator.test.js` | 5 | 5 | 0 | 0 | `1539.91 ms` |
| `aiUnit.test.js` | 3 | 3 | 0 | 0 | `445.05 ms` |
| `phase7EnterpriseOperatorRepair.test.js` | 5 | 5 | 0 | 0 | `1025.97 ms` |
| `phase10RealtimeNotificationsAndSummons.test.js` | 3 | 3 | 0 | 0 | `1271.73 ms` |
| `phase11NluAndContentIntelligence.test.js` | 6 | 6 | 0 | 0 | `338.64 ms` |
| `phase12UniversalIntelligenceScorecard.test.js` | 3 | 3 | 0 | 0 | `493.33 ms` |
| `phase13GeminiIntegration.test.js` | 3 | 2 | 0 | 1 | `1497.09 ms` |
| `phase14VoiceSummon.test.js` | 3 | 3 | 0 | 0 | `1105.66 ms` |
| `phase15VoiceTasks.test.js` | 2 | 2 | 0 | 0 | `680.71 ms` |
| `phase16SpeechRecognition.test.js` | 3 | 3 | 0 | 0 | `1043.63 ms` |
| `phase17OverhaulVerification.test.js` | 5 | 5 | 0 | 0 | `816.62 ms` |
| `phase18AiArchitectureRestoration.test.js` (live) | 7 | 7 | 0 | 0 | `5745.30 ms` |
| **Total** | **52** | **51** | **0** | **1** | — |

---

## 3. Frontend Voice & AI Operator Tests
- `cd frontend; npm test -- --watchAll=false --testPathPattern=aiVoiceOperator`: **1/1 suite passed, 3/3 tests passed** (`4.085 s`), verifying speech recognition transcript population, two-step Enter voice control, and multi-step confirmation cards.
