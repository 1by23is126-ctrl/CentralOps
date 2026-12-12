import { useState, useRef, useCallback, useEffect } from 'react';

function getSpeechRecognitionConstructor() {
  if (typeof window === 'undefined') return null;
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

function mapSpeechError(errorCode) {
  switch (errorCode) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Microphone permission was denied. Allow microphone access in your browser settings or type your command below.';
    case 'audio-capture':
      return 'No working microphone was detected. Check your audio input device.';
    case 'no-speech':
      return 'No speech was detected. Click the microphone to try again or type your command.';
    case 'network':
      return 'Browser speech recognition service encountered a network error.';
    default:
      return 'Voice recognition stopped unexpectedly. You can retry or edit the text directly.';
  }
}

/**
 * Browser Speech-to-Text hook for the CentralOps Unified Voice & Text Operator.
 * Converts spoken commands into editable composer text using Web Speech API
 * without any audio playback or TTS output.
 */
export function useSpeechRecognition({ onTranscript, getBaseText, lang = 'en-US' } = {}) {
  const RecognitionCtor = getSpeechRecognitionConstructor();
  const isSupported = Boolean(RecognitionCtor);

  const [isListening, setIsListening] = useState(false);
  const [interimTranscript, setInterimTranscript] = useState('');
  const [voiceError, setVoiceError] = useState('');

  const recognitionRef = useRef(null);
  const baseTextRef = useRef('');
  const onTranscriptRef = useRef(onTranscript);
  const getBaseTextRef = useRef(getBaseText);

  useEffect(() => {
    onTranscriptRef.current = onTranscript;
  }, [onTranscript]);

  useEffect(() => {
    getBaseTextRef.current = getBaseText;
  }, [getBaseText]);

  const stopListening = useCallback(() => {
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    if (rec) {
      try {
        rec.stop();
      } catch {
        // Ignore already-stopped instance
      }
    }
    setIsListening(false);
    setInterimTranscript('');
  }, []);

  const startListening = useCallback(() => {
    const Ctor = getSpeechRecognitionConstructor();
    if (!Ctor) {
      setVoiceError('Speech recognition is not supported in this browser. Please use Chrome, Edge, or Safari, or type your command.');
      return false;
    }

    if (recognitionRef.current) {
      stopListening();
    }

    setVoiceError('');
    const currentText = typeof getBaseTextRef.current === 'function' ? String(getBaseTextRef.current() || '') : '';
    baseTextRef.current = currentText.trim();

    let rec;
    try {
      rec = new Ctor();
    } catch {
      setVoiceError('Unable to initialize browser speech recognition.');
      return false;
    }

    rec.lang = lang;
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;

    rec.onstart = () => {
      setIsListening(true);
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
      const combined = baseTextRef.current
        ? spoken
          ? `${baseTextRef.current} ${spoken}`
          : baseTextRef.current
        : spoken;

      if (typeof onTranscriptRef.current === 'function') {
        onTranscriptRef.current(combined);
      }
    };

    rec.onerror = (event) => {
      if (event?.error === 'aborted') {
        setIsListening(false);
        setInterimTranscript('');
        return;
      }
      setVoiceError(mapSpeechError(event?.error));
      setIsListening(false);
      setInterimTranscript('');
      recognitionRef.current = null;
    };

    rec.onend = () => {
      setIsListening(false);
      setInterimTranscript('');
      recognitionRef.current = null;
    };

    try {
      recognitionRef.current = rec;
      rec.start();
      setIsListening(true);
      return true;
    } catch {
      recognitionRef.current = null;
      setIsListening(false);
      setVoiceError('Could not start microphone capture. Verify microphone permissions and try again.');
      return false;
    }
  }, [lang, stopListening]);

  const toggleListening = useCallback(() => {
    if (isListening) {
      stopListening();
    } else {
      startListening();
    }
  }, [isListening, startListening, stopListening]);

  const clearVoiceError = useCallback(() => setVoiceError(''), []);

  useEffect(() => {
    return () => {
      if (recognitionRef.current) {
        try {
          recognitionRef.current.abort?.();
          recognitionRef.current.stop?.();
        } catch {
          // Ignore unmount cleanup errors
        }
        recognitionRef.current = null;
      }
    };
  }, []);

  return {
    isSupported,
    isListening,
    interimTranscript,
    isTranscribing: isListening && Boolean(interimTranscript),
    voiceError,
    clearVoiceError,
    startListening,
    stopListening,
    toggleListening
  };
}

export default useSpeechRecognition;
