const summonService = require('../services/summonService');

const createSummon = async (req, res) => {
  try {
    const summons = await summonService.createSummon({
      actor: req.user,
      ...(req.body || {})
    });
    res.status(201).json({
      status: 'success',
      data: { summons, summon: summons[0] || null }
    });
  } catch (error) {
    res.status(error.statusCode || 400).json({ status: 'error', message: error.message });
  }
};

const getSentSummons = async (req, res) => {
  try {
    const summons = await summonService.getSentSummons(req.user);
    res.status(200).json({ status: 'success', data: { summons } });
  } catch (error) {
    res.status(error.statusCode || 400).json({ status: 'error', message: error.message });
  }
};

const getReceivedSummons = async (req, res) => {
  try {
    const summons = await summonService.getReceivedSummons(req.user);
    res.status(200).json({ status: 'success', data: { summons } });
  } catch (error) {
    res.status(error.statusCode || 400).json({ status: 'error', message: error.message });
  }
};

const getActiveSummons = async (req, res) => {
  try {
    const summons = await summonService.getActiveSummonsForRecipient(req.user.id);
    res.status(200).json({ status: 'success', data: { summons } });
  } catch (error) {
    res.status(error.statusCode || 400).json({ status: 'error', message: error.message });
  }
};

const markSeen = async (req, res) => {
  try {
    const summon = await summonService.markSummonSeen(req.params.id, req.user.id);
    res.status(200).json({ status: 'success', data: { summon } });
  } catch (error) {
    res.status(error.statusCode || 400).json({ status: 'error', message: error.message });
  }
};

const respondToSummon = async (req, res) => {
  try {
    const summon = await summonService.respondToSummon(req.params.id, req.user, req.body || {});
    res.status(200).json({ status: 'success', data: { summon } });
  } catch (error) {
    res.status(error.statusCode || 400).json({ status: 'error', message: error.message });
  }
};

const resendSummon = async (req, res) => {
  try {
    const summon = await summonService.resendSummon(req.params.id, req.user);
    res.status(200).json({ status: 'success', data: { summon } });
  } catch (error) {
    res.status(error.statusCode || 400).json({ status: 'error', message: error.message });
  }
};

const updateSummon = async (req, res) => {
  try {
    const summon = await summonService.updateSummon(req.params.id, req.user, req.body || {});
    res.status(200).json({ status: 'success', data: { summon } });
  } catch (error) {
    res.status(error.statusCode || 400).json({ status: 'error', message: error.message });
  }
};

const cancelSummon = async (req, res) => {
  try {
    const summon = await summonService.cancelSummon(req.params.id, req.user, req.body?.reason || '');
    res.status(200).json({ status: 'success', data: { summon } });
  } catch (error) {
    res.status(error.statusCode || 400).json({ status: 'error', message: error.message });
  }
};

module.exports = {
  createSummon,
  getSentSummons,
  getReceivedSummons,
  getActiveSummons,
  markSeen,
  respondToSummon,
  resendSummon,
  updateSummon,
  cancelSummon
};
