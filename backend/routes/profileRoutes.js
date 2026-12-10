const express = require('express');
const router = express.Router();
const { authenticate } = require('../middlewares/auth');
const profileController = require('../controllers/profileController');

router.use(authenticate);

router.get('/me', profileController.getMyProfile);
router.put('/me', profileController.updateProfile);
router.put('/change-password', profileController.changePassword);
router.get('/activity', profileController.getActivity);

module.exports = router;
