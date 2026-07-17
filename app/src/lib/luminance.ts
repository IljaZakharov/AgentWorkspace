import type { ChromeMode } from '@/types/domain';

const HEX = /#([0-9a-f]{6})\b/gi;

function channel(value: number) {
  const normalized = value / 255;
  return normalized <= 0.03928
    ? normalized / 12.92
    : ((normalized + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(hex: string) {
  const value = Number.parseInt(hex, 16);
  const r = channel((value >> 16) & 255);
  const g = channel((value >> 8) & 255);
  const b = channel(value & 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function chromeModeForBackground(value: string): Exclude<ChromeMode, 'auto'> {
  const matches = [...value.matchAll(HEX)].map((match) => match[1]);
  if (matches.length === 0) return 'light';
  const average = matches.reduce((acc, hex) => acc + relativeLuminance(hex), 0) / matches.length;
  return average < 0.5 ? 'dark' : 'light';
}
