const { aiProvider } = require('./aiProvider');
const { normalizeUserText } = require('./nlNormalizer');
const {
  resolveDateISO,
  resolveTimeWindow,
  resolveDepartment,
  resolveEmployee,
  getConfiguredTimeZone
} = require('./nlEntityResolver');

const INTENT_SYSTEM_PROMPT = `You are the Semantic Intent & Parameter Extraction Engine for CentralOps.
Analyze the user's message, conversation history, and working state.
Output ONLY a valid JSON object with this exact structure:
{
  "intent": "schedule_meeting | summon_employee | get_summon_status | update_summon | cancel_summon | create_task | assign_task | update_task | create_announcement | notify_users | create_smart_reminder | create_incident | escalate_incident | query_data | analytics | follow_up_edit | clarify_or_chat",
  "confidence": 0.0-1.0,
  "needsClarification": boolean,
  "clarificationQuestion": string | null,
  "entities": {
    "targetPeople": string[],
    "department": string | null,
    "topic": string | null,
    "dateText": string | null,
    "timeText": string | null,
    "durationMinutes": number | null,
    "priority": "low" | "medium" | "high" | "critical" | null,
    "tone": "formal" | "executive" | "concise" | "standard" | null,
    "location": string | null,
    "userProvidedDescription": boolean
  },
  "reasoning": string
}

Disambiguation rules:
- "Call Rahul" or "Ask Rahul to come to my office" -> "summon_employee".
- "Schedule a call with Rahul" or "Book a video call" -> "schedule_meeting".
- "Tell everyone the deployment is postponed" -> "create_announcement".
- "Rahul isn't completing his work. Give him a reminder." -> "create_smart_reminder" or "notify_users".
- "Move that meeting to afternoon" / "Change it to 45 minutes" / "Make it more formal" -> "follow_up_edit".
- If date/time is genuinely ambiguous (e.g., "sometime next week") and no default is safe, set needsClarification=true and ask a natural, concise question.
- Never invent employee names, deadlines, or facts not present in the message or context.`;

class SemanticIntentService {
  /**
   * Analyzes user input through language normalization, context state, and
   * (when configured) low-temperature structured LLM classification.
   */
  async analyze({ message, history = [], memoryContext = {}, data = {}, user = null }) {
    const normalizedText = normalizeUserText(message);
    const tz = getConfiguredTimeZone(user?.timeZone);
    const workingState = memoryContext?.workingState || {};

    // Check for explicit follow-up refinements ("Make it more formal", "Change it to 45 minutes", "Move it to Friday", "Make the description shorter")
    const followUpPatch = this._detectFollowUpRefinement(normalizedText, workingState, data, tz);
    if (followUpPatch) {
      return {
        normalizedText,
        intent: 'follow_up_edit',
        confidence: 0.95,
        needsClarification: false,
        clarificationQuestion: null,
        followUpPatch,
        entities: followUpPatch.entities || {},
        source: 'context-state'
      };
    }

    // Check deterministic ambiguity signals (e.g. "sometime next week")
    const dateInfo = resolveDateISO(normalizedText, { defaultOffsetDays: null, timeZone: tz });
    if (dateInfo.ambiguous && /\b(meeting|schedule|book|get\s+.*together)\b/i.test(normalizedText)) {
      return {
        normalizedText,
        intent: 'schedule_meeting',
        confidence: 0.88,
        needsClarification: true,
        clarificationQuestion: `Which day and time next week would you like me to schedule that for?`,
        entities: {
          department: resolveDepartment(normalizedText, data),
          topic: null
        },
        source: 'ambiguity-guard'
      };
    }

    // Use external LLM for semantic classification when configured
    const cfg = aiProvider.getConfig();
    if (cfg.isExternalConfigured) {
      try {
        const contextSnippet = JSON.stringify({
          workingState,
          departments: (data.departments || []).map((d) => d.name),
          recentEmployees: (data.employees || []).slice(0, 25).map((e) => ({ name: e.name, department: e.department, position: e.position })),
          timeZone: tz
        });
        const recentHistory = history.slice(-6).map((m) => ({
          role: m.role,
          content: String(m.content || '').slice(0, 400)
        }));

        const llmRes = await aiProvider.generate({
          systemPrompt: `${INTENT_SYSTEM_PROMPT}\n\nWorkspace Context:\n${contextSnippet}`,
          messages: [...recentHistory, { role: 'user', content: normalizedText }],
          temperature: 0.1,
          maxTokens: 500,
          responseFormat: 'json'
        });

        if (llmRes?.text) {
          const parsed = JSON.parse(llmRes.text);
          if (parsed && parsed.intent) {
            return {
              normalizedText,
              intent: parsed.intent,
              confidence: Number(parsed.confidence) || 0.85,
              needsClarification: Boolean(parsed.needsClarification),
              clarificationQuestion: parsed.clarificationQuestion || null,
              entities: parsed.entities || {},
              source: `llm:${cfg.activeProvider}`
            };
          }
        }
      } catch (_) {
        // Gracefully fall back to local semantic analysis
      }
    }

    // Local semantic extraction fallback (deterministic, zero-network)
    const timeInfo = resolveTimeWindow(normalizedText, { timeZone: tz });
    const empRes = resolveEmployee(normalizedText, data.employees || [], memoryContext, data);
    const dept = resolveDepartment(normalizedText, data);

    return {
      normalizedText,
      intent: null, // Defer to operatorPlanner with normalizedText
      confidence: 0.75,
      needsClarification: false,
      clarificationQuestion: null,
      entities: {
        targetPeople: empRes.employee ? [empRes.employee.name] : [],
        ambiguousPeople: empRes.ambiguous ? empRes.ambiguous.map((e) => e.name) : [],
        department: dept,
        date: dateInfo.date,
        startTime: timeInfo.explicit ? timeInfo.startTime : null,
        endTime: timeInfo.explicit ? timeInfo.endTime : null,
        durationMinutes: timeInfo.durationExplicit ? timeInfo.durationMin : null
      },
      source: 'local-semantic'
    };
  }

