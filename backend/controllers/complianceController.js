const { validationResult } = require('express-validator');
const complianceService = require('../services/complianceService');

class ComplianceController {
  async createPolicy(req, res, next) {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          status: 'error',
          errors: errors.array()
        });
      }

      const policy = await complianceService.createPolicy(req.body, req.user.id);

      res.status(201).json({
        status: 'success',
        message: 'Policy created successfully',
        data: { policy }
      });
    } catch (error) {
      next(error);
    }
  }

  async getAllPolicies(req, res, next) {
    try {
      const filters = {
        category: req.query.category,
        status: req.query.status
      };

      Object.keys(filters).forEach(key => 
        filters[key] === undefined && delete filters[key]
      );

      const policies = await complianceService.getAllPolicies(filters);

      res.status(200).json({
        status: 'success',
        data: { policies, count: policies.length }
      });
    } catch (error) {
      next(error);
    }
  }

  async getPolicyById(req, res, next) {
    try {
      const { id } = req.params;
      const policy = await complianceService.getPolicyById(id);

      res.status(200).json({
        status: 'success',
        data: { policy }
      });
    } catch (error) {
      next(error);
    }
  }

  async updatePolicy(req, res, next) {
    try {
      const { id } = req.params;
      const policy = await complianceService.updatePolicy(id, req.body, req.user.id);

      res.status(200).json({
        status: 'success',
        message: 'Policy updated successfully',
        data: { policy }
      });
    } catch (error) {
      next(error);
    }
  }

  async acknowledgePolicy(req, res, next) {
    try {
      const { id } = req.params;
      const policy = await complianceService.acknowledgePolicy(id, req.user.id);

      res.status(200).json({
        status: 'success',
        message: 'Policy acknowledged successfully',
        data: { policy }
      });
    } catch (error) {
      next(error);
    }
  }

  async deletePolicy(req, res, next) {
    try {
      const { id } = req.params;
      await complianceService.deletePolicy(id, req.user.id);

      res.status(200).json({
        status: 'success',
        message: 'Policy deleted successfully'
      });
    } catch (error) {
      next(error);
    }
  }

  async getComplianceStats(req, res, next) {
    try {
      const stats = await complianceService.getComplianceStats();

      res.status(200).json({
        status: 'success',
        data: { stats }
      });
    } catch (error) {
      next(error);
    }
  }

  async getComplianceReport(req, res, next) {
    try {
      const report = await complianceService.getComplianceReport();

      res.status(200).json({
        status: 'success',
        data: { report }
      });
    } catch (error) {
      next(error);
    }
  }

  async getMyComplianceStatus(req, res, next) {
    try {
      const status = await complianceService.getUserComplianceStatus(req.user.id);

      res.status(200).json({
        status: 'success',
        data: { complianceStatus: status }
      });
    } catch (error) {
      next(error);
    }
  }

  async checkCompliance(req, res, next) {
    try {
      const result = await complianceService.checkComplianceIssues();

      res.status(200).json({
        status: 'success',
        data: result
      });
    } catch (error) {
      next(error);
    }
  }
}

module.exports = new ComplianceController();
