const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');

const tempDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'centralops-openai-test-'));
process.env.CENTRALOPS_DATA_DIR = tempDataDir;
process.env.AI_PROVIDER = 'openai';
process.env.OPENAI_MODEL = 'gpt-4o';
process.env.AI_TIMEOUT_MS = '5000';

const seedData = require('../seedDatabase');
const app = require('../server');
const db = require('../utils/dbService');

let appServer;
let appBaseUrl;
let mockOpenAIServer;
let mockOpenAIBaseUrl;
let mockHandler = null;
let capturedRequests = [];

let adminToken;
let managerToken;
let employeeToken;

async function apiReq(method, route, { token = null, body = null } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${appBaseUrl}${route}`, {
    method,
    headers,
    ...(body !== null ? { body: JSON.stringify(body) } : {})
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = { raw: text };
  }
  return { status: res.status, json, text };
}

async function login(email, password) {
  const res = await apiReq('POST', '/auth/login', { body: { email, password } });
  assert.equal(res.status, 200);
  return res.json.data.accessToken;
}

test.before(async () => {
  await seedData({ dataDir: tempDataDir });

  mockOpenAIServer = http.createServer((req, res) => {
    let rawBody = '';
    req.on('data', (chunk) => {
      rawBody += chunk;
    });
    req.on('end', () => {
      let parsedBody = {};
      try {
        parsedBody = JSON.parse(rawBody || '{}');
      } catch {
        parsedBody = { rawBody };
      }
      const record = {
        method: req.method,
        url: req.url,
        authorization: req.headers.authorization || '',
        body: parsedBody
      };
      capturedRequests.push(record);
      if (typeof mockHandler === 'function') {
        try {
          return mockHandler(record, res);
        } catch (err) {
          console.error('[MOCK HANDLER ERROR]', err?.message || err);
          if (!res.headersSent) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
          }
          return res.end(JSON.stringify({ error: { message: err?.message || 'Mock assertion failed' } }));
        }
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'chatcmpl-default',
          object: 'chat.completion',
          choices: [{ index: 0, message: { role: 'assistant', content: 'Default mock reply.' }, finish_reason: 'stop' }]
        })
      );
    });
  });

  await new Promise((resolve) => mockOpenAIServer.listen(0, '127.0.0.1', resolve));
  mockOpenAIBaseUrl = `http://127.0.0.1:${mockOpenAIServer.address().port}/v1`;
  process.env.OPENAI_BASE_URL = mockOpenAIBaseUrl;
  process.env.OPENAI_API_KEY = 'sk-test-centralops-secret-999';

  await new Promise((resolve) => {
    appServer = app.listen(0, '127.0.0.1', resolve);
  });
  appBaseUrl = `http://127.0.0.1:${appServer.address().port}/api`;

  adminToken = await login('arjun.rao@nexoratech.in', 'Nexora@123');
  managerToken = await login('rohan.iyer@nexoratech.in', 'Nexora@123');
  employeeToken = await login('ananya.menon@nexoratech.in', 'Nexora@123');
});

test.after(async () => {
  await Promise.all([
    new Promise((resolve) => appServer.close(resolve)),
    new Promise((resolve) => mockOpenAIServer.close(resolve))
  ]);
  fs.rmSync(tempDataDir, { recursive: true, force: true });
});

test('OpenAI SDK configuration reflects env vars and never exposes API keys to clients', async () => {
  const res = await apiReq('GET', '/ai/config', { token: adminToken });
  assert.equal(res.status, 200);
  assert.equal(res.json.data.config.activeProvider, 'openai');
  assert.equal(res.json.data.config.activeModel, 'gpt-4o');
  assert.equal(res.json.data.config.providers.openai.configured, true);
  assert.equal(res.json.data.config.providers.openai.model, 'gpt-4o');
  assert.equal(res.text.includes('sk-test-centralops-secret-999'), false);
});

