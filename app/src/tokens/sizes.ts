export const ROUND = {
  agent: 44,
  utility: 28,
} as const;

export const AVATAR_ASPECT = 5 / 6;

export const AVATAR_SIZE = {
  pip: { width: 70, height: 70 },
  widget: { width: 150, height: 180 },
  card: { width: 220, height: 260 },
} as const;

export const FULLSCREEN = {
  maxHeightVh: 84,
  maxHeightPx: 720,
} as const;

export const DURATION = {
  fast: 120,
  normal: 250,
  settle: 1400,
  undoToast: 8000,
  speak: 600,
  halo: 1600,
} as const;

export const RADIUS = {
  card: 10,
  panel: 14,
  pill: 18,
  round: 9999,
} as const;

export const Z = {
  canvas: 0,
  card: 10,
  cardSelected: 11,
  cardDragging: 50,
  utilityRow: 100,
  agentRail: 100,
  chatDock: 110,
  popover: 200,
  panel: 300,
  modal: 400,
  toast: 500,
} as const;
