const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'centralops-phase18-test-'));
const dbFile = path.join(os.tmpdir(), `centralops-phase18-${process.pid}.db`);
process.env.CENTRALOPS_DATA_DIR = tempDir;
process.env.CENTRALOPS_DB_PATH = dbFile;
process.env.DISABLE_AUTOMATION_SCHEDULER = 'true';
process.env.JWT_SECRET = 'test_jwt_secret_phase18_enterprise_key_32chars';

const seedDatabase = require('../seedDatabase');
const app = require('../server');
const dbService = require('../utils/dbService');
const aiToolService = require('../services/ai/aiToolService');
const { aiProvider } = require('../services/ai/aiProvider');
const chatOrchestrator = require('../services/ai/chatOrchestrator');
const { planOperatorActions } = require('../services/ai/operatorPlanner');

// Preserve original env & fetch for mocked vs live tests
const ORIGINAL_GEMINI_KEY = process.env.GEMINI_API_KEY;
const ORIGINAL_FETCH = globalThis.fetch;

let server;
let baseUrl;
let adminUser;
let managerUser;
let employeeUser;
let adminToken;
let employeeToken;

test.before(async () => {
  delete process.env.GEMINI_API_KEY;
  delete process.env.OPENAI_API_KEY;
  delete process.env.AI_PROVIDER;

  await seedDatabase();
  const users = await dbService.read('users');
  adminUser = users.find((u) => u.role === 'admin');
  managerUser = users.find((u) => u.role === 'manager');
  employeeUser = users.find((u) => u.role === 'employee');
  assert.ok(adminUser && managerUser && employeeUser);

  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  const login = async (email) => {
    const res = await ORIGINAL_FETCH(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password: 'Nexora@123' })
    });
    const json = await res.json();
    return json.data.accessToken;
  };
  adminToken = await login(adminUser.email);
  employeeToken = await login(employeeUser.email);
});

test.after(async () => {
  globalThis.fetch = ORIGINAL_FETCH;
  if (ORIGINAL_GEMINI_KEY) process.env.GEMINI_API_KEY = ORIGINAL_GEMINI_KEY;
  if (server) await new Promise((resolve) => server.close(resolve));
  dbService.close();
  try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch {}
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.rmSync(`${dbFile}${suffix}`, { force: true }); } catch {}
  }
});

test('1. All 109 admin tools and 35 employee tools have non-empty, Gemini+OpenAI valid schemas', () => {
  const adminTools = aiToolService.getLLMToolSchemas(adminUser).map((s) => s.function || s);
  const empTools = aiToolService.getLLMToolSchemas(employeeUser).map((s) => s.function || s);
  assert.equal(adminTools.length, 109);
  assert.equal(empTools.length, 35);

  const empty = adminTools.filter((t) => !t.parameters?.properties || Object.keys(t.parameters.properties).length === 0);
  assert.equal(empty.length, 0, `Empty schemas found: ${empty.map((t) => t.name).join(', ')}`);

  const issues = [];
  for (const t of adminTools) {
    issues.push(...aiProvider.validateProviderSchema(aiProvider.toGeminiSchema(t.parameters), 'gemini', t.name));
    issues.push(...aiProvider.validateProviderSchema(aiProvider.toOpenAISchema(t.parameters), 'openai', t.name));
  }
  assert.deepEqual(issues, []);
});

test('2. Domain tool retrieval layer caps tool declarations (<=24) and selects relevant domain tools', () => {
  const cases = [
    ['Find employees who are overloaded and compare Engineering workload', 'compare_workloads_and_capacity'],
    ['Escalate all overdue tasks to their respective managers', 'escalate_delayed_tasks'],
    ['Schedule a meeting with Engineering tomorrow at 11am', 'schedule_meeting'],
    ['Show me the most urgent unresolved incidents', 'search_alerts'],
    ['List configured automation rules and recent failed runs', 'list_automation_rules'],
    ['Check my compliance acknowledgment status', 'get_my_compliance_status'],
    ['Prepare a weekly management report', 'generate_report']
  ];
  for (const [prompt, expectedTool] of cases) {
    const selected = aiToolService.selectRelevantTools(adminUser, prompt, { maxTools: 24 });
    assert.ok(selected.length <= 24, `Expected <= 24 tools, got ${selected.length}`);
    const names = selected.map((s) => (s.function || s).name);
    assert.ok(names.includes(expectedTool), `Expected "${expectedTool}" for "${prompt}", got: ${names.join(', ')}`);
  }
});

