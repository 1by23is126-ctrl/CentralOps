import React, { useEffect, useRef } from 'react';
import {
  MicrophoneIcon,
  StopIcon,
  PaperAirplaneIcon,
  ArrowPathIcon
} from '@heroicons/react/24/outline';

const STATE_CONFIG = {
  idle: { label: 'Ready', badgeClass: 'text-muted border-[color:var(--border-color)] subtle-bg' },
  listening: { label: 'Listening', badgeClass: 'text-rose-300 border-rose-500/40 bg-rose-500/12' },
  transcribing: { label: 'Live Transcription', badgeClass: 'text-[#e8cf88] border-[#d4af37]/40 bg-[#d4af37]/12' },
  transcript_ready: { label: 'Transcript Ready', badgeClass: 'text-[#e8cf88] border-[#d4af37]/40 bg-[#d4af37]/12' },
  processing: { label: 'Processing', badgeClass: 'text-sky-300 border-sky-500/35 bg-sky-500/12' },
  executing: { label: 'Executing', badgeClass: 'text-[#e8cf88] border-[#d4af37]/40 bg-[#d4af37]/12' },
  awaiting_confirmation: { label: 'Awaiting Confirmation', badgeClass: 'text-amber-300 border-amber-500/35 bg-amber-500/12' },
  completed: { label: 'Completed', badgeClass: 'text-emerald-300 border-emerald-500/35 bg-emerald-500/12' },
  failed: { label: 'Failed', badgeClass: 'text-rose-300 border-rose-500/40 bg-rose-500/12' }
};

export function resolveUnifiedCommandState({
  isListening,
  isTranscribing,
  isVoiceProcessing,
  transcriptReady,
  sending,
  executionPhase,
  chatError
}) {
  if (isTranscribing) return 'transcribing';
  if (isListening) return 'listening';
  if (isVoiceProcessing) return 'processing';
  if (sending) {
    return executionPhase === 'executing' ? 'executing' : 'processing';
  }
  if (chatError || executionPhase === 'failed') return 'failed';
  if (transcriptReady) return 'transcript_ready';
  if (executionPhase === 'awaiting_confirmation') return 'awaiting_confirmation';
  if (executionPhase === 'completed') return 'completed';
  return 'idle';
}

const WAVE_HEIGHTS = [0.38, 0.72, 1, 0.56, 0.9, 0.44, 0.78, 0.5];

