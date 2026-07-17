import type { CSSProperties } from 'react';
import { normalizeVoiceInputLevel } from '@/types/domain';

type WaveformProps = {
  active?: boolean;
  bars?: number;
  level?: number;
};

export function Waveform({ active = true, bars = 8, level = 0 }: WaveformProps) {
  const normalizedLevel = active ? normalizeVoiceInputLevel(level) : 0;
  return (
    <span
      className="voice-bars"
      data-active={String(active)}
      data-level={normalizedLevel.toFixed(2)}
      aria-hidden="true"
    >
      {Array.from({ length: bars }, (_, index) => {
        const distanceFromCenter = Math.abs(index - (bars - 1) / 2) / Math.max(1, bars / 2);
        const barLevel = active ? Math.max(0.08, normalizedLevel * (1 - distanceFromCenter * 0.42)) : 0.08;
        return (
          <span
            key={index}
            data-level={barLevel.toFixed(2)}
            style={{ '--voice-bar-level': barLevel.toFixed(3) } as CSSProperties}
          />
        );
      })}
    </span>
  );
}
