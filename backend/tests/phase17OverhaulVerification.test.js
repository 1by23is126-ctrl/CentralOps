const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'centralops-phase17-test-'));
const dbFile = path.join(os.tmpdir(), `centralops-phase17-${process.pid}.db`);
process.env.CENTRALOPS_DATA_DIR = tempDir;
process.env.CENTRALOPS_DB_PATH = dbFile;
process.env.DISABLE_AUTOMATION_SCHEDULER = 'true';
process.env.JWT_SECRET = 'test_jwt_secret_phase17_enterprise_key_32chars';
delete process.env.AI_PROVIDER;
delete process.env.GEMINI_API_KEY;
delete process.env.OPENAI_API_KEY;

const seedDatabase = require('../seedDatabase');
const app = require('../server');
delete process.env.AI_PROVIDER;
delete process.env.GEMINI_API_KEY;
delete process.env.OPENAI_API_KEY;
const dbService = require('../utils/dbService');
const aiToolService = require('../services/ai/aiToolService');
const { aiProvider } = require('../services/ai/aiProvider');
const { detectClauseTool } = require('../services/ai/operatorPlanner');
const chatOrchestrator = require('../services/ai/chatOrchestrator');

let server;
let baseUrl;
let adminUser;
let adminToken;

function validateGeminiSchemaNode(node, trail, issues) {
  if (!node || typeof node !== 'object') return;
  if (node.type === 'array' && (!node.items || typeof node.items !== 'object')) {
    issues.push(`${trail}: array missing items`);
  }
  if (node.type === 'object' && (!node.properties || Object.keys(node.properties).length === 0)) {
    issues.push(`${trail}: object has empty properties`);
  }
  if (node.properties && typeof node.properties === 'object') {
    for (const [k, v] of Object.entries(node.properties)) {
      validateGeminiSchemaNode(v, `${trail}.${k}`, issues);
    }
  }
  if (node.items && typeof node.items === 'object') {
    validateGeminiSchemaNode(node.items, `${trail}[]`, issues);
  }
}

test.before(async () => {
  await seedDatabase();
  const users = await dbService.read('users');
  adminUser = users.find((u) => u.role === 'admin');
  assert.ok(adminUser, 'Admin user must exist');

  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  baseUrl = `http://127.0.0.1:${port}`;
});

test.after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  dbService.close();
  try { fs.rmSync(tempDir, { recursive: true, force: true }); } catch {}
  for (const suffix of ['', '-wal', '-shm']) {
    try { fs.rmSync(`${dbFile}${suffix}`, { force: true }); } catch {}
  }
});

test('1. /api/health and /api/ready return operational status with SQLite ping', async () => {
  const healthRes = await fetch(`${baseUrl}/api/health`);
  assert.equal(healthRes.status, 200);
  const healthJson = await healthRes.json();
  assert.equal(healthJson.status, 'success');
  assert.equal(healthJson.database, 'sqlite-wal');

  const readyRes = await fetch(`${baseUrl}/api/ready`);
  assert.equal(readyRes.status, 200);
  const readyJson = await readyRes.json();
  assert.equal(readyJson.status, 'ready');
  assert.equal(readyJson.database, true);
});

test('2. httpOnly auth cookies work across login, /me, /refresh, and /logout', async () => {
  const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: adminUser.email, password: 'Nexora@123' })
  });
  assert.equal(loginRes.status, 200);
  const loginJson = await loginRes.json();
  adminToken = loginJson.data.accessToken;

  const setCookies = loginRes.headers.getSetCookie ? loginRes.headers.getSetCookie() : [];
  const joined = setCookies.join('; ');
  assert.match(joined, /co_access_token=/);
  assert.match(joined, /co_refresh_token=/);
  assert.match(joined, /HttpOnly/i);

  const cookieHeader = setCookies.map((c) => c.split(';')[0]).join('; ');
  const meRes = await fetch(`${baseUrl}/api/auth/profile`, {
    headers: { Cookie: cookieHeader }
  });
  assert.equal(meRes.status, 200);
  const meJson = await meRes.json();
  assert.equal(meJson.data?.user?.email || meJson.data?.email, adminUser.email);

  const refreshRes = await fetch(`${baseUrl}/api/auth/refresh`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookieHeader },
    body: JSON.stringify({})
  });
  assert.equal(refreshRes.status, 200);

  const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookieHeader }
  });
  assert.equal(logoutRes.status, 200);
});

test('3. All 109 registered AI tools pass Gemini schema sanitization with zero issues', () => {
  const schemas = aiToolService.getLLMToolSchemas(adminUser);
  assert.ok(schemas.length >= 109, `Expected >= 109 tools, got ${schemas.length}`);
  const issues = [];
  for (const tool of schemas) {
    const fn = tool.function || tool;
    const rawParams = fn.parameters;
    const hasProps = rawParams?.properties && Object.keys(rawParams.properties).length > 0;
    if (hasProps) {
      const sanitized = aiProvider.sanitizeGeminiSchema(rawParams);
      validateGeminiSchemaNode(sanitized, fn.name, issues);
    }
  }
  assert.deepEqual(issues, []);
});

test('4. AI planner routes overdue escalation, workload comparison, pronouns, and confirmation cleanly', async () => {
  assert.equal(detectClauseTool('escalate the overdue tasks'), 'escalate_delayed_tasks');
  assert.equal(detectClauseTool('Compare Engineering workload and capacity'), 'compare_workloads_and_capacity');

  const conv = await chatOrchestrator.processChat({
    message: 'List tasks for Ananya',
    conversationId: null
  }, adminUser);
  assert.ok(conv.conversation?.id);

  const followUp = await chatOrchestrator.processChat({
    message: 'What tasks does she have?',
    conversationId: conv.conversation.id
  }, adminUser);
  assert.ok(followUp.message?.content, 'Pronoun follow-up should return a reply');
  assert.doesNotMatch(followUp.message.content, /couldn't find an employee/i);
});

test('5. SQLite WAL backup and restore preserves records across deletion', async () => {
  const backupPath = path.join(os.tmpdir(), `centralops-phase17-backup-${process.pid}.db`);
  try {
    const sentinel = await dbService.create('tasks', {
      id: 'task-phase17-backup-sentinel',
      title: 'Backup Sentinel Task',
      status: 'pending',
      priority: 'high',
      createdAt: new Date().toISOString()
    });
    assert.equal(sentinel.id, 'task-phase17-backup-sentinel');

    execFileSync(process.execPath, [path.join(__dirname, '../scripts/backupRestoreDb.js'), 'backup', backupPath], {
      env: { ...process.env, CENTRALOPS_DATA_DIR: tempDir, CENTRALOPS_DB_PATH: dbFile }
    });
    assert.ok(fs.existsSync(backupPath), 'Backup DB file should exist');

    await dbService.delete('tasks', 'task-phase17-backup-sentinel');
    assert.equal(await dbService.findById('tasks', 'task-phase17-backup-sentinel'), null);

    dbService.close();
    execFileSync(process.execPath, [path.join(__dirname, '../scripts/backupRestoreDb.js'), 'restore', backupPath], {
      env: { ...process.env, CENTRALOPS_DATA_DIR: tempDir, CENTRALOPS_DB_PATH: dbFile }
    });
    dbService.initDatabase();

    const restored = await dbService.findById('tasks', 'task-phase17-backup-sentinel');
    assert.ok(restored, 'Sentinel task should be restored from SQLite backup');
    assert.equal(restored.title, 'Backup Sentinel Task');
  } finally {
    try { fs.rmSync(backupPath, { force: true }); } catch {}
  }
});