test('OpenAI multi-step tool loop executes read tools, passes structured results back, and gates mutations behind confirmation & audit', async () => {
  capturedRequests = [];
  let turn = 0;

  mockHandler = (req, res) => {
    turn += 1;
    assert.equal(req.authorization, 'Bearer sk-test-centralops-secret-999');
    assert.equal(req.body.model, 'gpt-4o');
    assert.ok(Array.isArray(req.body.tools) && req.body.tools.length >= 15 && req.body.tools.length <= 24, 'Domain-retrieved function schemas sent to OpenAI');

    res.writeHead(200, { 'Content-Type': 'application/json' });
    if (turn === 1) {
      // Step 1: Model invokes read tools to gather company state
      return res.end(
        JSON.stringify({
          id: 'chatcmpl-step1',
          object: 'chat.completion',
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [
                  {
                    id: 'call_emp_stats_1',
                    type: 'function',
                    function: { name: 'get_employee_stats', arguments: '{}' }
                  },
                  {
                    id: 'call_priority_1',
                    type: 'function',
                    function: { name: 'get_priority_queue', arguments: '{}' }
                  }
                ]
              },
              finish_reason: 'tool_calls'
            }
          ]
        })
      );
    }

    if (turn === 2) {
      // Verify structured tool outputs were returned to OpenAI in role:'tool' messages
      const toolMsgs = req.body.messages.filter((m) => m.role === 'tool');
      assert.equal(toolMsgs.length, 2);
      const statsOutput = JSON.parse(toolMsgs[0].content);
      const queueOutput = JSON.parse(toolMsgs[1].content);
      assert.equal(toolMsgs[0].tool_call_id, 'call_emp_stats_1');
      assert.equal(statsOutput.status, 'succeeded');
      assert.equal(toolMsgs[1].tool_call_id, 'call_priority_1');
      assert.equal(queueOutput.status, 'succeeded');

      // Step 2: Model calls navigation + mutating task creation
      return res.end(
        JSON.stringify({
          id: 'chatcmpl-step2',
          object: 'chat.completion',
          choices: [
            {
              index: 0,
              message: {
                role: 'assistant',
                content: null,
                tool_calls: [
                  {
                    id: 'call_nav_1',
                    type: 'function',
                    function: { name: 'navigate_to_page', arguments: JSON.stringify({ destination: 'tasks' }) }
                  },
                  {
                    id: 'call_create_task_1',
                    type: 'function',
                    function: {
                      name: 'create_task',
                      arguments: JSON.stringify({
                        title: 'Audit Multi-Step OpenAI Telemetry',
                        assignedTo: '3',
                        priority: 'high',
                        deadline: '2026-12-20'
                      })
                    }
                  }
                ]
              },
              finish_reason: 'tool_calls'
            }
          ]
        })
      );
    }

    return res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'Unexpected turn' } }] }));
  };

  const beforeTasks = (await db.findAll('tasks')).length;
  const chatRes = await apiReq('POST', '/ai/chat', {
    token: adminToken,
    body: { message: 'Review current team bandwidth and prepare a new telemetry follow-up deliverable.' }
  });

  assert.equal(chatRes.status, 200);
  assert.equal(turn, 2);
  assert.equal(chatRes.json.data.message.provider, 'openai');
  assert.equal(chatRes.json.data.message.model, 'gpt-4o');
  assert.ok(chatRes.json.data.message.pendingAction, 'Mutating tool call pauses for user confirmation');
  assert.equal(chatRes.json.data.message.pendingAction.toolName, 'create_task');
  assert.equal(chatRes.json.data.message.clientEffect?.path, '/tasks');
  assert.equal((await db.findAll('tasks')).length, beforeTasks, 'Task is NOT written to DB before confirmation');

  // Audit trail recorded proposal
  const auditsBeforeConfirm = await db.findAll('auditLogs');
  assert.ok(
    auditsBeforeConfirm.some(
      (a) =>
        a.action === 'AI_ACTION_PROPOSED' &&
        a.targetId === chatRes.json.data.message.pendingAction.confirmationId
    )
  );

  // Confirm execution -> writes task to DB and records AI_ACTION_CONFIRMED audit log
  const confirmRes = await apiReq('POST', '/ai/actions/confirm', {
    token: adminToken,
    body: {
      conversationId: chatRes.json.data.conversation.id,
      confirmationId: chatRes.json.data.message.pendingAction.confirmationId
    }
  });
  assert.equal(confirmRes.status, 200);
  const allTasksAfter = await db.findAll('tasks');
  assert.equal(allTasksAfter.length, beforeTasks + 1);
  assert.ok(allTasksAfter.some((t) => t.title === 'Audit Multi-Step OpenAI Telemetry'));
});

