const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const jwt = require('jsonwebtoken');

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'centralops-phase6a-test-'));
const tempOAuthPath = path.join(tempDataDir, 'googleOAuthStore.json');
process.env.CENTRALOPS_DATA_DIR = tempDataDir;
process.env.GOOGLE_OAUTH_STORE_PATH = tempOAuthPath;
process.env.AI_PROVIDER = 'local-engine';

const seedData = require('../seedDatabase');
const app = require('../server');
const dbService = require('../utils/dbService');
const { validateRuntimeSecurity } = require('../utils/envConfig');
const { getAccessTokenSecret } = require('../utils/jwtConfig');
const googleCalendarService = require('../services/googleCalendarService');

let server;
let baseUrl;
let adminToken;
let employeeToken;

async function apiReq(method, route, { token = null, body = null, headers = {} } = {}) {
  const reqHeaders = { 'Content-Type': 'application/json', ...headers };
  if (token) reqHeaders.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${route}`, {
    method,
    headers: reqHeaders,
    ...(body !== null ? { body: JSON.stringify(body) } : {})
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: res.status, headers: res.headers, json };
}

async function loginAs(email, password = process.env.DEMO_PASSWORD || 'Nexora@123') {
  const res = await apiReq('POST', '/auth/login', { body: { email, password } });
  assert.equal(res.status, 200, `Login failed for ${email}: ${JSON.stringify(res.json)}`);
  return res.json.data;
}

test.before(async () => {
  await seedData();
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${addr.port}/api`;
      resolve();
    });
  });

  const adminLogin = await loginAs('arjun.rao@nexoratech.in');
  adminToken = adminLogin.accessToken;

  const empLogin = await loginAs('ananya.menon@nexoratech.in');
  employeeToken = empLogin.accessToken;
});

test.after(async () => {
  delete process.env.GOOGLE_TOKEN_ENCRYPTION_KEY;
  delete process.env.GOOGLE_OAUTH_STORE_PATH;
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  fs.rmSync(tempDataDir, { recursive: true, force: true });
});

test('Public registration blocks admin/manager privilege escalation and forces employee role', async () => {
  const blockedAdmin = await apiReq('POST', '/auth/register', {
    body: {
      name: 'Mallory Escalator',
      email: 'mallory.admin@example.com',
      password: 'Password123!',
      role: 'admin'
    }
  });
  assert.equal(blockedAdmin.status, 403);

  const blockedManager = await apiReq('POST', '/auth/register', {
    body: {
      name: 'Mallory Manager',
      email: 'mallory.mgr@example.com',
      password: 'Password123!',
      role: 'manager'
    }
  });
  assert.equal(blockedManager.status, 403);

  // Valid public registration creates employee only
  const okEmp = await apiReq('POST', '/auth/register', {
    body: {
      name: 'Public Signup',
      email: 'public.signup@example.com',
      password: 'Password123!'
    }
  });
  assert.equal(okEmp.status, 201);
  assert.equal(okEmp.json.data.user.role, 'employee');

  // Employee cannot call admin-only /auth/users
  const empAttempt = await apiReq('POST', '/auth/users', {
    token: employeeToken,
    body: {
      name: 'Rogue Admin',
      email: 'rogue.admin@example.com',
      password: 'Password123!',
      role: 'admin'
    }
  });
  assert.equal(empAttempt.status, 403);

  // Authenticated admin CAN create a manager via /auth/users
  const adminCreated = await apiReq('POST', '/auth/users', {
    token: adminToken,
    body: {
      name: 'Legit Manager',
      email: 'legit.mgr@example.com',
      password: 'Password123!',
      role: 'manager'
    }
  });
  assert.equal(adminCreated.status, 201);
  assert.equal(adminCreated.json.data.user.role, 'manager');
});

