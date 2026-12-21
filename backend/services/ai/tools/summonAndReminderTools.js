const summonService = require('../../summonService');
const reminderService = require('../../reminderService');
const dbService = require('../../../utils/dbService');
const { ClarificationError } = require('../actionRegistry');
const { resolveEmployee, resolveDepartment } = require('../nlEntityResolver');
const { similarityScore } = require('../nlNormalizer');

function extractDelayMinutes(text, defaultMinutes = 30) {
  const m = String(text || '').match(
    /\b(?:in|within|after|before)\s+(\d+|one|two|half\s+an)\s*(minute|min|minutes|mins|hour|hr|hours|hrs)\b/i
  );
  if (!m) return defaultMinutes;
  let num = 1;
  const rawNum = m[1].toLowerCase();
  if (rawNum === 'one') num = 1;
  else if (rawNum === 'two') num = 2;
  else if (rawNum.startsWith('half')) num = 0.5;
  else num = Number(rawNum) || 1;
  const unit = m[2].toLowerCase();
  return unit.startsWith('h') ? Math.round(num * 60) : Math.round(num);
}

function stripWakeWords(text) {
  return String(text || '')
    .replace(/^(?:hey\s+|ok\s+|okay\s+|hi\s+)?central\s*ops[,:\s]+/i, '')
    .trim();
}

function extractSummonDetails(promptText, args = {}) {
  const prompt = stripWakeWords(promptText);
  const lower = prompt.toLowerCase();

  let location = args.location ? String(args.location).trim() : null;
  if (!location) {
    const locMatch = prompt.match(
      /\b(?:to|in|at)\s+(?:the\s+|my\s+)?(office|conference\s+room(?:\s+[a-z0-9]+)?|meeting\s+room(?:\s+[a-z0-9]+)?|board\s*room(?:\s+[a-z0-9]+)?|room\s+[a-z0-9]+|desk|cabin)\b/i
    );
    if (locMatch) {
      const rawLoc = locMatch[1].trim();
      location = /^office$/i.test(rawLoc) && /\bmy\s+office\b/i.test(prompt) ? 'My Office' : rawLoc;
    }
  }

  let requestedArrival = args.requestedArrival ? String(args.requestedArrival).trim() : null;
  if (!requestedArrival) {
    const inTimeMatch = prompt.match(/\b(in\s+\d+\s*(?:minutes?|mins?|hours?|hrs?))\b/i);
    if (inTimeMatch) {
      requestedArrival = inTimeMatch[1].trim();
    } else if (/\b(immediately|right\s+now|asap|straight\s+away)\b/i.test(lower)) {
      requestedArrival = 'Immediately';
    }
  }

  let priority = args.priority || null;
  if (!priority) {
    if (/\b(critical|emergency)\b/i.test(lower)) priority = 'critical';
    else if (/\b(urgent|urgently|immediately|right\s+now|asap)\b/i.test(lower)) priority = 'high';
    else priority = 'high';
  }

  const explicitMessage =
    args.message && String(args.message).trim() && String(args.message).trim() !== String(promptText || '').trim()
      ? String(args.message).trim()
      : null;

  let message = explicitMessage;
  if (!message) {
    const isUrgent = priority === 'critical' || /\burgent\b/i.test(lower);
    if (location && requestedArrival && requestedArrival !== 'Immediately') {
      message = `Please report to ${location} (${requestedArrival})${isUrgent ? ' for an urgent discussion' : ''}.`;
    } else if (location) {
      message = `Please report to ${location} immediately${isUrgent ? ' for an urgent discussion' : ''}.`;
    } else if (requestedArrival && requestedArrival !== 'Immediately') {
      message = `Please connect with me (${requestedArrival})${isUrgent ? ' for an urgent discussion' : ''}.`;
    } else {
      message = isUrgent
        ? 'Please report to the office immediately for an urgent discussion.'
        : 'Please connect with me immediately.';
    }
  }

  return { location, requestedArrival, priority, message };
}

