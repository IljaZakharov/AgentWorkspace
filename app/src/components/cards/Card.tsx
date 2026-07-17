import {
  Download,
  ExternalLink,
  FileAudio,
  FileText,
  GripHorizontal,
  Image,
  Link,
  ListChecks,
  NotebookText,
  PanelsTopLeft,
  Pencil,
  Plus,
  RefreshCw,
  SquareCode,
  Trash2,
  X,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import snarkdown from 'snarkdown';
import type { PointerEvent, SyntheticEvent } from 'react';
import { Waveform } from '@/components/common/Waveform';
import { PdfReader } from '@/components/pdf/PdfReader';
import { cardReference, cardReferenceLabel, cardTitle, normalizeLinkUrl } from '@/lib/hubMapping';
import { safeMediaSrc } from '@/lib/fileImport';
import type { Card as WorkspaceCard, CardSelectionHighlight } from '@/types/domain';

type CardProps = {
  card: WorkspaceCard;
  selected: boolean;
  onAddTodoItem: (cardId: string) => void;
  onDelete: (id: string) => void;
  highlights?: CardSelectionHighlight[];
  onDragStart: (card: WorkspaceCard, event: PointerEvent) => void;
  onRemoveTodoItem: (cardId: string, itemIndex: number) => void;
  onSelect: (id: string) => void;
  onToggleTodoItem: (cardId: string, itemIndex: number) => void;
  onUpdateMarkdown: (cardId: string, markdown: string) => void;
  onUpdateNote: (cardId: string, content: string) => void;
  onUpdateTitle: (cardId: string, title: string) => void;
  onUpdateTodoItemText: (cardId: string, itemIndex: number, text: string) => void;
  onOpenPdf: (id: string) => void;
  onClosePdf: () => void;
  onRefreshLink?: (id: string) => void;
  onUpdateLinkUrl?: (cardId: string, url: string) => void;
  onTextSelection?: (cardId: string, selection: { text: string; start: number; end: number; field: string }) => void;
  // Stacking band assigned by the canvas so the active/selected card overlaps predictably.
  zIndex?: number;
  pdfOpen?: boolean;
};

function safeHostname(url: string) {
  try { return new URL(url).hostname; } catch { return url; }
}

function sizeLabel(bytes: number) {
  return `${(bytes / 1_000_000).toFixed(1)} MB`;
}

function durationLabel(ms: number) {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (!minutes) return `${seconds}s`;
  return `${minutes}:${seconds.toString().padStart(2, '0')}`;
}

function documentBadge(filename: string) {
  const extension = filename.split('.').pop()?.trim().toUpperCase();
  if (!extension || extension === filename.toUpperCase()) return 'DOC';
  return extension.slice(0, 4);
}

function citationPage(citation: NonNullable<Extract<WorkspaceCard, { type: 'pdf' }>['citations']>[number]) {
  if ('page' in citation && typeof citation.page === 'number') return citation.page;
  if ('kind' in citation && citation.anchor.type === 'pdf-page' && typeof citation.anchor.page === 'number') {
    return citation.anchor.page;
  }
  return null;
}

function CardIcon({ type }: { type: WorkspaceCard['type'] }) {
  const props = { size: 14 };
  if (type === 'note') return <NotebookText {...props} />;
  if (type === 'markdown') return <FileText {...props} />;
  if (type === 'todo') return <ListChecks {...props} />;
  if (type === 'link') return <Link {...props} />;
  if (type === 'image') return <Image {...props} />;
  if (type === 'voice-clip') return <FileAudio {...props} />;
  if (type === 'pdf') return <PanelsTopLeft {...props} />;
  if (type === 'file') return <FileText {...props} />;
  return <SquareCode {...props} />;
}

export function Card({
  card,
  selected,
  onAddTodoItem,
  onDelete,
  highlights = [],
  onDragStart,
  onRemoveTodoItem,
  onSelect,
  onToggleTodoItem,
  onUpdateMarkdown,
  onUpdateNote,
  onUpdateTitle,
  onUpdateTodoItemText,
  onOpenPdf,
  onClosePdf,
  onRefreshLink = () => undefined,
  onUpdateLinkUrl = () => undefined,
  onTextSelection = () => undefined,
  zIndex,
  pdfOpen = false,
}: CardProps) {
  const selectCard = () => {
    onSelect(card.id);
    if (card.type === 'pdf' && card.filename.toLowerCase().endsWith('.pdf')) onOpenPdf(card.id);
  };

  const [copied, setCopied] = useState(false);
  const reference = cardReference(card.id);
  const title = cardTitle(card);
  const copyReference = () => {
    // Clipboard is best-effort: a denied/absent clipboard must never break the card.
    try {
      void navigator.clipboard?.writeText(cardReferenceLabel(card))?.then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 900);
      }).catch(() => undefined);
    } catch {
      // ignore clipboard failures
    }
  };

  return (
    <div
      className={`card${pdfOpen ? ' card--pdf-open' : ''}`}
      data-testid="card"
      data-card-type={card.type}
      data-state={selected ? 'selected' : card.state || 'idle'}
      role="button"
      tabIndex={0}
      style={{
        left: card.position.x,
        top: card.position.y,
        width: card.size.w,
        height: card.size.h,
        zIndex,
      }}
      onClick={(event) => {
        event.stopPropagation();
        selectCard();
      }}
      onPointerDownCapture={() => {
        onSelect(card.id);
      }}
      onKeyDown={(event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        event.stopPropagation();
        selectCard();
      }}
    >
      <div className="card__kicker">
        <span
          className="card__drag-handle"
          aria-label={`Move ${title}`}
          title="Drag card"
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            event.stopPropagation();
            onDragStart(card, event);
          }}
        >
          <GripHorizontal size={13} />
          <CardIcon type={card.type} />
        </span>
        <input
          className="card__title-input"
          data-testid="card-title-input"
          aria-label={`Card title ${reference}`}
          defaultValue={title}
          title="Edit card title"
          onBlur={(event) => {
            const next = event.currentTarget.value.trim();
            if (next && next !== title) onUpdateTitle(card.id, next);
          }}
          onClick={stopInteractiveEvent}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === 'Enter') event.currentTarget.blur();
          }}
          onPointerDown={stopInteractiveEvent}
        />
        <button
          className="card__reference"
          data-testid="card-reference"
          type="button"
          aria-label={`Copy reference ${reference}`}
          title={`Copy reference ${reference}`}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            copyReference();
          }}
          onPointerDown={(event) => event.stopPropagation()}
        >
          {copied ? 'Copied' : reference}
        </button>
        <button
          className="card__icon-button"
          type="button"
          title="Delete card"
          onClick={(event) => {
            event.stopPropagation();
            onDelete(card.id);
          }}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <Trash2 size={13} />
        </button>
      </div>
      {visibleHighlights(highlights).length ? (
        <div className="card__selection-presence" data-testid="selection-presence">
          {visibleHighlights(highlights).map((highlight) => (
            <span key={highlight.id} title={highlight.text || 'Shared selection'}>
              {highlight.actorName}: {highlight.text || 'selection'}
            </span>
          ))}
        </div>
      ) : null}
      {renderCardContent(card, {
        onAddTodoItem,
        onRemoveTodoItem,
        onToggleTodoItem,
        onUpdateMarkdown,
        onUpdateNote,
  onUpdateTitle,
        onUpdateTodoItemText,
        onRefreshLink,
        onUpdateLinkUrl,
        onTextSelection,
        onOpenPdf,
        onClosePdf,
        pdfOpen,
      })}
    </div>
  );
}

