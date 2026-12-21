const express = require('express');
const http = require('http');
const cors = require('cors');
const helmet = require('helmet');
const dotenv = require('dotenv');
const path = require('path');

// Load environment variables
dotenv.config({ path: path.join(__dirname, '.env') });

// Import routes
const authRoutes = require('./routes/authRoutes');
const employeeRoutes = require('./routes/employeeRoutes');
const taskRoutes = require('./routes/taskRoutes');
const meetingRoutes = require('./routes/meetingRoutes');
const interviewRoutes = require('./routes/interviewRoutes');
const complianceRoutes = require('./routes/complianceRoutes');
const auditRoutes = require('./routes/auditRoutes');
const alertRoutes = require('./routes/alertRoutes');
const analyticsRoutes = require('./routes/analyticsRoutes');

// Import middlewares
const errorHandler = require('./middlewares/errorHandler');
const rateLimiter = require('./middlewares/rateLimiter');
const { validateRuntimeSecurity } = require('./utils/envConfig');

const app = express();
const PORT = process.env.PORT || 5000;

// Render and other reverse proxies forward client IP via X-Forwarded-For
app.set('trust proxy', 1);

// Security middleware
app.use(helmet());

const configuredCorsOrigins = [
  ...(process.env.CORS_ORIGINS
    ? process.env.CORS_ORIGINS.split(',')
    : (process.env.NODE_ENV === 'production' ? [] : ['http://localhost:3000'])
  ),
  process.env.FRONTEND_URL || ''
]
  .map((o) => o.trim().replace(/\/+$/, ''))
  .filter(Boolean);

const CENTRALOPS_VERCEL_ORIGIN_RE =
  /^https:\/\/central-?ops(?:-frontend)?(?:-[a-z0-9]+-mrinanktchandru-1908s-projects)?\.vercel\.app$/i;

function isOriginAllowed(origin, allowedPatterns = configuredCorsOrigins) {
  if (!origin) return true;
  const normalized = origin.trim().replace(/\/+$/, '');
  const isProd = process.env.NODE_ENV === 'production';

  for (const pattern of allowedPatterns) {
    if (pattern === '*') {
      if (!isProd) return true;
      continue;
    }
    if (pattern.includes('*')) {
      const escaped = pattern
        .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
        .replace(/\*/g, '.*');
      if (new RegExp(`^${escaped}$`, 'i').test(normalized)) {
        return true;
      }
    } else if (pattern.toLowerCase() === normalized.toLowerCase()) {
      return true;
    }
  }

  return CENTRALOPS_VERCEL_ORIGIN_RE.test(normalized);
}

const corsOptions = {
  origin: (origin, callback) => {
    if (isOriginAllowed(origin)) {
      return callback(null, true);
    }
    return callback(null, false);
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization']
};

app.use(cors(corsOptions));
app.options('*', cors(corsOptions));

// Body parser middleware
app.use('/api/ai/transcribe', express.json({ limit: '12mb' }));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true, limit: '1mb' }));

// Rate limiting
app.use('/api/auth', rateLimiter.authLimiter);
app.use('/api', rateLimiter.apiLimiter);

// API Routes
app.use('/api/auth', authRoutes);
app.use('/api/employees', employeeRoutes);
app.use('/api/tasks', taskRoutes);
app.use('/api/meetings', meetingRoutes);
app.use('/api/interviews', interviewRoutes);
app.use('/api/compliance', complianceRoutes);
app.use('/api/audits', auditRoutes);
app.use('/api/alerts', alertRoutes);
app.use('/api/incidents', require('./routes/incidentRoutes'));
app.use('/api/automations', require('./routes/automationRoutes'));
app.use('/api/analytics', analyticsRoutes);
app.use('/api/teams', require('./routes/teamRoutes'));
app.use('/api/profile', require('./routes/profileRoutes'));
app.use('/api/notifications', require('./routes/notificationRoutes'));
app.use('/api/summons', require('./routes/summonRoutes'));
app.use('/api/reminders', require('./routes/reminderRoutes'));
app.use('/api/push', require('./routes/pushRoutes'));
app.use('/api/ai', require('./routes/aiRoutes'));

// Root API route to avoid noisy 404s when /api is opened directly
app.get('/api', (req, res) => {
  res.status(200).json({
    status: 'success',
    message: 'CentralOps API root',
    timestamp: new Date().toISOString()
  });
});

// Health & readiness checks
app.get('/api/health', (req, res) => {
  const dbService = require('./utils/dbService');
  let dbOk = false;
  try {
    dbOk = dbService.ping();
  } catch (_) {}
  res.status(dbOk ? 200 : 503).json({
    status: dbOk ? 'success' : 'error',
    message: dbOk ? 'CentralOps API is running' : 'Database unavailable',
    database: dbOk ? 'sqlite-wal' : 'unavailable',
    timestamp: new Date().toISOString()
  });
});

app.get('/api/ready', (req, res) => {
  const dbService = require('./utils/dbService');
  const automationScheduler = require('./services/automation/automationScheduler');
  let dbOk = false;
  try {
    dbOk = dbService.ping();
  } catch (_) {}
  res.status(dbOk ? 200 : 503).json({
    status: dbOk ? 'ready' : 'not_ready',
    database: dbOk,
    schedulerStarted: Boolean(automationScheduler.isStarted),
    timestamp: new Date().toISOString()
  });
});

// Chrome DevTools probes this path; return 204 to avoid expected 404 noise.
app.get('/.well-known/appspecific/com.chrome.devtools.json', (req, res) => {
  res.status(204).end();
});

// Structured JSON 404 for unknown API routes
app.use('/api/*', (req, res) => {
  res.status(404).json({
    status: 'error',
    statusCode: 404,
    message: `API endpoint not found: ${req.method} ${req.originalUrl}`
  });
});

// Error handling middleware (must be last)
app.use(errorHandler);

// Start server when run directly
if (require.main === module) {
  const securityCheck = validateRuntimeSecurity();
  for (const w of securityCheck.warnings || []) {
    console.warn(`⚠️ Security config notice: ${w}`);
  }
  const automationScheduler = require('./services/automation/automationScheduler');
  const realtimeService = require('./services/realtimeService');
  const server = http.createServer(app);
  realtimeService.init(server, { isOriginAllowed });

  server.listen(PORT, () => {
    console.log(`🚀 CentralOps Backend running on port ${PORT}`);
    console.log(`📅 Started at: ${new Date().toISOString()}`);
    console.log(`🌍 Environment: ${process.env.NODE_ENV}`);
    automationScheduler.start().catch((err) => {
      console.error('Automation scheduler failed to start:', err.message);
    });
  });

  const gracefulShutdown = () => {
    automationScheduler.stop();
    server.close(() => process.exit(0));
  };
  process.on('SIGINT', gracefulShutdown);
  process.on('SIGTERM', gracefulShutdown);

  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.error(`❌ Port ${PORT} is already in use by another process.`);
      console.error(`   Stop the existing process listening on port ${PORT} or set a different PORT in backend/.env.`);
      process.exit(1);
    }
    throw err;
  });
}

module.exports = app;
module.exports.isOriginAllowed = isOriginAllowed;
