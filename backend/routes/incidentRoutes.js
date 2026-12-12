const express = require('express');
const { body } = require('express-validator');
const incidentController = require('../controllers/incidentController');
const { authenticate, authorize } = require('../middlewares/auth');
const { INCIDENT_LIFECYCLE_STATUSES, SEVERITY_LEVELS } = require('../services/incidentService');

const router = express.Router();

router.use(authenticate);

router.get('/sla', incidentController.getSlaOverview);
router.get('/recurrence', authorize('admin', 'manager'), incidentController.getRecurrenceAnalysis);
router.get('/', incidentController.listIncidents);
router.get('/:id', incidentController.getIncidentById);

router.post(
  '/',
  authorize('admin', 'manager'),
  [
    body('title').trim().notEmpty().withMessage('Incident title is required').isLength({ max: 200 }),
    body('message').trim().notEmpty().withMessage('Incident description is required').isLength({ max: 4000 }),
    body('severity').optional().isIn(SEVERITY_LEVELS).withMessage(`Severity must be one of: ${SEVERITY_LEVELS.join(', ')}`),
    body('priority').optional().isIn(SEVERITY_LEVELS).withMessage(`Priority must be one of: ${SEVERITY_LEVELS.join(', ')}`)
  ],
  incidentController.createIncident
);

router.put(
  '/:id/status',
  [
    body('lifecycleStatus')
      .isIn(INCIDENT_LIFECYCLE_STATUSES)
      .withMessage(`lifecycleStatus must be one of: ${INCIDENT_LIFECYCLE_STATUSES.join(', ')}`)
  ],
  incidentController.updateLifecycle
);

router.put('/:id/assign', authorize('admin', 'manager'), incidentController.assignIncident);
router.post('/:id/escalate', authorize('admin', 'manager'), incidentController.escalateIncident);
router.post('/:id/comments', incidentController.addComment);

module.exports = router;
