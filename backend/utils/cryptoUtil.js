const crypto = require('crypto');

const ALGORITHM = 'aes-256-gcm';
const KEY_LENGTH_BYTES = 32;
const IV_LENGTH_BYTES = 12;

const PLACEHOLDER_KEY_PATTERNS = [
  'replace-with',
  'your-encryption-key',
  'changeme',
  'example',
  'placeholder',
  '0000000000000000'
];

function createCryptoError(message, code = 'OAUTH_ENCRYPTION_ERROR', statusCode = 503) {
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  err.expose = true;
  return err;
}

function getConfiguredRawKey() {
  const raw = process.env.GOOGLE_TOKEN_ENCRYPTION_KEY || process.env.OAUTH_ENCRYPTION_KEY || '';
  return String(raw).trim();
}

function parseEncryptionKey(rawKey) {
  const value = String(rawKey || '').trim();
  if (!value) {
    throw createCryptoError(
      'Google OAuth token encryption key is missing. Configure a 32-byte GOOGLE_TOKEN_ENCRYPTION_KEY.',
      'OAUTH_ENCRYPTION_KEY_MISSING',
      503
    );
  }

  const lower = value.toLowerCase();
  if (PLACEHOLDER_KEY_PATTERNS.some((p) => lower.includes(p))) {
    throw createCryptoError(
      'GOOGLE_TOKEN_ENCRYPTION_KEY uses an insecure placeholder value. Provide a random 32-byte key.',
      'OAUTH_ENCRYPTION_KEY_INVALID',
      503
    );
  }

  // Accept 64-char hex or base64 encoding of 32 bytes
  if (/^[0-9a-fA-F]{64}$/.test(value)) {
    return Buffer.from(value, 'hex');
  }

  if (/^[A-Za-z0-9+/=_-]+$/.test(value)) {
    const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
    const buf = Buffer.from(normalized, 'base64');
    if (buf.length === KEY_LENGTH_BYTES) {
      return buf;
    }
  }

  throw createCryptoError(
    'GOOGLE_TOKEN_ENCRYPTION_KEY is invalid. Expected 64 hex characters or base64-encoded 32 bytes.',
    'OAUTH_ENCRYPTION_KEY_INVALID',
    503
  );
}

function encryptJson(payload, keyOverride = null) {
  const key = keyOverride !== null ? parseEncryptionKey(keyOverride) : parseEncryptionKey(getConfiguredRawKey());
  const iv = crypto.randomBytes(IV_LENGTH_BYTES);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const plaintext = Buffer.from(JSON.stringify(payload), 'utf8');
  const encrypted = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return {
    v: 1,
    alg: ALGORITHM,
    iv: iv.toString('base64'),
    authTag: authTag.toString('base64'),
    ciphertext: encrypted.toString('base64')
  };
}

function decryptJson(envelope, keyOverride = null) {
  if (!envelope || typeof envelope !== 'object' || !envelope.iv || !envelope.authTag || !envelope.ciphertext) {
    throw createCryptoError(
      'Encrypted OAuth token payload is malformed.',
      'OAUTH_TOKEN_DECRYPT_FAILED',
      500
    );
  }

  const key = keyOverride !== null ? parseEncryptionKey(keyOverride) : parseEncryptionKey(getConfiguredRawKey());
  try {
    const iv = Buffer.from(envelope.iv, 'base64');
    const authTag = Buffer.from(envelope.authTag, 'base64');
    const ciphertext = Buffer.from(envelope.ciphertext, 'base64');
    const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
    decipher.setAuthTag(authTag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return JSON.parse(decrypted.toString('utf8'));
  } catch (_err) {
    throw createCryptoError(
      'Unable to decrypt stored Google OAuth credentials with the active encryption key. Re-authorization or key recovery is required.',
      'OAUTH_TOKEN_DECRYPT_FAILED',
      503
    );
  }
}

const SENSITIVE_KEY_RE = /(password|secret|token|authorization|apikey|api_key|ciphertext|privatekey)/i;

function redactSensitive(value, depth = 0) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return value.replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1[REDACTED]');
  }
  if (typeof value !== 'object' || depth > 4) return value;
  if (Array.isArray(value)) {
    return value.slice(0, 20).map((v) => redactSensitive(v, depth + 1));
  }
  const clean = {};
  for (const [k, v] of Object.entries(value)) {
    clean[k] = SENSITIVE_KEY_RE.test(k) ? '[REDACTED]' : redactSensitive(v, depth + 1);
  }
  return clean;
}

module.exports = {
  getConfiguredRawKey,
  parseEncryptionKey,
  encryptJson,
  decryptJson,
  redactSensitive
};
