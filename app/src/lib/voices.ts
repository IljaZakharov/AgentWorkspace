import { useEffect, useState } from 'react';

// F02: language -> voice catalog.
// Browser `speechSynthesis` voices are the broadest built-in source. Kokoro
// voices are English-only and must never be offered for non-English languages.

export const AUTO_LANGUAGE = 'auto';

export type KokoroVoiceId = 'af_heart' | 'af_bella' | 'af_nicole' | 'am_adam';

export const KOKORO_VOICES: { id: KokoroVoiceId; label: string }[] = [
  { id: 'af_heart', label: 'Kokoro Heart' },
  { id: 'af_bella', label: 'Kokoro Bella' },
  { id: 'af_nicole', label: 'Kokoro Nicole' },
  { id: 'am_adam', label: 'Kokoro Adam' },
];

const KOKORO_IDS = new Set<string>(KOKORO_VOICES.map((voice) => voice.id));

// Base language prefixes always offered so the dropdown is useful even before
// browser voices have loaded (or on engines that expose few voices).
const BASE_LANGUAGE_PREFIXES = [
  'en',
  'ru',
  'uk',
  'de',
  'fr',
  'es',
  'it',
  'pt',
  'nl',
  'pl',
  'tr',
  'zh',
  'ja',
  'ko',
  'ar',
  'hi',
];

export type VoiceGroup = 'default' | 'kokoro' | 'browser';
export type VoiceOption = { value: string; label: string; group: VoiceGroup };
export type LanguageOption = { value: string; label: string };

export function isKokoroVoice(voice: string): voice is KokoroVoiceId {
  return KOKORO_IDS.has(voice);
}

export function languagePrefix(lang: string): string {
  return (lang || '').split(/[-_]/)[0].toLowerCase();
}

function languageLabel(prefix: string): string {
  if (prefix === AUTO_LANGUAGE) return 'Auto (detect)';
  try {
    const locale = typeof navigator !== 'undefined' ? navigator.language || 'en' : 'en';
    const display = new Intl.DisplayNames([locale], { type: 'language' });
    const name = display.of(prefix);
    if (name && name.toLowerCase() !== prefix) return name;
  } catch {
    // Intl.DisplayNames may be unavailable; fall back to the raw code.
  }
  return prefix.toUpperCase();
}

export function buildLanguageOptions(voices: SpeechSynthesisVoice[]): LanguageOption[] {
  const prefixes = new Map<string, string>();
  for (const prefix of BASE_LANGUAGE_PREFIXES) {
    prefixes.set(prefix, languageLabel(prefix));
  }
  for (const voice of voices) {
    const prefix = languagePrefix(voice.lang);
    if (prefix && !prefixes.has(prefix)) prefixes.set(prefix, languageLabel(prefix));
  }
  const options = [...prefixes.entries()]
    .map(([value, label]) => ({ value, label }))
    .sort((a, b) => a.label.localeCompare(b.label));
  return [{ value: AUTO_LANGUAGE, label: languageLabel(AUTO_LANGUAGE) }, ...options];
}

export function buildVoiceOptions(language: string, voices: SpeechSynthesisVoice[]): VoiceOption[] {
  const prefix = language === AUTO_LANGUAGE ? null : languagePrefix(language);
  const options: VoiceOption[] = [
    { value: 'browser', label: 'Browser default', group: 'default' },
  ];

  // Kokoro voices are English-only: offer them under English or Auto only.
  if (prefix === null || prefix === 'en') {
    for (const voice of KOKORO_VOICES) {
      options.push({ value: voice.id, label: `${voice.label} (English)`, group: 'kokoro' });
    }
  }

  for (const voice of voices) {
    if (prefix !== null && languagePrefix(voice.lang) !== prefix) continue;
    options.push({
      value: `browser:${voice.voiceURI}`,
      label: `${voice.name} (${voice.lang})`,
      group: 'browser',
    });
  }
  return options;
}

export function isVoiceCompatible(
  voice: string,
  language: string,
  voices: SpeechSynthesisVoice[],
): boolean {
  return buildVoiceOptions(language, voices).some((option) => option.value === voice);
}

// First compatible voice for a language. `browser` (default) is always present
// and valid, so language changes never strand the user on an invalid voice.
export function firstCompatibleVoice(language: string, voices: SpeechSynthesisVoice[]): string {
  return buildVoiceOptions(language, voices)[0]?.value || 'browser';
}

export function useBrowserVoices(): SpeechSynthesisVoice[] {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(() => {
    if (typeof window === 'undefined' || !window.speechSynthesis) return [];
    return window.speechSynthesis.getVoices();
  });

  useEffect(() => {
    if (typeof window === 'undefined' || !window.speechSynthesis) return undefined;
    const synth = window.speechSynthesis;
    const update = () => setVoices(synth.getVoices());
    update();
    synth.addEventListener?.('voiceschanged', update);
    return () => synth.removeEventListener?.('voiceschanged', update);
  }, []);

  return voices;
}
