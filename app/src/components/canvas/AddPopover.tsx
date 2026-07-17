import {
  FileText,
  Image,
  Link,
  ListChecks,
  NotebookText,
  PanelsTopLeft,
  SquareCode,
  type LucideIcon,
} from 'lucide-react';
import type { CardType, Point } from '@/types/domain';

type AddPopoverProps = {
  anchor: Point | null;
  onClose: () => void;
  onSelect: (type: CardType) => void;
};

const ACTIVE_ITEMS: Array<{ type: CardType; label: string; icon: LucideIcon }> = [
  { type: 'note', label: 'Note', icon: NotebookText },
  { type: 'markdown', label: 'Markdown', icon: FileText },
  { type: 'todo', label: 'Todo', icon: ListChecks },
  { type: 'link', label: 'Link preview', icon: Link },
  { type: 'image', label: 'Image', icon: Image },
  { type: 'pdf', label: 'PDF / document', icon: PanelsTopLeft },
];

const FUTURE_ITEMS: Array<{ key: string; label: string; icon: LucideIcon }> = [
  { key: 'media-file', label: 'Media file', icon: FileText },
  { key: 'agent-widget', label: 'Ask agent for widget', icon: SquareCode },
];

export function AddPopover({ anchor, onClose, onSelect }: AddPopoverProps) {
  if (!anchor) return null;

  return (
    <div
      className="panel popover"
      data-testid="add-popover"
      style={{ left: anchor.x, top: anchor.y }}
      role="menu"
      onClick={(event) => event.stopPropagation()}
    >
      <div className="popover-list">
        {ACTIVE_ITEMS.map(({ type, label, icon: Icon }) => (
          <button
            className="popover-item"
            key={type}
            type="button"
            role="menuitem"
            onClick={() => {
              onSelect(type);
              onClose();
            }}
          >
            <Icon size={15} />
            {label}
          </button>
        ))}
        {FUTURE_ITEMS.map(({ key, label, icon: Icon }) => (
          <button
            aria-disabled="true"
            className="popover-item popover-item--future"
            disabled
            key={key}
            type="button"
            role="menuitem"
            title="Coming later"
            onClick={(event) => event.stopPropagation()}
          >
            <Icon size={15} />
            <span className="popover-item__label">{label}</span>
            <span className="popover-item__soon">Coming later</span>
          </button>
        ))}
      </div>
    </div>
  );
}
