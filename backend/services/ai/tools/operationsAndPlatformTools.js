const complianceService = require('../../complianceService');
const interviewService = require('../../interviewService');
const analyticsService = require('../../analyticsService');
const notificationService = require('../../notificationService');
const profileService = require('../../profileService');
const auditService = require('../../auditService');
const aiService = require('../../aiService');
const intelligenceService = require('../intelligenceService');
const reportService = require('../reportService');
const {
  resolveDateISO,
  resolveTimeWindow,
  resolveDepartment,
  resolvePolicy,
  resolveInterview,
  resolveNavigationTarget
} = require('../nlEntityResolver');

function registerOperationsAndPlatformTools(registry) {
  // ==================== NAVIGATION & CAPABILITY DISCOVERY ====================
  registry.registerTool({
    name: 'navigate_to_page',
    module: 'navigation',
    label: 'Navigate to Module',
    description: 'Open or switch to an authorized CentralOps page/module in the browser.',
    allowedRoles: ['admin', 'manager', 'employee'],
    kind: 'navigation',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string' },
        destination: { type: 'string' }
      }
    },
    async prepare({ promptText, args, user, ClarificationError }) {
      const target =
        (args.path && resolveNavigationTarget(args.path)) ||
        resolveNavigationTarget(args.destination || promptText);

      if (!target) {
        throw new ClarificationError(
          'Which page would you like to open? (e.g., Dashboard, Tasks, Meetings, Priority Queue, Analytics, Teams, Alerts, Compliance, Employees, Interviews, Settings, or Profile)',
          { toolName: 'navigate_to_page', missingFields: ['destination'] }
        );
      }

      if (!target.roles.includes(user.role)) {
        const err = new Error(
          `Your current role (${String(user.role).toUpperCase()}) does not have authorization to open ${target.label} (${target.path}).`
        );
        err.statusCode = 403;
        err.isAuthorizationDenied = true;
        throw err;
      }

      return {
        actionLabel: `Open ${target.label}`,
        summary: `Navigate to ${target.label} (${target.path})`,
        args: { path: target.path, label: target.label }
      };
    },
    async execute({ args }) {
      return {
        recordType: 'navigation',
        route: args.path,
        clientEffect: {
          type: 'navigate',
          path: args.path,
          label: args.label
        },
        message: `Opening **${args.label}** ([${args.path}](${args.path})).`
      };
    }
  });

  registry.registerTool({
    name: 'list_available_operations',
    module: 'navigation',
    label: 'List Available Operator Commands',
    description: 'Show all CentralOps operations and modules you can control by voice or text.',
    allowedRoles: ['admin', 'manager', 'employee'],
    kind: 'query',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        module: { type: 'string', description: 'Optional module name to filter available operations' }
      }
    },
    async execute({ user }) {
      const catalog = registry.getPublicCatalog(user);
      const byModule = {};
      for (const t of catalog) {
        if (!byModule[t.module]) byModule[t.module] = [];
        byModule[t.module].push(t);
      }
      const sections = Object.entries(byModule).map(
        ([mod, items]) =>
          `- **${mod.replace(/_/g, ' ').toUpperCase()}**: ${items.map((i) => i.label).join(', ')}`
      );
      return {
        recordType: 'operator_catalog',
        route: '/ai-assistant',
        message:
          `### Authorized Voice & Text Operations (${String(user.role).toUpperCase()} Scope — ${catalog.length} tools)\n\n` +
          sections.join('\n') +
          `\n\nSpeak using the microphone button or type any single or multi-step command in plain English.`,
        record: { totalTools: catalog.length, modules: Object.keys(byModule) }
      };
    }
  });

  // ==================== COMPLIANCE & POLICIES ====================
  registry.registerTool({
    name: 'acknowledge_policy',
    module: 'compliance',
    label: 'Acknowledge Compliance Policy',
    description: 'Record your acknowledgment of an active compliance policy.',
    allowedRoles: ['admin', 'manager', 'employee'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        policyId: { type: 'string', description: 'ID of the compliance policy to acknowledge' },
        title: { type: 'string', description: 'Optional policy title to resolve if ID is unknown' }
      }
    },
    async prepare({ promptText, args, user, data, ClarificationError }) {
      const policies = data.compliance || (await complianceService.getAllPolicies({ status: 'active' }));
      let policy =
        (args.policyId && policies.find((p) => String(p.id) === String(args.policyId))) ||
        resolvePolicy(promptText, policies);

      if (!policy && /\b(unacknowledged|pending|remaining|next)\b/i.test(promptText)) {
        policy = policies.find((p) => !(p.acknowledgedBy || []).map(String).includes(String(user.id)));
      }

      if (!policy) {
        const list = policies.map((p) => `#${p.id} "${p.title}"`).join(', ') || 'none';
        throw new ClarificationError(
          `Which compliance policy would you like to acknowledge? Active policies: ${list}.`,
          { toolName: 'acknowledge_policy', missingFields: ['policyId'] }
        );
      }

      const already = (policy.acknowledgedBy || []).map(String).includes(String(user.id));
      return {
        actionLabel: 'Acknowledge Compliance Policy',
        summary: `Acknowledge compliance policy #${policy.id} (**"${policy.title}"**, v${policy.version || '1.0'}).`,
        reasoning: already
          ? 'You have already acknowledged this policy; confirming is idempotent.'
          : 'Records your formal policy acknowledgment in audit logs.',
        warnings: [],
        args: { policyId: String(policy.id), policyTitle: policy.title }
      };
    },
    async execute({ args, user }) {
      const policy = await complianceService.acknowledgePolicy(String(args.policyId), user.id);
      return {
        recordType: 'compliance_policy',
        recordId: policy.id,
        route: '/compliance',
        message: `Compliance policy #${policy.id} (**"${policy.title}"**) acknowledged for ${user.name}.`,
        record: policy
      };
    }
  });

  registry.registerTool({
    name: 'create_policy',
    module: 'compliance',
    label: 'Publish Compliance Policy',
    description: 'Create and publish a new organizational compliance policy.',
    allowedRoles: ['admin'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'sensitive',
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        category: { type: 'string' },
        description: { type: 'string' },
        content: { type: 'string' },
        effectiveDate: { type: 'string' }
      },
      required: ['title']
    },
    async prepare({ promptText, args, ClarificationError }) {
      let title = (args.title || '').trim();
      if (!title) {
        const cleaned = String(promptText || '')
          .replace(/^(please\s+)?(create|publish|add|draft)\s+(a\s+)?(new\s+)?(compliance\s+)?policy\s*(called|named|for|on|:)?\s*/i, '')
          .trim();
        title = cleaned.split(/[:.—-]/)[0]?.trim() || '';
      }
      if (!title || title.length < 3) {
        throw new ClarificationError(
          'What is the title and summary of the compliance policy to publish? (e.g., `Create a compliance policy: Remote Device Encryption Policy`)',
          { toolName: 'create_policy', missingFields: ['title'] }
        );
      }

      const lower = String(promptText || '').toLowerCase();
      const category =
        args.category ||
        (/security|encryption|access|password/.test(lower)
          ? 'Information Security'
          : /privacy|gdpr|data/.test(lower)
            ? 'Data Privacy'
            : /hr|conduct|leave|workplace/.test(lower)
              ? 'HR & Workplace'
              : 'Governance');
      const effectiveDate = args.effectiveDate || resolveDateISO(promptText, { defaultOffsetDays: 0 }).date;
      const description = args.description || String(promptText).trim();

      return {
        actionLabel: 'Publish Compliance Policy',
        summary: `Publish new **${category}** policy **"${title.slice(0, 90)}"** (effective ${effectiveDate}).`,
        reasoning: 'Admin-only compliance policy creation.',
        warnings: ['Requires acknowledgment tracking across active staff.'],
        args: {
          title: title.slice(0, 120),
          category,
          description,
          content: args.content || description,
          effectiveDate
        }
      };
    },
    async execute({ args, user }) {
      const policy = await complianceService.createPolicy(args, user.id);
      return {
        recordType: 'compliance_policy',
        recordId: policy.id,
        route: '/compliance',
        message: `Compliance policy #${policy.id} (**"${policy.title}"**) published.`,
        record: policy
      };
    }
  });

  registry.registerTool({
    name: 'delete_policy',
    module: 'compliance',
    label: 'Delete Compliance Policy',
    description: 'Delete a compliance policy record.',
    allowedRoles: ['admin'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'destructive',
    parameters: {
      type: 'object',
      properties: {
        policyId: { type: 'string', description: 'ID of the compliance policy to delete' }
      }
    },
    async prepare({ promptText, args, data, ClarificationError }) {
      const policies = await complianceService.getAllPolicies();
      const policy =
        (args.policyId && policies.find((p) => String(p.id) === String(args.policyId))) ||
        resolvePolicy(promptText, policies.length ? policies : data.compliance);
      if (!policy) {
        throw new ClarificationError('Which compliance policy ID or title should be deleted?', {
          toolName: 'delete_policy',
          missingFields: ['policyId']
        });
      }
      return {
        actionLabel: 'Delete Compliance Policy',
        riskLevel: 'destructive',
        summary: `Permanently delete compliance policy #${policy.id} (**"${policy.title}"**).`,
        reasoning: 'Admin-only policy removal.',
        warnings: ['Destructive action: removes policy and acknowledgment records.'],
        args: { policyId: String(policy.id), policyTitle: policy.title }
      };
    },
    async execute({ args, user }) {
      await complianceService.deletePolicy(String(args.policyId), user.id);
      return {
        recordType: 'compliance_policy',
        recordId: String(args.policyId),
        route: '/compliance',
        message: `Compliance policy #${args.policyId} deleted.`,
        record: { id: String(args.policyId), deleted: true }
      };
    }
  });

  registry.registerTool({
    name: 'run_compliance_audit',
    module: 'compliance',
    label: 'Compliance Status & Audit Report',
    description: 'Generate an organizational compliance report showing acknowledgment rates and gaps.',
    allowedRoles: ['admin', 'manager'],
    kind: 'query',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        category: { type: 'string', description: 'Optional compliance policy category filter' }
      }
    },
    async execute() {
      const report = await complianceService.getComplianceReport();
      const s = report.summary || {};
      const rows = (report.checklists || report.policies || [])
        .slice(0, 8)
        .map(
          (p) =>
            `| #${p.id} | ${p.title} | ${p.category || 'General'} | ${p.completionScore ?? p.acknowledgmentRate ?? p.completionRate ?? 0}% |`
        )
        .join('\n');
      return {
        recordType: 'compliance_report',
        route: '/compliance',
        message:
          `### Organizational Compliance Report\n` +
          `- **Active Policies**: ${s.totalPolicies ?? s.activePolicies ?? '—'}\n` +
          `- **Overall Acknowledgment Rate**: **${s.averageCompletion ?? s.overallComplianceRate ?? '—'}%**\n` +
          `- **Open High-Risk Gaps**: ${s.openViolations ?? 0}\n` +
          (rows ? `\n| ID | Policy | Category | Rate |\n|---|---|---|---|\n${rows}` : ''),
        record: report
      };
    }
  });

  // ==================== INTERVIEWS & HIRING ====================
  registry.registerTool({
    name: 'schedule_interview',
    module: 'interviews',
    label: 'Schedule Candidate Interview',
    description: 'Schedule a new candidate interview and compute initial candidate profile score.',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'standard',
    parameters: {
      type: 'object',
      properties: {
        candidateName: { type: 'string' },
        candidateEmail: { type: 'string' },
        position: { type: 'string' },
        department: { type: 'string' },
        date: { type: 'string' },
        time: { type: 'string' },
        interviewType: { type: 'string' }
      },
      required: ['candidateName', 'candidateEmail', 'position', 'department']
    },
    async prepare({ promptText, args, user, data, ClarificationError }) {
      const text = String(promptText || '');
      const emailMatch = text.match(/\b([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})\b/i);
      const candidateEmail = (args.candidateEmail || emailMatch?.[1] || '').trim().toLowerCase();

      let candidateName = (args.candidateName || '').trim();
      if (!candidateName) {
        const m = text.match(/\b(?:with|for|candidate)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,2})\b/);
        if (m) candidateName = m[1].trim();
      }

      let department = args.department || resolveDepartment(text, data);
      if (!department && user.role === 'manager' && data.departments?.length === 1) {
        department = data.departments[0].name;
      }

      let position = (args.position || '').trim();
      if (!position) {
        const pm = text.match(/\b(?:for\s+(?:the\s+)?|as\s+(?:an?\s+)?|position\s+)([A-Za-z][A-Za-z\s/&]{2,40}?(?:Engineer|Developer|Designer|Analyst|Manager|Lead|Specialist|Architect))\b/i);
        if (pm) position = pm[1].trim();
      }

      const missing = [];
      if (!candidateName) missing.push('candidate name');
      if (!candidateEmail) missing.push('candidate email');
      if (!position) missing.push('position');
      if (!department) missing.push('department');

      if (missing.length > 0) {
        throw new ClarificationError(
          `To schedule an interview, please provide: **${missing.join(', ')}** (e.g., \`Schedule an interview with Meera Nair meera@gmail.com for Senior Backend Engineer in Engineering tomorrow at 11:00\`).`,
          {
            toolName: 'schedule_interview',
            missingFields: missing,
            draftArgs: { candidateName, candidateEmail, position, department }
          }
        );
      }

      const date = args.date || resolveDateISO(text, { defaultOffsetDays: 2 }).date;
      const { startTime } = resolveTimeWindow(text, { defaultStart: '11:00' });
      const time = args.time || startTime;
      const interviewType =
        args.interviewType ||
        (/\bsystem\s+design\b/i.test(text)
          ? 'system-design'
          : /\b(hr|behavioral|culture)\b/i.test(text)
            ? 'behavioral'
            : 'technical');

      return {
        actionLabel: 'Schedule Candidate Interview',
        summary: `Schedule **${interviewType}** interview with **${candidateName}** (${candidateEmail}) for **${position}** (${department}) on ${date} at ${time}.`,
        reasoning: 'Validated candidate and scheduling fields.',
        warnings: [],
        args: {
          candidateName,
          candidateEmail,
          position,
          department,
          date,
          time,
          interviewType,
          interviewers: [String(user.id)]
        }
      };
    },
    async execute({ args, user }) {
      const interview = await interviewService.createInterview(args, user.id);
      return {
        recordType: 'interview',
        recordId: interview.id,
        route: '/interviews',
        message: `Interview #${interview.id} scheduled with **${interview.candidateName}** for **${interview.position}** on ${String(interview.date).slice(0, 10)} at ${interview.time} (AI Profile Score: ${interview.aiScore}).`,
        record: interview
      };
    }
  });

  registry.registerTool({
    name: 'update_interview',
    module: 'interviews',
    label: 'Update Interview Status / Decision',
    description: 'Update an interview status (scheduled, completed, cancelled) or hiring decision (selected, rejected, on-hold).',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'standard',
    parameters: {
      type: 'object',
      properties: {
        interviewId: { type: 'string', description: 'ID of the interview record' },
        status: { type: 'string', enum: ['scheduled', 'completed', 'cancelled'], description: 'New interview status' },
        decision: { type: 'string', enum: ['pending', 'selected', 'rejected', 'on-hold'], description: 'Hiring decision' }
      }
    },
    async prepare({ promptText, args, data, ClarificationError }) {
      const interview =
        (args.interviewId && data.interviews.find((i) => String(i.id) === String(args.interviewId))) ||
        resolveInterview(promptText, data.interviews);
      if (!interview) {
        throw new ClarificationError('Which candidate interview should I update? Mention the candidate name or interview ID.', {
          toolName: 'update_interview',
          missingFields: ['interviewId']
        });
      }

      const lower = String(promptText || '').toLowerCase();
      const updates = {};
      if (args.status) updates.status = args.status;
      else if (/\bcancel(?:led)?\b/.test(lower)) updates.status = 'cancelled';
      else if (/\bcomplete(?:d)?\b/.test(lower)) updates.status = 'completed';

      if (args.decision) updates.decision = args.decision;
      else if (/\b(select|selected|hire|offer|approve)\b/.test(lower)) {
        updates.decision = 'selected';
        updates.status = updates.status || 'completed';
      } else if (/\b(reject|rejected|decline)\b/.test(lower)) {
        updates.decision = 'rejected';
        updates.status = updates.status || 'completed';
      }

      const d = resolveDateISO(promptText, { defaultOffsetDays: null });
      if (d.explicit && d.date) updates.date = d.date;
      const tw = resolveTimeWindow(promptText);
      if (tw.explicit) updates.time = tw.startTime;

      if (Object.keys(updates).length === 0) {
        throw new ClarificationError(
          `What update should I apply to **${interview.candidateName}**'s interview (#${interview.id})? (e.g., mark completed, decision selected/rejected, or new date/time)`,
          { toolName: 'update_interview', missingFields: ['updates'], draftArgs: { interviewId: String(interview.id) } }
        );
      }

      return {
        actionLabel: 'Update Interview',
        summary: `Update interview #${interview.id} (${interview.candidateName}): ${Object.entries(updates).map(([k, v]) => `${k}=${v}`).join(', ')}.`,
        reasoning: `Matched interview #${interview.id}.`,
        warnings: [],
        args: { interviewId: String(interview.id), updates }
      };
    },
    async execute({ args, user }) {
      const updated = await interviewService.updateInterview(String(args.interviewId), args.updates, user.id);
      return {
        recordType: 'interview',
        recordId: updated.id,
        route: '/interviews',
        message: `Interview #${updated.id} (**${updated.candidateName}**) updated.`,
        record: updated
      };
    }
  });

  registry.registerTool({
    name: 'add_interview_feedback',
    module: 'interviews',
    label: 'Add Interview Feedback',
    description: 'Submit rating and feedback comments for a candidate interview.',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'standard',
    parameters: {
      type: 'object',
      properties: {
        interviewId: { type: 'string', description: 'ID of the interview' },
        rating: { type: 'number', description: 'Candidate rating score (1-5)' },
        comments: { type: 'string', description: 'Structured interview feedback comments' }
      }
    },
    async prepare({ promptText, args, data, ClarificationError }) {
      const interview =
        (args.interviewId && data.interviews.find((i) => String(i.id) === String(args.interviewId))) ||
        resolveInterview(promptText, data.interviews);
      if (!interview) {
        throw new ClarificationError('Which candidate interview is this feedback for?', {
          toolName: 'add_interview_feedback',
          missingFields: ['interviewId']
        });
      }

      const ratingMatch = String(promptText || '').match(/\b([1-5])\s*(?:\/\s*5|\s*stars?|\s*out\s+of\s+5)\b/i);
      const rating = Number(args.rating || ratingMatch?.[1] || 4);
      const comments =
        args.comments ||
        String(promptText || '')
          .replace(/^(please\s+)?(add|submit|record|log)\s+(interview\s+)?feedback\s*(for\s+[\w\s#]+?)?(:|\s+-\s+|\s+that\s+)/i, '')
          .trim();

      if (!comments || comments.length < 4) {
        throw new ClarificationError(
          `What feedback comments (and optional 1–5 rating) should I log for **${interview.candidateName}**?`,
          { toolName: 'add_interview_feedback', missingFields: ['comments'], draftArgs: { interviewId: String(interview.id) } }
        );
      }

      return {
        actionLabel: 'Submit Interview Feedback',
        summary: `Add feedback (${rating}/5) for **${interview.candidateName}** (#${interview.id}): "${comments.slice(0, 90)}".`,
        reasoning: `Matched candidate ${interview.candidateName}.`,
        warnings: [],
        args: { interviewId: String(interview.id), rating, comments }
      };
    },
    async execute({ args, user }) {
      const updated = await interviewService.addFeedback(
        String(args.interviewId),
        { rating: args.rating, comments: args.comments, recommendation: args.rating >= 4 ? 'hire' : 'hold' },
        user.id
      );
      return {
        recordType: 'interview',
        recordId: updated.id,
        route: '/interviews',
        message: `Feedback logged for **${updated.candidateName}** (updated AI Score: ${updated.aiScore}).`,
        record: updated
      };
    }
  });

  registry.registerTool({
    name: 'delete_interview',
    module: 'interviews',
    label: 'Delete Interview',
    description: 'Permanently delete a candidate interview record.',
    allowedRoles: ['admin', 'manager'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'destructive',
    parameters: {
      type: 'object',
      properties: {
        interviewId: { type: 'string', description: 'ID of the interview to delete' },
        candidateName: { type: 'string', description: 'Candidate name to resolve if ID is omitted' }
      }
    },
    async prepare({ promptText, args, data, ClarificationError }) {
      const interview =
        (args.interviewId && data.interviews.find((i) => String(i.id) === String(args.interviewId))) ||
        resolveInterview(promptText, data.interviews);
      if (!interview) {
        throw new ClarificationError('Which interview ID or candidate name should be deleted?', {
          toolName: 'delete_interview',
          missingFields: ['interviewId']
        });
      }
      return {
        actionLabel: 'Delete Interview',
        riskLevel: 'destructive',
        summary: `Permanently delete interview #${interview.id} for **${interview.candidateName}** (${interview.position}).`,
        reasoning: `Matched interview #${interview.id}.`,
        warnings: ['Destructive action: removes candidate interview and feedback history.'],
        args: { interviewId: String(interview.id), candidateName: interview.candidateName }
      };
    },
    async execute({ args, user }) {
      await interviewService.deleteInterview(String(args.interviewId), user.id);
      return {
        recordType: 'interview',
        recordId: String(args.interviewId),
        route: '/interviews',
        message: `Interview #${args.interviewId} (${args.candidateName || 'candidate'}) deleted.`,
        record: { id: String(args.interviewId), deleted: true }
      };
    }
  });

  registry.registerTool({
    name: 'list_interviews',
    module: 'interviews',
    label: 'List & Search Candidate Interviews',
    description: 'View or filter candidate interviews by status, department, or ranked score.',
    allowedRoles: ['admin', 'manager'],
    kind: 'query',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        status: { type: 'string' },
        department: { type: 'string' },
        query: { type: 'string' }
      }
    },
    async prepare({ promptText, args, data }) {
      const lower = String(promptText || '').toLowerCase();
      const status =
        args.status ||
        (/\bscheduled\b/.test(lower)
          ? 'scheduled'
          : /\bcompleted\b/.test(lower)
            ? 'completed'
            : /\bcancelled\b/.test(lower)
              ? 'cancelled'
              : null);
      const department = args.department || resolveDepartment(promptText, data);
      return {
        actionLabel: 'Search Candidate Interviews',
        summary: 'Search interviews in authorized scope',
        args: { status, department, query: args.query || '' }
      };
    },
    async execute({ args, data }) {
      let list = [...(data?.interviews || (await interviewService.getRankedCandidates()))];
      if (args?.status) {
        list = list.filter((i) => String(i.status).toLowerCase() === String(args.status).toLowerCase());
      }
      if (args?.department) {
        list = list.filter((i) => String(i.department).toLowerCase() === String(args.department).toLowerCase());
      }
      if (args?.query) {
        const q = String(args.query).toLowerCase();
        list = list.filter((i) => `${i.candidateName} ${i.position} ${i.department}`.toLowerCase().includes(q));
      }
      if (!list.length) {
        return {
          recordType: 'interviews',
          route: '/interviews',
          message: 'No matching candidate interviews found in your authorized scope.',
          record: []
        };
      }
      const rows = [...list]
        .sort((a, b) => (b.aiScore || 0) - (a.aiScore || 0))
        .slice(0, 10)
        .map(
          (i) =>
            `| #${i.id} | ${i.candidateName} | ${i.position} | ${i.department} | ${String(i.date).slice(0, 10)} ${i.time || ''} | ${i.status} | ${i.aiScore ?? '—'} |`
        )
        .join('\n');
      return {
        recordType: 'interviews',
        route: '/interviews',
        message:
          `### Candidate Interview Pipeline (${list.length})\n\n` +
          `| ID | Candidate | Position | Department | Schedule | Status | Score |\n|---|---|---|---|---|---|---|\n${rows}`,
        record: list
      };
    }
  });

  // ==================== PRIORITY QUEUE, ANALYTICS, REPORTS, BRIEFS ====================
  registry.registerTool({
    name: 'get_priority_queue',
    module: 'priority_queue',
    label: 'Inspect AI Priority Queue',
    description: 'Fetch live ranked Priority Queue tasks with urgency scores and dependency blockers.',
    allowedRoles: ['admin', 'manager', 'employee'],
    kind: 'query',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: 'Optional maximum number of priority queue items to return' }
      }
    },
    async execute({ user, data }) {
      const pq = await intelligenceService.getPriorityQueue(user, data);
      const top = (pq.queue || []).slice(0, 8);
      if (top.length === 0) {
        return {
          recordType: 'priority_queue',
          route: '/priority-queue',
          message: 'Your Priority Queue is clear — no active tasks require attention.',
          record: pq
        };
      }
      const rows = top
        .map(
          (q) =>
            `| #${q.id} | ${q.title} | ${q.assigneeName} | ${q.urgencyLabel.toUpperCase()} (${q.priorityScore}) | ${q.blockedBy?.length ? `Blocked (${q.blockedBy.length})` : q.status} | ${q.deadline ? String(q.deadline).slice(0, 10) : '—'} |`
        )
        .join('\n');
      return {
        recordType: 'priority_queue',
        route: '/priority-queue',
        message:
          `### Live AI Priority Queue (Top ${top.length} of ${pq.queue.length})\n\n` +
          `| ID | Task | Assignee | Urgency (Score) | State | Deadline |\n|---|---|---|---|---|---|\n${rows}`,
        record: pq
      };
    }
  });

  registry.registerTool({
    name: 'get_analytics_summary',
    module: 'analytics',
    label: 'Workspace Analytics & BI Summary',
    description: 'Fetch live analytics KPIs, completion velocity, project health, and department performance.',
    allowedRoles: ['admin', 'manager', 'employee'],
    kind: 'query',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        department: { type: 'string', description: 'Optional department name to filter analytics' }
      }
    },
    async prepare({ promptText, args, data }) {
      const department = args.department || resolveDepartment(promptText, data);
      return {
        actionLabel: 'Analytics Summary',
        summary: 'Load live Business Intelligence metrics',
        args: { department }
      };
    },
    async execute({ args, user }) {
      const [bi, dash] = await Promise.all([
        intelligenceService.getBusinessIntelligence(user, { department: args.department || null }),
        analyticsService.getDashboardStats(user.id, user.role)
      ]);
      const m = bi.calculatedMetrics || {};
      const ov = dash.overview || {};
      const projRows = (m.projectProgress || [])
        .slice(0, 6)
        .map((p) => `| ${p.name} | ${p.status} | ${p.completionPercentage}% | ${p.overdueTasks ?? 0} |`)
        .join('\n');
      const deptRows = (m.departmentBreakdown || dash.departmentPerformance || [])
        .slice(0, 8)
        .map((d) => `| ${d.department || d.name} | ${d.employeeCount ?? d.members ?? '—'} | ${d.activeTasks ?? d.openTasks ?? '—'} | ${d.overdueTasks ?? 0} | ${d.completionRate ?? '—'}% |`)
        .join('\n');
      return {
        recordType: 'analytics',
        route: '/analytics',
        message:
          `### Analytics & Business Intelligence (${String(user.role).toUpperCase()} Scope${args.department ? ` · ${args.department}` : ''})\n` +
          `- **Task Completion Rate**: **${m.completionRate ?? ov.completionRate ?? 0}%** (${m.completedTasks ?? 0}/${m.totalTasks ?? 0} tasks)\n` +
          `- **Active Overdue Tasks**: **${m.overdueTasks ?? 0}**\n` +
          (deptRows ? `\n**Department Workload & Overdue Distribution:**\n| Department | Staff | Active Tasks | Overdue | Completion |\n|---|---|---|---|---|\n${deptRows}\n` : '') +
          (projRows ? `\n**Project Health:**\n| Project | Status | Completion | Overdue Tasks |\n|---|---|---|---|\n${projRows}` : ''),
        record: { bi, dashboard: dash }
      };
    }
  });

  registry.registerTool({
    name: 'generate_report',
    module: 'analytics',
    label: 'Generate Operational Report',
    description: 'Generate a structured operational report (executive_summary, project_status, department_performance, or risk_compliance).',
    allowedRoles: ['admin', 'manager', 'employee'],
    kind: 'query',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        reportType: {
          type: 'string',
          enum: ['executive_summary', 'project_status', 'department_performance', 'risk_compliance'],
          description: 'Type of operational report to generate'
        }
      }
    },
    async prepare({ promptText, args }) {
      const lower = String(promptText || '').toLowerCase();
      const reportType =
        args.reportType ||
        (/project/.test(lower)
          ? 'project_status'
          : /department|team|velocity/.test(lower)
            ? 'department_performance'
            : /risk|compliance|sla/.test(lower)
              ? 'risk_compliance'
              : 'executive_summary');
      return {
        actionLabel: 'Generate Operational Report',
        summary: `Generate ${reportType} report`,
        args: { reportType }
      };
    },
    async execute({ args, user }) {
      const report = await reportService.generateReport({ reportType: args.reportType }, user);
      return {
        recordType: 'report',
        route: '/analytics',
        message: report.markdownExport || `### ${report.title || 'Operational Report'}\n${report.summary || ''}`,
        record: report
      };
    }
  });

  registry.registerTool({
    name: 'draft_operational_brief',
    module: 'analytics',
    label: 'Draft Operational Brief',
    description: 'Draft a daily standup brief, risk escalation brief, compliance reminder, or meeting agenda.',
    allowedRoles: ['admin', 'manager'],
    kind: 'query',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        briefType: {
          type: 'string',
          enum: ['standup_brief', 'risk_escalation_brief', 'compliance_reminder', 'meeting_agenda'],
          description: 'Category of operational brief to draft'
        }
      }
    },
    async prepare({ promptText, args }) {
      const lower = String(promptText || '').toLowerCase();
      const briefType =
        args.briefType ||
        (/risk|escalat/.test(lower)
          ? 'risk_escalation'
          : /compliance|policy/.test(lower)
            ? 'compliance_reminder'
            : /agenda/.test(lower)
              ? 'meeting_agenda'
              : 'standup');
      return {
        actionLabel: 'Draft Operational Brief',
        summary: `Draft ${briefType} brief`,
        args: { briefType }
      };
    },
    async execute({ args, user }) {
      const brief = await aiService.draftOperationalBrief(args.briefType, user);
      return {
        recordType: 'brief',
        route: '/ai-assistant',
        message: `### ${brief.title || 'Operational Brief'}\n\n${brief.body || ''}`,
        record: brief
      };
    }
  });

  // ==================== NOTIFICATIONS, PROFILE & AUDIT LOGS ====================
  registry.registerTool({
    name: 'list_notifications',
    module: 'notifications',
    label: 'Check My Notifications',
    description: 'List your recent notifications and unread notification count.',
    allowedRoles: ['admin', 'manager', 'employee'],
    kind: 'query',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        unreadOnly: { type: 'boolean', description: 'If true, return only unread notifications' }
      }
    },
    async execute({ user }) {
      const list = await notificationService.getNotifications(user.id);
      const unread = list.filter((n) => !n.read);
      if (list.length === 0) {
        return {
          recordType: 'notifications',
          route: '/dashboard',
          message: 'You have no notifications.',
          record: { unreadCount: 0, notifications: [] }
        };
      }
      const rows = list
        .slice(0, 8)
        .map((n) => `| ${n.read ? 'Read' : '**UNREAD**'} | ${n.category || 'general'} | ${n.title} | ${n.message} |`)
        .join('\n');
      return {
        recordType: 'notifications',
        route: '/dashboard',
        message:
          `### Your Notifications (${unread.length} unread of ${list.length})\n\n` +
          `| State | Category | Title | Details |\n|---|---|---|---|\n${rows}`,
        record: { unreadCount: unread.length, notifications: list.slice(0, 15) }
      };
    }
  });

  registry.registerTool({
    name: 'mark_notifications_read',
    module: 'notifications',
    label: 'Mark Notifications as Read',
    description: 'Mark all of your unread notifications as read.',
    allowedRoles: ['admin', 'manager', 'employee'],
    kind: 'mutation',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        markAll: { type: 'boolean', description: 'Mark all unread notifications as read (default true)' }
      }
    },
    async execute({ user }) {
      const before = await notificationService.getUnreadCount(user.id);
      await notificationService.markAllAsRead(user.id);
      return {
        recordType: 'notifications',
        recordId: String(user.id),
        route: '/dashboard',
        message: `Marked **${before}** unread notification(s) as read.`,
        record: { markedRead: before }
      };
    }
  });

  registry.registerTool({
    name: 'update_my_profile',
    module: 'profile',
    label: 'Update My Profile',
    description: 'Update your personal CentralOps profile (phone, bio, or display name).',
    allowedRoles: ['admin', 'manager', 'employee'],
    kind: 'mutation',
    requiresConfirmation: true,
    riskLevel: 'standard',
    parameters: {
      type: 'object',
      properties: {
        name: { type: 'string', description: 'Updated display name' },
        phone: { type: 'string', description: 'Updated phone number' },
        bio: { type: 'string', description: 'Updated profile bio' }
      }
    },
    async prepare({ promptText, args, ClarificationError }) {
      const text = String(promptText || '');
      const updates = {};
      if (args.phone) updates.phone = String(args.phone).trim();
      else {
        const ph = text.match(/\bphone(?:\s+number)?\s+(?:to\s+)?([+\d][\d\s-]{7,18})\b/i);
        if (ph) updates.phone = ph[1].trim();
      }
      if (args.bio) updates.bio = String(args.bio).trim();
      else {
        const bm = text.match(/\bbio\s+(?:to\s+)?"?([^"\n]{4,180})"?$/i);
        if (bm) updates.bio = bm[1].trim();
      }
      if (args.name) updates.name = String(args.name).trim();

      if (Object.keys(updates).length === 0) {
        throw new ClarificationError(
          'What profile field would you like to update? (e.g., `Update my profile bio to "Cloud Architecture & SRE Lead"` or `Update my phone to +91-9876543210`)',
          { toolName: 'update_my_profile', missingFields: ['updates'] }
        );
      }

      return {
        actionLabel: 'Update My Profile',
        summary: `Update your profile: ${Object.entries(updates).map(([k, v]) => `${k}="${v}"`).join(', ')}.`,
        reasoning: 'Personal profile update.',
        warnings: [],
        args: { updates }
      };
    },
    async execute({ args, user }) {
      const profile = await profileService.updateProfile(user.id, args.updates);
      return {
        recordType: 'profile',
        recordId: String(user.id),
        route: '/profile',
        message: `Your profile has been updated.`,
        record: profile
      };
    }
  });

  registry.registerTool({
    name: 'list_audit_logs',
    module: 'audit',
    label: 'Inspect & Search Security Audit Logs',
    description: 'Fetch and filter security and operational audit trail records (Admin only).',
    allowedRoles: ['admin'],
    kind: 'query',
    requiresConfirmation: false,
    riskLevel: 'low',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string' },
        resource: { type: 'string' },
        query: { type: 'string' }
      }
    },
    async prepare({ promptText, args }) {
      const lower = String(promptText || '').toLowerCase();
      const resource =
        args.resource ||
        (/\btask/.test(lower)
          ? 'tasks'
          : /\bmeeting/.test(lower)
            ? 'meetings'
            : /\bemployee/.test(lower)
              ? 'employees'
              : /\bpolicy|compliance/.test(lower)
                ? 'compliance'
                : null);
      const action = args.action || (/\blogin/.test(lower) ? 'LOGIN' : /\bfail/.test(lower) ? 'FAILED' : null);
      return {
        actionLabel: 'Inspect Audit Logs',
        summary: 'Search security audit logs',
        args: { action, resource, query: args.query || '' }
      };
    },
    async execute({ args }) {
      let logs = await auditService.getRecentActivity(50);
      if (args?.action) {
        const a = String(args.action).toLowerCase();
        logs = logs.filter((l) => String(l.action || '').toLowerCase().includes(a));
      }
      if (args?.resource) {
        const r = String(args.resource).toLowerCase();
        logs = logs.filter((l) => String(l.targetResource || '').toLowerCase().includes(r));
      }
      if (args?.query) {
        const q = String(args.query).toLowerCase();
        logs = logs.filter((l) => JSON.stringify(l).toLowerCase().includes(q));
      }
      const sliced = logs.slice(0, 15);
      const rows = sliced
        .map(
          (l) =>
            `| ${l.timestamp ? new Date(l.timestamp).toLocaleString() : '—'} | ${l.action} | User #${l.performedBy || 'sys'} | ${l.targetResource || '—'} (#${l.targetId || '—'}) |`
        )
        .join('\n');
      return {
        recordType: 'audit_logs',
        route: '/audit-logs',
        message:
          sliced.length === 0
            ? 'No audit log entries matched your filter.'
            : `### Security & Operational Audit Trail (${sliced.length} shown of ${logs.length})\n\n` +
              `| Timestamp | Action | Actor | Target |\n|---|---|---|---|\n${rows}`,
        record: sliced
      };
    }
  });
}

module.exports = { registerOperationsAndPlatformTools };
