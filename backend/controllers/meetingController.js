const { validationResult } = require('express-validator');
const meetingService = require('../services/meetingService');
const googleCalendarService = require('../services/googleCalendarService');

class MeetingController {
  async getGoogleStatus(req, res, next) {
    try {
      const verify = req.query.verify === 'true';
      const status = await googleCalendarService.getConnectionStatus(req.user.id, { verify });
      res.status(200).json({
        status: 'success',
        data: { googleCalendar: status }
      });
    } catch (error) {
      next(error);
    }
  }

  async getGoogleOAuthUrl(req, res, next) {
    try {
      const authUrl = googleCalendarService.createAuthUrl(req.user.id);
      res.status(200).json({
        status: 'success',
        data: { authUrl }
      });
    } catch (error) {
      next(error);
    }
  }

  async handleGoogleOAuthCallback(req, res) {
    const frontendBase = (process.env.FRONTEND_URL || 'http://localhost:3000').replace(/\/$/, '');
    const { code, state, error: oauthError } = req.query;

    if (oauthError) {
      return res.redirect(
        `${frontendBase}/meetings?google_oauth=error&reason=${encodeURIComponent(String(oauthError))}`
      );
    }

    if (!code || !state) {
      return res.redirect(
        `${frontendBase}/meetings?google_oauth=error&reason=${encodeURIComponent('Missing OAuth code or state parameter')}`
      );
    }

    try {
      const oauthResult = await googleCalendarService.exchangeCodeForTokens(String(code), String(state));
      if (oauthResult.needsReauthorization) {
        return res.redirect(
          `${frontendBase}/meetings?google_oauth=partial&missing_scopes=${encodeURIComponent((oauthResult.missingScopes || []).join(','))}`
        );
      }
      return res.redirect(`${frontendBase}/meetings?google_oauth=success`);
    } catch (err) {
      return res.redirect(
        `${frontendBase}/meetings?google_oauth=error&reason=${encodeURIComponent(err.message || 'OAuth exchange failed')}`
      );
    }
  }

  async disconnectGoogle(req, res, next) {
    try {
      await googleCalendarService.clearUserTokenRecord(req.user.id);
      res.status(200).json({
        status: 'success',
        message: 'Google Calendar disconnected for your account'
      });
    } catch (error) {
      next(error);
    }
  }

  async getEligibleInvitees(req, res, next) {
    try {
      const invitees = await meetingService.getEligibleInvitees(req.user);
      res.status(200).json({
        status: 'success',
        data: { employees: invitees, count: invitees.length }
      });
    } catch (error) {
      next(error);
    }
  }

  async createMeeting(req, res, next) {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          status: 'error',
          message: errors.array()[0]?.msg || 'Validation failed',
          errors: errors.array()
        });
      }

      const { meeting, warnings } = await meetingService.createMeeting(req.body, req.user);

      res.status(201).json({
        status: 'success',
        message: 'Meeting created successfully',
        data: { meeting, warnings }
      });
    } catch (error) {
      next(error);
    }
  }

  async getAllMeetings(req, res, next) {
    try {
      const filters = {
        organizer: req.query.organizer,
        participant: req.query.participant,
        status: req.query.status,
        date: req.query.date
      };

      Object.keys(filters).forEach((key) => filters[key] === undefined && delete filters[key]);

      const meetings = await meetingService.getAllMeetings(filters, req.user);

      res.status(200).json({
        status: 'success',
        data: { meetings, count: meetings.length }
      });
    } catch (error) {
      next(error);
    }
  }

  async getMeetingById(req, res, next) {
    try {
      const { id } = req.params;
      const meeting = await meetingService.getMeetingByIdForUser(id, req.user);

      res.status(200).json({
        status: 'success',
        data: { meeting }
      });
    } catch (error) {
      next(error);
    }
  }

  async retryCalendarSync(req, res, next) {
    try {
      const { id } = req.params;
      const { meeting, warnings } = await meetingService.retryCalendarSync(id, req.user);

      res.status(200).json({
        status: 'success',
        message: 'Meeting synchronized with Google Calendar',
        data: { meeting, warnings }
      });
    } catch (error) {
      if (error.data) {
        return res.status(error.statusCode || 502).json({
          status: 'error',
          message: error.message,
          data: error.data
        });
      }
      next(error);
    }
  }

  async updateMeeting(req, res, next) {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          status: 'error',
          message: errors.array()[0]?.msg || 'Validation failed',
          errors: errors.array()
        });
      }

      const { id } = req.params;
      const { meeting, warnings } = await meetingService.updateMeeting(id, req.body, req.user);

      res.status(200).json({
        status: 'success',
        message: 'Meeting updated successfully',
        data: { meeting, warnings }
      });
    } catch (error) {
      next(error);
    }
  }

  async deleteMeeting(req, res, next) {
    try {
      const { id } = req.params;
      const result = await meetingService.deleteMeeting(id, req.user);

      res.status(200).json({
        status: 'success',
        message: result.message,
        data: { warnings: result.warnings || [] }
      });
    } catch (error) {
      next(error);
    }
  }

  async getMyMeetings(req, res, next) {
    try {
      const meetings = await meetingService.getUserMeetings(req.user.id);

      res.status(200).json({
        status: 'success',
        data: { meetings, count: meetings.length }
      });
    } catch (error) {
      next(error);
    }
  }

  async getUpcomingMeetings(req, res, next) {
    try {
      const meetings = await meetingService.getUpcomingMeetings(req.user.id);

      res.status(200).json({
        status: 'success',
        data: { meetings, count: meetings.length }
      });
    } catch (error) {
      next(error);
    }
  }

  async checkAvailability(req, res, next) {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          status: 'error',
          message: errors.array()[0]?.msg || 'Validation failed',
          errors: errors.array()
        });
      }
      const availability = await meetingService.checkParticipantAvailability(req.body || {}, req.user);
      res.status(200).json({
        status: 'success',
        data: { availability }
      });
    } catch (error) {
      next(error);
    }
  }
}

module.exports = new MeetingController();