function activeHighlights(highlights: CardSelectionHighlight[]) {
  const now = Date.now();
  return highlights.filter((highlight) => Date.parse(highlight.expiresAt) > now);
}

// Self/system actors (`me`, the local browser fallback, etc.) must not leak into
// the visible card body as presence noise. Highlights are still published to the
// room so agents and other named participants keep their collaborative presence.
const SYSTEM_ACTORS = new Set(['me', 'browser', 'self', 'system', '']);

function visibleHighlights(highlights: CardSelectionHighlight[]) {
  return activeHighlights(highlights).filter(
    (highlight) => !SYSTEM_ACTORS.has((highlight.actorName || '').trim().toLowerCase()),
  );
}

function publishSelection(
  cardId: string,
  field: string,
  event: SyntheticEvent<HTMLElement>,
  callback: (cardId: string, selection: { text: string; start: number; end: number; field: string }) => void,
) {
  const target = event.currentTarget;
  if ('selectionStart' in target && 'selectionEnd' in target && 'value' in target) {
    const start = Number(target.selectionStart ?? 0);
    const end = Number(target.selectionEnd ?? 0);
    if (end <= start) return;
    const selectedText = String(target.value).slice(start, end).trim();
    if (!selectedText) return;
    callback(cardId, { text: selectedText, start, end, field });
    return;
  }
  const selectedText = window.getSelection()?.toString().trim() || '';
  if (!selectedText) return;
  callback(cardId, { text: selectedText, start: 0, end: selectedText.length, field });
}

