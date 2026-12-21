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
  OpsTabs
} from '../components/OpsUI';
import { AIMessageRenderer, MarkdownBlock } from '../components/AIMessageRenderer';
import AcousticCommandBar from '../components/ai/AcousticCommandBar';
import QuietWorkbenchSheet from '../components/ai/QuietWorkbenchSheet';
import { useSpeechRecognition } from '../hooks/useSpeechRecognition';
import { MOTION_DURATION, MOTION_EASE } from '../lib/motion';
import {
  SparklesIcon,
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
  QueueListIcon,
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
    executionPhase,
    liveProgress,
    chatError,
    canRetry,
    actionBusyId,
    canManageAutomations,
    automationRules,
    automationRuns,
    killSwitch,
    automationBusyId,
    automationError,
    refreshAutomations,
    toggleAutomationRule,
    runAutomationRuleNow,
    decideAutomationApproval,
    updateKillSwitch,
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
  const [sheetOpen, setSheetOpen] = useState(false);
  const [sheetTab, setSheetTab] = useState('plan');
  const [showScrollDown, setShowScrollDown] = useState(false);
  const initialQueryHandled = useRef(false);
  const sheetDismissedForTurnRef = useRef(false);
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
    isProcessing: isVoiceProcessing,
    transcriptReady,
    interimTranscript,
    isTranscribing,
    voiceError,
    uncertainEntities,
    canRetryTranscription,
    clearVoiceError,
    clearTranscriptReady,
    stopListening,
    cancelListening,
    retryTranscription,
    toggleListening
  } = useSpeechRecognition({
    getBaseText: () => queryInputRef.current,
    onTranscript: (spokenText) => {
      setQueryInput(spokenText);
    }
  });

  useEffect(() => {
    if (sending && !sheetDismissedForTurnRef.current) {
      setSheetTab('plan');
      setSheetOpen(true);
    } else if (executionPhase === 'awaiting_confirmation' && !sheetDismissedForTurnRef.current) {
      setSheetTab('plan');
      setSheetOpen(true);
    }
  }, [sending, executionPhase]);

  useEffect(() => {
    sheetDismissedForTurnRef.current = false;
  }, [activeConversation?.id]);

  useEffect(() => {
    if (sheetOpen && typeof window !== 'undefined' && window.innerWidth < 1440) {
      setHistoryOpen(false);
    }
  }, [sheetOpen]);

  const toggleSheetTab = useCallback(
    (tabId) => {
      if (sheetOpen && sheetTab === tabId) {
        if (tabId === 'plan') sheetDismissedForTurnRef.current = true;
        setSheetOpen(false);
      } else {
        setSheetTab(tabId);
        setSheetOpen(true);
      }
    },
    [sheetOpen, sheetTab]
  );

  const pendingApprovalsCount = useMemo(
    () => (automationRuns || []).filter((r) => r.status === 'awaiting_approval').length,
    [automationRuns]
  );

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
      sheetDismissedForTurnRef.current = false;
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
            toggleSheetTab('insights');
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
            {sheetOpen && sheetTab === 'insights' ? 'Hide' : 'View'}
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
        <div className="flex-1 min-h-0 luxury-card-featured rounded-2xl flex flex-col md:flex-row overflow-hidden relative">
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

              <div className="flex items-center gap-1.5 sm:gap-2 flex-shrink-0">
                <button
                  type="button"
                  data-testid="toggle-plan-sheet-btn"
                  onClick={() => toggleSheetTab('plan')}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs border transition-colors ${
                    sheetOpen && sheetTab === 'plan'
                      ? 'bg-[color:var(--gold-soft)] border-[color:var(--border-strong)] text-[color:var(--gold-champagne)]'
                      : 'app-border text-secondary hover:text-primary hover-surface'
                  }`}
                >
                  <QueueListIcon className="w-3.5 h-3.5" />
                  <span className="hidden sm:inline">Live Plan</span>
                </button>
                {canManageAutomations && (
                  <button
                    type="button"
                    data-testid="toggle-automations-sheet-btn"
                    onClick={() => toggleSheetTab('automations')}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs border transition-colors ${
                      sheetOpen && sheetTab === 'automations'
                        ? 'bg-[color:var(--gold-soft)] border-[color:var(--border-strong)] text-[color:var(--gold-champagne)]'
                        : 'app-border text-secondary hover:text-primary hover-surface'
                    }`}
                  >
                    <BoltIcon className="w-3.5 h-3.5" />
                    <span className="hidden sm:inline">Automations</span>
                    {pendingApprovalsCount > 0 && (
                      <span className="px-1.5 py-0.2 rounded-full bg-amber-500/20 border border-amber-500/40 text-[10px] text-amber-300 font-semibold tabular-nums">
                        {pendingApprovalsCount}
                      </span>
                    )}
                  </button>
                )}
                {overview && (
                  <button
                    type="button"
                    onClick={() => toggleSheetTab('insights')}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs border transition-colors ${
                      sheetOpen && sheetTab === 'insights'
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
                      <div className="w-full flex items-start gap-3.5 min-h-[76px]">
                        <div className="hidden sm:flex w-7 h-7 rounded-lg bg-[#d4af37]/10 border border-[#d4af37]/25 items-center justify-center flex-shrink-0 mt-1">
                          <SparklesIcon className="w-3.5 h-3.5 text-[#e8cf88]" />
                        </div>
                        <div className="flex-1 min-w-0 border-l-2 border-[#d4af37]/50 pl-4 sm:pl-5 py-1 space-y-2">
                          <div className="flex items-center gap-2 text-xs">
                            <span className="font-semibold tracking-tight text-primary">CentralOps AI</span>
                            <span className="text-[11px] font-mono text-[#e8cf88]">
                              {liveProgress?.label || 'Streaming response'}
                            </span>
                          </div>
                          <MarkdownBlock content={streamingContent} spacious />
                          <span className="inline-block w-2 h-4 bg-[#e8cf88] animate-pulse rounded-sm align-middle" />
                        </div>
                      </div>
                    )}

                    {sending && !streamingContent && (
                      <div className="flex items-center gap-3.5 min-h-[76px]">
                        <div className="hidden sm:flex w-7 h-7 rounded-lg bg-[#d4af37]/10 border border-[#d4af37]/25 items-center justify-center flex-shrink-0">
                          <SparklesIcon className="w-3.5 h-3.5 text-[#e8cf88]" />
                        </div>
                        <div className="inline-flex items-center gap-2.5 px-4 py-2.5 rounded-xl surface-bg border app-border text-sm text-secondary">
                          <div className="flex items-center gap-1">
                            <span className="w-1.5 h-1.5 rounded-full bg-[#e8cf88] animate-pulse" />
                            <span className="w-1.5 h-1.5 rounded-full bg-[#e8cf88] animate-pulse [animation-delay:150ms]" />
                            <span className="w-1.5 h-1.5 rounded-full bg-[#e8cf88] animate-pulse [animation-delay:300ms]" />
                          </div>
                          <span>{liveProgress?.label || 'Analyzing live workspace records...'}</span>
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

            {/* Quiet Workbench Acoustic & Text Command Bar */}
            <div className="shrink-0 px-4 sm:px-8 pb-4 pt-2 bg-gradient-to-t from-[color:var(--bg-surface)] via-[color:var(--bg-surface)]/95 to-transparent">
              <div className="max-w-3xl lg:max-w-4xl mx-auto w-full">
                <AcousticCommandBar
                  textareaRef={textareaRef}
                  value={queryInput}
                  onChange={setQueryInput}
                  onSubmit={() => sendQuery(queryInput)}
                  onToggleListening={toggleListening}
                  onStopListening={stopListening}
                  onCancelListening={cancelListening}
                  isListening={isListening}
                  isTranscribing={isTranscribing}
                  isVoiceProcessing={isVoiceProcessing}
                  transcriptReady={transcriptReady}
                  onClearTranscriptReady={clearTranscriptReady}
                  interimTranscript={interimTranscript}
                  voiceSupported={voiceSupported}
                  voiceError={voiceError}
                  onClearVoiceError={clearVoiceError}
                  canRetryTranscription={canRetryTranscription}
                  onRetryTranscription={retryTranscription}
                  uncertainEntities={uncertainEntities}
                  sending={sending}
                  executionPhase={executionPhase}
                  liveProgress={liveProgress}
                  chatError={chatError}
                  canRetry={canRetry}
                  onRetry={retryLastMessage}
                />
              </div>
            </div>
          </div>

          {/* Quiet Workbench Dismissible Context Sheet (Live Plan · Automations · Insights) */}
          <QuietWorkbenchSheet
            open={sheetOpen}
            activeTab={sheetTab}
            onTabChange={setSheetTab}
            onClose={() => {
              sheetDismissedForTurnRef.current = true;
              setSheetOpen(false);
            }}
            userRole={user?.role}
            sending={sending}
            liveProgress={liveProgress}
            activeConversation={activeConversation}
            chatError={chatError}
            canRetry={canRetry}
            onRetry={retryLastMessage}
            canManageAutomations={canManageAutomations}
            automationRules={automationRules}
            automationRuns={automationRuns}
            killSwitch={killSwitch}
            automationBusyId={automationBusyId}
            automationError={automationError}
            onToggleRule={toggleAutomationRule}
            onRunRuleNow={runAutomationRuleNow}
            onDecideApproval={decideAutomationApproval}
            onUpdateKillSwitch={updateKillSwitch}
            onRefreshAutomations={refreshAutomations}
            onPromptCommand={(cmd) => sendQuery(cmd)}
            overview={overview}
            onNavigate={navigate}
          />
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
