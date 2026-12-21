const express = require('express');
const { body } = require('express-validator');
const aiController = require('../controllers/aiController');
const { authenticate, authorize } = require('../middlewares/auth');
const { aiLimiter } = require('../middlewares/rateLimiter');

const router = express.Router();

const queryValidation = [
  body('query')
    .trim()
    .notEmpty()
    .withMessage('Please enter a question or prompt')
    .isLength({ max: 1000 })
    .withMessage('Query must be 1000 characters or fewer')
];

const chatValidation = [
  body('message')
    .trim()
    .notEmpty()
    .withMessage('Please enter a message')
    .isLength({ max: 8000 })
    .withMessage('Message must be 8000 characters or fewer')
];

const confirmActionValidation = [
  body('conversationId').trim().notEmpty().withMessage('conversationId is required'),
  body('confirmationId').trim().notEmpty().withMessage('confirmationId is required'),
  body('decision').optional().isIn(['confirm', 'cancel']).withMessage('decision must be confirm or cancel')
];

const briefValidation = [
  body('briefType')
    .optional()
    .isIn(['standup', 'risk_escalation', 'compliance_reminder', 'meeting_agenda'])
    .withMessage('Unsupported brief type')
];

const breakdownValidation = [
  body('title').trim().notEmpty().withMessage('Task title is required').isLength({ max: 200 })
];

const analyticsQuestionValidation = [
  body('question').trim().notEmpty().withMessage('Please enter an analytics question').isLength({ max: 600 })
];

router.use(authenticate);
router.use(aiLimiter);

// Core config, kill-switch, overview & legacy endpoints
router.get('/config', aiController.getConfig);
router.get('/diagnostics', authorize('admin', 'manager'), aiController.getDiagnostics);
router.get('/kill-switch', aiController.getKillSwitch);
router.put('/kill-switch', authorize('admin'), aiController.updateKillSwitch);
router.get('/tools', aiController.listOperatorTools);
router.get('/overview', aiController.getOverview);
router.post('/query', queryValidation, aiController.query);
router.post('/draft-brief', authorize('admin', 'manager'), briefValidation, aiController.draftBrief);
router.post('/run-scan', authorize('admin', 'manager'), aiController.runScan);

// CentralOps AI 2.0 Conversations & Assistant
router.get('/conversations', aiController.listConversations);
router.post('/conversations', aiController.createConversation);
router.get('/conversations/:id', aiController.getConversation);
router.post('/conversations/:id/clear', aiController.clearConversation);
router.delete('/conversations/:id', aiController.deleteConversation);
router.post('/chat', chatValidation, aiController.chat);
router.post('/chat/stream', chatValidation, aiController.chatStream);
router.get('/voice/config', aiController.getVoiceConfig);
router.post('/transcribe', aiController.transcribeVoice);
router.post('/actions/confirm', confirmActionValidation, aiController.confirmAction);

// Task Intelligence
router.get('/priority-queue', aiController.getPriorityQueue);
router.post('/tasks/recommend-assignee', authorize('admin', 'manager'), aiController.recommendAssignment);
router.post('/tasks/breakdown', authorize('admin', 'manager'), breakdownValidation, aiController.breakdownTask);

// Business Intelligence & Reports
router.get('/analytics/bi', aiController.getBusinessIntelligence);
router.post('/analytics/ask', analyticsQuestionValidation, aiController.askAnalytics);
router.post('/reports/generate', aiController.generateReport);

// Predictive Alerts
router.get('/alerts/predictive', aiController.getPredictiveAlerts);
router.post('/alerts/predictive/sync', authorize('admin', 'manager'), aiController.syncPredictiveAlerts);

// Meeting Intelligence
router.get('/meetings/:meetingId/prep', aiController.getMeetingPrep);
router.post('/meetings/:meetingId/intelligence', aiController.analyzeMeetingTranscript);
router.put('/meetings/:meetingId/action-items/:itemId', aiController.updateMeetingActionItem);
router.post('/meetings/suggest-slots', authorize('admin', 'manager'), aiController.suggestMeetingSlots);

// Command Center
router.get('/command-search', aiController.commandSearch);

module.exports = router;
