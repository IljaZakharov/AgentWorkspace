import { describe, expect, it } from 'vitest';
import { agentAuthorCandidates, agentAuthorKeys, isAgentAuthorId, mergeAgents } from '@/lib/agentIdentity';
import type { Agent } from '@/types/domain';
import type { HubParticipant } from '@/types/hub';

const localInviteAgent: Agent = {
  id: 'room_test:agent:aria-bot',
  name: 'Aria Bot',
  letter: 'A',
  color: 'indigo',
  state: 'connecting',
  speaking: false,
  hasAvatar: true,
  connector: 'claude',
  inviteUrl: 'http://localhost/agent-connect.html?room=room_test&key=secret&type=claude-code',
  inviteLabel: 'Aria Bot',
};

describe('agent participant reconciliation', () => {
  it('replaces a generated-link placeholder with the live participant instead of adding a duplicate bubble', () => {
    const participant: HubParticipant = {
      id: 'room_test:agent:Aria Bot',
      name: 'Agent [Aria Bot]',
      kind: 'agent',
      connected: true,
      capabilities: { adapter: 'claude', status: 'connected' },
    };

    const merged = mergeAgents([localInviteAgent], [participant]);

    expect(merged).toHaveLength(1);
    expect(merged[0]).toMatchObject({
      id: 'room_test:agent:Aria Bot',
      name: 'Aria Bot',
      state: 'online',
      connector: 'claude',
      hasAvatar: true,
      inviteLabel: 'Aria Bot',
      inviteUrl: localInviteAgent.inviteUrl,
    });
  });

  it('still keeps unrelated local and live agents as separate bubbles', () => {
    const participant: HubParticipant = {
      id: 'room_test:agent:Bridge X',
      name: 'Agent [Bridge X]',
      kind: 'agent',
      connected: true,
      capabilities: { adapter: 'codex', status: 'busy' },
    };

    const merged = mergeAgents([localInviteAgent], [participant]);

    expect(merged.map((agent) => agent.name)).toEqual(['Aria Bot', 'Bridge X']);
  });
});

describe('agent message author matching', () => {
  it('matches bridge-decorated room voice reply authors to known agent labels', () => {
    const agentNames = new Set(['voice reply']);

    expect(agentAuthorCandidates('Agent [Voice Reply]')).toEqual([
      'agent [voice reply]',
      'voice reply',
    ]);
    expect(isAgentAuthorId('Agent [Voice Reply]', agentNames)).toBe(true);
    expect(isAgentAuthorId('Voice Reply Agent [Voice Reply]', agentNames)).toBe(true);
  });

  it('does not treat arbitrary non-agent authors as assistant messages', () => {
    const agentNames = new Set(['voice reply']);

    expect(isAgentAuthorId('browser', agentNames)).toBe(false);
    expect(isAgentAuthorId('me', agentNames)).toBe(false);
    expect(isAgentAuthorId('Guest [unknown]', agentNames)).toBe(false);
  });

  it('does not treat spoofed decorated generic Agent authors as assistant messages', () => {
    const agentNames = agentAuthorKeys([localInviteAgent]);

    expect(isAgentAuthorId('agent', agentNames)).toBe(true);
    expect(isAgentAuthorId('Agent [Aria Bot]', agentNames)).toBe(true);
    expect(isAgentAuthorId('Agent [unknown]', agentNames)).toBe(false);
    expect(isAgentAuthorId('Agent [browser]', agentNames)).toBe(false);
  });
});
