import React, { useState, useRef, useEffect } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { useAuth } from '../context/AuthContext';
import { useAIAssistant } from '../context/AIAssistantContext';
import { AIMessageRenderer, MarkdownBlock } from './AIMessageRenderer';
import { resolveUnifiedCommandState } from './ai/AcousticCommandBar';
import { useSpeechRecognition } from '../hooks/useSpeechRecognition';
import { drawerVariants } from '../lib/motion';
import {
  SparklesIcon,
  XMarkIcon,
  PaperAirplaneIcon,
  MicrophoneIcon,
  StopIcon,
  PlusIcon,
  TrashIcon,
  ArrowsPointingOutIcon,
  ArrowPathIcon
} from '@heroicons/react/24/outline';

const AIAssistantWidget = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const {
    drawerOpen,
    setDrawerOpen,
    aiConfig,
    conversations,
    activeConversation,
    sending,
    streamingContent,
    executionPhase,
    liveProgress,
    chatError,
    canRetry,
    actionBusyId,
    selectConversation,
    startNewConversation,
    clearCurrentConversation,
    sendMessage,
    retryLastMessage,
    confirmAction
  } = useAIAssistant();

  const [input, setInput] = useState('');
  const inputRef = useRef('');
  const endRef = useRef(null);

  useEffect(() => {
    inputRef.current = input;
  }, [input]);

  const {
    isListening,
    isProcessing: isVoiceProcessing,
    transcriptReady,
    interimTranscript,
    isTranscribing,
    voiceError,
    canRetryTranscription,
    clearVoiceError,
    clearTranscriptReady,
    stopListening,
    cancelListening,
    retryTranscription,
    toggleListening
  } = useSpeechRecognition({
    getBaseText: () => inputRef.current,
    onTranscript: (spokenText) => setInput(spokenText)
  });

  const commandState = resolveUnifiedCommandState({
    isListening,
    isTranscribing,
    sending,
    executionPhase,
    chatError
  });

  useEffect(() => {
    if (!drawerOpen && isListening) {
      stopListening();
    }
  }, [drawerOpen, isListening, stopListening]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeConversation?.messages?.length, streamingContent, drawerOpen]);

  const roleStarters =
    user?.role === 'employee'
      ? [
          'Show all overdue tasks',
          'What are the most urgent priorities?',
          'Which meetings are scheduled tomorrow?'
        ]
      : [
          'How many employees are currently active?',
          'Which employees have the highest workload?',
          'Create a task for the Operations team to review SLA compliance by Friday'
        ];

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (isListening) stopListening();
    if (!input.trim() || sending || isVoiceProcessing) return;
    clearVoiceError();
    clearTranscriptReady();
    const text = input;
    setInput('');
    inputRef.current = '';
    await sendMessage(text);
  };

  if (location.pathname === '/ai-assistant' && !drawerOpen) {
    return null;
  }

  return (
    <>
      {!drawerOpen && (
        <motion.button
          type="button"
          whileHover={{ y: -2 }}
          whileTap={{ scale: 0.98 }}
          transition={{ duration: 0.16 }}
          onClick={() => setDrawerOpen(true)}
          aria-label="Open CentralOps AI Assistant"
          data-testid="ai-floating-trigger"
          className="fixed bottom-4 right-4 sm:bottom-5 sm:right-5 z-40 max-w-[calc(100vw-2rem)] inline-flex items-center gap-2 px-3.5 py-2 sm:px-4 sm:py-2.5 rounded-full luxury-card-featured border border-[color:var(--border-strong)] hover:border-[color:var(--gold)] text-primary shadow-[0_10px_28px_-6px_rgba(15,23,42,0.28)] hover:shadow-[0_14px_32px_-6px_rgba(15,23,42,0.34)] transition-all duration-200"
        >
          <SparklesIcon className="w-4 h-4 text-[color:var(--gold-champagne)] flex-shrink-0" />
          <span className="text-xs sm:text-[13px] font-semibold tracking-tight whitespace-nowrap">
            Ask CentralOps AI
          </span>
        </motion.button>
      )}

      <AnimatePresence>
        {drawerOpen && (
          <motion.div
            variants={drawerVariants}
            initial="initial"
            animate="animate"
            exit="exit"
            className="fixed inset-y-0 right-0 sm:top-auto sm:bottom-5 sm:right-5 z-50 w-full sm:w-[390px] sm:h-[min(600px,calc(100vh-2.5rem))] luxury-card-featured border app-border sm:rounded-2xl shadow-2xl flex flex-col overflow-hidden"
            role="dialog"
            aria-label="CentralOps AI Assistant"
            data-testid="ai-assistant-drawer"
          >
          <div className="px-4 py-2.5 border-b app-border flex items-center justify-between gap-2 muted-bg">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-lg bg-[#d4af37]/15 border border-[#d4af37]/30 flex items-center justify-center flex-shrink-0">
                <SparklesIcon className="w-4 h-4 text-[#d4af37]" />
              </div>
              <div className="min-w-0">
                <h2 className="text-[13px] font-bold tracking-wider text-primary truncate">
                  CENTRALOPS AI
                </h2>
                <p className="text-[11px] text-secondary truncate">
                  {String(user?.role || 'employee').toUpperCase()} Scope · {aiConfig?.activeProvider || 'local-engine'} ·{' '}
                  <span className="font-mono text-[#e8cf88]">{commandState.replace(/_/g, ' ')}</span>
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={startNewConversation}
                title="New conversation"
                className="p-1.5 rounded-lg text-secondary hover:text-primary hover:bg-[color:var(--bg-surface)]"
              >
                <PlusIcon className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={clearCurrentConversation}
                title="Clear conversation"
                className="p-1.5 rounded-lg text-secondary hover:text-primary hover:bg-[color:var(--bg-surface)]"
              >
                <TrashIcon className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setDrawerOpen(false);
                  navigate('/ai-assistant');
                }}
                title="Open full screen"
                className="p-1.5 rounded-lg text-secondary hover:text-primary hover:bg-[color:var(--bg-surface)]"
              >
                <ArrowsPointingOutIcon className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                aria-label="Close AI Assistant"
                className="p-1.5 rounded-lg text-secondary hover:text-primary hover:bg-[color:var(--bg-surface)]"
              >
                <XMarkIcon className="w-4 h-4" />
              </button>
            </div>
          </div>

          {conversations.length > 0 && (
            <div className="px-4 py-2 border-b app-border flex items-center gap-2">
              <select
                aria-label="Select conversation"
                value={activeConversation?.id || ''}
                onChange={(e) => e.target.value && selectConversation(e.target.value)}
                className="w-full ops-input px-2.5 py-1.5 text-xs"
              >
                {conversations.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title} ({c.messageCount})
                  </option>
                ))}
              </select>
            </div>
          )}

          <div className="flex-1 overflow-y-auto p-3.5 space-y-3">
            {(!activeConversation?.messages || activeConversation.messages.length === 0) && !streamingContent && (
              <div className="py-5 text-center space-y-2.5">
                <SparklesIcon className="w-7 h-7 text-[#d4af37] mx-auto" />
                <p className="text-sm font-semibold text-primary">Ask anything about live CentralOps operations</p>
                <p className="text-xs text-secondary">
                  Answers use your role-authorized records and support multi-turn follow-ups and confirmed actions.
                </p>
                <div className="space-y-1.5 pt-1.5 text-left">
                  {roleStarters.map((q) => (
                    <button
                      key={q}
                      type="button"
                      onClick={() => sendMessage(q)}
                      className="w-full text-left px-3 py-2 rounded-lg muted-bg border app-border text-[13px] text-secondary hover:text-primary hover:border-[#d4af37]/40 transition-colors"
                    >
                      {q}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {(activeConversation?.messages || []).map((msg) => (
              <AIMessageRenderer
                key={msg.id}
                message={msg}
                conversationId={activeConversation.id}
                onFollowUp={(q) => sendMessage(q)}
                onConfirmAction={confirmAction}
                actionBusyId={actionBusyId}
                onNavigate={() => setDrawerOpen(false)}
              />
            ))}

            {streamingContent && (
              <div className="muted-bg border app-border rounded-xl px-3.5 py-3">
                <MarkdownBlock content={streamingContent} />
                <span className="inline-block w-2 h-3 bg-[#d4af37] animate-pulse ml-1" />
              </div>
            )}

            {sending && !streamingContent && (
              <div className="flex items-center gap-2 text-xs text-muted px-2 py-1">
                <div className="flex items-center gap-1">
                  <span className="w-1.5 h-1.5 rounded-full bg-[#e8cf88] animate-pulse" />
                  <span className="w-1.5 h-1.5 rounded-full bg-[#e8cf88] animate-pulse [animation-delay:150ms]" />
                  <span className="w-1.5 h-1.5 rounded-full bg-[#e8cf88] animate-pulse [animation-delay:300ms]" />
                </div>
                <span>{liveProgress?.label || 'CENTRALOPS AI is thinking...'}</span>
              </div>
            )}

            {chatError && (
              <div className="p-2.5 rounded-lg bg-red-500/10 border border-red-500/30 text-xs text-red-400 flex items-center justify-between gap-2">
                <span>{chatError}</span>
                {canRetry && (
                  <button
                    type="button"
                    onClick={retryLastMessage}
                    disabled={sending}
                    className="inline-flex items-center gap-1 px-2 py-1 rounded bg-red-500/20 hover:bg-red-500/30 text-red-200 font-medium flex-shrink-0"
                  >
                    <ArrowPathIcon className="w-3 h-3" /> Retry
                  </button>
                )}
              </div>
            )}

            <div ref={endRef} />
          </div>

          {voiceError && (
            <div className="mx-3 mb-1 px-2.5 py-1.5 rounded-lg bg-amber-500/10 border border-amber-500/25 text-[11px] text-amber-300 flex items-center justify-between gap-2">
              <span>{voiceError}</span>
              <div className="flex items-center gap-2 flex-shrink-0">
                {canRetryTranscription && (
                  <button type="button" onClick={retryTranscription} className="underline">
                    Retry
                  </button>
                )}
                <button type="button" onClick={clearVoiceError} className="underline">
                  Dismiss
                </button>
              </div>
            </div>
          )}

          {(isListening || isVoiceProcessing || (transcriptReady && input.trim()) || sending) && (
            <div className="mx-3 mb-1 px-2.5 py-1.5 rounded-lg bg-[#d4af37]/10 border border-[#d4af37]/30 text-[11px] text-[#e8cf88] flex items-center justify-between gap-2 min-w-0">
              <div className="flex items-center gap-2 min-w-0">
                {isListening && <span className="w-1.5 h-1.5 rounded-full bg-rose-400 animate-ping flex-shrink-0" />}
                <span className="truncate">
                  {isListening
                    ? interimTranscript
                      ? `Listening · Press Enter to finish ("${interimTranscript}")`
                      : 'Listening · Press Enter to finish'
                    : isVoiceProcessing || sending
                      ? 'Processing command...'
                      : 'Transcript ready · Press Enter to send'}
                </span>
              </div>
              {isListening && (
                <button type="button" onClick={cancelListening} className="text-muted hover:text-primary flex-shrink-0">
                  Cancel
                </button>
              )}
            </div>
          )}

          <form onSubmit={handleSubmit} className="p-3 border-t app-border flex items-center gap-1.5">
            <input
              type="text"
              value={input}
              maxLength={8000}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && isListening) {
                  e.preventDefault();
                  e.stopPropagation();
                  stopListening();
                } else if (e.key === 'Enter' && (isVoiceProcessing || sending)) {
                  e.preventDefault();
                }
              }}
              placeholder={isListening ? 'Listening... speak command' : 'Ask a question or speak a command...'}
              className="flex-1 ops-input px-3 py-2 text-sm"
            />
            <button
              type="button"
              onClick={toggleListening}
              disabled={sending}
              aria-label={isListening ? 'Stop voice input' : 'Start voice input'}
              aria-pressed={isListening}
              data-testid="ai-widget-mic-btn"
              className={`px-2.5 py-2 rounded-lg border flex items-center justify-center transition-colors ${
                isListening
                  ? 'bg-rose-500/20 border-rose-500/50 text-rose-300'
                  : 'ops-btn-secondary text-secondary hover:text-primary'
              }`}
            >
              {isListening ? <StopIcon className="w-4 h-4" /> : <MicrophoneIcon className="w-4 h-4" />}
            </button>
            <button
              type="submit"
              disabled={!input.trim() || sending}
              aria-label="Send AI message"
              className="ops-btn-primary px-3 py-2 rounded-lg flex items-center justify-center"
            >
              <PaperAirplaneIcon className="w-4 h-4" />
            </button>
          </form>
          </motion.div>
        )}
      </AnimatePresence>
    </>
  );
};

export default AIAssistantWidget;
