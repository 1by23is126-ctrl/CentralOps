const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'centralops-phase11-nlu-'));
process.env.CENTRALOPS_DATA_DIR = tempDir;
process.env.DISABLE_AUTOMATION_SCHEDULER = 'true';
process.env.JWT_SECRET = 'test_jwt_secret_phase11_nlu_enterprise_32chars';

const seedDatabase = require('../seedDatabase');
const { normalizeUserText } = require('../services/ai/nlNormalizer');
const {
  resolveDateISO,
  resolveTimeWindow,
  resolveEmployee,
  resolveDepartment,
  getConfiguredTimeZone
} = require('../services/ai/nlEntityResolver');
const { detectClauseTool } = require('../services/ai/operatorPlanner');
const contentGenerationService = require('../services/ai/contentGenerationService');
const semanticIntentService = require('../services/ai/semanticIntentService');
const conversationService = require('../services/ai/conversationService');
const chatOrchestrator = require('../services/ai/chatOrchestrator');
const dbService = require('../utils/dbService');

let adminUser;
let employees;

test.before(async () => {
  await seedDatabase();
  const users = await dbService.findAll('users');
  adminUser = users.find((u) => u.email === 'arjun.rao@nexoratech.in');
  employees = await dbService.findAll('employees');
});

test.after(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('Language normalization & human typo correction', () => {
  const n1 = normalizeUserText('Schedul meetng tommorow at 11 with dev team');
  assert.match(n1, /schedule meeting tomorrow at 11 with development team/i);

  const n2 = normalizeUserText('Assing task to "Keep Quoted Typo tommorow" by next mondy');
  assert.match(n2, /^Assign task to "Keep Quoted Typo tommorow" by next monday$/i);

  const n3 = normalizeUserText('Schedule something with the IT guys tmrw');
  assert.match(n3, /IT department tomorrow/i);
});

test('Fuzzy entity resolution, role/ownership resolution & department aliases', async () => {
  // Typo in employee name: "Ananaya" -> "Ananya Menon"
  const fuzzyEmp = resolveEmployee('Assign task to Ananaya', employees);
  assert.ok(fuzzyEmp.employee);
  assert.match(fuzzyEmp.employee.name, /Ananya/i);

  // Role-based resolution
  const projects = await dbService.findAll('projects');
  const pmRes = resolveEmployee('Ask the project manager to review this', employees, {}, { projects });
  assert.ok(pmRes.employee || (pmRes.ambiguous && pmRes.ambiguous.length > 0));

  // Department aliases
  const deptData = { departments: [{ name: 'Engineering' }, { name: 'Human Resources' }, { name: 'Operations' }], employees };
  assert.equal(resolveDepartment('Check HR policies', deptData), 'Human Resources');
  assert.equal(resolveDepartment('Meet with development team', deptData), 'Engineering');
});

test('Timezone-aware natural-language date & time interpretation', () => {
  assert.equal(getConfiguredTimeZone(), 'Asia/Kolkata');

  const eow = resolveDateISO('end of this week', { timeZone: 'Asia/Kolkata' });
  assert.equal(eow.explicit, true);
  assert.match(eow.date, /^\d{4}-\d{2}-\d{2}$/);

  const firstWork = resolveDateISO('first working day of next month', { timeZone: 'Asia/Kolkata' });
  assert.equal(firstWork.explicit, true);
  const dow = new Date(`${firstWork.date}T00:00:00Z`).getUTCDay();
  assert.ok(dow >= 1 && dow <= 5);

  const ambiguous = resolveDateISO('sometime next week', { timeZone: 'Asia/Kolkata' });
  assert.equal(ambiguous.ambiguous, true);

  const lastFri = resolveDateISO('last Friday of every month', { timeZone: 'Asia/Kolkata' });
  assert.equal(lastFri.recurrencePattern, 'monthly_last_weekday');

  const morning = resolveTimeWindow('tomorrow morning');
  assert.equal(morning.startTime, '09:30');
  assert.equal(morning.explicit, true);

  const afterLunch = resolveTimeWindow('after lunch');
  assert.equal(afterLunch.startTime, '14:00');
  assert.equal(afterLunch.explicit, true);

  const inTwoHrs = resolveTimeWindow('in two hours', { timeZone: 'Asia/Kolkata' });
  assert.equal(inTwoHrs.explicit, true);
});

test('Intent disambiguation: Call vs Schedule Call vs Announcement vs Ambiguous Date', async () => {
  assert.equal(detectClauseTool('Call Ananya'), 'summon_employee');
  assert.equal(detectClauseTool('Ask Ananya to come to my office'), 'summon_employee');
  assert.equal(detectClauseTool('Schedule a call with Ananya tomorrow at 3 PM'), 'schedule_meeting');
  assert.equal(detectClauseTool('Tell everyone the deployment is postponed'), 'create_announcement');

  const ambAnalysis = await semanticIntentService.analyze({
    message: 'Get all the managers together sometime next week.',
    data: { employees },
    user: adminUser
  });
  assert.equal(ambAnalysis.needsClarification, true);
  assert.ok(ambAnalysis.clarificationQuestion);
});

test('Enterprise Content Generation & Quality Control (meetings, tasks, announcements)', async () => {
  const meeting = await contentGenerationService.generateMeetingContent({
    rawPrompt: 'Schedule a meeting with the development team tomorrow to discuss the new project progress',
    department: 'Engineering'
  });
  assert.equal(meeting.title, 'Project Development Progress Review');
  assert.ok(!/scheduled via centralops/i.test(meeting.description));
  assert.ok(meeting.agenda.length >= 4);

  const task = await contentGenerationService.generateTaskContent({
    rawPrompt: 'Give Ananya a task to fix the login issue'
  });
  assert.equal(task.title, 'Investigate and Resolve Authentication Issues');
  assert.match(task.description, /authentication|login/i);
  assert.ok(!/deadline|root cause is/i.test(task.description)); // Does not fabricate deadlines or root causes

  const ann = await contentGenerationService.generateAnnouncementContent({
    rawPrompt: 'Tell everyone the deployment is postponed'
  });
  assert.equal(ann.title, 'Deployment Schedule Update: Postponed');
  assert.match(ann.message, /postponed/i);

  // QC strips robotic prefix & preserves user-explicit descriptions
  const qc = contentGenerationService.validateAndRefineContent(
    'Scheduled via CentralOps AI Assistant from prompt: review Q4 roadmap'
  );
  assert.equal(qc, 'Review Q4 roadmap.');
});

test('Conversational workingState preservation & end-to-end tool execution', async () => {
  const conv = await conversationService.createConversation(adminUser.id);
  await conversationService.appendMessages(
    conv.id,
    adminUser.id,
    [{ role: 'user', content: 'Schedule a meeting with development' }],
    {
      memoryContext: {
        workingState: {
          activeIntent: 'schedule_meeting',
          draftEntities: { department: 'Engineering', topic: 'Deployment' }
        }
      }
    }
  );
  // Updating tone must NOT erase department/topic in draftEntities
  const updated = await conversationService.appendMessages(
    conv.id,
    adminUser.id,
    [{ role: 'user', content: 'Make it more formal' }],
    {
      memoryContext: {
        workingState: {
          tone: 'formal',
          draftEntities: { durationMinutes: 45 }
        }
      }
    }
  );
  assert.equal(updated.memoryContext.workingState.draftEntities.department, 'Engineering');
  assert.equal(updated.memoryContext.workingState.draftEntities.topic, 'Deployment');
  assert.equal(updated.memoryContext.workingState.draftEntities.durationMinutes, 45);
  assert.equal(updated.memoryContext.workingState.tone, 'formal');

  // End-to-end imperfect prompt -> chatOrchestrator prepares professional task
  const chatRes = await chatOrchestrator.processChat(
    { message: 'Create a task for Ananaya to fix the login issue by tomorrow' },
    adminUser
  );
  assert.ok(chatRes.conversation.pendingAction);
  assert.equal(chatRes.conversation.pendingAction.toolName, 'create_task');
  assert.equal(
    chatRes.conversation.pendingAction.args.title,
    'Investigate and Resolve Authentication Issues'
  );
});
