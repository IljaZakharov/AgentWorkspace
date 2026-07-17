import { AGENT_COLOR_GRADIENTS } from '@/tokens/colors';
import type { Agent, AgentColor, AgentConnector } from '@/types/domain';
import type { HubParticipant } from '@/types/hub';

const AGENT_COLORS = Object.keys(AGENT_COLOR_GRADIENTS) as AgentColor[];
const CONNECTORS = new Set<AgentConnector>([
  'claude',
  'codex',
  'openclaw',
  'hermes',
  'mcp',
  'https',
  'event-bridge',
]);

function normalizeId(value: string) {
  return value.toLowerCase().replace(/[^a-z0-9_-]+/g, '-') || 'agent';
}

function connectorFromParticipant(participant: HubParticipant): AgentConnector {
  const adapter = String(participant.capabilities?.adapter || '').toLowerCase();
  return CONNECTORS.has(adapter as AgentConnector) ? (adapter as AgentConnector) : 'event-bridge';
}

function participantDisplayName(participant: HubParticipant, existing?: Agent) {
  const raw = participant.name || existing?.name || 'Agent';
  const label = raw.match(/^Agent\s+\[([^\]]+)\]$/i)?.[1];
  return label || raw;
}

function participantAgentLabel(participant: HubParticipant) {
  const nameLabel = participant.name?.match(/^Agent\s+\[([^\]]+)\]$/i)?.[1];
  if (nameLabel) return nameLabel;
  const idLabel = participant.id?.match(/:agent:([^:]+)$/i)?.[1];
  return idLabel || participant.name || '';
}

function agentIdentityKeys(agent: Agent) {
  return new Set([
    agent.id,
    normalizeId(agent.id),
    normalizeId(agent.name),
    agent.inviteLabel ? normalizeId(agent.inviteLabel) : '',
    agent.id.match(/:agent:([^:]+)$/i)?.[1] || '',
  ].filter(Boolean));
}

function participantIdentityKeys(participant: HubParticipant) {
  const label = participantAgentLabel(participant);
  return [
    participant.id,
    participant.id ? normalizeId(participant.id) : '',
    label ? normalizeId(label) : '',
    participant.name ? normalizeId(participant.name) : '',
    participant.id?.match(/:agent:([^:]+)$/i)?.[1] || '',
  ].filter(Boolean);
}

function agentMatchesParticipant(agent: Agent, participant: HubParticipant) {
  const keys = agentIdentityKeys(agent);
  return participantIdentityKeys(participant).some((key) => keys.has(key) || keys.has(normalizeId(key)));
}

function participantToAgent(participant: HubParticipant, index: number, existing?: Agent): Agent {
  const name = participantDisplayName(participant, existing);
  const capabilities = participant.capabilities || {};
  const status = String(capabilities.status || '').toLowerCase();
  const bridgeBusy = Boolean(capabilities.busy) || status === 'busy' || status === 'thinking';
  const isConnecting = ['starting', 'connecting'].includes(status);
  const hasError = status === 'error' || status === 'setup-needed';
  const state: Agent['state'] = !participant.connected
    ? 'offline'
    : hasError
      ? 'error'
      : bridgeBusy
        ? 'busy'
        : isConnecting
          ? 'connecting'
          : 'online';
  return {
    id: participant.id || existing?.id || `agent-${normalizeId(name)}`,
    name,
    letter: existing?.letter || name.trim().slice(0, 1).toUpperCase() || 'A',
    color: existing?.color || AGENT_COLORS[index % AGENT_COLORS.length],
    state,
    speaking: bridgeBusy || Boolean(existing?.speaking),
    hasAvatar: Boolean(existing?.hasAvatar),
    muted: existing?.muted,
    connector: existing?.connector || connectorFromParticipant(participant),
    inviteUrl: existing?.inviteUrl,
    inviteLabel: existing?.inviteLabel || participantAgentLabel(participant),
    keyId: existing?.keyId,
    bridgeStatus: status || (participant.connected ? 'connected' : 'disconnected'),
    bridgeBusy,
    bridgeQueueLength: Number.isFinite(Number(capabilities.queueLength)) ? Number(capabilities.queueLength) : undefined,
    bridgeLastHeartbeatAt: typeof capabilities.lastHeartbeatAt === 'string' ? capabilities.lastHeartbeatAt : undefined,
    error: typeof capabilities.error === 'string' ? capabilities.error : undefined,
  };
}

// Room messages carry an author id that may be a bare agent name (e.g.
// "Hermes"), the generic "agent" sender, or a bridge-style decorated name like
// "Agent [Voice]" / "Claude Code [Voice]" where the room-invite label sits in
// brackets (this is the agent-bridge default — see actorName() in
// public/agent-bridge.js). `agentNames` holds the stripped display labels
// (e.g. "voice"), so a raw equality check against the decorated author misses
// it. Derive every candidate token from an author id so callers can match it
// against the known agent labels.
export function agentAuthorCandidates(authorId: string): string[] {
  const raw = (authorId || '').trim().toLowerCase();
  if (!raw) return [];
  const candidates = [raw];
  const bracketLabel = raw.match(/\[([^\]]+)\]\s*$/);
  if (bracketLabel) candidates.push(bracketLabel[1].trim());
  return candidates.filter(Boolean);
}

export function agentAuthorKeys(agents: Agent[]): Set<string> {
  const keys = new Set<string>();
  for (const agent of agents) {
    for (const value of [agent.id, agent.name, agent.inviteLabel || '']) {
      const raw = value.trim().toLowerCase();
      if (!raw) continue;
      keys.add(raw);
      keys.add(normalizeId(raw));
    }
    for (const label of [agent.name, agent.inviteLabel || '']) {
      const raw = label.trim().toLowerCase();
      if (raw) keys.add(`agent [${raw}]`);
    }
  }
  return keys;
}

// True when a message author should be treated as an agent/assistant: the
// generic "agent" sender, or any candidate token that matches a known agent
// label. Used for the assistant playback affordance and auto-speech.
export function isAgentAuthorId(authorId: string, agentNames: Set<string>): boolean {
  const raw = (authorId || '').trim().toLowerCase();
  if (raw === 'agent') return true;
  return agentAuthorCandidates(authorId).some((candidate) => (
    agentNames.has(candidate) || agentNames.has(normalizeId(candidate))
  ));
}

export function mergeAgents(localAgents: Agent[], participants: HubParticipant[]) {
  const agents = [...localAgents];
  participants
    .filter((participant) => participant.kind === 'agent')
    .forEach((participant, index) => {
      const existingIndex = agents.findIndex((agent) => agentMatchesParticipant(agent, participant));
      if (existingIndex >= 0) {
        agents[existingIndex] = participantToAgent(participant, index, agents[existingIndex]);
      } else {
        agents.push(participantToAgent(participant, agents.length));
      }
    });
  return agents;
}