test('CORS rejects spoofed Vercel origins and wildcards in production while keeping authorized origins', () => {
  assert.equal(app.isOriginAllowed('https://central-ops-frontend.vercel.app', ['http://localhost:3000']), true);
  assert.equal(
    app.isOriginAllowed('https://central-ops-frontend-d7ie2kqp6-mrinanktchandru-1908s-projects.vercel.app', []),
    true
  );
  // Spoofed attacker Vercel deployments are now blocked
  assert.equal(app.isOriginAllowed('https://centralops-attacker.vercel.app', ['http://localhost:3000']), false);
  assert.equal(app.isOriginAllowed('https://central-ops-evil.vercel.app', ['http://localhost:3000']), false);

  const prevEnv = process.env.NODE_ENV;
  try {
    process.env.NODE_ENV = 'production';
    assert.equal(app.isOriginAllowed('https://evil.example.com', ['*']), false);
  } finally {
    process.env.NODE_ENV = prevEnv;
  }
});

test('Production environment validation rejects weak/placeholder secrets and invalid encryption keys', () => {
  assert.throws(
    () =>
      validateRuntimeSecurity({
        env: {
          NODE_ENV: 'production',
          JWT_SECRET: 'replace-with-strong-jwt-secret',
          JWT_REFRESH_SECRET: 'replace-with-strong-refresh-secret'
        }
      }),
    /JWT_SECRET/
  );

  assert.throws(
    () =>
      validateRuntimeSecurity({
        env: {
          NODE_ENV: 'production',
          JWT_SECRET: 'A_very_strong_random_access_secret_key_2026!',
          JWT_REFRESH_SECRET: 'A_very_strong_random_refresh_secret_key_2026!',
          CORS_ORIGINS: '*'
        }
      }),
    /CORS_ORIGINS/
  );

  const validKey = crypto.randomBytes(32).toString('hex');
  const ok = validateRuntimeSecurity({
    env: {
      NODE_ENV: 'production',
      JWT_SECRET: 'A_very_strong_random_access_secret_key_2026!',
      JWT_REFRESH_SECRET: 'B_another_strong_random_refresh_secret_key_2026!',
      CORS_ORIGINS: 'https://central-ops-frontend.vercel.app',
      GOOGLE_TOKEN_ENCRYPTION_KEY: validKey
    }
  });
  assert.equal(ok.valid, true);
});

test('Error handler redacts internal 500 error details outside development mode', async () => {
  const errorHandler = require('../middlewares/errorHandler');
  const prevEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';

  let statusOut = null;
  let bodyOut = null;
  const res = {
    status(code) {
      statusOut = code;
      return this;
    },
    json(payload) {
      bodyOut = payload;
      return this;
    }
  };

  try {
    errorHandler(
      new Error('ENOENT: sensitive /var/lib/secret/db.json failure'),
      { method: 'GET', originalUrl: '/api/test' },
      res,
      () => {}
    );
    assert.equal(statusOut, 500);
    assert.equal(bodyOut.message, 'An unexpected internal error occurred. Please try again later.');
    assert.equal(bodyOut.stack, undefined);
  } finally {
    process.env.NODE_ENV = prevEnv;
  }
});