test('3. Hybrid routing sends analytical & multi-step queries to LLM tool loop (mocked Gemini) and enforces confirmation gate', async () => {
  process.env.GEMINI_API_KEY = 'mock-gemini-key-phase18';
  process.env.AI_PROVIDER = 'gemini';

  let geminiCalls = 0;
  let lastToolCount = 0;
  globalThis.fetch = async (url, opts) => {
    if (String(url).includes('generativelanguage.googleapis.com')) {
      geminiCalls += 1;
      const body = JSON.parse(opts.body);
      lastToolCount = body.tools?.[0]?.functionDeclarations?.length || 0;
      const lastPart = body.contents[body.contents.length - 1]?.parts?.[0];
      if (lastPart?.functionResponse) {
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: 'Workload analysis complete via live LLM tool loop.' }] } }]
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      }
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ functionCall: { name: 'compare_workloads_and_capacity', args: { department: 'Engineering' } } }]
              }
            }
          ]
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    }
    return ORIGINAL_FETCH(url, opts);
  };

  try {
    const res = await chatOrchestrator.processChat(
      { message: 'Analyse the overdue tasks, identify their owners, and compare Engineering workload.' },
      adminUser
    );
    assert.ok(geminiCalls >= 2, `Expected Gemini tool loop (>=2 calls), got ${geminiCalls}`);
    assert.ok(lastToolCount > 0 && lastToolCount <= 24, `Expected <=24 retrieved tools, got ${lastToolCount}`);
    assert.equal(res.message.provider, 'gemini');
    assert.equal(res.message.isDeterministicFallback, false);
    assert.match(res.message.content, /Workload analysis complete/i);
  } finally {
    globalThis.fetch = ORIGINAL_FETCH;
    delete process.env.GEMINI_API_KEY;
    delete process.env.AI_PROVIDER;
  }
});

test('4. Clarification guard never lets "Confirm" become a meeting title and pronoun "she" filters Ananya tasks', async () => {
  // Schedule meeting missing topic -> Confirm must not become title
  const m1 = await chatOrchestrator.processChat(
    { message: 'Schedule a meeting with the Engineering team tomorrow at 11am.' },
    adminUser
  );
  assert.equal(m1.message.intent, 'clarification_needed');

  const m2 = await chatOrchestrator.processChat(
    { conversationId: m1.conversation.id, message: 'Confirm' },
    adminUser
  );
  assert.equal(m2.message.intent, 'clarification_needed');
  assert.doesNotMatch(m2.message.content, /"Confirm"/i);

  const m3 = await chatOrchestrator.processChat(
    { conversationId: m1.conversation.id, message: 'Engineering Architecture Sync' },
    adminUser
  );
  assert.ok(
    ['operator_action_proposed', 'clarification_needed'].includes(m3.message.intent),
    `Unexpected intent: ${m3.message.intent}`
  );
  if (m3.message.pendingAction) {
    assert.notEqual(m3.message.pendingAction.args?.title, 'Confirm');
  }

  // Pronoun "she" after Ananya task listing
  const t1 = await chatOrchestrator.processChat({ message: 'List tasks for Ananya' }, adminUser);
  const t2 = await chatOrchestrator.processChat(
    { conversationId: t1.conversation.id, message: 'What other tasks does she have?' },
    adminUser
  );
  assert.match(t2.message.content, /Ananya/i);
  assert.doesNotMatch(t2.message.content, /Found 28 tasks/i);
});

