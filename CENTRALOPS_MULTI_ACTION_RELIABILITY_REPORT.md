# CENTRALOPS — MULTI-ACTION REASONING & EXECUTION RELIABILITY REPORT

**Date:** 2026-12-21  
**Target Defect:** W8 (`"Create two tasks for the release. Assign UI polish to Ananya and API docs to Vikram."` — Gemini previously emitted only 1 `create_task` call).

---

## 1. Root Cause Analysis

1. **Missing Multi-Action System Prompt Directive (`backend/services/ai/aiProvider.js`):**
   - `buildSystemPrompt()` did not instruct the LLM to emit all requested function calls together in parallel when a single user prompt asks for multiple tasks, updates, or compound actions.
2. **Missing Plan Completeness Validation (`backend/services/ai/chatOrchestrator.js`):**
   - When the LLM returned 1 `functionCall` for a multi-action prompt, `chatOrchestrator` immediately passed that single call to `prepareOperatorPlan` and returned `operator_action_proposed` without checking whether the requested action count, distinct named assignees, or compound modules (e.g., task + meeting) were completely represented.
3. **Unseeded Assignee in Original W8 Prompt (`Vikram`) + `operatorPlanner.js` Per-Part Deadline Bug:**
   - In the seeded Nexora database, `"Vikram"` did not exist (Engineering employees are Ananya Menon, Kabir Sethi, Aditya Pillai, Karthik Jain, Diya Nair), contributing to the LLM dropping the unresolved assignee.
   - In `operatorPlanner.js`, trailing `by <date>.` on the final clause of a 3-task list (`"Query tuning to Aditya by Friday."`) failed to strip the trailing period before matching `to <Assignee>`.

---

## 2. Implemented Architectural Fixes

1. **Multi-Action Completeness Directive (`backend/services/ai/aiProvider.js`):**
   - Added Rule #7 (`MULTI-ACTION COMPLETENESS`) to `buildSystemPrompt()` instructing the LLM to emit all requested function calls together without omitting any requested item or assignee.
2. **Plan Completeness Validator & Corrective Recovery Loop (`backend/services/ai/chatOrchestrator.js`):**
   - Added `assessMultiActionCompleteness(userMessage, plannedSteps, data)` checking:
     - Explicit action counts (`two|2|three|3|four|4|both` tasks/meetings).
     - Distinct employees named in the prompt vs assignees covered in planned mutations.
     - Compound cross-module requests (e.g., `create_task` + `schedule_meeting`).
   - Added `deduplicatePlannedSteps()` and an `accumulatedMutatingCalls` recovery loop (up to `2` corrective retries): if the LLM omits a requested action, `chatOrchestrator` retains the already-proposed mutating steps without executing them, sends an `incomplete_plan` feedback turn to the LLM asking only for the missing calls, merges & deduplicates all steps, and builds one unified `pendingAction` confirmation card (or surfaces `incompletePlanHints` warnings if still incomplete).
3. **Structured Execution Completeness Tracking (`backend/services/ai/chatOrchestrator.js`):**
   - Both `pendingAction` proposals and `confirmPendingAction` responses now attach `executionCompleteness` (`{ requestedActions, plannedActions, approvedActions, executedActions, verifiedActions, failedOrOmittedActions, isComplete }`).
   - If `incompletePlanHints` or `partialFailure` is present, `confirmPendingAction` sets heading `### Workflow Partially Completed` and lists `Omitted/Incomplete Actions`—never reporting full success when any requested action was omitted or failed.
4. **Per-Clause Deadline Parsing (`backend/services/ai/operatorPlanner.js`):**
   - Stripped trailing `[.!]+$` before extracting per-clause deadlines (`by Friday`, `tomorrow`, etc.) in multi-task decomposition.

---

## 3. Safety & Confirmation Guarantees Preserved
- **RBAC:** Every planned step passes `actionRegistry.assertAuthorized()` and `scopedContextService` scope checks.
- **Confirmation Gate:** Consequential mutations never execute before explicit user confirmation (`confirmPendingAction`).
- **Idempotency & Partial Failure Reporting:** `deduplicatePlannedSteps` prevents duplicate steps across recovery turns, `confirmationId` prevents replay, and `confirmPendingAction` reports completed vs failed steps individually.
