const { normalizeUserText, similarityScore } = require('./nlNormalizer');

function getConfiguredTimeZone(explicitTz = null) {
  const candidate = explicitTz || process.env.DEFAULT_TIMEZONE || 'Asia/Kolkata';
  try {
    Intl.DateTimeFormat('en-US', { timeZone: candidate });
    return candidate;
  } catch (_) {
    return 'Asia/Kolkata';
  }
}

function getDatePartsInTimeZone(date = new Date(), timeZone = getConfiguredTimeZone()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).formatToParts(date);
  const map = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = Number(p.value);
  }
  return map;
}

function formatLocalDateISO(date, timeZone = getConfiguredTimeZone()) {
  const p = getDatePartsInTimeZone(date, timeZone);
  return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
}

const MONTH_MAP = {
  jan: 0, january: 0,
  feb: 1, february: 1,
  mar: 2, march: 2,
  apr: 3, april: 3,
  may: 4,
  jun: 5, june: 5,
  jul: 6, july: 6,
  aug: 7, august: 7,
  sep: 8, sept: 8, september: 8,
  oct: 9, october: 9,
  nov: 10, november: 10,
  dec: 11, december: 11
};

const NAVIGATION_ROUTES = [
  { path: '/dashboard', label: 'Operations Dashboard', roles: ['admin', 'manager', 'employee'], aliases: ['dashboard', 'home', 'overview page', 'main page', 'kpi dashboard'] },
  { path: '/ai-assistant', label: 'CentralOps AI Operator', roles: ['admin', 'manager', 'employee'], aliases: ['ai assistant', 'ai hub', 'ai page', 'copilot', 'ai workspace', 'operator page'] },
  { path: '/priority-queue', label: 'AI Priority Queue', roles: ['admin', 'manager', 'employee'], aliases: ['priority queue', 'priorities page', 'urgent queue', 'bottlenecks page'] },
  { path: '/analytics', label: 'Analytics & BI', roles: ['admin', 'manager', 'employee'], aliases: ['analytics', 'business intelligence', 'bi dashboard', 'metrics page', 'reports page'] },
  { path: '/employees', label: 'Employees Directory', roles: ['admin', 'manager'], aliases: ['employees', 'employee directory', 'staff directory', 'workforce', 'people directory'] },
  { path: '/tasks', label: 'Tasks Management', roles: ['admin', 'manager', 'employee'], aliases: ['tasks', 'task board', 'task list', 'assignments page', 'my tasks'] },
  { path: '/meetings', label: 'Meetings & Calendar', roles: ['admin', 'manager', 'employee'], aliases: ['meetings', 'calendar', 'schedule page', 'google meet', 'my meetings'] },
  { path: '/teams', label: 'Teams & Capacity', roles: ['admin', 'manager', 'employee'], aliases: ['teams', 'team page', 'my team', 'squads'] },
  { path: '/alerts', label: 'Alerts, Incidents & Announcements', roles: ['admin', 'manager', 'employee'], aliases: ['alerts', 'incidents', 'announcements', 'warnings', 'radar', 'predictive alerts'] },
  { path: '/compliance', label: 'Compliance & Policies', roles: ['admin', 'manager', 'employee'], aliases: ['compliance', 'policies', 'policy page', 'governance'] },
  { path: '/interviews', label: 'Interviews & Hiring', roles: ['admin', 'manager'], aliases: ['interviews', 'hiring', 'candidates', 'recruitment', 'interview pipeline'] },
  { path: '/audit-logs', label: 'Security Audit Logs', roles: ['admin'], aliases: ['audit logs', 'audit trail', 'security logs', 'activity logs'] },
  { path: '/profile', label: 'My Profile', roles: ['admin', 'manager', 'employee'], aliases: ['profile', 'my profile', 'account profile'] },
  { path: '/settings', label: 'Workspace Settings', roles: ['admin', 'manager', 'employee'], aliases: ['settings', 'preferences', 'configuration'] }
];

