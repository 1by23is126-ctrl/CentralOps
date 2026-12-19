const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'centralops-phase16-stt-'));
process.env.CENTRALOPS_DATA_DIR = tempDir;
process.env.DISABLE_AUTOMATION_SCHEDULER = 'true';
process.env.JWT_SECRET = 'test_jwt_secret_phase16_enterprise_key_32chars';

const seedDatabase = require('../seedDatabase');
const app = require('../server');
delete process.env.AI_PROVIDER;
delete process.env.GEMINI_API_KEY;
delete process.env.OPENAI_API_KEY;
delete process.env.DEEPGRAM_API_KEY;

const dbService = require('../utils/dbService');
const { buildDomainVocabulary, normalizeTranscript } = require('../services/ai/transcriptNormalizer');
const { SpeechToTextService } = require('../services/ai/speechToTextService');
const { detectClauseTool } = require('../services/ai/operatorPlanner');

let server;
let baseUrl;
let adminToken;
let adminUser;

function computeWordErrorRate(reference, hypothesis) {
  const refWords = String(reference || '').toLowerCase().replace(/[^a-z0-9\s-]/g, '').trim().split(/\s+/).filter(Boolean);
  const hypWords = String(hypothesis || '').toLowerCase().replace(/[^a-z0-9\s-]/g, '').trim().split(/\s+/).filter(Boolean);
  if (refWords.length === 0) return 0;
  const dp = Array.from({ length: refWords.length + 1 }, () => Array(hypWords.length + 1).fill(0));
  for (let i = 0; i <= refWords.length; i += 1) dp[i][0] = i;
  for (let j = 0; j <= hypWords.length; j += 1) dp[0][j] = j;
  for (let i = 1; i <= refWords.length; i += 1) {
    for (let j = 1; j <= hypWords.length; j += 1) {
      const cost = refWords[i - 1] === hypWords[j - 1] ? 0 : 1;
      dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
    }
  }
  return dp[refWords.length][hypWords.length] / refWords.length;
}

test.before(async () => {
  await seedDatabase();
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;

  const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'arjun.rao@nexoratech.in', password: 'Nexora@123' })
  });
  const loginJson = await loginRes.json();
  adminToken = loginJson.data.accessToken || loginJson.data.token;
  adminUser = loginJson.data.user;
});

test.after(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(tempDir, { recursive: true, force: true });
});

test('1. Dynamic domain vocabulary, normalization, technical terms & similar-name uncertainty guard', async () => {
  const employees = await dbService.findAll('employees');
  const departments = await dbService.findAll('departments');
  const vocab = buildDomainVocabulary({
    employees: [
      ...employees,
      { name: 'Rahul Sharma', department: 'Engineering', position: 'Backend Engineer' },
      { name: 'Rahil Patel', department: 'Engineering', position: 'Frontend Engineer' },
      { name: 'Rohan Verma', department: 'Engineering', position: 'QA Engineer' }
    ],
    departments
  });

  assert.ok(vocab.allKeywords.includes('Rahul Sharma'));
  assert.ok(vocab.allKeywords.includes('Google Calendar'));

  // Fillers, stutter, spoken numbers, technical vocabulary
  const norm1 = normalizeTranscript(
    'uh central ops assign Ananyaa a high priority task to complete the the google calender a p i integration in fifteen minutes',
    vocab
  );
  assert.equal(norm1.rawTranscript.includes('google calender'), true, 'Raw transcript must be preserved');
  assert.match(norm1.normalizedTranscript, /^CentralOps assign Ananya a high-priority task to complete the Google Calendar API integration in 15 minutes\.$/);

  // Similar-sounding names ("Rahal" equidistant between Rahul and Rahil) must NOT be silently guessed
  const normAmbig = normalizeTranscript('summon Rahal from Engineering to my office', vocab);
  assert.equal(normAmbig.uncertainEntities.length, 1);
  assert.ok(normAmbig.uncertainEntities[0].candidates.some((c) => /Rahul/i.test(c)));
  assert.ok(normAmbig.uncertainEntities[0].candidates.some((c) => /Rahil/i.test(c)));
});

