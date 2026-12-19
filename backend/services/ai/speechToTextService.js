const { buildDomainVocabulary, normalizeTranscript } = require('./transcriptNormalizer');
const scopedContextService = require('./scopedContextService');

const MAX_AUDIO_BYTES = 10 * 1024 * 1024;
const DEFAULT_STT_TIMEOUT_MS = Number(process.env.STT_TIMEOUT_MS) || 20000;
const TRANSIENT_STATUSES = new Set([429, 502, 503, 504]);

function resolveActiveProvider() {
  const configured = String(process.env.STT_PROVIDER || 'auto').trim().toLowerCase();
  if (configured !== 'auto') return configured;

  if (process.env.DEEPGRAM_API_KEY) return 'deepgram';
  if (process.env.OPENAI_API_KEY) return 'whisper';
  if (process.env.GEMINI_API_KEY) return 'gemini';
  return 'browser-fallback';
}

function getPublicConfig() {
  const activeProvider = resolveActiveProvider();
  return {
    activeProvider,
    backendSttEnabled: activeProvider !== 'browser-fallback',
    defaultLanguage: process.env.STT_LANGUAGE || 'en-IN',
    multilingualSupported: true,
    supportedLanguages: ['en-IN', 'en-US', 'kn-IN', 'hi-IN', 'multi'],
    maxAudioBytes: MAX_AUDIO_BYTES
  };
}

function stripDataUrlPrefix(base64) {
  const raw = String(base64 || '').trim();
  const idx = raw.indexOf(',');
  return raw.startsWith('data:') && idx !== -1 ? raw.slice(idx + 1) : raw;
}

async function fetchWithRetry(fetchFn, url, options, { timeoutMs = DEFAULT_STT_TIMEOUT_MS, retries = 1 } = {}) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetchFn(url, { ...options, signal: controller.signal });
      clearTimeout(timer);
      if (res.ok) return res;

      const bodyText = await res.text().catch(() => '');
      const err = new Error(`STT provider HTTP ${res.status}: ${bodyText.slice(0, 240)}`);
      err.statusCode = res.status;
      if (!TRANSIENT_STATUSES.has(res.status) || attempt === retries) {
        throw err;
      }
      lastError = err;
    } catch (err) {
      clearTimeout(timer);
      lastError = err;
      if (err.name === 'AbortError') {
        const timeoutErr = new Error(`Speech-to-text request timed out after ${timeoutMs}ms.`);
        timeoutErr.statusCode = 504;
        lastError = timeoutErr;
      }
      if (attempt === retries) throw lastError;
    }
    await new Promise((r) => setTimeout(r, 250 * (attempt + 1)));
  }
  throw lastError;
}

class SpeechToTextService {
  constructor({ fetchFn = null } = {}) {
    this.fetchFn = fetchFn || ((...args) => fetch(...args));
  }

  getConfig() {
    return getPublicConfig();
  }

  async transcribeWithDeepgram(audioBuffer, mimeType, { language, vocabulary }) {
    const apiKey = process.env.DEEPGRAM_API_KEY;
    if (!apiKey) throw new Error('DEEPGRAM_API_KEY is not configured.');

    const model = process.env.DEEPGRAM_MODEL || 'nova-2';
    const params = new URLSearchParams({
      model,
      smart_format: 'true',
      punctuate: 'true',
      diarize: 'false'
    });
    if (language === 'multi') {
      params.set('detect_language', 'true');
    } else {
      params.set('language', language || 'en-IN');
    }
    for (const kw of (vocabulary.allKeywords || []).slice(0, 35)) {
      params.append('keywords', `${kw}:2`);
    }

    const res = await fetchWithRetry(
      this.fetchFn,
      `https://api.deepgram.com/v1/listen?${params.toString()}`,
      {
        method: 'POST',
        headers: {
          Authorization: `Token ${apiKey}`,
          'Content-Type': mimeType || 'audio/webm'
        },
        body: audioBuffer
      }
    );

    const json = await res.json();
    const alt = json?.results?.channels?.[0]?.alternatives?.[0];
    return {
      rawTranscript: String(alt?.transcript || '').trim(),
      confidence: typeof alt?.confidence === 'number' ? alt.confidence : null,
      detectedLanguage: json?.results?.channels?.[0]?.detected_language || language || 'en-IN'
    };
  }

  async transcribeWithWhisper(audioBuffer, mimeType, { language, vocabulary }) {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) throw new Error('OPENAI_API_KEY is not configured.');

