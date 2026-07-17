import { X } from 'lucide-react';

type AvatarFullscreenProps = {
  onClose: () => void;
  loadingStage?: string;
  loadingProgress?: number;
};

export function AvatarFullscreen({ onClose, loadingStage = 'Avatar ready', loadingProgress = 100 }: AvatarFullscreenProps) {
  return (
    <div className="modal-scrim" data-testid="avatar-fullscreen" onClick={onClose}>
      <div className="avatar-fullscreen" onClick={(event) => event.stopPropagation()}>
        <button
          className="round-button"
          style={{ position: 'absolute', right: 12, top: 12 }}
          type="button"
          aria-label="Close avatar"
          onClick={onClose}
        >
          <X size={14} />
        </button>
        <div className="avatar-widget__face" style={{ height: 'calc(100% - 40px)', margin: 20 }}>
          <div className="avatar-widget__eyes" />
          <div className="avatar-widget__mouth" />
        </div>
        <div
          className="avatar-widget__load avatar-widget__load--fullscreen"
          data-testid="avatar-fullscreen-load-overlay"
          aria-label={`Avatar loading stage: ${loadingStage}`}
        >
          <span>{loadingStage}</span>
          <div className="avatar-widget__load-track" aria-hidden="true">
            <div className="avatar-widget__load-bar" style={{ width: `${Math.max(0, Math.min(100, loadingProgress))}%` }} />
          </div>
        </div>
      </div>
    </div>
  );
}
