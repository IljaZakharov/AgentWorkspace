import { describe, expect, it } from 'vitest';
import { MAX_IMPORT_BYTES, checkImportFile, isImageFile, safeMediaSrc } from '@/lib/fileImport';

function fakeFile(name: string, type: string, size: number) {
  return { name, type, size };
}

describe('checkImportFile', () => {
  it('accepts a normal image and document', () => {
    expect(checkImportFile(fakeFile('sketch.png', 'image/png', 2048)).ok).toBe(true);
    expect(checkImportFile(fakeFile('brief.pdf', 'application/pdf', 128)).ok).toBe(true);
    expect(checkImportFile(fakeFile('notes.md', 'text/markdown', 64)).ok).toBe(true);
  });

  it('accepts files with no MIME type by extension fallback', () => {
    expect(checkImportFile(fakeFile('photo.JPG', '', 4096)).ok).toBe(true);
    expect(checkImportFile(fakeFile('report.docx', '', 4096)).ok).toBe(true);
  });

  it('rejects empty files', () => {
    const check = checkImportFile(fakeFile('empty.png', 'image/png', 0));
    expect(check.ok).toBe(false);
    if (!check.ok) expect(check.reason).toMatch(/empty/i);
  });

  it('rejects files over the size limit with a human message', () => {
    const check = checkImportFile(fakeFile('huge.png', 'image/png', MAX_IMPORT_BYTES + 1));
    expect(check.ok).toBe(false);
    if (!check.ok) {
      expect(check.reason).toMatch(/import limit/i);
      expect(check.reason).toMatch(/MB/);
    }
  });

  it('rejects unsupported and dangerous kinds', () => {
    expect(checkImportFile(fakeFile('page.html', 'text/html', 32)).ok).toBe(false);
    expect(checkImportFile(fakeFile('run.exe', 'application/x-msdownload', 32)).ok).toBe(false);
    expect(checkImportFile(fakeFile('thing.bin', 'application/octet-stream', 32)).ok).toBe(false);
  });

  it('rejects non-images when the picker is image-only', () => {
    const check = checkImportFile(fakeFile('brief.pdf', 'application/pdf', 128), { imagesOnly: true });
    expect(check.ok).toBe(false);
    if (!check.ok) expect(check.reason).toMatch(/not an image/i);
    expect(checkImportFile(fakeFile('sketch.png', 'image/png', 128), { imagesOnly: true }).ok).toBe(true);
  });
});

describe('isImageFile', () => {
  it('detects images by MIME and by extension', () => {
    expect(isImageFile(fakeFile('a.png', 'image/png', 1))).toBe(true);
    expect(isImageFile(fakeFile('a.webp', '', 1))).toBe(true);
    expect(isImageFile(fakeFile('a.pdf', 'application/pdf', 1))).toBe(false);
  });
});

describe('safeMediaSrc', () => {
  it('passes through trusted schemes and drops unsafe ones', () => {
    expect(safeMediaSrc('https://r2.example/x.png')).toBe('https://r2.example/x.png');
    expect(safeMediaSrc('blob:https://app/abc')).toBe('blob:https://app/abc');
    expect(safeMediaSrc('data:image/png;base64,AAAA')).toBe('data:image/png;base64,AAAA');
    expect(safeMediaSrc('javascript:alert(1)')).toBe('');
    expect(safeMediaSrc('data:text/html,<script>alert(1)</script>')).toBe('');
    expect(safeMediaSrc('')).toBe('');
    expect(safeMediaSrc(undefined)).toBe('');
  });
});
