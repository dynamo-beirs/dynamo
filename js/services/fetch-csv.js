/**
 * services/fetch-csv.js — Cached CSV fetcher (stale-while-revalidate)
 *
 * Tiers: L1 (in-memory, lives as long as the page) → L2 (localStorage, survives visits) → network.
 *
 *   age < FRESH_TTL   → served from cache, no network.
 *   age < MAX_STALE   → served from cache AT ONCE, and refreshed in the background.
 *                       If the refreshed data differs, a small notice offers a reload
 *                       (the page itself is not re-rendered behind the visitor's back).
 *   older / no cache  → the SNAPSHOT first (data/gid-<gid>.csv, a copy of the sheet that a GitHub
 *                       Action refreshes every 15 minutes; same host, so fast). It is served at once
 *                       and checked against Google after the page has loaded; Google's answer is stored
 *                       in localStorage and a differing answer shows the reload notice.
 *                       No snapshot (404, offline)? Then Google directly, and if that fails too an
 *                       old cached copy is still used.
 *
 * The page's own data stays consistent: L1 is never swapped mid-page, a background
 * refresh only updates localStorage (and thereby the next page the visitor opens).
 */

/* Constants */

const CACHE_PREFIX       = 'dynamo:csv:v1:';
const FRESH_TTL          = 5 * 60 * 1000;           // no revalidation needed
const MAX_STALE          = 24 * 60 * 60 * 1000;     // serve stale up to a day, refresh behind it
const SHOW_UPDATE_NOTICE = true;                    // set to false to refresh silently

const _memoryCache = new Map();
const activeFetches = new Map();
let noticeShown = false;

/* Persistent cache (localStorage, every access guarded: it can be blocked or full) */

function readEntry(url) {
    try {
        const raw = localStorage.getItem(CACHE_PREFIX + url);
        if (!raw) return null;
        const entry = JSON.parse(raw);
        if (typeof entry?.data !== 'string' || typeof entry?.timestamp !== 'number') return null;
        return entry;
    } catch (e) {
        return null;
    }
}

function writeEntry(url, data) {
    const payload = JSON.stringify({ timestamp: Date.now(), data });
    try {
        localStorage.setItem(CACHE_PREFIX + url, payload);
    } catch (e) {
        // Quota exceeded or storage unavailable: drop our own entries once and retry.
        try {
            clearOwnEntries();
            localStorage.setItem(CACHE_PREFIX + url, payload);
        } catch (e2) {
            console.warn('localStorage full or unavailable — cache skipped.');
        }
    }
}

function clearOwnEntries() {
    const keys = [];
    for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && key.startsWith(CACHE_PREFIX)) keys.push(key);
    }
    keys.forEach(key => localStorage.removeItem(key));
}

/* Network */

function looksLikeHtml(text) {
    // A published sheet that is unavailable can answer 200 with an HTML page; never cache that.
    return /^\s*<(!doctype|html)/i.test(text);
}

function networkFetch(url, { keepInMemory }) {
    if (activeFetches.has(url)) return activeFetches.get(url);

    const promise = (async () => {
        const res = await fetch(url);
        if (!res.ok) throw new Error(`HTTP ${res.status}`);

        const text = await res.text();
        if (looksLikeHtml(text)) throw new Error('Unexpected HTML response');

        if (keepInMemory) _memoryCache.set(url, text);
        writeEntry(url, text);
        return text;
    })();

    activeFetches.set(url, promise);
    const clear = () => activeFetches.delete(url);
    promise.then(clear, clear);
    return promise;
}

/* Snapshot (same-origin copy of a sheet, see scripts/snapshot.mjs) */

function snapshotUrl(url) {
    try {
        const gid = new URL(url).searchParams.get('gid');
        if (!gid || !/^\d+$/.test(gid)) return null;
        // Resolved against this module, so it works under any base path (/dynamo/, localhost, ...).
        // Keep the file naming in sync with scripts/snapshot.mjs and scripts/build.mjs.
        return new URL(`../../data/gid-${gid}.csv`, import.meta.url).href;
    } catch (e) {
        return null;
    }
}

