#!/usr/bin/env node
/**
 * scripts/snapshot.mjs: keeps a copy of the published Google Sheets in data/
 *
 * Why: the site gets its data from Google Sheets (two redirects, unpredictable speed).
 * A copy next to the site is served from the same host and cached by the CDN, so a first
 * visit can show data at once; js/services/fetch-csv.js then checks Google in the background
 * and offers a reload when something is newer.
 *
 *   node scripts/snapshot.mjs          fetch every sheet in SHEET_URLS and write data/gid-<gid>.csv
 *
 * Files are only rewritten when the content really changed (line endings and trailing
 * whitespace are ignored), so unchanged sheets, such as past seasons, never cause a commit.
 * A failed or invalid download keeps the existing file. Run by .github/workflows/snapshot.yml.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT     = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_DIR = path.join(ROOT, 'data');

/* Helpers (exported for the tests) */

export function sheetGid(url) {
    const gid = new URL(url).searchParams.get('gid');
    if (!gid || !/^\d+$/.test(gid)) throw new Error(`No numeric gid in ${url}`);
    return gid;
}

export const snapshotFile = url => `gid-${sheetGid(url)}.csv`;

export const normalise = text => text.replace(/\r\n/g, '\n').trim();

export const looksLikeHtml = text => /^\s*<(!doctype|html)/i.test(text);

async function download(url, fetchImpl) {
    const res = await fetchImpl(url, { signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    if (!text.trim()) throw new Error('empty response');
    if (looksLikeHtml(text)) throw new Error('HTML instead of CSV');
    return text;
}

/* Main routine */

export async function runSnapshot({ urls, dataDir = DATA_DIR, fetchImpl = fetch, log = console.log, retries = 1 }) {
    fs.mkdirSync(dataDir, { recursive: true });
    const result = { changed: [], unchanged: [], failed: [] };

    for (const [key, url] of Object.entries(urls)) {
        const file = path.join(dataDir, snapshotFile(url));
        let text, lastError;
        for (let attempt = 0; attempt <= retries && text === undefined; attempt++) {
            try { text = await download(url, fetchImpl); } catch (error) { lastError = error; }
        }
        if (text === undefined) {
            log(`FAILED   ${key}: ${lastError.message} (kept the existing file)`);
            result.failed.push(key);
            continue;
        }
        const existing = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
        if (existing !== null && normalise(existing) === normalise(text)) {
            result.unchanged.push(key);
            continue;
        }
        fs.writeFileSync(file, text);
        log(`${existing === null ? 'NEW     ' : 'CHANGED '} ${key} -> ${path.basename(file)}`);
        result.changed.push(key);
    }

    // data/README.md: which file belongs to which sheet (only changes when SHEET_URLS changes)
    const readme = [
        '# data/',
        '',
        'Generated copy of the published Google Sheets (`scripts/snapshot.mjs`, run every 15 minutes by',
        '`.github/workflows/snapshot.yml`). Do not edit by hand: the next run overwrites it.',
        '',
        '| Sheet | File |',
        '|---|---|',
        ...Object.entries(urls).map(([key, url]) => `| ${key} | ${snapshotFile(url)} |`),
        ''
    ].join('\n');
    const readmeFile = path.join(dataDir, 'README.md');
    if (!fs.existsSync(readmeFile) || fs.readFileSync(readmeFile, 'utf8') !== readme) fs.writeFileSync(readmeFile, readme);

    return result;
}

/* CLI */

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    globalThis.window ??= {};   // data-service.js reads window.gsap at import time; only SHEET_URLS is used here
    const { SHEET_URLS } = await import(pathToFileURL(path.join(ROOT, 'js', 'services', 'data-service.js')).href);
    const r = await runSnapshot({ urls: SHEET_URLS });
    console.log(`${r.changed.length} changed, ${r.unchanged.length} unchanged, ${r.failed.length} failed`);
    // Only a total failure counts as a failed run (one sheet being unavailable must not hide the rest).
    if (r.failed.length === Object.keys(SHEET_URLS).length) process.exit(1);
}