  _detectFollowUpRefinement(normalizedText, workingState, data, tz) {
    const lower = normalizedText.toLowerCase();
    const hasActiveDraft = Boolean(workingState?.activeIntent || Object.keys(workingState?.draftEntities || {}).length > 0);
    if (!hasActiveDraft) return null;

    const patch = { entities: {} };
    let matched = false;

    if (/\bmake\s+it\s+more\s+formal\b|\bmore\s+formal\b|\bexecutive\s+tone\b/i.test(lower)) {
      patch.tone = 'formal';
      patch.entities.tone = 'formal';
      matched = true;
    }
    if (/\bmake\s+(?:the\s+)?description\s+shorter\b|\bshorter\s+description\b|\bmore\s+concise\b/i.test(lower)) {
      patch.tone = 'concise';
      patch.entities.tone = 'concise';
      matched = true;
    }
    const durMatch = lower.match(/\b(?:change\s+it\s+to|make\s+it)\s+(\d{1,3})\s*(?:min|minutes?)\b/i);
    if (durMatch) {
      patch.entities.durationMinutes = Number(durMatch[1]);
      matched = true;
    }
    if (/\b(?:move|push|change)\s+(?:it|that|the\s+meeting)\s+to\b/i.test(lower)) {
      const d = resolveDateISO(normalizedText, { defaultOffsetDays: null, timeZone: tz });
      const t = resolveTimeWindow(normalizedText, { timeZone: tz });
      if (d.date) patch.entities.date = d.date;
      if (t.explicit) {
        patch.entities.startTime = t.startTime;
        patch.entities.endTime = t.endTime;
      }
      if (d.date || t.explicit) matched = true;
    }
    if (/\badd\s+(?:the\s+)?(.+?)\s+to\s+(?:the\s+)?agenda\b/i.test(lower)) {
      const item = normalizedText.match(/\badd\s+(?:the\s+)?(.+?)\s+to\s+(?:the\s+)?agenda\b/i)?.[1];
      if (item) {
        patch.entities.addAgendaItem = item.trim();
        matched = true;
      }
    }
    if (/\badd\s+(?:the\s+)?(?:project\s+manager|pm|[a-z]+\s+[a-z]+)\b/i.test(lower) && !/\bagenda\b/i.test(lower)) {
      const empRes = resolveEmployee(normalizedText, data.employees || [], {}, data);
      if (empRes.employee) {
        patch.entities.addParticipant = empRes.employee;
        matched = true;
      }
    }

    return matched ? patch : null;
  }
}

module.exports = new SemanticIntentService();