test('Token versioning, /logout, /logout-all, refresh reuse detection, and password-change invalidation', async () => {
  await apiReq('POST', '/auth/register', {
    body: {
      name: 'Session Tester',
      email: 'session.tester@example.com',
      password: 'Password123!'
    }
  });

  const login1 = await loginAs('session.tester@example.com', 'Password123!');
  const login2 = await loginAs('session.tester@example.com', 'Password123!');

  // Simulate legacy pre-6A access token (no `tv` or `jti`) while user tokenVersion === 0 -> preserved!
  const legacyToken = jwt.sign(
    { userId: login1.user.id, email: login1.user.email, role: 'employee' },
    getAccessTokenSecret(),
    { expiresIn: '1h' }
  );
  const legacyCheck = await apiReq('GET', '/auth/profile', { token: legacyToken });
  assert.equal(legacyCheck.status, 200);

  // Single-session logout revokes login1 accessToken immediately without killing login2
  const logoutRes = await apiReq('POST', '/auth/logout', {
    token: login1.accessToken,
    body: { refreshToken: login1.refreshToken }
  });
  assert.equal(logoutRes.status, 200);

  const afterLogout = await apiReq('GET', '/auth/profile', { token: login1.accessToken });
  assert.equal(afterLogout.status, 401);
  const session2StillOk = await apiReq('GET', '/auth/profile', { token: login2.accessToken });
  assert.equal(session2StillOk.status, 200);

  // Password change issues new rotated tokens for current user and revokes ALL prior tokens (including login2 & legacyToken)
  const cpRes = await apiReq('PUT', '/auth/change-password', {
    token: login2.accessToken,
    body: { oldPassword: 'Password123!', newPassword: 'NewPassword456!' }
  });
  assert.equal(cpRes.status, 200);
  const rotatedAccess = cpRes.json.data.accessToken;
  const rotatedRefresh = cpRes.json.data.refreshToken;
  assert.ok(rotatedAccess && rotatedRefresh);

  assert.equal((await apiReq('GET', '/auth/profile', { token: login2.accessToken })).status, 401);
  assert.equal((await apiReq('GET', '/auth/profile', { token: legacyToken })).status, 401);
  assert.equal((await apiReq('GET', '/auth/profile', { token: rotatedAccess })).status, 200);

  // Refresh token rotation + reuse detection
  const refresh1 = await apiReq('POST', '/auth/refresh', {
    body: { refreshToken: rotatedRefresh }
  });
  assert.equal(refresh1.status, 200);
  assert.ok(refresh1.json.data.accessToken);
  assert.ok(refresh1.json.data.refreshToken);

  // Replaying already-rotated `rotatedRefresh` triggers token reuse detection and revokes active sessions
  const replayRes = await apiReq('POST', '/auth/refresh', {
    body: { refreshToken: rotatedRefresh }
  });
  assert.equal(replayRes.status, 401);
  assert.equal((await apiReq('GET', '/auth/profile', { token: refresh1.json.data.accessToken })).status, 401);

  // Deactivating an employee immediately invalidates their active session
  const createdEmp = await apiReq('POST', '/employees', {
    token: adminToken,
    body: {
      name: 'Temp Contractor',
      email: 'temp.contractor@example.com',
      password: 'Password123!',
      department: 'Engineering',
      position: 'QA Analyst'
    }
  });
  assert.equal(createdEmp.status, 201);
  const contractorLogin = await loginAs('temp.contractor@example.com', 'Password123!');
  assert.equal((await apiReq('GET', '/auth/profile', { token: contractorLogin.accessToken })).status, 200);

  const delRes = await apiReq('DELETE', `/employees/${createdEmp.json.data.employee.id}`, {
    token: adminToken
  });
  assert.equal(delRes.status, 200);
  const deactivatedProfile = await apiReq('GET', '/auth/profile', { token: contractorLogin.accessToken });
  assert.ok([401, 403].includes(deactivatedProfile.status));
});

test('Employees cannot elevate role or hijack email via profile update', async () => {
  const before = await apiReq('GET', '/profile/me', { token: employeeToken });
  assert.equal(before.status, 200);
  const origEmail = before.json.data.profile.email;

  const updateRes = await apiReq('PUT', '/profile/me', {
    token: employeeToken,
    body: {
      name: 'Ananya Menon',
      role: 'admin',
      isActive: false,
      email: 'arjun.rao@nexoratech.in'
    }
  });
  assert.equal(updateRes.status, 200);
  assert.equal(updateRes.json.data.profile.role, 'employee');
  assert.equal(updateRes.json.data.profile.email, origEmail);
});

