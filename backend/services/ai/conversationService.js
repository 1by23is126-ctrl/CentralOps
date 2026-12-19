const { v4: uuidv4 } = require('uuid');
const dbService = require('../../utils/dbService');

const COLLECTION = 'aiConversations';
const MAX_MESSAGES_PER_CONVERSATION = 60;

class ConversationService {
  constructor() {
    this.confirmationLocks = new Map();
  }

  withConfirmationLock(conversationId, fn) {
    const key = String(conversationId);
    const prev = this.confirmationLocks.get(key) || Promise.resolve();
    const run = prev.catch(() => {}).then(() => fn());
    this.confirmationLocks.set(key, run.catch(() => {}));
    return run;
  }

  sanitizeSummary(conv) {
    return {
      id: conv.id,
      title: conv.title || 'New Conversation',
      messageCount: (conv.messages || []).length,
      lastMessagePreview: conv.messages?.length
        ? String(conv.messages[conv.messages.length - 1].content || '').slice(0, 110)
        : '',
      hasPendingAction: Boolean(conv.pendingAction && conv.pendingAction.status === 'pending'),
      createdAt: conv.createdAt,
      updatedAt: conv.updatedAt
    };
  }

  async listConversations(userId) {
    const all = await dbService.findAll(COLLECTION);
    return all
      .filter((c) => String(c.userId) === String(userId))
      .sort((a, b) => new Date(b.updatedAt || b.createdAt) - new Date(a.updatedAt || a.createdAt))
      .map((c) => this.sanitizeSummary(c));
  }

  async getConversation(conversationId, userId) {
    if (!conversationId) return null;
    const conv = await dbService.findById(COLLECTION, String(conversationId));
    if (!conv) {
      const error = new Error('Conversation not found');
      error.statusCode = 404;
      throw error;
    }
    if (String(conv.userId) !== String(userId)) {
      const error = new Error('You do not have permission to access this conversation');
      error.statusCode = 403;
      throw error;
    }
    return conv;
  }

  async createConversation(userId, title = 'New Conversation') {
    const now = new Date().toISOString();
    const conv = {
      id: uuidv4(),
      userId: String(userId),
      title: String(title || 'New Conversation').slice(0, 80),
      messages: [],
      memoryContext: {
        lastEmployeeIds: [],
        lastTaskIds: [],
        lastMeetingIds: [],
        lastTeamIds: [],
        lastAlertIds: [],
        lastPolicyIds: [],
        lastInterviewIds: [],
        lastProjectNames: [],
        lastDepartment: null,
        lastTopic: null,
        pendingClarification: null,
        workingState: {
          activeIntent: null,
          draftEntities: {},
          tone: 'professional',
          lastReferencedEntity: null
        },
        conversationSummary: ''
      },
      pendingAction: null,
      createdAt: now,
      updatedAt: now
    };
    return dbService.create(COLLECTION, conv);
  }

  async getOrCreateConversation(conversationId, userId, initialTitle) {
    if (conversationId) {
      return this.getConversation(conversationId, userId);
    }
    return this.createConversation(userId, initialTitle || 'New Conversation');
  }

  async appendMessages(conversationId, userId, newMessages = [], updates = {}) {
    const conv = await this.getConversation(conversationId, userId);
    const mergedMessages = [...(conv.messages || []), ...newMessages].slice(-MAX_MESSAGES_PER_CONVERSATION);

    let title = conv.title;
    if ((!title || title === 'New Conversation') && newMessages.length > 0) {
      const firstUser = mergedMessages.find((m) => m.role === 'user');
      if (firstUser?.content) {
        title = String(firstUser.content).trim().slice(0, 64);
      }
    }

    const prevMem = conv.memoryContext || {};
    const incomingMem = updates.memoryContext || {};
    const mergedWorkingState = incomingMem.workingState
      ? {
          ...(prevMem.workingState || {}),
          ...incomingMem.workingState,
          draftEntities: {
            ...(prevMem.workingState?.draftEntities || {}),
            ...(incomingMem.workingState?.draftEntities || {})
          }
        }
      : prevMem.workingState || { activeIntent: null, draftEntities: {}, tone: 'professional', lastReferencedEntity: null };

    const nextMemory = updates.memoryContext
      ? { ...prevMem, ...incomingMem, workingState: mergedWorkingState }
      : prevMem;

    const patch = {
      title,
      messages: mergedMessages,
      memoryContext: nextMemory,
      ...(updates.pendingAction !== undefined ? { pendingAction: updates.pendingAction } : {})
    };

    return dbService.update(COLLECTION, conv.id, patch);
  }

  async setPendingAction(conversationId, userId, pendingAction) {
    const conv = await this.getConversation(conversationId, userId);
    return dbService.update(COLLECTION, conv.id, { pendingAction });
  }

  async clearConversation(conversationId, userId) {
    const conv = await this.getConversation(conversationId, userId);
    return dbService.update(COLLECTION, conv.id, {
      title: 'New Conversation',
      messages: [],
      pendingAction: null,
      memoryContext: {
        lastEmployeeIds: [],
        lastTaskIds: [],
        lastMeetingIds: [],
        lastTeamIds: [],
        lastAlertIds: [],
        lastPolicyIds: [],
        lastInterviewIds: [],
        lastProjectNames: [],
        lastDepartment: null,
        lastTopic: null,
        pendingClarification: null,
        workingState: {
          activeIntent: null,
          draftEntities: {},
          tone: 'professional',
          lastReferencedEntity: null
        },
        conversationSummary: ''
      }
    });
  }

  async deleteConversation(conversationId, userId) {
    await this.getConversation(conversationId, userId);
    await dbService.delete(COLLECTION, String(conversationId));
    return { deleted: true };
  }
}

module.exports = new ConversationService();