function stopInteractiveEvent(event: SyntheticEvent) {
  event.stopPropagation();
}

function MarkdownCardContent({
  cardId,
  markdown,
  onTextSelection,
  onUpdateMarkdown,
}: {
  cardId: string;
  markdown: string;
  onTextSelection: (cardId: string, selection: { text: string; start: number; end: number; field: string }) => void;
  onUpdateMarkdown: (cardId: string, markdown: string) => void;
}) {
  const [mode, setMode] = useState<'preview' | 'edit'>('preview');

  return (
    <div className="card__markdown" onClick={stopInteractiveEvent} onPointerDown={stopInteractiveEvent}>
      <div className="card__markdown-toolbar">
        <span>Markdown</span>
        <button
          className="card__small-action"
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            setMode(mode === 'preview' ? 'edit' : 'preview');
          }}
        >
          {mode === 'preview' ? 'Edit' : 'Preview'}
        </button>
      </div>
      {mode === 'edit' ? (
        <textarea
          className="card__textarea card__textarea--markdown"
          defaultValue={markdown}
          key={`${cardId}-${markdown}`}
          onBlur={(event) => {
            const next = event.currentTarget.value;
            if (next !== markdown) onUpdateMarkdown(cardId, next);
          }}
          onClick={stopInteractiveEvent}
          onKeyDown={stopInteractiveEvent}
          onPointerDown={stopInteractiveEvent}
          onSelect={(event) => publishSelection(cardId, 'markdown', event, onTextSelection)}
        />
      ) : (
        <div
          className="card__markdown-preview"
          data-testid="markdown-preview"
          onMouseUp={(event) => publishSelection(cardId, 'markdown', event, onTextSelection)}
          onSelect={(event) => publishSelection(cardId, 'markdown', event, onTextSelection)}
        >
          <MarkdownPreview markdown={markdown} />
        </div>
      )}
    </div>
  );
}

function safeMarkdownHref(href: string | null | undefined) {
  if (!href) return null;
  try {
    const url = new URL(href, 'https://voice-hub.local');
    if (url.protocol === 'http:' || url.protocol === 'https:' || url.protocol === 'mailto:') return href;
  } catch {
    return null;
  }
  return null;
}

function escapeMarkdownAttribute(value: string) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

const MARKDOWN_ALLOWED_TAGS = new Set([
  'A', 'BLOCKQUOTE', 'BR', 'CODE', 'DEL', 'EM', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
  'HR', 'INPUT', 'LI', 'OL', 'P', 'PRE', 'STRONG', 'TABLE', 'TBODY', 'TD', 'TH',
  'THEAD', 'TR', 'UL',
]);
const MARKDOWN_ALLOWED_ATTRS = new Set(['aria-checked', 'checked', 'disabled', 'href', 'rel', 'target', 'title', 'type']);

function tableCells(line: string) {
  return line.trim().replace(/^\||\|$/g, '').split('|').map((cell) => cell.trim());
}

function isMarkdownTableSeparator(line: string) {
  return /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(line);
}

function renderInlineMarkdownHtml(text: string) {
  return snarkdown(text).replace(/^<p>|<\/p>$/g, '');
}

