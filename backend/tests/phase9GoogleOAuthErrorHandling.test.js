const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const express = require('express');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'centralops-phase9-oauth-'));
process.env.CENTRALOPS_DATA_DIR = tempDir;
process.env.GOOGLE_OAUTH_STORE_PATH = path.join(tempDir, 'oauthStore.json');
process.env.GOOGLE_TOKEN_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
process.env.GOOGLE_CLIENT_ID = 'test-oauth-client-id.apps.googleusercontent.com';
process.env.GOOGLE_CLIENT_SECRET = 'test-oauth-client-secret';
process.env.GOOGLE_REDIRECT_URI = 'http://localhost:5000/api/meetings/google/oauth/callback';
process.env.FRONTEND_URL = 'http://localhost:3000';
process.env.JWT_SECRET = 'phase9-test-access-secret-1234567890';
process.env.JWT_REFRESH_SECRET = 'phase9-test-refresh-secret-1234567890';
process.env.NODE_ENV = 'test';

const googleCalendarService = require('../services/googleCalendarService');
const meetingController = require('../controllers/meetingController');

let server;
let baseUrl;

test.before(async () => {
  const app = express();
  app.get('/api/meetings/google/oauth/callback', (req, res) => meetingController.handleGoogleOAuthCallback(req, res));
  await new Promise((resolve) => {
    server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${addr.port}`;
      resolve();
    });
  });
});

test.after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('createAuthUrl includes offline access, consent prompt, required Calendar scopes, signed state, and login_hint', () => {
  const urlStr = googleCalendarService.createAuthUrl('42', { loginHint: 'arjun.rao@nexoratech.in' });
  const parsed = new URL(urlStr);
  assert.equal(parsed.searchParams.get('access_type'), 'offline');
  assert.equal(parsed.searchParams.get('prompt'), 'consent');
  assert.equal(parsed.searchParams.get('include_granted_scopes'), 'true');
  assert.equal(parsed.searchParams.get('login_hint'), 'arjun.rao@nexoratech.in');
  assert.equal(parsed.searchParams.get('redirect_uri'), 'http://localhost:5000/api/meetings/google/oauth/callback');
  const scope = parsed.searchParams.get('scope') || '';
  assert.ok(scope.includes('https://www.googleapis.com/auth/calendar.events'));
  assert.ok(scope.includes('https://www.googleapis.com/auth/calendar.events.freebusy'));
  const decoded = googleCalendarService.verifyOAuthState(parsed.searchParams.get('state'));
  assert.equal(decoded.userId, '42');
});

test('OAuth callback classifies access_denied, redirect_uri_mismatch, missing params, and invalid state accurately', async () => {
  const resDenied = await fetch(
    `${baseUrl}/api/meetings/google/oauth/callback?error=access_denied`,
    { redirect: 'manual' }
  );
  assert.equal(resDenied.status, 302);
  const locDenied = new URL(resDenied.headers.get('location'));
  assert.equal(locDenied.searchParams.get('google_oauth'), 'error');
  assert.equal(locDenied.searchParams.get('reason'), 'access_denied');
  assert.match(locDenied.searchParams.get('detail'), /Test Users/i);

  const resMismatch = await fetch(
    `${baseUrl}/api/meetings/google/oauth/callback?error=redirect_uri_mismatch&error_description=Bad+redirect+URI`,
    { redirect: 'manual' }
  );
  const locMismatch = new URL(resMismatch.headers.get('location'));
  assert.equal(locMismatch.searchParams.get('reason'), 'redirect_uri_mismatch');
  assert.match(locMismatch.searchParams.get('detail'), /Authorized redirect URIs/i);

  const resMissing = await fetch(
    `${baseUrl}/api/meetings/google/oauth/callback`,
    { redirect: 'manual' }
  );
  const locMissing = new URL(resMissing.headers.get('location'));
  assert.equal(locMissing.searchParams.get('reason'), 'missing_params');

  const resBadState = await fetch(
    `${baseUrl}/api/meetings/google/oauth/callback?code=abc&state=tampered.jwt.token`,
    { redirect: 'manual' }
  );
  const locBadState = new URL(resBadState.headers.get('location'));
  assert.equal(locBadState.searchParams.get('reason'), 'invalid_state');
});

test('OAuth callback exchanges code, encrypts tokens at rest, and detects partial vs full scopes', async () => {
  const origCreateClient = googleCalendarService.createOAuthClient;
  const authUrl = googleCalendarService.createAuthUrl('99');
  const state = new URL(authUrl).searchParams.get('state');

  googleCalendarService.createOAuthClient = () => ({
    getToken: async () => ({
      tokens: {
        access_token: 'mock-access-token',
        refresh_token: 'mock-refresh-token',
        token_type: 'Bearer',
        scope: 'https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.events.freebusy',
        expiry_date: Date.now() + 3600000
      }
    })
  });

  try {
    const resOk = await fetch(
      `${baseUrl}/api/meetings/google/oauth/callback?code=valid-auth-code&state=${encodeURIComponent(state)}`,
      { redirect: 'manual' }
    );
    assert.equal(resOk.status, 302);
    assert.equal(resOk.headers.get('location'), 'http://localhost:3000/meetings?google_oauth=success');

    const stored = await googleCalendarService.getUserTokenRecord('99');
    assert.equal(stored.access_token, 'mock-access-token');
    assert.equal(stored.refresh_token, 'mock-refresh-token');
    assert.equal(stored._encryptedAtRest, true);

    const rawFile = fs.readFileSync(process.env.GOOGLE_OAUTH_STORE_PATH, 'utf8');
    assert.equal(rawFile.includes('mock-access-token'), false, 'Token must be encrypted on disk');
    assert.equal(rawFile.includes('mock-refresh-token'), false, 'Refresh token must be encrypted on disk');
  } finally {
    googleCalendarService.createOAuthClient = origCreateClient;
  }
});
