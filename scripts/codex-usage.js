#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const https = require('https');

const threshold = Number(process.env.CODEX_MIN_PRIMARY_REMAINING_PERCENT || process.argv[2] || 30);
const authPath = process.env.CODEX_AUTH_PATH || path.join(process.env.HOME || '', '.codex', 'auth.json');

function requestJson(url, headers) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, { method: 'GET', headers, timeout: 20_000 }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => {
        let data;
        try {
          data = body ? JSON.parse(body) : {};
        } catch (error) {
          error.message = `invalid JSON from ${url}: ${error.message}; body=${body.slice(0, 500)}`;
          reject(error);
          return;
        }
        if (res.statusCode < 200 || res.statusCode >= 300) {
          const error = new Error(`HTTP ${res.statusCode} from ${url}: ${JSON.stringify(data).slice(0, 500)}`);
          error.statusCode = res.statusCode;
          reject(error);
          return;
        }
        resolve(data);
      });
    });
    req.on('timeout', () => req.destroy(new Error(`timeout fetching ${url}`)));
    req.on('error', reject);
    req.end();
  });
}

function fmtReset(unixSeconds) {
  if (!unixSeconds) return null;
  try {
    return new Intl.DateTimeFormat('en-GB', {
      timeZone: process.env.TZ || 'Europe/Belgrade',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
      timeZoneName: 'short',
    }).format(new Date(Number(unixSeconds) * 1000));
  } catch {
    return new Date(Number(unixSeconds) * 1000).toISOString();
  }
}

function summarizeWindow(window) {
  const used = Number(window?.used_percent ?? 0);
  return {
    usedPercent: used,
    remainingPercent: Math.max(0, 100 - used),
    resetAfterSeconds: window?.reset_after_seconds ?? null,
    resetAt: window?.reset_at ?? null,
    resetAtLocal: fmtReset(window?.reset_at),
  };
}

async function main() {
  if (!fs.existsSync(authPath)) {
    throw new Error(`Codex auth file not found: ${authPath}`);
  }
  const auth = JSON.parse(fs.readFileSync(authPath, 'utf8'));
  const tokens = auth.tokens || {};
  const accessToken = tokens.access_token;
  const accountId = tokens.account_id;
  if (!accessToken) throw new Error('Codex ChatGPT access token missing in auth file');

  const headers = {
    Authorization: `Bearer ${accessToken}`,
    'Content-Type': 'application/json',
    'User-Agent': 'voice-hub-codex-usage-guard',
  };
  if (accountId) headers['ChatGPT-Account-Id'] = accountId;

  const data = await requestJson('https://chatgpt.com/backend-api/wham/usage', headers);
  const primary = summarizeWindow(data.rate_limit?.primary_window);
  const secondary = summarizeWindow(data.rate_limit?.secondary_window);
  const additional = (data.additional_rate_limits || []).map((item) => ({
    limitName: item.limit_name,
    primary: summarizeWindow(item.rate_limit?.primary_window),
    secondary: summarizeWindow(item.rate_limit?.secondary_window),
  }));
  const result = {
    ok: primary.remainingPercent >= threshold && data.rate_limit?.allowed !== false && data.rate_limit?.limit_reached !== true,
    thresholdPrimaryRemainingPercent: threshold,
    planType: data.plan_type || null,
    primary,
    secondary,
    additional,
    credits: data.credits ? {
      hasCredits: Boolean(data.credits.has_credits),
      unlimited: Boolean(data.credits.unlimited),
      overageLimitReached: Boolean(data.credits.overage_limit_reached),
    } : null,
    spendControl: data.spend_control || null,
  };

  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) {
    console.error(`Codex primary remaining ${primary.remainingPercent}% is below required ${threshold}% or rate limit is reached.`);
    process.exit(2);
  }
}

main().catch((error) => {
  console.error(error.stack || error.message || String(error));
  process.exit(1);
});
