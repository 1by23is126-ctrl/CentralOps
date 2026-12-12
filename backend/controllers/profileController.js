const profileService = require('../services/profileService');

const getMyProfile = async (req, res) => {
  try {
    const profile = await profileService.getProfile(req.user.id);
    res.status(200).json({ status: 'success', data: { profile } });
  } catch (error) {
    res.status(400).json({ status: 'error', message: error.message });
  }
};

const updateProfile = async (req, res) => {
  try {
    const profile = await profileService.updateProfile(req.user.id, req.body);
    res.status(200).json({ status: 'success', message: 'Profile updated', data: { profile } });
  } catch (error) {
    res.status(400).json({ status: 'error', message: error.message });
  }
};

const changePassword = async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body || {};
    if (!currentPassword || !newPassword || String(newPassword).length < 8) {
      return res.status(400).json({
        status: 'error',
        message: 'Current password and a new password of at least 8 characters are required'
      });
    }
    const result = await profileService.changePassword(req.user.id, req.body);
    res.status(200).json({
      status: 'success',
      message: 'Password changed successfully',
      data: {
        accessToken: result?.accessToken,
        refreshToken: result?.refreshToken
      }
    });
  } catch (error) {
    res.status(error.statusCode || 400).json({ status: 'error', message: error.message });
  }
};

const getActivity = async (req, res) => {
  try {
    const activity = await profileService.getActivity(req.user.id);
    res.status(200).json({ status: 'success', data: { activity } });
  } catch (error) {
    res.status(400).json({ status: 'error', message: error.message });
  }
};

module.exports = { getMyProfile, updateProfile, changePassword, getActivity };