const AcousticCommandBar = ({
  textareaRef,
  value,
  onChange,
  onSubmit,
  onToggleListening,
  onStopListening,
  onCancelListening,
  isListening,
  isTranscribing,
  isVoiceProcessing = false,
  transcriptReady = false,
  onClearTranscriptReady,
  interimTranscript,
  voiceSupported,
  voiceError,
  onClearVoiceError,
  canRetryTranscription = false,
  onRetryTranscription,
  uncertainEntities = [],
  sending,
  executionPhase,
  liveProgress,
  chatError,
  canRetry,
  onRetry
}) => {
  const submitLockRef = useRef(false);

  const commandState = resolveUnifiedCommandState({
    isListening,
    isTranscribing,
    isVoiceProcessing,
    transcriptReady: transcriptReady && Boolean(value?.trim()),
    sending,
    executionPhase,
    chatError
  });
  const meta = STATE_CONFIG[commandState] || STATE_CONFIG.idle;
  const isAcousticActive = commandState === 'listening' || commandState === 'transcribing';
  const isBusy = Boolean(sending || isVoiceProcessing);

  useEffect(() => {
    if (!isBusy) {
      submitLockRef.current = false;
    }
  }, [isBusy]);

  // Global Enter key while mic is actively listening -> Step 1: stop listening & focus composer for review
  useEffect(() => {
    if (!isListening) return undefined;
    const onWindowKeyDown = (e) => {
      if (e.key !== 'Enter' || e.shiftKey) return;
      const target = e.target;
      const isComposer = textareaRef?.current && target === textareaRef.current;
      if (isComposer) return;
      const tag = target?.tagName?.toLowerCase();
      if (tag === 'input' || tag === 'textarea' || target?.isContentEditable) return;

      e.preventDefault();
      e.stopPropagation();
      onStopListening?.();
      textareaRef?.current?.focus?.();
    };
    window.addEventListener('keydown', onWindowKeyDown, true);
    return () => window.removeEventListener('keydown', onWindowKeyDown, true);
  }, [isListening, onStopListening, textareaRef]);

  const safeSubmit = () => {
    if (isListening || isBusy || submitLockRef.current) return;
    if (!String(value || '').trim()) return;
    submitLockRef.current = true;
    onClearTranscriptReady?.();
    onSubmit(value);
  };

  return (
    <div className="space-y-2">
      {voiceError && (
        <div
          role="alert"
          data-testid="ai-voice-error"
          className="px-3.5 py-2 rounded-xl bg-amber-500/10 border border-amber-500/25 text-xs text-amber-300 flex items-center justify-between gap-2"
        >
          <span>{voiceError}</span>
          <div className="flex items-center gap-2 flex-shrink-0">
            {canRetryTranscription && onRetryTranscription && (
              <button
                type="button"
                onClick={onRetryTranscription}
                data-testid="ai-voice-retry-btn"
                className="px-2 py-0.5 rounded-md bg-amber-500/20 hover:bg-amber-500/30 text-amber-100 font-medium"
              >
                Retry
              </button>
            )}
            <button type="button" onClick={onClearVoiceError} className="text-amber-200 hover:underline">
              Dismiss
            </button>
          </div>
        </div>
      )}

      {uncertainEntities.length > 0 && !isListening && (
        <div
          data-testid="ai-voice-uncertainty-hint"
          className="px-3.5 py-2 rounded-xl liquid-glass-surface text-xs text-secondary flex items-center justify-between gap-2"
        >
          <span>
            Uncertain name <strong className="text-primary">"{uncertainEntities[0].token}"</strong> — possible matches:{' '}
            {uncertainEntities[0].candidates.join(', ')}. Review or edit before sending.
          </span>
        </div>
      )}

      {chatError && (
        <div
          role="alert"
          className="px-3.5 py-2.5 rounded-xl bg-rose-500/10 border border-rose-500/25 text-xs text-rose-300 flex items-center justify-between gap-2"
        >
          <span>{chatError}</span>
          {canRetry && (
            <button
              type="button"
              onClick={onRetry}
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
          if (isListening) {
            onStopListening?.();
          }
          if (isBusy || submitLockRef.current || !String(value || '').trim()) return;
          submitLockRef.current = true;
          onClearTranscriptReady?.();
          onSubmit(value);
        }}
        className={`rounded-2xl border bg-[color:var(--input-bg)] transition-colors ${
          isAcousticActive
            ? 'border-[#d4af37]/60'
            : 'border-[color:var(--border-color)] focus-within:border-[#d4af37]/55'
        }`}
      >
        {/* Subtle Top Acoustic & Execution Status Strip */}
        <div className="px-3.5 pt-2.5 pb-1 flex items-center justify-between gap-2 flex-wrap border-b app-border/50">
          <div className="flex items-center gap-2 min-w-0">
            <span
              data-testid="ai-command-state-badge"
              data-command-state={commandState}
              className={`inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border text-[11px] font-mono ${meta.badgeClass}`}
            >
              {isAcousticActive && <span className="w-1.5 h-1.5 rounded-full bg-current animate-ping" />}
              <span>{meta.label}</span>
            </span>

            {/* Restrained 8-bar acoustic hairline waveform */}
            <div className="flex items-center gap-0.5 h-3.5 px-1" aria-hidden="true">
              {WAVE_HEIGHTS.map((ratio, idx) => (
                <span
                  key={idx}
                  className={`w-[2px] rounded-full transition-all duration-150 ${
                    isAcousticActive
                      ? 'bg-[#e8cf88] animate-pulse'
                      : commandState === 'executing'
                        ? 'bg-[#d4af37]/75'
                        : 'bg-[color:var(--border-color)]'
                  }`}
                  style={{
                    height: isAcousticActive ? `${Math.round(ratio * 14)}px` : '4px',
                    animationDelay: `${idx * 75}ms`
                  }}
                />
              ))}
            </div>

            {liveProgress?.label && sending && (
              <span className="text-[11px] text-secondary truncate">{liveProgress.label}</span>
            )}
          </div>

          <span data-testid="ai-voice-hint" className="text-[11px] text-muted hidden sm:inline">
            {isListening
              ? 'Listening · Press Enter to finish'
              : isBusy
                ? 'Processing command...'
                : transcriptReady && value?.trim()
                  ? 'Transcript ready · Press Enter to send'
                  : 'Enter to send · Shift+Enter newline · Mic for voice'}
          </span>
        </div>

        {/* Live Interim Transcription Preview (strictly real interim speech, never TTS) */}
        {isListening && (
          <div
            data-testid="ai-voice-listening-indicator"
            className="mx-3.5 mt-2 px-2.5 py-1.5 rounded-lg bg-[#d4af37]/8 border border-[#d4af37]/25 text-xs flex items-center justify-between gap-2"
          >
            <div className="min-w-0 truncate">
              <span className="text-[11px] font-mono uppercase tracking-wider text-[#e8cf88] mr-2">
                {isTranscribing ? 'Live:' : 'Mic Active:'}
              </span>
              <span className="text-secondary">
                {interimTranscript || 'Speak English command — edit text below before sending'}
              </span>
            </div>
            <div className="flex items-center gap-2.5 flex-shrink-0">
              {onCancelListening && (
                <button
                  type="button"
                  onClick={onCancelListening}
                  data-testid="ai-voice-cancel-btn"
                  className="text-[11px] text-muted hover:text-primary"
                >
                  Cancel
                </button>
              )}
              <button
                type="button"
                onClick={onStopListening}
                className="text-[11px] text-rose-300 hover:underline"
              >
                Done
              </button>
            </div>
          </div>
        )}

        <div className="flex items-end gap-2 px-3.5 py-2.5">
          <textarea
            ref={textareaRef}
            rows={1}
            value={value}
            maxLength={8000}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape' && isListening) {
                e.preventDefault();
                onStopListening?.();
                return;
              }
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                e.stopPropagation();
                if (isListening) {
                  onStopListening?.();
                  return;
                }
                if (isBusy) return;
                safeSubmit();
              }
            }}
            placeholder={
              isListening
                ? 'Listening... speak your command, then edit or press Send'
                : 'Type or speak a command across tasks, incidents, meetings, analytics, or automations...'
            }
            aria-label="Ask CentralOps AI Assistant"
            data-testid="ai-query-input"
            className="flex-1 bg-transparent border-0 focus:outline-none focus:ring-0 resize-none py-1 text-sm sm:text-[15px] text-primary placeholder:text-muted leading-relaxed max-h-36 overflow-y-auto"
          />

          <div className="flex items-center gap-1.5 shrink-0">
            {value.length > 0 && (
              <span className="hidden md:inline text-[11px] text-muted tabular mr-1">
                {value.length}/8000
              </span>
            )}
            <button
              type="button"
              onClick={onToggleListening}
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
              className={`p-2 rounded-xl border transition-colors flex items-center justify-center ${
                isListening
                  ? 'bg-rose-500/20 border-rose-500/50 text-rose-300'
                  : 'ops-btn-secondary text-secondary hover:text-primary'
              } disabled:opacity-50`}
            >
              {isListening ? <StopIcon className="w-4 h-4" /> : <MicrophoneIcon className="w-4 h-4" />}
            </button>

            <button
              type="submit"
              disabled={sending || !value.trim()}
              data-testid="ai-query-submit"
              className="px-3.5 py-2 rounded-xl ops-btn-primary flex items-center gap-1.5 text-[13px] shrink-0"
            >
              {sending ? <ArrowPathIcon className="w-4 h-4 animate-spin" /> : <PaperAirplaneIcon className="w-4 h-4" />}
              <span>{sending ? 'Running' : 'Send'}</span>
            </button>
          </div>
        </div>
      </form>
    </div>
  );
};

export default AcousticCommandBar;