function renderMarkdownTable(lines: string[], start: number) {
  const head = tableCells(lines[start]);
  const rows: string[][] = [];
  let index = start + 2;
  while (index < lines.length && /^\s*\|/.test(lines[index])) {
    rows.push(tableCells(lines[index]));
    index += 1;
  }
  const header = head.map((cell) => `<th>${renderInlineMarkdownHtml(escapeMarkdownAttribute(cell))}</th>`).join('');
  const body = rows
    .map((row) => `<tr>${row.map((cell) => `<td>${renderInlineMarkdownHtml(escapeMarkdownAttribute(cell))}</td>`).join('')}</tr>`)
    .join('');
  return { html: `<table><thead><tr>${header}</tr></thead><tbody>${body}</tbody></table>`, next: index };
}

function preprocessTaskList(line: string) {
  return line.replace(/^(\s*)[-*]\s+\[([ xX])\]\s+/, (_match, indent: string, checked: string) => {
    const isChecked = checked.toLowerCase() === 'x';
    return `${indent}- <input type="checkbox"${isChecked ? ' checked' : ''} disabled /> `;
  });
}

function renderMarkdownHtml(markdown: string) {
  const lines = markdown.split(/\r?\n/);
  const parts: string[] = [];
  let index = 0;
  let pending: string[] = [];
  const flushPending = () => {
    if (!pending.length) return;
    parts.push(snarkdown(pending.map(preprocessTaskList).join('\n')));
    pending = [];
  };
  const listKind = (line: string) => {
    if (/^\s*[-*]\s+/.test(line)) return 'ul';
    if (/^\s*\d+\.\s+/.test(line)) return 'ol';
    return '';
  };
  while (index < lines.length) {
    if (index + 1 < lines.length && /^\s*\|/.test(lines[index]) && isMarkdownTableSeparator(lines[index + 1])) {
      flushPending();
      const table = renderMarkdownTable(lines, index);
      parts.push(table.html);
      index = table.next;
      continue;
    }
    const currentKind = listKind(lines[index]);
    const previousKind = pending.length ? listKind(pending[pending.length - 1]) : '';
    if (currentKind && previousKind && currentKind !== previousKind) flushPending();
    pending.push(lines[index]);
    index += 1;
  }
  flushPending();
  return parts.join('\n');
}

function sanitizeMarkdownHtml(html: string) {
  if (typeof document === 'undefined') return '';
  const template = document.createElement('template');
  template.innerHTML = html;
  const nodes = Array.from(template.content.querySelectorAll('*'));
  for (const element of nodes) {
    if (!MARKDOWN_ALLOWED_TAGS.has(element.tagName)) {
      element.replaceWith(document.createTextNode(element.textContent || ''));
      continue;
    }
    for (const attr of Array.from(element.attributes)) {
      if (!MARKDOWN_ALLOWED_ATTRS.has(attr.name)) element.removeAttribute(attr.name);
    }
    if (element.tagName === 'A') {
      const href = safeMarkdownHref(element.getAttribute('href'));
      if (!href) {
        element.replaceWith(document.createTextNode(element.textContent || ''));
      } else {
        element.setAttribute('href', href);
        element.setAttribute('target', '_blank');
        element.setAttribute('rel', 'noreferrer');
      }
    }
    if (element.tagName === 'INPUT') {
      if (element.getAttribute('type') !== 'checkbox') {
        element.replaceWith(document.createTextNode(element.textContent || ''));
      } else {
        element.setAttribute('disabled', '');
      }
    }
  }
  return template.innerHTML;
}

function MarkdownPreview({ markdown }: { markdown: string }) {
  const html = useMemo(() => {
    if (!markdown.trim()) return '';
    return sanitizeMarkdownHtml(renderMarkdownHtml(markdown));
  }, [markdown]);
  if (!html) return <p className="card__muted">Empty markdown note</p>;
  return <div dangerouslySetInnerHTML={{ __html: html }} />;
}

// The seeded placeholder a brand-new link card carries until the user enters a
// real URL. Detected so a fresh card opens directly in an editable pending state
// instead of becoming a silent permanent `example.com` trap.
const PLACEHOLDER_LINK_URLS = new Set(['https://example.com', 'https://example.com/']);

