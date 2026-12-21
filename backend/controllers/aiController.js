const { validationResult } = require('express-validator');
const aiService = require('../services/aiService');
const { aiProvider } = require('../services/ai/aiProvider');
const conversationService = require('../services/ai/conversationService');
const chatOrchestrator = require('../services/ai/chatOrchestrator');
const intelligenceService = require('../services/ai/intelligenceService');
const predictiveAlertService = require('../services/ai/predictiveAlertService');
const meetingIntelligenceService = require('../services/ai/meetingIntelligenceService');
const reportService = require('../services/ai/reportService');
const aiToolService = require('../services/ai/aiToolService');
const systemConfigService = require('../services/systemConfigService');
const { speechToTextService } = require('../services/ai/speechToTextService');

class AIController {
  async getConfig(req, res, next) {
    try {
      const legacy = aiService.getConfig(req.user);
      const providerConfig = aiProvider.getConfig();
      const tools = aiToolService.listAuthorizedTools(req.user);
      const sysCfg = await systemConfigService.getConfig();
      res.status(200).json({
        status: 'success',
        data: {
          config: {
            ...legacy,
            ...providerConfig,
            externalProviderConfigured: providerConfig.externalLLMConfigured,
            voiceInputSupported: true,
            voiceOutputEnabled: false,
            operatorMode: 'unified-voice-text-operator',
            operatorToolsCount: tools.length,
            aiEnabled: sysCfg.aiEnabled,
            automationEnabled: sysCfg.automationEnabled,
            killSwitchReason: sysCfg.killSwitchReason
          }
        }
      });
    } catch (error) {
      next(error);
    }
  }

  async getDiagnostics(req, res, next) {
    try {
      const liveCheck = req.query?.live === 'true' ? await aiProvider.checkHealth() : null;
      res.status(200).json({
        status: 'success',
        data: {
          diagnostics: aiProvider.getDiagnostics(),
          ...(liveCheck ? { liveCheck } : {})
        }
      });
    } catch (error) {
      next(error);
    }
  }

  async getKillSwitch(_req, res, next) {
    try {
      const config = await systemConfigService.getConfig();
      res.status(200).json({
        status: 'success',
        data: { killSwitch: config }
      });
    } catch (error) {
      next(error);
    }
  }

  async updateKillSwitch(req, res, next) {
    try {
      const { aiEnabled, automationEnabled, reason } = req.body || {};
      const updated = await systemConfigService.setKillSwitch(
        { aiEnabled, automationEnabled, reason },
        req.user
      );
      res.status(200).json({
        status: 'success',
        message: 'System AI & automation kill switch updated',
        data: { killSwitch: updated }
      });
    } catch (error) {
      next(error);
    }
  }

  async getOverview(req, res, next) {
    try {
      const overview = await aiService.getOperationalOverview(req.user);
      res.status(200).json({
        status: 'success',
        data: { overview }
      });
    } catch (error) {
      next(error);
    }
  }

