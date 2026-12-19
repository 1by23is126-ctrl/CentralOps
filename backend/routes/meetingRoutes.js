const express = require('express');
const { body } = require('express-validator');
const meetingController = require('../controllers/meetingController');
const { authenticate, authorize } = require('../middlewares/auth');

const router = express.Router();

const createMeetingValidation = [
  body('title').trim().notEmpty().withMessage('Title is required'),
  body('date').isISO8601().withMessage('Valid date is required (YYYY-MM-DD)'),
  body('startTime').matches(/^([0-1]?[0-9]|2[0-3]):[0-5][0-9]$/).withMessage('Valid start time required (HH:MM)'),
  body('endTime').matches(/^([0-1]?[0-9]|2[0-3]):[0-5][0-9]$/).withMessage('Valid end time required (HH:MM)'),
  body('participants').optional().isArray().withMessage('Participants must be an array'),
  body('timeZone').optional().isString().trim().notEmpty().withMessage('Invalid timeZone'),
  body('syncWithGoogle').optional().isBoolean().withMessage('syncWithGoogle must be boolean'),
  body('generateMeet').optional().isBoolean().withMessage('generateMeet must be boolean')
];

const updateMeetingValidation = [
  body('title').optional().trim().notEmpty().withMessage('Title cannot be empty'),
  body('date').optional().isISO8601().withMessage('Valid date is required (YYYY-MM-DD)'),
  body('startTime').optional().matches(/^([0-1]?[0-9]|2[0-3]):[0-5][0-9]$/).withMessage('Valid start time required (HH:MM)'),
  body('endTime').optional().matches(/^([0-1]?[0-9]|2[0-3]):[0-5][0-9]$/).withMessage('Valid end time required (HH:MM)'),
  body('participants').optional().isArray().withMessage('Participants must be an array'),
  body('status').optional().isIn(['scheduled', 'completed', 'cancelled']).withMessage('Invalid status'),
  body('timeZone').optional().isString().trim().notEmpty().withMessage('Invalid timeZone'),
  body('syncWithGoogle').optional().isBoolean().withMessage('syncWithGoogle must be boolean'),
  body('generateMeet').optional().isBoolean().withMessage('generateMeet must be boolean')
];

// Public OAuth callback redirected by Google (validated via signed JWT state parameter)
router.get('/google/oauth/callback', meetingController.handleGoogleOAuthCallback);
router.post('/google/webhook', meetingController.handleGoogleWebhook);

router.use(authenticate);

// Per-user Google Calendar OAuth management (Admin & Manager isolated per user ID)
router.get('/google/status', authorize('admin', 'manager'), meetingController.getGoogleStatus);
router.get('/google/oauth/url', authorize('admin', 'manager'), meetingController.getGoogleOAuthUrl);
router.post('/google/disconnect', authorize('admin', 'manager'), meetingController.disconnectGoogle);
router.post('/google/sync', authorize('admin', 'manager'), meetingController.syncFromGoogle);

// Eligible invitees & participant FreeBusy availability (Admin & Manager)
router.get('/invitees', authorize('admin', 'manager'), meetingController.getEligibleInvitees);
router.post(
  '/availability',
  authorize('admin', 'manager'),
  [
    body('date').isISO8601().withMessage('Valid date is required (YYYY-MM-DD)'),
    body('startTime').optional().matches(/^([0-1]?[0-9]|2[0-3]):[0-5][0-9]$/).withMessage('Valid start time required (HH:MM)'),
    body('endTime').optional().matches(/^([0-1]?[0-9]|2[0-3]):[0-5][0-9]$/).withMessage('Valid end time required (HH:MM)'),
    body('participants').optional().isArray().withMessage('Participants must be an array'),
    body('participantIds').optional().isArray().withMessage('participantIds must be an array')
  ],
  (req, _res, next) => {
    if (!req.body.participantIds && Array.isArray(req.body.participants)) {
      req.body.participantIds = req.body.participants;
    }
    next();
  },
  meetingController.checkAvailability
);

// Meetings CRUD & Google Calendar synchronization
router.get('/my-meetings', meetingController.getMyMeetings);
router.get('/upcoming', meetingController.getUpcomingMeetings);
router.get('/', meetingController.getAllMeetings);
router.get('/:id', meetingController.getMeetingById);
router.post('/', authorize('admin', 'manager'), createMeetingValidation, meetingController.createMeeting);
router.put('/:id', authorize('admin', 'manager'), updateMeetingValidation, meetingController.updateMeeting);
router.delete('/:id', authorize('admin', 'manager'), meetingController.deleteMeeting);
router.post('/:id/calendar/retry', authorize('admin', 'manager'), meetingController.retryCalendarSync);
router.get('/:id/calendar/verify', meetingController.verifyMeetingSync);
router.patch('/:id/participants', authorize('admin', 'manager'), meetingController.updateParticipants);

module.exports = router;
