import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { Card } from '@/components/cards/Card';
import type { Card as WorkspaceCard } from '@/types/domain';

const baseGeometry = {
  position: { x: 0, y: 0 },
  size: { w: 320, h: 180 },
};

const noopHandlers = {
  onAddTodoItem: () => undefined,
  onDelete: () => undefined,
  onDragStart: () => undefined,
  onRemoveTodoItem: () => undefined,
  onSelect: () => undefined,
  onToggleTodoItem: () => undefined,
  onUpdateMarkdown: () => undefined,
  onUpdateNote: () => undefined,
  onUpdateTitle: () => undefined,
  onUpdateTodoItemText: () => undefined,
  onOpenPdf: () => undefined,
  onClosePdf: () => undefined,
};

function renderCard(card: WorkspaceCard) {
  return render(<Card card={card} selected={false} {...noopHandlers} />);
}

describe('Card — file', () => {
  const fileCard: Extract<WorkspaceCard, { type: 'file' }> = {
    id: 'file_1',
    type: 'file',
    ...baseGeometry,
    filename: 'budget.xlsx',
    contentType: 'application/vnd.ms-excel',
    sizeBytes: 2_500_000,
    storage: 'r2',
    contentUrl: '/api/rooms/room_test/objects/file_1/content?key=room_key',
  };

  it('renders filename, content type, size and Open/Download actions when contentUrl exists', () => {
    const { container } = renderCard(fileCard);
    const fileNode = screen.getByTestId('file-card');

    expect(within(fileNode).getByText('budget.xlsx')).toBeInTheDocument();
    expect(within(fileNode).getByText(/application\/vnd\.ms-excel/)).toBeInTheDocument();
    expect(within(fileNode).getByText(/2\.5 MB/)).toBeInTheDocument();

    const openLink = screen.getByRole('link', { name: /open/i });
    expect(openLink).toHaveAttribute('href', fileCard.contentUrl);
    expect(openLink).toHaveAttribute('target', '_blank');
    expect(openLink).toHaveAttribute('rel', 'noreferrer');

    const downloadLink = screen.getByRole('link', { name: /download/i });
    expect(downloadLink).toHaveAttribute('href', fileCard.contentUrl);
    expect(downloadLink).toHaveAttribute('download', 'budget.xlsx');

    // Generic files must never embed arbitrary bytes.
    expect(container.querySelector('iframe')).toBeNull();
    expect(container.querySelector('[srcdoc]')).toBeNull();
    expect(screen.queryByText(/not attached yet/i)).not.toBeInTheDocument();
  });

  it('shows a graceful not-attached state and no actions when contentUrl is absent', () => {
    const withoutUrl: Extract<WorkspaceCard, { type: 'file' }> = {
      id: 'file_2',
      type: 'file',
      ...baseGeometry,
      filename: 'budget.xlsx',
      contentType: 'application/vnd.ms-excel',
      sizeBytes: 2_500_000,
    };
    renderCard(withoutUrl);

    expect(screen.getByText(/file is not attached yet/i)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /open/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /download/i })).not.toBeInTheDocument();
  });

  it('omits the size segment when sizeBytes is zero', () => {
    const fileNode = renderCard({ ...fileCard, sizeBytes: 0 }).getByTestId('file-card');
    expect(within(fileNode).queryByText(/MB/)).not.toBeInTheDocument();
  });
});

describe('Card — image', () => {
  const imageCard: Extract<WorkspaceCard, { type: 'image' }> = {
    id: 'image_1',
    type: 'image',
    ...baseGeometry,
    src: '/api/rooms/room_test/objects/image_1/content?key=room_key',
    alt: 'A diagram',
    filename: 'diagram.png',
    contentType: 'image/png',
    sizeBytes: 1_200_000,
    storage: 'r2',
  };

  it('renders an img using the src plus an Open link with rel=noreferrer', () => {
    const { container } = renderCard(imageCard);

    const img = container.querySelector('img.image-card__img') as HTMLImageElement | null;
    expect(img).not.toBeNull();
    expect(img).toHaveAttribute('src', imageCard.src);

    const openLink = container.querySelector('a.image-card__link');
    expect(openLink).toHaveAttribute('href', imageCard.src);
    expect(openLink).toHaveAttribute('target', '_blank');
    expect(openLink).toHaveAttribute('rel', 'noreferrer');
  });

  it('renders a placeholder and no broken img when src is missing', () => {
    const withoutSrc = {
      id: 'image_2',
      type: 'image',
      ...baseGeometry,
      src: '',
      alt: 'A diagram',
      filename: 'diagram.png',
      contentType: 'image/png',
    } satisfies Extract<WorkspaceCard, { type: 'image' }>;
    const { container } = renderCard(withoutSrc);

    expect(container.querySelector('img.image-card__img')).toBeNull();
    expect(screen.getByText(/A diagram/)).toBeInTheDocument();
  });
});


describe('Card — markdown', () => {
  const markdownCard: Extract<WorkspaceCard, { type: 'markdown' }> = {
    id: 'md_1',
    type: 'markdown',
    ...baseGeometry,
    markdown: [
      '## Release plan',
      '',
      '- [x] Browser test',
      '- **Strong** and *emphasis* with `code`',
      '',
      '| Area | Status |',
      '| --- | --- |',
      '| Markdown | rendered |',
      '',
      '> sanitized quote',
      '',
      '[safe](https://example.com) [bad](javascript:alert(1)) <script>window.__owned=1</script>',
    ].join('\n'),
  };

  it('renders Markdown through a sanitized GFM renderer', () => {
    const { container } = renderCard(markdownCard);
    const preview = screen.getByTestId('markdown-preview');

    expect(within(preview).getByRole('heading', { name: 'Release plan' })).toBeInTheDocument();
    expect(within(preview).getByText('Browser test')).toBeInTheDocument();
    expect(container.querySelector('table')).toBeTruthy();
    expect(within(preview).getByText('rendered')).toBeInTheDocument();
    expect(container.querySelector('script')).toBeNull();

    const safeLink = within(preview).getByRole('link', { name: 'safe' });
    expect(safeLink).toHaveAttribute('href', 'https://example.com');
    expect(safeLink).toHaveAttribute('target', '_blank');
    expect(safeLink).toHaveAttribute('rel', 'noreferrer');
    expect(within(preview).queryByRole('link', { name: 'bad' })).not.toBeInTheDocument();
  });
});
