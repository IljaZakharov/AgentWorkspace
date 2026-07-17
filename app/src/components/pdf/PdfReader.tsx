import { Download, RefreshCw, X } from 'lucide-react';
import { useState } from 'react';
import type { Card } from '@/types/domain';

type PdfReaderProps = {
  card: Extract<Card, { type: 'pdf' }>;
  onClose: () => void;
};

function pdfViewerSrc(contentUrl: string) {
  const [baseUrl] = contentUrl.split('#');
  return `${baseUrl}#toolbar=1&navpanes=0&scrollbar=1`;
}

export function PdfReader({ card, onClose }: PdfReaderProps) {
  const [refreshNonce, setRefreshNonce] = useState(0);
  const previewUrl = card.contentUrl && card.filename.toLowerCase().endsWith('.pdf') ? card.contentUrl : null;
  const fileLabel = card.storage === 'r2' ? 'R2-backed document' : 'Document';

  return (
    <div className="pdf-reader" data-testid="pdf-reader" onClick={(event) => event.stopPropagation()}>
      <div className="pdf-reader__toolbar">
        <div className="pdf-reader__meta">
          <span>{fileLabel}</span>
          <span>{(card.sizeBytes / 1_000_000).toFixed(1)} MB</span>
        </div>
        <div className="pdf-reader__actions">
          {card.contentUrl ? (
            <>
              <a className="document-action document-action--primary" href={card.contentUrl} download={card.filename}>
                <Download size={13} /> Download
              </a>
              <button
                className="card__icon-button"
                type="button"
                aria-label="Refresh PDF preview"
                title="Refresh PDF preview"
                onClick={() => setRefreshNonce((nonce) => nonce + 1)}
              >
                <RefreshCw size={13} />
              </button>
            </>
          ) : null}
          <button className="card__icon-button" type="button" aria-label="Close PDF" title="Close PDF" onClick={onClose}>
            <X size={14} />
          </button>
        </div>
      </div>
        <div className="pdf-reader__page">
          {previewUrl ? (
            <iframe
              className="pdf-reader__embed"
              data-testid="pdf-embed"
              key={`${card.id}-${refreshNonce}`}
              src={pdfViewerSrc(previewUrl)}
              title={`Preview ${card.filename}`}
            />
          ) : (
            <div className="pdf-reader__empty">
              <strong>{card.filename}</strong>
              <span>{card.contentUrl ? 'Preview is available as download/open action.' : 'No retrievable content URL yet.'}</span>
            </div>
          )}
        </div>
    </div>
  );
}
