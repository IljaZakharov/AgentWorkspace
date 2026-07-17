import { Maximize2 } from 'lucide-react';
import { useUIStore } from '@/state/uiStore';

type AvatarWidgetProps = {
  agentId: string;
  speaking: boolean;
  loadingStage?: string;
  loadingProgress?: number;
};

export function AvatarWidget({ agentId, speaking, loadingStage = 'Avatar ready', loadingProgress = 100 }: AvatarWidgetProps) {
  const setFullscreenAgent = useUIStore((state) => state.setFullscreenAgent);

  return (
    <div
      className="avatar-widget"
      data-testid="avatar-widget"
      data-agent-id={agentId}
      data-speaking={String(speaking)}
      onDoubleClick={() => setFullscreenAgent(agentId)}
    >
      <button
        className="round-button avatar-widget__fullscreen"
        type="button"
        aria-label="Fullscreen avatar"
        onClick={() => setFullscreenAgent(agentId)}
      >
        <Maximize2 size={13} />
      </button>
      <div className="avatar-widget__face">
        <div className="avatar-widget__eyes" />
        <div className="avatar-widget__mouth" />
      </div>
      <div
        className="avatar-widget__load"
        data-testid="avatar-load-overlay"
        aria-label={`Avatar loading stage: ${loadingStage}`}
      >
        <span>{loadingStage}</span>
        <div className="avatar-widget__load-track" aria-hidden="true">
          <div className="avatar-widget__load-bar" style={{ width: `${Math.max(0, Math.min(100, loadingProgress))}%` }} />
        </div>
      </div>
    </div>
  );
}