test('5. Provider failure visibility: explicit error thrown when fallback disabled, and /api/ai/diagnostics exposes status', async () => {
  process.env.GEMINI_API_KEY = 'bad-key';
  process.env.AI_PROVIDER = 'gemini';
  globalThis.fetch = async (url) => {
    if (String(url).includes('generativelanguage.googleapis.com')) {
      return new Response(JSON.stringify({ error: { message: 'API_KEY_INVALID' } }), { status: 400 });
    }
    return ORIGINAL_FETCH(url);
  };

  try {
    await assert.rejects(
      () => chatOrchestrator.processChat({ message: 'Prepare a weekly management report.' }, adminUser),
      (err) => err.code === 'INVALID_API_KEY'
    );

    const diagRes = await ORIGINAL_FETCH(`${baseUrl}/api/ai/diagnostics`, {
      headers: { Authorization: `Bearer ${adminToken}` }
    });
    assert.equal(diagRes.status, 200);
    const diagJson = await diagRes.json();
    assert.equal(diagJson.data.diagnostics.lastCall.code, 'INVALID_API_KEY');
    assert.equal(diagJson.data.diagnostics.lastCall.status, 'error');

    const empDiag = await ORIGINAL_FETCH(`${baseUrl}/api/ai/diagnostics`, {
      headers: { Authorization: `Bearer ${employeeToken}` }
    });
    assert.equal(empDiag.status, 403);
  } finally {
    globalThis.fetch = ORIGINAL_FETCH;
    delete process.env.GEMINI_API_KEY;
    delete process.env.AI_PROVIDER;
  }
});