const activeSnapshots = new Map();

function fetchSnapshot(url) {
    const snapUrl = snapshotUrl(url);
    if (!snapUrl) return Promise.resolve(null);
    if (activeSnapshots.has(snapUrl)) return activeSnapshots.get(snapUrl);

    const promise = (async () => {
        try {
            const res = await fetch(snapUrl);
            if (!res.ok) return null;
            const text = await res.text();
            if (!text.trim() || looksLikeHtml(text)) return null;
            return text;
        } catch (e) {
            return null;   // no snapshot available: the caller falls back to Google
        }
    })();

    activeSnapshots.set(snapUrl, promise);
    return promise;
}

/* Run after the page has loaded, so the background check never competes with the first paint. */
function afterLoad(task) {
    if (typeof document === 'undefined' || document.readyState === 'complete') {
        setTimeout(task, 0);
    } else {
        window.addEventListener('load', () => setTimeout(task, 0), { once: true });
    }
}

/* Background refresh */

function normalise(text) {
    return text.replace(/\r\n/g, '\n').trim();
}

function revalidate(url, servedText) {
    networkFetch(url, { keepInMemory: false })
        .then(freshText => {
            if (normalise(freshText) !== normalise(servedText)) showUpdateNotice();
        })
        .catch(() => { /* offline or sheet unavailable: the cached copy stays in use */ });
}

function showUpdateNotice() {
    if (!SHOW_UPDATE_NOTICE || noticeShown || typeof document === 'undefined') return;
    noticeShown = true;

    const build = () => {
        const notice = document.createElement('div');
        notice.className = 'data-update-notice';
        notice.setAttribute('role', 'status');

        const text = document.createElement('span');
        text.textContent = 'Nieuwe gegevens beschikbaar';

        const reload = document.createElement('button');
        reload.type = 'button';
        reload.className = 'data-update-notice-reload';
        reload.textContent = 'Vernieuwen';
        reload.addEventListener('click', () => window.location.reload());

        const close = document.createElement('button');
        close.type = 'button';
        close.className = 'data-update-notice-close';
        close.setAttribute('aria-label', 'Sluiten');
        close.textContent = '×';
        close.addEventListener('click', () => notice.remove());

        notice.append(text, reload, close);
        document.body.appendChild(notice);
    };

    if (document.body) build();
    else document.addEventListener('DOMContentLoaded', build, { once: true });
}

/* Cached CSV Fetcher */

export async function fetchCsvCached(url) {
    // L1: Memory cache (fastest)
    if (_memoryCache.has(url)) {
        return _memoryCache.get(url);
    }

    // L2: localStorage
    const entry = readEntry(url);
    if (entry) {
        const age = Date.now() - entry.timestamp;
        if (age < FRESH_TTL) {
            _memoryCache.set(url, entry.data);
            return entry.data;
        }
        if (age < MAX_STALE) {
            _memoryCache.set(url, entry.data);
            revalidate(url, entry.data);
            return entry.data;
        }
    }

    // Snapshot: a copy of the sheet next to the site, refreshed every 15 minutes. Served at once;
    // Google is asked afterwards and that answer goes into localStorage (not the snapshot itself).
    const snapshot = await fetchSnapshot(url);
    if (_memoryCache.has(url)) return _memoryCache.get(url);   // a concurrent caller got there first
    if (snapshot !== null) {
        _memoryCache.set(url, snapshot);
        afterLoad(() => revalidate(url, snapshot));
        return snapshot;
    }

    // Network (L3), with the old copy as a last resort when the network fails
    try {
        return await networkFetch(url, { keepInMemory: true });
    } catch (error) {
        if (entry) {
            console.warn('Network failed — using an old cached copy.', error);
            _memoryCache.set(url, entry.data);
            return entry.data;
        }
        throw error;
    }
}
