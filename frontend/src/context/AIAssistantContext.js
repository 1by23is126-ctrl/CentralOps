import React, { createContext, useContext, useState, useCallback, useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import api from '../services/api';
import { useAuth } from './AuthContext';

const AIAssistantContext = createContext(null);
const API_BASE = process.env.REACT_APP_BACKEND_URL || 'http://localhost:5000/api';
const STREAM_TIMEOUT_MS = 30000;

export const AIAssistantProvider = ({ children }) => {
  const { isAuthenticated, user } = useAuth();
  const navigate = useNavigate();
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [aiConfig, setAiConfig] = useState(null);
  const [conversations, setConversations] = useState([]);
  const [activeConversation, setActiveConversation] = useState(null);
  const [sending, setSending] = useState(false);
  const [streamingContent, setStreamingContent] = useState('');
  const [chatError, setChatError] = useState('');
  const [lastFailedRequest, setLastFailedRequest] = useState(null);
  const [actionBusyId, setActionBusyId] = useState(null);

  const activeUserIdRef = useRef(user?.id || null);
  const sendingRef = useRef(false);

  const loadConfigAndConversations = useCallback(async (expectedUserId = user?.id) => {
    if (!isAuthenticated || !expectedUserId) return;
    try {
      const [cfgRes, convRes] = await Promise.all([
        api.get('/ai/config').catch(() => null),
        api.get('/ai/conversations').catch(() => null)
      ]);
      if (activeUserIdRef.current !== expectedUserId) return;

      if (cfgRes?.data?.data?.config) {
        setAiConfig(cfgRes.data.data.config);
      }
      const list = convRes?.data?.data?.conversations || [];
      setConversations(list);
      if (list.length > 0) {
        const detail = await api.get(`/ai/conversations/${list[0].id}`).catch(() => null);
        if (activeUserIdRef.current !== expectedUserId) return;
        if (detail?.data?.data?.conversation) {
          setActiveConversation(detail.data.data.conversation);
        }
      } else {
        setActiveConversation(null);
      }
    } catch {
      // Non-fatal background init
    }
  }, [isAuthenticated, user?.id]);

  useEffect(() => {
    activeUserIdRef.current = user?.id || null;
    setConversations([]);
    setActiveConversation(null);
    setAiConfig(null);
    setChatError('');
    setLastFailedRequest(null);
    setStreamingContent('');
    setSending(false);
    sendingRef.current = false;
    setActionBusyId(null);

    if (isAuthenticated && user?.id) {
      loadConfigAndConversations(user.id);
    } else {
      setDrawerOpen(false);
    }
  }, [isAuthenticated, user?.id, loadConfigAndConversations]);

  const refreshConversations = useCallback(async () => {
    if (!isAuthenticated) return;
    const res = await api.get('/ai/conversations');
    setConversations(res.data?.data?.conversations || []);
  }, [isAuthenticated]);

  const selectConversation = useCallback(async (id) => {
    if (!id) return;
    setChatError('');
    setLastFailedRequest(null);
    try {
      const res = await api.get(`/ai/conversations/${id}`);
      setActiveConversation(res.data?.data?.conversation || null);
    } catch (err) {
      setChatError(err?.response?.data?.message || 'Unable to load selected conversation.');
    }
  }, []);

  const startNewConversation = useCallback(async () => {
    setChatError('');
    setLastFailedRequest(null);
    setStreamingContent('');
    try {
      const res = await api.post('/ai/conversations', { title: 'New Conversation' });
      const conv = res.data?.data?.conversation;
      if (conv) {
        setActiveConversation(conv);
        await refreshConversations();
      }
      return conv;
    } catch (err) {
      setChatError(err?.response?.data?.message || 'Unable to create a new conversation.');
      return null;
    }
  }, [refreshConversations]);

  const clearCurrentConversation = useCallback(async () => {
    if (!activeConversation?.id || sendingRef.current) return;
    setChatError('');
    setLastFailedRequest(null);
    try {
      const res = await api.post(`/ai/conversations/${activeConversation.id}/clear`);
      setActiveConversation(res.data?.data?.conversation || null);
      await refreshConversations();
    } catch (err) {
      setChatError(err?.response?.data?.message || 'Unable to clear conversation.');
    }
  }, [activeConversation?.id, refreshConversations]);

  const deleteConversation = useCallback(async (id) => {
    if (!id || sendingRef.current) return;
    setChatError('');
    try {
      await api.delete(`/ai/conversations/${id}`);
      if (activeConversation?.id === id) {
        setActiveConversation(null);
      }
      await refreshConversations();
    } catch (err) {
      setChatError(err?.response?.data?.message || 'Unable to delete conversation.');
    }
  }, [activeConversation?.id, refreshConversations]);

  const applyClientEffects = useCallback(
    (payload) => {
      const msg = payload?.message;
      const effects = Array.isArray(msg?.clientEffects)
        ? msg.clientEffects
        : msg?.clientEffect
          ? [msg.clientEffect]
          : [];
      for (const eff of effects) {
        if (eff?.type === 'navigate' && eff.path) {
          navigate(eff.path, eff.state ? { state: eff.state } : undefined);
        }
      }
    },
    [navigate]
  );

  const sendMessage = useCallback(async (text, explicitConversationId = null) => {
    const trimmed = String(text || '').trim();
    if (!trimmed || sendingRef.current) return null;
    if (trimmed.length > 8000) {
      setChatError('Message must be 8000 characters or fewer.');
      return null;
    }

    const requestUserId = activeUserIdRef.current;
    const targetConvId = explicitConversationId || activeConversation?.id || null;

    setChatError('');
    setLastFailedRequest(null);
    sendingRef.current = true;
    setSending(true);
    setStreamingContent('');

    // Optimistic user message display
    const optimisticId = `opt-${Date.now()}`;
    const optimisticUser = {
      id: optimisticId,
      role: 'user',
      content: trimmed,
      createdAt: new Date().toISOString()
    };
    setActiveConversation((prev) =>
      prev
        ? { ...prev, messages: [...(prev.messages || []), optimisticUser] }
        : { id: targetConvId, title: trimmed.slice(0, 60), messages: [optimisticUser] }
    );

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(new Error('Request timed out waiting for CentralOps AI.')), STREAM_TIMEOUT_MS);

    try {
      const token = localStorage.getItem('token');
      const response = await fetch(`${API_BASE}/ai/chat/stream`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          ...(token ? { Authorization: `Bearer ${token}` } : {})
        },
        body: JSON.stringify({ conversationId: targetConvId, message: trimmed }),
        signal: controller.signal
      });

      if (response.status === 401) {
        localStorage.removeItem('token');
        localStorage.removeItem('user');
        window.location.href = '/login';
        return null;
      }

      const contentType = response.headers.get('content-type') || '';
      if (!response.ok) {
        const errBody = await response.json().catch(() => ({}));
        throw new Error(errBody.message || `AI request failed (${response.status}).`);
      }

      if (contentType.includes('text/event-stream') && response.body) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        let finalPayload = null;

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const events = buffer.split('\n\n');
          buffer = events.pop() || '';
          for (const rawEvent of events) {
            const lines = rawEvent.split('\n');
            const eventName = (lines.find((l) => l.startsWith('event:')) || '').slice(6).trim();
            const dataLine = (lines.find((l) => l.startsWith('data:')) || '').slice(5).trim();
            if (!dataLine) continue;
            let parsed;
            try {
              parsed = JSON.parse(dataLine);
            } catch {
              continue;
            }
            if (eventName === 'chunk' && parsed.delta) {
              setStreamingContent((prev) => prev + parsed.delta);
            } else if (eventName === 'done') {
              finalPayload = parsed;
            } else if (eventName === 'error') {
              throw new Error(parsed.message || 'AI streaming error');
            }
          }
        }

        if (activeUserIdRef.current !== requestUserId) return null;

        if (finalPayload?.conversation) {
          setActiveConversation(finalPayload.conversation);
          setStreamingContent('');
          applyClientEffects(finalPayload);
          await refreshConversations();
          return finalPayload;
        }
        throw new Error('Streaming response ended unexpectedly before completion.');
      }

      // Non-SSE 200 JSON response fallback
      const jsonBody = await response.json();
      const data = jsonBody?.data;
      if (activeUserIdRef.current !== requestUserId) return null;
      if (data?.conversation) {
        setActiveConversation(data.conversation);
        applyClientEffects(data);
        await refreshConversations();
      }
      return data;
    } catch (err) {
      if (activeUserIdRef.current !== requestUserId) return null;
      // Remove unpersisted optimistic message on failure so Retry doesn't duplicate it
      setActiveConversation((prev) => {
        if (!prev) return prev;
        const filtered = (prev.messages || []).filter((m) => m.id !== optimisticId);
        return prev.id === null && filtered.length === 0 ? null : { ...prev, messages: filtered };
      });
      const msg =
        err?.name === 'AbortError'
          ? 'Request timed out waiting for CentralOps AI. Please retry.'
          : err?.response?.data?.message || err?.message || 'Unable to reach CentralOps AI Assistant.';
      setChatError(msg);
      setLastFailedRequest({ text: trimmed, conversationId: targetConvId });
      return null;
    } finally {
      clearTimeout(timeoutId);
      sendingRef.current = false;
      setSending(false);
      setStreamingContent('');
    }
  }, [activeConversation?.id, applyClientEffects, refreshConversations]);

  const retryLastMessage = useCallback(async () => {
    if (!lastFailedRequest?.text || sendingRef.current) return null;
    const { text, conversationId } = lastFailedRequest;
    return sendMessage(text, conversationId);
  }, [lastFailedRequest, sendMessage]);

  const confirmAction = useCallback(async (conversationId, confirmationId, decision = 'confirm', overrides = {}) => {
    if (!conversationId || !confirmationId || actionBusyId) return null;
    setActionBusyId(confirmationId);
    setChatError('');
    try {
      const res = await api.post('/ai/actions/confirm', {
        conversationId,
        confirmationId,
        decision,
        overrides
      });
      const data = res.data?.data;
      if (data?.conversation) {
        setActiveConversation(data.conversation);
        applyClientEffects(data);
        await refreshConversations();
      }
      return data;
    } catch (err) {
      setChatError(err?.response?.data?.message || 'Unable to confirm AI action.');
      return null;
    } finally {
      setActionBusyId(null);
    }
  }, [actionBusyId, applyClientEffects, refreshConversations]);

  const openAssistantWithPrompt = useCallback(async (prompt, { openDrawer = true } = {}) => {
    if (openDrawer) setDrawerOpen(true);
    if (prompt) {
      await sendMessage(prompt);
    }
  }, [sendMessage]);

  return (
    <AIAssistantContext.Provider
      value={{
        drawerOpen,
        setDrawerOpen,
        aiConfig,
        conversations,
        activeConversation,
        sending,
        streamingContent,
        chatError,
        canRetry: Boolean(lastFailedRequest?.text),
        actionBusyId,
        loadConfigAndConversations,
        selectConversation,
        startNewConversation,
        clearCurrentConversation,
        deleteConversation,
        sendMessage,
        retryLastMessage,
        confirmAction,
        openAssistantWithPrompt
      }}
    >
      {children}
    </AIAssistantContext.Provider>
  );
};

export const useAIAssistant = () => {
  const ctx = useContext(AIAssistantContext);
  if (!ctx) throw new Error('useAIAssistant must be used within AIAssistantProvider');
  return ctx;
};
