export type VoiceLanguage = 'en-IN' | 'hi-IN' | 'ta-IN';

export type VoiceActionType =
  | 'search'
  | 'filter_free'
  | 'filter_vehicle'
  | 'sort_price'
  | 'sort_nearest'
  | 'open_active_pass'
  | 'start_navigation'
  | 'unknown';

export interface VoiceParsedIntent {
  action: VoiceActionType;
  queryText: string;
  language: VoiceLanguage;
  vehicleType?: 'two_wheeler' | 'car' | 'other';
  availableOnly?: boolean;
  sortBy?: 'best_match' | 'nearest' | 'lowest_price' | 'most_available';
  category?: string | null;
  spokenReply: string;
  neverAutoBooks: true;
}

export const VOICE_LANGUAGE_LABELS: Record<VoiceLanguage, string> = {
  'en-IN': 'English',
  'hi-IN': 'हिन्दी (Hindi)',
  'ta-IN': 'தமிழ் (Tamil)',
};

export function isSpeechRecognitionSupported(): boolean {
  if (typeof window === 'undefined') return false;
  const w = window as unknown as Record<string, unknown>;
  return Boolean(w.SpeechRecognition || w.webkitSpeechRecognition);
}

export function isSpeechSynthesisSupported(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window;
}

export function speakText(text: string, lang: VoiceLanguage = 'en-IN'): void {
  if (!isSpeechSynthesisSupported() || !text.trim()) return;
  try {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = lang;
    utterance.rate = 1.0;
    window.speechSynthesis.speak(utterance);
  } catch {
    // Ignore browser TTS autoplay errors silently
  }
}

/**
 * Parses English, Hindi (Devanagari/romanized), and Tamil (script/romanized) parking commands.
 * SECURITY/SAFETY: Voice assistant NEVER auto-books, reserves, cancels, or initiates payment.
 */