    const baseUrl = String(process.env.OPENAI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
    const ext = (mimeType || 'audio/webm').includes('wav')
      ? 'wav'
      : (mimeType || '').includes('mp4')
      ? 'mp4'
      : (mimeType || '').includes('ogg')
      ? 'ogg'
      : 'webm';

    const form = new FormData();
    form.append('file', new Blob([audioBuffer], { type: mimeType || 'audio/webm' }), `voice.${ext}`);
    form.append('model', process.env.WHISPER_MODEL || 'whisper-1');
    if (language && language !== 'multi') {
      form.append('language', language.split('-')[0]);
    }
    const vocabHint = (vocabulary.allKeywords || []).slice(0, 30).join(', ');
    if (vocabHint) {
      form.append('prompt', `CentralOps enterprise voice command. Vocabulary: ${vocabHint}.`);
    }

    const res = await fetchWithRetry(this.fetchFn, `${baseUrl}/audio/transcriptions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}` },
      body: form
    });

    const json = await res.json();
    return {
      rawTranscript: String(json?.text || '').trim(),
      confidence: null,
      detectedLanguage: json?.language || language || 'en'
    };
  }

  async transcribeWithGemini(audioBase64, mimeType, { language, vocabulary }) {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) throw new Error('GEMINI_API_KEY is not configured.');

    const model = process.env.GEMINI_STT_MODEL || process.env.GEMINI_MODEL || 'gemini-2.5-flash';
    const vocabHint = (vocabulary.allKeywords || []).slice(0, 40).join(', ');
    const promptText =
      `Transcribe the spoken audio accurately. Primary language: ${language || 'en-IN'} (Indian English, Kannada, Hindi, or English code-switching supported). ` +
      `Domain vocabulary (preserve exact spelling when spoken, never invent names): ${vocabHint}. ` +
      `Output ONLY the verbatim spoken transcript as plain text with punctuation. Do not answer or execute the command.`;

    const res = await fetchWithRetry(
      this.fetchFn,
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [
            {
              role: 'user',
              parts: [
                { text: promptText },
                { inlineData: { mimeType: mimeType || 'audio/webm', data: audioBase64 } }
              ]
            }
          ],
          generationConfig: { temperature: 0.0, maxOutputTokens: 512 }
        })
      }
    );

    const json = await res.json();
    const text = json?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join(' ').trim() || '';
    return {
      rawTranscript: text,
      confidence: null,
      detectedLanguage: language || 'en-IN'
    };
  }

  async transcribeAudio({ audioBase64 = '', mimeType = 'audio/webm', language = 'en-IN', browserTranscript = '' }, user) {
    const startedAt = Date.now();
    const cleanBase64 = stripDataUrlPrefix(audioBase64);
    const cleanBrowser = String(browserTranscript || '').trim();

    if (!cleanBase64 && !cleanBrowser) {
      const err = new Error('No audio or speech transcript was captured. Please speak clearly and try again.');
      err.statusCode = 400;
      throw err;
    }

    let audioBuffer = null;
    if (cleanBase64) {
      audioBuffer = Buffer.from(cleanBase64, 'base64');
      if (audioBuffer.length === 0 && !cleanBrowser) {
        const err = new Error('Captured audio was empty. Check your microphone and try again.');
        err.statusCode = 400;
        throw err;
      }
      if (audioBuffer.length > MAX_AUDIO_BYTES) {
        const err = new Error('Audio recording exceeds the 10MB limit. Please keep voice commands concise.');
        err.statusCode = 413;
        throw err;
      }
    }

    const scopedData = user ? await scopedContextService.loadScopedWorkspaceData(user) : {};
    const vocabulary = buildDomainVocabulary(scopedData);
    const provider = resolveActiveProvider();

    let rawTranscript = cleanBrowser;
    let confidence = null;
    let detectedLanguage = language || 'en-IN';
    let usedProvider = 'browser-fallback';
    let fallbackUsed = false;
    let providerWarning = null;

    if (audioBuffer && audioBuffer.length > 0 && provider !== 'browser-fallback') {
      try {
        let sttRes;
        if (provider === 'deepgram') {
          sttRes = await this.transcribeWithDeepgram(audioBuffer, mimeType, { language, vocabulary });
        } else if (provider === 'whisper') {
          sttRes = await this.transcribeWithWhisper(audioBuffer, mimeType, { language, vocabulary });
        } else if (provider === 'gemini') {
          sttRes = await this.transcribeWithGemini(cleanBase64, mimeType, { language, vocabulary });
        }

        if (sttRes?.rawTranscript) {
          rawTranscript = sttRes.rawTranscript;
          confidence = sttRes.confidence;
          detectedLanguage = sttRes.detectedLanguage || detectedLanguage;
          usedProvider = provider;
        } else if (cleanBrowser) {
          fallbackUsed = true;
          providerWarning = `Primary STT (${provider}) returned empty transcript; used browser live transcript.`;
        }
      } catch (err) {
        if (cleanBrowser) {
          fallbackUsed = true;
          providerWarning = `Primary STT (${provider}) unavailable (${err.message}); used browser live transcript.`;
        } else {
          const outErr = new Error(`Speech-to-text failed (${provider}): ${err.message}`);
          outErr.statusCode = err.statusCode || 502;
          throw outErr;
        }
      }
    }

    const normalized = normalizeTranscript(rawTranscript, vocabulary);
    return {
      rawTranscript: normalized.rawTranscript,
      normalizedTranscript: normalized.normalizedTranscript,
      provider: usedProvider,
      fallbackUsed,
      providerWarning,
      language: detectedLanguage,
      confidence,
      latencyMs: Date.now() - startedAt,
      domainTermsMatched: normalized.domainTermsMatched,
      uncertainEntities: normalized.uncertainEntities
    };
  }
}

const speechToTextService = new SpeechToTextService();

module.exports = {
  SpeechToTextService,
  speechToTextService,
  MAX_AUDIO_BYTES
};
