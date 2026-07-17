import { MicOff, Plus, Settings } from 'lucide-react';
import { AGENT_COLOR_GRADIENTS } from '@/tokens/colors';
import type { Agent } from '@/types/domain';

function bridgeLabel(agent: Agent) {
  if (agent.muted) return 'muted';
  if (agent.bridgeStatus === 'setup-needed') return 'setup-needed';
  if (agent.error) return 'error';
  if (agent.bridgeStatus) return agent.bridgeStatus;
  return agent.speaking ? 'busy' : agent.state;
}

function bridgeTitle(agent: Agent) {
  const parts = [`${agent.name}: ${bridgeLabel(agent)}`];
  if (agent.bridgeQueueLength !== undefined) parts.push(`queue ${agent.bridgeQueueLength}`);
  if (agent.bridgeLastHeartbeatAt) parts.push(`heartbeat ${agent.bridgeLastHeartbeatAt}`);
  if (agent.error) parts.push(agent.error);
  return parts.join(' · ');
}

type AgentRailProps = {
  agents: Agent[];
  activeId: string | null;
  onActivate: (id: string) => void;
  onAdd: () => void;
  onSettings: (id: string) => void;
  onToggleMute: (id: string) => void;
  showBridgeDiagnostics?: boolean;
};

export function AgentRail({
  agents,
  activeId,
  onActivate,
  onAdd,
  onSettings,
  onToggleMute,
  showBridgeDiagnostics = true,
}: AgentRailProps) {
  return (
    <aside className="agent-rail" data-testid="agent-rail" aria-label="Agents">
      {agents.map((agent) => {
        const label = bridgeLabel(agent);
        const visibleLabel = showBridgeDiagnostics ? label : agent.muted ? "muted" : agent.state;
        const title = showBridgeDiagnostics ? bridgeTitle(agent) : `${agent.name}: ${visibleLabel}`;
        const tag = agent.muted ? 'M' : agent.hasAvatar ? 'A' : '';
        return (
        <div className="agent-bubble-wrap" key={agent.id}>
          <button
            className="agent-bubble"
            data-testid="agent-bubble"
            data-agent-id={agent.id}
            data-active={String(activeId === agent.id)}
            data-state={agent.speaking ? 'speaking' : agent.muted ? 'muted' : agent.state}
            data-bridge-status={showBridgeDiagnostics ? label : undefined}
            title={title}
            type="button"
            style={{ background: AGENT_COLOR_GRADIENTS[agent.color] }}
            aria-label={title}
            onClick={() => onActivate(agent.id)}
          >
            {agent.letter}
            <span className="agent-bubble__dot" />
            {tag ? <span className="agent-bubble__tag" aria-label={agent.muted ? 'Muted' : 'Has avatar'}>{tag}</span> : null}
            {showBridgeDiagnostics ? <span className="agent-bubble__status" aria-hidden="true">{label}</span> : null}
          </button>
          <div className="agent-control-pill" data-testid="agent-control-pill" aria-label={`${agent.name} controls`}>
            <button
              className="round-button"
              type="button"
              aria-label={`Mute ${agent.name}`}
              onClick={() => onToggleMute(agent.id)}
            >
              <MicOff size={14} />
            </button>
            <button
              className="round-button"
              type="button"
              aria-label={`${agent.name} settings`}
              onClick={() => onSettings(agent.id)}
            >
              <Settings size={14} />
            </button>
          </div>
        </div>
        );
      })}
      <button
        className="round-button agent-add-button"
        data-testid="add-agent-button"
        type="button"
        aria-label="Add agent"
        onClick={onAdd}
      >
        <Plus size={18} />
      </button>
    </aside>
  );
}
