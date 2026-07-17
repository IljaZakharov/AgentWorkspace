import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AgentRail } from '@/components/agents/AgentRail';
import type { Agent } from '@/types/domain';

const baseAgent: Agent = {
  id: 'agent-aria',
  name: 'Aria',
  letter: 'A',
  color: 'indigo',
  state: 'online',
  speaking: false,
  hasAvatar: false,
  connector: 'claude',
};

function renderRail(agent: Agent) {
  return render(
    <AgentRail
      agents={[agent]}
      activeId={null}
      onActivate={vi.fn()}
      onAdd={vi.fn()}
      onSettings={vi.fn()}
      onToggleMute={vi.fn()}
    />,
  );
}

describe('AgentRail badges', () => {
  it('does not render an empty bottom-right tag for a normal agent', () => {
    const { container } = renderRail(baseAgent);
    expect(container.querySelector('.agent-bubble__tag')).toBeNull();
    expect(screen.getByTestId('agent-bubble')).toHaveTextContent('A');
  });

  it('renders the bottom-right tag only when it communicates a state', () => {
    const { container, rerender } = renderRail({ ...baseAgent, muted: true });
    expect(container.querySelector('.agent-bubble__tag')).toHaveTextContent('M');
    expect(screen.getByLabelText('Muted')).toBeInTheDocument();

    rerender(
      <AgentRail
        agents={[{ ...baseAgent, hasAvatar: true }]}
        activeId={null}
        onActivate={vi.fn()}
        onAdd={vi.fn()}
        onSettings={vi.fn()}
        onToggleMute={vi.fn()}
      />,
    );
    expect(container.querySelector('.agent-bubble__tag')).toHaveTextContent('A');
    expect(screen.getByLabelText('Has avatar')).toBeInTheDocument();
  });
});
