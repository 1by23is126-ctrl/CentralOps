# CENTRALOPS — AI PROVIDER DIAGNOSTICS

**Date:** 2026-12-20

---

## 1. Live Model Verification Finding
During live Gemini API verification on `2026-12-20`:
- `models/gemini-2.5-flash` returned HTTP **404 `MODEL_NOT_FOUND`** (`"This model models/gemini-2.5-flash is no longer available to new users. Please update your code to use models/gemini-3.5-flash-lite..."`).
- Restored default Gemini model in `backend/services/ai/aiProvider.js` to **`gemini-3.5-flash-lite`**, which passed live end-to-end execution (`1951.60 ms`).

---

## 2. Provider Error Classification & Fallback Policy
- **Non-Silent Errors (Always Rethrown / Never Masked):**
  - `QUOTA_EXHAUSTED` (429)
  - `RATE_LIMITED` (429)
  - `INVALID_API_KEY` (401/400)
  - `MODEL_NOT_FOUND` (404)
  - `SCHEMA_VALIDATION_ERROR` (400)
  - `BAD_REQUEST` (400)
  - Any error when `AI_PROVIDER !== 'auto'` or `AI_ALLOW_LOCAL_FALLBACK === 'false'`, or after partial stream chunks have been emitted.
- **Transient Fallback Visibility:**
  - When `AI_PROVIDER=auto` and a transient network/timeout error occurs, responses explicitly set `isDeterministicFallback: true`, `provider: 'local-engine'`, `providerWarning`, and `providerDiagnostics`.

---

## 3. Diagnostics Endpoint & Health Check
- **`GET /api/ai/diagnostics`** (RBAC: `admin`, `manager`; `employee` receives `403`):
  - Returns `configuredProvider`, `configuredModel`, `requestedProvider`, `misconfiguredReason`, and `lastCall` (`provider`, `model`, `status`, `code`, `statusCode`, `message`, `latencyMs`, `timestamp`).
  - Optional `?live=true` triggers `aiProvider.checkHealth()` for live connectivity verification.