test('Google OAuth tokens are AES-256-GCM encrypted at rest, survive legacy migration, and fail safely on bad/missing keys', async () => {
  // 1. Missing encryption key fails safely on write
  delete process.env.GOOGLE_TOKEN_ENCRYPTION_KEY;
  await assert.rejects(
    () =>
      googleCalendarService.saveUserTokenRecord('1', {
        access_token: 'secret-access-token',
        refresh_token: 'secret-refresh-token',
        scope: 'https://www.googleapis.com/auth/calendar.events'
      }),
    (err) => err.code === 'OAUTH_ENCRYPTION_KEY_MISSING'
  );

  // 2. Invalid encryption key fails safely
  process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = 'too-short-invalid-key';
  await assert.rejects(
    () =>
      googleCalendarService.saveUserTokenRecord('1', {
        access_token: 'secret-access-token',
        refresh_token: 'secret-refresh-token'
      }),
    (err) => err.code === 'OAUTH_ENCRYPTION_KEY_INVALID'
  );

  // 3. Valid 32-byte key encrypts on disk with zero plaintext secret leakage
  const encKey = crypto.randomBytes(32).toString('hex');
  process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = encKey;

  await googleCalendarService.saveUserTokenRecord('1', {
    access_token: 'ya29.super-secret-access-token',
    refresh_token: '1//super-secret-refresh-token',
    scope: 'https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.events.freebusy',
    expiry_date: Date.now() + 3600000
  });

  const rawFileText = fs.readFileSync(tempOAuthPath, 'utf8');
  assert.equal(rawFileText.includes('ya29.super-secret-access-token'), false);
  assert.equal(rawFileText.includes('1//super-secret-refresh-token'), false);
  const parsedDisk = JSON.parse(rawFileText);
  assert.equal(parsedDisk.users['1'].encrypted.alg, 'aes-256-gcm');

  const decrypted = await googleCalendarService.getUserTokenRecord('1');
  assert.equal(decrypted.access_token, 'ya29.super-secret-access-token');
  assert.equal(decrypted.refresh_token, '1//super-secret-refresh-token');

  // 4. Legacy plaintext connection migration preserves existing entry and encrypts it
  fs.writeFileSync(
    tempOAuthPath,
    JSON.stringify({
      users: {
        '2': {
          access_token: 'legacy-plain-access',
          refresh_token: 'legacy-plain-refresh',
          scope: 'https://www.googleapis.com/auth/calendar.events',
          expiry_date: Date.now() + 3600000
        }
      }
    }),
    'utf8'
  );
  const migration = await googleCalendarService.migratePlaintextTokens();
  assert.equal(migration.migrated, 1);
  const afterMigrationDisk = fs.readFileSync(tempOAuthPath, 'utf8');
  assert.equal(afterMigrationDisk.includes('legacy-plain-refresh'), false);
  const migratedUser2 = await googleCalendarService.getUserTokenRecord('2');
  assert.equal(migratedUser2.refresh_token, 'legacy-plain-refresh');

  // 5. Wrong/lost encryption key reports keyRecoveryRequired cleanly without wiping encrypted store
  process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = crypto.randomBytes(32).toString('hex');
  const statusOnWrongKey = await googleCalendarService.getConnectionStatus('2');
  assert.equal(statusOnWrongKey.connected, false);
  assert.equal(statusOnWrongKey.decryptionFailed, true);
  assert.equal(statusOnWrongKey.keyRecoveryRequired, true);
  assert.ok(JSON.parse(fs.readFileSync(tempOAuthPath, 'utf8')).users['2'].encrypted);
});

test('Atomic JSON persistence survives simulated write failure without corrupting existing records', async () => {
  const beforeTasks = await dbService.findAll('tasks');
  assert.ok(beforeTasks.length > 0);

  dbService._simulateWriteFailureOnce = 'tasks';
  await assert.rejects(
    () =>
      dbService.create('tasks', {
        title: 'Should Roll Back Cleanly',
        description: 'Atomic failure simulation',
        assignedTo: '3',
        deadline: new Date().toISOString()
      }),
    /Simulated atomic persistence failure/
  );

  const afterTasks = await dbService.findAll('tasks');
  assert.equal(afterTasks.length, beforeTasks.length);
  const leftoverTmp = fs.readdirSync(tempDataDir).filter((f) => f.includes('.tmp'));
  assert.equal(leftoverTmp.length, 0);

  // Concurrent single-process mutations preserve all records without lost updates
  const concurrentResults = await Promise.all(
    Array.from({ length: 10 }, (_, idx) =>
      dbService.create('tasks', {
        title: `Concurrent Task ${idx + 1}`,
        description: 'Concurrency verification',
        assignedTo: '3',
        deadline: new Date().toISOString()
      })
    )
  );
  assert.equal(concurrentResults.length, 10);
  const afterConcurrent = await dbService.findAll('tasks');
  assert.equal(afterConcurrent.length, beforeTasks.length + 10);
});

