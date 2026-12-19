import React, { useRef, useState } from 'react';
import { Mic, MicOff, Send, Volume2, VolumeX } from 'lucide-react';
import {
  isSpeechRecognitionSupported,
  isSpeechSynthesisSupported,
  parseVoiceParkingCommand,
  speakText,
  VOICE_LANGUAGE_LABELS,
  VoiceLanguage,
  VoiceParsedIntent,
} from '../lib/voiceAssistant';

interface VoiceParkingAssistantProps {
  onApplyIntent: (intent: VoiceParsedIntent) => void;
}

interface SpeechRecognitionResultLike {
  0: { transcript: string };
}

interface SpeechRecognitionEventLike {
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionLike {
  lang: string;
  interimResults: boolean;
  maxAlternatives: number;
  start: () => void;
  stop: () => void;
  onresult: ((ev: SpeechRecognitionEventLike) => void) | null;
  onerror: ((ev: { error?: string }) => void) | null;
  onend: (() => void) | null;
}

export const VoiceParkingAssistant: React.FC<VoiceParkingAssistantProps> = ({
  onApplyIntent,
}) => {
  const [language, setLanguage] = useState<VoiceLanguage>('en-IN');
  const [listening, setListening] = useState(false);
  const [ttsEnabled, setTtsEnabled] = useState(true);
  const [manualText, setManualText] = useState('');
  const [lastReply, setLastReply] = useState<string>('');
  const [statusMessage, setStatusMessage] = useState<string>('');
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);

  const speechSupported = isSpeechRecognitionSupported();
  const ttsSupported = isSpeechSynthesisSupported();

  const processTranscript = (transcript: string) => {
    const clean = transcript.trim();
    if (!clean) return;
    const intent = parseVoiceParkingCommand(clean, language);
    setLastReply(intent.spokenReply);
    setStatusMessage(`Applied "${clean}" — manual confirmation required for booking.`);
    if (ttsEnabled && ttsSupported) {
      speakText(intent.spokenReply, language);
    }
    onApplyIntent(intent);
  };

  const toggleMic = () => {
    if (listening && recognitionRef.current) {
      recognitionRef.current.stop();
      setListening(false);
      return;
    }

    if (!speechSupported) {
      setStatusMessage('Voice recognition is unavailable in this browser. Type your request below.');
      return;
    }

    const w = window as unknown as {
      SpeechRecognition?: new () => SpeechRecognitionLike;
      webkitSpeechRecognition?: new () => SpeechRecognitionLike;
    };
    const Ctor = w.SpeechRecognition || w.webkitSpeechRecognition;
    if (!Ctor) return;

    try {
      const recognition = new Ctor();
      recognition.lang = language;
      recognition.interimResults = false;
      recognition.maxAlternatives = 1;
      recognition.onresult = (event) => {
        const transcript = event.results?.[0]?.[0]?.transcript || '';
        setManualText(transcript);
        processTranscript(transcript);
      };
      recognition.onerror = (event) => {
        setListening(false);
        const err = event.error || 'unknown';
        setStatusMessage(
          err === 'not-allowed'
            ? 'Microphone permission denied. You can type your parking command instead.'
            : `Voice input ended (${err}). Type your request below if needed.`
        );
      };
      recognition.onend = () => {
        setListening(false);
      };
      recognitionRef.current = recognition;
      setListening(true);
      setStatusMessage(`Listening in ${VOICE_LANGUAGE_LABELS[language]}...`);
      recognition.start();
    } catch {
      setListening(false);
      setStatusMessage('Unable to start microphone. Please use the text box below.');
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!manualText.trim()) return;
    processTranscript(manualText);
  };

  return (
    <div className="bg-slate-50 border border-slate-200 rounded-xl p-3 space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={toggleMic}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
              listening
                ? 'bg-rose-600 text-white hover:bg-rose-500'
                : 'bg-slate-900 text-white hover:bg-slate-800'
            }`}
          >
            {listening ? <MicOff className="w-3.5 h-3.5" /> : <Mic className="w-3.5 h-3.5" />}
            {listening ? 'Stop Listening' : 'Voice Assistant'}
          </button>

          <select
            value={language}
            onChange={(e) => setLanguage(e.target.value as VoiceLanguage)}
            aria-label="Voice assistant language"
            className="px-2 py-1.5 text-xs border border-slate-300 rounded-lg bg-white text-slate-800"
          >
            {(Object.keys(VOICE_LANGUAGE_LABELS) as VoiceLanguage[]).map((code) => (
              <option key={code} value={code}>
                {VOICE_LANGUAGE_LABELS[code]}
              </option>
            ))}
          </select>

          {ttsSupported && (
            <button
              type="button"
              onClick={() => setTtsEnabled((v) => !v)}
              aria-label={ttsEnabled ? 'Mute spoken replies' : 'Enable spoken replies'}
              className="p-1.5 rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-100"
              title={ttsEnabled ? 'Spoken replies ON' : 'Spoken replies OFF'}
            >
              {ttsEnabled ? <Volume2 className="w-3.5 h-3.5 text-emerald-700" /> : <VolumeX className="w-3.5 h-3.5 text-slate-400" />}
            </button>
          )}
        </div>

        <span className="text-[11px] text-slate-500">
          {speechSupported ? 'Read-only search & guidance · Never auto-books' : 'Text fallback mode · Never auto-books'}
        </span>
      </div>

      <form onSubmit={handleSubmit} className="flex items-center gap-2">
        <input
          type="text"
          value={manualText}
          onChange={(e) => setManualText(e.target.value)}
          placeholder='Try: "Find cheapest bike parking near Sitabuldi" or "Open my booking"'
          className="flex-1 min-w-0 px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-emerald-500"
        />
        <button
          type="submit"
          className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium bg-emerald-600 text-white rounded-lg hover:bg-emerald-500 transition-colors"
        >
          <Send className="w-3 h-3" />
          Apply
        </button>
      </form>

      {(statusMessage || lastReply) && (
        <div className="text-[11px] text-slate-700 bg-white border border-slate-200 rounded-lg px-2.5 py-1.5">
          {lastReply && <p className="font-medium text-emerald-800">{lastReply}</p>}
          {statusMessage && <p className="text-slate-500 mt-0.5">{statusMessage}</p>}
        </div>
      )}
    </div>
  );
};
