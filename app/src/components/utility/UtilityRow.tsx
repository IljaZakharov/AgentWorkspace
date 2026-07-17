import { Moon, Palette, Settings, Trash2 } from 'lucide-react';
import type { BackgroundDescriptor } from '@/types/domain';

type UtilityRowProps = {
  background: BackgroundDescriptor;
  onBackground: () => void;
  onChrome: () => void;
  onArchive: () => void;
  onSettings: () => void;
  trashCount: number;
};

export function UtilityRow({
  background,
  onBackground,
  onChrome,
  onArchive,
  onSettings,
  trashCount,
}: UtilityRowProps) {
  return (
    <nav className="utility-row" data-testid="utility-row" aria-label="Workspace utilities">
      <button
        className="utility-round"
        type="button"
        aria-label={`Background: ${background.name}`}
        style={{ background: background.css }}
        onClick={onBackground}
      >
        <Palette size={13} />
      </button>
      <button className="utility-round" type="button" aria-label="Toggle chrome" onClick={onChrome}>
        <Moon size={14} />
      </button>
      <button className="utility-round" type="button" aria-label="Settings" onClick={onSettings}>
        <Settings size={14} />
      </button>
      <button className="utility-round" type="button" aria-label={`Trash: ${trashCount} item${trashCount === 1 ? '' : 's'}`} onClick={onArchive}>
        <Trash2 size={14} />
        <span className="utility-round__badge">{trashCount}</span>
      </button>
    </nav>
  );
}
