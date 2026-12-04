// Changing where a weaver's work is kept (Google Drive or their Personal Cloud).
//
// Everything this browser holds comes along: settings are copied into the new
// provider's local format, and every draft and project is marked to be
// uploaded to the new place on the next visit. Photos are only in the old place
// (projects hold their file names), so they're copied over afterwards, once the
// weaver is signed in to the new one (see photo-move.js).

import * as sync from './sync.js';
import { planPhotoMove } from './photo-move.js';

const SETTINGS = { teather: 'teather:i:', usemycloud: 'umc:i:' };
const ENTRIES = ['loomination.myProjects.', 'loomination.myDrafts.'];

function storageKeys(storage) {
  const out = [];
  for (let i = 0; i < storage.length; i++) out.push(storage.key(i));
  return out.filter(Boolean);
}

const parse = (raw) => {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
};

/** Copy settings from one provider's local items to another's; the newer copy of each wins. */
export function copySettings(from, to, storage = localStorage) {
  const src = SETTINGS[from];
  const dst = SETTINGS[to];
  if (!src || !dst || src === dst) return 0;
  let n = 0;
  for (const k of storageKeys(storage)) {
    if (!k.startsWith(src)) continue;
    const item = parse(storage.getItem(k));
    if (!item || typeof item.updatedAt !== 'number') continue;
    const target = dst + k.slice(src.length);
    const have = parse(storage.getItem(target));
    if (have && have.updatedAt >= item.updatedAt) continue;
    storage.setItem(target, JSON.stringify(item));
    n++;
  }
  return n;
}

/**
 * Mark every draft and project in this browser to be uploaded again. Their
 * file names and versions belong to the old place, so they're forgotten.
 */
export function markForUpload(storage = localStorage) {
  let n = 0;
  for (const k of storageKeys(storage)) {
    if (!ENTRIES.some((p) => k.startsWith(p))) continue;
    const e = parse(storage.getItem(k));
    if (!e || !e.id) continue;
    if (e.deleted) {
      storage.removeItem(k); // its file is in the old place; nothing to delete in the new one
      continue;
    }
    storage.setItem(k, JSON.stringify({ ...e, file: null, pending: true, ...(e.trash ? { trash: [] } : {}) }));
    n++;
  }
  return n;
}

// Providers not offered yet. A browser already using one keeps working and can
// still switch back to Google Drive. Remove an id here to offer it again.
const HIDDEN = new Set(['usemycloud']);

/** The providers a weaver could switch to from here. */
export const alternatives = () => sync.providers().filter((p) => p.id !== sync.choice() && !HIDDEN.has(p.id));

/** Switch this browser to another provider, bringing its data along, and reload. */
export function switchTo(id, { storage = localStorage, reload = () => location.reload() } = {}) {
  const from = sync.choice();
  if (id === from) return;
  copySettings(from, id, storage);
  planPhotoMove(from, id, storage);
  markForUpload(storage);
  sync.setChoice(id);
  reload();
}