function resolveDateISO(text, { defaultOffsetDays = 3, timeZone = null } = {}) {
  const tz = getConfiguredTimeZone(timeZone);
  const raw = normalizeUserText(String(text || ''));
  const lower = raw.toLowerCase();
  const now = new Date();
  const nowParts = getDatePartsInTimeZone(now, tz);
  const baseDate = new Date(Date.UTC(nowParts.year, nowParts.month - 1, nowParts.day));

  const addDaysISO = (days) => {
    const d = new Date(baseDate.getTime() + days * 86400000);
    return d.toISOString().slice(0, 10);
  };

  const isoMatch = lower.match(/\b(\d{4}-\d{2}-\d{2})\b/);
  if (isoMatch) return { date: isoMatch[1], explicit: true, timeZone: tz };

  if (/\btoday\b|\btonight\b/.test(lower)) {
    return { date: addDaysISO(0), explicit: true, timeZone: tz };
  }
  if (/\bday\s+after\s+tomorrow\b/.test(lower)) {
    return { date: addDaysISO(2), explicit: true, timeZone: tz };
  }
  if (/\btomorrow\b/.test(lower)) {
    return { date: addDaysISO(1), explicit: true, timeZone: tz };
  }

  const inDays = lower.match(/\bin\s+(\d{1,2})\s+days?\b/);
  if (inDays) {
    return { date: addDaysISO(Number(inDays[1])), explicit: true, timeZone: tz };
  }

  if (/\bfirst\s+working\s+day\s+of\s+next\s+month\b/.test(lower)) {
    const firstNext = new Date(Date.UTC(nowParts.year, nowParts.month, 1));
    const dow = firstNext.getUTCDay();
    if (dow === 6) firstNext.setUTCDate(3);
    else if (dow === 0) firstNext.setUTCDate(2);
    return { date: firstNext.toISOString().slice(0, 10), explicit: true, timeZone: tz };
  }

  if (/\bend\s+of\s+(?:this\s+)?week\b|\beow\b/.test(lower)) {
    const curDow = baseDate.getUTCDay();
    const diff = curDow <= 5 ? 5 - curDow : 5 + (7 - curDow);
    return { date: addDaysISO(diff), explicit: true, timeZone: tz };
  }

  if (/\bsometime\s+next\s+week\b/.test(lower)) {
    const curDow = baseDate.getUTCDay();
    const daysToNextMon = ((1 - curDow + 7) % 7) || 7;
    return {
      date: addDaysISO(daysToNextMon),
      explicit: false,
      ambiguous: true,
      ambiguityReason: 'sometime next week',
      timeZone: tz
    };
  }

  const mdMatch = lower.match(
    /\b(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s*(\d{4}))?\b/
  );
  if (mdMatch) {
    const month = MONTH_MAP[mdMatch[1]];
    const day = Number(mdMatch[2]);
    const year = mdMatch[3] ? Number(mdMatch[3]) : nowParts.year;
    return { date: new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10), explicit: true, timeZone: tz };
  }

  const dmMatch = lower.match(
    /\b(\d{1,2})(?:st|nd|rd|th)?\s+(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)(?:,?\s*(\d{4}))?\b/
  );
  if (dmMatch) {
    const day = Number(dmMatch[1]);
    const month = MONTH_MAP[dmMatch[2]];
    const year = dmMatch[3] ? Number(dmMatch[3]) : nowParts.year;
    return { date: new Date(Date.UTC(year, month, day)).toISOString().slice(0, 10), explicit: true, timeZone: tz };
  }

  const weekdays = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  for (let i = 0; i < weekdays.length; i += 1) {
    if (new RegExp(`\\b${weekdays[i]}\\b`, 'i').test(lower)) {
      const currentDay = baseDate.getUTCDay();
      let diff = (i - currentDay + 7) % 7;
      if (diff === 0) diff = 7;
      const isLastOfMonth = new RegExp(`last\\s+${weekdays[i]}\\s+of\\s+every\\s+month`, 'i').test(lower);
      const isAlternate = new RegExp(`every\\s+alternate\\s+${weekdays[i]}`, 'i').test(lower);
      return {
        date: addDaysISO(diff),
        explicit: true,
        timeZone: tz,
        ...(isLastOfMonth ? { recurrencePattern: 'monthly_last_weekday' } : {}),
        ...(isAlternate ? { recurrencePattern: 'biweekly' } : {})
      };
    }
  }

  if (lower.includes('next week')) {
    return { date: addDaysISO(7), explicit: true, timeZone: tz };
  }

  if (defaultOffsetDays === null) {
    return { date: null, explicit: false, timeZone: tz };
  }

  return { date: addDaysISO(defaultOffsetDays), explicit: false, timeZone: tz };
}

function parseSingleClock(str) {
  const cleaned = String(str || '').trim().toLowerCase();
  if (cleaned === 'noon') return '12:00';
  if (cleaned === 'midnight') return '00:00';
  const m12 = cleaned.match(/^(\d{1,2})(?::([0-5]\d))?\s*(am|pm)$/i);
  if (m12) {
    let h = Number(m12[1]);
    const m = Number(m12[2] || '0');
    const mer = m12[3].toLowerCase();
    if (mer === 'pm' && h < 12) h += 12;
    if (mer === 'am' && h === 12) h = 0;
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }
  const m24 = cleaned.match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
  if (m24) {
    return `${String(Number(m24[1])).padStart(2, '0')}:${m24[2]}`;
  }
  return null;
}

function addMinutesToHHMM(hhmm, minutesToAdd = 60) {
  const [h, m] = hhmm.split(':').map(Number);
  const total = Math.min(23 * 60 + 59, h * 60 + m + minutesToAdd);
  const nh = Math.floor(total / 60);
  const nm = total % 60;
  return `${String(nh).padStart(2, '0')}:${String(nm).padStart(2, '0')}`;
}

