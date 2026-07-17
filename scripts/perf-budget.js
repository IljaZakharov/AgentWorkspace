#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.resolve(__dirname, '..');
const DIST = path.join(ROOT, 'app', 'dist');
const ASSETS = path.join(DIST, 'assets');
const MAX_JS_GZIP_KB = Number(process.env.MAX_JS_GZIP_KB || 90);
const MAX_CSS_GZIP_KB = Number(process.env.MAX_CSS_GZIP_KB || 15);
const MAX_TOTAL_GZIP_KB = Number(process.env.MAX_TOTAL_GZIP_KB || 120);

function gzipKb(file) {
  const raw = fs.readFileSync(file);
  return zlib.gzipSync(raw).length / 1024;
}

function filesWithExt(ext) {
  if (!fs.existsSync(ASSETS)) return [];
  return fs.readdirSync(ASSETS)
    .filter((name) => name.endsWith(ext))
    .map((name) => path.join(ASSETS, name));
}

function assertBudget(label, actual, max) {
  if (actual > max) {
    throw new Error(`${label} gzip budget exceeded: ${actual.toFixed(1)}KB > ${max}KB`);
  }
}

const jsFiles = filesWithExt('.js');
const cssFiles = filesWithExt('.css');
if (!fs.existsSync(DIST) || !jsFiles.length) {
  throw new Error('app/dist assets missing; run npm run app:build before perf:budget');
}

const jsGzipKb = jsFiles.reduce((sum, file) => sum + gzipKb(file), 0);
const cssGzipKb = cssFiles.reduce((sum, file) => sum + gzipKb(file), 0);
const totalGzipKb = jsGzipKb + cssGzipKb;

assertBudget('JS', jsGzipKb, MAX_JS_GZIP_KB);
assertBudget('CSS', cssGzipKb, MAX_CSS_GZIP_KB);
assertBudget('Total JS+CSS', totalGzipKb, MAX_TOTAL_GZIP_KB);

console.log(JSON.stringify({
  ok: true,
  budgetsKb: {
    js: MAX_JS_GZIP_KB,
    css: MAX_CSS_GZIP_KB,
    total: MAX_TOTAL_GZIP_KB,
  },
  actualKb: {
    js: Number(jsGzipKb.toFixed(1)),
    css: Number(cssGzipKb.toFixed(1)),
    total: Number(totalGzipKb.toFixed(1)),
  },
  files: {
    js: jsFiles.map((file) => path.relative(ROOT, file)),
    css: cssFiles.map((file) => path.relative(ROOT, file)),
  },
}, null, 2));
