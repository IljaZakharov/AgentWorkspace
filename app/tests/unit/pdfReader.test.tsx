import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { PdfReader } from '@/components/pdf/PdfReader';
import type { Card } from '@/types/domain';

const r2PdfCard: Extract<Card, { type: 'pdf' }> = {
  id: 'pdf_1',
  type: 'pdf',
  position: { x: 0, y: 0 },
  size: { w: 320, h: 180 },
  filename: 'brief.pdf',
  pages: 2,
  sizeBytes: 128000,
  storage: 'r2',
  contentUrl: '/api/rooms/room_test/objects/pdf_1/content?key=room_key',
  citations: [{ page: 1, byAgent: 'Koa' }],
};

describe('PdfReader', () => {
  it('embeds R2-backed PDFs with compact chrome and hidden PDF sidebars', () => {
    render(<PdfReader card={r2PdfCard} onClose={() => {}} />);

    const embed = screen.getByTestId('pdf-embed');
    expect(embed).toHaveAttribute('src', `${r2PdfCard.contentUrl}#toolbar=1&navpanes=0&scrollbar=1`);
    expect(screen.getByRole('link', { name: /download/i })).toHaveAttribute('download', 'brief.pdf');
    expect(screen.queryByRole('link', { name: /open/i })).not.toBeInTheDocument();
    expect(screen.queryByText(/page/i)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: /refresh pdf preview/i })).toHaveClass('card__icon-button');
    expect(screen.getByRole('button', { name: /close pdf/i })).toHaveClass('card__icon-button');
  });

  it('can refresh the embedded PDF so the room content endpoint issues a fresh signed read redirect', () => {
    render(<PdfReader card={r2PdfCard} onClose={() => {}} />);

    const firstEmbed = screen.getByTestId('pdf-embed');
    fireEvent.click(screen.getByRole('button', { name: /refresh pdf preview/i }));

    const refreshedEmbed = screen.getByTestId('pdf-embed');
    expect(refreshedEmbed).toHaveAttribute('src', `${r2PdfCard.contentUrl}#toolbar=1&navpanes=0&scrollbar=1`);
    expect(refreshedEmbed).not.toBe(firstEmbed);
  });
});