function LinkCardContent({
  card,
  onRefreshLink,
  onUpdateLinkUrl,
}: {
  card: Extract<WorkspaceCard, { type: 'link' }>;
  onRefreshLink: (cardId: string) => void;
  onUpdateLinkUrl: (cardId: string, url: string) => void;
}) {
  const isPlaceholder = PLACEHOLDER_LINK_URLS.has(card.url);
  const [editing, setEditing] = useState(isPlaceholder);
  const [value, setValue] = useState(isPlaceholder ? '' : card.url);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const host = card.domain || safeHostname(card.url);

  const openEditor = () => {
    setValue(isPlaceholder ? '' : card.url);
    setErrorMessage(null);
    setEditing(true);
  };

  const closeEditor = () => {
    setEditing(false);
    setErrorMessage(null);
    setValue(isPlaceholder ? '' : card.url);
  };

  const submit = () => {
    const normalized = normalizeLinkUrl(value);
    if (!normalized) {
      // Invalid / unsafe scheme: keep the editor open with inline feedback and
      // never call through to persist.
      setErrorMessage('Enter a valid http:// or https:// link');
      return;
    }
    setErrorMessage(null);
    setEditing(false);
    onUpdateLinkUrl(card.id, normalized);
  };

  if (editing) {
    return (
      <div className="link-edit" onClick={stopInteractiveEvent} onPointerDown={stopInteractiveEvent}>
        <label className="link-edit__label" htmlFor={`link-url-${card.id}`}>
          Link URL
        </label>
        <input
          id={`link-url-${card.id}`}
          className="link-edit__input"
          data-testid="link-url-input"
          type="url"
          inputMode="url"
          autoComplete="off"
          spellCheck={false}
          placeholder="https://example.com/article"
          aria-label="Link URL"
          aria-invalid={errorMessage ? true : undefined}
          value={value}
          onChange={(event) => {
            setValue(event.target.value);
            if (errorMessage) setErrorMessage(null);
          }}
          onClick={stopInteractiveEvent}
          onPointerDown={stopInteractiveEvent}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === 'Enter') {
              event.preventDefault();
              submit();
            }
            if (event.key === 'Escape' && !isPlaceholder) {
              event.preventDefault();
              closeEditor();
            }
          }}
        />
        {errorMessage ? (
          <span className="link-edit__error" data-testid="link-url-error" role="alert">
            {errorMessage}
          </span>
        ) : null}
        <div className="link-edit__actions">
          <button
            className="card__small-action"
            data-testid="link-url-save"
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              submit();
            }}
            onPointerDown={stopInteractiveEvent}
          >
            Save link
          </button>
          {!isPlaceholder ? (
            <button
              className="card__small-action"
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                closeEditor();
              }}
              onPointerDown={stopInteractiveEvent}
            >
              Cancel
            </button>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <>
      <a
        className="link-preview link-preview--rich"
        href={card.url}
        rel="noreferrer"
        target="_blank"
        onClick={stopInteractiveEvent}
        onPointerDown={stopInteractiveEvent}
      >
        {card.image ? <img className="link-preview__image" src={card.image} alt="" /> : null}
        <span className="link-preview__meta">
          {card.favicon ? <img className="link-preview__favicon" src={card.favicon} alt="" /> : <Link size={14} />}
          <span>{card.siteName || host}</span>
          {card.resolvedBy === 'server' ? <span className="mini-pill">server metadata</span> : null}
        </span>
        <span className="card__title">{card.title || card.url}</span>
        {card.description ? <span className="card__body">{card.description}</span> : null}
        <span className="link-preview__open">Open link</span>
      </a>
      <div className="link-preview__actions">
        <button
          className="link-preview__refresh"
          data-testid="link-url-edit"
          type="button"
          title="Edit link URL"
          onClick={(event) => {
            event.stopPropagation();
            openEditor();
          }}
          onPointerDown={stopInteractiveEvent}
        >
          <Pencil size={13} />
          Edit URL
        </button>
        <button
          className="link-preview__refresh"
          type="button"
          title="Refresh link metadata"
          onClick={(event) => {
            event.stopPropagation();
            onRefreshLink(card.id);
          }}
          onPointerDown={stopInteractiveEvent}
        >
          <RefreshCw size={13} />
          Refresh metadata
        </button>
      </div>
    </>
  );
}

