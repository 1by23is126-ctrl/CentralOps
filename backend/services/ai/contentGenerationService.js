const { aiProvider } = require('./aiProvider');
const { normalizeUserText } = require('./nlNormalizer');

const ROBOTIC_PREFIXES = [
  /^scheduled\s+via\s+centralops\s+ai\s+assistant\s+from\s+prompt:\s*/i,
  /^created\s+via\s+centralops\s+ai\s+operator\.?/i
];

class ContentGenerationService {
  /**
   * Quality-control pass: fixes capitalization, removes robotic echoes,
   * deduplicates sentences, and preserves user-explicit text when supplied.
   */
  validateAndRefineContent(text, { maxLength = 900 } = {}) {
    let cleaned = String(text || '').trim();
    for (const re of ROBOTIC_PREFIXES) {
      cleaned = cleaned.replace(re, '').trim();
    }
    cleaned = cleaned.replace(/^["'](.*)["']$/, '$1').replace(/\s+/g, ' ').trim();
    if (!cleaned) return '';

    // Capitalize first letter
    cleaned = cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
    if (!/[.!?]$/.test(cleaned)) {
      cleaned += '.';
    }

    // Deduplicate identical sentences
    const sentences = cleaned.split(/(?<=[.!?])\s+/);
    const seen = new Set();
    const unique = [];
    for (const s of sentences) {
      const key = s.toLowerCase().trim();
      if (key && !seen.has(key)) {
        seen.add(key);
        unique.push(s);
      }
    }
    let result = unique.join(' ');
    if (result.length > maxLength) {
      result = result.slice(0, maxLength - 1).replace(/\s+\S*$/, '') + '.';
    }
    return result;
  }

  _cleanTopicPhrase(raw) {
    return normalizeUserText(raw)
      .replace(/^(?:please\s+)?(?:schedule|set\s+up|book|create|organize|arrange|have|hold)\s+(?:a\s+|an\s+)?(?:meeting|call|sync|discussion|session|review)\s*/i, '')
      .replace(/\b(?:with|for)\s+(?:the\s+)?(?:entire\s+)?(?:development|engineering|it|qa|operations|product|hr|executive)\s*(?:team|department|guys)?\b/gi, '')
      .replace(/\b(?:with|for)\s+[a-z]+\s+[a-z]+\b/gi, '')
      .replace(/\b(?:tomorrow|today|next\s+\w+|on\s+\w+|at\s+\d+(?::\d+)?\s*(?:am|pm)?|for\s+\d+\s*(?:min|minutes|hr|hours)|morning|afternoon|evening|after\s+lunch)\b/gi, '')
      .replace(/^(?:to\s+discuss|regarding|about|on|to)\s+/i, '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  async generateMeetingContent({
    rawPrompt = '',
    topic = '',
    department = null,
    tone = 'standard',
    userProvidedTitle = null,
    userProvidedDescription = null
  }) {
    // Preserve user-explicit description verbatim (only QC-polished)
    if (userProvidedDescription && userProvidedTitle) {
      return {
        title: userProvidedTitle.trim(),
        description: this.validateAndRefineContent(userProvidedDescription),
        agenda: []
      };
    }

    const cleanTopic = topic || this._cleanTopicPhrase(rawPrompt) || 'Operational Alignment';
    const cfg = aiProvider.getConfig();

    if (cfg.isExternalConfigured) {
      try {
        const llmRes = await aiProvider.generate({
          systemPrompt: `You are an enterprise executive assistant for CentralOps.
Generate a professional meeting title, description, and 3-5 item agenda in valid JSON:
{ "title": string, "description": string, "agenda": string[] }
Rules:
- Tone: ${tone}.
- Be concise, clear, and executive-ready.
- Do NOT invent specific dates, metrics, technical root causes, or commitments not mentioned by the user.`,
          messages: [
            {
              role: 'user',
              content: `User request: "${rawPrompt}"\nTopic: "${cleanTopic}"\nDepartment: "${department || 'Cross-functional'}"\nUser-supplied title: "${userProvidedTitle || ''}"`
            }
          ],
          temperature: 0.45,
          maxTokens: 450,
          responseFormat: 'json'
        });
        if (llmRes?.text) {
          const parsed = JSON.parse(llmRes.text);
          if (parsed?.title && parsed?.description) {
            return {
              title: userProvidedTitle || parsed.title.trim(),
              description: this.validateAndRefineContent(parsed.description),
              agenda: Array.isArray(parsed.agenda) ? parsed.agenda.slice(0, 6) : []
            };
          }
        }
      } catch (_) {}
    }

    // High-craft deterministic synthesis (when offline or local-engine)
    const lower = cleanTopic.toLowerCase();
    let title = userProvidedTitle || '';
    let description = '';
    let agenda = [];

    if (/project\s+progress|development\s+progress|new\s+project/i.test(lower)) {
      title = title || 'Project Development Progress Review';
      description =
        tone === 'concise'
          ? 'Review completed development milestones, evaluate ongoing implementation progress, address technical blockers, and align on next steps.'
          : 'This meeting will review the current progress of the development project, assess completed milestones, evaluate ongoing implementation activities, and identify outstanding deliverables. The discussion will also address technical challenges, development blockers, and potential risks, with the objective of aligning the team on immediate priorities and establishing actionable next steps.';
      agenda = [
        'Review of completed development milestones.',
        'Assessment of ongoing implementation activities.',
        'Discussion of technical challenges and blockers.',
        'Review of outstanding deliverables.',
        'Agreement on priorities and next steps.'
      ];
    } else if (/deploy|release|rollout|outage|incident/i.test(lower)) {
      title = title || (department ? `${department} Deployment & Readiness Sync` : 'Deployment & Operational Readiness Review');
      description =
        tone === 'concise'
          ? `Coordinate ${cleanTopic}, review readiness checks and active blockers, and confirm ownership for next steps.`
          : `This session will focus on ${cleanTopic}, reviewing current readiness, active technical blockers, and operational dependencies. Participants will align on mitigation actions, deployment sequencing, and clear ownership for immediate follow-up.`;
      agenda = [
        `Current status and scope of ${cleanTopic}.`,
        'Review of technical blockers and risk mitigations.',
        'Validation, rollback, and readiness checklist.',
        'Action items and ownership confirmation.'
      ];
    } else {
      const capTopic = cleanTopic.charAt(0).toUpperCase() + cleanTopic.slice(1);
      title = title || (capTopic.length >= 4 ? `${capTopic} Review` : `${department || 'Team'} Alignment Session`);
      description =
        tone === 'concise'
          ? `Discuss ${cleanTopic}, align on priorities, and establish actionable next steps.`
          : `This meeting is convened to discuss ${cleanTopic}${department ? ` with the ${department} team` : ''}, review current status and key dependencies, address any open blockers, and align on immediate priorities and next steps.`;
      agenda = [
        `Context and objectives for ${cleanTopic}.`,
        'Current progress and open items.',
        'Blockers, dependencies, and risk review.',
        'Next steps and action item owners.'
      ];
    }

    return {
      title: title.slice(0, 100),
      description: this.validateAndRefineContent(description),
      agenda
    };
  }

  async generateTaskContent({
    rawPrompt = '',
    topic = '',
    tone = 'standard',
    userProvidedTitle = null,
    userProvidedDescription = null
  }) {
    if (userProvidedDescription && userProvidedTitle) {
      return {
        title: userProvidedTitle.trim(),
        description: this.validateAndRefineContent(userProvidedDescription)
      };
    }

    const cleanTopic =
      topic ||
      normalizeUserText(rawPrompt)
        .replace(/^(?:please\s+)?(?:create|assign|give|add)\s+(?:a\s+)?task\s+(?:for|to)\s+\S+\s*(?:to\s+)?/i, '')
        .replace(/\b(?:by|before|due)\s+.+$/i, '')
        .trim() ||
      'Operational Task';

    const cfg = aiProvider.getConfig();
    if (cfg.isExternalConfigured) {
      try {
        const llmRes = await aiProvider.generate({
          systemPrompt: `You are an enterprise operations assistant for CentralOps.
Generate a professional task title and description in valid JSON: { "title": string, "description": string }.
Rules:
- Tone: ${tone}.
- Do NOT invent deadlines, root causes, technical architectures, or acceptance criteria not stated by the user.
- Keep the description clear, actionable, and concise (2-3 sentences).`,
          messages: [{ role: 'user', content: `Task instruction: "${rawPrompt}"\nTopic: "${cleanTopic}"` }],
          temperature: 0.4,
          maxTokens: 300,
          responseFormat: 'json'
        });
        if (llmRes?.text) {
          const parsed = JSON.parse(llmRes.text);
          if (parsed?.title && parsed?.description) {
            return {
              title: userProvidedTitle || parsed.title.trim(),
              description: this.validateAndRefineContent(parsed.description)
            };
          }
        }
      } catch (_) {}
    }

    const lower = cleanTopic.toLowerCase();
    let title = userProvidedTitle || '';
    let description = '';

    if (/login|auth|sign\s*in|password|sso/i.test(lower)) {
      title = title || 'Investigate and Resolve Authentication Issues';
      description =
        tone === 'concise'
          ? 'Investigate the reported login issue, implement the necessary fix, and verify authentication workflows without regressions.'
          : 'Investigate the reported login failure, identify the underlying authentication issue, implement the necessary corrective changes, and validate the login workflow across the relevant application scenarios. Document the root cause and verify that the fix does not introduce regressions.';
    } else if (/database|migration|schema|sql|db/i.test(lower)) {
      title = title || 'Execute and Validate Database Migration';
      description =
        tone === 'concise'
          ? `Complete ${cleanTopic}, verify data integrity, and confirm application compatibility.`
          : `Plan and execute ${cleanTopic} while ensuring data integrity and minimal operational disruption. Validate schema changes, verify application compatibility, and document completion status.`;
    } else {
      const cap = cleanTopic.charAt(0).toUpperCase() + cleanTopic.slice(1);
      title = title || cap.slice(0, 90);
      description =
        tone === 'concise'
          ? `Complete ${cleanTopic}, validate the outcome, and update task status upon completion.`
          : `Execute the required work to complete ${cleanTopic}. Review relevant context, implement and validate the necessary changes, and document the outcome before marking the task complete.`;
    }

    return {
      title: title.slice(0, 100),
      description: this.validateAndRefineContent(description)
    };
  }

  async generateAnnouncementContent({ rawPrompt = '', topic = '', tone = 'standard' }) {
    const clean =
      topic ||
      normalizeUserText(rawPrompt)
        .replace(/^(?:please\s+)?(?:tell\s+everyone|broadcast|announce|create\s+(?:an?\s+)?announcement(?:\s+that|\s+about)?)\s*/i, '')
        .trim();

    if (/deployment\s+is\s+postponed|postpone.*deployment/i.test(clean)) {
      return {
        title: 'Deployment Schedule Update: Postponed',
        message: this.validateAndRefineContent(
          'Please be advised that the scheduled deployment has been postponed until further notice. Relevant teams will share an updated deployment window and next steps shortly.'
        )
      };
    }

    const cap = clean.charAt(0).toUpperCase() + clean.slice(1);
    return {
      title: cap.length > 60 ? `${cap.slice(0, 57)}...` : cap,
      message: this.validateAndRefineContent(
        tone === 'formal' ? `Please note the following organizational update: ${cap}` : cap
      )
    };
  }
}

module.exports = new ContentGenerationService();
