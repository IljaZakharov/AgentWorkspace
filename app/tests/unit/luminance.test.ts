import { describe, expect, it } from 'vitest';
import { chromeModeForBackground } from '@/lib/luminance';

describe('chromeModeForBackground', () => {
  it('returns dark chrome for dark background values', () => {
    expect(chromeModeForBackground('#0d1224')).toBe('dark');
    expect(chromeModeForBackground('radial-gradient(circle, #1a1f3a, #0d1224)')).toBe('dark');
  });

  it('returns light chrome for light background values', () => {
    expect(chromeModeForBackground('#fffdfa')).toBe('light');
    expect(chromeModeForBackground('linear-gradient(135deg, #f5e0c8, #e2c198)')).toBe('light');
  });

  it('falls back to light for values without parseable colors', () => {
    expect(chromeModeForBackground('custom-photo-url')).toBe('light');
  });
});
