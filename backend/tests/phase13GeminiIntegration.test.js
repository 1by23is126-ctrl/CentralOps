const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// Load real backend/.env before overriding data dir
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'centralops-phase13-gemini-'));
process.env.CENTRALOPS_DATA_DIR = tempDir;
process.env.DISABLE_AUTOMATION_SCHEDULER = 'true';
process.env.JWT_SECRET = 'test_jwt_secret_phase13_gemini_key_32chars';

const seedDatabase = require('../seedDatabase');
const { aiProvider, AIProviderError } = require('../services/ai/aiProvider');
const aiToolService = require('../services/ai/aiToolService');
const chatOrchestrator = require('../services/ai/chatOrchestrator');
const dbService = require('../utils/dbService');

let adminUser;

test.before(async () => {
  await seedDatabase();
  const users = await dbService.findAll('users');
  adminUser = users.find((u) => u.email === 'arjun.rao@nexoratech.in');
});

test.after(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('Gemini provider priority, schema sanitization, and error redaction', () => {
  const prevKey = process.env.GEMINI_API_KEY;
  const prevProv = process.env.AI_PROVIDER;
  try {
    process.env.GEMINI_API_KEY = 'fake-secret-key-for-unit-test';
    process.env.AI_PROVIDER = 'auto';
    const cfg = aiProvider.getConfig();
    assert.equal(cfg.activeProvider, 'gemini');
    assert.equal(cfg.activeModel, process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite');

    // Error redaction & classification
    const err429 = aiProvider.formatHttpError('Gemini', 429, 'RESOURCE_EXHAUSTED quota exceeded fake-secret-key-for-unit-test');
    assert.equal(err429.code, 'QUOTA_EXHAUSTED');
    assert.equal(err429.statusCode, 429);
    assert.ok(!err429.message.includes('fake-secret-key-for-unit-test'));

    const err401 = aiProvider.formatHttpError('Gemini', 400, 'API_KEY_INVALID');
    assert.equal(err401.code, 'INVALID_API_KEY');

    // Schema sanitization
    const sanitized = aiProvider.sanitizeGeminiSchema({
      type: 'object',
      additionalProperties: false,
      $schema: 'http://json-schema.org/draft-07/schema#',
      properties: {
        title: { type: 'string', default: 'Untitled' }
      }
    });
    assert.equal(sanitized.additionalProperties, undefined);
    assert.equal(sanitized.$schema, undefined);
    assert.equal(sanitized.properties.title.default, undefined);
  } finally {
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
    if (prevProv === undefined) delete process.env.AI_PROVIDER;
    else process.env.AI_PROVIDER = prevProv;
  }
});

test('Quota exhaustion never silently falls back or fakes operation completion', async () => {
  const origGenerate = aiProvider.generate.bind(aiProvider);
  const origGetConfig = aiProvider.getConfig.bind(aiProvider);
  const prevKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'test-quota-key';

  aiProvider.getConfig = () => ({
    ...origGetConfig(),
    requestedProvider: 'auto',
    activeProvider: 'gemini',
    activeModel: 'gemini-3.5-flash-lite',
    externalLLMConfigured: true
  });
  aiProvider.generate = async () => {
    throw new AIProviderError('Gemini quota exceeded (429). No operation was executed.', {
      provider: 'gemini',
      statusCode: 429,
      code: 'QUOTA_EXHAUSTED',
      retryable: true
    });
  };

  try {
    await assert.rejects(
      () =>
        chatOrchestrator.processChat(
          { message: 'Give me an executive synthesis of how our engineering velocity relates to open blockers.' },
          adminUser
        ),
      (err) => err.code === 'QUOTA_EXHAUSTED' && err.statusCode === 429
    );
  } finally {
    aiProvider.generate = origGenerate;
    aiProvider.getConfig = origGetConfig;
    if (prevKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevKey;
  }
});

test('Live Gemini API: structured JSON output and CentralOps tool calling', async (t) => {
  if (!(process.env.GEMINI_API_KEY || '').trim()) {
    t.skip('GEMINI_API_KEY not configured');
    return;
  }

  try {
    // 1. Structured JSON call
    const jsonRes = await aiProvider.generate({
      systemPrompt: 'Return valid JSON: { "status": "ok", "provider": "gemini" }',
      messages: [{ role: 'user', content: 'Respond with the JSON object.' }],
      temperature: 0.1,
      maxTokens: 100,
      responseFormat: 'json'
    });
    assert.equal(jsonRes.provider, 'gemini');
    const parsed = JSON.parse(jsonRes.text);
    assert.equal(parsed.status, 'ok');

    // 2. Function / Tool Calling with real CentralOps tools
    const tools = aiToolService.getLLMToolSchemas(adminUser).slice(0, 8);
    const toolRes = await aiProvider.generate({
      systemPrompt: 'You are CentralOps AI. Call search_tasks when asked to inspect tasks.',
      messages: [{ role: 'user', content: 'Search for all overdue tasks in the workspace.' }],
      tools,
      temperature: 0.1,
      maxTokens: 300
    });
    assert.equal(toolRes.provider, 'gemini');
    assert.ok(toolRes.text || (Array.isArray(toolRes.toolCalls) && toolRes.toolCalls.length > 0));
  } catch (err) {
    if (err?.code === 'NETWORK_ERROR') {
      t.skip('Outbound network unavailable in sandboxed test environment');
      return;
    }
    throw err;
  }
});