function renderCardContent(
  card: WorkspaceCard,
  actions: {
    onAddTodoItem: (cardId: string) => void;
    onRemoveTodoItem: (cardId: string, itemIndex: number) => void;
    onToggleTodoItem: (cardId: string, itemIndex: number) => void;
    onUpdateMarkdown: (cardId: string, markdown: string) => void;
    onUpdateNote: (cardId: string, content: string) => void;
    onUpdateTitle: (cardId: string, title: string) => void;
    onUpdateTodoItemText: (cardId: string, itemIndex: number, text: string) => void;
    onRefreshLink: (cardId: string) => void;
    onUpdateLinkUrl: (cardId: string, url: string) => void;
    onTextSelection: (cardId: string, selection: { text: string; start: number; end: number; field: string }) => void;
    onOpenPdf: (cardId: string) => void;
    onClosePdf: () => void;
    pdfOpen: boolean;
  },
) {
  if (card.type === 'note') {
    return (
      <textarea
        className="card__textarea card__textarea--note"
        defaultValue={card.content}
        key={`${card.id}-${card.content}`}
        placeholder="Write a note…"
        onBlur={(event) => {
          const next = event.currentTarget.value;
          if (next !== card.content) actions.onUpdateNote(card.id, next);
        }}
        onClick={stopInteractiveEvent}
        onKeyDown={stopInteractiveEvent}
        onPointerDown={stopInteractiveEvent}
        onSelect={(event) => publishSelection(card.id, 'content', event, actions.onTextSelection)}
      />
    );
  }

  if (card.type === 'markdown') {
    return (
      <MarkdownCardContent
        cardId={card.id}
        markdown={card.markdown}
        onTextSelection={actions.onTextSelection}
        onUpdateMarkdown={actions.onUpdateMarkdown}
      />
    );
  }

  if (card.type === 'todo') {
    return (
      <div className="todo-list">
        {card.items.map((item, index) => (
          <div
            className="todo-item"
            key={`${item.text}-${index}`}
          >
            <button
              className="todo-check"
              data-done={String(item.done)}
              type="button"
              onClick={(event) => {
                event.stopPropagation();
                actions.onToggleTodoItem(card.id, index);
              }}
              onPointerDown={(event) => event.stopPropagation()}
            >
              {item.done ? '✓' : ''}
            </button>
            <input
              className="todo-input"
              defaultValue={item.text}
              key={`${card.id}-${index}-${item.text}`}
              onBlur={(event) => {
                const next = event.currentTarget.value.trim();
                if (next && next !== item.text) actions.onUpdateTodoItemText(card.id, index, next);
              }}
              onClick={stopInteractiveEvent}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === 'Enter') event.currentTarget.blur();
              }}
              onPointerDown={stopInteractiveEvent}
            />
            <button
              className="todo-remove"
              type="button"
              title="Remove task"
              onClick={(event) => {
                event.stopPropagation();
                actions.onRemoveTodoItem(card.id, index);
              }}
              onPointerDown={(event) => event.stopPropagation()}
            >
              <X size={12} />
            </button>
          </div>
        ))}
        <button
          className="todo-add"
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            actions.onAddTodoItem(card.id);
          }}
          onPointerDown={(event) => event.stopPropagation()}
        >
          <Plus size={13} />
          Add task
        </button>
      </div>
    );
  }

  if (card.type === 'link') {
    return (
      <LinkCardContent
        card={card}
        onRefreshLink={actions.onRefreshLink}
        onUpdateLinkUrl={actions.onUpdateLinkUrl}
      />
    );
  }

  if (card.type === 'image') {
    const label = card.filename || card.alt || 'Image';
    // Only render a src/href we trust; an unsafe scheme falls back to the safe
    // placeholder rather than injecting unsafe content.
    const src = safeMediaSrc(card.src);
    return (
      <div className="image-card" onClick={stopInteractiveEvent} onPointerDown={stopInteractiveEvent}>
        {src ? (
          <a className="image-card__link" href={src} target="_blank" rel="noreferrer">
            <img className="image-card__img" src={src} alt={card.alt || label} />
          </a>
        ) : (
          <div className="image-card__preview">{card.alt || 'Image file is not attached yet.'}</div>
        )}
        <div className="image-card__meta">
          <span className="card__title">{label}</span>
          <span className="card__muted">
            {card.contentType || 'image'}{card.sizeBytes ? ` · ${sizeLabel(card.sizeBytes)}` : ''}{card.storage === 'r2' ? ' · R2' : ''}
          </span>
        </div>
      </div>
    );
  }

  if (card.type === 'voice-clip') {
    const label = card.filename || 'Voice clip';
    return (
      <div className="voice-card" onClick={stopInteractiveEvent} onPointerDown={stopInteractiveEvent}>
        <div className="voice-card__header">
          <Waveform active={false} />
          <div>
            <div className="card__title">{label}</div>
            <div className="card__muted">
              {durationLabel(card.durationMs)} audio{card.storage === 'r2' ? ' · R2' : ''}
              {card.contentType ? ` · ${card.contentType}` : ''}
            </div>
          </div>
        </div>
        {card.src ? (
          <audio className="voice-card__player" controls preload="metadata" src={card.src}>
            <track kind="captions" />
          </audio>
        ) : (
          <div className="card__muted">Audio file is not attached yet.</div>
        )}
        {card.transcript ? (
          <blockquote className="voice-card__transcript">{card.transcript}</blockquote>
        ) : (
          <div className="card__muted">Transcript pending</div>
        )}
      </div>
    );
  }

  if (card.type === 'pdf') {
    const isPdf = card.filename.toLowerCase().endsWith('.pdf');
    if (actions.pdfOpen) {
      return <PdfReader card={card} onClose={actions.onClosePdf} />;
    }
    return (
      <div className="pdf-card" onClick={stopInteractiveEvent} onPointerDown={stopInteractiveEvent}>
        <div className="pdf-thumb">{documentBadge(card.filename)}</div>
        <div className="pdf-card__meta">
          <div className="card__title">{card.filename}</div>
          <div className="card__muted">
            {isPdf ? `${card.pages} page${card.pages === 1 ? '' : 's'} · ` : 'Document · '}
            {sizeLabel(card.sizeBytes)}{card.storage === 'r2' ? ' · R2' : ''}
          </div>
          {card.citations?.length ? (
            <div className="pill-row">
              <span className="mini-pill mini-pill--indigo">
                cited p.{card.citations.map(citationPage).filter(Boolean).join(', ') || card.citations.length}
              </span>
            </div>
          ) : null}
        </div>
        {isPdf ? (
          <button
            className="card__small-action pdf-card__open"
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              actions.onOpenPdf(card.id);
            }}
            onPointerDown={stopInteractiveEvent}
          >
            Open
          </button>
        ) : null}
      </div>
    );
  }

  if (card.type === 'widget') {
    return (
      <>
        <div className="card__title">{card.widgetName}</div>
        <div className="card__muted">
          Built by {card.builtBy} · v{card.version}
        </div>
      </>
    );
  }

  if (card.type === 'file') {
    return (
      <div
        className="file-card"
        data-testid="file-card"
        onClick={stopInteractiveEvent}
        onPointerDown={stopInteractiveEvent}
      >
        <div className="file-card__header">
          <FileText size={16} />
          <div className="file-card__meta" style={{ minWidth: 0 }}>
            <span className="card__title">{card.filename}</span>
            <span className="card__muted">
              {card.contentType || 'file'}
              {card.sizeBytes && card.sizeBytes > 0 ? ` · ${sizeLabel(card.sizeBytes)}` : ''}
              {card.storage === 'r2' ? ' · R2' : ''}
            </span>
          </div>
        </div>
        {card.contentUrl ? (
          <div className="document-actions">
            <a className="document-action" href={card.contentUrl} target="_blank" rel="noreferrer">
              <ExternalLink size={13} /> Open
            </a>
            <a className="document-action" href={card.contentUrl} download={card.filename}>
              <Download size={13} /> Download
            </a>
          </div>
        ) : (
          <div className="card__muted">File is not attached yet.</div>
        )}
      </div>
    );
  }

  return null;
}