export function parseVoiceParkingCommand(
  rawTranscript: string,
  language: VoiceLanguage = 'en-IN'
): VoiceParsedIntent {
  const clean = rawTranscript.trim();
  const q = clean.toLowerCase();

  // Navigation intent (opens existing GPS navigation — only if user already has an active reservation)
  if (
    q.includes('navigate') ||
    q.includes('directions') ||
    q.includes('route') ||
    q.includes('take me') ||
    q.includes('rasta') ||
    q.includes('रास्ता') ||
    q.includes('नेविगेट') ||
    q.includes('வழி') ||
    q.includes('செல்')
  ) {
    const reply =
      language === 'hi-IN'
        ? 'सक्रिय बुकिंग के लिए नेविगेशन खोल रहा हूँ।'
        : language === 'ta-IN'
        ? 'உங்கள் முன்பதிவிற்கான வழிசெலுத்தலை திறக்கிறேன்.'
        : 'Opening live navigation for your active reservation if available.';
    return {
      action: 'start_navigation',
      queryText: clean,
      language,
      spokenReply: reply,
      neverAutoBooks: true,
    };
  }

  // Active booking / QR pass intent
  if (
    q.includes('my booking') ||
    q.includes('my pass') ||
    q.includes('qr') ||
    q.includes('reservation') ||
    q.includes('मेरी बुकिंग') ||
    q.includes('पार्किंग पास') ||
    q.includes('मेरा पास') ||
    q.includes('क्यूआर') ||
    q.includes('என் முன்பதிவு') ||
    q.includes('பாஸ்')
  ) {
    const reply =
      language === 'hi-IN'
        ? 'आपका सक्रिय पार्किंग पास खोल रहा हूँ।'
        : language === 'ta-IN'
        ? 'உங்கள் பார்க்கிங் பாஸை திறக்கிறேன்.'
        : 'Showing your active Smart Digital Parking Pass.';
    return {
      action: 'open_active_pass',
      queryText: clean,
      language,
      spokenReply: reply,
      neverAutoBooks: true,
    };
  }

  // Vehicle detection
  let vehicleType: 'two_wheeler' | 'car' | 'other' | undefined;
  if (
    q.includes('bike') ||
    q.includes('scooter') ||
    q.includes('two wheeler') ||
    q.includes('two-wheeler') ||
    q.includes('2w') ||
    q.includes('बाइक') ||
    q.includes('स्कूटर') ||
    q.includes('பைக்') ||
    q.includes('இருசக்கர')
  ) {
    vehicleType = 'two_wheeler';
  } else if (
    q.includes('car') ||
    q.includes('suv') ||
    q.includes('sedan') ||
    q.includes('4w') ||
    q.includes('कार') ||
    q.includes('गाड़ी') ||
    q.includes('கார்')
  ) {
    vehicleType = 'car';
  }

  // Availability / price / distance cues
  const availableOnly =
    q.includes('available') ||
    q.includes('free') ||
    q.includes('empty') ||
    q.includes('open') ||
    q.includes('खाली') ||
    q.includes('उपलब्ध') ||
    q.includes('காலி') ||
    q.includes('இடம்');

  let sortBy: VoiceParsedIntent['sortBy'] = 'best_match';
  if (
    q.includes('cheap') ||
    q.includes('affordable') ||
    q.includes('lowest') ||
    q.includes('sasta') ||
    q.includes('सस्ता') ||
    q.includes('कम कीमत') ||
    q.includes('மலிவான') ||
    q.includes('குறைந்த விலை')
  ) {
    sortBy = 'lowest_price';
  } else if (
    q.includes('near') ||
    q.includes('closest') ||
    q.includes('paas') ||
    q.includes('पास') ||
    q.includes('नजदीक') ||
    q.includes('பக்கம்') ||
    q.includes('அருகில்')
  ) {
    sortBy = 'nearest';
  } else if (availableOnly) {
    sortBy = 'most_available';
  }

  // Category detection
  let category: string | null = null;
  if (q.includes('mall') || q.includes('commercial') || q.includes('मॉल') || q.includes('வணிக')) {
    category = 'commercial_building';
  } else if (q.includes('roadside') || q.includes('street') || q.includes('सड़क') || q.includes('சாலை')) {
    category = 'roadside_bay';
  } else if (q.includes('municipal') || q.includes('nmc') || q.includes('नगर निगम')) {
    category = 'municipal_lot';
  } else if (q.includes('side lane') || q.includes('lane') || q.includes('गली')) {
    category = 'side_lane';
  } else if (q.includes('hospital') || q.includes('college') || q.includes('अस्पताल')) {
    category = 'private_institutional';
  }

  // Known Nagpur areas for quick extraction
  const areas = [
    'sitabuldi',
    'dharampeth',
    'civil lines',
    'sadar',
    'ramdaspeth',
    'wardha road',
    'mihan',
    'itwari',
    'mahal',
    'shankar nagar',
    'medical square',
    'station',
  ];
  const matchedArea = areas.find((a) => q.includes(a)) || '';

  const action: VoiceActionType =
    sortBy === 'lowest_price'
      ? 'sort_price'
      : sortBy === 'nearest'
      ? 'sort_nearest'
      : availableOnly
      ? 'filter_free'
      : vehicleType
      ? 'filter_vehicle'
      : clean.length > 0
      ? 'search'
      : 'unknown';

  const reply =
    language === 'hi-IN'
      ? 'सत्यापित पार्किंग विकल्प फ़िल्टर कर रहा हूँ। कृपया स्वयं पुष्टि करके बुक करें।'
      : language === 'ta-IN'
      ? 'சரிபார்க்கப்பட்ட பார்க்கிங் இடங்களை வடிகட்டுகிறேன். முன்பதிவை நீங்களே உறுதிப்படுத்தவும்.'
      : `Filtering verified parking${matchedArea ? ` near ${matchedArea}` : ''}${availableOnly ? ' with available spaces' : ''}${sortBy === 'lowest_price' ? ' by lowest rate' : ''}. Review results to reserve manually.`;

  return {
    action,
    queryText: matchedArea || clean,
    language,
    vehicleType,
    availableOnly,
    sortBy,
    category,
    spokenReply: reply,
    neverAutoBooks: true,
  };
}
