export const COLORS = {
  graphite: '#1a1a1a',
  graphiteInverse: '#fafafa',
  indigo: '#6366F1',
  indigoSoft: 'rgba(99, 102, 241, 0.18)',
  indigoGlow: 'rgba(99, 102, 241, 0.5)',
  presence: '#4ade80',
  danger: '#b91c1c',
  ink: '#1a1a2e',
  muted: '#665d53',
  hint: '#998e84',
  paper: '#fffdfa',
} as const;

export type AgentColor = 'indigo' | 'warm' | 'green' | 'purple' | 'red' | 'slate' | 'graphite';

export const AGENT_COLOR_GRADIENTS: Record<AgentColor, string> = {
  indigo: 'linear-gradient(135deg, #2d3561, #4a6cf7)',
  warm: 'linear-gradient(135deg, #c47b54, #e8a87c)',
  green: 'linear-gradient(135deg, #4f9d69, #82c69b)',
  purple: 'linear-gradient(135deg, #a855f7, #d8b4fe)',
  red: 'linear-gradient(135deg, #dc2626, #fb7185)',
  slate: 'linear-gradient(135deg, #475569, #94a3b8)',
  graphite: 'linear-gradient(135deg, #1a1a2e, #3a3a52)',
};
