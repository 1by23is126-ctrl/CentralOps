const { validationResult } = require('express-validator');
const interviewService = require('../services/interviewService');

class InterviewController {
  async createInterview(req, res, next) {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          status: 'error',
          errors: errors.array()
        });
      }

      const interview = await interviewService.createInterview(req.body, req.user.id);

      res.status(201).json({
        status: 'success',
        message: 'Interview scheduled successfully',
        data: { interview }
      });
    } catch (error) {
      next(error);
    }
  }

  async getAllInterviews(req, res, next) {
    try {
      const filters = {
        status: req.query.status,
        position: req.query.position,
        department: req.query.department
      };

      Object.keys(filters).forEach(key => 
        filters[key] === undefined && delete filters[key]
      );

      const interviews = await interviewService.getAllInterviews(filters);

      res.status(200).json({
        status: 'success',
        data: { interviews, count: interviews.length }
      });
    } catch (error) {
      next(error);
    }
  }

  async getInterviewById(req, res, next) {
    try {
      const { id } = req.params;
      const interview = await interviewService.getInterviewById(id);

      res.status(200).json({
        status: 'success',
        data: { interview }
      });
    } catch (error) {
      next(error);
    }
  }

  async updateInterview(req, res, next) {
    try {
      const { id } = req.params;
      const interview = await interviewService.updateInterview(id, req.body, req.user.id);

      res.status(200).json({
        status: 'success',
        message: 'Interview updated successfully',
        data: { interview }
      });
    } catch (error) {
      next(error);
    }
  }

  async addFeedback(req, res, next) {
    try {
      const { id } = req.params;
      const interview = await interviewService.addFeedback(id, req.body, req.user.id);

      res.status(200).json({
        status: 'success',
        message: 'Feedback added successfully',
        data: { interview }
      });
    } catch (error) {
      next(error);
    }
  }

  async getRankedCandidates(req, res, next) {
    try {
      const candidates = await interviewService.getRankedCandidates();

      res.status(200).json({
        status: 'success',
        data: { candidates, count: candidates.length }
      });
    } catch (error) {
      next(error);
    }
  }

  async deleteInterview(req, res, next) {
    try {
      const { id } = req.params;
      await interviewService.deleteInterview(id, req.user.id);

      res.status(200).json({
        status: 'success',
        message: 'Interview deleted successfully'
      });
    } catch (error) {
      next(error);
    }
  }
}

module.exports = new InterviewController();
