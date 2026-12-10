import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { useAuth } from '../context/AuthContext';
import { useAIAssistant } from '../context/AIAssistantContext';
import api from '../services/api';
import {
  SectionCard,
  StatusPill,
  LoadingState,
  ErrorBanner,
  EmptyState,
  OpsTabs,
  CircularProgress
} from '../components/OpsUI';
import { AIMessageRenderer, MarkdownBlock } from '../components/AIMessageRenderer';
import { useSpeechRecognition } from '../hooks/useSpeechRecognition';
import { MOTION_DURATION, MOTION_EASE } from '../lib/motion';
import {
  SparklesIcon,
  PaperAirplaneIcon,
  MicrophoneIcon,
  StopIcon,
  ArrowPathIcon,
  ClipboardDocumentIcon,
  CheckIcon,
  BoltIcon,
  PlusIcon,
  TrashIcon,
  ChartBarSquareIcon,
  XMarkIcon,
  Bars3BottomLeftIcon,
  ArrowDownIcon,
  ArrowRightIcon,
  MagnifyingGlassIcon,
  UsersIcon,
  ExclamationTriangleIcon,
  CalendarIcon,
  ChartBarIcon,
  ShieldCheckIcon,
  ChatBubbleLeftRightIcon,
} from '@heroicons/react/24/outline';

const BRIEF_OPTIONS = [
  { id: 'standup', label: 'Daily Standup Brief' },
  { id: 'risk_escalation', label: 'Risk Escalation Brief' },
  { id: 'compliance_reminder', label: 'Compliance Reminder' },
  { id: 'meeting_agenda', label: 'Meeting Agenda' },
];

const extractAIError = (err, fallback) => {
  if (err?.code === 'ECONNABORTED') {
    return 'Request timed out waiting for the CentralOps AI backend. Please retry.';
  }
  if (!err?.response) {
    return err?.message || 'Unable to connect to the CentralOps backend API. Ensure port 5000 is running.';
  }
  return err.response.data?.message || fallback;
};

const HealthGauge = ({ value = 0, label = '' }) => (
  <div className="flex items-center gap-4 px-5 py-4">
    <CircularProgress value={value} size={84} strokeWidth={7} />
    <div>
      <p className="text-xs font-semibold text-primary">{label || 'Healthy'}</p>
      <p className="text-[11px] text-muted mt-0.5">Weighted operational health index out of 100</p>
    </div>
  </div>
);

