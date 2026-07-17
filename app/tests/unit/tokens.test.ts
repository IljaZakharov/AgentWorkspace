import { describe, expect, it } from 'vitest';
import { COLORS } from '@/tokens/colors';
import { AVATAR_ASPECT, DURATION, FULLSCREEN, RADIUS, ROUND } from '@/tokens/sizes';

describe('design tokens', () => {
  it('exposes voice-only indigo', () => {
    expect(COLORS.indigo).toBe('#6366F1');
  });

  it('keeps agent and utility rounds distinct', () => {
    expect(ROUND.agent).toBe(44);
    expect(ROUND.utility).toBe(28);
  });

  it('keeps avatar portrait sizing locked', () => {
    expect(AVATAR_ASPECT).toBeCloseTo(5 / 6);
    expect(FULLSCREEN.maxHeightVh).toBe(84);
    expect(FULLSCREEN.maxHeightPx).toBe(720);
  });

  it('exposes motion and radius constants', () => {
    expect(DURATION.settle).toBe(1400);
    expect(DURATION.undoToast).toBe(8000);
    expect(RADIUS.card).toBe(10);
  });
});
