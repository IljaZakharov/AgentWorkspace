const SETTINGS_STORAGE_KEY = 'voice-hub:debug-settings';

export type DebugSettings = {
  serviceMessages: boolean;
  avatarDebug: boolean;
  bridgeDiagnostics: boolean;
};

export const DEFAULT_SETTINGS: DebugSettings = {
  serviceMessages: false,
  avatarDebug: false,
  bridgeDiagnostics: true,
};

export function loadDebugSettings(): DebugSettings {
  if (typeof window === 'undefined') return DEFAULT_SETTINGS;
  try {
    const parsed = JSON.parse(window.localStorage.getItem(SETTINGS_STORAGE_KEY) || '{}') as Partial<DebugSettings>;
    return { ...DEFAULT_SETTINGS, ...parsed };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

export function saveDebugSettings(settings: DebugSettings) {
  window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
}