const AIHub = () => {
  const { user } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const canManage = user?.role === 'admin' || user?.role === 'manager';

  const [overview, setOverview] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [activeTab, setActiveTab] = useState('copilot');

  const {
    aiConfig,
    conversations,
    activeConversation,
    sending,
    streamingContent,
    chatError,
    canRetry,
    actionBusyId,
    selectConversation,
    startNewConversation,
    clearCurrentConversation,
    deleteConversation,
    sendMessage,
    retryLastMessage,
    confirmAction
  } = useAIAssistant();

  const [queryInput, setQueryInput] = useState('');
  const [historyOpen, setHistoryOpen] = useState(true);
  const [mobileHistoryOpen, setMobileHistoryOpen] = useState(false);
  const [threadSearch, setThreadSearch] = useState('');
  const [insightsOpen, setInsightsOpen] = useState(false);
  const [showScrollDown, setShowScrollDown] = useState(false);
  const initialQueryHandled = useRef(false);
  const scrollContainerRef = useRef(null);
  const chatEndRef = useRef(null);
  const textareaRef = useRef(null);
  const queryInputRef = useRef('');

  useEffect(() => {
    queryInputRef.current = queryInput;
  }, [queryInput]);

  const {
    isSupported: voiceSupported,
    isListening,
    voiceError,
    clearVoiceError,
    stopListening,
    toggleListening
  } = useSpeechRecognition({
    getBaseText: () => queryInputRef.current,
    onTranscript: (spokenText) => {
      setQueryInput(spokenText);
    }
  });

  const [scanning, setScanning] = useState(false);
  const [scanNotice, setScanNotice] = useState('');
  const [briefType, setBriefType] = useState('standup');
  const [draft, setDraft] = useState(null);
  const [drafting, setDrafting] = useState(false);
  const [copied, setCopied] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [publishNotice, setPublishNotice] = useState('');

  const fetchOverview = useCallback(async ({ showFullLoader = false } = {}) => {
    setError('');
    if (showFullLoader) setLoading(true);
    try {
      const res = await api.get('/ai/overview');
      setOverview(res.data?.data?.overview || null);
    } catch (err) {
      setError(extractAIError(err, 'Failed to load AI operations intelligence.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchOverview({ showFullLoader: true });
  }, [fetchOverview]);

  const sendQuery = useCallback(
    async (text) => {
      const trimmed = String(text || '').trim();
      if (!trimmed || sending) return;
      if (isListening) {
        stopListening();
      }
      clearVoiceError();
      setQueryInput('');
      queryInputRef.current = '';
      if (textareaRef.current) {
        textareaRef.current.style.height = 'auto';
      }
      await sendMessage(trimmed);
    },
    [sending, isListening, stopListening, clearVoiceError, sendMessage]
  );

  useEffect(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 144)}px`;
  }, [queryInput]);

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeConversation?.messages?.length, streamingContent]);

  const handleChatScroll = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    setShowScrollDown(distanceFromBottom > 120);
  }, []);

  const scrollToBottom = useCallback(() => {
    chatEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, []);

  const filteredConversations = useMemo(() => {
    const q = threadSearch.trim().toLowerCase();
    if (!q) return conversations;
    return conversations.filter((c) => (c.title || '').toLowerCase().includes(q));
  }, [conversations, threadSearch]);

  const getPrecedingUserPrompt = useCallback(
    (index) => {
      const msgs = activeConversation?.messages || [];
      for (let i = index - 1; i >= 0; i -= 1) {
        if (msgs[i]?.role === 'user' && msgs[i]?.content) {
          return msgs[i].content;
        }
      }
      return null;
    },
    [activeConversation?.messages]
  );

  useEffect(() => {
    const q = searchParams.get('q');
    if (q && !initialQueryHandled.current && !loading) {
      initialQueryHandled.current = true;
      setActiveTab('copilot');
      sendQuery(q);
      setSearchParams({}, { replace: true });
    }
  }, [searchParams, setSearchParams, loading, sendQuery]);

  const handleRunScan = async () => {
    setScanning(true);
    setScanNotice('');
    setError('');
    try {
      const res = await api.post('/ai/run-scan');
      const data = res.data?.data;
      if (data?.overview) setOverview(data.overview);
      setScanNotice(
        `Scan complete: ${data?.taskAnalysis?.tasksAnalyzed || 0} task(s) evaluated, ${data?.employeesChecked || 0} member workload(s) checked.`
      );
    } catch (err) {
      setError(extractAIError(err, 'Operations scan failed.'));
    } finally {
      setScanning(false);
    }
  };

  const handleGenerateDraft = async (selectedType = briefType) => {
    setDrafting(true);
    setPublishNotice('');
    setError('');
    try {
      const res = await api.post('/ai/draft-brief', { briefType: selectedType });
      setDraft(res.data?.data?.brief || null);
    } catch (err) {
      setError(extractAIError(err, 'Failed to generate brief.'));
    } finally {
      setDrafting(false);
    }
  };

  const handleCopyDraft = () => {
    if (!draft) return;
    navigator.clipboard?.writeText(`${draft.title}\n\n${draft.body}`);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handlePublishDraft = async () => {
    if (!draft) return;
    setPublishing(true);
    setPublishNotice('');
    setError('');
    try {
      await api.post('/alerts', {
        type: draft.suggestedType || 'INTERNAL_ANNOUNCEMENT',
        title: draft.title,
        message: draft.body,
        severity: draft.suggestedSeverity || 'medium',
        priority: draft.suggestedSeverity || 'medium',
        department: 'all',
        metadata: { source: 'ai-brief-drafter', briefType: draft.briefType }
      });
      setPublishNotice('Published to Alerts Center.');
      fetchOverview();
    } catch (err) {
      setError(extractAIError(err, 'Failed to publish brief.'));
    } finally {
      setPublishing(false);
    }
  };

  if (loading) return <LoadingState label="Initializing CentralOps AI..." />;

  const starterPrompts =
    user?.role === 'employee'
      ? [
          {
            title: 'Overdue Tasks',
            prompt: 'Show all overdue tasks',
            icon: ExclamationTriangleIcon
          },
          {
            title: 'Urgent Priorities',
            prompt: 'What are the most urgent priorities?',
            icon: BoltIcon
          },
          {
            title: 'Tomorrow’s Schedule',
            prompt: 'Which meetings are scheduled tomorrow?',
            icon: CalendarIcon
          },
          {
            title: 'Policy Compliance',
            prompt: 'Summarize my pending compliance acknowledgments',
            icon: ShieldCheckIcon
          }
        ]
      : [
          {
            title: 'Active Workforce',
            prompt: 'How many employees are currently active?',
            icon: UsersIcon
          },
          {
            title: 'Workload Balance',
            prompt: 'Which employees have the highest workload?',
            icon: ChartBarIcon
          },
          {
            title: 'Weekly Performance',
            prompt: 'Summarize this week’s company performance',
            icon: SparklesIcon
          },
          {
            title: 'Overdue & Blockers',
            prompt: 'Show overdue tasks and critical bottlenecks',
            icon: ExclamationTriangleIcon
          }
        ];

  const firstName = user?.name?.split(' ')[0] || 'there';
  const activeMessages = activeConversation?.messages || [];

  const renderConversationList = (isMobile = false) => (
    <>
      <div className="p-3 border-b app-border space-y-2.5 shrink-0">
        <button
          type="button"
          onClick={() => {
            startNewConversation();
            if (isMobile) setMobileHistoryOpen(false);
          }}
          className="w-full px-3 py-2 rounded-xl surface-bg border border-[#d4af37]/30 hover:border-[#e8cf88]/65 text-[#e8cf88] text-[13px] font-medium flex items-center justify-center gap-2 transition-colors"
        >
          <PlusIcon className="w-4 h-4" />
          <span>New conversation</span>
        </button>

        {conversations.length > 3 && (
          <div className="relative">
            <MagnifyingGlassIcon className="w-3.5 h-3.5 text-muted absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={threadSearch}
              onChange={(e) => setThreadSearch(e.target.value)}
              placeholder="Filter threads..."
              aria-label="Filter conversations"
              className="w-full ops-input pl-8 pr-2.5 py-1.5 text-xs"
            />
          </div>
        )}
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto p-2.5 space-y-1">
        {filteredConversations.length === 0 ? (
          <div className="px-3 py-6 text-center space-y-1.5">
            <ChatBubbleLeftRightIcon className="w-5 h-5 text-muted mx-auto opacity-70" />
            <p className="text-xs text-muted">
              {conversations.length === 0 ? 'No saved conversations yet.' : 'No matching conversations.'}
            </p>
          </div>
        ) : (
          filteredConversations.map((conv) => {
            const isActive = activeConversation?.id === conv.id;
            return (
              <div
                key={conv.id}
                className={`group flex items-center justify-between gap-1.5 px-3 py-2 rounded-xl text-[13px] transition-colors ${
                  isActive
                    ? 'bg-[color:var(--gold-soft)] text-[color:var(--gold-champagne)] border border-[color:var(--border-strong)] font-medium'
                    : 'text-secondary hover:text-primary hover-surface border border-transparent'
                }`}
              >
                <button
                  type="button"
                  onClick={() => {
                    selectConversation(conv.id);
                    if (isMobile) setMobileHistoryOpen(false);
                  }}
                  className="flex-1 text-left min-w-0"
                >
                  <p className="truncate">{conv.title}</p>
                  {typeof conv.messageCount === 'number' && (
                    <p className="text-[11px] text-muted mt-0.5">
                      {conv.messageCount} {conv.messageCount === 1 ? 'message' : 'messages'}
                    </p>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => deleteConversation(conv.id)}
                  disabled={sending}
                  aria-label="Delete conversation"
                  className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 text-muted hover:text-rose-400 p-1 rounded-md flex-shrink-0 transition-opacity"
                >
                  <TrashIcon className="w-3.5 h-3.5" />
                </button>
              </div>
            );
          })
        )}
      </div>

      {overview?.health && (
        <button
          type="button"
          onClick={() => {
            setInsightsOpen((p) => !p);
            if (isMobile) setMobileHistoryOpen(false);
          }}
          className="shrink-0 p-3 border-t app-border flex items-center justify-between gap-2.5 hover-surface transition-colors text-left"
        >
          <div className="min-w-0">
            <p className="text-[11px] uppercase tracking-wider text-muted">Workspace Health</p>
            <p className="text-xs font-semibold text-[#e8cf88] truncate mt-0.5">
              {overview.health.overall}/100 · {overview.health.healthLabel || 'Healthy'}
            </p>
          </div>
          <span className="text-[11px] text-secondary flex-shrink-0">
            {insightsOpen ? 'Hide' : 'View'}
          </span>
        </button>
      )}
    </>
  );

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-2.5" data-testid="ai-hub-page">
      {/* Compact Workspace Header */}
      <div className="shrink-0 flex flex-col gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl luxury-card flex items-center justify-center flex-shrink-0 border border-[#d4af37]/30">
              <SparklesIcon className="w-4 h-4 text-[#e8cf88]" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h1 className="text-lg sm:text-xl font-semibold text-primary tracking-tight">CentralOps AI</h1>
                <StatusPill label={`${user?.role || 'user'} scope`} tone="gold" dot={false} />
                <span className="hidden sm:inline text-xs text-muted">
                  · {aiConfig?.activeProvider || 'local-engine'}
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => fetchOverview()}
              className="ops-btn-secondary px-3 py-1.5 rounded-lg text-xs flex items-center gap-1.5"
            >
              <ArrowPathIcon className="w-3.5 h-3.5" /> Refresh
            </button>
            {canManage && (
              <button
                type="button"
                onClick={handleRunScan}
                disabled={scanning}
                data-testid="run-ai-scan-btn"
                className="ops-btn-primary px-3.5 py-1.5 rounded-lg text-xs flex items-center gap-1.5"
              >
                <BoltIcon className="w-3.5 h-3.5" />
                {scanning ? 'Scanning...' : 'Run Risk Scan'}
              </button>
            )}
          </div>
        </div>

        <OpsTabs
          activeTab={activeTab}
          onChange={setActiveTab}
          layoutGroup="aihub-tabs"
          tabs={[
            { id: 'copilot', label: 'Assistant' },
            { id: 'risks', label: `Risk & Workload (${overview?.taskRiskAnalysis?.flaggedTasks?.length || 0})` },
            ...(canManage ? [{ id: 'briefs', label: 'Brief Drafter' }] : []),
          ]}
        />
      </div>

      {error && (
        <div className="shrink-0">
          <ErrorBanner message={error} onRetry={() => fetchOverview({ showFullLoader: !overview })} />
        </div>
      )}

      {scanNotice && (
        <div className="shrink-0 px-4 py-2 rounded-xl bg-emerald-500/10 border border-emerald-500/25 flex items-center gap-2 text-xs text-emerald-300">
          <CheckIcon className="w-4 h-4 flex-shrink-0" />
          <span>{scanNotice}</span>
        </div>
      )}

      {activeTab === 'copilot' && (
        <div className="flex-1 min-h-0 luxury-card-featured rounded-2xl flex overflow-hidden relative">
          {/* Desktop Collapsible Conversation Sidebar */}
          <aside
            aria-label="Conversation history"
            className={`hidden md:flex flex-col min-h-0 inset-bg transition-all duration-200 ease-out shrink-0 ${
              historyOpen ? 'w-64 lg:w-72 border-r app-border opacity-100' : 'w-0 border-r-0 opacity-0 overflow-hidden'
            }`}
          >
            {historyOpen && renderConversationList(false)}
          </aside>

          {/* Mobile Conversation History Overlay */}
          <AnimatePresence>
            {mobileHistoryOpen && (
              <div className="fixed inset-0 z-50 md:hidden flex">
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  onClick={() => setMobileHistoryOpen(false)}
                  className="fixed inset-0 bg-black/60 backdrop-blur-sm"
                />
                <motion.aside
                  initial={{ x: '-100%' }}
                  animate={{ x: 0 }}
                  exit={{ x: '-100%' }}
                  transition={{ duration: MOTION_DURATION.base, ease: MOTION_EASE }}
                  className="relative z-10 w-72 max-w-[85vw] h-full surface-bg border-r app-border flex flex-col shadow-2xl"
                >
                  <div className="px-4 py-3 border-b app-border flex items-center justify-between">
                    <span className="text-xs font-semibold uppercase tracking-wider text-secondary">
                      Conversations
                    </span>
                    <button
                      type="button"
                      onClick={() => setMobileHistoryOpen(false)}
                      aria-label="Close conversation history"
                      className="p-1 rounded-lg text-muted hover:text-primary"
                    >
                      <XMarkIcon className="w-4 h-4" />
                    </button>
                  </div>
                  {renderConversationList(true)}
                </motion.aside>
              </div>
            )}
          </AnimatePresence>

          {/* Main Central Chat Workspace */}
          <div className="flex-1 min-w-0 min-h-0 flex flex-col relative">
            {/* Chat Bar */}
            <div className="shrink-0 px-4 sm:px-6 py-2.5 border-b app-border flex items-center justify-between gap-3 subtle-bg">
              <div className="flex items-center gap-2 min-w-0">
                <button
                  type="button"
                  onClick={() => {
                    if (window.innerWidth < 768) {
                      setMobileHistoryOpen(true);
                    } else {
                      setHistoryOpen((p) => !p);
                    }
                  }}
                  aria-label="Toggle conversation history"
                  title={historyOpen ? 'Collapse conversation sidebar' : 'Expand conversation sidebar'}
                  className="p-1.5 rounded-lg text-secondary hover:text-primary hover-surface transition-colors flex-shrink-0"
                >
                  <Bars3BottomLeftIcon className="w-4 h-4" />
                </button>

                {!historyOpen && (
                  <button
                    type="button"
                    onClick={startNewConversation}
                    title="New conversation"
                    className="hidden md:inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border app-border text-xs text-[#e8cf88] hover:border-[#d4af37]/45 transition-colors flex-shrink-0"
                  >
                    <PlusIcon className="w-3.5 h-3.5" />
                    <span>New</span>
                  </button>
                )}

                <span className="text-sm font-medium text-primary truncate">
                  {activeConversation?.title || 'New Conversation'}
                </span>
              </div>

              <div className="flex items-center gap-2 flex-shrink-0">
                {overview && (
                  <button
                    type="button"
                    onClick={() => setInsightsOpen((p) => !p)}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs border transition-colors ${
                      insightsOpen
                        ? 'bg-[color:var(--gold-soft)] border-[color:var(--border-strong)] text-[color:var(--gold-champagne)]'
                        : 'app-border text-secondary hover:text-primary hover-surface'
                    }`}
                  >
                    <ChartBarSquareIcon className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Insights</span>
                  </button>
                )}
                {activeMessages.length > 0 && activeConversation?.id && (
                  <button
                    type="button"
                    onClick={clearCurrentConversation}
                    disabled={sending}
                    className="px-2.5 py-1 rounded-lg text-xs text-secondary hover:text-primary hover-surface disabled:opacity-50 transition-colors"
                  >
                    Clear
                  </button>
                )}
              </div>
            </div>

            {/* Independently Scrollable Message Feed */}
            <div
              ref={scrollContainerRef}
              onScroll={handleChatScroll}
              className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-8 pt-6 pb-4 scroll-smooth"
            >
              <div className="max-w-3xl lg:max-w-4xl mx-auto w-full min-h-full flex flex-col">
                {activeMessages.length === 0 && !streamingContent ? (
                  <div className="my-auto py-4 max-w-2xl mx-auto w-full space-y-6">
                    <div className="text-center space-y-3">
                      <div className="w-12 h-12 rounded-2xl luxury-card border border-[#d4af37]/35 flex items-center justify-center mx-auto shadow-lg">
                        <SparklesIcon className="w-6 h-6 text-[#e8cf88]" />
                      </div>
                      <div className="space-y-1.5">
                        <h2 className="text-xl sm:text-2xl font-semibold text-primary tracking-tight">
                          How can I help with operations, {firstName}?
                        </h2>
                        <p className="text-sm text-secondary max-w-lg mx-auto leading-relaxed">
                          Execute operations across tasks, employees, meetings, incidents, compliance, and analytics using voice or text commands.
                        </p>
                      </div>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {starterPrompts.map((item) => {
                        const PromptIcon = item.icon;
                        return (
                          <button
                            key={item.prompt}
                            type="button"
                            onClick={() => sendQuery(item.prompt)}
                            className="group p-4 rounded-2xl subtle-bg border app-border hover:border-[color:var(--border-strong)] hover-surface transition-all text-left flex flex-col justify-between gap-2.5"
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="inline-flex items-center gap-1.5 text-xs font-semibold uppercase tracking-wider text-[#e8cf88]">
                                <PromptIcon className="w-3.5 h-3.5" />
                                {item.title}
                              </span>
                              <ArrowRightIcon className="w-3.5 h-3.5 text-muted group-hover:text-[#e8cf88] group-hover:translate-x-0.5 transition-all" />
                            </div>
                            <p className="text-sm text-primary leading-snug">{item.prompt}</p>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : (
                  <div className="space-y-6">
                    {activeMessages.map((msg, idx) => {
                      const prevPrompt = msg.role === 'assistant' ? getPrecedingUserPrompt(idx) : null;
                      return (
                        <AIMessageRenderer
                          key={msg.id}
                          message={msg}
                          conversationId={activeConversation.id}
                          onFollowUp={(q) => sendQuery(q)}
                          onConfirmAction={confirmAction}
                          onRegenerate={prevPrompt ? () => sendQuery(prevPrompt) : undefined}
                          isRegenerating={sending}
                          actionBusyId={actionBusyId}
                          spacious
                        />
                      );
                    })}

                    {streamingContent && (
                      <div className="w-full flex items-start gap-3.5">
                        <div className="hidden sm:flex w-8 h-8 rounded-xl bg-[#d4af37]/12 border border-[#d4af37]/30 items-center justify-center flex-shrink-0 mt-0.5">
                          <SparklesIcon className="w-4 h-4 text-[#e8cf88]" />
                        </div>
                        <div className="flex-1 min-w-0 rounded-2xl muted-bg/85 border app-border px-5 py-4 space-y-2">
                          <div className="flex items-center gap-2 text-xs">
                            <span className="font-semibold text-primary">CentralOps AI</span>
                            <span className="text-[11px] text-[#e8cf88]">Streaming</span>
                          </div>
                          <MarkdownBlock content={streamingContent} spacious />
                          <span className="inline-block w-2 h-4 bg-[#e8cf88] animate-pulse rounded-sm align-middle" />
                        </div>
                      </div>
                    )}

                    {sending && !streamingContent && (
                      <div className="flex items-center gap-3.5">
                        <div className="hidden sm:flex w-8 h-8 rounded-xl bg-[#d4af37]/12 border border-[#d4af37]/30 items-center justify-center flex-shrink-0">
                          <SparklesIcon className="w-4 h-4 text-[#e8cf88]" />
                        </div>
                        <div className="inline-flex items-center gap-2.5 px-4 py-2.5 rounded-2xl muted-bg/80 border app-border text-sm text-secondary">
                          <div className="flex items-center gap-1">
                            <span className="w-1.5 h-1.5 rounded-full bg-[#e8cf88] animate-pulse" />
                            <span className="w-1.5 h-1.5 rounded-full bg-[#e8cf88] animate-pulse [animation-delay:150ms]" />
                            <span className="w-1.5 h-1.5 rounded-full bg-[#e8cf88] animate-pulse [animation-delay:300ms]" />
                          </div>
                          <span>Analyzing live workspace records...</span>
                        </div>
                      </div>
                    )}
                  </div>
                )}
                <div ref={chatEndRef} className="h-2" />
              </div>
            </div>

            {/* Scroll-to-Bottom Pill */}
            <AnimatePresence>
              {showScrollDown && (
                <motion.button
                  type="button"
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, y: 8 }}
                  transition={{ duration: 0.15 }}
                  onClick={scrollToBottom}
                  aria-label="Scroll to latest message"
                  className="absolute bottom-28 left-1/2 -translate-x-1/2 z-20 px-3 py-1.5 rounded-full surface-bg border border-[#d4af37]/40 text-xs font-medium text-[#e8cf88] shadow-lg flex items-center gap-1.5 hover:border-[#e8cf88]"
                >
                  <ArrowDownIcon className="w-3.5 h-3.5" />
                  <span>Jump to latest</span>
                </motion.button>
              )}
            </AnimatePresence>

            {/* Prominent Pinned Bottom Composer */}
            <div className="shrink-0 px-4 sm:px-8 pb-4 pt-2 bg-gradient-to-t from-[color:var(--bg-surface)] via-[color:var(--bg-surface)]/95 to-transparent">
              <div className="max-w-3xl lg:max-w-4xl mx-auto w-full space-y-2">
                {voiceError && (
                  <div
                    role="alert"
                    data-testid="ai-voice-error"
                    className="px-3.5 py-2 rounded-xl bg-amber-500/10 border border-amber-500/25 text-xs text-amber-300 flex items-center justify-between gap-2"
                  >
                    <span>{voiceError}</span>
                    <button
                      type="button"
                      onClick={clearVoiceError}
                      className="text-amber-200 hover:underline flex-shrink-0"
                    >
                      Dismiss
                    </button>
                  </div>
                )}

                {chatError && (
                  <div className="px-3.5 py-2.5 rounded-xl bg-rose-500/10 border border-rose-500/25 text-xs text-rose-300 flex items-center justify-between gap-2">
                    <span>{chatError}</span>
                    {canRetry && (
                      <button
                        type="button"
                        onClick={retryLastMessage}
                        disabled={sending}
                        data-testid="ai-retry-btn"
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 text-rose-100 font-medium flex-shrink-0"
                      >
                        <ArrowPathIcon className="w-3.5 h-3.5" /> Retry
                      </button>
                    )}
                  </div>
                )}

                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    sendQuery(queryInput);
                  }}
                  className="rounded-2xl border border-[color:var(--border-color)] bg-[color:var(--input-bg)] shadow-[0_8px_28px_rgba(0,0,0,0.28)] focus-within:border-[#d4af37]/65 focus-within:shadow-[0_0_0_3px_rgba(212,175,55,0.12),0_12px_32px_rgba(0,0,0,0.4)] transition-all"
                >
                  <textarea
                    ref={textareaRef}
                    rows={1}
                    value={queryInput}
                    maxLength={8000}
                    onChange={(e) => setQueryInput(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        sendQuery(queryInput);
                      }
                    }}
                    placeholder={
                      isListening
                        ? 'Listening... speak your command, then edit or press Send'
                        : 'Type or speak a command (e.g., schedule a meeting, create a task, report an incident, open analytics)...'
                    }
                    aria-label="Ask CentralOps AI Assistant"
                    data-testid="ai-query-input"
                    className="w-full bg-transparent border-0 focus:outline-none focus:ring-0 resize-none px-4 pt-3.5 pb-1.5 text-sm sm:text-[15px] text-primary placeholder:text-muted leading-relaxed max-h-40 overflow-y-auto"
                  />

                  <div className="px-3 pb-2.5 pt-1 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2 text-[11px] text-muted min-w-0">
                      {isListening ? (
                        <span
                          data-testid="ai-voice-listening-indicator"
                          className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-rose-500/15 border border-rose-500/35 text-rose-300 font-medium"
                        >
                          <span className="w-2 h-2 rounded-full bg-rose-400 animate-ping" />
                          Listening — review text above, then press Send
                        </span>
                      ) : (
                        <>
                          <span className="truncate">Enter to send · Shift+Enter for new line · Mic for voice</span>
                          {queryInput.length > 0 && (
                            <span className="hidden sm:inline text-secondary/75">
                              · {queryInput.length}/8000
                            </span>
                          )}
                        </>
                      )}
                    </div>

                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={toggleListening}
                        disabled={sending}
                        aria-label={isListening ? 'Stop voice input' : 'Start voice input'}
                        aria-pressed={isListening}
                        title={
                          voiceSupported
                            ? isListening
                              ? 'Stop voice capture'
                              : 'Speak command into composer'
                            : 'Speech recognition unavailable in this browser'
                        }
                        data-testid="ai-voice-mic-btn"
                        className={`p-2 rounded-xl border transition-all flex items-center justify-center ${
                          isListening
                            ? 'bg-rose-500/20 border-rose-500/50 text-rose-300 shadow-[0_0_0_3px_rgba(244,63,94,0.16)]'
                            : 'ops-btn-secondary text-secondary hover:text-primary'
                        } disabled:opacity-50`}
                      >
                        {isListening ? (
                          <StopIcon className="w-4 h-4" />
                        ) : (
                          <MicrophoneIcon className="w-4 h-4" />
                        )}
                      </button>

                      <button
                        type="submit"
                        disabled={sending || !queryInput.trim()}
                        data-testid="ai-query-submit"
                        className="px-4 py-2 rounded-xl ops-btn-primary flex items-center gap-1.5 text-[13px] shrink-0"
                      >
                        {sending ? (
                          <ArrowPathIcon className="w-4 h-4 animate-spin" />
                        ) : (
                          <PaperAirplaneIcon className="w-4 h-4" />
                        )}
                        <span>{sending ? 'Sending' : 'Send'}</span>
                      </button>
                    </div>
                  </div>
                </form>
              </div>
            </div>
          </div>

          {/* Toggleable Workspace Insights Panel */}
          <AnimatePresence>
            {insightsOpen && overview && (
              <motion.aside
                initial={{ opacity: 0, width: 0 }}
                animate={{ opacity: 1, width: 'auto' }}
                exit={{ opacity: 0, width: 0 }}
                transition={{ duration: MOTION_DURATION.fast, ease: MOTION_EASE }}
                className="w-full md:w-80 shrink-0 border-t md:border-t-0 md:border-l app-border inset-bg overflow-y-auto p-4 space-y-4 max-h-72 md:max-h-none"
              >
                <div className="flex items-center justify-between">
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-[#e8cf88]">
                    Workspace Insights
                  </h3>
                  <button
                    type="button"
                    onClick={() => setInsightsOpen(false)}
                    aria-label="Close insights panel"
                    className="p-1 rounded-lg text-muted hover:text-primary hover-surface"
                  >
                    <XMarkIcon className="w-4 h-4" />
                  </button>
                </div>

                {overview.health && (
                  <SectionCard title="Workspace Health" subtitle="Live operational score">
                    <HealthGauge value={overview.health.overall} label={overview.health.healthLabel} />
                    <div className="divide-y app-border border-t app-border text-xs">
                      {overview.health.factors.map((f) => (
                        <div key={f.label} className="px-4 py-2.5 flex items-center justify-between gap-2">
                          <span className="text-secondary truncate">{f.label}</span>
                          <span className="font-semibold text-primary kpi-number">{f.score}%</span>
                        </div>
                      ))}
                    </div>
                  </SectionCard>
                )}

                <SectionCard title="AI Recommendations" subtitle="Ranked by operational impact">
                  {!overview?.recommendations?.length ? (
                    <p className="px-4 py-5 text-xs text-muted">No active recommendations.</p>
                  ) : (
                    <div className="divide-y app-border">
                      {overview.recommendations.slice(0, 4).map((rec) => (
                        <div key={rec.id} className="px-4 py-3 space-y-1 hover-surface">
                          <p className="text-xs font-medium text-primary">{rec.title}</p>
                          <p className="text-xs text-secondary leading-relaxed">{rec.description}</p>
                          {rec.route && (
                            <button
                              type="button"
                              onClick={() => navigate(rec.route)}
                              className="text-xs font-medium text-[#e8cf88] hover:underline"
                            >
                              {rec.actionLabel || 'Open'} →
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </SectionCard>
              </motion.aside>
            )}
          </AnimatePresence>
        </div>
      )}

      {activeTab === 'risks' && overview && (
        <div className="flex-1 min-h-0 overflow-y-auto pr-1 pb-2">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            <SectionCard
              title="Flagged Task Risks"
              subtitle={`${overview.taskRiskAnalysis?.summary?.activeTotal || 0} active tasks evaluated`}
            >
              {!overview.taskRiskAnalysis?.flaggedTasks?.length ? (
                <EmptyState title="No delay risks flagged" description="Active tasks are currently on track." />
              ) : (
                <div className="divide-y app-border">
                  {overview.taskRiskAnalysis.flaggedTasks.map((task) => (
                    <div key={task.id} className="px-5 py-3.5 space-y-1">
                      <div className="flex items-center justify-between gap-2">
                        <p className="text-sm font-medium text-primary">{task.title}</p>
                        <StatusPill
                          label={task.delayRisk}
                          tone={task.delayRisk === 'critical' ? 'danger' : task.delayRisk === 'high' ? 'warning' : 'neutral'}
                        />
                      </div>
                      <p className="text-xs text-muted">
                        {task.assigneeName} · Due {new Date(task.deadline).toLocaleDateString()} · {task.progress}%
                      </p>
                      <p className="text-sm text-secondary">{task.recommendation}</p>
                    </div>
                  ))}
                </div>
              )}
            </SectionCard>

            <SectionCard title="Workload Distribution" subtitle="Active assignments across scope">
              <div className="divide-y app-border">
                {(overview.workloadInsights?.members || []).map((member) => (
                  <div key={member.userId} className="px-5 py-3 flex items-center justify-between gap-3">
                    <div>
                      <p className="text-sm font-medium text-primary">{member.name}</p>
                      <p className="text-xs text-muted">{member.department} · {member.activeTasks} active ({member.estimatedHours}h)</p>
                    </div>
                    <StatusPill
                      label={member.loadStatus}
                      tone={member.loadStatus === 'overloaded' ? 'danger' : member.loadStatus === 'high' ? 'warning' : 'success'}
                    />
                  </div>
                ))}
              </div>
            </SectionCard>
          </div>
        </div>
      )}

      {activeTab === 'briefs' && canManage && (
        <div className="flex-1 min-h-0 overflow-y-auto pr-1 pb-2">
          <SectionCard
            title="Operational Brief Drafter"
            subtitle="Generate structured briefings grounded in live workspace data"
            action={
              <div className="flex items-center gap-2">
                <select value={briefType} onChange={(e) => setBriefType(e.target.value)} className="ops-input px-3 py-1.5 text-xs">
                  {BRIEF_OPTIONS.map((b) => (
                    <option key={b.id} value={b.id}>{b.label}</option>
                  ))}
                </select>
                <button type="button" onClick={() => handleGenerateDraft(briefType)} disabled={drafting} className="ops-btn-primary px-3.5 py-1.5 rounded-lg text-xs">
                  {drafting ? 'Drafting...' : 'Generate'}
                </button>
              </div>
            }
          >
            <div className="p-5">
              {!draft ? (
                <p className="text-sm text-muted py-8 text-center">Select a brief template and click Generate.</p>
              ) : (
                <div className="space-y-4">
                  <div className="flex items-center justify-between gap-2 flex-wrap">
                    <h3 className="text-base font-semibold text-primary">{draft.title}</h3>
                    <div className="flex items-center gap-2">
                      <button type="button" onClick={handleCopyDraft} className="ops-btn-secondary px-3 py-1.5 rounded-lg text-xs flex items-center gap-1">
                        <ClipboardDocumentIcon className="w-3.5 h-3.5" />
                        {copied ? 'Copied' : 'Copy'}
                      </button>
                      <button type="button" onClick={handlePublishDraft} disabled={publishing} className="ops-btn-primary px-3 py-1.5 rounded-lg text-xs">
                        {publishing ? 'Publishing...' : 'Publish to Alerts'}
                      </button>
                    </div>
                  </div>
                  {publishNotice && <p className="text-xs text-emerald-400">{publishNotice}</p>}
                  <pre className="p-4 rounded-xl muted-bg border app-border text-sm text-secondary whitespace-pre-wrap font-sans leading-relaxed">
                    {draft.body}
                  </pre>
                </div>
              )}
            </div>
          </SectionCard>
        </div>
      )}
    </div>
  );
};

export default AIHub;
