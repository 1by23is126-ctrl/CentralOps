import { useState, useRef, useCallback, useEffect } from 'react';
import api from '../services/api';

function getSpeechRecognitionConstructor() {
  if (typeof window === 'undefined') return null;
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

function getPreferredAudioMimeType() {
  if (typeof window === 'undefined' || typeof window.MediaRecorder === 'undefined') return '';
  const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus'];
  if (typeof window.MediaRecorder.isTypeSupported !== 'function') return '';
  return candidates.find((type) => window.MediaRecorder.isTypeSupported(type)) || '';
}

function mapSpeechError(errorCode) {
  switch (errorCode) {
    case 'not-allowed':
    case 'service-not-allowed':
    case 'NotAllowedError':
    case 'PermissionDeniedError':
      return 'Microphone permission was denied. Allow microphone access in your browser settings or type your command below.';
    case 'audio-capture':
    case 'NotFoundError':
      return 'No working microphone was detected. Check your audio input device.';
    case 'no-speech':
      return 'No speech was detected. Click the microphone to try again or type your command.';
    case 'network':
      return 'Speech recognition encountered a network error. You can retry or edit the text directly.';
    default:
      return 'Voice recognition stopped unexpectedly. You can retry or edit the text directly.';
  }
}

function blobToBase64(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onloadend = () => {
      const result = String(reader.result || '');
      const idx = result.indexOf(',');
      resolve(idx !== -1 ? result.slice(idx + 1) : result);
    };
    reader.onerror = () => reject(new Error('Failed to read captured audio.'));
    reader.readAsDataURL(blob);
  });
}

/**
 * Hybrid Voice Input Hook for CentralOps:
 * - Captures noise-suppressed audio via MediaRecorder when supported for backend STT
 *   (Deepgram / Whisper / Gemini) with Indian English & dynamic domain vocabulary.
 * - Runs browser SpeechRecognition in parallel for instant live interim preview
 *   and seamless fallback when backend STT is unconfigured.
 * - Supports intelligent silence detection, cancel, and retry without TTS.
 */
