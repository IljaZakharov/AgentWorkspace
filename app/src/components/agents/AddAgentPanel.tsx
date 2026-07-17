import { useMemo, useState } from 'react';
import type { AgentColor, AgentConnector } from '@/types/domain';
import { AGENT_COLOR_GRADIENTS } from '@/tokens/colors';
import type { HubAgentInvite } from '@/types/hub';

type AddAgentPanelProps = {
  onCreate: (draft: {
    name: string;
    letter: string;
    color: AgentColor;
    hasAvatar: boolean;
    connector: AgentConnector;
  }) => Promise<HubAgentInvite>;
  onCancel: (invite?: HubAgentInvite | null) => void;
};

const QUICK_CONNECTORS: AgentConnector[] = ['claude', 'codex', 'openclaw', 'hermes'];
const COLORS: AgentColor[] = ['indigo', 'warm', 'green', 'purple', 'red', 'slate', 'graphite'];

function connectorLabel(connector: AgentConnector) {
  if (connector === 'codex') return 'Codex';
  if (connector === 'claude') return 'Claude Code';
  if (connector === 'hermes') return 'Hermes';
  if (connector === 'openclaw') return 'OpenClaw';
  return connector;
}

function connectorInstructions(connector: AgentConnector, invite: HubAgentInvite | null) {
  const label = connectorLabel(connector);
  if (!invite) return `Create a ${label} connection for this room.`;
  if (connector === 'codex' || connector === 'claude') {
    return `Copy the ${label} command and send it to the agent shell.`;
  }
  return `Copy the ${label} connection link and send it to the agent.`;
}

function connectorCommand(connector: AgentConnector, invite: HubAgentInvite) {
  const adapter = connector === 'claude' ? 'claude-code' : connector;
  return `AGENT_WORKSPACE_LINK="${invite.agentUrl}" BRIDGE_ADAPTER=${adapter} npm run bridge`;
}

function copyValueForConnector(connector: AgentConnector, invite: HubAgentInvite) {
  if (connector === 'codex' || connector === 'claude') return connectorCommand(connector, invite);
  return invite.agentUrl;
}

function copyButtonLabel(connector: AgentConnector) {
  if (connector === 'codex' || connector === 'claude') return 'Copy command';
  return 'Copy link';
}

async function copyText(value: string) {
  if (navigator.clipboard?.writeText && window.isSecureContext) {
    await navigator.clipboard.writeText(value);
    return;
  }
  const textarea = document.createElement('textarea');
  textarea.value = value;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.left = '-9999px';
  textarea.style.top = '0';
  document.body.appendChild(textarea);
  textarea.select();
  const copied = document.execCommand('copy');
  document.body.removeChild(textarea);
  if (!copied) throw new Error('copy failed');
}

export function AddAgentPanel({ onCreate, onCancel }: AddAgentPanelProps) {
  const [connector, setConnector] = useState<AgentConnector>('claude');
  const [name, setName] = useState('New agent');
  const [color, setColor] = useState<AgentColor>('indigo');
  const [hasAvatar, setHasAvatar] = useState(false);
  const [invite, setInvite] = useState<HubAgentInvite | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const letter = useMemo(() => name.trim().slice(0, 1).toUpperCase() || 'A', [name]);
  const handleCancel = () => onCancel(invite);

  return (
    <section
      className="panel add-agent-panel"
      data-testid="add-agent-panel"
      onPointerDown={(event) => {
        if (event.target === event.currentTarget) handleCancel();
      }}
    >
      <form
        onPointerDown={(event) => event.stopPropagation()}
        className="panel-stack"
        onSubmit={(event) => {
          event.preventDefault();
          setSubmitting(true);
          setError(null);
          onCreate({
            name: name.trim() || 'New agent',
            letter,
            color,
            hasAvatar,
            connector,
          })
            .then((nextInvite) => {
              setInvite(nextInvite);
              setCopied(false);
            })
            .catch((err) => setError(err instanceof Error ? err.message : 'agent invite failed'))
            .finally(() => setSubmitting(false));
        }}
      >
        <div className="panel-stack">
          <h2>Add agent</h2>
          <p>{connectorInstructions(connector, invite)}</p>
        </div>
        <div className="connector-grid">
          {QUICK_CONNECTORS.map((item) => (
            <button
              className="connector-button"
              data-active={String(item === connector)}
              key={item}
              type="button"
              onClick={() => setConnector(item)}
            >
              {item}
            </button>
          ))}
        </div>
        <input
          className="input"
          aria-label="Agent name"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <div className="pill-row" aria-label="Agent color">
          {COLORS.map((item) => (
            <button
              className="utility-round"
              key={item}
              type="button"
              aria-label={`${item} color`}
              style={{ background: AGENT_COLOR_GRADIENTS[item] }}
              onClick={() => setColor(item)}
            >
              {item === color ? '✓' : ''}
            </button>
          ))}
        </div>
        <label className="switch-row">
          <span>Attach avatar now</span>
          <input
            type="checkbox"
            checked={hasAvatar}
            onChange={(event) => setHasAvatar(event.target.checked)}
          />
        </label>
        {invite ? (
          <div className="panel-stack agent-invite">
            <div className="agent-invite__badge">{connectorLabel(connector)} · {invite.agentType}</div>
            <p className="agent-invite__hint">
              {connector === 'codex' || connector === 'claude'
                ? 'Command is ready. Copy it and send it to the agent shell.'
                : 'Connection link is ready. Copy it and send it to the agent.'}
            </p>
            <div className="pill-row" style={{ justifyContent: 'flex-end' }}>
              <button
                className="text-button text-button--primary"
                type="button"
                onClick={() => {
                  copyText(copyValueForConnector(connector, invite))
                    .then(() => setCopied(true))
                    .catch(() => setCopied(false));
                }}
              >
                {copied ? 'Copied' : copyButtonLabel(connector)}
              </button>
            </div>
          </div>
        ) : null}
        {error ? <p>{error}</p> : null}
        <div className="pill-row" style={{ justifyContent: 'flex-end' }}>
          <button className="text-button" type="button" onClick={handleCancel}>
            Cancel
          </button>
          {!invite ? (
            <button className="text-button text-button--primary" type="submit" disabled={submitting}>
              {submitting ? 'Adding' : 'Add'}
            </button>
          ) : null}
        </div>
      </form>
    </section>
  );
}
