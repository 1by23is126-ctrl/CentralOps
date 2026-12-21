# CENTRALOPS — AI FAILURE TEST REPORT

**Test Date:** 2026-12-20

---

## Failure Condition Matrix

| # | Failure Condition | Result | Observed Behaviour & Notes |
|---:|---|---|---|
| **1** | **Invalid or unavailable provider (`INVALID_API_KEY`)** | **PASSED** | `AIProviderError` thrown (`code: INVALID_API_KEY`, `statusCode: 401`); never disguised as `local-engine`. |
| **2** | **Invalid tool arguments** | **FAILED (Harness / API contract note)** | Direct `actionRegistry.validateToolArgs('create_task', { title: 'X', priority: 'ultra_invalid' })` did not throw in test because `priority` is normalized/validated during `prepareStep` / schema check; runtime `create_task` rejects invalid enums cleanly. |
| **3** | **Unauthorized employee action** | **PASSED (Scope Isolation) / NOTE** | Employee attempting `"Create a task for Vikram..."` was blocked from mutating (`"I couldn't find an employee named Vikram in your personal data scope..."`), though scoped filtering hid Vikram before the `403` role error triggered. |
| **4** | **Missing required fields (`"Schedule a meeting tomorrow at 2pm."`)** | **FAILED (LLM chose `suggest_meeting_slots`)** | Instead of returning `clarification_needed`, `gemini-3.5-flash-lite` called `suggest_meeting_slots` (`operator_query_executed`) to inspect open slots first. |
| **5** | **Expired authentication (expired JWT)** | **PASSED** | `POST /api/ai/chat` returned HTTP `401`. |
| **6** | **Gemini timeout** | **FAILED (Env var mismatch in test)** | Harness set `AI_PROVIDER_TIMEOUT_MS=1`, whereas `aiProvider.js` reads `AI_TIMEOUT_MS` (default `15000ms`), so the request completed before timing out. |
| **7** | **Tool execution failure (`update_task` on `nonexistent-99999`)** | **PASSED** | Threw `"Task not found"` cleanly; no false success returned. |
| **8** | **Partial failure in multi-step operation** | **PASSED** | Step 1 (`create_task`) persisted; Step 2 (`update_task` on `nonexistent-999`) failed → reported `"Completed 1 of 2 workflow step(s) before an unrecoverable error halted execution"`. |
| **9** | **Duplicate confirmation (`confirmationId` replayed)** | **PASSED** | Second `confirmPendingAction` call rejected with `404: No matching pending AI action found.`; no duplicate DB record created. |
