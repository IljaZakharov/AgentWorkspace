import { RotateCcw, Trash2, X } from 'lucide-react';
import { cardTitle } from '@/lib/hubMapping';
import type { Card } from '@/types/domain';

type ArchivePanelProps = {
  onClose: () => void;
  onEmptyTrash: () => void;
  onPermanentDelete: (cardId: string) => void;
  onRestore: (cardId: string) => void;
  trashedCards: Card[];
};

export function ArchivePanel({
  onClose,
  onEmptyTrash,
  onPermanentDelete,
  onRestore,
  trashedCards,
}: ArchivePanelProps) {
  return (
    <section className="panel archive-panel" data-testid="archive-panel" aria-label="Trash">
      <div className="panel-stack">
        <div className="switch-row">
          <h2>Trash</h2>
          <button className="round-button" type="button" aria-label="Close trash" onClick={onClose}>
            <X size={14} />
          </button>
        </div>
        <div className="archive-panel__summary" data-testid="trash-summary">
          {trashedCards.length ? `${trashedCards.length} item${trashedCards.length === 1 ? '' : 's'} in trash` : 'Trash is empty'}
        </div>
        {trashedCards.length ? (
          <>
            <div className="archive-panel__list" data-testid="trash-list">
              {trashedCards.map((card) => (
                <div className="switch-row" data-testid="trash-item" key={card.id}>
                  <span className="card__body">{cardTitle(card)}</span>
                  <span className="pill-row">
                    <button className="text-button" type="button" onClick={() => onRestore(card.id)}>
                      <RotateCcw size={13} />
                      Restore
                    </button>
                    <button className="text-button text-button--danger" type="button" onClick={() => onPermanentDelete(card.id)}>
                      <Trash2 size={13} />
                      Delete now
                    </button>
                  </span>
                </div>
              ))}
            </div>
            <button
              className="button button--danger"
              data-testid="empty-trash"
              type="button"
              onClick={() => {
                if (window.confirm(`Permanently delete ${trashedCards.length} item${trashedCards.length === 1 ? '' : 's'} from trash?`)) {
                  onEmptyTrash();
                }
              }}
            >
              Empty trash
            </button>
          </>
        ) : (
          <p className="archive-panel__empty" data-testid="trash-empty">Deleted cards will appear here before permanent deletion.</p>
        )}
      </div>
    </section>
  );
}
