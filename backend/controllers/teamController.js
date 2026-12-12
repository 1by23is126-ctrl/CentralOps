const teamService = require('../services/teamService');

const createTeam = async (req, res) => {
  try {
    const team = await teamService.createTeam(req.body, req.user);
    res.status(201).json({
      status: 'success',
      message: 'Team created successfully',
      data: { team }
    });
  } catch (error) {
    res.status(error.statusCode || 400).json({
      status: 'error',
      message: error.message
    });
  }
};

const getAllTeams = async (req, res) => {
  try {
    const teams = await teamService.getAllTeams(req.user);
    res.status(200).json({
      status: 'success',
      data: { teams }
    });
  } catch (error) {
    res.status(error.statusCode || 400).json({
      status: 'error',
      message: error.message
    });
  }
};

const getTeamById = async (req, res) => {
  try {
    const team = await teamService.getTeamById(req.params.id, req.user);
    res.status(200).json({
      status: 'success',
      data: { team }
    });
  } catch (error) {
    res.status(error.statusCode || 404).json({
      status: 'error',
      message: error.message
    });
  }
};

const updateTeam = async (req, res) => {
  try {
    const team = await teamService.updateTeam(req.params.id, req.body, req.user);
    res.status(200).json({
      status: 'success',
      message: 'Team updated successfully',
      data: { team }
    });
  } catch (error) {
    res.status(error.statusCode || 400).json({
      status: 'error',
      message: error.message
    });
  }
};

const deleteTeam = async (req, res) => {
  try {
    await teamService.deleteTeam(req.params.id, req.user);
    res.status(200).json({
      status: 'success',
      message: 'Team deleted successfully'
    });
  } catch (error) {
    res.status(error.statusCode || 400).json({
      status: 'error',
      message: error.message
    });
  }
};

const addTeamMember = async (req, res) => {
  try {
    const team = await teamService.addTeamMember(req.params.id, req.body, req.user);
    res.status(200).json({
      status: 'success',
      message: 'Team member added successfully',
      data: { team }
    });
  } catch (error) {
    res.status(error.statusCode || 400).json({
      status: 'error',
      message: error.message
    });
  }
};

const removeTeamMember = async (req, res) => {
  try {
    const team = await teamService.removeTeamMember(req.params.id, req.params.memberId, req.user);
    res.status(200).json({
      status: 'success',
      message: 'Team member removed successfully',
      data: { team }
    });
  } catch (error) {
    res.status(error.statusCode || 400).json({
      status: 'error',
      message: error.message
    });
  }
};

const getTeamProgress = async (req, res) => {
  try {
    const progress = await teamService.getTeamProgress(req.params.id, req.user);
    res.status(200).json({
      status: 'success',
      data: { progress }
    });
  } catch (error) {
    res.status(error.statusCode || 400).json({
      status: 'error',
      message: error.message
    });
  }
};

const getMyTeam = async (req, res) => {
  try {
    const team = await teamService.getMyTeam(req.user);
    res.status(200).json({
      status: 'success',
      data: { team }
    });
  } catch (error) {
    res.status(error.statusCode || 404).json({
      status: 'error',
      message: error.message
    });
  }
};

module.exports = {
  createTeam,
  getAllTeams,
  getTeamById,
  updateTeam,
  deleteTeam,
  addTeamMember,
  removeTeamMember,
  getTeamProgress,
  getMyTeam
};