  async query(req, res, next) {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          status: 'error',
          message: errors.array()[0]?.msg || 'Invalid query',
          errors: errors.array()
        });
      }

      await systemConfigService.assertAIEnabled();
      const result = await aiService.answerQuery(req.body.query, req.user);
      res.status(200).json({
        status: 'success',
        data: { response: result }
      });
    } catch (error) {
      next(error);
    }
  }

  async draftBrief(req, res, next) {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({
          status: 'error',
          message: errors.array()[0]?.msg || 'Invalid brief request',
          errors: errors.array()
        });
      }

      await systemConfigService.assertAIEnabled();
      const brief = await aiService.draftOperationalBrief(req.body.briefType || 'standup', req.user);
      res.status(200).json({
        status: 'success',
        data: { brief }
      });
    } catch (error) {
      next(error);
    }
  }

  async runScan(req, res, next) {
    try {
      await systemConfigService.assertAIEnabled();
      const result = await aiService.runOperationsScan(req.user);
      res.status(200).json({
        status: 'success',
        message: 'Operations intelligence scan completed',
        data: result
      });
    } catch (error) {
      next(error);
    }
  }

  // --- CentralOps AI 2.0 Chat & Conversations ---
  async listConversations(req, res, next) {
    try {
      const conversations = await conversationService.listConversations(req.user.id);
      res.status(200).json({ status: 'success', data: { conversations } });
    } catch (error) {
      next(error);
    }
  }

  async createConversation(req, res, next) {
    try {
      const conversation = await conversationService.createConversation(req.user.id, req.body?.title);
      res.status(201).json({ status: 'success', data: { conversation } });
    } catch (error) {
      next(error);
    }
  }

  async getConversation(req, res, next) {
    try {
      const conversation = await conversationService.getConversation(req.params.id, req.user.id);
      res.status(200).json({ status: 'success', data: { conversation } });
    } catch (error) {
      next(error);
    }
  }

  async clearConversation(req, res, next) {
    try {
      const conversation = await conversationService.clearConversation(req.params.id, req.user.id);
      res.status(200).json({ status: 'success', data: { conversation } });
    } catch (error) {
      next(error);
    }
  }

  async deleteConversation(req, res, next) {
    try {
      await conversationService.deleteConversation(req.params.id, req.user.id);
      res.status(200).json({ status: 'success', message: 'Conversation deleted' });
    } catch (error) {
      next(error);
    }
  }

  async chat(req, res, next) {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ status: 'error', message: errors.array()[0]?.msg || 'Invalid chat request', errors: errors.array() });
      }
      const idempotencyKey = req.headers['idempotency-key'] || req.body?.idempotencyKey || null;
      const result = await chatOrchestrator.processChat(
        { conversationId: req.body.conversationId, message: req.body.message, idempotencyKey },
        req.user
      );
      res.status(200).json({ status: 'success', data: result });
    } catch (error) {
      next(error);
    }
  }

  async chatStream(req, res, next) {
    const abortController = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) {
        abortController.abort(new Error('Client disconnected'));
      }
    };
    req.on('close', onClose);

    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ status: 'error', message: errors.array()[0]?.msg || 'Invalid chat request' });
      }

      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      if (typeof res.flushHeaders === 'function') res.flushHeaders();

      const sendEvent = (event, payload) => {
        if (!res.writableEnded) {
          res.write(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
        }
      };

      const idempotencyKey = req.headers['idempotency-key'] || req.body?.idempotencyKey || null;
      const result = await chatOrchestrator.processChat(
        { conversationId: req.body.conversationId, message: req.body.message, idempotencyKey },
        req.user,
        {
          onChunk: (delta) => sendEvent('chunk', { delta }),
          onProgress: (status) => sendEvent('status', status),
          signal: abortController.signal
        }
      );

      sendEvent('done', result);
      if (!res.writableEnded) res.end();
    } catch (error) {
      if (res.headersSent) {
        if (!res.writableEnded) {
          res.write(`event: error\ndata: ${JSON.stringify({ message: error.message || 'Streaming failed', code: error.code || 'STREAM_ERROR' })}\n\n`);
          return res.end();
        }
        return;
      }
      next(error);
    } finally {
      req.off('close', onClose);
    }
  }

  async confirmAction(req, res, next) {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ status: 'error', message: errors.array()[0]?.msg || 'Invalid confirmation request', errors: errors.array() });
      }
      const result = await chatOrchestrator.confirmPendingAction(
        {
          conversationId: req.body.conversationId,
          confirmationId: req.body.confirmationId,
          overrides: req.body.overrides || {},
          decision: req.body.decision || 'confirm'
        },
        req.user
      );
      res.status(200).json({ status: 'success', data: result });
    } catch (error) {
      next(error);
    }
  }

  // --- Task Intelligence ---
  async getPriorityQueue(req, res, next) {
    try {
      const priorityQueue = await intelligenceService.getPriorityQueue(req.user);
      res.status(200).json({ status: 'success', data: priorityQueue });
    } catch (error) {
      next(error);
    }
  }

  async recommendAssignment(req, res, next) {
    try {
      const recommendation = await intelligenceService.recommendTaskAssignment(req.body || {}, req.user);
      res.status(200).json({ status: 'success', data: recommendation });
    } catch (error) {
      next(error);
    }
  }

  async breakdownTask(req, res, next) {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ status: 'error', message: errors.array()[0]?.msg || 'Task title is required' });
      }
      const breakdown = await intelligenceService.breakdownTask(req.body, req.user);
      res.status(200).json({ status: 'success', data: breakdown });
    } catch (error) {
      next(error);
    }
  }

  // --- Business Intelligence & Analytics ---
  async getBusinessIntelligence(req, res, next) {
    try {
      const bi = await intelligenceService.getBusinessIntelligence(req.user, {
        department: req.query.department || null
      });
      res.status(200).json({ status: 'success', data: bi });
    } catch (error) {
      next(error);
    }
  }

  async askAnalytics(req, res, next) {
    try {
      const errors = validationResult(req);
      if (!errors.isEmpty()) {
        return res.status(400).json({ status: 'error', message: errors.array()[0]?.msg || 'Question is required' });
      }
      await systemConfigService.assertAIEnabled();
      const answer = await intelligenceService.answerAnalyticsQuestion(req.body.question, req.user);
      res.status(200).json({ status: 'success', data: answer });
    } catch (error) {
      next(error);
    }
  }

  // --- Predictive Alerts ---
  async getPredictiveAlerts(req, res, next) {
    try {
      const result = await predictiveAlertService.generatePredictiveAlerts(req.user);
      res.status(200).json({ status: 'success', data: result });
    } catch (error) {
      next(error);
    }
  }

  async syncPredictiveAlerts(req, res, next) {
    try {
      const result = await predictiveAlertService.syncPredictiveAlerts(req.user);
      res.status(200).json({ status: 'success', data: result });
    } catch (error) {
      next(error);
    }
  }

  // --- Meeting Intelligence ---
  async getMeetingPrep(req, res, next) {
    try {
      const prep = await meetingIntelligenceService.getMeetingPrep(req.params.meetingId, req.user);
      res.status(200).json({ status: 'success', data: prep });
    } catch (error) {
      next(error);
    }
  }

  async analyzeMeetingTranscript(req, res, next) {
    try {
      const intelligence = await meetingIntelligenceService.analyzeMeetingTranscript(
        req.params.meetingId,
        req.body || {},
        req.user
      );
      res.status(200).json({ status: 'success', data: intelligence });
    } catch (error) {
      next(error);
    }
  }

  async updateMeetingActionItem(req, res, next) {
    try {
      const item = await meetingIntelligenceService.updateActionItemStatus(
        req.params.meetingId,
        req.params.itemId,
        req.body?.status,
        req.user
      );
      res.status(200).json({ status: 'success', data: { item } });
    } catch (error) {
      next(error);
    }
  }

  async suggestMeetingSlots(req, res, next) {
    try {
      const slots = await meetingIntelligenceService.suggestMeetingSlots(req.body || {}, req.user);
      res.status(200).json({ status: 'success', data: slots });
    } catch (error) {
      next(error);
    }
  }

  // --- Command Center & Reports ---
  async commandSearch(req, res, next) {
    try {
      const result = await intelligenceService.commandSearch(req.query.q || '', req.user);
      res.status(200).json({ status: 'success', data: result });
    } catch (error) {
      next(error);
    }
  }

  async generateReport(req, res, next) {
    try {
      await systemConfigService.assertAIEnabled();
      const report = await reportService.generateReport(req.body || {}, req.user);
      res.status(200).json({ status: 'success', data: { report } });
    } catch (error) {
      next(error);
    }
  }

  async listOperatorTools(req, res, next) {
    try {
      const tools = aiToolService.listAuthorizedTools(req.user);
      res.status(200).json({
        status: 'success',
        data: {
          role: req.user.role,
          count: tools.length,
          tools
        }
      });
    } catch (error) {
      next(error);
    }
  }

  async getVoiceConfig(req, res, next) {
    try {
      res.status(200).json({
        status: 'success',
        data: { voice: speechToTextService.getConfig() }
      });
    } catch (error) {
      next(error);
    }
  }

  async transcribeVoice(req, res, next) {
    try {
      const { audioBase64, mimeType, language, browserTranscript } = req.body || {};
      const result = await speechToTextService.transcribeAudio(
        { audioBase64, mimeType, language, browserTranscript },
        req.user
      );
      res.status(200).json({ status: 'success', data: result });
    } catch (error) {
      next(error);
    }
  }
}

module.exports = new AIController();