test('2. Pluggable STT providers (Deepgram en-IN, Whisper, Gemini), retries, empty audio & fallback', async () => {
  const fakeAudioBase64 = Buffer.from('FAKE_WEBM_OPUS_AUDIO_BYTES').toString('base64');

  // Deepgram provider with transient 503 retry -> success
  process.env.STT_PROVIDER = 'deepgram';
  process.env.DEEPGRAM_API_KEY = 'dg_test_key_never_exposed';
  let dgCalls = 0;
  const dgStt = new SpeechToTextService({
    fetchFn: async (url) => {
      dgCalls += 1;
      assert.ok(url.includes('language=en-IN'));
      assert.ok(url.includes('model=nova-2'));
      assert.ok(url.includes('keywords='));
      if (dgCalls === 1) {
        return { ok: false, status: 503, text: async () => 'temporary overload' };
      }
      return {
        ok: true,
        json: async () => ({
          results: {
            channels: [{ detected_language: 'en-IN', alternatives: [{ transcript: 'summon rohan from engineering to my office', confidence: 0.96 }] }]
          }
        })
      };
    }
  });

  const dgRes = await dgStt.transcribeAudio({ audioBase64: fakeAudioBase64, mimeType: 'audio/webm', language: 'en-IN' }, adminUser);
  assert.equal(dgCalls, 2);
  assert.equal(dgRes.provider, 'deepgram');
  assert.equal(dgRes.confidence, 0.96);
  assert.match(dgRes.normalizedTranscript, /Summon Rohan from engineering to my office\./i);

  // Security: getConfig must never expose API keys
  const cfgStr = JSON.stringify(dgStt.getConfig());
  assert.equal(cfgStr.includes('dg_test_key_never_exposed'), false);

  // Provider failure with browserTranscript fallback
  const failStt = new SpeechToTextService({
    fetchFn: async () => ({ ok: false, status: 500, text: async () => 'bad gateway' })
  });
  const fbRes = await failStt.transcribeAudio(
    { audioBase64: fakeAudioBase64, browserTranscript: 'show me all overdue tasks' },
    adminUser
  );
  assert.equal(fbRes.fallbackUsed, true);
  assert.equal(fbRes.provider, 'browser-fallback');
  assert.equal(fbRes.normalizedTranscript, 'Show me all overdue tasks.');

  // Empty audio rejection
  await assert.rejects(
    () => dgStt.transcribeAudio({ audioBase64: '', browserTranscript: '' }, adminUser),
    (err) => err.statusCode === 400
  );

  delete process.env.STT_PROVIDER;
  delete process.env.DEEPGRAM_API_KEY;
});

test('3. HTTP /api/ai/voice/config & /api/ai/transcribe, WER & command intent accuracy across 8 CentralOps commands', async () => {
  const cfgRes = await fetch(`${baseUrl}/api/ai/voice/config`, {
    headers: { Authorization: `Bearer ${adminToken}` }
  });
  assert.equal(cfgRes.status, 200);
  const cfgJson = await cfgRes.json();
  assert.equal(cfgJson.data.voice.defaultLanguage, 'en-IN');

  const samples = [
    {
      spoken: 'uh assign Ananya a high priority task to complete the authentication module by monday',
      expectedRef: 'assign Ananya a high-priority task to complete the authentication module by monday',
      expectedTool: 'create_task'
    },
    {
      spoken: 'summon Rohan from Engineering to my office',
      expectedRef: 'summon Rohan from Engineering to my office',
      expectedTool: 'summon_employee'
    },
    {
      spoken: 'schedule a meeting with the development team tomorrow',
      expectedRef: 'schedule a meeting with the development team tomorrow',
      expectedTool: 'schedule_meeting'
    },
    {
      spoken: 'show me all overdue tasks',
      expectedRef: 'show me all overdue tasks',
      expectedTool: null // handled by grounded query engine
    },
    {
      spoken: 'move the deadline to wednesday',
      expectedRef: 'move the deadline to wednesday',
      expectedTool: 'update_task'
    },
    {
      spoken: 'cancel the meeting we just created',
      expectedRef: 'cancel the meeting we just created',
      expectedTool: 'cancel_meeting'
    },
    {
      spoken: 'notify the entire development team',
      expectedRef: 'notify the entire development team',
      expectedTool: 'notify_users'
    },
    {
      spoken: 'what tasks are assigned to Ananya',
      expectedRef: 'what tasks are assigned to Ananya',
      expectedTool: 'search_tasks'
    }
  ];

  let totalWer = 0;
  let totalLatency = 0;
  for (const s of samples) {
    const trRes = await fetch(`${baseUrl}/api/ai/transcribe`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${adminToken}`
      },
      body: JSON.stringify({ browserTranscript: s.spoken, language: 'en-IN' })
    });
    assert.equal(trRes.status, 200);
    const trJson = await trRes.json();
    const norm = trJson.data.normalizedTranscript;
    totalLatency += trJson.data.latencyMs;
    totalWer += computeWordErrorRate(s.expectedRef, norm);

    if (s.expectedTool) {
      const tool = detectClauseTool(norm, { user: adminUser, data: { employees: await dbService.findAll('employees') } });
      assert.equal(tool, s.expectedTool, `Expected ${s.expectedTool} for "${norm}"`);
    }
  }

  const avgWer = totalWer / samples.length;
  const avgLatencyMs = totalLatency / samples.length;
  assert.ok(avgWer <= 0.1, `Expected low normalized WER <= 0.10, got ${avgWer.toFixed(3)}`);
  assert.ok(avgLatencyMs < 500, `Expected low normalization latency, got ${avgLatencyMs.toFixed(1)}ms`);
});
