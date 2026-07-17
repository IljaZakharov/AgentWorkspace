import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AvatarFullscreen } from '@/components/avatar/AvatarFullscreen';
import { AvatarWidget } from '@/components/avatar/AvatarWidget';

describe('avatar loading overlays', () => {
  it('shows the inline avatar loading stage and progress', () => {
    render(<AvatarWidget agentId="agent_1" speaking={false} loadingStage="Loading robot" loadingProgress={42} />);

    expect(screen.getByTestId('avatar-load-overlay')).toHaveTextContent('Loading robot');
    expect(screen.getByTestId('avatar-load-overlay')).toHaveAttribute('aria-label', 'Avatar loading stage: Loading robot');
    expect(document.querySelector('.avatar-widget__load-bar')).toHaveStyle({ width: '42%' });
  });

  it('shows the fullscreen avatar loading fallback', () => {
    render(<AvatarFullscreen onClose={() => {}} loadingStage="Preparing motion" loadingProgress={75} />);

    expect(screen.getByTestId('avatar-fullscreen-load-overlay')).toHaveTextContent('Preparing motion');
    expect(document.querySelector('.avatar-widget__load--fullscreen .avatar-widget__load-bar')).toHaveStyle({ width: '75%' });
  });
});
