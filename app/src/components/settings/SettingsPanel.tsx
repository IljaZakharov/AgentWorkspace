import { useEffect, useState } from 'react';
import { loadDebugSettings, saveDebugSettings, type DebugSettings } from '@/components/settings/debugSettings';

type SettingsPanelProps = {
  onChange?: (settings: DebugSettings) => void;
  onClose: () => void;
};

export function SettingsPanel({ onChange, onClose }: SettingsPanelProps) {
  const [settings, setSettings] = useState(loadDebugSettings);

  useEffect(() => {
    saveDebugSettings(settings);
    document.documentElement.dataset.showServiceMessages = String(settings.serviceMessages);
    document.documentElement.dataset.avatarDebug = String(settings.avatarDebug);
    document.documentElement.dataset.bridgeDiagnostics = String(settings.bridgeDiagnostics);
    onChange?.(settings);
  }, [settings, onChange]);

  const toggle = (key: keyof DebugSettings) => {
    setSettings((current) => ({ ...current, [key]: !current[key] }));
  };

  return (
    <section className="panel settings-panel" data-testid="settings-panel" aria-label="Settings and debug">
      <div className="settings-panel__header">
        <div>
          <div className="settings-panel__eyebrow">Workspace settings</div>
          <h2>Debug sheet</h2>
          <p>Keep the main room calm; turn diagnostics on only when you need them.</p>
        </div>
        <button className="text-button" type="button" onClick={onClose}>
          Close
        </button>
      </div>

      <div className="settings-panel__group">
        <button
          className="settings-toggle"
          type="button"
          aria-pressed={settings.serviceMessages}
          onClick={() => toggle('serviceMessages')}
        >
          <span>
            <strong>Service messages</strong>
            <small>Show connector/system timeline noise while testing.</small>
          </span>
          <em>{settings.serviceMessages ? 'On' : 'Off'}</em>
        </button>
        <button
          className="settings-toggle"
          type="button"
          aria-pressed={settings.avatarDebug}
          onClick={() => toggle('avatarDebug')}
        >
          <span>
            <strong>Avatar debug</strong>
            <small>Expose avatar cue diagnostics and motion state.</small>
          </span>
          <em>{settings.avatarDebug ? 'On' : 'Off'}</em>
        </button>
        <button
          className="settings-toggle"
          type="button"
          aria-pressed={settings.bridgeDiagnostics}
          onClick={() => toggle('bridgeDiagnostics')}
        >
          <span>
            <strong>Bridge diagnostics</strong>
            <small>Keep agent status, heartbeat, queue and error details visible.</small>
          </span>
          <em>{settings.bridgeDiagnostics ? 'On' : 'Off'}</em>
        </button>
      </div>
    </section>
  );
}
