const bcrypt = require('bcrypt');
const fs = require('fs').promises;
const path = require('path');

function formatLocalDate(date) {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function daysFromNowDate(offsetDays) {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + offsetDays);
}

function daysFromNowISO(offsetDays, hour = 10, minute = 30) {
  const d = daysFromNowDate(offsetDays);
  d.setHours(hour, minute, 0, 0);
  return d.toISOString();
}

function daysFromNowYMD(offsetDays) {
  return formatLocalDate(daysFromNowDate(offsetDays));
}

async function readJsonSafe(filePath) {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

/**
 * Merges seeded records with any non-seed user-created records so repeated runs
 * remain idempotent and never destroy real/custom user data.
 */
function mergeIdempotent(existingList, seededList, { keyField = 'id', isSeedRecord } = {}) {
  const seededKeys = new Set(seededList.map((item) => String(item[keyField])));
  const preservedCustom = (existingList || []).filter((item) => {
    const key = String(item[keyField]);
    if (seededKeys.has(key)) return false;
    return !isSeedRecord(item);
  });
  return [...seededList, ...preservedCustom];
}

const seedData = async (options = {}) => {
  const dataDir = options.dataDir || (process.env.CENTRALOPS_DATA_DIR ? path.resolve(process.env.CENTRALOPS_DATA_DIR) : path.join(__dirname, 'data'));
  await fs.mkdir(dataDir, { recursive: true });
  console.log(`🌱 Starting idempotent Nexora Technologies seeding in ${dataDir}...`);

  const nowISO = new Date().toISOString();
  const password = await bcrypt.hash('Nexora@123', 10);

  // 1. Users & Employees (16 realistic people across 5 departments)
  const staffSpecs = [
    // Executive Management (1)
    { id: '1', name: 'Arjun Rao', position: 'Chief Executive Officer', department: 'Executive Management', managerId: null, role: 'admin', salary: 5200000, joinDate: '2022-03-14', status: 'active', location: 'Bellandur HQ, Bengaluru', skills: ['Corporate Strategy', 'Enterprise Governance', 'Board Reporting'], projects: ['Nexora Flow', 'CloudBridge'], rating: 5 },
    // Engineering (6)
    { id: '2', name: 'Rohan Iyer', position: 'Engineering Manager', department: 'Engineering', managerId: '1', role: 'manager', salary: 3200000, joinDate: '2022-05-02', status: 'active', location: 'Bellandur HQ, Bengaluru', skills: ['Node.js', 'System Architecture', 'Engineering Leadership'], projects: ['Nexora Flow', 'CloudBridge'], rating: 5 },
    { id: '3', name: 'Ananya Menon', position: 'Senior Software Engineer', department: 'Engineering', managerId: '2', role: 'employee', salary: 2450000, joinDate: '2022-09-12', status: 'active', location: 'Bellandur HQ, Bengaluru', skills: ['React', 'TypeScript', 'OAuth 2.0', 'Node.js'], projects: ['Nexora Flow', 'FinTrack'], rating: 5 },
    { id: '4', name: 'Kabir Sethi', position: 'Senior Backend Engineer', department: 'Engineering', managerId: '2', role: 'employee', salary: 2350000, joinDate: '2023-01-23', status: 'active', location: 'Bellandur HQ, Bengaluru', skills: ['PostgreSQL', 'Redis', 'Microservices', 'API Security'], projects: ['Nexora Flow', 'FinTrack'], rating: 4 },
    { id: '5', name: 'Aditya Pillai', position: 'Software Engineer', department: 'Engineering', managerId: '2', role: 'employee', salary: 1650000, joinDate: '2023-07-10', status: 'active', location: 'Hybrid - Bengaluru', skills: ['JavaScript', 'React', 'REST APIs'], projects: ['CloudBridge', 'Nexora Analytics'], rating: 4 },
    { id: '6', name: 'Karthik Jain', position: 'DevOps & Cloud Engineer', department: 'Engineering', managerId: '2', role: 'employee', salary: 1950000, joinDate: '2023-04-03', status: 'active', location: 'Remote - Bengaluru', skills: ['AWS', 'Kubernetes', 'Terraform', 'CI/CD'], projects: ['CloudBridge'], rating: 5 },
    { id: '7', name: 'Diya Nair', position: 'Data Platform Engineer', department: 'Engineering', managerId: '2', role: 'employee', salary: 2150000, joinDate: '2023-06-19', status: 'leave', location: 'Hybrid - Bengaluru', skills: ['Python', 'SQL', 'ETL Pipelines'], projects: ['Nexora Analytics'], rating: 4 },
    // Product & Design (3)
    { id: '8', name: 'Ishita Kapoor', position: 'Product Manager', department: 'Product & Design', managerId: '1', role: 'manager', salary: 2700000, joinDate: '2022-07-18', status: 'active', location: 'Bellandur HQ, Bengaluru', skills: ['Product Strategy', 'B2B SaaS', 'Roadmapping'], projects: ['Nexora Analytics', 'Nexora Flow'], rating: 5 },
    { id: '9', name: 'Rahul Verma', position: 'Senior Product Designer', department: 'Product & Design', managerId: '8', role: 'employee', salary: 1850000, joinDate: '2023-02-13', status: 'active', location: 'Hybrid - Bengaluru', skills: ['Figma', 'Design Systems', 'Accessibility'], projects: ['Nexora Analytics', 'Nexora Flow'], rating: 4 },
    { id: '10', name: 'Aditi Sen', position: 'Business Analyst', department: 'Product & Design', managerId: '8', role: 'employee', salary: 1450000, joinDate: '2024-01-08', status: 'active', location: 'Bellandur HQ, Bengaluru', skills: ['Requirements', 'SQL', 'KPI Modeling'], projects: ['FinTrack', 'Nexora Analytics'], rating: 4 },
    // Quality Assurance (2)
    { id: '11', name: 'Neha Reddy', position: 'QA Lead', department: 'Quality Assurance', managerId: '1', role: 'manager', salary: 2250000, joinDate: '2022-11-07', status: 'active', location: 'Bellandur HQ, Bengaluru', skills: ['Release Assurance', 'API Testing', 'Test Strategy'], projects: ['FinTrack', 'Nexora Flow'], rating: 5 },
    { id: '12', name: 'Aman Choudhury', position: 'QA Automation Engineer', department: 'Quality Assurance', managerId: '11', role: 'employee', salary: 1600000, joinDate: '2023-08-21', status: 'active', location: 'Hybrid - Bengaluru', skills: ['Playwright', 'Cypress', 'Regression Suites'], projects: ['FinTrack', 'Nexora Flow'], rating: 4 },
    // Operations & Customer Success (4)
    { id: '13', name: 'Swathi Prakash', position: 'Operations Manager', department: 'Operations & Customer Success', managerId: '1', role: 'manager', salary: 2100000, joinDate: '2022-12-05', status: 'active', location: 'Bellandur HQ, Bengaluru', skills: ['SLA Governance', 'Client Onboarding', 'Capacity Planning'], projects: ['Customer Onboarding Automation', 'CloudBridge'], rating: 5 },
    { id: '14', name: 'Nisha Fernandes', position: 'Support Engineer', department: 'Operations & Customer Success', managerId: '13', role: 'employee', salary: 1300000, joinDate: '2023-09-11', status: 'active', location: 'Hybrid - Bengaluru', skills: ['Incident Triage', 'SQL', 'Customer Escalations'], projects: ['Customer Onboarding Automation', 'CloudBridge'], rating: 4 },
    { id: '15', name: 'Ira Bhatt', position: 'Customer Success Executive', department: 'Operations & Customer Success', managerId: '13', role: 'employee', salary: 1050000, joinDate: '2024-02-05', status: 'active', location: 'Bellandur HQ, Bengaluru', skills: ['Enterprise Renewals', 'QBRs', 'Client Training'], projects: ['Customer Onboarding Automation'], rating: 4 },
    { id: '16', name: 'Zoya Khan', position: 'People & Compliance Partner', department: 'Operations & Customer Success', managerId: '13', role: 'employee', salary: 1150000, joinDate: '2024-03-18', status: 'active', location: 'Bellandur HQ, Bengaluru', skills: ['Policy Governance', 'Onboarding', 'Compliance Audits'], projects: ['Customer Onboarding Automation'], rating: 4 }
  ];

  const existingUsers = await readJsonSafe(path.join(dataDir, 'users.json'));
  const existingUsersByEmail = new Map(existingUsers.map((u) => [String(u.email).toLowerCase(), u]));

  const users = staffSpecs.map((s, idx) => {
    const emailName = s.name.toLowerCase().replace(/[^a-z]+/g, '.').replace(/^\.|\.$/g, '');
    const email = `${emailName}@nexoratech.in`;
    const prev = existingUsersByEmail.get(email);
    return {
      id: s.id,
      name: s.name,
      email,
      password: prev?.password || password,
      role: s.role,
      isActive: true,
      failedLoginAttempts: 0,
      lockedUntil: null,
      lastLogin: prev?.lastLogin || daysFromNowISO(-(idx % 4), 9, 15 + idx),
      seedSource: 'nexora-v2',
      createdAt: new Date(s.joinDate).toISOString(),
      updatedAt: nowISO
    };
  });

  // 2. Tasks (28 unique, interconnected tasks across 4 months)
  const tasks = [
    // --- Completed tasks across Sep, Oct, Nov, Dec (for historical trend curves) ---
    {
      id: '1',
      title: 'Deploy automated onboarding checklist workflow',
      description: 'Roll out the automated client kickoff checklist and Slack/email webhook triggers for Operations.',
      projectName: 'Customer Onboarding Automation',
      assignedTo: '14',
      assignedBy: '13',
      department: 'Operations & Customer Success',
      priority: 'high',
      status: 'completed',
      startDate: daysFromNowYMD(-92),
      deadline: daysFromNowYMD(-75),
      estimatedHours: 16,
      actualHours: 15,
      tags: ['onboarding', 'automation'],
      dependencies: [],
      progress: 100,
      delayRisk: 'none',
      comments: [{ id: 'CMT-1', authorId: '13', text: 'Verified across 3 pilot customer accounts with zero errors.', timestamp: daysFromNowISO(-76, 16, 20) }],
      createdAt: daysFromNowISO(-92, 10, 0),
      updatedAt: daysFromNowISO(-75, 17, 0)
    },
    {
      id: '2',
      title: 'Publish Customer Onboarding QBR playbook',
      description: 'Document standardized 30/60/90-day client onboarding review templates and SLA escalation paths.',
      projectName: 'Customer Onboarding Automation',
      assignedTo: '15',
      assignedBy: '13',
      department: 'Operations & Customer Success',
      priority: 'medium',
      status: 'completed',
      startDate: daysFromNowYMD(-68),
      deadline: daysFromNowYMD(-52),
      estimatedHours: 10,
      actualHours: 9,
      tags: ['customer-success', 'sla'],
      dependencies: ['1'],
      progress: 100,
      delayRisk: 'none',
      comments: [{ id: 'CMT-2', authorId: '15', text: 'Approved by Operations leadership and published internally.', timestamp: daysFromNowISO(-53, 14, 10) }],
      createdAt: daysFromNowISO(-68, 9, 30),
      updatedAt: daysFromNowISO(-52, 15, 0)
    },
    {
      id: '3',
      title: 'Provision CloudBridge AWS landing zone VPCs',
      description: 'Create isolated staging and production VPC subnets, IAM roles, and Terraform state locking.',
      projectName: 'CloudBridge',
      assignedTo: '6',
      assignedBy: '2',
      department: 'Engineering',
      priority: 'high',
      status: 'completed',
      startDate: daysFromNowYMD(-60),
      deadline: daysFromNowYMD(-42),
      estimatedHours: 20,
      actualHours: 18,
      tags: ['cloudbridge', 'terraform'],
      dependencies: [],
      progress: 100,
      delayRisk: 'none',
      comments: [{ id: 'CMT-3', authorId: '6', text: 'Terraform plan applied cleanly; security group audit passed.', timestamp: daysFromNowISO(-43, 11, 45) }],
      createdAt: daysFromNowISO(-60, 10, 15),
      updatedAt: daysFromNowISO(-42, 16, 0)
    },
    {
      id: '4',
      title: 'Design Nexora Analytics semantic KPI schema',
      description: 'Define canonical metric definitions for task completion, cycle time, and department utilization.',
      projectName: 'Nexora Analytics',
      assignedTo: '10',
      assignedBy: '8',
      department: 'Product & Design',
      priority: 'medium',
      status: 'completed',
      startDate: daysFromNowYMD(-48),
      deadline: daysFromNowYMD(-31),
      estimatedHours: 12,
      actualHours: 12,
      tags: ['analytics', 'metrics'],
      dependencies: [],
      progress: 100,
      delayRisk: 'none',
      comments: [{ id: 'CMT-4', authorId: '8', text: 'Metric dictionary signed off by Product and Finance.', timestamp: daysFromNowISO(-32, 15, 30) }],
      createdAt: daysFromNowISO(-48, 9, 0),
      updatedAt: daysFromNowISO(-31, 18, 0)
    },
    {
      id: '5',
      title: 'Approve Q4 enterprise security & compliance budget',
      description: 'Review annual infrastructure and security tooling spend across Engineering and QA.',
      projectName: 'Nexora Flow',
      assignedTo: '1',
      assignedBy: '1',
      department: 'Executive Management',
      priority: 'high',
      status: 'completed',
      startDate: daysFromNowYMD(-35),
      deadline: daysFromNowYMD(-22),
      estimatedHours: 6,
      actualHours: 5,
      tags: ['executive', 'budget'],
      dependencies: [],
      progress: 100,
      delayRisk: 'none',
      comments: [{ id: 'CMT-5', authorId: '1', text: 'Approved for Q4 execution.', timestamp: daysFromNowISO(-23, 12, 0) }],
      createdAt: daysFromNowISO(-35, 11, 0),
      updatedAt: daysFromNowISO(-22, 13, 0)
    },
    {
      id: '6',
      title: 'Automate FinTrack GST invoice validation rules',
      description: 'Implement tax calculation assertions and HSN code validation in the FinTrack ledger pipeline.',
      projectName: 'FinTrack',
      assignedTo: '4',
      assignedBy: '11',
      department: 'Engineering',
      priority: 'high',
      status: 'completed',
      startDate: daysFromNowYMD(-26),
      deadline: daysFromNowYMD(-12),
      estimatedHours: 14,
      actualHours: 14,
      tags: ['fintrack', 'gst'],
      dependencies: [],
      progress: 100,
      delayRisk: 'none',
      comments: [{ id: 'CMT-6', authorId: '11', text: 'Passed all 42 tax boundary unit tests.', timestamp: daysFromNowISO(-12, 17, 15) }],
      createdAt: daysFromNowISO(-26, 9, 45),
      updatedAt: daysFromNowISO(-12, 17, 30)
    },
    {
      id: '7',
      title: 'Conduct Nexora Flow sprint 16 architecture review',
      description: 'Finalize service boundary decisions and rate-limiting strategy for workflow workers.',
      projectName: 'Nexora Flow',
      assignedTo: '2',
      assignedBy: '1',
      department: 'Engineering',
      priority: 'medium',
      status: 'completed',
      startDate: daysFromNowYMD(-18),
      deadline: daysFromNowYMD(-8),
      estimatedHours: 8,
      actualHours: 7,
      tags: ['architecture', 'sprint-16'],
      dependencies: [],
      progress: 100,
      delayRisk: 'none',
      comments: [{ id: 'CMT-7', authorId: '2', text: 'Notes archived and action items distributed.', timestamp: daysFromNowISO(-8, 16, 0) }],
      createdAt: daysFromNowISO(-18, 10, 0),
      updatedAt: daysFromNowISO(-8, 16, 30)
    },

    // --- Overdue & Critical Tasks (triggers overdue, critical priority queue, at-risk projects) ---
    {
      id: '8',
      title: 'Fix OAuth token refresh failure in staging',
      description: 'Investigate intermittent 401 token expiry loop on long-lived Nexora Flow worker sessions.',
      projectName: 'Nexora Flow',
      assignedTo: '3',
      assignedBy: '2',
      department: 'Engineering',
      priority: 'critical',
      status: 'overdue',
      startDate: daysFromNowYMD(-14),
      deadline: daysFromNowYMD(-4),
      estimatedHours: 8,
      actualHours: 5,
      tags: ['oauth', 'staging', 'security'],
      dependencies: [],
      progress: 60,
      delayRisk: 'critical',
      comments: [{ id: 'CMT-8', authorId: '3', text: 'Isolated race condition in refresh token rotation; patch in testing.', timestamp: daysFromNowISO(-2, 18, 0) }],
      createdAt: daysFromNowISO(-14, 9, 30),
      updatedAt: daysFromNowISO(-2, 18, 15)
    },
    {
      id: '9',
      title: 'Verify FinTrack TDS reconciliation edge cases',
      description: 'Resolve rounding discrepancy on partial vendor credit notes before FinTrack December release.',
      projectName: 'FinTrack',
      assignedTo: '4',
      assignedBy: '11',
      department: 'Engineering',
      priority: 'critical',
      status: 'overdue',
      startDate: daysFromNowYMD(-12),
      deadline: daysFromNowYMD(-3),
      estimatedHours: 10,
      actualHours: 6,
      tags: ['fintrack', 'tds', 'regression'],
      dependencies: ['6'],
      progress: 55,
      delayRisk: 'critical',
      comments: [{ id: 'CMT-9', authorId: '11', text: 'Blocking final QA regression sign-off for FinTrack.', timestamp: daysFromNowISO(-1, 11, 20) }],
      createdAt: daysFromNowISO(-12, 10, 0),
      updatedAt: daysFromNowISO(-1, 11, 30)
    },
    {
      id: '10',
      title: 'Execute FinTrack end-to-end regression suite',
      description: 'Run full Playwright checkout, ledger export, and TDS reconciliation checks after backend fix.',
      projectName: 'FinTrack',
      assignedTo: '12',
      assignedBy: '11',
      department: 'Quality Assurance',
      priority: 'critical',
      status: 'blocked',
      startDate: daysFromNowYMD(-5),
      deadline: daysFromNowYMD(3),
      estimatedHours: 12,
      actualHours: 3,
      tags: ['qa', 'fintrack', 'blocked'],
      dependencies: ['9'],
      progress: 25,
      delayRisk: 'high',
      comments: [{ id: 'CMT-10', authorId: '12', text: 'Waiting on task #9 TDS rounding fix before re-running suite.', timestamp: daysFromNowISO(-1, 15, 0) }],
      createdAt: daysFromNowISO(-5, 9, 0),
      updatedAt: daysFromNowISO(-1, 15, 10)
    },
    {
      id: '11',
      title: 'Optimize Nexora Flow webhook queue throughput',
      description: 'Prevent worker starvation under burst webhook traffic exceeding 500 events/minute.',
      projectName: 'Nexora Flow',
      assignedTo: '3',
      assignedBy: '2',
      department: 'Engineering',
      priority: 'high',
      status: 'blocked',
      startDate: daysFromNowYMD(-7),
      deadline: daysFromNowYMD(2),
      estimatedHours: 10,
      actualHours: 2,
      tags: ['nexora-flow', 'performance'],
      dependencies: ['8'],
      progress: 20,
      delayRisk: 'high',
      comments: [{ id: 'CMT-11', authorId: '3', text: 'Dependent on OAuth session stability (#8).', timestamp: daysFromNowISO(-1, 14, 0) }],
      createdAt: daysFromNowISO(-7, 11, 0),
      updatedAt: daysFromNowISO(-1, 14, 5)
    },
    {
      id: '12',
      title: 'Audit production RBAC middleware across API endpoints',
      description: 'Confirm manager and employee isolation guarantees on all task, meeting, and employee routes.',
      projectName: 'Nexora Flow',
      assignedTo: '3',
      assignedBy: '2',
      department: 'Engineering',
      priority: 'high',
      status: 'in-progress',
      startDate: daysFromNowYMD(-6),
      deadline: daysFromNowYMD(1),
      estimatedHours: 8,
      actualHours: 3,
      tags: ['security', 'rbac'],
      dependencies: [],
      progress: 40,
      delayRisk: 'high',
      comments: [{ id: 'CMT-12', authorId: '2', text: 'Prioritize completion ahead of Friday security review.', timestamp: daysFromNowISO(-1, 10, 0) }],
      createdAt: daysFromNowISO(-6, 10, 30),
      updatedAt: daysFromNowISO(-1, 10, 15)
    },

    // --- Additional tasks giving Ananya Menon (3) heavy/overloaded workload (8 active, 52h) ---
    {
      id: '13',
      title: 'Implement Nexora Flow retry dead-letter dashboard',
      description: 'Expose failed background job inspection and safe manual replay controls.',
      projectName: 'Nexora Flow',
      assignedTo: '3',
      assignedBy: '2',
      department: 'Engineering',
      priority: 'medium',
      status: 'in-progress',
      startDate: daysFromNowYMD(-4),
      deadline: daysFromNowYMD(6),
      estimatedHours: 8,
      actualHours: 4,
      tags: ['frontend', 'nexora-flow'],
      dependencies: [],
      progress: 50,
      delayRisk: 'none',
      comments: [],
      createdAt: daysFromNowISO(-4, 9, 0),
      updatedAt: daysFromNowISO(-1, 12, 0)
    },
    {
      id: '14',
      title: 'Refactor workflow step validation serializer',
      description: 'Consolidate duplicate schema validation logic between API controller and worker queue.',
      projectName: 'Nexora Flow',
      assignedTo: '3',
      assignedBy: '2',
      department: 'Engineering',
      priority: 'medium',
      status: 'pending',
      startDate: daysFromNowYMD(-2),
      deadline: daysFromNowYMD(8),
      estimatedHours: 6,
      actualHours: null,
      tags: ['refactor', 'nexora-flow'],
      dependencies: [],
      progress: 0,
      delayRisk: 'none',
      comments: [],
      createdAt: daysFromNowISO(-2, 11, 0),
      updatedAt: daysFromNowISO(-2, 11, 0)
    },
    {
      id: '15',
      title: 'Document Nexora Flow public webhook signature spec',
      description: 'Write HMAC-SHA256 verification examples for enterprise integration partners.',
      projectName: 'Nexora Flow',
      assignedTo: '3',
      assignedBy: '8',
      department: 'Engineering',
      priority: 'low',
      status: 'pending',
      startDate: daysFromNowYMD(-2),
      deadline: daysFromNowYMD(12),
      estimatedHours: 4,
      actualHours: null,
      tags: ['docs', 'webhooks'],
      dependencies: [],
      progress: 0,
      delayRisk: 'none',
      comments: [],
      createdAt: daysFromNowISO(-2, 14, 0),
      updatedAt: daysFromNowISO(-2, 14, 0)
    },
    {
      id: '16',
      title: 'Review FinTrack UI accessibility contrast updates',
      description: 'Verify WCAG AA contrast compliance on FinTrack dark-mode ledger tables.',
      projectName: 'FinTrack',
      assignedTo: '3',
      assignedBy: '8',
      department: 'Engineering',
      priority: 'medium',
      status: 'in-review',
      startDate: daysFromNowYMD(-5),
      deadline: daysFromNowYMD(4),
      estimatedHours: 4,
      actualHours: 4,
      tags: ['accessibility', 'fintrack'],
      dependencies: [],
      progress: 90,
      delayRisk: 'none',
      comments: [{ id: 'CMT-16', authorId: '9', text: 'PR ready for final QA sign-off.', timestamp: daysFromNowISO(-1, 17, 0) }],
      createdAt: daysFromNowISO(-5, 10, 0),
      updatedAt: daysFromNowISO(-1, 17, 5)
    },
    {
      id: '17',
      title: 'Add FinTrack CSV export streaming support',
      description: 'Stream large monthly expense ledgers without buffering entire payloads in Node memory.',
      projectName: 'FinTrack',
      assignedTo: '3',
      assignedBy: '2',
      department: 'Engineering',
      priority: 'medium',
      status: 'pending',
      startDate: daysFromNowYMD(-1),
      deadline: daysFromNowYMD(7),
      estimatedHours: 6,
      actualHours: null,
      tags: ['fintrack', 'export'],
      dependencies: [],
      progress: 0,
      delayRisk: 'none',
      comments: [],
      createdAt: daysFromNowISO(-1, 9, 30),
      updatedAt: daysFromNowISO(-1, 9, 30)
    },

    // --- Aditya Pillai (5): High load (5 active tasks, 34h, 1 overdue) ---
    {
      id: '18',
      title: 'Migrate CloudBridge client portal session store to Redis',
      description: 'Eliminate sticky-session dependency across CloudBridge Kubernetes replicas.',
      projectName: 'CloudBridge',
      assignedTo: '5',
      assignedBy: '2',
      department: 'Engineering',
      priority: 'high',
      status: 'overdue',
      startDate: daysFromNowYMD(-11),
      deadline: daysFromNowYMD(-2),
      estimatedHours: 8,
      actualHours: 4,
      tags: ['cloudbridge', 'redis'],
      dependencies: ['3'],
      progress: 50,
      delayRisk: 'critical',
      comments: [],
      createdAt: daysFromNowISO(-11, 10, 0),
      updatedAt: daysFromNowISO(-2, 16, 0)
    },
    {
      id: '19',
      title: 'Build CloudBridge wave-4 status telemetry widget',
      description: 'Display real-time migration wave progress and error counters on operations cockpit.',
      projectName: 'CloudBridge',
      assignedTo: '5',
      assignedBy: '2',
      department: 'Engineering',
      priority: 'medium',
      status: 'in-progress',
      startDate: daysFromNowYMD(-4),
      deadline: daysFromNowYMD(9),
      estimatedHours: 8,
      actualHours: 3,
      tags: ['cloudbridge', 'telemetry'],
      dependencies: [],
      progress: 40,
      delayRisk: 'none',
      comments: [],
      createdAt: daysFromNowISO(-4, 11, 0),
      updatedAt: daysFromNowISO(-1, 13, 0)
    },
    {
      id: '20',
      title: 'Connect Nexora Analytics department velocity endpoint',
      description: 'Expose aggregated weekly task throughput per department for BI charts.',
      projectName: 'Nexora Analytics',
      assignedTo: '5',
      assignedBy: '8',
      department: 'Engineering',
      priority: 'medium',
      status: 'in-progress',
      startDate: daysFromNowYMD(-3),
      deadline: daysFromNowYMD(11),
      estimatedHours: 8,
      actualHours: 2,
      tags: ['analytics', 'api'],
      dependencies: ['4'],
      progress: 30,
      delayRisk: 'none',
      comments: [],
      createdAt: daysFromNowISO(-3, 9, 0),
      updatedAt: daysFromNowISO(-1, 11, 0)
    },
    {
      id: '21',
      title: 'Resolve mobile chart legend clipping on Analytics page',
      description: 'Adjust responsive container margins on viewports under 640px.',
      projectName: 'Nexora Analytics',
      assignedTo: '5',
      assignedBy: '8',
      department: 'Engineering',
      priority: 'low',
      status: 'pending',
      startDate: daysFromNowYMD(-1),
      deadline: daysFromNowYMD(14),
      estimatedHours: 4,
      actualHours: null,
      tags: ['ui', 'analytics'],
      dependencies: [],
      progress: 0,
      delayRisk: 'none',
      comments: [],
      createdAt: daysFromNowISO(-1, 15, 0),
      updatedAt: daysFromNowISO(-1, 15, 0)
    },
    {
      id: '22',
      title: 'Add structured request tracing headers to gateway',
      description: 'Propagate X-Request-Id across internal Express services for audit correlation.',
      projectName: 'CloudBridge',
      assignedTo: '5',
      assignedBy: '2',
      department: 'Engineering',
      priority: 'medium',
      status: 'pending',
      startDate: daysFromNowYMD(-1),
      deadline: daysFromNowYMD(16),
      estimatedHours: 6,
      actualHours: null,
      tags: ['observability', 'cloudbridge'],
      dependencies: [],
      progress: 0,
      delayRisk: 'none',
      comments: [],
      createdAt: daysFromNowISO(-1, 16, 0),
      updatedAt: daysFromNowISO(-1, 16, 0)
    },

    // --- Balanced & Available Staff + Admin/Manager Personal Tasks ---
    {
      id: '23',
      title: 'Review Q4 board operational readiness pack',
      description: 'Consolidate delivery health, compliance coverage, and FinTrack launch readiness for board briefing.',
      projectName: 'Nexora Flow',
      assignedTo: '1',
      assignedBy: '1',
      department: 'Executive Management',
      priority: 'high',
      status: 'in-progress',
      startDate: daysFromNowYMD(-3),
      deadline: daysFromNowYMD(5),
      estimatedHours: 6,
      actualHours: 3,
      tags: ['executive', 'board'],
      dependencies: [],
      progress: 55,
      delayRisk: 'none',
      comments: [],
      createdAt: daysFromNowISO(-3, 9, 0),
      updatedAt: daysFromNowISO(-1, 18, 0)
    },
    {
      id: '24',
      title: 'Sign off Engineering Q1 hiring headcount plan',
      description: 'Finalize role levels and interview panel assignments for Senior Backend and DevOps openings.',
      projectName: 'CloudBridge',
      assignedTo: '2',
      assignedBy: '1',
      department: 'Engineering',
      priority: 'medium',
      status: 'in-review',
      startDate: daysFromNowYMD(-4),
      deadline: daysFromNowYMD(6),
      estimatedHours: 4,
      actualHours: 3,
      tags: ['hiring', 'engineering'],
      dependencies: [],
      progress: 80,
      delayRisk: 'none',
      comments: [],
      createdAt: daysFromNowISO(-4, 14, 0),
      updatedAt: daysFromNowISO(-1, 10, 0)
    },
    {
      id: '25',
      title: 'Configure CloudBridge EKS cluster autoscaler thresholds',
      description: 'Tune horizontal pod autoscaling policies ahead of NammaFin wave-4 cutover.',
      projectName: 'CloudBridge',
      assignedTo: '6',
      assignedBy: '2',
      department: 'Engineering',
      priority: 'medium',
      status: 'in-progress',
      startDate: daysFromNowYMD(-2),
      deadline: daysFromNowYMD(10),
      estimatedHours: 6,
      actualHours: 2,
      tags: ['kubernetes', 'cloudbridge'],
      dependencies: ['3'],
      progress: 35,
      delayRisk: 'none',
      comments: [],
      createdAt: daysFromNowISO(-2, 10, 0),
      updatedAt: daysFromNowISO(-1, 14, 0)
    },
    {
      id: '26',
      title: 'Design Nexora Analytics executive summary cards',
      description: 'Create high-contrast KPI card layouts and export states in Figma.',
      projectName: 'Nexora Analytics',
      assignedTo: '9',
      assignedBy: '8',
      department: 'Product & Design',
      priority: 'medium',
      status: 'in-progress',
      startDate: daysFromNowYMD(-3),
      deadline: daysFromNowYMD(8),
      estimatedHours: 8,
      actualHours: 5,
      tags: ['design', 'analytics'],
      dependencies: [],
      progress: 65,
      delayRisk: 'none',
      comments: [],
      createdAt: daysFromNowISO(-3, 10, 30),
      updatedAt: daysFromNowISO(-1, 16, 0)
    },
    {
      id: '27',
      title: 'Follow up on AI Acceptable Use policy acknowledgments',
      description: 'Coordinate reminders for remaining staff who have not acknowledged the updated AI policy.',
      projectName: 'Nexora Flow',
      assignedTo: '16',
      assignedBy: '13',
      department: 'Operations & Customer Success',
      priority: 'medium',
      status: 'pending',
      startDate: daysFromNowYMD(-1),
      deadline: daysFromNowYMD(5),
      estimatedHours: 4,
      actualHours: null,
      tags: ['compliance', 'policy'],
      dependencies: [],
      progress: 0,
      delayRisk: 'none',
      comments: [],
      createdAt: daysFromNowISO(-1, 11, 0),
      updatedAt: daysFromNowISO(-1, 11, 0)
    },
    {
      id: '28',
      title: 'Resolve production payment webhook retry spike',
      description: 'Unassigned high-priority triage item: inspect webhook retry backoff errors reported in alert queue.',
      projectName: 'Nexora Flow',
      assignedTo: null,
      assignedBy: '2',
      department: 'Engineering',
      priority: 'high',
      status: 'pending',
      startDate: daysFromNowYMD(-1),
      deadline: daysFromNowYMD(2),
      estimatedHours: 6,
      actualHours: null,
      tags: ['webhooks', 'unassigned', 'triage'],
      dependencies: [],
      progress: 0,
      delayRisk: 'high',
      comments: [],
      createdAt: daysFromNowISO(-1, 17, 0),
      updatedAt: daysFromNowISO(-1, 17, 0)
    }
  ];

  // 3. Employees (reconciled performance counts from actual tasks!)
  const employees = staffSpecs.map((s, idx) => {
    const emailName = s.name.toLowerCase().replace(/[^a-z]+/g, '.').replace(/^\.|\.$/g, '');
    const myTasks = tasks.filter((t) => String(t.assignedTo) === s.id);
    const completedTasks = myTasks.filter((t) => t.status === 'completed').length;
    const pendingTasks = myTasks.filter((t) => t.status !== 'completed' && t.status !== 'cancelled').length;
    const overdueTasks = myTasks.filter(
      (t) =>
        t.status !== 'completed' &&
        t.status !== 'cancelled' &&
        (t.status === 'overdue' || (t.deadline && new Date(t.deadline).getTime() < Date.now()))
    ).length;

    return {
      id: s.id,
      userId: s.id,
      employeeId: `NX${String(idx + 1).padStart(4, '0')}`,
      name: s.name,
      email: `${emailName}@nexoratech.in`,
      department: s.department,
      position: s.position,
      phone: `+91 98450 ${String(10101 + idx).padStart(5, '0')}`,
      joinDate: s.joinDate,
      managerId: s.managerId,
      employmentType: 'Permanent',
      workLocation: s.location,
      salary: s.salary,
      salaryCurrency: 'INR',
      status: s.status,
      skills: s.skills,
      assignedProjects: s.projects,
      avatarInitials: s.name.split(' ').map((p) => p[0]).join('').slice(0, 2),
      performance: {
        rating: s.rating,
        completedTasks,
        pendingTasks,
        overdueTasks
      },
      seedSource: 'nexora-v2',
      createdAt: new Date(s.joinDate).toISOString(),
      updatedAt: nowISO
    };
  });

  // 4. Departments (5 realistic departments matching actual heads & counts)
  const deptSpecs = [
    { id: 'DPT-EXEC', name: 'Executive Management', headId: '1', budget: 4800000, description: 'Corporate strategy, board reporting, and executive governance', activeProjects: ['Nexora Flow', 'CloudBridge'] },
    { id: 'DPT-ENG', name: 'Engineering', headId: '2', budget: 12500000, description: 'Core platform delivery, cloud infrastructure, and API engineering', activeProjects: ['Nexora Flow', 'CloudBridge', 'FinTrack'] },
    { id: 'DPT-PROD', name: 'Product & Design', headId: '8', budget: 6400000, description: 'Product strategy, UX design systems, and business intelligence requirements', activeProjects: ['Nexora Analytics', 'Nexora Flow'] },
    { id: 'DPT-QA', name: 'Quality Assurance', headId: '11', budget: 4200000, description: 'Release assurance, automated regression suites, and SLA validation', activeProjects: ['FinTrack', 'Nexora Flow'] },
    { id: 'DPT-OPS', name: 'Operations & Customer Success', headId: '13', budget: 5100000, description: 'Customer onboarding, support escalations, and compliance operations', activeProjects: ['Customer Onboarding Automation', 'CloudBridge'] }
  ];

  const departments = deptSpecs.map((d) => {
    const head = employees.find((e) => e.id === d.headId);
    return {
      id: d.id,
      name: d.name,
      departmentHead: head.name,
      departmentHeadId: head.id,
      employeeCount: employees.filter((e) => e.department === d.name).length,
      budget: d.budget,
      description: d.description,
      activeProjects: d.activeProjects,
      seedSource: 'nexora-v2',
      createdAt: daysFromNowISO(-120),
      updatedAt: nowISO
    };
  });

  // 5. Projects (5 distinct projects covering at-risk, approaching deadline, on-track, early build, completed)
  const projectSpecs = [
    {
      id: 'PRJ-001',
      name: 'Nexora Flow',
      description: 'Enterprise workflow automation engine and partner webhook platform.',
      pmId: '2',
      assignedIds: ['2', '3', '4', '9', '12'],
      startDate: daysFromNowYMD(-110),
      targetCompletionDate: daysFromNowYMD(45),
      actualCompletionDate: null,
      budget: 1800000,
      actualExpenditure: 1240000,
      status: 'In Progress',
      priority: 'High',
      completionPercentage: 68,
      milestones: [
        { name: 'Architecture & RBAC freeze', status: 'Completed', dueDate: daysFromNowYMD(-40) },
        { name: 'Staging OAuth stabilization', status: 'In Progress', dueDate: daysFromNowYMD(5) },
        { name: 'Partner webhook GA', status: 'In Progress', dueDate: daysFromNowYMD(45) }
      ],
      dependencies: ['OAuth token rotation fix (#8)'],
      risks: ['Staging OAuth refresh failures', 'Webhook burst queue saturation'],
      clientOrStakeholder: 'Internal - Platform Division',
      recentActivity: 'OAuth refresh race isolated; webhook queue optimization queued'
    },
    {
      id: 'PRJ-002',
      name: 'FinTrack',
      description: 'Internal finance ledger, GST validation, and TDS reconciliation platform.',
      pmId: '11',
      assignedIds: ['4', '10', '11', '12', '3'],
      startDate: daysFromNowYMD(-95),
      targetCompletionDate: daysFromNowYMD(10),
      actualCompletionDate: null,
      status: 'Testing',
      priority: 'Critical',
      completionPercentage: 84,
      milestones: [
        { name: 'GST invoice validation', status: 'Completed', dueDate: daysFromNowYMD(-12) },
        { name: 'TDS credit-note edge cases', status: 'In Progress', dueDate: daysFromNowYMD(2) },
        { name: 'Release candidate sign-off', status: 'In Progress', dueDate: daysFromNowYMD(10) }
      ],
      dependencies: ['TDS rounding fix (#9)', 'Playwright regression (#10)'],
      risks: ['Approaching 10-day release deadline', 'QA regression blocked on TDS rounding bug'],
      clientOrStakeholder: 'Internal - Finance & Audit',
      recentActivity: 'GST tests passed; regression suite awaiting TDS patch'
    },
    {
      id: 'PRJ-003',
      name: 'CloudBridge',
      description: 'Multi-region AWS cloud migration and Kubernetes modernization program.',
      pmId: '2',
      assignedIds: ['2', '5', '6', '14'],
      startDate: daysFromNowYMD(-85),
      targetCompletionDate: daysFromNowYMD(55),
      actualCompletionDate: null,
      status: 'In Progress',
      priority: 'High',
      completionPercentage: 60,
      milestones: [
        { name: 'Landing zone VPC provisioning', status: 'Completed', dueDate: daysFromNowYMD(-42) },
        { name: 'Redis session cutover', status: 'In Progress', dueDate: daysFromNowYMD(3) },
        { name: 'EKS production wave 4', status: 'In Progress', dueDate: daysFromNowYMD(55) }
      ],
      dependencies: ['Client maintenance window approval'],
      risks: ['Redis session cutover running slightly behind target'],
      clientOrStakeholder: 'NammaFin Services Pvt Ltd',
      recentActivity: 'Landing zone verified; EKS autoscaler tuning underway'
    },
    {
      id: 'PRJ-004',
      name: 'Nexora Analytics',
      description: 'Executive business intelligence, department KPIs, and operational reporting cockpit.',
      pmId: '8',
      assignedIds: ['8', '9', '10', '5'],
      startDate: daysFromNowYMD(-50),
      targetCompletionDate: daysFromNowYMD(90),
      actualCompletionDate: null,
      status: 'In Progress',
      priority: 'Medium',
      completionPercentage: 42,
      milestones: [
        { name: 'Semantic KPI dictionary', status: 'Completed', dueDate: daysFromNowYMD(-31) },
        { name: 'Department velocity API', status: 'In Progress', dueDate: daysFromNowYMD(15) },
        { name: 'Executive cockpit launch', status: 'In Progress', dueDate: daysFromNowYMD(90) }
      ],
      dependencies: ['Department velocity API (#20)'],
      risks: ['Mobile chart responsiveness polish'],
      clientOrStakeholder: 'Internal - Executive Leadership',
      recentActivity: 'KPI dictionary signed off; Figma dashboard screens in review'
    },
    {
      id: 'PRJ-005',
      name: 'Customer Onboarding Automation',
      description: 'Automated enterprise client kickoff workflows, SLA checklists, and QBR playbooks.',
      pmId: '13',
      assignedIds: ['13', '14', '15', '16'],
      startDate: daysFromNowYMD(-100),
      targetCompletionDate: daysFromNowYMD(-18),
      actualCompletionDate: daysFromNowYMD(-20),
      status: 'Completed',
      priority: 'Medium',
      completionPercentage: 100,
      milestones: [
        { name: 'Checklist webhook rollout', status: 'Completed', dueDate: daysFromNowYMD(-75) },
        { name: 'QBR playbook sign-off', status: 'Completed', dueDate: daysFromNowYMD(-52) },
        { name: 'General rollout', status: 'Completed', dueDate: daysFromNowYMD(-20) }
      ],
      dependencies: [],
      risks: [],
      clientOrStakeholder: 'Internal - Operations & CS',
      recentActivity: 'Completed ahead of target date across all onboarding pods'
    }
  ];

  const projects = projectSpecs.map((p) => {
    const pm = employees.find((e) => e.id === p.pmId);
    return {
      id: p.id,
      name: p.name,
      description: p.description,
      projectManagerId: p.pmId,
      projectManager: pm.name,
      assignedEmployees: p.assignedIds.map((id) => employees.find((e) => e.id === id)?.name).filter(Boolean),
      assignedEmployeeIds: p.assignedIds,
      startDate: p.startDate,
      targetCompletionDate: p.targetCompletionDate,
      actualCompletionDate: p.actualCompletionDate,
      budget: p.budget,
      actualExpenditure: p.actualExpenditure,
      status: p.status,
      priority: p.priority,
      completionPercentage: p.completionPercentage,
      milestones: p.milestones,
      dependencies: p.dependencies,
      risks: p.risks,
      clientOrStakeholder: p.clientOrStakeholder,
      recentActivity: p.recentActivity,
      seedSource: 'nexora-v2',
      createdAt: new Date(p.startDate).toISOString(),
      updatedAt: nowISO
    };
  });

  // 6. Teams (4 focused cross-functional teams with enriched member names)
  const teamSpecs = [
    {
      id: 'TEAM-001',
      name: 'Nexora Flow Delivery',
      description: 'Core platform delivery squad building workflow automation and RBAC hardening.',
      managerId: '2',
      members: [
        { userId: '3', role: 'lead' },
        { userId: '4', role: 'member' },
        { userId: '9', role: 'contributor' },
        { userId: '12', role: 'contributor' }
      ]
    },
    {
      id: 'TEAM-002',
      name: 'CloudBridge Infrastructure',
      description: 'Cloud migration, EKS autoscaling, and Redis session resilience team.',
      managerId: '2',
      members: [
        { userId: '6', role: 'lead' },
        { userId: '5', role: 'member' },
        { userId: '7', role: 'member' }
      ]
    },
    {
      id: 'TEAM-003',
      name: 'FinTrack Release Readiness',
      description: 'Cross-functional QA, backend, and BA squad driving the FinTrack December release.',
      managerId: '11',
      members: [
        { userId: '12', role: 'lead' },
        { userId: '4', role: 'contributor' },
        { userId: '10', role: 'member' }
      ]
    },
    {
      id: 'TEAM-004',
      name: 'Customer Onboarding & Operations',
      description: 'Enterprise client onboarding, SLA response, and policy compliance operations.',
      managerId: '13',
      members: [
        { userId: '14', role: 'lead' },
        { userId: '15', role: 'member' },
        { userId: '16', role: 'member' }
      ]
    }
  ];

  const teams = teamSpecs.map((t) => {
    const mgr = employees.find((e) => e.id === t.managerId);
    return {
      id: t.id,
      name: t.name,
      description: t.description,
      managerId: t.managerId,
      managerName: mgr.name,
      members: t.members.map((m) => ({
        userId: m.userId,
        name: employees.find((e) => e.id === m.userId)?.name || `User ${m.userId}`,
        role: m.role,
        joinedAt: daysFromNowISO(-90, 9, 0)
      })),
      seedSource: 'nexora-v2',
      createdAt: daysFromNowISO(-90, 9, 0),
      updatedAt: nowISO
    };
  });

  // 7. Meetings (7 realistic meetings: 2 completed with summaries/actionItems, 2 tomorrow, 3 upcoming)
  const meetings = [
    {
      id: '1',
      title: 'Weekly Executive & Management Review',
      description: 'Cross-department review of FinTrack release readiness, Nexora Flow blockers, and Q4 hiring.',
      date: daysFromNowYMD(-5),
      startTime: '10:00',
      endTime: '11:00',
      timeZone: 'Asia/Kolkata',
      location: 'Bellandur HQ - Boardroom A',
      organizer: '1',
      participants: ['1', '2', '8', '11', '13'],
      agenda: ['FinTrack release blockers', 'Engineering workload balance', 'Compliance policy completion'],
      notes: 'Leadership prioritized FinTrack TDS fix (#9) and assigned QA regression follow-up to Neha Reddy. Engineering Manager Rohan Iyer flagged Ananya Menon workload overload.',
      aiSummary: 'Management aligned on unblocking FinTrack release within 48 hours and rebalancing non-critical Nexora Flow tasks away from Ananya Menon.',
      actionItems: [
        { id: 'AI-MTG-1', title: 'Complete FinTrack TDS rounding fix (#9)', ownerUserId: '4', ownerName: 'Kabir Sethi', dueDate: daysFromNowYMD(-2), priority: 'high', status: 'pending' },
        { id: 'AI-MTG-2', title: 'Publish Q4 budget approval for Engineering tooling', ownerUserId: '1', ownerName: 'Arjun Rao', dueDate: daysFromNowYMD(-3), priority: 'medium', status: 'completed' }
      ],
      status: 'completed',
      meetingLink: null,
      syncStatus: 'PENDING',
      seedSource: 'nexora-v2',
      createdAt: daysFromNowISO(-10, 9, 0),
      updatedAt: daysFromNowISO(-5, 11, 15)
    },
    {
      id: '2',
      title: 'Engineering Architecture & Incident Postmortem',
      description: 'Management and senior engineering review of staging OAuth loop and webhook throughput.',
      date: daysFromNowYMD(-2),
      startTime: '15:00',
      endTime: '16:00',
      timeZone: 'Asia/Kolkata',
      location: 'Virtual',
      organizer: '2',
      participants: ['2', '3', '4', '5', '6'],
      agenda: ['OAuth token refresh race', 'Webhook dead-letter queue', 'Redis session cutover'],
      notes: 'Confirmed root cause in concurrent refresh calls. Ananya Menon owns the staging patch; Karthik Jain will verify EKS autoscaling limits.',
      aiSummary: 'Root cause of OAuth 401 refresh failure identified; staging patch and Redis session cutover scheduled for immediate verification.',
      actionItems: [
        { id: 'AI-MTG-3', title: 'Ship staging OAuth refresh mutex patch', ownerUserId: '3', ownerName: 'Ananya Menon', dueDate: daysFromNowYMD(1), priority: 'high', status: 'pending' },
        { id: 'AI-MTG-4', title: 'Validate EKS cluster autoscaler staging metrics', ownerUserId: '6', ownerName: 'Karthik Jain', dueDate: daysFromNowYMD(3), priority: 'medium', status: 'pending' }
      ],
      status: 'completed',
      meetingLink: null,
      syncStatus: 'PENDING',
      seedSource: 'nexora-v2',
      createdAt: daysFromNowISO(-6, 10, 0),
      updatedAt: daysFromNowISO(-2, 16, 10)
    },
    {
      id: '3',
      title: 'FinTrack Release Go / No-Go Checkpoint',
      description: 'Verify TDS fix readiness and schedule final Playwright regression cycle.',
      date: daysFromNowYMD(1),
      startTime: '10:00',
      endTime: '11:00',
      timeZone: 'Asia/Kolkata',
      location: 'Bellandur HQ - Conference Room 2',
      organizer: '11',
      participants: ['11', '12', '4', '10', '2'],
      agenda: ['TDS fix verification', 'Regression suite window', 'Finance sign-off'],
      notes: '',
      status: 'scheduled',
      meetingLink: null,
      syncStatus: 'PENDING',
      seedSource: 'nexora-v2',
      createdAt: daysFromNowISO(-3, 12, 0),
      updatedAt: nowISO
    },
    {
      id: '4',
      title: 'Engineering Sprint Standup & Workload Rebalance',
      description: 'Review overdue tasks and redistribute lower-priority Nexora Flow items.',
      date: daysFromNowYMD(1),
      startTime: '14:30',
      endTime: '15:15',
      timeZone: 'Asia/Kolkata',
      location: 'Virtual',
      organizer: '2',
      participants: ['2', '3', '4', '5', '6'],
      agenda: ['Overdue deliverables', 'Task rebalancing', 'CloudBridge Redis cutover'],
      notes: '',
      status: 'scheduled',
      meetingLink: null,
      syncStatus: 'PENDING',
      seedSource: 'nexora-v2',
      createdAt: daysFromNowISO(-2, 14, 0),
      updatedAt: nowISO
    },
    {
      id: '5',
      title: 'Nexora Analytics UX & Metric Alignment',
      description: 'Review Figma cockpit prototypes and department velocity API contract.',
      date: daysFromNowYMD(3),
      startTime: '11:30',
      endTime: '12:30',
      timeZone: 'Asia/Kolkata',
      location: 'Bellandur HQ - Design Studio',
      organizer: '8',
      participants: ['8', '9', '10', '5'],
      agenda: ['Executive KPI cards', 'Department filters', 'Export formats'],
      notes: '',
      status: 'scheduled',
      meetingLink: null,
      syncStatus: 'PENDING',
      seedSource: 'nexora-v2',
      createdAt: daysFromNowISO(-2, 16, 0),
      updatedAt: nowISO
    },
    {
      id: '6',
      title: 'Operations SLA & Policy Compliance Check-in',
      description: 'Track customer support SLA metrics and AI Acceptable Use policy acknowledgments.',
      date: daysFromNowYMD(4),
      startTime: '16:00',
      endTime: '16:45',
      timeZone: 'Asia/Kolkata',
      location: 'Virtual',
      organizer: '13',
      participants: ['13', '14', '15', '16', '1'],
      agenda: ['Support SLA attainment', 'Policy acknowledgment reminders', 'Onboarding QBRs'],
      notes: '',
      status: 'scheduled',
      meetingLink: null,
      syncStatus: 'PENDING',
      seedSource: 'nexora-v2',
      createdAt: daysFromNowISO(-1, 11, 0),
      updatedAt: nowISO
    },
    {
      id: '7',
      title: 'Q4 Leadership Operations Briefing',
      description: 'Executive sync with all department managers on year-end delivery targets.',
      date: daysFromNowYMD(7),
      startTime: '10:30',
      endTime: '11:30',
      timeZone: 'Asia/Kolkata',
      location: 'Bellandur HQ - Boardroom A',
      organizer: '1',
      participants: ['1', '2', '8', '11', '13'],
      agenda: ['FinTrack launch retrospective', 'CloudBridge wave 4', 'Q1 hiring roadmap'],
      notes: '',
      status: 'scheduled',
      meetingLink: null,
      syncStatus: 'PENDING',
      seedSource: 'nexora-v2',
      createdAt: daysFromNowISO(-1, 15, 0),
      updatedAt: nowISO
    }
  ];

  // 8. Compliance Policies (5 clear policies with realistic coverage + open gap on AI policy)
  const allIds = employees.map((e) => e.id);
  const compliance = [
    {
      id: '1',
      title: 'Information Security Policy',
      description: 'Access control, credential hygiene, and security incident reporting standards.',
      category: 'Security',
      content: 'All Nexora Technologies personnel must use MFA, rotate access credentials per policy, and report suspected incidents within 2 hours.',
      version: '2.1',
      effectiveDate: '2026-01-15',
      expiryDate: '2027-01-15',
      status: 'active',
      requiresAcknowledgment: true,
      acknowledgedBy: allIds.filter((id) => id !== '7'),
      seedSource: 'nexora-v2',
      createdAt: daysFromNowISO(-120),
      updatedAt: nowISO
    },
    {
      id: '2',
      title: 'Employee Code of Conduct',
      description: 'Workplace ethics, collaboration standards, and conflict-of-interest rules.',
      category: 'HR',
      content: 'Employees must uphold respectful collaboration, protect confidential client data, and disclose potential conflicts of interest.',
      version: '2.0',
      effectiveDate: '2026-01-01',
      expiryDate: null,
      status: 'active',
      requiresAcknowledgment: true,
      acknowledgedBy: [...allIds],
      seedSource: 'nexora-v2',
      createdAt: daysFromNowISO(-120),
      updatedAt: nowISO
    },
    {
      id: '3',
      title: 'Data Privacy & Protection Policy',
      description: 'Handling customer and employee PII under applicable privacy standards.',
      category: 'Legal',
      content: 'Personal data may only be accessed for authorized operational duties and must never be exported to unapproved storage.',
      version: '1.4',
      effectiveDate: '2026-03-01',
      expiryDate: null,
      status: 'active',
      requiresAcknowledgment: true,
      acknowledgedBy: allIds.filter((id) => !['5', '15'].includes(id)),
      seedSource: 'nexora-v2',
      createdAt: daysFromNowISO(-100),
      updatedAt: nowISO
    },
    {
      id: '4',
      title: 'Incident Response Procedure',
      description: 'Escalation matrix, containment steps, and postmortem SLA requirements.',
      category: 'Security',
      content: 'Severity-1 incidents require immediate triage channel activation, executive notification within 30 minutes, and postmortem within 48 hours.',
      version: '1.2',
      effectiveDate: '2026-04-10',
      expiryDate: null,
      status: 'active',
      requiresAcknowledgment: true,
      acknowledgedBy: allIds.filter((id) => !['7', '10', '15'].includes(id)),
      seedSource: 'nexora-v2',
      createdAt: daysFromNowISO(-90),
      updatedAt: nowISO
    },
    {
      id: '5',
      title: 'AI Acceptable Use Policy',
      description: 'Responsible internal use of AI assistants, data grounding, and human confirmation.',
      category: 'Technology',
      content: 'Company secrets, payroll records, and raw customer credentials must never be shared with unauthorized third-party AI tools.',
      version: '1.0',
      effectiveDate: daysFromNowYMD(-20),
      expiryDate: '2027-12-31',
      status: 'active',
      requiresAcknowledgment: true,
      acknowledgedBy: ['1', '2', '8', '11', '13', '16'],
      seedSource: 'nexora-v2',
      createdAt: daysFromNowISO(-20),
      updatedAt: nowISO
    }
  ];

  // 9. Interviews (5 candidates covering scheduled, completed w/ feedback, pending decision, rejected)
  const interviews = [
    {
      id: '1',
      candidateName: 'Rohan Kulkarni',
      candidateEmail: 'rohan.kulkarni@example.test',
      position: 'Senior Backend Engineer',
      department: 'Engineering',
      date: daysFromNowYMD(-4),
      time: '11:00',
      interviewers: ['2', '4'],
      interviewType: 'technical',
      status: 'completed',
      resumeLink: null,
      notes: 'Strong distributed systems design and PostgreSQL indexing depth.',
      feedback: [{ reviewerId: '2', rating: 5, recommendation: 'Strong Hire', comments: 'Great ownership and clear architectural tradeoffs.' }],
      aiScore: 89,
      decision: 'advance',
      seedSource: 'nexora-v2',
      createdAt: daysFromNowISO(-10),
      updatedAt: daysFromNowISO(-4, 12, 30)
    },
    {
      id: '2',
      candidateName: 'Naina Deshpande',
      candidateEmail: 'naina.deshpande@example.test',
      position: 'Senior QA Automation Engineer',
      department: 'Quality Assurance',
      date: daysFromNowYMD(-2),
      time: '14:30',
      interviewers: ['11', '12'],
      interviewType: 'technical',
      status: 'completed',
      resumeLink: null,
      notes: 'Solid Playwright CI pipeline design; awaiting final decision.',
      feedback: [{ reviewerId: '11', rating: 4, recommendation: 'Hire', comments: 'Strong API and E2E testing discipline.' }],
      aiScore: 84,
      decision: null,
      seedSource: 'nexora-v2',
      createdAt: daysFromNowISO(-8),
      updatedAt: daysFromNowISO(-2, 16, 0)
    },
    {
      id: '3',
      candidateName: 'Vivek Subramanian',
      candidateEmail: 'vivek.s@example.test',
      position: 'DevOps Engineer',
      department: 'Engineering',
      date: daysFromNowYMD(2),
      time: '10:30',
      interviewers: ['2', '6'],
      interviewType: 'technical',
      status: 'scheduled',
      resumeLink: null,
      notes: 'Kubernetes & Terraform background.',
      feedback: [],
      aiScore: 76,
      decision: null,
      seedSource: 'nexora-v2',
      createdAt: daysFromNowISO(-3),
      updatedAt: nowISO
    },
    {
      id: '4',
      candidateName: 'Aarohi Joshi',
      candidateEmail: 'aarohi.j@example.test',
      position: 'Product Designer',
      department: 'Product & Design',
      date: daysFromNowYMD(4),
      time: '15:00',
      interviewers: ['8', '9'],
      interviewType: 'culture',
      status: 'scheduled',
      resumeLink: null,
      notes: 'Portfolio walkthrough for enterprise analytics dashboards.',
      feedback: [],
      aiScore: 72,
      decision: null,
      seedSource: 'nexora-v2',
      createdAt: daysFromNowISO(-2),
      updatedAt: nowISO
    },
    {
      id: '5',
      candidateName: 'Neel Chatterjee',
      candidateEmail: 'neel.c@example.test',
      position: 'Support Specialist',
      department: 'Operations & Customer Success',
      date: daysFromNowYMD(-9),
      time: '16:00',
      interviewers: ['13', '14'],
      interviewType: 'culture',
      status: 'rejected',
      resumeLink: null,
      notes: 'Lacked B2B SaaS incident escalation experience.',
      feedback: [{ reviewerId: '13', rating: 2, recommendation: 'No Hire', comments: 'Insufficient SQL troubleshooting depth.' }],
      aiScore: 46,
      decision: 'reject',
      seedSource: 'nexora-v2',
      createdAt: daysFromNowISO(-14),
      updatedAt: daysFromNowISO(-9, 17, 0)
    }
  ];

  // 10. Alerts (6 realistic active & resolved operational alerts)
  const alerts = [
    {
      id: '1',
      type: 'PROJECT_RISK',
      severity: 'high',
      priority: 'high',
      title: 'FinTrack Release Blocker: TDS Rounding Regression',
      message: 'Task #9 is overdue by 3 days and blocks QA regression suite (#10) ahead of the 10-day FinTrack target release.',
      userId: '11',
      department: 'Quality Assurance',
      createdBy: '11',
      createdByName: 'Neha Reddy',
      createdByRole: 'manager',
      metadata: { projectName: 'FinTrack', taskId: '9' },
      status: 'active',
      acknowledged: false,
      acknowledgedBy: null,
      acknowledgedAt: null,
      resolvedAt: null,
      seedSource: 'nexora-v2',
      createdAt: daysFromNowISO(-2, 9, 30),
      updatedAt: nowISO
    },
    {
      id: '2',
      type: 'TASK_DELAY_RISK',
      severity: 'high',
      priority: 'high',
      title: 'Staging OAuth Refresh Failure Exceeded Deadline',
      message: 'Task #8 (Nexora Flow) passed deadline and is blocking downstream webhook throughput optimization (#11).',
      userId: '3',
      department: 'Engineering',
      createdBy: '2',
      createdByName: 'Rohan Iyer',
      createdByRole: 'manager',
      metadata: { projectName: 'Nexora Flow', taskId: '8' },
      status: 'active',
      acknowledged: true,
      acknowledgedBy: '2',
      acknowledgedAt: daysFromNowISO(-1, 10, 0),
      resolvedAt: null,
      seedSource: 'nexora-v2',
      createdAt: daysFromNowISO(-3, 14, 0),
      updatedAt: daysFromNowISO(-1, 10, 0)
    },
    {
      id: '3',
      type: 'WORKLOAD_OVERLOAD',
      severity: 'medium',
      priority: 'medium',
      title: 'Workload Overload Detected: Ananya Menon',
      message: 'Ananya Menon carries 8 active tasks (~52 estimated hours) across Nexora Flow and FinTrack.',
      userId: '3',
      department: 'Engineering',
      createdBy: '2',
      createdByName: 'Rohan Iyer',
      createdByRole: 'manager',
      metadata: { activeTasks: 8, estimatedHours: 52 },
      status: 'active',
      acknowledged: false,
      acknowledgedBy: null,
      acknowledgedAt: null,
      resolvedAt: null,
      seedSource: 'nexora-v2',
      createdAt: daysFromNowISO(-1, 11, 0),
      updatedAt: nowISO
    },
    {
      id: '4',
      type: 'COMPLIANCE_ISSUE',
      severity: 'medium',
      priority: 'medium',
      title: 'AI Acceptable Use Policy Below 80% Acknowledgment',
      message: '6 of 16 staff members have acknowledged the new AI Acceptable Use Policy; 10 acknowledgments pending.',
      userId: null,
      department: 'all',
      createdBy: '1',
      createdByName: 'Arjun Rao',
      createdByRole: 'admin',
      metadata: { policyId: '5' },
      status: 'active',
      acknowledged: false,
      acknowledgedBy: null,
      acknowledgedAt: null,
      resolvedAt: null,
      seedSource: 'nexora-v2',
      createdAt: daysFromNowISO(-4, 15, 0),
      updatedAt: nowISO
    },
    {
      id: '5',
      type: 'OPS_ALERT',
      severity: 'low',
      priority: 'low',
      title: 'Diya Nair on Planned Leave This Week',
      message: 'Data Platform Engineer Diya Nair is currently on leave; route urgent ETL questions to Kabir Sethi.',
      userId: null,
      department: 'Engineering',
      createdBy: '2',
      createdByName: 'Rohan Iyer',
      createdByRole: 'manager',
      metadata: { employeeId: '7' },
      status: 'active',
      acknowledged: true,
      acknowledgedBy: '1',
      acknowledgedAt: daysFromNowISO(-2, 9, 0),
      resolvedAt: null,
      seedSource: 'nexora-v2',
      createdAt: daysFromNowISO(-3, 8, 30),
      updatedAt: daysFromNowISO(-2, 9, 0)
    },
    {
      id: '6',
      type: 'PERFORMANCE',
      severity: 'medium',
      priority: 'medium',
      title: 'Customer Onboarding Webhook Latency Resolved',
      message: 'Onboarding webhook retries stabilized after batch queue tuning during rollout.',
      userId: '14',
      department: 'Operations & Customer Success',
      createdBy: '13',
      createdByName: 'Swathi Prakash',
      createdByRole: 'manager',
      metadata: { projectName: 'Customer Onboarding Automation' },
      status: 'resolved',
      acknowledged: true,
      acknowledgedBy: '13',
      acknowledgedAt: daysFromNowISO(-22, 10, 0),
      resolvedAt: daysFromNowISO(-21, 16, 0),
      seedSource: 'nexora-v2',
      createdAt: daysFromNowISO(-23, 9, 0),
      updatedAt: daysFromNowISO(-21, 16, 0)
    }
  ];

  // 11. Notifications (18 realistic read & unread notifications across key roles)
  const notifications = [
    { id: 'NOT-0001', userId: '1', type: 'warning', category: 'alerts', priority: 'high', title: 'FinTrack release risk flagged', message: 'FinTrack target deadline is in 10 days with 1 overdue and 1 blocked task.', read: false, actionUrl: '/alerts', createdAt: daysFromNowISO(-1, 9, 30) },
    { id: 'NOT-0002', userId: '1', type: 'info', category: 'meeting', priority: 'normal', title: 'Upcoming Q4 Leadership Briefing', message: 'Q4 Leadership Operations Briefing scheduled in 7 days at 10:30.', read: true, actionUrl: '/meetings', createdAt: daysFromNowISO(-2, 14, 0) },
    { id: 'NOT-0003', userId: '2', type: 'warning', category: 'task', priority: 'high', title: 'Engineering overdue task alert', message: 'Task #8 ("Fix OAuth token refresh failure in staging") requires attention.', read: false, actionUrl: '/tasks', createdAt: daysFromNowISO(-1, 10, 15) },
    { id: 'NOT-0004', userId: '2', type: 'info', category: 'meeting', priority: 'normal', title: 'Tomorrow: Engineering Sprint Standup', message: 'Scheduled tomorrow at 14:30 (Virtual).', read: false, actionUrl: '/meetings', createdAt: daysFromNowISO(0, 8, 30) },
    { id: 'NOT-0005', userId: '2', type: 'info', category: 'task', priority: 'normal', title: 'Hiring plan pending review', message: 'Task #24 ("Sign off Engineering Q1 hiring headcount plan") is in review.', read: true, actionUrl: '/tasks', createdAt: daysFromNowISO(-3, 12, 0) },
    { id: 'NOT-0006', userId: '3', type: 'warning', category: 'task', priority: 'high', title: 'Task #12 due tomorrow', message: 'Audit production RBAC middleware across API endpoints is due in 24 hours.', read: false, actionUrl: '/tasks', createdAt: daysFromNowISO(0, 9, 0) },
    { id: 'NOT-0007', userId: '3', type: 'warning', category: 'compliance', priority: 'normal', title: 'Policy acknowledgment pending', message: 'Please review and acknowledge the AI Acceptable Use Policy.', read: false, actionUrl: '/compliance', createdAt: daysFromNowISO(-2, 11, 0) },
    { id: 'NOT-0008', userId: '3', type: 'info', category: 'meeting', priority: 'normal', title: 'Meeting invitation: Engineering Standup', message: 'Scheduled tomorrow at 14:30 with Rohan Iyer and Engineering team.', read: true, actionUrl: '/meetings', createdAt: daysFromNowISO(-2, 14, 15) },
    { id: 'NOT-0009', userId: '4', type: 'warning', category: 'task', priority: 'high', title: 'Task #9 overdue — FinTrack blocker', message: 'Verify FinTrack TDS reconciliation edge cases is overdue and blocks QA regression.', read: false, actionUrl: '/tasks', createdAt: daysFromNowISO(-1, 9, 45) },
    { id: 'NOT-0010', userId: '5', type: 'warning', category: 'task', priority: 'high', title: 'Task #18 overdue', message: 'Migrate CloudBridge client portal session store to Redis is past due.', read: false, actionUrl: '/tasks', createdAt: daysFromNowISO(-1, 10, 30) },
    { id: 'NOT-0011', userId: '6', type: 'info', category: 'team', priority: 'normal', title: 'Assigned to CloudBridge Infrastructure', message: 'You are listed as Lead on CloudBridge Infrastructure.', read: true, actionUrl: '/teams', createdAt: daysFromNowISO(-10, 9, 0) },
    { id: 'NOT-0012', userId: '8', type: 'info', category: 'meeting', priority: 'normal', title: 'Nexora Analytics UX Review scheduled', message: 'Meeting scheduled in 3 days at 11:30.', read: false, actionUrl: '/meetings', createdAt: daysFromNowISO(-1, 16, 0) },
    { id: 'NOT-0013', userId: '11', type: 'warning', category: 'alerts', priority: 'high', title: 'FinTrack regression blocked', message: 'Task #10 is blocked pending task #9 completion.', read: false, actionUrl: '/priority-queue', createdAt: daysFromNowISO(-1, 15, 15) },
    { id: 'NOT-0014', userId: '11', type: 'info', category: 'meeting', priority: 'normal', title: 'Tomorrow: FinTrack Go / No-Go Checkpoint', message: 'Scheduled tomorrow at 10:00 in Conference Room 2.', read: false, actionUrl: '/meetings', createdAt: daysFromNowISO(0, 8, 45) },
    { id: 'NOT-0015', userId: '12', type: 'info', category: 'task', priority: 'normal', title: 'FinTrack regression status updated', message: 'Task #10 marked blocked pending #9.', read: true, actionUrl: '/tasks', createdAt: daysFromNowISO(-1, 15, 20) },
    { id: 'NOT-0016', userId: '13', type: 'info', category: 'alerts', priority: 'normal', title: 'Onboarding project marked Completed', message: 'Customer Onboarding Automation achieved 100% completion.', read: true, actionUrl: '/analytics', createdAt: daysFromNowISO(-20, 17, 0) },
    { id: 'NOT-0017', userId: '14', type: 'info', category: 'compliance', priority: 'normal', title: 'Policy acknowledgment pending', message: 'AI Acceptable Use Policy requires your acknowledgment.', read: false, actionUrl: '/compliance', createdAt: daysFromNowISO(-3, 10, 0) },
    { id: 'NOT-0018', userId: '16', type: 'info', category: 'task', priority: 'normal', title: 'New task assigned (#27)', message: 'Follow up on AI Acceptable Use policy acknowledgments.', read: false, actionUrl: '/tasks', createdAt: daysFromNowISO(-1, 11, 5) }
  ];

  // 12. Audit Logs (16 realistic immutable history entries)
  const auditLogs = [
    { id: '1', action: 'USER_LOGIN', performedBy: '1', performedByName: 'Arjun Rao', targetResource: 'auth', targetId: '1', details: { email: 'arjun.rao@nexoratech.in' }, ipAddress: '10.20.4.12', timestamp: daysFromNowISO(0, 9, 15), createdAt: daysFromNowISO(0, 9, 15) },
    { id: '2', action: 'USER_LOGIN', performedBy: '2', performedByName: 'Rohan Iyer', targetResource: 'auth', targetId: '2', details: { email: 'rohan.iyer@nexoratech.in' }, ipAddress: '10.20.4.18', timestamp: daysFromNowISO(0, 9, 22), createdAt: daysFromNowISO(0, 9, 22) },
    { id: '3', action: 'TASK_CREATED', performedBy: '2', performedByName: 'Rohan Iyer', targetResource: 'tasks', targetId: '28', details: { title: 'Resolve production payment webhook retry spike' }, ipAddress: '10.20.4.18', timestamp: daysFromNowISO(-1, 17, 0), createdAt: daysFromNowISO(-1, 17, 0) },
    { id: '4', action: 'TASK_UPDATED', performedBy: '12', performedByName: 'Aman Choudhury', targetResource: 'tasks', targetId: '10', details: { status: 'blocked', dependency: '9' }, ipAddress: '10.20.4.41', timestamp: daysFromNowISO(-1, 15, 10), createdAt: daysFromNowISO(-1, 15, 10) },
    { id: '5', action: 'TASK_UPDATED', performedBy: '3', performedByName: 'Ananya Menon', targetResource: 'tasks', targetId: '8', details: { progress: 60 }, ipAddress: '10.20.4.27', timestamp: daysFromNowISO(-2, 18, 15), createdAt: daysFromNowISO(-2, 18, 15) },
    { id: '6', action: 'MEETING_CREATED', performedBy: '11', performedByName: 'Neha Reddy', targetResource: 'meetings', targetId: '3', details: { title: 'FinTrack Release Go / No-Go Checkpoint' }, ipAddress: '10.20.4.35', timestamp: daysFromNowISO(-3, 12, 0), createdAt: daysFromNowISO(-3, 12, 0) },
    { id: '7', action: 'MEETING_CREATED', performedBy: '2', performedByName: 'Rohan Iyer', targetResource: 'meetings', targetId: '4', details: { title: 'Engineering Sprint Standup & Workload Rebalance' }, ipAddress: '10.20.4.18', timestamp: daysFromNowISO(-2, 14, 0), createdAt: daysFromNowISO(-2, 14, 0) },
    { id: '8', action: 'POLICY_ACKNOWLEDGED', performedBy: '16', performedByName: 'Zoya Khan', targetResource: 'compliance', targetId: '5', details: { policyTitle: 'AI Acceptable Use Policy' }, ipAddress: '10.20.4.55', timestamp: daysFromNowISO(-4, 11, 20), createdAt: daysFromNowISO(-4, 11, 20) },
    { id: '9', action: 'POLICY_ACKNOWLEDGED', performedBy: '3', performedByName: 'Ananya Menon', targetResource: 'compliance', targetId: '1', details: { policyTitle: 'Information Security Policy' }, ipAddress: '10.20.4.27', timestamp: daysFromNowISO(-14, 10, 5), createdAt: daysFromNowISO(-14, 10, 5) },
    { id: '10', action: 'INTERVIEW_CREATED', performedBy: '2', performedByName: 'Rohan Iyer', targetResource: 'interviews', targetId: '3', details: { candidateName: 'Vivek Subramanian', position: 'DevOps Engineer' }, ipAddress: '10.20.4.18', timestamp: daysFromNowISO(-3, 10, 0), createdAt: daysFromNowISO(-3, 10, 0) },
    { id: '11', action: 'TASK_UPDATED', performedBy: '4', performedByName: 'Kabir Sethi', targetResource: 'tasks', targetId: '6', details: { status: 'completed', progress: 100 }, ipAddress: '10.20.4.29', timestamp: daysFromNowISO(-12, 17, 30), createdAt: daysFromNowISO(-12, 17, 30) },
    { id: '12', action: 'TASK_UPDATED', performedBy: '1', performedByName: 'Arjun Rao', targetResource: 'tasks', targetId: '5', details: { status: 'completed', progress: 100 }, ipAddress: '10.20.4.12', timestamp: daysFromNowISO(-22, 13, 0), createdAt: daysFromNowISO(-22, 13, 0) },
    { id: '13', action: 'TASK_UPDATED', performedBy: '10', performedByName: 'Aditi Sen', targetResource: 'tasks', targetId: '4', details: { status: 'completed', progress: 100 }, ipAddress: '10.20.4.31', timestamp: daysFromNowISO(-31, 18, 0), createdAt: daysFromNowISO(-31, 18, 0) },
    { id: '14', action: 'TASK_UPDATED', performedBy: '6', performedByName: 'Karthik Jain', targetResource: 'tasks', targetId: '3', details: { status: 'completed', progress: 100 }, ipAddress: '10.20.4.22', timestamp: daysFromNowISO(-42, 16, 0), createdAt: daysFromNowISO(-42, 16, 0) },
    { id: '15', action: 'TASK_UPDATED', performedBy: '15', performedByName: 'Ira Bhatt', targetResource: 'tasks', targetId: '2', details: { status: 'completed', progress: 100 }, ipAddress: '10.20.4.49', timestamp: daysFromNowISO(-52, 15, 0), createdAt: daysFromNowISO(-52, 15, 0) },
    { id: '16', action: 'TASK_UPDATED', performedBy: '14', performedByName: 'Nisha Fernandes', targetResource: 'tasks', targetId: '1', details: { status: 'completed', progress: 100 }, ipAddress: '10.20.4.48', timestamp: daysFromNowISO(-75, 17, 0), createdAt: daysFromNowISO(-75, 17, 0) }
  ];

  // 13. Starter AI Conversation (1 clean thread for Arjun Rao)
  const aiConversations = [
    {
      id: 'conv-seed-exec-1',
      userId: '1',
      title: 'Which projects are approaching their deadlines?',
      messages: [
        {
          id: 'msg-seed-1',
          role: 'user',
          content: 'Which projects are approaching their deadlines?',
          createdAt: daysFromNowISO(-1, 10, 0)
        },
        {
          id: 'msg-seed-2',
          role: 'assistant',
          content:
            `### Projects Approaching Deadlines (organization scope)\n` +
            `| Project | Target Deadline | Days Left | Progress | Overdue Tasks | PM |\n|---|---|---|---|---|---|\n` +
            `| **FinTrack** | ${daysFromNowYMD(10)} | 10d | 84% | 1 | Neha Reddy |\n` +
            `| **Nexora Flow** | ${daysFromNowYMD(45)} | 45d | 68% | 1 | Rohan Iyer |\n` +
            `| **CloudBridge** | ${daysFromNowYMD(55)} | 55d | 60% | 1 | Rohan Iyer |\n` +
            `| **Nexora Analytics** | ${daysFromNowYMD(90)} | 90d | 42% | 0 | Ishita Kapoor |\n\n` +
            `**Immediate Attention (≤ 30 days):** **FinTrack** (due ${daysFromNowYMD(10)}, 1 overdue task(s)).`,
          citations: [],
          links: [
            { label: 'Analytics & Projects', path: '/analytics' },
            { label: 'AI Priority Queue', path: '/priority-queue' }
          ],
          chart: null,
          suggestedFollowUps: ['Which projects are at risk?', 'Show me all overdue tasks'],
          intent: 'project_deadlines',
          provider: 'local-engine',
          model: 'centralops-grounded-v2',
          createdAt: daysFromNowISO(-1, 10, 0)
        }
      ],
      memoryContext: {
        lastEmployeeIds: [],
        lastTaskIds: [],
        lastMeetingIds: [],
        lastTeamIds: [],
        lastProjectNames: ['FinTrack', 'Nexora Flow', 'CloudBridge', 'Nexora Analytics'],
        lastDepartment: null,
        lastTopic: null
      },
      pendingAction: null,
      seedSource: 'nexora-v2',
      createdAt: daysFromNowISO(-1, 10, 0),
      updatedAt: daysFromNowISO(-1, 10, 0)
    }
  ];

  // Legacy seed recognition helper: removes old bloated Nexora v1 synthetic records while preserving any custom non-seed records
  const isLegacyNexoraUserOrEmp = (r) =>
    String(r.email || '').endsWith('@nexoratech.in') || r.seedSource === 'nexora-v2';
  const isLegacySeedId = (r, maxId) =>
    r.seedSource === 'nexora-v2' || (/^\d+$/.test(String(r.id)) && Number(r.id) <= maxId);

  const existingEmployees = await readJsonSafe(path.join(dataDir, 'employees.json'));
  const existingDepartments = await readJsonSafe(path.join(dataDir, 'departments.json'));
  const existingProjects = await readJsonSafe(path.join(dataDir, 'projects.json'));
  const existingTeams = await readJsonSafe(path.join(dataDir, 'teams.json'));
  const existingTasks = await readJsonSafe(path.join(dataDir, 'tasks.json'));
  const existingMeetings = await readJsonSafe(path.join(dataDir, 'meetings.json'));
  const existingCompliance = await readJsonSafe(path.join(dataDir, 'compliance.json'));
  const existingInterviews = await readJsonSafe(path.join(dataDir, 'interviews.json'));
  const existingAlerts = await readJsonSafe(path.join(dataDir, 'alerts.json'));
  const existingNotifications = await readJsonSafe(path.join(dataDir, 'notifications.json'));
  const existingAuditLogs = await readJsonSafe(path.join(dataDir, 'auditLogs.json'));
  const existingConvs = await readJsonSafe(path.join(dataDir, 'aiConversations.json'));

  const seededUserIds = new Set(
    mergeIdempotent(existingUsers, users, { keyField: 'id', isSeedRecord: isLegacyNexoraUserOrEmp }).map((u) => String(u.id))
  );

  const finalCollections = {
    users: mergeIdempotent(existingUsers, users, { keyField: 'id', isSeedRecord: isLegacyNexoraUserOrEmp }),
    employees: mergeIdempotent(existingEmployees, employees, { keyField: 'id', isSeedRecord: isLegacyNexoraUserOrEmp }),
    departments: mergeIdempotent(existingDepartments, departments, {
      keyField: 'id',
      isSeedRecord: (r) => r.seedSource === 'nexora-v2' || String(r.id).startsWith('DPT-')
    }),
    projects: mergeIdempotent(existingProjects, projects, {
      keyField: 'id',
      isSeedRecord: (r) => r.seedSource === 'nexora-v2' || String(r.id).startsWith('PRJ-')
    }),
    teams: mergeIdempotent(existingTeams, teams, {
      keyField: 'id',
      isSeedRecord: (r) => r.seedSource === 'nexora-v2' || String(r.id).startsWith('TEAM-')
    }),
    tasks: mergeIdempotent(existingTasks, tasks, {
      keyField: 'id',
      isSeedRecord: (r) => isLegacySeedId(r, 120)
    }),
    meetings: mergeIdempotent(existingMeetings, meetings, {
      keyField: 'id',
      isSeedRecord: (r) => isLegacySeedId(r, 14)
    }),
    compliance: mergeIdempotent(existingCompliance, compliance, {
      keyField: 'id',
      isSeedRecord: (r) => isLegacySeedId(r, 8)
    }),
    interviews: mergeIdempotent(existingInterviews, interviews, {
      keyField: 'id',
      isSeedRecord: (r) => isLegacySeedId(r, 12)
    }),
    alerts: mergeIdempotent(existingAlerts, alerts, {
      keyField: 'id',
      isSeedRecord: (r) =>
        r.seedSource === 'nexora-v2' ||
        r.metadata?.generatedBy === 'nexora-seed' ||
        r.type === 'TASK_DELAY_RISK' ||
        r.type === 'WORKLOAD_OVERLOAD' ||
        isLegacySeedId(r, 8)
    }),
    notifications: mergeIdempotent(existingNotifications, notifications, {
      keyField: 'id',
      isSeedRecord: (r) =>
        String(r.id).startsWith('NOT-') ||
        !seededUserIds.has(String(r.userId)) ||
        (r.category === 'alerts' && String(r.title || '').startsWith('Task Delay Risk:'))
    }),
    auditLogs: mergeIdempotent(existingAuditLogs, auditLogs, {
      keyField: 'id',
      isSeedRecord: (r) => isLegacySeedId(r, 60) || r.details?.source === 'Nexora realistic demo activity'
    }),
    aiConversations: mergeIdempotent(existingConvs, aiConversations, {
      keyField: 'id',
      isSeedRecord: (r) =>
        r.seedSource === 'nexora-v2' || r.id === 'c97b5edf-074f-4f5c-9fbe-83a5d947402b'
    })
  };

  const dbService = require('./utils/dbService');
  const syncSqlite = path.resolve(dataDir) === path.resolve(dbService.dataDir);
  for (const [name, data] of Object.entries(finalCollections)) {
    await fs.writeFile(path.join(dataDir, `${name}.json`), JSON.stringify(data, null, 2), 'utf8');
    if (syncSqlite) {
      await dbService._writeFileRaw(name, data);
    }
    console.log(`✓ Synced ${name}.json (${data.length} records)`);
  }

  console.log('✅ Idempotent Nexora Technologies seeding completed!');
  console.log('📋 Demo password for seeded accounts: Nexora@123');
  console.log('📋 Admin: arjun.rao@nexoratech.in | Manager: rohan.iyer@nexoratech.in | Employee: ananya.menon@nexoratech.in');
  return finalCollections;
};

if (require.main === module) {
  seedData().catch((err) => {
    console.error('❌ Seeding failed:', err);
    process.exit(1);
  });
}

module.exports = seedData;
