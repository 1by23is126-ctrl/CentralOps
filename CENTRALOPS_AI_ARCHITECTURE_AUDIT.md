# CENTRALOPS AI — DEEP TECHNICAL ARCHITECTURE AUDIT

**Audit Scope**: Read-only technical investigation of `backend/services/ai/*`, `aiProvider.js`, `actionRegistry.js`, `operatorPlanner.js`, `semanticIntentService.js`, `chatOrchestrator.js`, and a live 22-command empirical probe in an isolated temporary `CENTRALOPS_DATA_DIR`.

---

## 1. Executive Conclusion

**CentralOps AI is currently a deterministic, rule- and regex-based command engine with an optional LLM synthesis/fallback layer — NOT an LLM-powered autonomous operations assistant.**

In our 22-command probe:
- **68.2% (15/22)** of commands were matched and routed **purely deterministically** by `operatorPlanner.js` (regex/keyword rules) and `ambiguity-guard`, **bypassing the LLM tool-calling loop completely**.
- **31.8% (7/22)** reached `aiProvider.generate()`, failed upstream (or in live production hit Gemini's `400 INVALID_ARGUMENT` schema error), and **silently fell back** to `resolveGroundedAnswerLocally()` (`local-engine` / `centralops-grounded-v2`).
- **0% (0/22)** were dynamically planned or executed via live LLM function calling.

---

## 2. Configured AI Providers & Models

Inspected in `backend/services/ai/aiProvider.js` (`AIProviderManager.getConfig()`):

| Subsystem | Provider ID | Default Model | Selection / Priority Logic |
|---|---|---|---|
| **Primary LLM (`auto`)** | `gemini` | `gemini-3.5-flash-lite` | Prioritized first in `AI_PROVIDER=auto` when `GEMINI_API_KEY` is set |
| **Secondary LLM** | `openai` | `gpt-4o-mini` | Used when `OPENAI_API_KEY` is set (and Gemini unset or `AI_PROVIDER=openai`) |
| **Local LLM** | `ollama` | `llama3.1` | Used when `OLLAMA_BASE_URL` + `OLLAMA_MODEL` are set |
| **Built-in Fallback** | `local-engine` | `centralops-grounded-v2` | Deterministic regex/template engine (`resolveGroundedAnswerLocally`) |
| **Speech-to-Text (`auto`)** | `deepgram` / `whisper` / `gemini` / `browser-fallback` | `nova-2` / `whisper-1` / `gemini-2.5-flash` | `speechToTextService.js` (`en-IN` default) |

---

## 3. Registered Tools & Schema Inventory

Inspected via `aiToolService.registry` (`Array.from(registry.tools.values())`):
- **Total Registered Tools**: **109** (`admin`), **35** (`employee`).
- **Schema Completeness Finding**:
  - **58 of 109 tools (53.2%) have completely empty parameter schemas (`properties: {}`)** (e.g., `run_task_risk_analysis`, `remove_team_member`, `delete_team`, `get_task_details`, `find_most_urgent_task`, `create_subtasks_from_breakdown`, `apply_priority_recommendations`, `escalate_delayed_tasks`, `delete_notification`, `list_automation_rules`, `inspect_automation_runs`). These tools rely on `operatorPlanner.js` regex matching + `promptText` parsing rather than structured LLM function-calling arguments.
  - **51 of 109 tools (46.8%)** declare typed `parameters.properties`.
  - **1 tool (`create_automation_rule`, index 100)** declares `actions: { type: 'array' }` **without `items`**.
- **Tool Modules (9)**:
  1. `workforceAndTaskTools.js` (`create_employee`, `update_employee`, `deactivate_employee`, `create_task`, `assign_task`, `update_task_status`, `update_task`, `delete_task`, `breakdown_task`, `recommend_task_assignee`, `run_task_risk_analysis`, `create_team`, `add_team_member`, `remove_team_member`, `delete_team`)
  2. `workforceTaskExtendedTools.js` (`search_employees`, `get_employee_stats`, `get_employee_performance`, `find_inactive_employees`, `compare_workloads_and_capacity`, `search_tasks`, `get_task_details`, `find_most_urgent_task`, `create_subtasks_from_breakdown`, `apply_priority_recommendations`, `escalate_delayed_tasks`, `remind_task_owners`, `redistribute_workload`, `update_team`, `get_team_progress`, `assign_employee_to_project`)
  3. `meetingAndAlertTools.js` & `meetingAlertExtendedTools.js` (scheduling, rescheduling, cancelling, FreeBusy, notes/decisions/action items, incidents, alerts, announcements)
  4. `operationsAndPlatformTools.js` & `platformExtendedTools.js` (navigation, daily attention digest, compliance, interviews, audit logs, analytics, reports)
  5. `incidentAndIntelligenceTools.js` (incident SLA, risk, intelligence)
  6. `automationTools.js` (index **100**: `create_automation_rule`, plus toggle/list/run)
  7. `summonAndReminderTools.js` (`summon_employee`, `get_summon_status`, `update_summon`, `cancel_summon`, `create_smart_reminder`)

---

## 4. Investigation of the 12 Core Architectural Questions

1. **Every AI provider & model configured**: See Section 2 (`gemini` / `gemini-3.5-flash-lite`, `openai` / `gpt-4o-mini`, `ollama` / `llama3.1`, `local-engine` / `centralops-grounded-v2`).
2. **Every registered tool & schema**: 109 admin tools / 35 employee tools in `actionRegistry.js`, each with `parameters` JSON schema, `allowedRoles`, `kind` (`query` | `mutation`), `requiresConfirmation`, and `prepare`/`execute` hooks.
3. **Why Gemini function calling fails**:
   - In live testing on `/ai-assistant`, Gemini rejected `tools[0]` with:
     `400 INVALID_ARGUMENT: Unknown name "items" at 'tools[0].function_declarations[100].parameters.properties[1].value.properties[actions]': Proto field is not repeating, cannot start list.`
   - Tool index **100** is `create_automation_rule` (`automationTools.js`). Sending all 109 tool schemas in one `functionDeclarations` array exposes schema fields that violate Google Gemini's strict `Schema` protobuf rules (specifically `actions` / nested `items`), causing every LLM tool-calling request to fail before inference.
4. **Does `local-engine` fallback activate silently?**
   - **Yes.** In `chatOrchestrator.js` (lines 1721–1745), when `AI_PROVIDER=auto` and Gemini fails with `AI_PROVIDER_ERROR` (like `400 INVALID_ARGUMENT` or `NETWORK_ERROR`), `chatOrchestrator` catches the error—only rethrowing `QUOTA_EXHAUSTED`, `RATE_LIMITED`, `INVALID_API_KEY`, or `MODEL_NOT_FOUND`—sets an internal `providerWarning`, and silently executes `resolveGroundedAnswerLocally()` as `provider: "local-engine"`.
5. **What percentage of supported commands require deterministic matching?**
   - In practice, **~70–100%** of commands rely on deterministic matching: `operatorPlanner.js` intercepts **68.2% (15/22)** before the LLM is ever called, and the remaining **31.8% (7/22)** fell back to `resolveGroundedAnswerLocally()` because Gemini failed.
6. **Is multi-step reasoning genuinely performed by the LLM?**
   - **No** in normal operation. Multi-step workflows (`"Create two tasks... Assign X to A and Y to B"`) are decomposed by `operatorPlanner.js` (`splitIntoWorkflowClauses` + `expandMultiTaskInstructions`), not by the LLM. The LLM tool loop (`MAX_LLM_TOOL_STEPS = 5`) only runs when `operatorPlanner` returns 0 steps or `hasDependentQueryBeforeMutation` is true—and currently fails on Gemini due to the schema error.
7. **Can the assistant dynamically discover and select tools?**
   - In theory, `getLLMToolSchemas(user)` passes 109 schemas to the LLM; in reality, `operatorPlanner.js` overrides tool selection via regex for most prompts, and Gemini rejects the 109-tool payload with `400 INVALID_ARGUMENT`.
8. **Is conversation context maintained correctly?**
   - **Partially.** `conversationService.js` persists `messages`, `pendingAction`, `pendingClarification`, `workingState`, and `memoryContext` (`lastTaskIds`, `lastMeetingIds`, `lastEmployeeIds`, `lastSummonIds`). However, `clarification_needed` can trap a subsequent `"Confirm"` as a literal slot answer (observed in Cmd #7–9, where `"Confirm"` became the meeting title!).
9. **Do follow-up instructions resolve references correctly?**
   - **Inconsistent.** `"Make it critical priority"` (Cmd #4) and `"Has she acknowledged?"` (Cmd #19) resolved `lastTaskIds` and `lastSummonIds` accurately. However, `"What other tasks does she have?"` (Cmd #6) routed to `search_tasks` without filtering by `memoryContext.lastEmployeeIds[0]`, returning all 29 tasks instead of Ananya's tasks.
10. **Are AI-generated plans validated before execution?**
    - **Yes.** `actionRegistry.prepareStep()` and `validateArgs()` enforce `allowedRoles`, parameter types/enums, `scopedContextService` scope checks, and `pendingAction` confirmation gates for mutations.
11. **Is every operation verified against persistent data?**
    - **Yes for `actionRegistry` mutations.** `verifyPersistentExecution()` in `actionRegistry.js` + explicit `dbService.findById()` checks in `summonAndReminderTools.js` and `workforceAndTaskTools.js` verify records exist (or were deleted) in storage after execution.
12. **Can the system recover from failed or partially completed operations?**
    - **Yes.** `actionRegistry.js` implements idempotent retries (up to 3 attempts on transient errors), per-tool timeouts (`AI_TOOL_TIMEOUT_MS`), structured failure diagnosis (`diagnoseExecutionFailure`), and partial multi-step reporting (`executeConfirmedPendingAction` reports step-by-step succeeded/failed counts).

---

## 5. Empirical 22-Command Architecture Probe Results

**Environment**: Isolated temp `CENTRALOPS_DATA_DIR`, `AI_PROVIDER=auto`, configured active provider `gemini` (`gemini-3.5-flash-lite`), `109` admin tools / `35` employee tools.

| # | User Command | Role | Planned Engine / Tools | Actual Provider & Model | Intent / Outcome | Verification & Notes |
|---:|---|---|---|---|---|---|
| 1 | `Show me all overdue tasks.` | admin | `resolveGroundedAnswerLocally` (LLM failed → silent fallback) | `local-engine` (`centralops-grounded-v2`) | `task_query` — Listed 3 overdue tasks | Accurate DB count (3), but bypassed LLM via silent fallback |
| 2 | `Assign Ananya a high-priority task to complete the authentication module by Monday.` | admin | `operatorPlanner` → `create_task` | `local-engine` (`centralops-grounded-v2`) | `operator_action_proposed` (`pendingAction: create_task`) | Deterministic plan; awaits confirmation |
| 3 | `Confirm` | admin | `operatorPlanner` → `confirmPendingAction` | `confirmPendingAction` | Executed `create_task` → Task #29 persisted | Verified in DB (`tasks.json` + notification) |
| 4 | `Make it critical priority.` | admin | `operatorPlanner` → `update_task` | `local-engine` (`centralops-grounded-v2`) | `operator_action_proposed` (`update_task` on #29) | Resolved `"it"` via `lastTaskIds` |
| 5 | `Confirm` | admin | `operatorPlanner` → `confirmPendingAction` | `confirmPendingAction` | Executed `update_task` → #29 updated to `critical` | Verified in DB |
| 6 | `What other tasks does she have?` | admin | `operatorPlanner` → `search_tasks` | `local-engine` (`centralops-grounded-v2`) | `operator_query_executed` — **Returned 29 total tasks** | **BUG**: `"she"` not resolved from `lastEmployeeIds`; unfiltered list returned |
| 7 | `Schedule a meeting with the Engineering team tomorrow at 11am.` | admin | `operatorPlanner` → `schedule_meeting` | `local-engine` (`centralops-grounded-v2`) | `clarification_needed` (`"What should the meeting be about?"`) | Correctly asked for missing topic |
| 8 | `Confirm` | admin | `operatorPlanner` (`resolveClarificationTurn`) | `local-engine` (`centralops-grounded-v2`) | `clarification_needed` (`duration` for **`"Confirm"`**) | **BUG**: Treated `"Confirm"` as the meeting title! |
| 9 | `Change it to 45 minutes.` | admin | `operatorPlanner` (`resolveClarificationTurn`) | `local-engine` (`centralops-grounded-v2`) | `operator_action_proposed` — Schedule **`"Confirm"`** (45m) | **BUG**: Carried `"Confirm"` forward as meeting title |
| 10 | `Find employees who are overloaded.` | admin | `resolveGroundedAnswerLocally` (LLM fallback) | `local-engine` (`centralops-grounded-v2`) | `active_employees` (`15 active employee(s)`) | **GAP**: Returned headcount table instead of overload analysis |
| 11 | `Summarise the current status of all projects.` | admin | `resolveGroundedAnswerLocally` (LLM fallback) | `local-engine` (`centralops-grounded-v2`) | `general_briefing` (`Operations Health Score: 70/100`) | **GAP**: Generic org briefing instead of project-by-project summary |
| 12 | `Create an incident for the production API failure.` | admin | `operatorPlanner` → `create_incident` | `local-engine` (`centralops-grounded-v2`) | `operator_action_proposed` (`"the production API failure."`) | Logged with raw uncleaned phrase as title |
| 13 | `Confirm` | admin | `operatorPlanner` → `confirmPendingAction` | `confirmPendingAction` | Executed `create_incident` → Incident #8 logged | Verified in DB |
| 14 | `Prepare a weekly management report.` | admin | `resolveGroundedAnswerLocally` (LLM fallback) | `local-engine` (`centralops-grounded-v2`) | `performance_report` — Generated Weekly Ops Report | Traceable real metrics |
| 15 | `Escalate the overdue tasks to their respective managers.` | admin | `resolveGroundedAnswerLocally` (LLM fallback) | `local-engine` (`centralops-grounded-v2`) | `task_query` — Listed 3 overdue tasks | **BUG**: Failed to match `escalate_delayed_tasks` (`overdue` vs `delayed`), did not escalate |
| 16 | `Schedul meeting tommorow with dev team.` | admin | `nlNormalizer` + `operatorPlanner` | `local-engine` (`centralops-grounded-v2`) | `operator_action_proposed` (`schedule_meeting`) | Handled typos (`Schedul`, `tommorow`, `dev team`) |
| 17 | `Schedule something with IT guys sometime next week.` | admin | `semanticIntentService` (`ambiguity-guard`) | `ambiguity-guard` | `clarification_needed` (asks which day/time) | Correctly refused to guess `"sometime next week"` |
| 18 | `Call Ananya. I need her in my office immediately.` | admin | `operatorPlanner` → `summon_employee` | `local-engine` (`centralops-grounded-v2`) | `operator_query_executed` — Summon dispatched | Verified persistent summon + notification |
| 19 | `Has she acknowledged?` | admin | `operatorPlanner` → `get_summon_status` | `local-engine` (`centralops-grounded-v2`) | `operator_query_executed` — `"sending"` @ `My Office` | Resolved `"she"` via `lastSummonIds` |
| 20 | `Create two tasks for the release. Assign UI polish to Ananya and API docs to Vikram. All should be completed by Friday.` | admin | `operatorPlanner` (`expandMultiTaskInstructions`) → `create_task` x2 | `local-engine` (`centralops-grounded-v2`) | `operator_multistep_proposed` (2 `create_task` steps) | Deterministic regex split, not LLM planning |
| 21 | `Create a task for Vikram to fix staging by Friday.` | employee | `operatorPlanner` → `create_task` → RBAC check | `local-engine` (`centralops-grounded-v2`) | `rbac_boundary` — Denied (`EMPLOYEE` cannot `create_task`) | RBAC strictly enforced |
| 22 | `Compare Engineering workload and suggest who can take an urgent deployment task.` | admin | `resolveGroundedAnswerLocally` (LLM fallback) | `local-engine` (`centralops-grounded-v2`) | `project_detail` (`Project Overview: Engineering`) | **BUG**: Misrouted away from `compare_workloads_and_capacity` |

---

## 6. Summary Verdict & Immediate Remediation Priorities

1. **Architecture Verdict**: CentralOps has **enterprise-grade safety rails** (`actionRegistry` RBAC, confirmation gates, persistence verification, audit logging), **but its intelligence layer is primarily a deterministic regex/heuristic engine (`operatorPlanner.js` + `resolveGroundedAnswerLocally`)** because `operatorPlanner` intercepts most requests before the LLM and Gemini's 109-tool payload fails schema validation.
2. **To become genuinely LLM-powered**:
   - **Fix Gemini tool schemas** (`create_automation_rule` `actions` array `items` + valid model ID `gemini-2.5-flash` instead of `gemini-3.5-flash-lite`) and filter tools per intent/domain instead of sending all 109 declarations on every turn.
   - **Stop silent `local-engine` fallback** masking `400` schema errors—surface schema/config errors in logs & diagnostics.
   - **Let the LLM plan ambiguous/complex queries** (like Cmd #6, #10, #11, #15, #22) instead of letting regex `resolveGroundedAnswerLocally` misclassify them, while keeping `actionRegistry` RBAC, confirmation gates, and `verifyPersistentExecution` as the deterministic safety boundary.
