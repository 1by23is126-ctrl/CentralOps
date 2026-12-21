const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const jwt = require('jsonwebtoken');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'centralops-phase24-qa-'));
process.env.CENTRALOPS_DATA_DIR = tmpDir;
process.env.CENTRALOPS_DB_PATH = path.join(tmpDir, 'centralops.db');
process.env.NODE_ENV = 'test';
process.env.DISABLE_AUTOMATION_SCHEDULER = 'true';
delete process.env.ENABLE_DEMO_QUICK_ACCESS;

const seedDatabase = require('../seedDatabase');
const app = require('../server');
const dbService = require('../utils/dbService');
const { getAccessTokenSecret } = require('../utils/jwtConfig');

let server;
let baseUrl;

async function req(urlPath, { method = 'GET', body, cookie = '', headers: extraHeaders = {} } = {}) {
  const headers = { 'Content-Type': 'application/json', ...extraHeaders };
  if (cookie) headers.Cookie = cookie;
  const res = await fetch(`${baseUrl}${urlPath}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  const setCookie = (res.headers.getSetCookie ? res.headers.getSetCookie() : []).map((c) => c.split(';')[0]).join('; ');
  return { status: res.status, json, setCookie, text };
}

test.before(async () => {
  await seedDatabase();
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      baseUrl = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
});

test.after(async () => {
  delete process.env.ENABLE_DEMO_QUICK_ACCESS;
  if (server) await new Promise((r) => server.close(r));
  dbService.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('1. Demo Quick Access is disabled by default', async () => {
  const cfg = await req('/api/auth/quick-access-config');
  assert.equal(cfg.status, 200);
  assert.equal(cfg.json.data.enabled, false);
  assert.deepEqual(cfg.json.data.roles, []);

  const attempt = await req('/api/auth/demo-login', {
    method: 'POST',
    body: { role: 'admin' }
  });
  assert.equal(attempt.status, 403);
  assert.equal(attempt.json.code, 'DEMO_QUICK_ACCESS_DISABLED');
});

test('2. Enabled Quick Access serves safe config and short-lived isolated sessions for all 3 roles', async () => {
  process.env.ENABLE_DEMO_QUICK_ACCESS = 'true';

  const cfg = await req('/api/auth/quick-access-config');
  assert.equal(cfg.status, 200);
  assert.equal(cfg.json.data.enabled, true);
  assert.deepEqual(cfg.json.data.roles, ['admin', 'manager', 'employee']);
  assert.equal(cfg.json.data.accounts.length, 3);

  for (const acc of cfg.json.data.accounts) {
    assert.ok(acc.email && acc.password && acc.label);

    // 2a. One-click demo-login
    const loginRes = await req('/api/auth/demo-login', {
      method: 'POST',
      body: { role: acc.role }
    });
    assert.equal(loginRes.status, 200);
    assert.equal(loginRes.json.data.user.role, acc.role);
    assert.equal(loginRes.json.data.isDemo, true);
    assert.equal(loginRes.json.data.expiresInSeconds, 1800);
    assert.equal(loginRes.json.data.accessToken, undefined);
    assert.equal(loginRes.json.data.user.password, undefined);
    assert.ok(loginRes.setCookie.includes('co_access_token='));

    // 2b. Manual credential login using displayed demo email & password
    const manualDemoLogin = await req('/api/auth/login', {
      method: 'POST',
      body: { email: acc.email, password: acc.password }
    });
    assert.equal(manualDemoLogin.status, 200);
    assert.equal(manualDemoLogin.json.data.user.role, acc.role);
    assert.equal(manualDemoLogin.json.data.isDemo, true);
    assert.ok(manualDemoLogin.setCookie.includes('co_access_token='));

    // Demo isolation: read works, mutations & internal observability/audits blocked
    const tasksGet = await req('/api/tasks', { cookie: manualDemoLogin.setCookie });
    assert.equal(tasksGet.status, 200);

    const mutateAttempt = await req('/api/tasks', {
      method: 'POST',
      cookie: manualDemoLogin.setCookie,
      body: { title: 'Demo blocked', deadline: '2027-01-20' }
    });
    assert.equal(mutateAttempt.status, 403);
    assert.equal(mutateAttempt.json.code, 'DEMO_READ_ONLY');

    const obsAttempt = await req('/api/observability/health', { cookie: manualDemoLogin.setCookie });
    assert.equal(obsAttempt.status, 403);
    assert.equal(obsAttempt.json.code, 'DEMO_RESTRICTED');

    const logoutRes = await req('/api/auth/logout', { method: 'POST', cookie: manualDemoLogin.setCookie });
    assert.equal(logoutRes.status, 200);
  }
});

test('3. Expired demo token is rejected and normal login continues working', async () => {
  const expired = jwt.sign(
    { userId: 'demo-admin', role: 'admin', tv: 0, jti: 'expired-jti', isDemo: true },
    getAccessTokenSecret(),
    { expiresIn: -10 }
  );
  const res = await req('/api/tasks', { headers: { Authorization: `Bearer ${expired}` } });
  assert.equal(res.status, 401);

  const normalLogin = await req('/api/auth/login', {
    method: 'POST',
    body: { email: 'arjun.rao@nexoratech.in', password: 'Nexora@123' }
  });
  assert.equal(normalLogin.status, 200);
  assert.equal(normalLogin.json.data.user.role, 'admin');
});
