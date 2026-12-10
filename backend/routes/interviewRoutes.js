const express = require('express');
const { body } = require('express-validator');
const interviewController = require('../controllers/interviewController');
const { authenticate, authorize } = require('../middlewares/auth');

const router = express.Router();

const createInterviewValidation = [
  body('candidateName').trim().notEmpty().withMessage('Candidate name is required'),
  body('candidateEmail').isEmail().normalizeEmail().withMessage('Valid email is required'),
  body('position').trim().notEmpty().withMessage('Position is required'),
  body('department').trim().notEmpty().withMessage('Department is required'),
  body('date').isISO8601().toDate().withMessage('Valid date is required'),
  body('time').matches(/^([0-1]?[0-9]|2[0-3]):[0-5][0-9]$/).withMessage('Valid time required (HH:MM)')
];

router.use(authenticate);
router.use(authorize('admin', 'manager'));

router.get('/ranked', interviewController.getRankedCandidates);
router.get('/', interviewController.getAllInterviews);
router.get('/:id', interviewController.getInterviewById);
router.post('/', createInterviewValidation, interviewController.createInterview);
router.put('/:id', interviewController.updateInterview);
router.post('/:id/feedback', interviewController.addFeedback);
router.delete('/:id', interviewController.deleteInterview);

module.exports = router;
