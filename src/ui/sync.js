// Saved settings, My drafts and My Projects, kept in the weaver's own storage
// when they sign in. Where that is depends on the storage provider (see
// providers/teather.js for the shape every provider has). Google Drive through
// Teather is the default; the weaver's choice is remembered in this browser.
//
// A provider may load slowly or not at all (offline, blocked, embedded in a
// blog); main.js waits for it briefly (loaded()) before any view mounts. Without
// one, everything works from this browser alone: we read and write the same
// local format Teather uses, so nothing is lost and it syncs on a later visit.

import * as teather from './providers/teather.js';
import * as usemycloud from './providers/usemycloud.js';

const PROVIDERS = { teather, usemycloud };
const DEFAULT = 'teather';
const CHOICE = 'loomination.provider';
const ITEM = 'teather:i:'; // Teather's stable v1 local format: {value, updatedAt}
let current = null;
let started = false;

/** The id of the provider this browser uses ("teather" unless the weaver chose another). */
export function choice() {
  try {
    const c = localStorage.getItem(CHOICE);
    if (c && PROVIDERS[c]) return c;
  } catch {
    // storage unavailable
  }
  return DEFAULT;
}

const chosen = () => PROVIDERS[choice()];

/** Every provider a weaver can choose: [{ id, words }]. */
export const providers = () => Object.values(PROVIDERS).map((p) => ({ id: p.id, words: p.words }));

/**
 * Remember a different provider for this browser. Takes effect on the next
 * page load (see storage-choice.js, which also carries the weaver's data over).
 */
export function setChoice(id) {
  if (!PROVIDERS[id]) throw new Error(`Unknown storage provider: ${id}`);
  try {
    if (id === DEFAULT) localStorage.removeItem(CHOICE);
    else localStorage.setItem(CHOICE, id);
  } catch {
    // storage unavailable: stays on the default
  }
}

function P() {
  if (!started) {
    started = true;
    try {
      current = chosen().create();
    } catch {
      current = null;
    }
  }
  return current;
}

/**
 * Wait up to `ms` for the provider's script to load. After that the page
 * carries on without syncing; changes made meanwhile are kept in this browser
 * and sync on the next visit.
 */
export const loaded = (ms = 2000) => chosen().load(ms);

/**
 * Another provider than the one in use, opened alongside it (to copy photos
 * out of the place the weaver switched away from). Resolves to null when it
 * can't be loaded here. The provider in use is returned as is.
 */
export async function openProvider(id) {
  if (id === choice()) return P();
  const p = PROVIDERS[id];
  if (!p) return null;
  try {
    await p.load();
    return p.create();
  } catch {
    return null;
  }
}

/** How another provider names itself ("your Google Drive", …). */
export const wordsFor = (id) => PROVIDERS[id]?.words ?? null;

/** True when the provider loaded, so syncing and sign-in are available. */
export const available = () => !!P();

/** The storage provider, or null when it didn't load. */
export const provider = () => P();

/** How to name the weaver's storage ("your Google Drive", "Sign in with Google", …), loaded or not. */
export const words = () => chosen().words;

function readLocal(key) {
  try {
    const raw = localStorage.getItem(ITEM + key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeLocal(key, item) {
  try {
    localStorage.setItem(ITEM + key, JSON.stringify(item));
    return true;
  } catch {
    return false;
  }
}

export function get(key, fallback = undefined) {
  const t = P();
  if (t) return t.get(key, fallback);
  const item = readLocal(key);
  return item && item.value !== null && item.value !== undefined ? item.value : fallback;
}

export function set(key, value) {
  const t = P();
  if (t) return t.set(key, value);
  const prev = readLocal(key);
  writeLocal(key, { value: value ?? null, updatedAt: Math.max(Date.now(), prev ? prev.updatedAt + 1 : 0) });
}

export const remove = (key) => set(key, null);

/** Keys that start with `prefix` and hold a value. */
export function keys(prefix = '') {
  const t = P();
  if (t) return t.keys().filter((k) => k.startsWith(prefix));
  const out = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(ITEM + prefix)) {
        const key = k.slice(ITEM.length);
        const item = readLocal(key);
        if (item && item.value !== null) out.push(key);
      }
    }
  } catch {
    // storage unavailable
  }
  return out;
}

/** fn({key, value, source}); returns an unsubscribe function. */
export function onChange(fn) {
  const t = P();
  return t ? t.onChange(fn) : () => {};
}

/** Wait for the first sync after page load, but never longer than `ms`. */
export function ready(ms = 3000) {
  const t = P();
  if (!t) return Promise.resolve();
  return Promise.race([t.ready(), new Promise((r) => setTimeout(r, ms))]);
}

// ---- one-time move from the old localStorage keys ----

const LEGACY = {
  'loomination.loom': 'loom',
  'loomination.warpPlan': 'warpPlan',
  'loomination.ai': 'ai',
  'loomination.cone': 'cone',
};
const LEGACY_DRAFTS = 'loomination.myDrafts';

/**
 * Move data saved by older versions into the synced store, then remove the old
 * keys. Settings get an old timestamp, so if the weaver already has newer
 * settings in Drive those win; each draft keeps the time it was saved.
 */
export function migrateLegacy() {
  try {
    for (const [oldKey, key] of Object.entries(LEGACY)) {
      const raw = localStorage.getItem(oldKey);
      if (raw === null) continue;
      if (!readLocal(key)) writeLocal(key, { value: JSON.parse(raw), updatedAt: 1 });
      localStorage.removeItem(oldKey);
    }
    const raw = localStorage.getItem(LEGACY_DRAFTS);
    if (raw !== null) {
      const list = JSON.parse(raw);
      if (Array.isArray(list)) {
        for (const entry of list) {
          if (!entry || !entry.id) continue;
          const key = `draft:${entry.id}`;
          if (!readLocal(key)) writeLocal(key, { value: entry, updatedAt: Number(entry.saved) || 1 });
        }
      }
      localStorage.removeItem(LEGACY_DRAFTS);
    }
  } catch {
    // Bad JSON or no storage: leave the old keys where they are.
  }
}
