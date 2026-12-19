const { similarityScore } = require('./nlNormalizer');

const TECHNICAL_PHRASE_MAP = [
  [/\bcentral\s*ops\b/gi, 'CentralOps'],
  [/\bgoogle\s+calender\b/gi, 'Google Calendar'],
  [/\bgoogle\s+calendar\b/gi, 'Google Calendar'],
  [/\bgoogle\s+meet\b/gi, 'Google Meet'],
  [/\ba\s*p\s*i\b/gi, 'API'],
  [/\bo\s*auth\b/gi, 'OAuth'],
  [/\bj\s*w\s*t\b/gi, 'JWT'],
  [/\br\s*b\s*a\s*c\b/gi, 'RBAC'],
  [/\bs\s*l\s*a\b/gi, 'SLA'],
  [/\bu\s*i\b/gi, 'UI'],
  [/\bq\s*a\b/gi, 'QA'],
  [/\bh\s*r\b/gi, 'HR'],
  [/\bi\s*t\b(?=\s+(?:team|department|guys|manager|lead))/gi, 'IT'],
  [/\bhigh\s+priority\b/gi, 'high-priority'],
  [/\bcritical\s+priority\b/gi, 'critical-priority'],
  [/\blow\s+priority\b/gi, 'low-priority']
];

const SPOKEN_NUMBER_WORDS = new Map([
  ['zero', '0'], ['one', '1'], ['two', '2'], ['three', '3'], ['four', '4'], ['five', '5'],
  ['six', '6'], ['seven', '7'], ['eight', '8'], ['nine', '9'], ['ten', '10'],
  ['eleven', '11'], ['twelve', '12'], ['thirteen', '13'], ['fourteen', '14'], ['fifteen', '15'],
  ['twenty', '20'], ['thirty', '30'], ['forty', '40'], ['forty-five', '45'], ['sixty', '60']
]);

function buildDomainVocabulary(data = {}) {
  const employees = (data.employees || [])
    .filter((e) => e && e.name)
    .map((e) => ({
      name: String(e.name).trim(),
      firstName: String(e.name).trim().split(/\s+/)[0],
      department: e.department ? String(e.department).trim() : null,
      position: e.position ? String(e.position).trim() : null
    }));

  const departments = Array.from(
    new Set([
      ...(data.departments || []).map((d) => d?.name).filter(Boolean),
      ...employees.map((e) => e.department).filter(Boolean)
    ])
  );

  const teams = Array.from(new Set((data.teams || []).map((t) => t?.name).filter(Boolean)));
  const projects = Array.from(new Set((data.projects || []).map((p) => p?.name).filter(Boolean)));
  const tasks = Array.from(new Set((data.tasks || []).slice(0, 30).map((t) => t?.title).filter(Boolean)));
  const meetings = Array.from(new Set((data.meetings || []).slice(0, 20).map((m) => m?.title).filter(Boolean)));

  const technicalTerms = [
    'CentralOps', 'Google Calendar', 'Google Meet', 'OAuth', 'API integration',
    'authentication module', 'payment gateway', 'database migration', 'Redis',
    'PostgreSQL', 'JWT', 'RBAC', 'SLA', 'Frontend', 'Backend', 'DevOps', 'QA'
  ];

  const allKeywords = Array.from(
    new Set([
      ...employees.map((e) => e.name),
      ...employees.map((e) => e.firstName),
      ...departments,
      ...teams,
      ...projects,
      ...technicalTerms
    ].filter((k) => k && k.length >= 2))
  );

  return {
    employees,
    departments,
    teams,
    projects,
    tasks,
    meetings,
    technicalTerms,
    allKeywords
  };
}

