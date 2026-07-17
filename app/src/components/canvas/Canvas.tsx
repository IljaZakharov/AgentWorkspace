import { useEffect, useRef, useState, type DragEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { AddPopover } from '@/components/canvas/AddPopover';
import { DotGrid } from '@/components/canvas/DotGrid';
import { Card } from '@/components/cards/Card';
import { AvatarWidget } from '@/components/avatar/AvatarWidget';
import { checkImportFile } from '@/lib/fileImport';
import type { Card as WorkspaceCard, CardSelectionHighlight, CardType, Point, Size } from '@/types/domain';

// Resizable cards must never shrink below a usable footprint (header + content).
const MIN_CARD_SIZE: Size = { w: 140, h: 90 };
const OPEN_PDF_SIZE: Size = { w: 620, h: 540 };

// File pickers opened from the add-menu. The Image entry constrains the picker to
// images; the document entry accepts the broader document/media set.
const IMAGE_ACCEPT = 'image/*';
const DOCUMENT_ACCEPT =
  '.pdf,.doc,.docx,.txt,.md,.rtf,image/*,audio/*,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain,text/markdown';

type CanvasProps = {
  cards: WorkspaceCard[];
  selectionHighlights?: Record<string, CardSelectionHighlight[]>;
  activeAvatarAgentId: string | null;
  onAddCard: (type: CardType, point: Point) => void;
  onAttachDocument: (file: File, point: Point) => void | Promise<void>;
  onAttachLink: (url: string, point: Point) => void;
  onAttachText: (text: string, point: Point) => void;
  onDeleteCard: (cardId: string) => void;
  onMoveCard: (cardId: string, point: Point) => void;
  onResizeCard: (cardId: string, size: Size) => void;
  onUpdateMarkdownCard: (cardId: string, markdown: string) => void;
  onUpdateNoteCard: (cardId: string, content: string) => void;
  onUpdateCardTitle: (cardId: string, title: string) => void;
  onUpdateTodoItemText: (cardId: string, itemIndex: number, text: string) => void;
  onAddTodoItem: (cardId: string) => void;
  onRemoveTodoItem: (cardId: string, itemIndex: number) => void;
  onToggleTodoItem: (cardId: string, itemIndex: number) => void;
  openPdfId?: string | null;
  onOpenPdf: (id: string) => void;
  onClosePdf: () => void;
  onRefreshLink: (id: string) => void;
  onUpdateLinkUrl: (cardId: string, url: string) => void;
  onTextSelection?: (cardId: string, selection: { text: string; start: number; end: number; field: string }) => void;
};

export function Canvas({
  cards,
  selectionHighlights = {},
  activeAvatarAgentId,
  onAddCard,
  onAttachDocument,
  onAttachLink,
  onAttachText,
  onDeleteCard,
  onMoveCard,
  onResizeCard,
  onUpdateMarkdownCard,
  onUpdateNoteCard,
  onUpdateCardTitle,
  onUpdateTodoItemText,
  onAddTodoItem,
  onRemoveTodoItem,
  onToggleTodoItem,
  openPdfId = null,
  onOpenPdf,
  onClosePdf,
  onRefreshLink,
  onUpdateLinkUrl,
  onTextSelection = () => {},
}: CanvasProps) {
  const [anchor, setAnchor] = useState<Point | null>(null);
  const [longPressCue, setLongPressCue] = useState<Point | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>('c1');
  const [dropActive, setDropActive] = useState(false);
  const [drag, setDrag] = useState<{
    cardId: string;
    offset: Point;
    position: Point;
    moved: boolean;
  } | null>(null);
  const [resize, setResize] = useState<{
    cardId: string;
    origin: Point;
    startSize: Size;
    size: Size;
    resized: boolean;
  } | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [canvasSize, setCanvasSize] = useState<Size | null>(null);
  const canvasRef = useRef<HTMLElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const documentPointRef = useRef<Point>({ x: 120, y: 120 });
  // Whether the active picker was opened from the Image add-menu entry; used to
  // reject a non-image selection with a targeted message.
  const pickerImagesOnlyRef = useRef(false);
  const importErrorTimerRef = useRef<number | null>(null);

  const showImportError = (message: string) => {
    setImportError(message);
    if (importErrorTimerRef.current) window.clearTimeout(importErrorTimerRef.current);
    importErrorTimerRef.current = window.setTimeout(() => setImportError(null), 6000);
  };

  useEffect(
    () => () => {
      if (importErrorTimerRef.current) window.clearTimeout(importErrorTimerRef.current);
    },
    [],
  );

  useEffect(() => {
    const element = canvasRef.current;
    if (!element) return undefined;

    const updateCanvasSize = () => {
      const rect = element.getBoundingClientRect();
      setCanvasSize((current) => {
        const next = { w: rect.width, h: rect.height };
        if (current?.w === next.w && current.h === next.h) return current;
        return next;
      });
    };

    updateCanvasSize();
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateCanvasSize) : null;
    observer?.observe(element);
    window.addEventListener('resize', updateCanvasSize);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', updateCanvasSize);
    };
  }, []);

  // Validate before any upload so an oversized/unsupported file shows a clear
  // message instead of a broken card, and surface storage/backend failures to the
  // user rather than only the console.
  const importFile = (file: File, point: Point, imagesOnly = false) => {
    const check = checkImportFile(file, { imagesOnly });
    if (!check.ok) {
      showImportError(check.reason);
      return;
    }
    Promise.resolve(onAttachDocument(file, point)).catch(() => {
      showImportError(
        `Couldn't import “${file.name || 'file'}”. File storage may be unavailable in this room.`,
      );
    });
  };
  // F03: the creation menu must require a deliberate gesture (long press or
  // right-click), never a plain click on empty canvas.
  const longPressRef = useRef<{ timer: number; cleanup: () => void } | null>(null);

  const cancelLongPress = () => {
    const pending = longPressRef.current;
    if (pending) {
      window.clearTimeout(pending.timer);
      pending.cleanup();
      longPressRef.current = null;
    }
    setLongPressCue(null);
  };

  const startLongPress = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget) return;
    if (anchor) {
      setAnchor(null);
      cancelLongPress();
      return;
    }
    // Right-click is handled by the contextmenu trigger; ignore non-primary.
    if (event.pointerType === 'mouse' && event.button !== 0) return;
    const start = { x: event.clientX, y: event.clientY };
    cancelLongPress();
    setLongPressCue(start);
    const onMove = (move: PointerEvent) => {
      if (Math.hypot(move.clientX - start.x, move.clientY - start.y) > 10) cancelLongPress();
    };
    const onEnd = () => cancelLongPress();
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onEnd);
    window.addEventListener('pointercancel', onEnd);
    window.addEventListener('pointerleave', onEnd);
    window.addEventListener('blur', onEnd);
    const cleanup = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onEnd);
      window.removeEventListener('pointercancel', onEnd);
      window.removeEventListener('pointerleave', onEnd);
      window.removeEventListener('blur', onEnd);
    };
    const timer = window.setTimeout(() => {
      setAnchor(start);
      cancelLongPress();
    }, 550);
    longPressRef.current = { timer, cleanup };
  };

  useEffect(() => cancelLongPress, []);

  useEffect(() => {
    if (!anchor) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (target?.closest('[data-testid="add-popover"]')) return;
      setAnchor(null);
    };
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => window.removeEventListener('pointerdown', onPointerDown, true);
  }, [anchor]);

  useEffect(() => {
    if (!drag) return undefined;
    const onPointerMove = (event: PointerEvent) => {
      const rect = canvasRef.current?.getBoundingClientRect();
      const left = rect?.left || 0;
      const top = rect?.top || 0;
      setDrag((current) => current && {
        ...current,
        moved: true,
        position: {
          x: Math.max(8, event.clientX - left - current.offset.x),
          y: Math.max(8, event.clientY - top - current.offset.y),
        },
      });
    };
    // End the drag on pointerup, but also on pointercancel/blur. An interrupted
    // pointer stream (touch cancel, browser gesture takeover while dragging over
    // another card) must never leave a card glued to the cursor and freeze input.
    const endDrag = () => {
      if (drag.moved) onMoveCard(drag.cardId, drag.position);
      setDrag(null);
    };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', endDrag);
    window.addEventListener('pointercancel', endDrag);
    window.addEventListener('blur', endDrag);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', endDrag);
      window.removeEventListener('pointercancel', endDrag);
      window.removeEventListener('blur', endDrag);
    };
  }, [drag, onMoveCard]);

  useEffect(() => {
    if (!resize) return undefined;
    const onPointerMove = (event: PointerEvent) => {
      setResize((current) => {
        if (!current) return current;
        return {
          ...current,
          resized: true,
          size: {
            w: Math.max(MIN_CARD_SIZE.w, current.startSize.w + event.clientX - current.origin.x),
            h: Math.max(MIN_CARD_SIZE.h, current.startSize.h + event.clientY - current.origin.y),
          },
        };
      });
    };
    // Mirror the drag teardown: a cancelled/blurred resize must release cleanly.
    const endResize = () => {
      if (resize.resized) onResizeCard(resize.cardId, resize.size);
      setResize(null);
    };
    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', endResize);
    window.addEventListener('pointercancel', endResize);
    window.addEventListener('blur', endResize);
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', endResize);
      window.removeEventListener('pointercancel', endResize);
      window.removeEventListener('blur', endResize);
    };
  }, [onResizeCard, resize]);

  const openPdfMaxSize: Size = canvasSize
    ? {
        w: Math.max(MIN_CARD_SIZE.w, canvasSize.w - 48),
        h: Math.max(MIN_CARD_SIZE.h, canvasSize.h - 64),
      }
    : OPEN_PDF_SIZE;

  const cardsForDisplay = cards.map((card) => {
    if (drag?.cardId === card.id) return { ...card, position: drag.position, state: 'dragging' as const };
    if (resize?.cardId === card.id) return { ...card, size: resize.size, state: 'selected' as const };
    if (openPdfId === card.id && card.type === 'pdf') {
      return {
        ...card,
        size: {
          w: Math.min(Math.max(card.size.w, OPEN_PDF_SIZE.w), openPdfMaxSize.w),
          h: Math.min(Math.max(card.size.h, OPEN_PDF_SIZE.h), openPdfMaxSize.h),
        },
        state: 'selected' as const,
      };
    }
    return card;
  });

  // The card currently being dragged or resized is "active" and must stack above
  // everything; the selected card sits above idle cards so it stays editable when
  // overlapped. Idle cards keep the CSS default band. The resize handle rides one
  // step above its own card so it never hides behind a neighbour.
  const activeCardId = drag?.cardId ?? resize?.cardId ?? null;
  const cardStackBand = (cardId: string) => {
    if (activeCardId === cardId) return 40;
    if (selectedId === cardId) return 20;
    return 10;
  };

  const eventPoint = (event: { clientX: number; clientY: number }): Point => {
    const rect = canvasRef.current?.getBoundingClientRect();
    return {
      x: Math.max(8, event.clientX - (rect?.left || 0)),
      y: Math.max(8, event.clientY - (rect?.top || 0)),
    };
  };

  const droppedText = (event: DragEvent<HTMLElement>) =>
    event.dataTransfer.getData('text/uri-list') || event.dataTransfer.getData('text/plain');

  const droppedUrl = (raw: string) => {
    const first = raw.split(/\r?\n/).map((line) => line.trim()).find((line) => line && !line.startsWith('#'));
    if (!first) return '';
    try {
      const url = new URL(first);
      return ['http:', 'https:'].includes(url.protocol) ? url.href : '';
    } catch {
      return '';
    }
  };

  const handleDrop = (event: DragEvent<HTMLElement>) => {
    const files = Array.from(event.dataTransfer.files || []);
    const rawText = files.length ? '' : droppedText(event);
    const url = droppedUrl(rawText);
    const text = rawText.trim();
    if (!files.length && !url && !text) return;
    event.preventDefault();
    event.stopPropagation();
    cancelLongPress();
    setDropActive(false);
    setImportError(null);
    const point = eventPoint(event);
    if (url) {
      onAttachLink(url, point);
      return;
    }
    if (text) {
      onAttachText(text, point);
      return;
    }
    files.forEach((file, index) => {
      importFile(file, { x: point.x + index * 28, y: point.y + index * 28 });
    });
  };

  const isSupportedDrop = (event: DragEvent<HTMLElement>) =>
    event.dataTransfer.types.includes('Files') ||
    event.dataTransfer.types.includes('text/uri-list') ||
    event.dataTransfer.types.includes('text/plain');

  return (
    <main
      className="canvas"
      data-drop-active={dropActive ? 'true' : 'false'}
      data-testid="canvas"
      ref={canvasRef}
      onDragEnter={(event) => {
        if (!isSupportedDrop(event)) return;
        event.preventDefault();
        setDropActive(true);
      }}
      onDragOver={(event) => {
        if (!isSupportedDrop(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = 'copy';
        setDropActive(true);
      }}
      onDragLeave={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setDropActive(false);
      }}
      onDrop={handleDrop}
      onPointerDown={startLongPress}
      onContextMenu={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        cancelLongPress();
        setAnchor({ x: event.clientX, y: event.clientY });
      }}
    >
      <DotGrid />
      {dropActive ? <div className="canvas__drop-hint">Drop files, links, or text to create cards here</div> : null}
      {importError ? (
        <div className="canvas__import-error" data-testid="canvas-import-error" role="alert">
          <span>{importError}</span>
          <button
            type="button"
            className="canvas__import-error-dismiss"
            aria-label="Dismiss import error"
            onClick={() => setImportError(null)}
          >
            ✕
          </button>
        </div>
      ) : null}
      {longPressCue ? (
        <div
          className="canvas__long-press-cue"
          data-testid="long-press-cue"
          style={{ left: longPressCue.x, top: longPressCue.y }}
          aria-hidden="true"
        >
          <span />
        </div>
      ) : null}
      {cardsForDisplay.map((card) => (
        <div className="canvas__card-frame" key={card.id}>
        <Card
          card={card}
          selected={selectedId === card.id}
          zIndex={cardStackBand(card.id)}
          highlights={selectionHighlights[card.id] || []}
          onAddTodoItem={onAddTodoItem}
          onDelete={onDeleteCard}
          onDragStart={(dragCard, event) => {
            const rect = canvasRef.current?.getBoundingClientRect();
            const left = rect?.left || 0;
            const top = rect?.top || 0;
            setAnchor(null);
            setSelectedId(dragCard.id);
            setDrag({
              cardId: dragCard.id,
              offset: {
                x: event.clientX - left - dragCard.position.x,
                y: event.clientY - top - dragCard.position.y,
              },
              position: dragCard.position,
              moved: false,
            });
          }}
          onRemoveTodoItem={onRemoveTodoItem}
          onSelect={setSelectedId}
          onToggleTodoItem={onToggleTodoItem}
          pdfOpen={openPdfId === card.id && card.type === 'pdf'}
          onUpdateMarkdown={onUpdateMarkdownCard}
          onUpdateNote={onUpdateNoteCard}
          onUpdateTitle={onUpdateCardTitle}
          onUpdateTodoItemText={onUpdateTodoItemText}
          onOpenPdf={onOpenPdf}
          onClosePdf={onClosePdf}
          onRefreshLink={onRefreshLink}
          onUpdateLinkUrl={onUpdateLinkUrl}
          onTextSelection={onTextSelection}
        />
        <button
          aria-label={`Resize ${card.id}`}
          className="card__resize-handle"
          data-testid="card-resize-handle"
          type="button"
          style={{
            left: card.position.x + card.size.w - 18,
            top: card.position.y + card.size.h - 18,
            zIndex: cardStackBand(card.id) + 1,
          }}
          onClick={(event) => event.stopPropagation()}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            event.stopPropagation();
            setAnchor(null);
            setSelectedId(card.id);
            setResize({
              cardId: card.id,
              origin: { x: event.clientX, y: event.clientY },
              startSize: card.size,
              size: card.size,
              resized: false,
            });
          }}
        />
        </div>
      ))}
      {activeAvatarAgentId ? <AvatarWidget agentId={activeAvatarAgentId} speaking /> : null}
      <input
        ref={fileInputRef}
        type="file"
        accept={DOCUMENT_ACCEPT}
        className="sr-only"
        tabIndex={-1}
        onChange={(event) => {
          const file = event.currentTarget.files?.[0];
          const imagesOnly = pickerImagesOnlyRef.current;
          event.currentTarget.value = '';
          pickerImagesOnlyRef.current = false;
          setImportError(null);
          if (file) importFile(file, documentPointRef.current, imagesOnly);
        }}
      />
      <AddPopover
        anchor={anchor}
        onClose={() => setAnchor(null)}
        onSelect={(type) => {
          const point = anchor || { x: 120, y: 120 };
          if (type === 'pdf' || type === 'image') {
            documentPointRef.current = point;
            pickerImagesOnlyRef.current = type === 'image';
            const input = fileInputRef.current;
            if (input) {
              input.accept = type === 'image' ? IMAGE_ACCEPT : DOCUMENT_ACCEPT;
              input.click();
            }
          } else {
            onAddCard(type, point);
          }
          setAnchor(null);
        }}
      />
    </main>
  );
}