test('Disabled public registration rejects signup and logout-all revokes every active session', async () => {
  const prevRegFlag = process.env.ALLOW_PUBLIC_REGISTRATION;
  process.env.ALLOW_PUBLIC_REGISTRATION = 'false';
  try {
    const blocked = await apiReq('POST', '/auth/register', {
      body: {
        name: 'Disabled Signup',
        email: 'disabled.signup@example.com',
        password: 'Password123!'
      }
    });
    assert.equal(blocked.status, 403);
  } finally {
    if (prevRegFlag === undefined) delete process.env.ALLOW_PUBLIC_REGISTRATION;
    else process.env.ALLOW_PUBLIC_REGISTRATION = prevRegFlag;
  }

  // Existing seeded manager logs in with two devices, then revokes all sessions
  const dev1 = await loginAs('rohan.iyer@nexoratech.in');
  const dev2 = await loginAs('rohan.iyer@nexoratech.in');
  assert.equal((await apiReq('GET', '/auth/profile', { token: dev1.accessToken })).status, 200);
  assert.equal((await apiReq('GET', '/auth/profile', { token: dev2.accessToken })).status, 200);

  const logoutAllRes = await apiReq('POST', '/auth/logout-all', { token: dev1.accessToken });
  assert.equal(logoutAllRes.status, 200);

  assert.equal((await apiReq('GET', '/auth/profile', { token: dev1.accessToken })).status, 401);
  assert.equal((await apiReq('GET', '/auth/profile', { token: dev2.accessToken })).status, 401);
});

test('Rate limiting, credentialed CORS headers, and encrypted Google status/disconnect HTTP endpoints', async () => {
  // Credentialed CORS: trusted CentralOps origin vs spoofed attacker Vercel origin
  const trustedCors = await apiReq('OPTIONS', '/auth/login', {
    headers: {
      Origin: 'https://central-ops-frontend.vercel.app',
      'Access-Control-Request-Method': 'POST'
    }
  });
  assert.equal(trustedCors.headers.get('access-control-allow-origin'), 'https://central-ops-frontend.vercel.app');
  assert.equal(trustedCors.headers.get('access-control-allow-credentials'), 'true');

  const untrustedCors = await apiReq('OPTIONS', '/auth/login', {
    headers: {
      Origin: 'https://centralops-attacker.vercel.app',
      'Access-Control-Request-Method': 'POST'
    }
  });
  assert.equal(untrustedCors.headers.get('access-control-allow-origin'), null);

  // Encrypted Google Calendar status & disconnect HTTP flow never exposes key or tokens
  const encKey = crypto.randomBytes(32).toString('hex');
  process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = encKey;
  process.env.GOOGLE_CLIENT_ID = 'test-client-id';
  process.env.GOOGLE_CLIENT_SECRET = 'test-client-secret';
  await googleCalendarService.saveUserTokenRecord('1', {
    access_token: 'ya29.http-status-secret',
    refresh_token: '1//http-refresh-secret',
    scope: 'https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.events.freebusy',
    expiry_date: Date.now() + 3600000
  });

  const statusRes = await apiReq('GET', '/meetings/google/status', { token: adminToken });
  assert.equal(statusRes.status, 200);
  const statusStr = JSON.stringify(statusRes.json);
  assert.equal(statusRes.json.data.googleCalendar.encryptedAtRest, true);
  assert.equal(statusStr.includes(encKey), false);
  assert.equal(statusStr.includes('ya29.http-status-secret'), false);
  assert.equal(statusStr.includes('1//http-refresh-secret'), false);

  const discRes = await apiReq('POST', '/meetings/google/disconnect', { token: adminToken });
  assert.equal(discRes.status, 200);
  const afterDisc = await apiReq('GET', '/meetings/google/status', { token: adminToken });
  assert.equal(afterDisc.json.data.googleCalendar.connected, false);

  // Login rate limiter enforces 429 after threshold for same IP+email
  let hit429 = false;
  for (let i = 0; i < 18; i += 1) {
    const attempt = await apiReq('POST', '/auth/login', {
      body: { email: 'ratelimit.probe@example.com', password: 'WrongPassword1!' }
    });
    if (i === 0) {
      assert.ok(attempt.headers.get('ratelimit-limit'));
    }
    if (attempt.status === 429) {
      hit429 = true;
      break;
    }
  }
  assert.equal(hit429, true, 'Expected loginLimiter to enforce 429 Too Many Requests');
});
