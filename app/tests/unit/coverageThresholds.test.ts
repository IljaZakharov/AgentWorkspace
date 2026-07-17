import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

// U03 regression guard: app:coverage / gate:release must enforce non-zero,
// meaningful coverage thresholds. If these are removed or zeroed, a coverage
// regression would no longer fail the gate. We assert against the config
// source text rather than importing it, to avoid loading the vite/esbuild
// toolchain inside the unit-test environment.
// Vitest runs with the app/ directory as root, so the config sits at cwd.
const configPath = path.resolve(process.cwd(), 'vite.config.ts');
const source = readFileSync(configPath, 'utf8');

function threshold(name: string): number {
  const match = source.match(new RegExp(`${name}\\s*:\\s*(\\d+(?:\\.\\d+)?)`));
  expect(match, `threshold for ${name} present in vite.config.ts`).not.toBeNull();
  return Number(match![1]);
}

describe('coverage quality gate', () => {
  it('configures a v8 coverage thresholds block', () => {
    expect(source).toContain("provider: 'v8'");
    expect(source).toMatch(/coverage:\s*\{[\s\S]*thresholds:\s*\{/);
  });

  it('enforces meaningful non-zero global thresholds', () => {
    for (const key of ['statements', 'branches', 'functions', 'lines']) {
      expect(threshold(key)).toBeGreaterThanOrEqual(50);
    }
  });
});