function resolveTimeWindow(text, { defaultStart = '10:00', defaultDurationMin = 60, timeZone = null } = {}) {
  const tz = getConfiguredTimeZone(timeZone);
  const raw = normalizeUserText(String(text || ''));

  const rangeMatch = raw.match(
    /\b(?:from\s+)?(\d{1,2}(?::[0-5]\d)?\s*(?:am|pm)|(?:[01]?\d|2[0-3]):[0-5]\d)\s*(?:to|until|-|–)\s*(\d{1,2}(?::[0-5]\d)?\s*(?:am|pm)|(?:[01]?\d|2[0-3]):[0-5]\d)\b/i
  );
  if (rangeMatch) {
    const startTime = parseSingleClock(rangeMatch[1]);
    const endTime = parseSingleClock(rangeMatch[2]);
    if (startTime && endTime && endTime > startTime) {
      return { startTime, endTime, explicit: true };
    }
  }

  const durMinMatch = raw.match(/\b(?:for\s+)?(\d{1,3})\s*(?:min|mins|minutes?)\b/i);
  const durHrMatch = raw.match(/\b(?:for\s+)?(\d(?:\.\d)?)\s*(?:hr|hrs|hours?)\b/i);
  const halfHrMatch = /\bhalf\s+an\s+hour\b/i.test(raw);
  const durationExplicit = Boolean(durMinMatch || durHrMatch || halfHrMatch);
  const durationMin = durMinMatch
    ? Math.max(15, Math.min(480, Number(durMinMatch[1])))
    : durHrMatch
      ? Math.max(15, Math.min(480, Math.round(Number(durHrMatch[1]) * 60)))
      : halfHrMatch
        ? 30
        : defaultDurationMin;

  // Relative time: "in two hours", "in 30 minutes"
  const relHrMatch = raw.match(/\bin\s+(one|two|three|four|\d{1,2})\s+hours?\b/i);
  if (relHrMatch) {
    const wordMap = { one: 1, two: 2, three: 3, four: 4 };
    const hrs = wordMap[relHrMatch[1].toLowerCase()] || Number(relHrMatch[1]) || 1;
    const target = new Date(Date.now() + hrs * 3600000);
    const parts = getDatePartsInTimeZone(target, tz);
    const startTime = `${String(parts.hour % 24).padStart(2, '0')}:${String(parts.minute).padStart(2, '0')}`;
    return { startTime, endTime: addMinutesToHHMM(startTime, durationMin), explicit: true, durationMin, durationExplicit };
  }

  if (/\bat\s+noon\b/i.test(raw)) {
    return { startTime: '12:00', endTime: addMinutesToHHMM('12:00', durationMin), explicit: true, durationMin, durationExplicit };
  }

  const match24 = raw.match(/\b([01]?\d|2[0-3]):([0-5]\d)\b/);
  if (match24) {
    const startTime = `${String(Number(match24[1])).padStart(2, '0')}:${match24[2]}`;
    return {
      startTime,
      endTime: addMinutesToHHMM(startTime, durationMin),
      explicit: true,
      durationMin,
      durationExplicit
    };
  }

  const match12 = raw.match(/\b(1[0-2]|[1-9])(?::([0-5]\d))?\s*(am|pm)\b/i);
  if (match12) {
    const startTime = parseSingleClock(match12[0]);
    if (startTime) {
      return {
        startTime,
        endTime: addMinutesToHHMM(startTime, durationMin),
        explicit: true,
        durationMin,
        durationExplicit
      };
    }
  }

  // Natural time-of-day windows
  if (/\bafter\s+lunch\b/i.test(raw)) {
    return { startTime: '14:00', endTime: addMinutesToHHMM('14:00', durationMin), explicit: true, durationMin, durationExplicit };
  }
  if (/\bafternoon\b/i.test(raw)) {
    return { startTime: '15:00', endTime: addMinutesToHHMM('15:00', durationMin), explicit: true, durationMin, durationExplicit };
  }
  if (/\bmorning\b/i.test(raw)) {
    return { startTime: '09:30', endTime: addMinutesToHHMM('09:30', durationMin), explicit: true, durationMin, durationExplicit };
  }
  if (/\bevening\b/i.test(raw)) {
    return { startTime: '17:30', endTime: addMinutesToHHMM('17:30', durationMin), explicit: true, durationMin, durationExplicit };
  }

  return {
    startTime: defaultStart,
    endTime: addMinutesToHHMM(defaultStart, durationMin),
    explicit: false,
    durationMin,
    durationExplicit
  };
}

