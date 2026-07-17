import { beforeEach, describe, expect, it } from 'vitest';
import { nextId, resetIdsForTests } from '@/lib/ids';

describe('nextId', () => {
  beforeEach(() => {
    resetIdsForTests();
  });

  it('produces unique prefixed ids', () => {
    const first = nextId('card');
    const second = nextId('card');
    expect(first).not.toBe(second);
    expect(first.startsWith('card-')).toBe(true);
    expect(second.startsWith('card-')).toBe(true);
  });
});
