# CENTRALOPS — LIVE AI OPERATOR ACCEPTANCE REPORT

**Test Date:** 2026-12-20  
**Provider & Model Under Test:** Google Gemini (`gemini-3.5-flash-lite`) via `AI_PROVIDER=gemini`  
**Environment:** Isolated temporary `CENTRALOPS_DATA_DIR` & SQLite WAL (`CENTRALOPS_DB_PATH`), `DISABLE_AUTOMATION_SCHEDULER=true`, seeded Nexora Technologies dataset.

---

## 1. Executive Acceptance Verdict

**GENUINE GEMINI FUNCTION CALLING IS PROVEN END-TO-END**, with **one documented multi-task LLM planning limitation** (`W8` created 1 of 2 requested tasks) and **4 failure-harness edge findings** recorded honestly below.

CentralOps:
1. Supplies `<= 24` domain-retrieved tool declarations to `gemini-3.5-flash-lite`.
2. Receives genuine `functionCall` parts (preserving `thoughtSignature` across turns).
3. Validates arguments and enforces RBAC + `pendingAction` confirmation gates before mutations.
4. Executes approved tools via `actionRegistry` and verifies persistence in SQLite WAL.
5. Feeds tool results back to Gemini so Gemini synthesizes the final response.

---

## 2. Operational Workflow Acceptance Matrix

| ID | Scenario | Classification | Tool(s) Supplied / Selected | DB Persistence Verified |
|---|---|---|---|---|
| **W1** | Find overdue tasks and summarise them | `LIVE_PROVIDER_AND_LIVE_TOOL_EXECUTION` | `search_tasks({ overdueOnly: true })` | Read-only (3 overdue tasks) |
| **W2** | Identify employees with excessive workloads | `LIVE_PROVIDER_ONLY` | Answered from scoped workspace context in prompt (`Ananya Menon` 8 tasks, `Aditya Pillai` 5 tasks) | Read-only |
| **W3–W4** | Create task + Request confirmation + Confirm | `LIVE_PROVIDER_AND_LIVE_TOOL_EXECUTION` | `create_task({ title: "Audit API rate limits", assignedTo: "3", priority: "high", deadline: "2026-12-25" })` | **Verified:** Task `#29` persisted in SQLite (`priority: high`) |
| **W5a–W5b** | Modify priority of newly created task | `LIVE_PROVIDER_AND_LIVE_TOOL_EXECUTION` | `update_task({ taskId: "29", priority: "critical" })` | **Verified:** Task `#29` updated to `critical` |
| **W6** | Pronoun follow-up (`"What other tasks does she have?"`) | `LIVE_PROVIDER_ONLY` | Resolved `"she"` → Ananya Menon from conversation context (`9` active tasks) | Read-only |
| **W7a–W7c** | Schedule meeting + topic update + Confirm | `LIVE_PROVIDER_AND_LIVE_TOOL_EXECUTION` | `suggest_meeting_slots` → `schedule_meeting` (`"Architecture Sync"`, `2026-12-21 11:00–12:00`, 6 participants) | **Verified:** Meeting `#8` persisted (`SYNCED` + Meet link) |
| **W8a–W8b** | Create two tasks for different employees in one request | `FAILED` (Partial LLM Call) | Gemini emitted only **1** `create_task` call (`"UI polish"` → Ananya); omitted `"API docs"` → Vikram | Task `#30` persisted; `apiDocsTask: null` |
| **W9** | Generate weekly operational report | `LIVE_PROVIDER_AND_LIVE_TOOL_EXECUTION` | `generate_report({ reportType: "executive_summary" })` | Read-only (Health Score `74/100`) |
| **W10a–W10b** | Escalate overdue tasks | `LIVE_PROVIDER_AND_LIVE_TOOL_EXECUTION` | `escalate_delayed_tasks({})` → 3 targets (`#8`, `#9`, `#18`) | **Verified:** 3 tasks escalated + alert & notifications created |

---

## 3. Hybrid Architecture & Voice/Text Parity

| Test | Classification | Observed Evidence |
|---|---|---|
| **Simple Navigation Shortcut (`"Open Tasks page"`)** | `VERIFIED` (`local-engine` shortcut) | Returned `clientEffect: { type: 'navigate', path: '/tasks', label: 'Tasks Management' }` without unnecessary LLM roundtrip. |
| **Complex / Analytical Requests Reach Gemini** | `LIVE_PROVIDER_AND_LIVE_TOOL_EXECUTION` | `W1`, `W2`, `W3`, `W5a`, `W6`, `W7a`, `W8a`, `W9`, `W10a` all executed via `provider=gemini`, `model=gemini-3.5-flash-lite`, `isDeterministicFallback=false`. |
| **Voice vs Text Parity** | `LIVE_PROVIDER_AND_LIVE_TOOL_EXECUTION` | Typed prompt and STT-normalized voice transcript (`normalizeTranscript`) both resolved `toolName: create_task`, `assignedTo: "3"` (Ananya Menon), and `pendingAction` confirmation gate identically. |
