// U28 Slice (image/document import UX): client-side guards for files added via the
// canvas add-menu picker or OS drag/drop. The backend owns real storage/validation;
// these checks keep the UX honest — a clear, human error instead of a broken
// placeholder or a silent console failure — and block the obvious abuse cases
// (oversized files, executable/HTML kinds we never want to host or render).

// Keep the canvas import lightweight: anything above this is almost certainly a
// mistake for a notes/todo workspace and should be rejected before any upload.
export const MAX_IMPORT_BYTES = 25 * 1024 * 1024; // 25 MB

const ALLOWED_MIME_PREFIXES = ['image/', 'audio/', 'video/', 'text/'];

const ALLOWED_MIME_EXACT = new Set([
  'application/pdf',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.ms-excel',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/rtf',
  'application/json',
]);

// Fallback when the browser reports no MIME type (common on some OS drag/drop).
const ALLOWED_EXTENSIONS = new Set([
  'pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'md', 'markdown',
  'rtf', 'csv', 'json',
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'heic', 'svg',
  'mp3', 'wav', 'm4a', 'ogg', 'aac', 'flac',
  'mp4', 'mov', 'webm',
]);

// Explicitly refused even though they may slip past the prefix allowlist:
// markup/executables we must never render or host from the workspace.
const BLOCKED_MIME = new Set(['text/html', 'application/xhtml+xml']);
const BLOCKED_EXTENSIONS = new Set(['html', 'htm', 'xhtml', 'exe', 'sh', 'bat', 'cmd', 'app', 'msi', 'dll']);

export type ImportCheck = { ok: true } | { ok: false; reason: string };

function fileExtension(name: string): string {
  const trimmed = (name || '').trim().toLowerCase();
  const dot = trimmed.lastIndexOf('.');
  if (dot <= 0 || dot === trimmed.length - 1) return '';
  return trimmed.slice(dot + 1);
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function isImageFile(file: Pick<File, 'name' | 'type'>): boolean {
  if (file.type) return file.type.startsWith('image/');
  return ['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'heic', 'svg'].includes(fileExtension(file.name));
}

function isSupportedKind(file: Pick<File, 'name' | 'type'>): boolean {
  const type = (file.type || '').toLowerCase();
  const ext = fileExtension(file.name);
  if (BLOCKED_MIME.has(type) || BLOCKED_EXTENSIONS.has(ext)) return false;
  if (type) {
    if (ALLOWED_MIME_EXACT.has(type)) return true;
    if (ALLOWED_MIME_PREFIXES.some((prefix) => type.startsWith(prefix))) return true;
    return false;
  }
  // No MIME reported: fall back to a known-extension allowlist.
  return ALLOWED_EXTENSIONS.has(ext);
}

function quote(name: string): string {
  const trimmed = (name || '').trim();
  return trimmed ? `“${trimmed}”` : 'This file';
}

// Validate a single file before it is uploaded/attached. `imagesOnly` is set when
// the user explicitly chose the Image add-menu entry so a non-image selection is
// rejected with a targeted message rather than silently creating a document card.
export function checkImportFile(
  file: Pick<File, 'name' | 'type' | 'size'>,
  opts: { imagesOnly?: boolean } = {},
): ImportCheck {
  if (!file || file.size <= 0) {
    return { ok: false, reason: `${quote(file?.name || '')} is empty and can't be imported.` };
  }
  if (file.size > MAX_IMPORT_BYTES) {
    return {
      ok: false,
      reason: `${quote(file.name)} is ${formatBytes(file.size)} — over the ${formatBytes(MAX_IMPORT_BYTES)} import limit.`,
    };
  }
  if (opts.imagesOnly && !isImageFile(file)) {
    return { ok: false, reason: `${quote(file.name)} is not an image. Choose an image file.` };
  }
  if (!isSupportedKind(file)) {
    const kind = file.type || (fileExtension(file.name) ? `.${fileExtension(file.name)}` : 'unknown type');
    return { ok: false, reason: `${quote(file.name)} (${kind}) isn't a supported file type.` };
  }
  return { ok: true };
}

// Only allow media URLs we are willing to render in an <img>/link. Backend R2
// URLs are https; we also tolerate blob:/data:image previews. Anything else
// (javascript:, data:text/html, …) is dropped so the card falls back to a safe
// placeholder instead of injecting unsafe content.
export function safeMediaSrc(src: string | undefined): string {
  const value = (src || '').trim();
  if (!value) return '';
  if (/^https?:\/\//i.test(value)) return value;
  if (/^\/api\/rooms\//i.test(value)) return value;
  if (/^blob:/i.test(value)) return value;
  if (/^data:image\//i.test(value)) return value;
  return '';
}
