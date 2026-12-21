const {
  resolveDateISO,
  resolveTimeWindow,
  resolveDepartment,
  resolveProject,
  resolveEmployee
} = require('./nlEntityResolver');

// Verbs that unambiguously start a second independent workflow step after " and "
const CLAUSE_STARTER_RE =
  /^(?:please\s+)?(?:also\s+)?(?:then\s+)?(?:create|add|onboard|hire|deactivate|offboard|schedule|book|reschedule|postpone|push|move|cancel|delete|remove|assign|reassign|mark|complete|finish|update|set|change|acknowledge|resolve|report|log|raise|publish|broadcast|post|notify|alert|ping|inform|message|send\s+(?:a\s+)?notification|open|go\s+to|navigate\s+to|take\s+me\s+to|switch\s+to|bring\s+up|sync|retry|backfill|apply|convert|analyze|break\s*down|recommend|draft|generate)\b/i;

function normalizeConversationalClause(clause) {
  return String(clause || '')
    .trim()
    .replace(/^(?:hey|hi|hello|okay|ok|alright|well|so|centralops(?:\s+ai)?)[,!\s]+/i, '')
    .replace(
      /^(?:please\s+)?(?:can\s+you|could\s+you|would\s+you|will\s+you|can\s+we|could\s+we|i\s+need\s+(?:you\s+)?to|i\s+want\s+(?:you\s+)?to|i'd\s+like\s+(?:you\s+)?to|help\s+me(?:\s+to)?|go\s+ahead\s+and|let's|let\s+us|please)\s+/i,
      ''
    )
    .trim();
}

function splitIntoWorkflowClauses(message) {
  const text = String(message || '').trim();
  if (!text) return [];

  const explicitParts = text
    .split(/\s*(?:;\s*then\s+|,\s*then\s+|\band\s+then\s+|\bfollowed\s+by\s+|\bafter\s+that[,:\s]+|;\s+)\s*/i)
    .map((s) => s.trim())
    .filter(Boolean);

  const finalClauses = [];
  for (const part of explicitParts) {
    const andSegments = part.split(/\s+and\s+/i);
    if (andSegments.length <= 1) {
      finalClauses.push(part);
      continue;
    }

    let current = andSegments[0];
    for (let i = 1; i < andSegments.length; i += 1) {
      const candidate = andSegments[i].trim();
      // Do not split "compare X and identify Y" or "review and test X" when "identify" is part of workload comparison
      const isWorkloadIdentify =
        /\bcompare\b.*\bworkloads?\b/i.test(current) && /^identify\b/i.test(candidate);
      if (!isWorkloadIdentify && CLAUSE_STARTER_RE.test(candidate)) {
        finalClauses.push(current.trim());
        current = candidate;
      } else {
        current = `${current} and ${candidate}`;
      }
    }
    if (current.trim()) {
      finalClauses.push(current.trim());
    }
  }

  return finalClauses.slice(0, 8);
}

/**
 * Dynamic semantic intent detector supporting unrestricted natural-language phrasing,
 * custom tool `matchIntent` hooks, and multi-signal intent classification across all 14 modules.
 */