test('OpenAI streaming endpoint supports incremental delta.tool_calls AND streamed delta.content chunks', async () => {
  capturedRequests = [];
  let turn = 0;

  mockHandler = (req, res) => {
    turn += 1;
    assert.equal(req.body.stream, true);
    assert.ok(Array.isArray(req.body.tools) && req.body.tools.length > 0, 'Tools remain enabled during streaming');

    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache'
    });

    if (turn === 1) {
      // Stream a tool call split across delta chunks
      const chunks = [
        {
          id: 'chatcmpl-s1',
          object: 'chat.completion.chunk',
          choices: [
            {
              index: 0,
              delta: {
                role: 'assistant',
                tool_calls: [{ index: 0, id: 'call_stream_q1', type: 'function', function: { name: 'get_priority_', arguments: '' } }]
              },
              finish_reason: null
            }
          ]
        },
        {
          id: 'chatcmpl-s1',
          object: 'chat.completion.chunk',
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [{ index: 0, function: { name: 'queue', arguments: '{"filter":' } }]
              },
              finish_reason: null
            }
          ]
        },
        {
          id: 'chatcmpl-s1',
          object: 'chat.completion.chunk',
          choices: [
            {
              index: 0,
              delta: {
                tool_calls: [{ index: 0, function: { arguments: '"all"}' } }]
              },
              finish_reason: 'tool_calls'
            }
          ]
        }
      ];
      for (const c of chunks) {
        res.write(`data: ${JSON.stringify(c)}\n\n`);
      }
      res.write('data: [DONE]\n\n');
      return res.end();
    }

    // Turn 2: verify role:'tool' observation arrived, then stream final natural language chunks
    const toolMsgs = req.body.messages.filter((m) => m.role === 'tool');
    assert.equal(toolMsgs.length, 1);
    assert.equal(toolMsgs[0].tool_call_id, 'call_stream_q1');
    const parsedTool = JSON.parse(toolMsgs[0].content);
    assert.equal(parsedTool.status, 'succeeded');

    const textChunks = ['Live priority analysis: ', 'all urgent backend items have been checked.'];
    for (const piece of textChunks) {
      res.write(
        `data: ${JSON.stringify({
          id: 'chatcmpl-s2',
          object: 'chat.completion.chunk',
          choices: [{ index: 0, delta: { content: piece }, finish_reason: null }]
        })}\n\n`
      );
    }
    res.write('data: [DONE]\n\n');
    return res.end();
  };

  const response = await fetch(`${appBaseUrl}/ai/chat/stream`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${managerToken}`
    },
    body: JSON.stringify({
      message: 'Give me a live operational briefing based on real priority numbers.'
    })
  });

  assert.equal(response.status, 200);
  const sseText = await response.text();
  assert.equal(turn, 2);
  assert.ok(sseText.includes('event: chunk'));
  assert.ok(sseText.includes('Live priority analysis: '));
  assert.ok(sseText.includes('event: done'));
  assert.ok(sseText.includes('"provider":"openai"'));
});

test('Employee RBAC filters OpenAI tool schemas and blocks hallucinated admin/manager tool calls', async () => {
  capturedRequests = [];

  mockHandler = (req, res) => {
    const sentNames = new Set((req.body.tools || []).map((t) => t.function?.name));
    assert.equal(sentNames.has('deactivate_employee'), false);
    assert.equal(sentNames.has('create_task'), false);
    assert.equal(sentNames.has('list_audit_logs'), false);

    // Simulate model trying to invoke an unauthorized tool anyway
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        id: 'chatcmpl-rbac',
        object: 'chat.completion',
        choices: [
          {
            index: 0,
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [
                {
                  id: 'call_unauthorized_1',
                  type: 'function',
                  function: {
                    name: 'create_task',
                    arguments: JSON.stringify({ title: 'Bypass Attempt', assignedTo: '3', priority: 'high', deadline: '2026-12-25' })
                  }
                }
              ]
            },
            finish_reason: 'tool_calls'
          }
        ]
      })
    );
  };

  const beforeCount = (await db.findAll('tasks')).length;
  const res = await apiReq('POST', '/ai/chat', {
    token: employeeToken,
    body: { message: 'Please set up a cross-team roadmap goal for QA team.' }
  });

  assert.equal(res.status, 200);
  assert.equal(res.json.data.message.intent, 'rbac_boundary');
  assert.equal(res.json.data.message.pendingAction, undefined);
  assert.equal((await db.findAll('tasks')).length, beforeCount);
});

test('OpenAI handles 429 rate-limit retry, 401 fail-fast, and missing API key 503 cleanly', async () => {
  // 1. 429 then 200 recovery
  let attempts = 0;
  mockHandler = (_req, res) => {
    attempts += 1;
    if (attempts === 1) {
      res.writeHead(429, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: { message: 'Rate limit exceeded' } }));
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(
      JSON.stringify({
        id: 'chatcmpl-retry-ok',
        object: 'chat.completion',
        choices: [{ index: 0, message: { role: 'assistant', content: 'Recovered after 429 retry.' }, finish_reason: 'stop' }]
      })
    );
  };

  const retryRes = await apiReq('POST', '/ai/chat', {
    token: adminToken,
    body: { message: 'Give me a concise management reflection on workflow balance.' }
  });
  assert.equal(retryRes.status, 200);
  assert.equal(attempts, 2);
  assert.equal(retryRes.json.data.message.content, 'Recovered after 429 retry.');

  // 2. 401 fails fast without retrying
  let authAttempts = 0;
  mockHandler = (_req, res) => {
    authAttempts += 1;
    res.writeHead(401, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ error: { message: 'Incorrect API key provided' } }));
  };

  const authFailRes = await apiReq('POST', '/ai/chat', {
    token: adminToken,
    body: { message: 'Give me another management reflection on workflow balance.' }
  });
  assert.equal(authFailRes.status, 401);
  assert.equal(authAttempts, 1);

  // 3. Missing API key returns 503 cleanly
  const prevKey = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = '';
  try {
    const missingKeyRes = await apiReq('POST', '/ai/chat', {
      token: adminToken,
      body: { message: 'Summarize current delivery risks.' }
    });
    assert.equal(missingKeyRes.status, 503);
    assert.equal(missingKeyRes.json.status, 'error');
  } finally {
    process.env.OPENAI_API_KEY = prevKey;
  }
});
