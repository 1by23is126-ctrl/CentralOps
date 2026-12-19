const summonService = require('../../summonService');
const reminderService = require('../../reminderService');
const { ClarificationError } = require('../actionRegistry');
const { resolveEmployee, resolveDepartment } = require('../nlEntityResolver');

function extractDelayMinutes(text, defaultMinutes = 30) {
  const m = String(text || '').match(/\b(?:in|within|after|before)\s+(\d+|one|two|half\s+an)\s*(minute|min|minutes|mins|hour|hr|hours|hrs)\b/i);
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

function registerSummonAndReminderTools(registry) {
  registry.registerTool({
    name: 'summon_employee',
    label: 'Summon Employee',
    description: 'Send an immediate high-priority in-app attention request (Employee Summon) to an employee, department, or managers.',
    module: 'notifications',
    allowedRoles: ['admin', 'manager'],
    requiresConfirmation: false,
    parameters: {
      type: 'object',
      properties: {
        targetName: { type: 'string' },
        recipientId: { type: 'string' },
        department: { type: 'string' },
        targetRole: { type: 'string' },
        message: { type: 'string' },
        location: { type: 'string' },
        priority: { type: 'string', enum: ['normal', 'high', 'critical'] },
        promptText: { type: 'string' }
      }
    },
    async execute(args, { user, data }) {
      const prompt = String(args.promptText || args.message || '').trim();
      const employees = data?.employees || [];
      const tasks = data?.tasks || [];

      let recipientId = args.recipientId || null;
      let department = args.department || null;
      let targetRole = args.targetRole || null;
      let location = args.location || null;

      // Extract location if mentioned ("to the conference room", "in my office", "in the meeting room")
      if (!location) {
        const locMatch = prompt.match(/\b(?:to|in)\s+(?:the\s+|my\s+)?(office|conference\s+room(?:\s+[a-z0-9]+)?|meeting\s+room(?:\s+[a-z0-9]+)?|board\s+room)\b/i);
        if (locMatch) {
          location = locMatch[1].trim();
        }
      }

      // 1. Check "all managers"
      if (!recipientId && !targetRole && /\ball\s+managers\b/i.test(prompt)) {
        targetRole = 'manager';
      }

      // 2. Check department / team ("entire development team", "IT department")
      if (!recipientId && !targetRole && !department) {
        const deptMatch = resolveDepartment(prompt, employees);
        if (deptMatch && /\b(entire|whole|all|team|department)\b/i.test(prompt)) {
          department = deptMatch;
        }
      }

      // 3. Check "employee responsible for <task/topic>"
      if (!recipientId && !targetRole && !department && /\bresponsible\s+for\b/i.test(prompt)) {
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
          }
        }
      }

      // 4. Resolve named employee
      if (!recipientId && !targetRole && !department) {
        let candidateName = args.targetName || '';
        if (!candidateName) {
          const nameMatch = prompt.match(
            /^(?:please\s+)?(?:call|summon|ask|tell|notify)\s+([a-z][a-z\s.'-]{1,40}?)(?:\s+(?:to|that|immediately|right\s+now|asap)\b|[.,!]|$)/i
          );
          candidateName = nameMatch?.[1]?.trim() || '';
        }

        if (candidateName) {
          const matches = employees.filter((e) =>
            String(e.name || '').toLowerCase().includes(candidateName.toLowerCase())
          );
          if (matches.length > 1) {
            const exact = matches.filter(
              (e) => String(e.name || '').toLowerCase() === candidateName.toLowerCase()
            );
            if (exact.length === 1) {
              recipientId = String(exact[0].userId);
            } else {
              throw new ClarificationError(
                `Multiple employees match "${candidateName}": ${matches.map((m) => `${m.name} (${m.department || 'General'})`).join(', ')}. Please specify which employee you want to summon.`,
                {
                  toolName: 'summon_employee',
                  missingFields: ['recipientId'],
                  draftArgs: { ...args, message: prompt }
                }
              );
            }
          } else if (matches.length === 1) {
            recipientId = String(matches[0].userId);
          } else {
            const resolved = resolveEmployee(candidateName, employees);
            if (resolved?.userId) {
              recipientId = String(resolved.userId);
            } else {
              throw new ClarificationError(
                `I could not find an employee named "${candidateName}" within your authorized scope. Please specify their full name.`,
                {
                  toolName: 'summon_employee',
                  missingFields: ['targetName'],
                  draftArgs: { ...args, message: prompt }
                }
              );
            }
          }
        }
      }

      if (!recipientId && !department && !targetRole) {
        throw new ClarificationError(
          'Who would you like to summon? Please provide an employee name, department, or role.',
          { toolName: 'summon_employee', missingFields: ['targetName'], draftArgs: args }
        );
      }

      const summonMessage =
        args.message ||
        (location
          ? `Please come to ${location} immediately.`
          : 'Please connect with me immediately.');

      const summons = await summonService.createSummon({
        actor: user,
        recipientId,
        department,
        targetRole,
        message: summonMessage,
        location,
        priority: args.priority || 'high'
      });

      const names = summons.map((s) => s.recipientName).join(', ');
      return {
        summons,
        summary: `Summon dispatched to ${names} (${summons[0]?.status || 'sending'}).`,
        clientEffect: { type: 'navigate', path: '/alerts', state: { activeTab: 'summons' } }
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
        promptText: { type: 'string' },
        title: { type: 'string' },
        message: { type: 'string' },
        delayMinutes: { type: 'number' }
      }
    },
    async execute(args, { user, data }) {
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
        summary: `Smart reminder scheduled for ${new Date(reminder.nextRunAt).toLocaleTimeString()}${conditionType ? ` (condition: ${conditionType})` : ''}.`
      };
    }
  });
}

module.exports = { registerSummonAndReminderTools };
