# CENTRALOPS — AI RESTORATION BASELINE

**Date:** 2026-12-20  
**Reference Audit:** `CENTRALOPS_AI_ARCHITECTURE_AUDIT.md`

---

## 1. Existing AI Architecture Modules
- **Provider Layer:** `backend/services/ai/aiProvider.js` (`gemini`, `openai`, `ollama`, `local-engine`)
- **Tool Registry & Execution Safety:** `backend/services/ai/actionRegistry.js` (`ActionRegistry`, RBAC, `validateArgs`, `prepareStep`, `verifyPersistentExecution`)
- **Tool Catalog:** `backend/services/ai/aiToolService.js` + 9 modules in `backend/services/ai/tools/*.js`
- **Deterministic Planner:** `backend/services/ai/operatorPlanner.js` (`planOperatorActions`, `detectClauseTool`)
- **Semantic Pre-Analyzer:** `backend/services/ai/semanticIntentService.js` (`SemanticIntentService.analyze`)
- **Entity & NL Normalization:** `backend/services/ai/nlEntityResolver.js`, `backend/services/ai/nlNormalizer.js`, `backend/services/ai/scopedContextService.js`
- **Orchestrator & Memory:** `backend/services/ai/chatOrchestrator.js`, `backend/services/ai/conversationService.js`

---

## 2. Current Tool Inventory (109 Admin / 35 Employee)
- **Total Registered Tools:** **109** (`admin`), **35** (`employee`)
- **Tools with Empty Parameter Schemas (`properties: {}`):** **58 / 109 (53.2%)**
  - `run_task_risk_analysis`, `remove_team_member`, `delete_team`, `get_employee_stats`, `find_inactive_employees`, `compare_workloads_and_capacity`, `get_task_details`, `find_most_urgent_task`, `create_subtasks_from_breakdown`, `apply_priority_recommendations`, `escalate_delayed_tasks`, `remind_task_owners`, `redistribute_workload`, `update_team`, `get_team_progress`, `delete_meeting`, `retry_meeting_calendar_sync`, `check_google_calendar_status`, `get_meeting_prep`, `acknowledge_alert`, `resolve_alert`, `delete_alert`, `scan_predictive_alerts`, `search_meetings`, `complete_meeting`, `analyze_meeting_notes`, `update_meeting_action_item`, `convert_meeting_actions_to_tasks`, `backfill_google_meet_links`, `search_alerts`, `notify_users`, `sync_google_calendar_events`, `list_available_operations`, `acknowledge_policy`, `delete_policy`, `run_compliance_audit`, `update_interview`, `add_interview_feedback`, `delete_interview`, `get_priority_queue`, `get_analytics_summary`, `generate_report`, `draft_operational_brief`, `list_notifications`, `mark_notifications_read`, `update_my_profile`, `navigate_to_entity`, `get_daily_attention_digest`, `get_my_compliance_status`, `run_compliance_check`, `update_policy`, `run_operations_scan`, `get_system_health`, `global_command_search`, `delete_notification`, `get_my_profile_and_activity`, `list_automation_rules`, `inspect_automation_runs`
- **Tools Relying on `promptText` Extraction:** **5**
  - `summon_employee`, `get_summon_status`, `update_summon`, `cancel_summon`, `create_smart_reminder`
- **Employee-Visible Tools (35):**
  - `update_task_status`, `update_task`, `search_tasks`, `get_task_details`, `find_most_urgent_task`, `get_team_progress`, `get_meeting_prep`, `acknowledge_alert`, `search_meetings`, `analyze_meeting_notes`, `update_meeting_action_item`, `search_alerts`, `verify_meeting_sync`, `navigate_to_page`, `list_available_operations`, `acknowledge_policy`, `get_priority_queue`, `get_analytics_summary`, `generate_report`, `list_notifications`, `mark_notifications_read`, `update_my_profile`, `navigate_to_entity`, `get_daily_attention_digest`, `get_my_compliance_status`, `global_command_search`, `delete_notification`, `get_my_profile_and_activity`, `investigate_incident`, `update_incident_status`, `add_incident_comment`, `inspect_incident_sla`, `compare_monthly_performance`, `get_operational_risks`, `create_smart_reminder`

---

## 3. Existing Execution Flow (Before Restoration)

```
User Message
  → chatOrchestrator._executeProcessChat()
  → semanticIntentService.analyze()          [ambiguity guard / early clarification]
  → operatorPlanner.planOperatorActions()    [intercepts ~68%+ via regex/keyword rules]
      ├─ If plan steps > 0:
      │    → actionRegistry.prepareStep() / confirmPendingAction() / execute()
      │    (LLM bypassed completely)
      └─ If plan steps == 0:
           → aiProvider.generate() with ALL 109 tools
               ├─ If Gemini fails (400 / network / schema):
               │    → silent catch → resolveGroundedAnswerLocally() (local-engine)
               └─ If LLM succeeds → tool loop (max 5 steps)
```

---

## 4. Key Restoration Targets
1. Eliminate all 58 empty schemas and 5 `promptText`-only signatures; implement strict provider-specific schema adapters (`toGeminiSchema`, `toOpenAISchema`) with pre-dispatch validation.
2. Replace sending all 109 tools with domain-aware dynamic tool retrieval + expansion capability.
3. Shift `operatorPlanner` from intercepting complex/analytical/multi-step requests to a deliberate hybrid model where the LLM handles NLU, entity/pronoun reasoning, and multi-step planning, while `actionRegistry` retains deterministic RBAC, validation, confirmation, idempotency, and persistence verification.
4. Fix clarification/confirmation state lifecycle (`"Confirm"` never becomes a field value; pronouns resolve reliably).
5. Eliminate silent fallback to `local-engine` on provider failure and expose structured provider diagnostics.
