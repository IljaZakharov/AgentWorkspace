import { X } from 'lucide-react';
import type { Agent } from '@/types/domain';

type AgentSettingsPanelProps = {
  agent: Agent;
  onClose: () => void;
  onToggleMute: (id: string) => void;
};

function statusLabel(agent: Agent) {
  if (agent.bridgeStatus) return agent.bridgeStatus;
  return agent.muted ? 'muted' : agent.state;
}

export function AgentSettingsPanel({ agent, onClose, onToggleMute }: AgentSettingsPanelProps) {
  const muted = Boolean(agent.muted);
  return (
    <section
      className="panel agent-settings-panel"
      data-testid="agent-settings-panel"
      aria-label={`${agent.name} settings`}
    >
      <div className="panel-stack">
        <div className="switch-row">
          <div>
            <div className="settings-panel__eyebrow">Agent settings</div>
            <h2>{agent.name}</h2>
          </div>
          <button
            className="round-button"
            type="button"
            aria-label="Close agent settings"
            onClick={onClose}
          >
            <X size={14} />
          </button>
        </div>

        <dl className="agent-settings-panel__facts">
          <div className="switch-row">
            <dt>Connector</dt>
            <dd>{agent.connector}</dd>
          </div>
          <div className="switch-row">
            <dt>Status</dt>
            <dd data-testid="agent-settings-status">{statusLabel(agent)}</dd>
          </div>
          <div className="switch-row">
            <dt>Avatar</dt>
            <dd>{agent.hasAvatar ? 'On' : 'Off'}</dd>
          </div>
          {agent.error ? (
            <div className="switch-row">
              <dt>Last error</dt>
              <dd>{agent.error}</dd>
            </div>
          ) : null}
        </dl>

        <button
          className="settings-toggle"
          type="button"
          aria-pressed={muted}
          onClick={() => onToggleMute(agent.id)}
        >
          <span>
            <strong>Mute agent</strong>
            <small>Stop this agent from speaking in the room.</small>
          </span>
          <em>{muted ? 'On' : 'Off'}</em>
        </button>
      </div>
    </section>
  );
}
