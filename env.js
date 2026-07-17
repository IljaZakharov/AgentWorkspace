/**
 * Simple .env loader — no dependencies needed
 * Loaded via: node -r ./env.js server.js
 */
const fs = require('fs');
const path = require('path');

const envPath = path.join(__dirname, '.env');
if (fs.existsSync(envPath)) {
  const lines = fs.readFileSync(envPath, 'utf8').split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIdx = trimmed.indexOf('=');
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    let val = trimmed.slice(eqIdx + 1).trim();
    // Strip quotes
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    if (!process.env[key]) { // Don't override existing env vars
      process.env[key] = val;
    }
  }
}

const aliases = {
  OPENAI_API_KEY: ['OPENAI_KEY', 'OPEN_AI_KEY'],
  WISPR_STT_URL: ['WISPR_API_URL'],
};

for (const [canonical, legacyKeys] of Object.entries(aliases)) {
  if (process.env[canonical]) continue;
  const legacyKey = legacyKeys.find((key) => process.env[key]);
  if (legacyKey) process.env[canonical] = process.env[legacyKey];
}
