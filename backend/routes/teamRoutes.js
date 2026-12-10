const express = require('express');
const router = express.Router();
const { authenticate, authorize } = require('../middlewares/auth');
const teamController = require('../controllers/teamController');

// All routes require authentication
router.use(authenticate);

// Manager and Admin can create and manage teams
router.post('/', authorize('admin', 'manager'), teamController.createTeam);
router.get('/', teamController.getAllTeams);
router.get('/:id', teamController.getTeamById);
router.put('/:id', authorize('admin', 'manager'), teamController.updateTeam);
router.delete('/:id', authorize('admin', 'manager'), teamController.deleteTeam);

// Add/Remove team members
router.post('/:id/members', authorize('admin', 'manager'), teamController.addTeamMember);
router.delete('/:id/members/:memberId', authorize('admin', 'manager'), teamController.removeTeamMember);

// Get team progress and stats
router.get('/:id/progress', teamController.getTeamProgress);

// Get my team (for employees)
router.get('/my/team', teamController.getMyTeam);

module.exports = router;