function extractNameAndDeptHint(prompt) {
  const clean = stripWakeWords(prompt);
  // Pattern 1: "... <Name> from <Dept> ..."
  const fromDeptMatch = clean.match(
    /\b(?:call|summon|get|ask|tell|notify|send\s+(?:an?\s+)?(?:urgent\s+)?summon\s+to)\s+([a-z][a-z.'-]+(?:\s+[a-z][a-z.'-]+)?)\s+(?:from|in)\s+(?:the\s+)?([a-z][a-z\s&-]{1,30}?)(?:\s+(?:to|in|at|for|immediately|right\s+now|asap|together)\b|[.,!]|$)/i
  );
  if (fromDeptMatch) {
    return {
      candidateName: fromDeptMatch[1].trim(),
      deptHintRaw: fromDeptMatch[2].trim()
    };
  }

  // Pattern 2: "Call Rahul." / "Ask Priya to meet me..." / "Send an urgent summon to Priya"
  const nameMatch = clean.match(
    /^(?:please\s+)?(?:call|summon|get|ask|tell|notify|send\s+(?:an?\s+)?(?:urgent\s+)?summon\s+to)\s+(?:the\s+)?([a-z][a-z\s.'-]{1,40}?)(?:\s+(?:to|that|for|in|at|immediately|right\s+now|asap|together)\b|[.,!]|$)/i
  );
  return {
    candidateName: nameMatch?.[1]?.trim() || '',
    deptHintRaw: ''
  };
}

function resolveSummonTarget(promptText, args = {}, { user, data, memoryContext = {} }) {
  const prompt = stripWakeWords(promptText);
  const employees = (data?.employees || []).filter(
    (e) => e.userId && String(e.userId) !== String(user?.id)
  );
  const tasks = data?.tasks || [];
  const teams = data?.teams || [];

  let recipientId = args.recipientId ? String(args.recipientId) : null;
  let recipientIds = Array.isArray(args.recipientIds) ? args.recipientIds.map(String) : [];
  let department = args.department || null;
  let targetRole = args.targetRole || null;
  let targetLabel = '';
  let isGroup = false;
  let targetEmployees = [];

  if (recipientId) {
    const emp = employees.find((e) => String(e.userId) === recipientId);
    targetEmployees = emp ? [emp] : [];
    targetLabel = emp?.name || recipientId;
  } else if (recipientIds.length > 0) {
    targetEmployees = employees.filter((e) => recipientIds.includes(String(e.userId)));
    isGroup = recipientIds.length > 1;
    targetLabel = targetEmployees.map((e) => e.name).join(', ') || `${recipientIds.length} employees`;
  }

  // 1. "all managers"
  if (!recipientId && recipientIds.length === 0 && !targetRole && /\ball\s+managers\b/i.test(prompt)) {
    targetRole = 'manager';
    isGroup = true;
    targetEmployees = employees.filter((e) => String(e.role || '').toLowerCase() === 'manager');
    targetLabel = 'All Managers';
  }

  // 2. Group / Department / Team summon ("entire development team", "IT department", "Engineering team")
  if (!recipientId && recipientIds.length === 0 && !targetRole && !department) {
    const isGroupPhrase = /\b(entire|whole|all|everyone\s+in|team|department|squad)\b/i.test(prompt);
    if (isGroupPhrase) {
      const deptMatch = resolveDepartment(prompt, data);
      if (deptMatch) {
        department = deptMatch;
        isGroup = true;
        targetEmployees = employees.filter(
          (e) => String(e.department || '').trim().toLowerCase() === String(deptMatch).trim().toLowerCase()
        );
        targetLabel = `${deptMatch} (${targetEmployees.length} employees)`;
      } else {
        const matchedTeam = teams.find((t) =>
          t.name && prompt.toLowerCase().includes(String(t.name).toLowerCase())
        );
        if (matchedTeam && Array.isArray(matchedTeam.memberIds) && matchedTeam.memberIds.length > 0) {
          recipientIds = matchedTeam.memberIds.map(String).filter((id) => id !== String(user?.id));
          targetEmployees = employees.filter((e) => recipientIds.includes(String(e.userId)));
          isGroup = recipientIds.length > 1;
          targetLabel = `${matchedTeam.name} (${targetEmployees.length} members)`;
        }
      }
    }
  }

  // 3. "employee responsible for <task/topic>"
  if (!recipientId && recipientIds.length === 0 && !targetRole && !department && /\bresponsible\s+for\b/i.test(prompt)) {
    const topicMatch = prompt.match(/\bresponsible\s+for\s+(?:the\s+)?(.+?)(?:\s+to\s+|\s+immediately|\s*$)/i);
    const topic = (topicMatch?.[1] || '').trim().toLowerCase();
    if (topic) {
      const matchedTask = tasks.find(
        (t) =>
          String(t.title || '').toLowerCase().includes(topic) ||
          String(t.description || '').toLowerCase().includes(topic)
      );
      if (matchedTask?.assignedTo) {
        recipientId = String(matchedTask.assignedTo);
        const emp = employees.find((e) => String(e.userId) === recipientId);
        targetEmployees = emp ? [emp] : [];
        targetLabel = emp?.name || recipientId;
      }
    }
  }

  // 4. Role / Designation ("the HR manager", "the QA lead", "the project manager")
  if (!recipientId && recipientIds.length === 0 && !targetRole && !department) {
    const roleDesigMatch = prompt.match(
      /\b(?:to|summon|call|get|ask|tell)\s+(?:the\s+)?([a-z\s&-]{2,30}?\s+(?:manager|lead|director|head|architect|officer))\b/i
    );
    const phrase = roleDesigMatch?.[1]?.trim();
    if (phrase) {
      const phraseLower = phrase.toLowerCase();
      const deptHint = resolveDepartment(phrase, data);
      const roleMatches = employees.filter((e) => {
        const pos = String(e.position || '').toLowerCase();
        const dept = String(e.department || '').toLowerCase();
        const role = String(e.role || '').toLowerCase();
        if (pos.includes(phraseLower)) return true;
        if (deptHint && dept === deptHint.toLowerCase() && (role === 'manager' || pos.includes('manager') || pos.includes('lead'))) {
          return true;
        }
        return false;
      });
      if (roleMatches.length === 1) {
        recipientId = String(roleMatches[0].userId);
        targetEmployees = [roleMatches[0]];
        targetLabel = roleMatches[0].name;
      } else if (roleMatches.length > 1) {
        throw new ClarificationError(
          `Multiple employees match "${phrase}": ${roleMatches.map((m) => `${m.name} (${m.department || 'General'})`).join(', ')}. Please specify who you want to summon.`,
          {
            toolName: 'summon_employee',
            missingFields: ['recipientId'],
            draftArgs: { ...args, promptText: promptText }
          }
        );
      }
    }
  }

  // 5. Named employee (with optional department qualifier & fuzzy STT tolerance)
  if (!recipientId && recipientIds.length === 0 && !targetRole && !department) {
    const extracted = extractNameAndDeptHint(prompt);
    const candidateName = (args.targetName || extracted.candidateName || '').trim();
    const deptHint = extracted.deptHintRaw ? resolveDepartment(extracted.deptHintRaw, data) : null;

    if (candidateName && !/^(him|her|them|that\s+person)$/i.test(candidateName)) {
      const pool = deptHint
        ? employees.filter((e) => String(e.department || '').toLowerCase() === deptHint.toLowerCase())
        : employees;
      const searchPool = pool.length > 0 ? pool : employees;
      const candLower = candidateName.toLowerCase();

      const matches = searchPool.filter((e) => String(e.name || '').toLowerCase().includes(candLower));
      if (matches.length > 1) {
        const exact = matches.filter((e) => String(e.name || '').toLowerCase() === candLower);
        if (exact.length === 1) {
          recipientId = String(exact[0].userId);
          targetEmployees = [exact[0]];
          targetLabel = exact[0].name;
        } else {
          throw new ClarificationError(
            `Multiple employees match "${candidateName}": ${matches.map((m) => `${m.name} (${m.department || 'General'})`).join(', ')}. Please specify which employee you want to summon.`,
            {
              toolName: 'summon_employee',
              missingFields: ['recipientId'],
              draftArgs: { ...args, promptText: promptText }
            }
          );
        }
      } else if (matches.length === 1) {
        recipientId = String(matches[0].userId);
        targetEmployees = [matches[0]];
        targetLabel = matches[0].name;
      } else {
        const resolved = resolveEmployee(candidateName, searchPool, memoryContext, data);
        if (resolved?.employee?.userId) {
          recipientId = String(resolved.employee.userId);
          targetEmployees = [resolved.employee];
          targetLabel = resolved.employee.name;
        } else if (resolved?.ambiguous?.length > 1) {
          throw new ClarificationError(
            `Multiple employees match "${candidateName}": ${resolved.ambiguous.map((m) => `${m.name} (${m.department || 'General'})`).join(', ')}. Please clarify who you want to summon.`,
            {
              toolName: 'summon_employee',
              missingFields: ['recipientId'],
              draftArgs: { ...args, promptText: promptText }
            }
          );
        } else {
          // Fuzzy / Speech-to-Text typo fallback (e.g. "Rahool" -> "Rahul")
          const scored = searchPool
            .map((e) => {
              const full = String(e.name || '');
              const first = full.split(/\s+/)[0] || '';
              const score = Math.max(similarityScore(candidateName, full), similarityScore(candidateName, first));
              return { emp: e, score };
            })
            .filter((x) => x.score >= 0.72)
            .sort((a, b) => b.score - a.score);

          if (scored.length === 1 || (scored.length > 1 && scored[0].score - scored[1].score >= 0.12)) {
            recipientId = String(scored[0].emp.userId);
            targetEmployees = [scored[0].emp];
            targetLabel = scored[0].emp.name;
          } else if (scored.length > 1) {
            throw new ClarificationError(
              `I heard "${candidateName}", which could match: ${scored.slice(0, 3).map((s) => `${s.emp.name} (${s.emp.department || 'General'})`).join(', ')}. Who should I summon?`,
              {
                toolName: 'summon_employee',
                missingFields: ['recipientId'],
                draftArgs: { ...args, promptText: promptText }
              }
            );
          } else {
            throw new ClarificationError(
              `I could not find an employee named "${candidateName}" within your authorized scope. Please specify their full name.`,
              {
                toolName: 'summon_employee',
                missingFields: ['targetName'],
                draftArgs: { ...args, promptText: promptText }
              }
            );
          }
        }
      }
    } else if (/^(him|her|them|that\s+person)$/i.test(candidateName) && Array.isArray(memoryContext?.lastEmployeeIds) && memoryContext.lastEmployeeIds[0]) {
      const lastUid = String(memoryContext.lastEmployeeIds[0]);
      const emp = employees.find((e) => String(e.userId) === lastUid);
      if (emp) {
        recipientId = lastUid;
        targetEmployees = [emp];
        targetLabel = emp.name;
      }
    }
  }

  if (!recipientId && recipientIds.length === 0 && !department && !targetRole) {
    throw new ClarificationError(
      'Who would you like to summon? Please provide an employee name, department, or role.',
      { toolName: 'summon_employee', missingFields: ['targetName'], draftArgs: args }
    );
  }

  return {
    recipientId,
    recipientIds,
    department,
    targetRole,
    targetEmployees,
    targetLabel,
    isGroup
  };
}

async function resolveTargetSummonRecord(args = {}, { user, data, memoryContext = {} }) {
  const sent = await summonService.getSentSummons(user);
  if (args.summonId) {
    return sent.find((s) => String(s.id) === String(args.summonId)) || null;
  }

  const prompt = stripWakeWords(args.promptText || '');
  const targetName = args.targetName || extractNameAndDeptHint(prompt).candidateName || '';
  if (targetName && !/^(him|her|it|that|this|the\s+summon)$/i.test(targetName)) {
    const lowerName = targetName.toLowerCase();
    const match = sent.find((s) => String(s.recipientName || '').toLowerCase().includes(lowerName));
    if (match) return match;
    const empRes = resolveEmployee(targetName, data?.employees || [], memoryContext, data);
    if (empRes?.employee?.userId) {
      return sent.find((s) => String(s.recipientId) === String(empRes.employee.userId)) || null;
    }
  }

  const lastIds = memoryContext?.lastSummonIds || [];
  if (lastIds.length > 0) {
    const match = sent.find((s) => String(s.id) === String(lastIds[0]));
    if (match) return match;
  }

  const lastEmpIds = memoryContext?.lastEmployeeIds || [];
  if (lastEmpIds.length > 0) {
    const match = sent.find((s) => String(s.recipientId) === String(lastEmpIds[0]));
    if (match) return match;
  }

  return sent[0] || null;
}

function registerSummonAndReminderTools(registry) {
  registry.registerTool({
    name: 'summon_employee',
    label: 'Summon Employee',
    description:
      'Send an immediate high-priority in-app attention request (Employee Summon) to an employee, department, or managers.',
    module: 'notifications',
    kind: 'mutation',
    allowedRoles: ['admin', 'manager'],
    requiresConfirmation: false,
    parameters: {
      type: 'object',
      properties: {
        targetName: { type: 'string' },
        recipientId: { type: 'string' },
        recipientIds: { type: 'array', items: { type: 'string' } },
        department: { type: 'string' },
        targetRole: { type: 'string' },
        message: { type: 'string' },
        location: { type: 'string' },
        requestedArrival: { type: 'string' },
        priority: { type: 'string', enum: ['normal', 'high', 'critical'] },
        promptText: { type: 'string' }
      }
    },
    async prepare({ promptText, args, user, data, memoryContext }) {
      const target = resolveSummonTarget(promptText || args.promptText || '', args, {
        user,
        data,
        memoryContext
      });
      const details = extractSummonDetails(promptText || args.promptText || '', args);
      const count = target.targetEmployees.length || (target.recipientId ? 1 : 0);
      const requiresGroupConfirm = Boolean(target.isGroup && count > 1);
      const previewNames = target.targetEmployees
        .slice(0, 6)
        .map((e) => e.name)
        .join(', ');

      return {
        requiresConfirmation: requiresGroupConfirm,
        riskLevel: requiresGroupConfirm ? 'elevated' : 'standard',
        isBulk: requiresGroupConfirm,
        affectedCount: Math.max(1, count),
        actionLabel: requiresGroupConfirm ? 'Group Employee Summon' : 'Summon Employee',
        summary: requiresGroupConfirm
          ? `Summon ${target.targetLabel} (${previewNames}${count > 6 ? `, +${count - 6} more` : ''}) — "${details.message}"${details.location ? ` at ${details.location}` : ''}`
          : `Summon ${target.targetLabel} — "${details.message}"`,
        reasoning: requiresGroupConfirm
          ? `Group summon targets ${count} employees; confirmation required before dispatching.`
          : `Resolved employee ${target.targetLabel} within ${user.role} scope.`,
        warnings: requiresGroupConfirm
          ? [`This will send high-priority attention overlays to ${count} employees.`]
          : [],
        args: {
          ...args,
          recipientId: target.recipientId,
          recipientIds: target.recipientIds,
          department: target.department,
          targetRole: target.targetRole,
          message: details.message,
          location: details.location,
          requestedArrival: details.requestedArrival,
          priority: details.priority,
          promptText: promptText || args.promptText || ''
        }
      };
    },
    async execute({ args = {}, user, data }) {
      let recipientId = args.recipientId || null;
      let recipientIds = Array.isArray(args.recipientIds) ? args.recipientIds : [];
      let department = args.department || null;
      let targetRole = args.targetRole || null;

      if (!recipientId && recipientIds.length === 0 && !department && !targetRole) {
        const target = resolveSummonTarget(args.promptText || args.message || '', args, {
          user,
          data,
          memoryContext: {}
        });
        recipientId = target.recipientId;
        recipientIds = target.recipientIds;
        department = target.department;
        targetRole = target.targetRole;
      }

      const details = extractSummonDetails(args.promptText || args.message || '', args);

      const summons = await summonService.createSummon({
        actor: user,
        recipientId,
        recipientIds,
        department,
        targetRole,
        message: details.message,
        location: details.location,
        requestedArrival: details.requestedArrival,
        priority: details.priority
      });

      // Verify persistent summon and notification dispatch before reporting success
      const verifiedSummons = [];
      for (const s of summons) {
        const persistedSummon = await dbService.findById('summons', String(s.id));
        const persistedNotif = s.notificationId
          ? await dbService.findById('notifications', String(s.notificationId))
          : null;
        if (!persistedSummon || !persistedNotif) {
          const err = new Error(
            `Summon dispatch verification failed for ${s.recipientName}: persistent summon or notification record was not found.`
          );
          err.statusCode = 500;
          throw err;
        }
        verifiedSummons.push(persistedSummon);
      }

      const names = verifiedSummons.map((s) => s.recipientName).join(', ');
      const first = verifiedSummons[0];
      return {
        status: 'succeeded',
        recordType: 'summon',
        recordId: first?.id,
        record: first,
        summons: verifiedSummons,
        verified: true,
        notificationDispatched: true,
        route: '/alerts',
        message: `Summon verified and dispatched to ${names} (status: ${first?.status || 'sending'}${first?.location ? `, location: ${first.location}` : ''}${first?.requestedArrival ? `, arrival: ${first.requestedArrival}` : ''}).`,
        summary: `Summon verified and dispatched to ${names} (status: ${first?.status || 'sending'}${first?.location ? `, location: ${first.location}` : ''}${first?.requestedArrival ? `, arrival: ${first.requestedArrival}` : ''}).`
      };
    }
  });

  registry.registerTool({
    name: 'get_summon_status',
    label: 'Get Summon Status',
    description: 'Check the delivery and acknowledgement status of sent employee summons or list pending summons.',
    module: 'notifications',
    kind: 'query',
    allowedRoles: ['admin', 'manager'],
    requiresConfirmation: false,
    parameters: {
      type: 'object',
      properties: {
        summonId: { type: 'string' },
        targetName: { type: 'string' },
        pendingOnly: { type: 'boolean' },
        promptText: { type: 'string' }
      }
    },
    async prepare({ promptText, args, user, data, memoryContext }) {
      const prompt = String(promptText || args.promptText || '').toLowerCase();
      const wantsAllPending =
        args.pendingOnly === true ||
        /\b(all\s+pending|pending\s+(?:employee\s+)?summons|active\s+summons|list\s+summons)\b/i.test(prompt);
      let summonId = args.summonId || null;
      if (!wantsAllPending && !summonId) {
        const target = await resolveTargetSummonRecord(
          { ...args, promptText: promptText || args.promptText },
          { user, data, memoryContext }
        );
        if (target) summonId = target.id;
      }
      return {
        requiresConfirmation: false,
        actionLabel: 'Get Summon Status',
        summary: 'Check employee summon status',
        args: { ...args, summonId, pendingOnly: wantsAllPending, promptText: promptText || args.promptText || '' }
      };
    },
    async execute({ args = {}, user, data }) {
      const sent = await summonService.getSentSummons(user);
      const prompt = String(args.promptText || '').toLowerCase();
      const wantsAllPending =
        args.pendingOnly === true || /\b(all\s+pending|pending\s+(?:employee\s+)?summons|active\s+summons|list\s+summons)\b/i.test(prompt);

      if (wantsAllPending) {
        const pending = sent.filter((s) => ['sending', 'delivered', 'seen'].includes(s.status));
        const pendingSummary =
          pending.length === 0
            ? 'There are currently no pending employee summons.'
            : `${pending.length} pending summon(s): ${pending
                .slice(0, 8)
                .map((s) => `${s.recipientName} (${s.status}${s.location ? ` @ ${s.location}` : ''})`)
                .join('; ')}.`;
        return {
          status: 'succeeded',
          recordType: 'summons',
          record: pending,
          data: pending,
          route: '/alerts',
          message: pendingSummary,
          summary: pendingSummary
        };
      }

      const target = await resolveTargetSummonRecord(args, { user, data, memoryContext: {} });
      if (!target) {
        return {
          status: 'succeeded',
          recordType: 'summons',
          record: [],
          data: [],
          route: '/alerts',
          message: 'No matching employee summon was found.',
          summary: 'No matching employee summon was found.'
        };
      }

      const statusLabel =
        target.status === 'on_my_way'
          ? "I'm on my way"
          : target.status.replace(/_/g, ' ');
      const statusMsg = `Summon to ${target.recipientName} is currently "${statusLabel}"${
        target.respondedAt ? ` (responded in ${target.responseTimeSeconds || '?'}s)` : ''
      }${target.location ? ` — location: ${target.location}` : ''}.`;
      return {
        status: 'succeeded',
        recordType: 'summon',
        recordId: target.id,
        record: target,
        data: target,
        route: '/alerts',
        message: statusMsg,
        summary: statusMsg
      };
    }
  });

  registry.registerTool({
    name: 'update_summon',
    label: 'Update Employee Summon',
    description: 'Update the location, message, arrival time, or priority of an active employee summon.',
    module: 'notifications',
    kind: 'mutation',
    allowedRoles: ['admin', 'manager'],
    requiresConfirmation: false,
    parameters: {
      type: 'object',
      properties: {
        summonId: { type: 'string' },
        targetName: { type: 'string' },
        location: { type: 'string' },
        message: { type: 'string' },
        requestedArrival: { type: 'string' },
        priority: { type: 'string', enum: ['normal', 'high', 'critical'] },
        promptText: { type: 'string' }
      }
    },
    async prepare({ promptText, args, user, data, memoryContext }) {
      const target = await resolveTargetSummonRecord(
        { ...args, promptText: promptText || args.promptText },
        { user, data, memoryContext }
      );
      if (!target) {
        throw new ClarificationError('Which active employee summon would you like to update?', {
          toolName: 'update_summon',
          missingFields: ['targetName'],
          draftArgs: args
        });
      }
      const details = extractSummonDetails(promptText || args.promptText || '', args);
      return {
        requiresConfirmation: false,
        actionLabel: 'Update Employee Summon',
        summary: `Update summon for ${target.recipientName}`,
        args: {
          ...args,
          summonId: target.id,
          location: args.location || details.location || undefined,
          requestedArrival: args.requestedArrival || details.requestedArrival || undefined,
          priority: args.priority || undefined,
          message: args.message || undefined,
          promptText: promptText || args.promptText || ''
        }
      };
    },
    async execute({ args = {}, user, data }) {
      const target = await resolveTargetSummonRecord(args, { user, data, memoryContext: {} });
      if (!target) {
        throw new ClarificationError('Which active employee summon would you like to update?', {
          toolName: 'update_summon',
          missingFields: ['targetName'],
          draftArgs: args
        });
      }

      const details = extractSummonDetails(args.promptText || '', args);
      const updated = await summonService.updateSummon(target.id, user, {
        location: args.location || details.location || undefined,
        requestedArrival: args.requestedArrival || details.requestedArrival || undefined,
        priority: args.priority || undefined,
        message: args.message || undefined
      });

      const persisted = await dbService.findById('summons', String(updated.id));
      const persistedNotif = updated.updateNotificationId
        ? await dbService.findById('notifications', String(updated.updateNotificationId))
        : null;
      if (!persisted || !persistedNotif) {
        throw new Error('Summon update verification failed.');
      }

      const msg = `Updated summon for ${persisted.recipientName}${persisted.location ? ` (location: ${persisted.location})` : ''} and dispatched the updated alert.`;
      return {
        status: 'succeeded',
        recordType: 'summon',
        recordId: persisted.id,
        record: persisted,
        verified: true,
        notificationDispatched: true,
        route: '/alerts',
        message: msg,
        summary: msg
      };
    }
  });

  registry.registerTool({
    name: 'cancel_summon',
    label: 'Cancel Employee Summon',
    description: 'Cancel an active employee summon and notify the recipient.',
    module: 'notifications',
    kind: 'mutation',
    allowedRoles: ['admin', 'manager'],
    requiresConfirmation: false,
    parameters: {
      type: 'object',
      properties: {
        summonId: { type: 'string' },
        targetName: { type: 'string' },
        reason: { type: 'string' },
        promptText: { type: 'string' }
      }
    },
    async prepare({ promptText, args, user, data, memoryContext }) {
      const target = await resolveTargetSummonRecord(
        { ...args, promptText: promptText || args.promptText },
        { user, data, memoryContext }
      );
      if (!target) {
        throw new ClarificationError('Which employee summon would you like to cancel?', {
          toolName: 'cancel_summon',
          missingFields: ['targetName'],
          draftArgs: args
        });
      }
      return {
        requiresConfirmation: false,
        actionLabel: 'Cancel Employee Summon',
        summary: `Cancel summon for ${target.recipientName}`,
        args: { ...args, summonId: target.id, promptText: promptText || args.promptText || '' }
      };
    },
    async execute({ args = {}, user, data }) {
      const target = await resolveTargetSummonRecord(args, { user, data, memoryContext: {} });
      if (!target) {
        throw new ClarificationError('Which employee summon would you like to cancel?', {
          toolName: 'cancel_summon',
          missingFields: ['targetName'],
          draftArgs: args
        });
      }

      const cancelled = await summonService.cancelSummon(
        target.id,
        user,
        args.reason || 'Cancelled via CentralOps AI'
      );
      const persisted = await dbService.findById('summons', String(cancelled.id));
      if (!persisted || persisted.status !== 'cancelled') {
        throw new Error('Summon cancellation verification failed.');
      }

      const msg = `Cancelled the summon for ${persisted.recipientName}.`;
      return {
        status: 'succeeded',
        recordType: 'summon',
        recordId: persisted.id,
        record: persisted,
        verified: true,
        route: '/alerts',
        message: msg,
        summary: msg
      };
    }
  });

  registry.registerTool({
    name: 'create_smart_reminder',
    label: 'Create Smart Reminder',
    description: 'Create a persistent one-time, recurring, or conditional smart reminder for tasks, incidents, or meetings.',
    module: 'notifications',
    allowedRoles: ['admin', 'manager', 'employee'],
    requiresConfirmation: false,
    parameters: {
      type: 'object',
      properties: {
        targetUserId: { type: 'string', description: 'Optional recipient employee user ID' },
        targetName: { type: 'string', description: 'Optional recipient employee name' },
        title: { type: 'string', description: 'Short reminder title' },
        message: { type: 'string', description: 'Detailed reminder message' },
        delayMinutes: { type: 'number', description: 'Minutes from now until reminder triggers (default 30)' },
        scheduleType: { type: 'string', enum: ['once', 'recurring', 'conditional'], description: 'Reminder cadence type' }
      },
      required: ['title']
    },
    async execute({ args = {}, user, data }) {
      const prompt = String(args.promptText || args.message || args.title || '').trim();
      const delayMinutes = Number(args.delayMinutes) || extractDelayMinutes(prompt, 30);
      const triggerAt = new Date(Date.now() + delayMinutes * 60 * 1000).toISOString();

      let conditionType = null;
      let entityType = null;
      let entityId = null;
      let recipientIds = [String(user.id)];

      if (/hasn't\s+acknowledged|not\s+acknowledged|unacknowledged/i.test(prompt)) {
        conditionType = 'task_unacknowledged';
        entityType = 'task';
        const employees = data?.employees || [];
        const emp = resolveEmployee(prompt, employees);
        if (emp?.userId) {
          recipientIds = [String(emp.userId), String(user.id)];
          const pendingTask = (data?.tasks || []).find(
            (t) => String(t.assignedTo) === String(emp.userId) && t.status === 'pending'
          );
          if (pendingTask) entityId = String(pendingTask.id);
        }
      } else if (/unresolved|still\s+open/i.test(prompt) && /incident|alert/i.test(prompt)) {
        conditionType = 'incident_unresolved';
        entityType = 'incident';
        const openIncident = (data?.alerts || []).find(
          (a) => a.status !== 'resolved' && (a.severity === 'critical' || a.severity === 'high')
        );
        if (openIncident) entityId = String(openIncident.id);
      }

      const reminder = await reminderService.createReminder({
        actor: user,
        title: args.title || 'Smart Operational Reminder',
        message: prompt || 'Scheduled reminder',
        category: 'reminder',
        priority: conditionType ? 'high' : 'normal',
        recipientIds,
        triggerAt,
        conditionType,
        entityType,
        entityId
      });

      return {
        reminder,
        summary: `Smart reminder scheduled for ${new Date(reminder.nextRunAt).toLocaleTimeString()}${
          conditionType ? ` (condition: ${conditionType})` : ''
        }.`
      };
    }
  });
}

module.exports = {
  registerSummonAndReminderTools,
  extractSummonDetails,
  resolveSummonTarget
};
