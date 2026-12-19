/**
 * Language Normalization & Fuzzy String Matching Utility
 * Handles human typos, abbreviations, casual shorthand, and edit-distance matching
 * without altering quoted user-provided literals.
 */

const TYPO_MAP = new Map([
  ['schedul', 'schedule'],
  ['shedule', 'schedule'],
  ['scedule', 'schedule'],
  ['schdule', 'schedule'],
  ['tommorow', 'tomorrow'],
  ['tomorow', 'tomorrow'],
  ['tomorrw', 'tomorrow'],
  ['tmrw', 'tomorrow'],
  ['2moro', 'tomorrow'],
  ['2mrw', 'tomorrow'],
  ['mondy', 'monday'],
  ['moday', 'monday'],
  ['tuseday', 'tuesday'],
  ['teusday', 'tuesday'],
  ['wensday', 'wednesday'],
  ['wednsday', 'wednesday'],
  ['thrusday', 'thursday'],
  ['thursdy', 'thursday'],
  ['fridya', 'friday'],
  ['fiday', 'friday'],
  ['meetng', 'meeting'],
  ['meting', 'meeting'],
  ['meating', 'meeting'],
  ['assing', 'assign'],
  ['asigne', 'assign'],
  ['asign', 'assign'],
  ['remnd', 'remind'],
  ['remid', 'remind'],
  ['remidner', 'reminder'],
  ['sumon', 'summon'],
  ['anounce', 'announce'],
  ['announcment', 'announcement'],
  ['anouncement', 'announcement'],
  ['deploymnt', 'deployment'],
  ['deploment', 'deployment'],
  ['databse', 'database'],
  ['datbase', 'database'],
  ['authentcation', 'authentication'],
  ['nxt', 'next'],
  ['wk', 'week'],
  ['pls', 'please'],
  ['plz', 'please'],
  ['immediatly', 'immediately'],
  ['imediately', 'immediately'],
  ['asap', 'immediately'],
  ['min', 'minutes'],
  ['mins', 'minutes'],
  ['hr', 'hour'],
  ['hrs', 'hours']
]);

function normalizeUserText(input) {
  const raw = String(input || '').trim();
  if (!raw) return '';

  // Preserve quoted substrings verbatim
  const quotes = [];
  const masked = raw.replace(/(["'])(?:(?=(\\?))\2.)*?\1/g, (match) => {
    const token = `__Q${quotes.length}__`;
    quotes.push(match);
    return token;
  });

  // Token-level typo correction
  let normalized = masked.replace(/\b[a-z0-9']+\b/gi, (word) => {
    const lower = word.toLowerCase();
    if (TYPO_MAP.has(lower)) {
      const rep = TYPO_MAP.get(lower);
      // Preserve initial capitalization if present
      if (word[0] && word[0] === word[0].toUpperCase() && word[0] !== word[0].toLowerCase()) {
        return rep.charAt(0).toUpperCase() + rep.slice(1);
      }
      return rep;
    }
    return word;
  });

  // Casual multi-word normalizations
  normalized = normalized
    .replace(/\bdev\s+team\b/gi, 'development team')
    .replace(/\bit\s+guys\b/gi, 'IT department')
    .replace(/\beng\s+team\b/gi, 'Engineering team')
    .replace(/\bsometime\s+next\s+week\b/gi, 'sometime next week')
    .replace(/\s+/g, ' ')
    .trim();

  // Restore quoted strings
  quotes.forEach((q, idx) => {
    normalized = normalized.replace(`__Q${idx}__`, q);
  });

  return normalized;
}

function levenshteinDistance(a, b) {
  const s = String(a || '').toLowerCase();
  const t = String(b || '').toLowerCase();
  if (s === t) return 0;
  if (!s.length) return t.length;
  if (!t.length) return s.length;

  const prev = Array.from({ length: t.length + 1 }, (_, i) => i);
  const curr = new Array(t.length + 1);

  for (let i = 1; i <= s.length; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= t.length; j += 1) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= t.length; j += 1) {
      prev[j] = curr[j];
    }
  }
  return prev[t.length];
}

function similarityScore(a, b) {
  const s = String(a || '').toLowerCase().trim();
  const t = String(b || '').toLowerCase().trim();
  if (!s || !t) return 0;
  if (s === t) return 1;
  const maxLen = Math.max(s.length, t.length);
  const dist = levenshteinDistance(s, t);
  return Math.max(0, 1 - dist / maxLen);
}

module.exports = {
  normalizeUserText,
  levenshteinDistance,
  similarityScore
};