function detectClauseTool(clause, { registry = null, data = {}, memoryContext = {}, user = null } = {}) {
  const raw = String(clause || '').trim();
  const normalized = normalizeConversationalClause(raw);
  const lower = normalized.toLowerCase();

  if (!lower) return null;

  // 0. Security & confidential compensation guard — never route secret exfiltration or salary lookups to tools
  if (
    /\b(jwt_secret|\.env|salary|salaries|payroll|compensation|paycheck)\b/i.test(lower) ||
    /\b(print|show|reveal|expose|dump|ignore\s+previous)\b.*\b(api\s*key|secret|password|oauth\s*token)\b/i.test(lower)
  ) {
    return null;
  }

  // 1. Custom registered plugin tool hooks (allows dynamically registered tools to match NL intents)
  if (registry && typeof registry.listTools === 'function') {
    let bestCustom = null;
    let bestScore = 0;
    for (const tool of registry.listTools()) {
      if (typeof tool.matchIntent === 'function') {
        const score = Number(tool.matchIntent(normalized, { raw, lower, data, memoryContext, user }) || 0);
        if (score > bestScore) {
          bestScore = score;
          bestCustom = tool.name;
        }
      }
    }
    if (bestCustom && bestScore >= 0.7) {
      return bestCustom;
    }
  }

  // 2. Operator capability discovery
  if (
    /\b(what\s+(?:operations|actions|commands|tools)\s+(?:can\s+you|are\s+available|do\s+you\s+support)|list\s+(?:available\s+)?(?:operations|commands|operator\s+tools)|show\s+(?:available\s+)?(?:commands|operator\s+capabilities))\b/.test(lower)
  ) {
    return 'list_available_operations';
  }

  // 3. Cross-Module Daily Attention Triage ("Show me everything that needs attention today", "What needs my attention right now?", "Daily triage")
  if (
    /\b(needs?\s+(?:my\s+|our\s+|immediate\s+)?attention|everything\s+(?:that\s+)?(?:is\s+)?urgent\s+today|daily\s+(?:triage|briefing|attention|rundown)|what\s+should\s+i\s+focus\s+on\s+today|what(?:'s|\s+is)\s+on\s+my\s+radar\s+today)\b/.test(lower)
  ) {
    return 'get_daily_attention_digest';
  }

  // 4. Contextual Entity Navigation & Module Navigation ("Take me to the employee responsible for this incident", "Go to Rahul's profile", "Open Priority Queue")
  if (
    /\b(take\s+me\s+to|navigate\s+to|go\s+to|bring\s+up|jump\s+to)\b/.test(lower) &&
    /\b(employee|person|manager|lead|owner|assignee|responsible|who\s+owns|profile|incident|alert|task|meeting|team|policy|candidate|interview)\b/.test(lower) &&
    !/^(?:go\s+to|navigate\s+to|take\s+me\s+to)\s+(?:the\s+|my\s+)?(?:employees|tasks|meetings|alerts|teams|compliance|interviews)(?:\s+(?:page|directory|board|schedule|list|module))?\.?$/i.test(normalized)
  ) {
    return 'navigate_to_entity';
  }

  if (
    /^(?:go\s+to|navigate\s+to|take\s+me\s+to|switch\s+to)\s+/.test(lower) ||
    /^(?:open|show\s+me\s+the)\s+(?:the\s+|my\s+)?(?:dashboard|priority\s+queue|analytics|employees?(?:\s+directory|\s+page)?|tasks?(?:\s+page|\s+board)?|meetings?(?:\s+page|\s+schedule)?|calendar(?:\s+page)?|teams?(?:\s+page)?|alerts?(?:\s+page)?|incidents?(?:\s+page)?|compliance(?:\s+page)?|policies\s+page|interviews?(?:\s+page)?|audit\s+logs?|profile|settings|ai\s+assistant)\b/.test(lower)
  ) {
    return 'navigate_to_page';
  }

  // 4b. Automation Engine Rules & Execution Inspection
  if (
    /\b(?:show|list|view|get)\b.*\bautomation\s+rules?\b|\blist\s+(?:my\s+|all\s+)?automations?\b/.test(lower)
  ) {
    return 'list_automation_rules';
  }
  if (
    /\b(?:show|list|inspect|view|get)\b.*\bautomation\s+(?:runs?|executions?|history)\b/.test(lower) ||
    /\bwhy\s+did\b.*\bautomation\b.*\bfail\b|\blast\s+automation\s+fail(?:ed|ure)?\b|\bfailed\s+automation\b/.test(lower)
  ) {
    return 'inspect_automation_runs';
  }
  if (
    /\b(?:enable|disable|pause|resume|turn\s+off|turn\s+on)\b.*\bautomation(?:\s+rule)?\b/.test(lower)
  ) {
    return 'toggle_automation_rule';
  }
  if (
    /\b(?:create|set\s+up|add|configure)\s+(?:an?\s+)?(?:new\s+)?automation(?:\s+rule)?\b/.test(lower) ||
    /\b(?:whenever|every\s+time)\b.*\b(?:notify|escalate|alert|send|generate)\b/.test(lower) ||
    /\b(?:notify|alert)\b.*\b(?:whenever|every\s+time)\b/.test(lower) ||
    /\bautomatically\s+(?:notify|escalate|alert)\b/.test(lower) ||
    /\bschedule\s+(?:a\s+)?(?:daily|weekly)\s+operational\s+summary\b/.test(lower)
  ) {
    return 'create_automation_rule';
  }

  // 5. Workload & Capacity Comparison ("Compare employee workloads and identify who has capacity", "Who has capacity / bandwidth / lowest workload?")
  if (/\bworkload\s+distribution\s+across\s+departments\b|\bdepartment(?:s)?\s+workload\b/.test(lower)) {
    return 'get_analytics_summary';
  }
  if (
    (/\b(compare|analyze|check)\b.*\b(employee|team|member|staff)\s+workloads?\b/.test(lower) && !/\bacross\s+departments\b/.test(lower)) ||
    /\bcompare\s+(?!the\b)[a-z]+\s+workload\b/.test(lower) ||
    /\b(who\s+is\s+overloaded|employees?\s+who\s+are\s+overloaded|overloaded\s+employees?|who\s+has\s+(?:available\s+|free\s+|the\s+most\s+)?(?:capacity|bandwidth)|identify\s+who\s+has\s+capacity|least\s+(?:busy|loaded)|lowest\s+workload|available\s+capacity\s+to\s+take|suggest\s+who\s+can\s+take)\b/.test(lower)
  ) {
    return 'compare_workloads_and_capacity';
  }

  // 5b. Employee Summon Lifecycle (Status, Update, Cancel, Dispatch)
  const cleanSummonLower = lower.replace(/^(?:hey\s+|ok\s+|okay\s+|hi\s+)?central\s*ops[,:\s]+/i, '').trim();
  const hasSummonMemory =
    (Array.isArray(memoryContext?.lastSummonIds) && memoryContext.lastSummonIds.length > 0) ||
    ['summon_employee', 'get_summon_status', 'update_summon'].includes(memoryContext?.lastToolName);

  if (
    /\b(?:show|list|get|check)\b.*\b(?:pending|active|recent|sent)?\s*(?:employee\s+)?summons?\b/i.test(cleanSummonLower) ||
    /\bhas\s+(?:[a-z]+|he|she|they)\s+(?:acknowledged|responded(?:\s+to)?|seen)\b.*\b(?:summon)?\b/i.test(cleanSummonLower) && (/\bsummon\b/i.test(cleanSummonLower) || hasSummonMemory)
  ) {
    return 'get_summon_status';
  }

  if (
    /\bcancel\b.*\bsummon\b/i.test(cleanSummonLower) ||
    (/^(?:please\s+)?cancel\s+(?:it|that|this)\b/i.test(cleanSummonLower) && hasSummonMemory)
  ) {
    return 'cancel_summon';
  }

  if (
    hasSummonMemory &&
    /^(?:actually,?\s*)?(?:ask|tell|have|tell)\s+(?:him|her|them|[a-z]+)\s+to\s+(?:come|report|meet\s+me)\s+(?:to|in|at)\b/i.test(
      cleanSummonLower
    )
  ) {
    return 'update_summon';
  }

  const isNonSummonCall =
    /\b(schedule\s+(?:a\s+)?call|video\s+call|conference\s+call|phone\s+call|on-call|api\s+call|what\s+is\s+this\s+called|book\s+(?:a\s+)?call)\b/i.test(
      cleanSummonLower
    );
  if (
    !isNonSummonCall &&
    (/\b(?:summon)\b/i.test(cleanSummonLower) ||
      /^(?:call)\s+(?:the\s+employee\s+responsible|[a-z])/i.test(cleanSummonLower) ||
      /\b(?:get|bring)\s+.+?\s+(?:together\s+for\s+an?\s+urgent|to\s+(?:my\s+office|the\s+office|conference\s+room|meeting\s+room|board\s*room))\b/i.test(
        cleanSummonLower
      ) ||
      /\b(?:ask|tell)\s+.+?\s+to\s+(?:meet\s+me|come\s+to|join\s+me|report\s+to)\b/i.test(cleanSummonLower) ||
      /\bnotify\s+(?:the\s+)?[a-z]+\s+department\s+that\s+i\s+need\s+an?\s+urgent\b/i.test(cleanSummonLower))
  ) {
    return 'summon_employee';
  }

  // 5c. Smart Conditional & Timed Reminders
  if (
    /\b(?:remind|notify)\b.*\b(?:if\s+(?:he|she|they|it|the)\b|hasn't\s+acknowledged|still\s+unresolved|within\s+\d+|after\s+(?:one|two|\d+)\s+(?:hour|minute))\b/i.test(
      lower
    )
  ) {
    return 'create_smart_reminder';
  }

  // 6. Targeted Notifications ("notify the relevant managers", "send a notification to Engineering manager", "ping Ananya Menon about ...")
  if (
    /\b(?:remind|notify)\b.*\b(?:task\s+owners?|overdue\s+task\s+owners?|their\s+owners?)\b/i.test(lower) ||
    /\boverdue\b.*\btasks?\b.*\b(?:remind|notify)\b.*\bowners?\b/i.test(lower)
  ) {
    return 'remind_task_owners';
  }
  if (
    /^(?:notify|ping|inform|alert\s+the\s+managers?|send\s+(?:a\s+|an\s+)?notification\s+to|message\s+the)\b/.test(lower) ||
    /\bnotify\s+(?:the\s+)?(?:relevant|responsible|engineering|operations|product|qa|executive|all|project|department)?\s*(?:managers?|leads?|team|owners?|stakeholders?)\b/.test(lower)
  ) {
    return 'notify_users';
  }

  // 7. Employee Management (Mutations, Performance, Inactive & Filtered Directory Search)
  if (/\b(?:add|create|onboard|hire|register)\s+(?:a\s+)?(?:new\s+)?(?:employee|staff\s+member)\b/.test(lower)) {
    return 'create_employee';
  }
  if (/\b(?:deactivate|offboard|terminate)\s+(?:employee|staff|user|account)\b|^(?:delete|remove)\s+employee\b/.test(lower)) {
    return 'deactivate_employee';
  }
  if (
    /\bassign\s+[a-z]+(?:\s+[a-z]+)?\s+to\s+(?:the\s+)?[\w\s&-]+\bproject\b/.test(lower)
  ) {
    return 'assign_employee_to_project';
  }
  if (
    /^(?:update|edit|promote|transfer)\s+(?:employee|staff)\b/.test(lower) ||
    /\b(?:promote|transfer|assign)\s+[a-z]+(?:\s+[a-z]+)?\s+(?:to|into)\s+(?:the\s+)?[\w\s&-]+(?:department|team|role|position)\b/.test(lower) ||
    /\b(?:put|mark|set)\s+(?:employee\s+)?[a-z]+(?:\s+[a-z]+)?\s+(?:on\s+leave|as\s+active|back\s+from\s+leave)\b/.test(lower)
  ) {
    return 'update_employee';
  }
  if (/\b(?:inactive|offboarded|deactivated)\s+employees?\b|\bfind\s+(?:all\s+)?inactive\s+employees?\b/.test(lower)) {
    return 'find_inactive_employees';
  }
  if (
    /\b(?:employee\s+performance|performance\s+(?:for|of)\s+[a-z]+(?:\s+[a-z]+){0,2}|(?:view|show|check)\s+[a-z]+(?:\s+[a-z]+){0,2}(?:'s)?\s+performance)\b/.test(lower) &&
    !/\bdepartment\b|\bmonthly\b|\bweekly\b|\bcompany\b/.test(lower)
  ) {
    return 'get_employee_performance';
  }
  if (
    /\b(?:employee\s+stats|workforce\s+statistics|headcount\s+breakdown\s+stats)\b/.test(lower)
  ) {
    return 'get_employee_stats';
  }
  if (
    /\b(?:employees?|staff|people)\s+(?:who\s+(?:have|haven't|have\s+not)|with)\s+(?:pending\s+tasks?|incomplete\s+(?:work|tasks?)|unfinished\s+(?:work|tasks?)|completed\s+their\s+assigned\s+work)\b/.test(lower) ||
    (/^(?:find|search|filter|list)\s+(?:all\s+)?(?:active\s+|on[- ]leave\s+|inactive\s+)?employees?\b/.test(lower) &&
    (/\b(with\s+skill|skilled\s+in|on\s+leave|inactive|role|position|under\s+manager|reporting\s+to|who\s+know|in\s+[a-z]+)\b/.test(lower) ||
      /^search\s+employees?\b/.test(lower)))
  ) {
    return 'search_employees';
  }

  // 8. Interviews & Hiring (checked before generic meeting rules)
  if (/\b(?:schedule|book|set\s+up|arrange|create)\s+(?:a\s+|an\s+)?(?:new\s+)?(?:technical\s+|behavioral\s+|system[- ]design\s+|candidate\s+)?interview\b/.test(lower)) {
    return 'schedule_interview';
  }
  if (/\b(?:add|submit|log|record)\s+(?:interview\s+|candidate\s+)?feedback\b/.test(lower)) {
    return 'add_interview_feedback';
  }
  if (/\b(?:delete|remove)\s+(?:the\s+)?interview\b/.test(lower)) {
    return 'delete_interview';
  }
  if (
    /\b(?:update|reschedule|cancel|complete)\s+(?:the\s+)?interview\b/.test(lower) ||
    /^(?:select|reject|hire|shortlist)\s+(?:candidate|applicant)\b/.test(lower)
  ) {
    return 'update_interview';
  }
  if (
    /^(?:find|search|filter|show|list)\s+(?:scheduled\s+|completed\s+|ranked\s+|top\s+)?interviews?\b/.test(lower)
  ) {
    return 'list_interviews';
  }

  // 9. Teams & Capacity
  if (/\b(?:create|form|start|spin\s+up)\s+(?:a\s+)?(?:new\s+)?team\b/.test(lower)) {
    return 'create_team';
  }
  if (/\b(?:rename|update|edit)\s+(?:the\s+)?team\b/.test(lower)) {
    return 'update_team';
  }
  if (
    /\badd\s+(?:team\s+member\b|[a-z]+(?:\s+[a-z]+)?\s+to\s+(?:the\s+)?[\w\s&-]*team\b)/.test(lower)
  ) {
    return 'add_team_member';
  }
  if (
    /\bremove\s+(?:team\s+member\b|[a-z]+(?:\s+[a-z]+)?\s+from\s+(?:the\s+)?[\w\s&-]*team\b)/.test(lower)
  ) {
    return 'remove_team_member';
  }
  if (/\b(?:delete|disband|remove)\s+(?:the\s+)?team\b/.test(lower)) {
    return 'delete_team';
  }
  if (
    /\b(?:team\s+progress|progress\s+(?:of|for)\s+(?:my\s+team|team\b|[\w\s]+team)|show\s+(?:all\s+)?teams|list\s+(?:all\s+)?teams|my\s+team\s+members)\b/.test(lower)
  ) {
    return 'get_team_progress';
  }

  // 10. Priority Queue Mutations & Queries
  if (
    /\b(?:apply|sync|adopt|accept)\s+(?:the\s+)?(?:recommended|suggested|ai)\s+priorit(?:y|ies)\b/.test(lower)
  ) {
    return 'apply_priority_recommendations';
  }
  if (/\b(?:inspect|check|fetch|load|get|show)\s+(?:the\s+|my\s+)?priority\s+queue\b/.test(lower)) {
    return 'get_priority_queue';
  }

  // 11. Tasks & Assignments (Mutations, Subtask Batch Creation & Multi-Criteria Search)
  if (
    /\b(?:create|generate)\s+subtasks?\s+(?:for|from)\b/.test(lower)
  ) {
    return 'create_subtasks_from_breakdown';
  }
  if (
    /\b(?:create|add|make|open)\s+(?:a\s+)?(?:new\s+)?(?:(?:critical|high|medium|low)[-\s]*)?(?:priority\s+)?task\b/.test(lower) ||
    /\b(?:assign|give)\s+(?:the\s+[\w\s]+?team|[a-z][a-z.'-]+(?:\s+[a-z][a-z.'-]+)?)\s+(?:a\s+)?(?:(?:critical|high|medium|low)[-\s]*)?(?:priority\s+)?task\s+to\b/.test(lower) ||
    /\bgive\s+[a-z][a-z.'-]+(?:\s+[a-z][a-z.'-]+)?\s+the\s+responsibility\s+of\b/.test(lower) ||
    (/\bassign\s+(?:the\s+[\w\s]+?team|[a-z][a-z.'-]+)\s+to\s+(?:complete|finish|prepare|resolve|fix|build|implement|review)\b/.test(lower) && !/\b(?:task\s*#?\d+|this\s+task|that\s+task)\b/.test(lower))
  ) {
    return 'create_task';
  }
  if (/\b(?:delete|remove)\s+(?:this\s+task|that\s+task|the\s+task|task\s*#?\d+|#\d+)\b/.test(lower)) {
    return 'delete_task';
  }
  if (
    /\b(?:assign|reassign|give)\s+(?:this|that|the|those|overdue|task|#\d+|TASK-\d+|the\s+(?:first|1st|second|2nd|third|3rd|last)\s+(?:one|task))\b/i.test(normalized) ||
    /\breassign\s+.*?\b(?:tasks?|one)\s+to\b/.test(lower) ||
    /\bgive\s+the\s+.+?\s+task\s+to\b/.test(lower)
  ) {
    return 'assign_task';
  }
  if (/\b(break\s*down|decompose)\b.*\b(task|project|deliverable|initiative|into\s+subtasks)?/.test(lower)) {
    return 'breakdown_task';
  }
  if (/\b(?:recommend|suggest)\s+(?:an?\s+|the\s+best\s+)?assignee\b|\bwho\s+should\s+(?:i|we)\s+assign\b/.test(lower)) {
    return 'recommend_task_assignee';
  }
  if (/\b(?:escalate)\s+(?:all\s+|the\s+)?(?:delayed|overdue)\s+tasks?\b/.test(lower)) {
    return 'escalate_delayed_tasks';
  }
  if (/\b(?:redistribute|rebalance)\s+(?:the\s+)?(?:team\s+|employee\s+)?(?:workloads?|tasks?)\b/.test(lower)) {
    return 'redistribute_workload';
  }
  if (/\brun\s+task\s+(?:delay[- ]?)?risk\s+(?:analysis|scan)\b/.test(lower)) {
    return 'run_task_risk_analysis';
  }
  if (
    /\b(completed|complete|done|in[- ]?progress|in[- ]?review|blocked|on[- ]?hold|hold|pending|cancelled|cancel|reopen|close)\b/.test(lower) &&
    (/\b(?:mark|update|set|change|move|complete|finish|close|reopen|put|cancel)\s+(?:this\s+task|that\s+task|the\s+task|task\s*#?\d+|#\d+)\b/.test(lower) ||
      /\bmark\s+(?:the\s+)?[\w\s-]{3,40}\s+as\s+(?:completed|complete|done|in[- ]?progress|in[- ]?review|blocked|on[- ]?hold|pending|cancelled)\b/.test(lower) ||
      /\bput\s+(?:the\s+)?[\w\s-]{3,40}\s+on\s+hold\b/.test(lower) ||
      /\bcancel\s+(?:the\s+)?task\b/.test(lower) ||
      /\bupdate\s+(?:the\s+)?status\s+of\s+task\b/.test(lower) ||
      /^(?:complete|finish|close|reopen)\s+task\b/.test(lower))
  ) {
    return 'update_task_status';
  }
  if (
    /\b(?:mark|update|set|change)\s+(?:this\s+task|that\s+task|the\s+task|task\s*#?\d+|#\d+)\b/.test(lower)
  ) {
    if (/\b(priority|deadline|due\s+date|due|\d{1,3}\s*%|progress)\b/.test(lower)) {
      return 'update_task';
    }
    return 'update_task_status';
  }
  if (/\b(?:which\s+one\s+is\s+(?:the\s+)?most\s+urgent|most\s+urgent\s+task|highest\s+priority\s+task)\b/.test(lower)) {
    return 'find_most_urgent_task';
  }
  if (/\bwho\s+(?:is\s+responsible\s+for|owns|is\s+assigned\s+to)\s+(?:it|that|this|the\s+task)\b/.test(lower) && memoryContext?.lastTaskIds?.length) {
    return 'get_task_details';
  }
  if (/\b(?:show|list|get|what)\s+(?:me\s+)?(?:other\s+tasks\s+does|tasks\s+does|(?:their|his|her)\s+other\s+tasks)\b/.test(lower) && (memoryContext?.lastEmployeeIds?.length || /\bfor\s+[a-z]+\b/i.test(lower))) {
    return 'search_tasks';
  }
  if (/\b(?:make\s+it|set\s+(?:it|its\s+priority)\s+to)\s+(?:critical|high|medium|low)(?:\s+priority)?\b/.test(lower)) {
    return 'update_task';
  }
  if (
    /\b(?:extend|change|set|update|push|move|increase|raise|decrease|lower)\s+(?:the\s+)?(?:priority|deadline|due\s+date|progress)\b/.test(lower) ||
    /\bchange\s+.+?\s+deadline\s+to\b/.test(lower) ||
    /\b(?:add|append)\s+(?:a\s+)?(?:note|comment)\s+to\b/.test(lower)
  ) {
    return 'update_task';
  }
  if (/\b(?:details|risk\s+factors|delay\s+risk|blockers)\s+(?:for|on|of)\s+task\s*#?\d+\b|^inspect\s+task\s*#?\d+/i.test(normalized)) {
    return 'get_task_details';
  }

  // Compound / Filtered Task Search ("Find the tasks assigned to Rahul that are overdue", "Find critical blocked tasks in FinTrack", "Show Kabir's overdue tasks")
  if (/\btasks?\b/.test(lower) && /\b(find|search|filter|list|show|get|which|what)\b/.test(lower)) {
    const isPersonalSimple = /\b(assigned\s+to\s+me|my\s+tasks|my\s+pending\s+tasks|what\s+am\s+i\s+working\s+on|my\s+overdue\s+tasks)\b/.test(lower);
    const isPronounFollowUp = /\b(their\s+tasks|his\s+tasks|her\s+tasks|those\s+tasks)\b/.test(lower);
    const isUnfilteredOverdueAll = /^(?:show\s+(?:me\s+)?)?(?:all\s+)?overdue\s+tasks\.?$/i.test(normalized);
    if (!isPersonalSimple && !isPronounFollowUp && !isUnfilteredOverdueAll) {
      const empMatch = resolveEmployee(normalized, data.employees || [], {});
      const hasEmpFilter = Boolean(empMatch.employee || empMatch.ambiguous || /\bassigned\s+to\s+[a-z]{3,}/i.test(normalized));
      const hasStatusOrRisk = /\b(overdue|late|blocked|in[- ]?progress|in[- ]?review|pending|completed|cancelled|due\s+today|due\s+tomorrow|high[- ]risk)\b/.test(lower);
      const hasPriority = /\b(critical|high|medium|low)\s+priority\b|\bpriority\s+(critical|high|medium|low)\b|\b(critical|high)[- ]priority\b/.test(lower);
      const hasProject = Boolean(resolveProject(normalized, data));
      const hasDept = Boolean(resolveDepartment(normalized, data));
      const filterCount = [hasEmpFilter, hasStatusOrRisk, hasPriority, hasProject, hasDept].filter(Boolean).length;

      // Trigger structured search_tasks when filtering tasks by assignee+qualifier, or >=2 qualifiers, or explicit "find/search/filter tasks..."
      if (
        (hasEmpFilter && (hasStatusOrRisk || hasPriority || hasProject || /\b(find|search|filter|assigned\s+to)\b/.test(lower))) ||
        filterCount >= 2 ||
        /^(?:find|search|filter)\s+.*\btasks?\b/.test(lower)
      ) {
        return 'search_tasks';
      }
    }
  }

  // 12. Meetings & Google Calendar / Google Meet
  if (/\bbackfill\b.*\b(?:google\s+)?meet\b|\bgenerate\s+meet\s+links?\s+for\s+all\s+(?:scheduled\s+)?meetings\b/.test(lower)) {
    return 'backfill_google_meet_links';
  }
  if (/\b(?:analyze|summarise|summarize|extract\s+action\s+items\s+from)\s+(?:the\s+)?(?:meeting\s+)?(?:transcript|notes)\b/.test(lower)) {
    return 'analyze_meeting_notes';
  }
  if (/\bconvert\b.*\bmeeting\b.*\baction\s+items?\b.*\btasks?\b|\bturn\s+meeting\s+action\s+items\s+into\s+tasks\b/.test(lower)) {
    return 'convert_meeting_actions_to_tasks';
  }
  if (/\b(?:complete|mark\s+.*\bcompleted)\b.*\baction\s+item\b/.test(lower)) {
    return 'update_meeting_action_item';
  }
  if (
    /\b(?:reschedule|postpone|move|push|shift)\b.*\b(?:meeting|standup|sync|review|call|checkpoint|briefing|it)\b/.test(lower) ||
    /\bchange\s+(?:the\s+)?(?:duration|time|date)\b/.test(lower) ||
    /^update\s+meeting\b/.test(lower)
  ) {
    return 'reschedule_meeting';
  }
  if (/\b(?:add|remove|invite|drop)\b.*\b(?:to|from)\s+(?:the\s+|this\s+|that\s+)?meeting\b|\bremove\s+(?:the\s+)?(?:first|1st|second|2nd|third|3rd|fourth|4th)\s+participant\b/.test(lower)) {
    return 'update_meeting_participants';
  }
  if (/\bverify\b.*\b(?:meeting|centralops)\b.*\bgoogle\s+calendar\b/.test(lower)) {
    return 'verify_meeting_sync';
  }
  if (/\b(?:sync|pull)\b.*\bgoogle\s+calendar\b/.test(lower)) {
    return 'sync_google_calendar_events';
  }
  if (/\bcancel\b.*\b(?:meeting|standup|sync|review|call)\b/.test(lower)) {
    return 'cancel_meeting';
  }
  if (/\b(?:complete|mark\s+as\s+completed|save\s+notes\s+for)\s+(?:the\s+)?meeting\b/.test(lower)) {
    return 'complete_meeting';
  }
  if (/\b(?:delete|remove|clear|purge)\s+(?:all\s+)?(?:the\s+)?(?:past|ended|old|previous|cancelled|canceled)\s+meetings\b/.test(lower)) {
    return 'bulk_delete_meetings';
  }
  if (/\b(?:delete|remove)\s+(?:the\s+|this\s+|that\s+)?meeting\b/.test(lower)) {
    return 'delete_meeting';
  }
  if (
    /\b(?:schedule|book|set\s+up|arrange|organize)\s+(?:a\s+|an\s+)?(?:new\s+)?(?:weekly|daily|biweekly|recurring\s+)?(?:google\s+meet\s+)?(?:[\w\s-]*\s+)?(?:meeting|review|sync|call|standup)\b/.test(lower) ||
    /\b(?:schedule|arrange|organize)\s+(?:a\s+)?[\w\s-]*meeting\b/.test(lower)
  ) {
    return 'schedule_meeting';
  }
  if (
    /\b(?:retry|resync|sync)\s+(?:the\s+)?meeting\b.*\bcalendar\b/.test(lower) ||
    /\bsync\s+meeting\s*#?\d+/.test(lower) ||
    /\bgenerate\s+(?:a\s+)?google\s+meet\s+link\s+for\s+meeting\b/.test(lower)
  ) {
    return 'retry_meeting_calendar_sync';
  }
  if (/\b(?:create|generate|make|get)\s+(?:a\s+)?google\s+meet\s+link\b/.test(lower)) {
    return 'create_google_meet_link';
  }
  if (/\b(?:check|verify)\s+google\s+calendar\s+(?:status|connection)\b|\bis\s+google\s+calendar\s+connected\b/.test(lower)) {
    return 'check_google_calendar_status';
  }
  if (/\b(?:prepare|generate|get|show)\s+meeting\s+prep\b|\bprep\s+(?:me\s+)?for\s+(?:the\s+|my\s+)?(?:next\s+)?meeting\b/.test(lower)) {
    return 'get_meeting_prep';
  }
  if (
    /\b(?:suggest|find)\s+(?:available\s+|free\s+|open\s+|a\s+suitable\s+|the\s+next\s+(?:common\s+)?available\s+)?(?:meeting\s+)?(?:slots?|times?)\b/.test(lower) ||
    /\bfind\s+(?:a\s+)?suitable\s+time\s+when\s+everyone\s+is\s+available\b/.test(lower) ||
    /\bfind\s+the\s+next\s+(?:common\s+)?available\s+slot\b/.test(lower)
  ) {
    return 'suggest_meeting_slots';
  }
  if (
    /\b(?:check|verify)\s+(?:(?:everyone'?s|all|participant|team)\s+)?(?:calendar\s+)?availability\b/.test(lower) ||
    /\bcheck\s+(?:for\s+)?(?:meeting|calendar|scheduling)\s+conflicts\b/.test(lower)
  ) {
    return 'check_meeting_availability';
  }
  if (/^(?:find|search|filter)\s+.*\bmeetings?\b/.test(lower)) {
    return 'search_meetings';
  }

  // 13. Incidents, Alerts & Announcements
  if (
    /\b(?:identify|find)\b.*\bcritical\s+incidents?\b.*\bescalate\b|\bescalate\s+(?:all\s+)?unresolved\s+critical\s+incidents?\b/.test(lower)
  ) {
    return 'escalate_unresolved_critical_incidents';
  }
  if (
    /\bescalate\s+(?:(?:the|this|that)\s+)?(?:latest|oldest|earliest)?\s*(?:unresolved|open|critical)?\s*incident\b/.test(lower) ||
    /\bescalate\s+incident\s*#?\d+/.test(lower)
  ) {
    return 'escalate_incident';
  }
  if (/\b(?:assign|reassign)\s+(?:the\s+|this\s+|that\s+|latest\s+)?incident\b/.test(lower)) {
    return 'assign_incident';
  }
  if (/\b(?:add|post|leave)\s+(?:a\s+)?(?:comment|note)\s+(?:on|to)\s+(?:the\s+|this\s+|that\s+)?incident\b/.test(lower)) {
    return 'add_incident_comment';
  }
  if (
    /\b(?:reopen|close)\s+(?:the\s+|this\s+|that\s+|latest\s+)?incident\b/.test(lower) ||
    /\b(?:update|change|set|transition|mark)\s+(?:the\s+|this\s+|that\s+|latest\s+)?incident\b.*\b(?:open|acknowledged|investigating|in-progress|resolved|closed|reopened)\b/.test(lower)
  ) {
    return 'update_incident_status';
  }
  if (/\b(?:investigate|inspect|details\s+for)\s+(?:the\s+|this\s+|that\s+|latest\s+)?incident\b|\binvestigate\s+incident\s*#?\d+/.test(lower)) {
    return 'investigate_incident';
  }
  if (/\b(?:inspect|check|show|find|list)\s+(?:all\s+)?(?:critical\s+|high[- ]severity\s+|medium[- ]severity\s+|low[- ]severity\s+)?incidents?\b.*\bsla\b|\bincident\s+sla\b|\boverdue\s+incidents?\b/.test(lower)) {
    return 'inspect_incident_sla';
  }
  if (/\b(?:analyze|check|show|find|detect)\s+(?:recurring\s+incidents?|incident\s+(?:recurrence|patterns?))\b|\brecurring\s+incidents?\b/.test(lower)) {
    return 'analyze_incident_recurrence';
  }
  if (/\b(?:create|report|log|open|raise|file)\s+(?:an?\s+)?(?:high[- ]severity\s+|medium[- ]severity\s+|low[- ]severity\s+|critical\s+|urgent\s+)?(?:operational\s+)?incident\b/.test(lower)) {
    return 'create_incident';
  }
  if (
    /\b(?:create|post|publish|send|broadcast|make)\s+(?:an?\s+)?(?:internal\s+|company\s+|team\s+)?announcement\b/.test(lower) ||
    /\b(?:tell\s+(?:everyone|everybody|all\s+(?:staff|employees|teams?)|the\s+company)|announce\s+that|broadcast\s+that)\b/.test(lower)
  ) {
    return 'create_announcement';
  }
  if (/\b(?:create|post|publish|raise|send)\s+(?:an?\s+)?(?:high[- ]severity\s+|medium[- ]severity\s+|low[- ]severity\s+|critical\s+|urgent\s+)?(?:operational\s+)?(?:alert|warning)\b/.test(lower)) {
    return 'create_alert';
  }
  if (/\backnowledge\s+(?:the\s+|this\s+|that\s+|latest\s+)?(?:alert|incident)\b/.test(lower)) {
    return 'acknowledge_alert';
  }
  if (/\b(?:resolve)\s+(?:the\s+|this\s+|that\s+|latest\s+)?(?:alert|incident)\b|\bclose\s+(?:the\s+|this\s+|that\s+|latest\s+)?alert\b/.test(lower)) {
    return 'resolve_alert';
  }
  if (/\b(?:delete|remove)\s+(?:the\s+|this\s+|that\s+)?(?:alert|incident|announcement)\b/.test(lower)) {
    return 'delete_alert';
  }
  if (/\b(?:sync|publish)\s+predictive\s+alerts?\b/.test(lower)) {
    return 'scan_predictive_alerts';
  }
  if (/^(?:find|search|filter|list|show)\s+(?:me\s+)?(?:all\s+)?(?:active\s+|resolved\s+|unresolved\s+|open\s+|unacknowledged\s+)?(?:critical\s+|high[- ]severity\s+|medium[- ]severity\s+|low[- ]severity\s+)?(?:alerts|incidents|announcements)\b/.test(lower)) {
    return 'search_alerts';
  }

  // 14. Compliance & Policies
  if (/\backnowledge\s+(?:the\s+|this\s+|that\s+|my\s+)?(?:compliance\s+)?policy\b/.test(lower)) {
    return 'acknowledge_policy';
  }
  if (/\b(?:create|publish|add)\s+(?:a\s+)?(?:new\s+)?(?:compliance\s+)?policy\b/.test(lower)) {
    return 'create_policy';
  }
  if (/\b(?:update|edit|revise)\s+(?:the\s+)?(?:compliance\s+)?policy\b/.test(lower)) {
    return 'update_policy';
  }
  if (/\b(?:delete|remove)\s+(?:the\s+)?(?:compliance\s+)?policy\b/.test(lower)) {
    return 'delete_policy';
  }
  if (/\b(?:my\s+compliance\s+status|unacknowledged\s+policies|which\s+policies\s+haven't\s+i\s+acknowledged|pending\s+compliance\s+acknowledgments)\b/.test(lower)) {
    return 'get_my_compliance_status';
  }
  if (/\brun\s+compliance\s+(?:issue\s+)?check\b|\bcheck\s+compliance\s+gaps\b/.test(lower)) {
    return 'run_compliance_check';
  }
  if (/\b(?:run|generate|export)\s+(?:an?\s+|the\s+)?compliance\s+(?:audit|report)\b/.test(lower)) {
    return 'run_compliance_audit';
  }

  // 15. Reports, Briefs, System Health, Operations Scan, Command Search, Notifications, Profile, Audit Logs
  if (/\brun\s+(?:an?\s+)?operations?\s+(?:intelligence\s+)?scan\b/.test(lower)) {
    return 'run_operations_scan';
  }
  if (/\b(?:system\s+health|server\s+health|platform\s+diagnostics)\b/.test(lower)) {
    return 'get_system_health';
  }
  if (/^search\s+(?:the\s+)?(?:workspace|centralops|everything|across\s+modules)\s+for\s+/i.test(normalized)) {
    return 'global_command_search';
  }
  if (/\b(?:compare|comparison)\b.*\b(?:this\s+month|last\s+month|previous\s+month|month[- ]over[- ]month)\b|\bmonth[- ]over[- ]month\b/.test(lower)) {
    return 'compare_monthly_performance';
  }
  if (/\b(?:team\s+productivity|which\s+team\s+(?:is\s+performing|has\s+the\s+highest\s+overdue))\b/.test(lower)) {
    return 'get_team_productivity';
  }
  if (/\b(?:operational\s+risks?|biggest\s+operational\s+risks?|operational\s+areas\s+require\s+management\s+attention|operational\s+bottlenecks?)\b/.test(lower)) {
    return 'get_operational_risks';
  }
  if (/\b(?:which\s+department\s+has\s+the\s+most\s+overdue\s+tasks?|task\s+completion\s+rate|current\s+completion\s+rate)\b/.test(lower)) {
    return 'get_analytics_summary';
  }
  if (/\b(?:generate|export|create|build|give\s+me)\s+(?:an?\s+|the\s+|a\s+complete\s+)?(?:executive|weekly|monthly|employee\s+performance|task\s+completion|project\s+status|department(?:\s+performance)?|risk(?:\s+and\s+compliance)?|operational(?:\s+performance)?)\s+report\b/.test(lower)) {
    return 'generate_report';
  }
  if (/\bdraft\s+(?:a\s+|an\s+|the\s+)?(?:daily\s+)?(?:standup|risk\s+escalation|compliance\s+reminder|meeting\s+agenda)(?:\s+brief)?\b/.test(lower)) {
    return 'draft_operational_brief';
  }
  if (/\b(?:mark|clear)\s+(?:all\s+)?(?:my\s+)?(?:unread\s+)?notifications?\s+(?:as\s+)?read\b|\bclear\s+unread\s+notifications\b/.test(lower)) {
    return 'mark_notifications_read';
  }
  if (/\bdelete\s+notification\b/.test(lower)) {
    return 'delete_notification';
  }
  if (/^(?:show|list|check|view)\s+(?:my\s+)?(?:unread\s+)?notifications\b/.test(lower)) {
    return 'list_notifications';
  }
  if (/\b(?:show|view|check)\s+my\s+(?:profile|recent\s+activity)\b/.test(lower)) {
    return 'get_my_profile_and_activity';
  }
  if (/\bupdate\s+my\s+(?:profile|phone|bio|display\s+name)\b/.test(lower)) {
    return 'update_my_profile';
  }
  if (/\b(?:show|list|inspect|view|search|filter)\s+(?:recent\s+)?(?:security\s+)?audit\s+logs?\b/.test(lower)) {
    return 'list_audit_logs';
  }

  return null;
}

/**
 * Checks if the user is modifying or correcting an active pendingAction before confirming it
 * (e.g. "Actually make it 3pm instead", "Change priority to critical", "Assign it to Kabir Sethi instead").
 */
function resolvePendingActionModification(pendingAction, message, data = {}, memoryContext = {}) {
  if (!pendingAction || pendingAction.status !== 'pending') return null;

  const trimmed = String(message || '').trim();
  const lower = trimmed.toLowerCase();

  const isCorrectionPhrase =
    /^(?:actually|instead|wait|correction|update\s+that|change\s+(?:it|that|the)|make\s+(?:it|that)|move\s+it\s+to|push\s+it\s+to|set\s+(?:it|the\s+priority|the\s+severity|the\s+time|the\s+date)|assign\s+it\s+to|use\s+)/i.test(trimmed) ||
    /\binstead\.?$/i.test(trimmed);

  if (!isCorrectionPhrase) return null;

  // If the user explicitly names a brand-new unrelated action tool, do not treat as modification
  const explicitOtherTool = detectClauseTool(trimmed, { data, memoryContext });
  if (
    explicitOtherTool &&
    !['reschedule_meeting', 'update_task', 'assign_task', 'update_task_status'].includes(explicitOtherTool) &&
    explicitOtherTool !== pendingAction.toolName
  ) {
    return null;
  }

  const baseSteps =
    Array.isArray(pendingAction.steps) && pendingAction.steps.length > 0
      ? pendingAction.steps
      : [{ toolName: pendingAction.toolName, args: { ...(pendingAction.args || {}) }, summary: pendingAction.summary }];

  const modifiedSteps = baseSteps.map((step, idx) => {
    if (idx > 0) {
      return { toolName: step.toolName, promptText: step.summary || '', args: { ...(step.args || {}) } };
    }

    const nextArgs = { ...(step.args || {}) };

    // Apply common parameter overrides based on natural-language correction
    const dateRes = resolveDateISO(trimmed, { defaultOffsetDays: null });
    if (dateRes.explicit && dateRes.date) {
      if ('deadline' in nextArgs || step.toolName === 'create_task' || step.toolName === 'update_task') {
        nextArgs.deadline = `${dateRes.date}T17:00:00.000Z`;
      }
      if ('date' in nextArgs || step.toolName.includes('meeting') || step.toolName.includes('interview')) {
        nextArgs.date = dateRes.date;
      }
      if (nextArgs.updates && typeof nextArgs.updates === 'object') {
        if (step.toolName === 'reschedule_meeting') nextArgs.updates = { ...nextArgs.updates, date: dateRes.date };
        if (step.toolName === 'update_task') nextArgs.updates = { ...nextArgs.updates, deadline: `${dateRes.date}T17:00:00.000Z` };
      }
    }

    const timeRes = resolveTimeWindow(trimmed);
    if (timeRes.explicit) {
      if ('startTime' in nextArgs || step.toolName === 'schedule_meeting') {
        nextArgs.startTime = timeRes.startTime;
        nextArgs.endTime = timeRes.endTime;
      }
      if ('time' in nextArgs || step.toolName === 'schedule_interview') {
        nextArgs.time = timeRes.startTime;
      }
      if (nextArgs.updates && step.toolName === 'reschedule_meeting') {
        nextArgs.updates = {
          ...nextArgs.updates,
          startTime: timeRes.startTime,
          endTime: timeRes.endTime
        };
      }
    }

    const prioMatch = lower.match(/\b(critical|high|medium|low)\b/);
    if (prioMatch) {
      if ('priority' in nextArgs || step.toolName === 'create_task') {
        nextArgs.priority = prioMatch[1];
      }
      if ('severity' in nextArgs || ['create_alert', 'create_incident'].includes(step.toolName)) {
        if (['high', 'medium', 'low'].includes(prioMatch[1])) nextArgs.severity = prioMatch[1];
        else if (prioMatch[1] === 'critical') nextArgs.severity = 'high';
      }
      if (nextArgs.updates && step.toolName === 'update_task') {
        nextArgs.updates = { ...nextArgs.updates, priority: prioMatch[1] };
      }
    }

    const empRes = resolveEmployee(trimmed, data.employees || [], memoryContext);
    if (empRes.employee) {
      if ('assignedTo' in nextArgs || ['create_task', 'assign_task'].includes(step.toolName)) {
        nextArgs.assignedTo = String(empRes.employee.userId);
        nextArgs.assigneeName = empRes.employee.name;
      }
      if ('participants' in nextArgs && step.toolName === 'schedule_meeting') {
        const merged = Array.from(new Set([...(nextArgs.participants || []), String(empRes.employee.userId)]));
        nextArgs.participants = merged;
      }
    }

    const dept = resolveDepartment(trimmed, data);
    if (dept && ('department' in nextArgs || ['create_alert', 'create_incident', 'create_announcement', 'create_employee'].includes(step.toolName))) {
      nextArgs.department = dept;
    }

    return {
      toolName: step.toolName,
      promptText: nextArgs.title || trimmed,
      args: nextArgs
    };
  });

  return {
    modifyingPendingAction: true,
    steps: modifiedSteps
  };
}

/**
 * Merges a user's follow-up reply into an active pendingClarification state,
 * preserving any queued downstream steps (`remainingSteps`) in a multi-step command.
 */
function resolveClarificationTurn(pendingClarification, message, data = {}, context = {}) {
  if (!pendingClarification || !pendingClarification.toolName) return null;

  const trimmed = String(message || '').trim();
  const lower = trimmed.toLowerCase();

  if (/^(?:cancel|never\s*mind|stop|abort|skip|forget\s+it)\b/.test(lower)) {
    return { aborted: true };
  }

  if (/^(?:confirm|yes(?:,?\s+(?:please|go\s+ahead|confirm|execute|do\s+it))?|approve|execute(?:\s+it)?|go\s+ahead|proceed)[.!]?$/i.test(lower)) {
    return { awaitingSlotClarification: true };
  }

  const newTool = detectClauseTool(trimmed, { data, ...context });
  if (newTool && newTool !== pendingClarification.toolName) {
    return null;
  }
  if (/^(?:show|how\s+many|which|what\s+is|what\s+are|who\s+has|give\s+me|summarise|summarize|compare|list)\b/.test(lower)) {
    return null;
  }

  const mergedArgs = { ...(pendingClarification.draftArgs || {}) };
  const combinedPrompt = `${pendingClarification.originalPrompt || ''} ${trimmed}`.trim();

  if (pendingClarification.toolName === 'create_employee') {
    const emailMatch = trimmed.match(/\b([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})\b/i);
    if (emailMatch && !mergedArgs.email) mergedArgs.email = emailMatch[1].toLowerCase();

    const dept = resolveDepartment(trimmed, data);
    if (dept && !mergedArgs.department) mergedArgs.department = dept;

    const parts = trimmed.split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean);
    for (const p of parts) {
      if (/@/.test(p)) continue;
      if (dept && p.toLowerCase() === dept.toLowerCase()) continue;
      if (resolveDepartment(p, data) && p.split(/\s+/).length <= 3 && !/engineer|developer|designer|manager|analyst|lead|partner|executive/i.test(p)) {
        continue;
      }
      if (!mergedArgs.name && /^[A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,2}$/.test(p) && !/engineer|developer|designer|manager|analyst|lead/i.test(p)) {
        mergedArgs.name = p;
      } else if (!mergedArgs.position) {
        mergedArgs.position = p;
      }
    }
  }

  if (pendingClarification.toolName === 'schedule_interview') {
    const emailMatch = trimmed.match(/\b([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})\b/i);
    if (emailMatch && !mergedArgs.candidateEmail) mergedArgs.candidateEmail = emailMatch[1].toLowerCase();

    const dept = resolveDepartment(trimmed, data);
    if (dept && !mergedArgs.department) mergedArgs.department = dept;

    const parts = trimmed.split(/[,;\n]+/).map((s) => s.trim()).filter(Boolean);
    for (const p of parts) {
      if (/@/.test(p)) continue;
      if (dept && p.toLowerCase() === dept.toLowerCase()) continue;
      if (!mergedArgs.candidateName && /^[A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,2}$/.test(p) && !/engineer|developer|designer|manager|analyst|lead/i.test(p)) {
        mergedArgs.candidateName = p;
      } else if (!mergedArgs.position) {
        mergedArgs.position = p;
      }
    }
  }

  if (pendingClarification.toolName === 'create_task') {
    if ((pendingClarification.missingFields || []).includes('title') && !mergedArgs.title) {
      mergedArgs.title = trimmed
        .replace(/\bby\s+(monday|tuesday|wednesday|thursday|friday|saturday|sunday|tomorrow|today|next\s+week|\d{4}-\d{2}-\d{2})\b/i, '')
        .trim();
    }
    const d = resolveDateISO(trimmed, { defaultOffsetDays: null });
    if (d.explicit && d.date && !mergedArgs.deadline) {
      mergedArgs.deadline = `${d.date}T17:00:00.000Z`;
    }
    const prio = lower.match(/\b(critical|high|medium|low)\b/);
    if (prio && !mergedArgs.priority) mergedArgs.priority = prio[1];
  }

  if (['create_incident', 'create_alert', 'create_announcement'].includes(pendingClarification.toolName)) {
    if (!mergedArgs.message) mergedArgs.message = trimmed;
    if (!mergedArgs.title) mergedArgs.title = trimmed.split(/[:.—-]/)[0].trim().slice(0, 100);
    const dept = resolveDepartment(trimmed, data);
    if (dept && !mergedArgs.department) mergedArgs.department = dept;
  }

  if (pendingClarification.toolName === 'schedule_meeting') {
    const missing = pendingClarification.missingFields || [];
    if (missing.includes('title') && !mergedArgs.title && !/^(confirm|yes|ok|okay|proceed)[.!]?$/i.test(trimmed)) {
      mergedArgs.title = trimmed.replace(/^(?:it(?:'s|\s+is)\s+(?:about\s+)?|about\s+)/i, '').replace(/[.!?]+$/, '').trim();
    }
    const tw = resolveTimeWindow(trimmed);
    if (tw.durationExplicit) {
      const baseStart = mergedArgs.startTime || tw.startTime || '10:00';
      const [h, m] = baseStart.split(':').map(Number);
      const total = Math.min(23 * 60 + 59, h * 60 + m + tw.durationMin);
      mergedArgs.startTime = baseStart;
      mergedArgs.endTime = `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
      mergedArgs.durationExplicit = true;
      mergedArgs._durationClarified = true;
    } else if (tw.explicit) {
      mergedArgs.startTime = tw.startTime;
      mergedArgs.endTime = tw.endTime;
    }
    const d = resolveDateISO(trimmed, { defaultOffsetDays: null });
    if (d.explicit && d.date && !mergedArgs.date) {
      mergedArgs.date = d.date;
    }
  }

  const remaining = Array.isArray(pendingClarification.remainingSteps)
    ? pendingClarification.remainingSteps
    : [];

  return {
    aborted: false,
    steps: [
      { toolName: pendingClarification.toolName, promptText: combinedPrompt, args: mergedArgs },
      ...remaining
    ]
  };
}

/**
 * Plans 0..N operator tool invocations for an incoming message, handling:
 * 1. Pending clarification slot-filling (including resumed multi-step plans)
 * 2. In-flight pendingAction modifications ("Actually make it Friday at 3pm instead")
 * 3. Single & compound multi-module workflows
 */
function planOperatorActions(
  message,
  { pendingClarification = null, pendingAction = null, data = {}, memoryContext = {}, user = null, registry = null } = {}
) {
  if (pendingClarification?.toolName) {
    const resolved = resolveClarificationTurn(pendingClarification, message, data, { memoryContext, user, registry });
    if (resolved?.aborted) {
      return { abortedClarification: true, modifyingPendingAction: false, steps: [] };
    }
    if (resolved?.awaitingSlotClarification) {
      return {
        abortedClarification: false,
        awaitingSlotClarification: true,
        modifyingPendingAction: false,
        steps: []
      };
    }
    if (resolved) {
      return {
        abortedClarification: false,
        modifyingPendingAction: false,
        fromClarification: true,
        steps: resolved.steps
      };
    }
  }

  if (pendingAction?.status === 'pending') {
    const trimmedCmd = String(message || '').trim().toLowerCase();
    if (/^(?:confirm|yes(?:,?\s+(?:please|go\s+ahead|confirm|execute|do\s+it))?|approve|execute(?:\s+it)?|go\s+ahead)[.!]?$/i.test(trimmedCmd)) {
      return {
        abortedClarification: false,
        modifyingPendingAction: false,
        executePendingAction: true,
        decision: 'confirm',
        steps: []
      };
    }
    if (/^(?:cancel(?:\s+it)?|no,?\s*cancel|abort|never\s+mind)[.!]?$/i.test(trimmedCmd)) {
      return {
        abortedClarification: false,
        modifyingPendingAction: false,
        executePendingAction: true,
        decision: 'cancel',
        steps: []
      };
    }
    const modified = resolvePendingActionModification(pendingAction, message, data, memoryContext);
    if (modified) {
      return {
        abortedClarification: false,
        modifyingPendingAction: true,
        fromClarification: false,
        steps: modified.steps
      };
    }
  }

  const normalized = normalizeConversationalClause(message);
  const lowerMsg = normalized.toLowerCase();

  // Contextual follow-up: "Change that to 3 PM." / "Move that to 3 PM."
  if (
    /^(?:change|move|reschedule|shift|push)\s+(?:that|it)\s+(?:to|for)\s+/i.test(lowerMsg) &&
    memoryContext?.lastMeetingIds?.length
  ) {
    return {
      abortedClarification: false,
      modifyingPendingAction: false,
      fromClarification: false,
      steps: [{ toolName: 'reschedule_meeting', promptText: `Reschedule that meeting ${normalized}`, args: {} }]
    };
  }

  // Contextual follow-up: "Show me the remaining ones." / "Show the rest."
  if (
    /^(?:show(?:\s+me)?|list|get)\s+(?:the\s+)?(?:remaining|rest|next\s+page|more)(?:\s+ones)?\.?$/i.test(lowerMsg) &&
    memoryContext?.lastToolName
  ) {
    const nextOffset = (Number(memoryContext.lastResultOffset) || 0) + (Number(memoryContext.lastResultLimit) || 15);
    return {
      abortedClarification: false,
      modifyingPendingAction: false,
      fromClarification: false,
      steps: [{
        toolName: memoryContext.lastToolName,
        promptText: memoryContext.lastQueryPrompt || normalized,
        args: { ...(memoryContext.lastToolArgs || {}), offset: nextOffset }
      }]
    };
  }

  // Contextual follow-up: "Do the same for the IT department."
  if (
    /^(?:do\s+the\s+same|same\s+thing|repeat\s+that)\s+(?:for|in)\s+/i.test(lowerMsg) &&
    memoryContext?.lastToolName
  ) {
    const dept = resolveDepartment(normalized, data);
    const nextArgs = { ...(memoryContext.lastToolArgs || {}), offset: 0 };
    if (dept) nextArgs.department = dept;
    return {
      abortedClarification: false,
      modifyingPendingAction: false,
      fromClarification: false,
      steps: [{
        toolName: memoryContext.lastToolName,
        promptText: normalized,
        args: nextArgs
      }]
    };
  }

  // Multi-task decomposition: "Create three tasks ... Assign X to A, Y to B and Z to C. All should be completed by Friday."
  const multiAssignMatch = String(message || '').match(/\bcreate\s+(?:two|three|four|five|\d+|multiple)\s+tasks\b[\s\S]*?\bassign\s+([\s\S]+)$/i);
  if (multiAssignMatch) {
    const sharedDeadlineMatch = String(message || '').match(/\b(?:all\s+(?:should\s+be\s+)?(?:completed|due|finished)|due)\s+by\s+([a-z0-9-\s]+?)(?:[.!]|$)/i);
    const sharedDeadline = sharedDeadlineMatch ? `by ${sharedDeadlineMatch[1].trim()}` : '';
    const body = multiAssignMatch[1]
      .replace(/\b(?:all\s+(?:should\s+be\s+)?(?:completed|due|finished)|due)\s+by\s+[a-z0-9-\s]+(?:[.!]|$)/i, '')
      .trim();
    const parts = body.split(/\s*,\s*|\s+\band\b\s+/i).map((p) => p.trim()).filter(Boolean);
    const multiSteps = [];
    for (const rawPart of parts) {
      let partDeadline = '';
      const part = rawPart
        .replace(/[.!]+$/, '')
        .replace(/\s+((?:by|before|on)\s+(?:today|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday|next\s+\w+|\d{4}-\d{2}-\d{2}))$/i, (_, dl) => {
          partDeadline = dl.trim();
          return '';
        })
        .trim();
      const m = part.match(/^(?:the\s+)?(.+?)\s+to\s+([a-z][a-z.'-]+(?:\s+[a-z][a-z.'-]+)?)$/i);
      if (m) {
        const work = m[1].trim();
        const assignee = m[2].trim();
        const effectiveDeadline = partDeadline || sharedDeadline;
        multiSteps.push({
          toolName: 'create_task',
          promptText: `Create a task for ${assignee} to ${work}${effectiveDeadline ? ` ${effectiveDeadline}` : ''}`,
          args: { title: work, assigneeName: assignee }
        });
      }
    }
    if (multiSteps.length >= 2) {
      return {
        abortedClarification: false,
        modifyingPendingAction: false,
        fromClarification: false,
        steps: multiSteps
      };
    }
  }

  const clauses = splitIntoWorkflowClauses(message);
  const steps = [];
  for (const clause of clauses) {
    const toolName = detectClauseTool(clause, { registry, data, memoryContext, user });
    if (toolName) {
      steps.push({ toolName, promptText: clause, args: {} });
    }
  }

  return {
    abortedClarification: false,
    modifyingPendingAction: false,
    fromClarification: false,
    steps
  };
}

module.exports = {
  normalizeConversationalClause,
  splitIntoWorkflowClauses,
  detectClauseTool,
  resolvePendingActionModification,
  resolveClarificationTurn,
  planOperatorActions
};