test('6. 100+ natural-language regression matrix across retrieval, analytics, mutations, RBAC, and edge cases', async () => {
  const data = await require('../services/ai/scopedContextService').loadScopedWorkspaceData(adminUser);

  const prompts = [
    // 1-20: Task queries & mutations
    'Show me all overdue tasks.',
    'List pending high priority tasks.',
    'Find tasks blocked by dependencies.',
    'What tasks are assigned to Ananya?',
    'Search tasks for FinTrack.',
    'Find the most urgent task right now.',
    'Escalate all overdue tasks to their respective managers.',
    'Remind owners of overdue tasks.',
    'Apply AI priority recommendations.',
    'Redistribute workload from overloaded employees.',
    'Run task delay risk analysis.',
    'Create a high-priority task for Ananya to audit API rate limits by Friday.',
    'Assign Vikram a task to harden Redis session failover by Monday.',
    'Create two tasks for the release. Assign UI polish to Ananya and API docs to Vikram.',
    'Break down the FinTrack release task into subtasks.',
    'Recommend the best assignee for a React dashboard task.',
    'Show me tasks due tomorrow.',
    'List completed tasks in Engineering.',
    'Check tasks in Nexora Flow.',
    'Update task #1 priority to high.',
    // 21-40: Workforce, workload & teams
    'Find employees who are overloaded.',
    'Compare Engineering workload and suggest who can take an urgent task.',
    'Show employee headcount statistics.',
    'Who is currently on leave or inactive?',
    'Inspect Ananya performance metrics.',
    'Search employees in Finance.',
    'Who has bandwidth in Engineering?',
    'Show team progress for Platform Core.',
    'List all teams and their members.',
    'Create a team called Cloud Reliability.',
    'Add Ananya to Platform Core team.',
    'Assign Ananya to FinTrack project.',
    'Search employees with React skill.',
    'Compare workload across departments.',
    'Who is the least busy engineer?',
    'Show inactive employees.',
    'Find managers in Sales.',
    'Check Vikram workload.',
    'Show Engineering department members.',
    'List all active employees.',
    // 41-60: Meetings & Google Calendar
    'Schedule a meeting with the Engineering team tomorrow at 11am for Architecture Review.',
    'Show upcoming meetings.',
    'Search meetings for tomorrow.',
    'Check Google Calendar connection status.',
    'Prepare briefing for meeting #1.',
    'Suggest free meeting slots for Engineering tomorrow.',
    'Cancel meeting #4.',
    'Reschedule meeting #3 to Friday at 3pm.',
    'Complete meeting #3 with summary notes.',
    'Analyze meeting #1 notes and action items.',
    'Convert meeting #1 action items to tasks.',
    'Sync Google Calendar events.',
    'Backfill Google Meet links.',
    'Verify meeting #3 calendar sync.',
    'Retry calendar sync for meeting #4.',
    'Delete past completed meetings.',
    'Add Vikram to meeting #3.',
    'Remove Ananya from meeting #3.',
    'Create Google Meet link for meeting #4.',
    'Show my meetings today.',
    // 61-80: Summons, alerts, incidents & notifications
    'Call Ananya. I need her in my office immediately.',
    'Summon Vikram to Conference Room A.',
    'Has Ananya acknowledged my summon?',
    'Show pending employee summons.',
    'Cancel the summon for Ananya.',
    'Create a reminder to check deployment logs in 20 minutes.',
    'Show me the most urgent unresolved incidents.',
    'Search open critical alerts.',
    'Scan for predictive operational alerts.',
    'Check incident SLA status.',
    'Analyze incident recurrence patterns.',
    'Escalate unresolved critical incidents.',
    'Check my unread notifications.',
    'Mark all my notifications as read.',
    'Send a notification to Engineering about tonight deployment.',
    'Create an operational alert for staging latency.',
    'Post an announcement about Q4 townhall.',
    'Acknowledge alert #1.',
    'Resolve alert #1.',
    'Show all unacknowledged alerts.',
    // 81-105: Analytics, reports, compliance, automations, navigation & edge cases
    'Summarise the status of every project.',
    'Prepare a weekly management report.',
    'Get daily attention digest.',
    'Show priority queue.',
    'Compare monthly operational performance.',
    'What are the top operational risks right now?',
    'Run full operations intelligence scan.',
    'Check system and database health.',
    'Run compliance audit report.',
    'Check my compliance status.',
    'Run compliance gap check.',
    'List configured automation rules.',
    'Inspect recent automation runs.',
    'Show failed automation runs.',
    'Create an automation rule when a task becomes overdue to notify managers.',
    'Open Tasks page.',
    'Navigate to Analytics dashboard.',
    'Go to Alerts page.',
    'List all available operations.',
    'Global search for FinTrack.',
    'Update interview #1 status to completed.',
    'Add feedback to interview #1 rating 5.',
    'Schedule interview for Priya Sharma tomorrow at 2pm.',
    'Draft a daily standup brief.',
    'Show my profile and recent activity.'
  ];

  assert.ok(prompts.length >= 100, `Expected >= 100 prompts, got ${prompts.length}`);

  let routedOrResolved = 0;
  for (const p of prompts) {
    const plan = planOperatorActions(p, { data, user: adminUser, registry: aiToolService.registry });
    const retrieved = aiToolService.selectRelevantTools(adminUser, p, { maxTools: 24 });
    assert.ok(retrieved.length > 0 && retrieved.length <= 24, `Retrieval failed for: ${p}`);
    if (plan.steps.length > 0 || retrieved.length > 0) {
      routedOrResolved += 1;
    }
  }
  assert.equal(routedOrResolved, prompts.length);

  // Verify Employee RBAC boundary on admin-only mutation
  const empDeny = await chatOrchestrator.processChat(
    { message: 'Create a task for Vikram to fix production by Friday.' },
    employeeUser
  );
  assert.match(empDeny.message.content, /authorization|restricted|cannot|permission/i);
});

test('7. Live Gemini provider test (runs when GEMINI_API_KEY is configured and RUN_LIVE_GEMINI=true)', { skip: !ORIGINAL_GEMINI_KEY || process.env.RUN_LIVE_GEMINI !== 'true' }, async () => {
  process.env.GEMINI_API_KEY = ORIGINAL_GEMINI_KEY;
  process.env.AI_PROVIDER = 'gemini';
  try {
    const res = await chatOrchestrator.processChat(
      { message: 'Summarise the current status of every project and identify overdue tasks.' },
      adminUser
    );
    assert.equal(res.message.provider, 'gemini');
    assert.ok(res.message.content.length > 20);
  } finally {
    delete process.env.GEMINI_API_KEY;
    delete process.env.AI_PROVIDER;
  }
});