function resolveDepartment(text, data = {}) {
  const lower = String(text || '').toLowerCase();
  const names = new Set([
    ...(data.allDepartmentNames || []),
    ...(data.departments || []).map((d) => d.name),
    ...(data.employees || []).map((e) => e.department).filter(Boolean)
  ]);

  for (const name of names) {
    const nLower = String(name).toLowerCase();
    if (lower.includes(nLower)) return name;
    const short = nLower.split('&')[0].trim();
    if (short.length >= 4 && new RegExp(`\\b${short.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(lower)) {
      return name;
    }
  }
  if (/\bqa\b|\bquality\b/.test(lower)) {
    const found = [...names].find((n) => /quality assurance/i.test(n));
    if (found) return found;
  }
  if (/\bops\b|\bcustomer\s+success\b|\bsupport\b/.test(lower)) {
    const found = [...names].find((n) => /operations/i.test(n));
    if (found) return found;
  }
  if (/\bproduct\b|\bdesign\b/.test(lower)) {
    const found = [...names].find((n) => /product/i.test(n));
    if (found) return found;
  }
  if (/\bexec(?:utive)?\b|\bleadership\b/.test(lower)) {
    const found = [...names].find((n) => /executive/i.test(n));
    if (found) return found;
  }
  if (/\bhr\b|\bhuman\s+resources?\b/.test(lower)) {
    const found = [...names].find((n) => /human resources|\bhr\b/i.test(n));
    if (found) return found;
  }
  if (/\bit\b|\binformation\s+technology\b/.test(lower)) {
    const found = [...names].find((n) => /\bit\b|information technology|engineering/i.test(n));
    if (found) return found;
  }
  if (/\beng(?:ineering)?\b|\bdev(?:elopment)?\b/.test(lower)) {
    const found = [...names].find((n) => /engineering|development/i.test(n));
    if (found) return found;
  }
  return null;
}

function resolveProject(text, data = {}) {
  const lower = String(text || '').toLowerCase();
  for (const p of data.projects || []) {
    if (p.name && lower.includes(String(p.name).toLowerCase())) {
      return p.name;
    }
  }
  for (const t of data.tasks || []) {
    if (t.projectName && lower.includes(String(t.projectName).toLowerCase())) {
      return t.projectName;
    }
  }
  return null;
}

function resolveEmployee(text, employees = [], memoryContext = {}, data = {}) {
  const raw = normalizeUserText(String(text || '').replace(/['’]s\b/g, ''));
  const lower = raw.toLowerCase();

  const empIdMatch = raw.match(/\b(NX\d{3,})\b/i);
  if (empIdMatch) {
    const byEmpId = employees.find(
      (e) => String(e.employeeId || '').toUpperCase() === empIdMatch[1].toUpperCase()
    );
    if (byEmpId) return { employee: byEmpId, ambiguous: null, explicit: true };
  }

  const idMatch = raw.match(/\b(?:employee|user|staff)\s*#?\s*(\d+)\b/i);
  if (idMatch) {
    const byId = employees.find(
      (e) => String(e.id) === idMatch[1] || String(e.userId) === idMatch[1]
    );
    if (byId) return { employee: byId, ambiguous: null, explicit: true };
  }

  const emailMatch = lower.match(/\b[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}\b/);
  if (emailMatch) {
    const byEmail = employees.find((e) => String(e.email || '').toLowerCase() === emailMatch[0]);
    if (byEmail) return { employee: byEmail, ambiguous: null, explicit: true };
  }

  const byFullName = employees.find(
    (e) => e.name && lower.includes(String(e.name).toLowerCase())
  );
  if (byFullName) return { employee: byFullName, ambiguous: null, explicit: true };

  const partialMatches = employees.filter((e) => {
    const parts = String(e.name || '').toLowerCase().split(/\s+/).filter((p) => p.length >= 3);
    return parts.some((part) => new RegExp(`\\b${part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(lower));
  });
  if (partialMatches.length === 1) {
    return { employee: partialMatches[0], ambiguous: null, explicit: true };
  }
  if (partialMatches.length > 1) {
    return { employee: null, ambiguous: partialMatches, explicit: true };
  }

  // Fuzzy edit-distance match for typos in employee names (e.g. "Ananaya" -> "Ananya")
  const tokens = lower.split(/[^a-z]+/).filter((t) => t.length >= 4);
  const fuzzyMatches = [];
  for (const e of employees) {
    const parts = String(e.name || '').toLowerCase().split(/\s+/).filter((p) => p.length >= 4);
    const hit = parts.some((p) => tokens.some((tok) => similarityScore(tok, p) >= 0.78));
    if (hit) fuzzyMatches.push(e);
  }
  if (fuzzyMatches.length === 1) {
    return { employee: fuzzyMatches[0], ambiguous: null, explicit: true };
  }
  if (fuzzyMatches.length > 1) {
    return { employee: null, ambiguous: fuzzyMatches, explicit: true };
  }

  // Organizational role / task-ownership resolution ("person handling the database", "the project manager")
  const handlingMatch = lower.match(/\b(?:person|employee|someone)\s+(?:handling|working\s+on|responsible\s+for|managing)\s+(?:the\s+)?([a-z0-9\s-]{3,40})/i);
  if (handlingMatch && Array.isArray(data?.tasks)) {
    const topic = handlingMatch[1].trim();
    const matchedTask = data.tasks.find(
      (t) =>
        String(t.title || '').toLowerCase().includes(topic) ||
        String(t.description || '').toLowerCase().includes(topic)
    );
    if (matchedTask?.assignedTo) {
      const owner = employees.find((e) => String(e.userId) === String(matchedTask.assignedTo));
      if (owner) return { employee: owner, ambiguous: null, explicit: true };
    }
  }

  if (/\bproject\s+manager\b/i.test(lower)) {
    const pm = employees.filter((e) => /project\s+manager|\bpm\b/i.test(String(e.position || '')));
    if (pm.length === 1) return { employee: pm[0], ambiguous: null, explicit: true };
    if (pm.length > 1) return { employee: null, ambiguous: pm, explicit: true };
    const projPmIds = new Set((data?.projects || []).map((p) => String(p.projectManager || '')).filter(Boolean));
    const projPms = employees.filter((e) => projPmIds.has(String(e.userId)) || projPmIds.has(String(e.name)));
    if (projPms.length === 1) return { employee: projPms[0], ambiguous: null, explicit: true };
    if (projPms.length > 1) return { employee: null, ambiguous: projPms, explicit: true };
  }

  if (/\b(that employee|this employee|that person|them|him|her)\b/.test(lower) && memoryContext?.lastEmployeeIds?.length) {
    const memEmp = employees.find((e) => String(e.userId) === String(memoryContext.lastEmployeeIds[0]));
    if (memEmp) return { employee: memEmp, ambiguous: null, explicit: true };
  }

  return { employee: null, ambiguous: null, explicit: false };
}

function resolveMultipleEmployees(text, employees = [], memoryContext = {}) {
  const cleaned = String(text || '').replace(/['’]s\b/g, '');
  const lower = cleaned.toLowerCase();
  const matched = [];
  const seen = new Set();

  for (const emp of employees) {
    if (!emp?.name) continue;
    const full = String(emp.name).toLowerCase();
    const first = full.split(/\s+/)[0];
    const hasFull = lower.includes(full);
    const hasUniqueFirst =
      !hasFull &&
      first.length >= 3 &&
      new RegExp(`\\b${first.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(lower) &&
      employees.filter((other) => String(other.name || '').toLowerCase().split(/\s+/)[0] === first).length === 1;

    if ((hasFull || hasUniqueFirst) && !seen.has(String(emp.userId))) {
      seen.add(String(emp.userId));
      matched.push(emp);
    }
  }

  if (matched.length === 0 && /\b(her|him|them|that employee|those employees)\b/.test(lower) && memoryContext?.lastEmployeeIds?.length) {
    for (const id of memoryContext.lastEmployeeIds) {
      const emp = employees.find((e) => String(e.userId) === String(id));
      if (emp && !seen.has(String(emp.userId))) {
        seen.add(String(emp.userId));
        matched.push(emp);
      }
    }
  }

  return matched;
}

function resolveTask(text, tasks = [], memoryContext = {}) {
  const raw = String(text || '');
  const lower = raw.toLowerCase();

  const idMatch = raw.match(/(?:#|task\s*#?\s*|TASK-0*)(\d+)\b/i);
  if (idMatch) {
    const byId = tasks.find((t) => String(t.id) === String(idMatch[1]));
    if (byId) return byId;
  }

  const byExactTitle = tasks.find(
    (t) => t.title && lower.includes(String(t.title).toLowerCase())
  );
  if (byExactTitle) return byExactTitle;

  const quoted = raw.match(/"([^"]{4,})"/);
  if (quoted) {
    const qLower = quoted[1].toLowerCase();
    const byQuoted = tasks.find((t) => String(t.title || '').toLowerCase().includes(qLower));
    if (byQuoted) return byQuoted;
  }

  // Significant keyword overlap against task titles
  const stop = new Set([
    'assign', 'reassign', 'update', 'mark', 'complete', 'completed', 'delete', 'remove', 'cancel',
    'task', 'status', 'priority', 'deadline', 'change', 'move', 'increase', 'raise', 'decrease',
    'lower', 'put', 'hold', 'note', 'comment', 'add', 'the', 'this', 'that', 'for', 'with', 'into',
    'from', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'tomorrow', 'today'
  ]);
  const qWords = lower.replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((w) => w.length >= 4 && !stop.has(w));
  if (qWords.length >= 1) {
    let best = null;
    let bestHits = 0;
    for (const t of tasks) {
      const tLower = String(t.title || '').toLowerCase();
      const hits = qWords.filter((w) => tLower.includes(w)).length;
      if (hits > bestHits) {
        best = t;
        bestHits = hits;
      }
    }
    if (best && (bestHits >= 2 || (qWords.length === 1 && bestHits === 1))) return best;
  }

  if (memoryContext?.lastTaskIds?.length) {
    const ordMap = [
      [/\b(?:the\s+)?(?:first|1st)(?:\s+one|\s+task)?\b/, 0],
      [/\b(?:the\s+)?(?:second|2nd)(?:\s+one|\s+task)?\b/, 1],
      [/\b(?:the\s+)?(?:third|3rd)(?:\s+one|\s+task)?\b/, 2],
      [/\b(?:the\s+)?last(?:\s+one|\s+task)?\b/, memoryContext.lastTaskIds.length - 1]
    ];
    for (const [re, idx] of ordMap) {
      if (re.test(lower) && memoryContext.lastTaskIds[idx]) {
        const ordTask = tasks.find((t) => String(t.id) === String(memoryContext.lastTaskIds[idx]));
        if (ordTask) return ordTask;
      }
    }
    if (/\b(this|that|the\s+task|it|that\s+one|current\s+task|just\s+created|the\s+deadline|the\s+priority)\b/.test(lower)) {
      const memTask = tasks.find((t) => String(t.id) === String(memoryContext.lastTaskIds[0]));
      if (memTask) return memTask;
    }
  }

  return null;
}

/**
 * Resolves a meeting by ID, exact/fuzzy title, conversational reference ("that meeting", "the previous meeting"),
 * or natural ordinal/contextual descriptors ("my next engineering meeting", "tomorrow's standup", "next meeting with Ananya").
 */
function resolveMeeting(text, meetings = [], memoryContext = {}, { user = null, data = {} } = {}) {
  const raw = String(text || '');
  const lower = raw.toLowerCase();

  const idMatch = raw.match(/(?:meeting\s*#?\s*|#)(\d+)\b/i);
  if (idMatch) {
    const byId = meetings.find((m) => String(m.id) === String(idMatch[1]));
    if (byId) return byId;
  }

  const byTitle = meetings.find(
    (m) => m.title && lower.includes(String(m.title).toLowerCase())
  );
  if (byTitle) return byTitle;

  // Explicit ordinal reference: "the second meeting", "2nd meeting", "first meeting", "third meeting"
  const ordinalMap = {
    first: 0, '1st': 0,
    second: 1, '2nd': 1,
    third: 2, '3rd': 2,
    fourth: 3, '4th': 3,
    fifth: 4, '5th': 4
  };
  const ordMatch = lower.match(/\b(first|1st|second|2nd|third|3rd|fourth|4th|fifth|5th)\s+(?:scheduled\s+)?meeting\b/);
  if (ordMatch) {
    const idx = ordinalMap[ordMatch[1]];
    if (Array.isArray(memoryContext?.lastMeetingIds) && memoryContext.lastMeetingIds.length > idx) {
      const memMtg = meetings.find((m) => String(m.id) === String(memoryContext.lastMeetingIds[idx]));
      if (memMtg) return memMtg;
    }
    const scheduled = [...meetings]
      .filter((m) => m.status === 'scheduled')
      .sort((a, b) => {
        const ta = new Date(`${String(a.date).slice(0, 10)}T${a.startTime || '00:00'}`).getTime();
        const tb = new Date(`${String(b.date).slice(0, 10)}T${b.startTime || '00:00'}`).getTime();
        return ta - tb;
      });
    if (scheduled[idx]) return scheduled[idx];
    if (meetings[idx]) return meetings[idx];
  }

  // Ordinal / temporal / topic selector: e.g. "my next engineering meeting", "next meeting", "upcoming standup"
  if (/\b(next|upcoming|earliest|first|previous|last|latest)\b/.test(lower)) {
    const isPastLookup = /\b(previous|last|latest)\b/.test(lower);
    if (isPastLookup && /\b(the\s+previous|that)\s+meeting\b/.test(lower) && memoryContext?.lastMeetingIds?.length) {
      const mem = meetings.find((m) => String(m.id) === String(memoryContext.lastMeetingIds[0]));
      if (mem) return mem;
    }

    const employees = data.employees || [];
    const empByUserId = new Map(employees.map((e) => [String(e.userId), e]));
    const deptFilter = resolveDepartment(raw, data);
    const projFilter = resolveProject(raw, data);
    const mentionedPeople = resolveMultipleEmployees(raw, employees, memoryContext);

    let pool = meetings.filter((m) =>
      isPastLookup ? m.status !== 'cancelled' : m.status === 'scheduled'
    );

    if (/\bmy\b/.test(lower) && user?.id) {
      const mine = pool.filter(
        (m) =>
          String(m.organizer) === String(user.id) ||
          (m.participants || []).map(String).includes(String(user.id))
      );
      if (mine.length > 0) pool = mine;
    }

    if (mentionedPeople.length > 0) {
      const targetIds = new Set(mentionedPeople.map((p) => String(p.userId)));
      const withPeople = pool.filter(
        (m) =>
          targetIds.has(String(m.organizer)) ||
          (m.participants || []).some((pid) => targetIds.has(String(pid)))
      );
      if (withPeople.length > 0) pool = withPeople;
    }

    if (projFilter) {
      const pLower = projFilter.toLowerCase();
      const byProj = pool.filter((m) =>
        `${m.title || ''} ${m.description || ''}`.toLowerCase().includes(pLower)
      );
      if (byProj.length > 0) pool = byProj;
    }

    if (deptFilter) {
      const deptKey = deptFilter.toLowerCase().split('&')[0].trim();
      const byDept = pool.filter((m) => {
        const textBlob = `${m.title || ''} ${m.description || ''}`.toLowerCase();
        if (textBlob.includes(deptKey)) return true;
        const orgDept = empByUserId.get(String(m.organizer))?.department;
        if (orgDept === deptFilter) return true;
        const partDepts = (m.participants || [])
          .map((pid) => empByUserId.get(String(pid))?.department)
          .filter(Boolean);
        return partDepts.filter((d) => d === deptFilter).length >= Math.ceil(Math.max(1, partDepts.length) / 2);
      });
      if (byDept.length > 0) pool = byDept;
    }

    const sorted = [...pool].sort((a, b) => {
      const ta = new Date(`${String(a.date).slice(0, 10)}T${a.startTime || '00:00'}`).getTime();
      const tb = new Date(`${String(b.date).slice(0, 10)}T${b.startTime || '00:00'}`).getTime();
      return isPastLookup ? tb - ta : ta - tb;
    });

    if (!isPastLookup) {
      const todayIso = formatLocalDateISO(new Date());
      const upcoming = sorted.filter((m) => String(m.date).slice(0, 10) >= todayIso);
      if (upcoming.length > 0) return upcoming[0];
    }
    if (sorted.length > 0) return sorted[0];
  }

  // Partial multi-word title match (>=2 significant words, or 1 unique distinctive word like "standup" / "fintrack")
  const stop = new Set([
    'reschedule', 'cancel', 'delete', 'update', 'move', 'push', 'postpone', 'complete',
    'meeting', 'meetings', 'sync', 'call', 'the', 'my', 'next', 'for', 'to', 'at', 'on',
    'tomorrow', 'today', 'friday', 'monday', 'tuesday', 'wednesday', 'thursday', 'saturday', 'sunday'
  ]);
  const queryWords = lower
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !stop.has(w));

  if (queryWords.length >= 1) {
    const scored = meetings
      .map((m) => {
        const mLower = `${m.title || ''} ${m.description || ''}`.toLowerCase();
        const titleHits = queryWords.filter((w) => String(m.title || '').toLowerCase().includes(w)).length;
        const bodyHits = queryWords.filter((w) => mLower.includes(w)).length;
        return { m, score: titleHits * 2 + bodyHits, titleHits };
      })
      .filter((x) => x.titleHits >= 2 || (queryWords.length === 1 && x.titleHits === 1));
    scored.sort((a, b) => b.score - a.score);
    if (scored.length === 1 || (scored.length > 1 && scored[0].score > scored[1].score)) {
      return scored[0].m;
    }
  }

  if (/\b(this|that|the\s+meeting|the\s+previous\s+meeting|it)\b/.test(lower) && memoryContext?.lastMeetingIds?.length) {
    const memMtg = meetings.find((m) => String(m.id) === String(memoryContext.lastMeetingIds[0]));
    if (memMtg) return memMtg;
  }

  return null;
}

function resolveTeam(text, teams = [], memoryContext = {}) {
  const raw = String(text || '');
  const lower = raw.toLowerCase();

  const idMatch = raw.match(/\b(TEAM-[A-Za-z0-9-]+)\b/i);
  if (idMatch) {
    const byId = teams.find((t) => String(t.id).toLowerCase() === idMatch[1].toLowerCase());
    if (byId) return byId;
  }

  const byName = teams.find((t) => t.name && lower.includes(String(t.name).toLowerCase()));
  if (byName) return byName;

  // Partial distinctive team keyword match
  for (const team of teams) {
    const words = String(team.name || '')
      .toLowerCase()
      .split(/\s+/)
      .filter((w) => w.length >= 4 && w !== 'team');
    if (words.length > 0 && words.filter((w) => lower.includes(w)).length >= Math.min(2, words.length)) {
      return team;
    }
  }

  if (/\b(this\s+team|that\s+team)\b/.test(lower) && memoryContext?.lastTeamIds?.length) {
    const memTeam = teams.find((t) => String(t.id) === String(memoryContext.lastTeamIds[0]));
    if (memTeam) return memTeam;
  }

  return null;
}

function resolveAlert(text, alerts = [], memoryContext = {}) {
  const raw = String(text || '');
  const lower = raw.toLowerCase();

  const idMatch = raw.match(/(?:alert|incident|announcement)\s*#?\s*([A-Za-z0-9-]+)|#(\d+)\b/i);
  const targetId = idMatch?.[1] || idMatch?.[2];
  if (targetId && !/^(as|to|in|on|by|the|all|this|that|my|latest)$/i.test(targetId)) {
    const byId = alerts.find((a) => String(a.id).toLowerCase() === String(targetId).toLowerCase());
    if (byId) return byId;
  }

  const byTitle = alerts.find((a) => a.title && lower.includes(String(a.title).toLowerCase()));
  if (byTitle) return byTitle;

  if (/\b(this|that|the)\s+(alert|incident|announcement|issue)\b|\bit\b/.test(lower) && memoryContext?.lastAlertIds?.length) {
    const memAlert = alerts.find((a) => String(a.id) === String(memoryContext.lastAlertIds[0]));
    if (memAlert) return memAlert;
  }

  if (/\b(oldest|earliest)\s+(?:unresolved|open|active|critical)?\s*(?:alert|incident)\b/.test(lower)) {
    const wantCritical = /\bcritical\b/.test(lower);
    const unresolved = alerts
      .filter((a) => {
        if (a.status === 'resolved' || ['resolved', 'closed'].includes(String(a.lifecycleStatus || '').toLowerCase())) {
          return false;
        }
        if (wantCritical && String(a.severity).toLowerCase() !== 'critical') return false;
        return a.type === 'INCIDENT_REPORT' || /\bincident\b/.test(lower);
      })
      .sort((a, b) => new Date(a.createdAt || 0).getTime() - new Date(b.createdAt || 0).getTime());
    if (unresolved.length > 0) return unresolved[0];
  }

  if (/\b(latest|most\s+recent|last|this|current)\s+(alert|incident|announcement)\b/.test(lower)) {
    const wantIncident = /\bincident\b/.test(lower);
    const wantAnnouncement = /\bannouncement\b/.test(lower);
    const active = alerts.filter((a) => {
      if (wantIncident && a.type !== 'INCIDENT_REPORT') return false;
      if (wantAnnouncement && a.type !== 'INTERNAL_ANNOUNCEMENT') return false;
      return a.status === 'active';
    });
    if (active.length > 0) return active[0];
    if (alerts.length > 0) return alerts[0];
  }

  return null;
}

/**
 * Resolves the employee responsible for / associated with an alert or incident:
 * 1. Explicit alert.userId
 * 2. Linked task assignee (alert.metadata.taskId)
 * 3. Employee explicitly named in alert title or message
 * 4. Creator of the incident/alert (alert.createdBy)
 * 5. Department head / manager of alert.department
 */
function resolveResponsibleEmployeeForAlert(alert, data = {}) {
  if (!alert) return null;
  const employees = data.allEmployees || data.employees || [];
  if (employees.length === 0) return null;

  if (alert.userId) {
    const byUser = employees.find((e) => String(e.userId) === String(alert.userId));
    if (byUser) return { employee: byUser, basis: `Directly assigned alert user (${byUser.name})` };
  }

  const linkedTaskId = alert.taskId || alert.metadata?.taskId;
  if (linkedTaskId) {
    const linkedTask = (data.tasks || []).find((t) => String(t.id) === String(linkedTaskId));
    if (linkedTask?.assignedTo) {
      const byTask = employees.find((e) => String(e.userId) === String(linkedTask.assignedTo));
      if (byTask) return { employee: byTask, basis: `Assignee of linked task #${linkedTask.id} (${byTask.name})` };
    }
  }

  const blob = `${alert.title || ''} ${alert.message || ''}`.toLowerCase();
  const namedInAlert = employees.find((e) => e.name && blob.includes(String(e.name).toLowerCase()));
  if (namedInAlert) {
    return { employee: namedInAlert, basis: `Referenced directly in "${alert.title}" (${namedInAlert.name})` };
  }

  if (alert.department && alert.department !== 'all') {
    const dept = (data.departments || []).find(
      (d) => String(d.name).toLowerCase() === String(alert.department).toLowerCase()
    );
    if (dept?.departmentHeadId) {
      const head = employees.find((e) => String(e.userId) === String(dept.departmentHeadId) || String(e.id) === String(dept.departmentHeadId));
      if (head) return { employee: head, basis: `Department Lead for ${dept.name} (${head.name})` };
    }
    const deptMgr = employees.find(
      (e) =>
        String(e.department).toLowerCase() === String(alert.department).toLowerCase() &&
        /manager|lead|head|chief/i.test(e.position || '')
    );
    if (deptMgr) return { employee: deptMgr, basis: `Manager for ${alert.department} (${deptMgr.name})` };
  }

  if (alert.createdBy) {
    const creator = employees.find((e) => String(e.userId) === String(alert.createdBy));
    if (creator) return { employee: creator, basis: `Incident reporter / owner (${creator.name})` };
  }

  return null;
}

/**
 * Resolves relevant managers / stakeholders for a notification command
 * (e.g., "notify the relevant managers", "notify the Engineering manager").
 */
function resolveRelevantManagers(text, data = {}, { fallbackDepartment = null, fallbackProjectName = null } = {}) {
  const employees = data.allEmployees || data.employees || [];
  const deptName = resolveDepartment(text, data) || (fallbackDepartment !== 'all' ? fallbackDepartment : null);
  const projName = resolveProject(text, data) || fallbackProjectName;
  const recipients = [];
  const seen = new Set();

  const addEmp = (emp) => {
    if (emp && emp.userId && !seen.has(String(emp.userId))) {
      seen.add(String(emp.userId));
      recipients.push(emp);
    }
  };

  // Explicit named individuals first
  for (const emp of resolveMultipleEmployees(text, employees)) {
    addEmp(emp);
  }
  if (recipients.length > 0 && !/\bmanagers?\b|\bleads?\b/i.test(text)) {
    return recipients;
  }

  if (projName) {
    const proj = (data.projects || []).find((p) => String(p.name).toLowerCase() === String(projName).toLowerCase());
    if (proj?.pmId || proj?.projectManagerId) {
      const pmId = String(proj.pmId || proj.projectManagerId);
      addEmp(employees.find((e) => String(e.userId) === pmId || String(e.id) === pmId));
    }
  }

  if (deptName) {
    const dept = (data.departments || []).find((d) => d.name === deptName);
    if (dept?.departmentHeadId) {
      addEmp(employees.find((e) => String(e.userId) === String(dept.departmentHeadId) || String(e.id) === String(dept.departmentHeadId)));
    }
    for (const emp of employees) {
      if (emp.department === deptName && /manager|lead|head|director|chief/i.test(emp.position || '')) {
        addEmp(emp);
      }
    }
  }

  // If "relevant managers" or "all managers" and still empty, include all managers/leads in scope
  if (recipients.length === 0) {
    for (const emp of employees) {
      if (/manager|lead|head|chief|ceo/i.test(emp.position || '')) {
        addEmp(emp);
      }
    }
  }

  return recipients;
}

function resolvePolicy(text, policies = [], memoryContext = {}) {
  const raw = String(text || '');
  const lower = raw.toLowerCase();

  const idMatch = raw.match(/(?:policy|compliance)\s*#?\s*(\d+)|#(\d+)\b/i);
  const targetId = idMatch?.[1] || idMatch?.[2];
  if (targetId) {
    const byId = policies.find((p) => String(p.id) === String(targetId));
    if (byId) return byId;
  }

  const byTitle = policies.find((p) => p.title && lower.includes(String(p.title).toLowerCase()));
  if (byTitle) return byTitle;

  const byCategory = policies.find(
    (p) => p.category && lower.includes(String(p.category).toLowerCase())
  );
  if (byCategory) return byCategory;

  for (const p of policies) {
    const words = String(p.title || '')
      .toLowerCase()
      .split(/\s+/)
      .filter((w) => w.length >= 4 && w !== 'policy');
    if (words.length > 0 && words.filter((w) => lower.includes(w)).length >= Math.min(2, words.length)) {
      return p;
    }
  }

  if (/\b(this|that|the)\s+policy\b/.test(lower) && memoryContext?.lastPolicyIds?.length) {
    const memPol = policies.find((p) => String(p.id) === String(memoryContext.lastPolicyIds[0]));
    if (memPol) return memPol;
  }

  return null;
}

function resolveInterview(text, interviews = [], memoryContext = {}) {
  const raw = String(text || '');
  const lower = raw.toLowerCase();

  const idMatch = raw.match(/(?:interview|candidate)\s*#?\s*(\d+)|#(\d+)\b/i);
  const targetId = idMatch?.[1] || idMatch?.[2];
  if (targetId) {
    const byId = interviews.find((i) => String(i.id) === String(targetId));
    if (byId) return byId;
  }

  const byCandidate = interviews.find(
    (i) => i.candidateName && lower.includes(String(i.candidateName).toLowerCase())
  );
  if (byCandidate) return byCandidate;

  if (/\b(this|that|the)\s+(interview|candidate)\b/.test(lower) && memoryContext?.lastInterviewIds?.length) {
    const memInt = interviews.find((i) => String(i.id) === String(memoryContext.lastInterviewIds[0]));
    if (memInt) return memInt;
  }

  return null;
}

function resolveNavigationTarget(text) {
  const lower = String(text || '').toLowerCase();
  let best = null;
  let bestLen = 0;
  for (const route of NAVIGATION_ROUTES) {
    for (const alias of route.aliases) {
      if (lower.includes(alias) && alias.length > bestLen) {
        best = route;
        bestLen = alias.length;
      }
    }
  }
  return best;
}

module.exports = {
  getConfiguredTimeZone,
  formatLocalDateISO,
  NAVIGATION_ROUTES,
  resolveDateISO,
  resolveTimeWindow,
  resolveDepartment,
  resolveProject,
  resolveEmployee,
  resolveMultipleEmployees,
  resolveTask,
  resolveMeeting,
  resolveTeam,
  resolveAlert,
  resolveResponsibleEmployeeForAlert,
  resolveRelevantManagers,
  resolvePolicy,
  resolveInterview,
  resolveNavigationTarget
};