function normalizeTranscript(rawTranscript, vocabulary = {}) {
  const raw = String(rawTranscript || '').trim();
  if (!raw) {
    return {
      rawTranscript: '',
      normalizedTranscript: '',
      domainTermsMatched: [],
      uncertainEntities: []
    };
  }

  let text = raw.replace(/\s+/g, ' ').trim();

  // 1. Remove hesitation fillers ("uh", "um", "erm")
  text = text.replace(/\b(?:uh+|um+|erm+|hmm+)\b[,.]?\s*/gi, '');

  // 2. Collapse immediate duplicate stutter words ("the the", "to to", "rahul rahul")
  text = text.replace(/\b([a-zA-Z]{2,})\s+\1\b/gi, '$1');

  // 3. Normalize spoken numbers before time/task units ("fifteen minutes" -> "15 minutes", "three tasks" -> "3 tasks")
  text = text.replace(
    /\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|twenty|thirty|forty|forty-five|sixty)\b(?=\s+(?:minutes?|mins?|hours?|hrs?|days?|tasks?|meetings?|percent|%))/gi,
    (m) => SPOKEN_NUMBER_WORDS.get(m.toLowerCase()) || m
  );

  // 4. Normalize CentralOps & technical vocabulary
  const domainTermsMatched = [];
  for (const [pattern, replacement] of TECHNICAL_PHRASE_MAP) {
    if (pattern.test(text)) {
      text = text.replace(pattern, replacement);
      if (!domainTermsMatched.includes(replacement)) {
        domainTermsMatched.push(replacement);
      }
    }
  }

  // 5. Domain-aware employee & department casing/disambiguation (never silently swap similar names)
  const uncertainEntities = [];
  const employees = vocabulary.employees || [];
  if (employees.length > 0) {
    const nameSlotRegex = /\b(for|to|call|summon|assign|give|ask|tell|with)\s+([A-Za-z][A-Za-z.'-]{2,24})\b/gi;
    const stopTokens = new Set([
      'the', 'this', 'that', 'all', 'entire', 'my', 'our', 'her', 'him', 'them',
      'task', 'meeting', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday',
      'saturday', 'sunday', 'tomorrow', 'today', 'high', 'critical', 'medium', 'low',
      'complete', 'finish', 'review', 'prepare', 'resolve', 'fix', 'conference', 'office'
    ]);

    text = text.replace(nameSlotRegex, (fullMatch, verb, token) => {
      if (stopTokens.has(token.toLowerCase())) return fullMatch;

      // Exact first-name or full-name match
      const exactFirst = employees.filter(
        (e) => e.firstName.toLowerCase() === token.toLowerCase()
      );
      if (exactFirst.length >= 1) {
        const canonical = exactFirst[0].firstName;
        if (!domainTermsMatched.includes(canonical)) domainTermsMatched.push(canonical);
        return `${verb} ${canonical}`;
      }

      // Fuzzy phonetic/STT typo check (deduplicated by firstName so duplicate first names don't mask a second candidate)
      const byFirst = new Map();
      for (const e of employees) {
        const key = e.firstName.toLowerCase();
        const score = similarityScore(token, e.firstName);
        if (score >= 0.68 && (!byFirst.has(key) || score > byFirst.get(key).score)) {
          byFirst.set(key, { emp: e, score });
        }
      }
      const scored = Array.from(byFirst.values()).sort((a, b) => b.score - a.score);

      if (scored.length === 0) return fullMatch;

      const top = scored[0];
      const runnerUp = scored[1];
      // Ambiguous if two distinct names are both close (e.g. Rahul vs Rohan)
      const isAmbiguous =
        runnerUp &&
        runnerUp.emp.firstName.toLowerCase() !== top.emp.firstName.toLowerCase() &&
        top.score - runnerUp.score < 0.14;

      if (isAmbiguous) {
        uncertainEntities.push({
          token,
          candidates: scored.slice(0, 3).map((s) => s.emp.name),
          reason: `Uncertain name "${token}" closely matches multiple employees.`
        });
        return fullMatch;
      }

      if (top.score >= 0.78) {
        const canonical = top.emp.firstName;
        if (!domainTermsMatched.includes(canonical)) domainTermsMatched.push(canonical);
        return `${verb} ${canonical}`;
      }

      return fullMatch;
    });
  }

  // 6. Capitalize first character & clean punctuation
  text = text.replace(/\s+/g, ' ').trim();
  if (text.length > 0) {
    text = text.charAt(0).toUpperCase() + text.slice(1);
    if (!/[.?!]$/.test(text)) {
      const isQuestion = /^(who|what|which|when|where|why|how|has|have|is|are|can|could|would|do|does|did)\b/i.test(text);
      text += isQuestion ? '?' : '.';
    }
  }

  return {
    rawTranscript: raw,
    normalizedTranscript: text,
    domainTermsMatched,
    uncertainEntities
  };
}

module.exports = {
  buildDomainVocabulary,
  normalizeTranscript
};
