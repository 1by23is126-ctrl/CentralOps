const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'centralops-cors-test-'));
process.env.CENTRALOPS_DATA_DIR = tempDataDir;

const app = require('../server');

let server;
let baseUrl;

test.before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      baseUrl = `http://127.0.0.1:${addr.port}/api`;
      resolve();
    });
  });
});

test.after(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }
  fs.rmSync(tempDataDir, { recursive: true, force: true });
});

test('CORS allows CentralOps Vercel preview and production origins on preflight OPTIONS', async () => {
  const vercelOrigin = 'https://central-ops-frontend-d7ie2kqp6-mrinanktchandru-1908s-projects.vercel.app';
  const res = await fetch(`${baseUrl}/auth/login`, {
    method: 'OPTIONS',
    headers: {
      Origin: vercelOrigin,
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'Content-Type, Authorization'
    }
  });

  assert.equal(res.status, 204);
  assert.equal(res.headers.get('access-control-allow-origin'), vercelOrigin);
  assert.equal(res.headers.get('access-control-allow-credentials'), 'true');
});

test('CORS supports wildcard patterns and blocks unrelated third-party origins cleanly', () => {
  assert.equal(app.isOriginAllowed('https://central-ops-frontend.vercel.app', ['http://localhost:3000']), true);
  assert.equal(
    app.isOriginAllowed('https://custom-preview-123.vercel.app', ['https://*.vercel.app']),
    true
  );
  assert.equal(app.isOriginAllowed('https://evil.example.com', ['http://localhost:3000']), false);
});
