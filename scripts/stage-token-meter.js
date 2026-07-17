#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const root = process.cwd();
const usagePath = path.join(root, '.agent', 'token-usage.jsonl');
const reportPath = path.join(root, '.agent', 'token-usage.md');

function arg(name, fallback = '') {
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 && idx + 1 < process.argv.length ? process.argv[idx + 1] : fallback;
}

function readText(file) {
  if (!file) return '';
  try { return fs.readFileSync(file, 'utf8'); } catch { return ''; }
}

function approxTokens(text) {
  // Stable, cheap approximation for development accounting. We deliberately do
  // not try to infer provider internals; exact provider usage can be added later
  // if a CLI exposes machine-readable usage.
  if (!text) return 0;
  return Math.ceil([...text].length / 4);
}

function codexUsage() {
  if (process.env.TOKEN_METRICS_CODEX_USAGE === '0') return null;
  const script = path.join(root, 'scripts', 'codex-usage.js');
  if (!fs.existsSync(script)) return null;
  const result = spawnSync(process.execPath, [script, '0'], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 30_000,
  });
  if (result.status !== 0) {
    return { ok: false, error: (result.stderr || result.stdout || '').trim().slice(0, 500) };
  }
  try {
    const parsed = JSON.parse(result.stdout);
    return {
      ok: true,
      primaryRemainingPercent: parsed.primary?.remainingPercent ?? null,
      primaryUsedPercent: parsed.primary?.usedPercent ?? null,
      resetAtLocal: parsed.primary?.resetAtLocal ?? null,
      thresholdPrimaryRemainingPercent: parsed.thresholdPrimaryRemainingPercent ?? null,
    };
  } catch (error) {
    return { ok: false, error: `parse failed: ${error.message}` };
  }
}

function append(record) {
  fs.mkdirSync(path.dirname(usagePath), { recursive: true });
  fs.appendFileSync(usagePath, JSON.stringify(record) + '\n');
  writeReport();
}

function readRecords() {
  try {
    return fs.readFileSync(usagePath, 'utf8')
      .split(/\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

function writeReport() {
  const records = readRecords();
  const ends = records.filter((r) => r.event === 'end');
  const lines = [
    '# Agent token usage by stage',
    '',
    'Approximate token counts use `ceil(characters / 4)`. Codex budget percentages are measured from `scripts/codex-usage.js` when available. Claude Code exact provider usage is not exposed by the wrapper, so prompt/result tokens are approximate.',
    '',
    '| Time | Stage | Executor | Prompt tok | Result tok | Total tok | Duration s | Exit | Codex remaining |',
    '|---|---|---:|---:|---:|---:|---:|---:|---:|',
  ];
  for (const r of ends.slice(-30)) {
    const codexRemaining = r.codexUsageAfter?.primaryRemainingPercent ?? r.codexUsageBefore?.primaryRemainingPercent ?? '';
    lines.push(`| ${r.ts || ''} | ${String(r.stage || '').replaceAll('|', '\\|')} | ${r.executor || ''} | ${r.promptApproxTokens ?? 0} | ${r.resultApproxTokens ?? 0} | ${r.totalApproxTokens ?? 0} | ${r.durationSeconds ?? ''} | ${r.exitCode ?? ''} | ${codexRemaining} |`);
  }
  fs.writeFileSync(reportPath, lines.join('\n') + '\n');
}

const event = process.argv[2];
const executor = arg('executor', process.env.AGENT_EXECUTOR || 'unknown');
const stage = arg('stage', process.env.AGENT_STAGE || path.basename(arg('prompt-file', 'stage')));
const promptFile = arg('prompt-file', '');
const resultFile = arg('result-file', '');
const startMs = Number(arg('start-ms', process.env.AGENT_STAGE_START_MS || Date.now()));
const exitCode = arg('exit-code', '');
const promptText = readText(promptFile);
const resultText = readText(resultFile);
const now = new Date();
const base = {
  ts: now.toISOString(),
  event,
  stage,
  executor,
  promptFile: promptFile ? path.relative(root, promptFile) : undefined,
  resultFile: resultFile ? path.relative(root, resultFile) : undefined,
};

if (event === 'start') {
  append({
    ...base,
    promptApproxTokens: approxTokens(promptText),
    promptChars: [...promptText].length,
    codexUsageBefore: codexUsage(),
  });
} else if (event === 'end') {
  const promptApprox = approxTokens(promptText);
  const resultApprox = approxTokens(resultText);
  append({
    ...base,
    promptApproxTokens: promptApprox,
    resultApproxTokens: resultApprox,
    totalApproxTokens: promptApprox + resultApprox,
    promptChars: [...promptText].length,
    resultChars: [...resultText].length,
    durationSeconds: Math.max(0, Math.round((Date.now() - startMs) / 1000)),
    exitCode: exitCode === '' ? null : Number(exitCode),
    codexUsageAfter: codexUsage(),
  });
} else if (event === 'report') {
  writeReport();
  console.log(reportPath);
} else {
  console.error('Usage: node scripts/stage-token-meter.js start|end|report --executor <name> --stage <stage> --prompt-file <path> [--result-file <path>] [--start-ms <ms>] [--exit-code <n>]');
  process.exit(2);
}