export function useSpeechRecognition({
  onTranscript,
  getBaseText,
  lang = 'en-IN',
  silenceTimeoutMs = 2600
} = {}) {
  const RecognitionCtor = getSpeechRecognitionConstructor();
  const hasMediaRecorder =
    typeof window !== 'undefined' &&
    typeof window.MediaRecorder !== 'undefined' &&
    Boolean(navigator?.mediaDevices?.getUserMedia);
  const isSupported = Boolean(RecognitionCtor || hasMediaRecorder);

  const [isListening, setIsListening] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [transcriptReady, setTranscriptReady] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState('');
  const [voiceError, setVoiceError] = useState('');
  const [uncertainEntities, setUncertainEntities] = useState([]);
  const [canRetryTranscription, setCanRetryTranscription] = useState(false);

  const recognitionRef = useRef(null);
  const mediaRecorderRef = useRef(null);
  const mediaStreamRef = useRef(null);
  const audioChunksRef = useRef([]);
  const silenceTimerRef = useRef(null);
  const speechDetectedRef = useRef(false);
  const cancelledRef = useRef(false);
  const baseTextRef = useRef('');
  const latestBrowserTranscriptRef = useRef('');
  const lastCapturePayloadRef = useRef(null);

  const onTranscriptRef = useRef(onTranscript);
  const getBaseTextRef = useRef(getBaseText);

  useEffect(() => {
    onTranscriptRef.current = onTranscript;
  }, [onTranscript]);

  useEffect(() => {
    getBaseTextRef.current = getBaseText;
  }, [getBaseText]);

  const clearSilenceTimer = useCallback(() => {
    if (silenceTimerRef.current) {
      clearTimeout(silenceTimerRef.current);
      silenceTimerRef.current = null;
    }
  }, []);

  const releaseMediaResources = useCallback(() => {
    clearSilenceTimer();
    if (mediaStreamRef.current) {
      try {
        mediaStreamRef.current.getTracks().forEach((t) => t.stop());
      } catch {
        // Ignore cleanup errors
      }
      mediaStreamRef.current = null;
    }
    mediaRecorderRef.current = null;
  }, [clearSilenceTimer]);

  const combineWithBase = useCallback((spoken) => {
    const clean = String(spoken || '').trim();
    if (!baseTextRef.current) return clean;
    return clean ? `${baseTextRef.current} ${clean}` : baseTextRef.current;
  }, []);

  const finalizeTranscription = useCallback(
    async ({ audioBase64 = '', mimeType = 'audio/webm', browserTranscript = '' }) => {
      if (cancelledRef.current) return;
      if (!audioBase64 && !browserTranscript) return;

      lastCapturePayloadRef.current = { audioBase64, mimeType, language: lang, browserTranscript };
      setIsProcessing(true);
      setCanRetryTranscription(false);

      try {
        const res = await api.post('/ai/transcribe', {
          audioBase64,
          mimeType,
          language: lang,
          browserTranscript
        });
        const data = res?.data?.data;
        const bestText = String(data?.normalizedTranscript || data?.rawTranscript || browserTranscript || '').trim();
        if (bestText && typeof onTranscriptRef.current === 'function') {
          onTranscriptRef.current(combineWithBase(bestText));
        }
        setTranscriptReady(Boolean(bestText || baseTextRef.current));
        setUncertainEntities(Array.isArray(data?.uncertainEntities) ? data.uncertainEntities : []);
        setVoiceError('');
      } catch (err) {
        if (browserTranscript) {
          if (typeof onTranscriptRef.current === 'function') {
            onTranscriptRef.current(combineWithBase(browserTranscript));
          }
          setTranscriptReady(true);
          setCanRetryTranscription(Boolean(audioBase64));
        } else {
          setTranscriptReady(false);
          setVoiceError(err?.response?.data?.message || err?.message || 'Unable to transcribe audio. Please retry.');
          setCanRetryTranscription(Boolean(audioBase64));
        }
      } finally {
        setIsProcessing(false);
      }
    },
    [combineWithBase, lang]
  );

  const stopListening = useCallback(() => {
    clearSilenceTimer();

    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (rec) {
      try {
        rec.stop();
      } catch {
        // Ignore already-stopped instance
      }
    }

    const mr = mediaRecorderRef.current;
    if (mr && mr.state !== 'inactive') {
      try {
        mr.stop();
      } catch {
        releaseMediaResources();
      }
    } else {
      releaseMediaResources();
      const hasText = Boolean((latestBrowserTranscriptRef.current || baseTextRef.current || '').trim());
      setTranscriptReady(hasText);
    }

    setIsListening(false);
    setInterimTranscript('');
  }, [clearSilenceTimer, releaseMediaResources]);

  const cancelListening = useCallback(() => {
    cancelledRef.current = true;
    clearSilenceTimer();

    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (rec) {
      try {
        rec.abort?.();
        rec.stop?.();
      } catch {
        // Ignore
      }
    }

    const mr = mediaRecorderRef.current;
    if (mr && mr.state !== 'inactive') {
      try {
        mr.stop();
      } catch {
        // Ignore
      }
    }
    releaseMediaResources();
    audioChunksRef.current = [];
    latestBrowserTranscriptRef.current = '';
    setIsListening(false);
    setIsProcessing(false);
    setTranscriptReady(false);
    setInterimTranscript('');
    setUncertainEntities([]);
    if (typeof onTranscriptRef.current === 'function') {
      onTranscriptRef.current(baseTextRef.current);
    }
  }, [clearSilenceTimer, releaseMediaResources]);

  const clearTranscriptReady = useCallback(() => {
    setTranscriptReady(false);
  }, []);

  const retryTranscription = useCallback(async () => {
    if (!lastCapturePayloadRef.current || isProcessing) return;
    cancelledRef.current = false;
    await finalizeTranscription(lastCapturePayloadRef.current);
  }, [finalizeTranscription, isProcessing]);

  const armSilenceTimer = useCallback(() => {
    clearSilenceTimer();
    const timeout = speechDetectedRef.current ? silenceTimeoutMs : Math.max(8000, silenceTimeoutMs * 3);
    silenceTimerRef.current = setTimeout(() => {
      if (mediaRecorderRef.current || recognitionRef.current) {
        stopListening();
      }
    }, timeout);
  }, [clearSilenceTimer, silenceTimeoutMs, stopListening]);

  const startListening = useCallback(async () => {
    const Ctor = getSpeechRecognitionConstructor();
    const canRecordAudio =
      typeof window !== 'undefined' &&
      typeof window.MediaRecorder !== 'undefined' &&
      Boolean(navigator?.mediaDevices?.getUserMedia);

    if (!Ctor && !canRecordAudio) {
      setVoiceError('Speech recognition is not supported in this browser. Please use Chrome, Edge, or Safari, or type your command.');
      return false;
    }

    if (recognitionRef.current || mediaRecorderRef.current) {
      stopListening();
    }

    cancelledRef.current = false;
    speechDetectedRef.current = false;
    latestBrowserTranscriptRef.current = '';
    audioChunksRef.current = [];
    setTranscriptReady(false);
    setVoiceError('');
    setUncertainEntities([]);
    setCanRetryTranscription(false);

    const currentText = typeof getBaseTextRef.current === 'function' ? String(getBaseTextRef.current() || '') : '';
    baseTextRef.current = currentText.trim();

    // Start MediaRecorder for high-accuracy backend STT when supported
    if (canRecordAudio) {
      try {
        const stream = await navigator.mediaDevices.getUserMedia({
          audio: {
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true
          }
        });
        mediaStreamRef.current = stream;
        const mimeType = getPreferredAudioMimeType();
        const recorder = mimeType ? new window.MediaRecorder(stream, { mimeType }) : new window.MediaRecorder(stream);
        mediaRecorderRef.current = recorder;

        recorder.ondataavailable = (ev) => {
          if (ev?.data && ev.data.size > 0) {
            audioChunksRef.current.push(ev.data);
          }
        };

        recorder.onstop = async () => {
          const chunks = audioChunksRef.current.slice();
          const finalMime = recorder.mimeType || mimeType || 'audio/webm';
          const browserFallback = latestBrowserTranscriptRef.current;
          audioChunksRef.current = [];
          releaseMediaResources();

          if (cancelledRef.current) return;
          if (chunks.length > 0) {
            const blob = new Blob(chunks, { type: finalMime });
            const audioBase64 = await blobToBase64(blob).catch(() => '');
            await finalizeTranscription({
              audioBase64,
              mimeType: finalMime,
              browserTranscript: browserFallback
            });
          } else if (browserFallback) {
            await finalizeTranscription({ browserTranscript: browserFallback });
          }
        };

        recorder.start(250);
        setIsListening(true);
        armSilenceTimer();
      } catch (err) {
        releaseMediaResources();
        if (!Ctor) {
          setVoiceError(mapSpeechError(err?.name || 'not-allowed'));
          setIsListening(false);
          return false;
        }
      }
    }

    // Start Web Speech API for live interim preview (and fallback when MediaRecorder is unavailable)
    if (Ctor) {
      try {
        const rec = new Ctor();
        rec.lang = lang;
        rec.continuous = true;
        rec.interimResults = true;
        rec.maxAlternatives = 1;

        rec.onstart = () => {
          setIsListening(true);
          armSilenceTimer();
        };

        rec.onresult = (event) => {
          let finalSegment = '';
          let interimSegment = '';

          for (let i = 0; i < event.results.length; i += 1) {
            const result = event.results[i];
            const transcript = result?.[0]?.transcript || '';
            if (result.isFinal) {
              finalSegment += transcript;
            } else {
              interimSegment += transcript;
            }
          }

          const cleanInterim = interimSegment.replace(/\s+/g, ' ').trim();
          setInterimTranscript(cleanInterim);

          const spoken = `${finalSegment}${interimSegment}`.replace(/\s+/g, ' ').trim();
          if (spoken) {
            speechDetectedRef.current = true;
            latestBrowserTranscriptRef.current = spoken;
            armSilenceTimer();
          }

          if (typeof onTranscriptRef.current === 'function') {
            onTranscriptRef.current(combineWithBase(spoken));
          }
        };

        rec.onerror = (event) => {
          if (event?.error === 'aborted') {
            setIsListening(false);
            setInterimTranscript('');
            return;
          }
          // If MediaRecorder is actively capturing audio, suppress transient Web Speech errors
          if (mediaRecorderRef.current && mediaRecorderRef.current.state === 'recording') {
            return;
          }
          setVoiceError(mapSpeechError(event?.error));
          setIsListening(false);
          setInterimTranscript('');
          recognitionRef.current = null;
        };

        rec.onend = () => {
          setInterimTranscript('');
          recognitionRef.current = null;
          if (!mediaRecorderRef.current) {
            setIsListening(false);
          }
        };

        recognitionRef.current = rec;
        rec.start();
        setIsListening(true);
        return true;
      } catch {
        recognitionRef.current = null;
        if (!mediaRecorderRef.current) {
          setIsListening(false);
          setVoiceError('Could not start microphone capture. Verify microphone permissions and try again.');
          return false;
        }
      }
    }

    return Boolean(mediaRecorderRef.current);
  }, [armSilenceTimer, combineWithBase, finalizeTranscription, lang, releaseMediaResources, stopListening]);

  const toggleListening = useCallback(() => {
    if (isListening) {
      stopListening();
    } else {
      startListening();
    }
  }, [isListening, startListening, stopListening]);

  const clearVoiceError = useCallback(() => {
    setVoiceError('');
    setCanRetryTranscription(false);
  }, []);

  useEffect(() => {
    return () => {
      clearSilenceTimer();
      if (recognitionRef.current) {
        try {
          recognitionRef.current.abort?.();
          recognitionRef.current.stop?.();
        } catch {
          // Ignore unmount cleanup errors
        }
        recognitionRef.current = null;
      }
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // Ignore
        }
      }
      releaseMediaResources();
    };
  }, [clearSilenceTimer, releaseMediaResources]);

  return {
    isSupported,
    isListening,
    isProcessing,
    transcriptReady,
    interimTranscript,
    isTranscribing: isListening && Boolean(interimTranscript),
    voiceError,
    uncertainEntities,
    canRetryTranscription,
    clearVoiceError,
    clearTranscriptReady,
    startListening,
    stopListening,
    cancelListening,
    retryTranscription,
    toggleListening
  };
}

export default useSpeechRecognition;
