// Bringing project photos along when a weaver switches where their work is kept
// (Google Drive <-> their Personal Cloud). Projects and drafts move as part of
// the switch, because this browser holds them; photos live only in the old
// place, so they're copied file by file once the weaver is signed in to the new
// one. The old place needs to be signed in too: switching doesn't sign out of
// it, and the account menu offers to sign in there if it isn't.
//
// The plan survives reloads: { from, names: [photo file names still to copy] }.

import * as sync from './sync.js';
import { log } from './debug.js';

const KEY = 'loomination.photoMove';
const PROJECTS = 'loomination.myProjects.';

const read = (storage) => {
  try {
    const v = JSON.parse(storage.getItem(KEY) || 'null');
    return v && typeof v.from === 'string' && Array.isArray(v.names) ? v : null;
  } catch {
    return null;
  }
};
const write = (storage, plan) => {
  try {
    if (plan && plan.names.length) storage.setItem(KEY, JSON.stringify(plan));
    else storage.removeItem(KEY);
  } catch {
    /* storage unavailable: the copy just won't resume */
  }
};

/** Photo file names (full size and thumbnail) used by the projects in this browser. */
export function localPhotoNames(storage = localStorage) {
  const names = new Set();
  for (let i = 0; i < storage.length; i++) {
    const k = storage.key(i);
    if (!k || !k.startsWith(PROJECTS)) continue;
    try {
      const e = JSON.parse(storage.getItem(k));
      if (!e || e.deleted || !e.project) continue;
      for (const ph of e.project.photos ?? []) {
        if (ph?.file) names.add(ph.file);
        if (ph?.thumb) names.add(ph.thumb);
      }
    } catch {
      /* skip a bad entry */
    }
  }
  return [...names].sort();
}

/**
 * Called by the switch, before the page reloads on the new provider: remember
 * which photos to copy, and from where. Switching back before a copy finished
 * drops it, since the photos it hadn't copied are still in that place.
 */
export function planPhotoMove(from, to, storage = localStorage) {
  const before = read(storage);
  if (before && before.from === to) write(storage, null);
  const names = localPhotoNames(storage);
  if (names.length) write(storage, { from, names });
  return names.length;
}

/** The plan waiting to run, or null. */
export const pendingPhotoMove = (storage = localStorage) => read(storage);

/**
 * Copy what's left of the plan from `source` to `target` (provider objects).
 * Photos the target already has are skipped; ones the source no longer has are
 * dropped. Anything that fails stays in the plan for next time.
 * Returns { copied, skipped, missing, left }.
 */
export async function copyPhotos({ source, target, storage = localStorage, onProgress = () => {} }) {
  const plan = read(storage);
  if (!plan) return { copied: 0, skipped: 0, missing: 0, left: 0 };
  const total = plan.names.length;
  const have = new Set();
  try {
    // Teather lists only the top level, so a miss here just means "copy it".
    for (const f of await target.files.list()) have.add(f.name);
  } catch {
    /* can't tell: copy everything */
  }
  const left = [];
  let copied = 0;
  let skipped = 0;
  let missing = 0;
  for (const [i, name] of plan.names.entries()) {
    onProgress({ done: i, total });
    if (have.has(name)) {
      skipped++;
      continue;
    }
    try {
      const blob = await source.files.get(name);
      await target.files.put(name, blob, { contentType: blob?.type || 'image/jpeg' });
      copied++;
    } catch (err) {
      if (err?.status === 404) {
        missing++; // gone from the old place too: nothing to copy
      } else {
        left.push(name);
        log('photos', `could not copy ${name}: ${err?.message ?? err}`);
      }
    }
    // Save progress as we go, so a closed tab doesn't start over.
    write(storage, { from: plan.from, names: [...left, ...plan.names.slice(i + 1)] });
  }
  onProgress({ done: total, total });
  return { copied, skipped, missing, left: left.length };
}

// ---- running it on the site ----

let state = null; // { from, total, done, waiting: 'source'|'target'|null, error }
const fns = new Set();
const emit = () => fns.forEach((fn) => fn(state));

/** fn(state) whenever the copy's progress changes; state is null when nothing is waiting. */
export function onPhotoMove(fn) {
  fns.add(fn);
  return () => fns.delete(fn);
}
export const photoMoveState = () => state;

let running = null;
const sources = new Map(); // provider id -> Promise<provider|null>, opened once per page
const openSource = (id) => {
  if (!sources.has(id)) sources.set(id, sync.openProvider(id));
  return sources.get(id);
};
let readySource = null; // the opened source, for signing in from a click

/** Copy the waiting photos if both places are signed in. Safe to call often. */
export function resumePhotoMove() {
  if (running) return running;
  running = (async () => {
    const plan = read(localStorage);
    if (!plan) {
      state = null;
      return emit();
    }
    state = { from: plan.from, total: plan.names.length, done: 0, waiting: null, error: null };
    const target = sync.provider();
    if (!target?.isSignedIn()) {
      state.waiting = 'target';
      return emit();
    }
    const source = await openSource(plan.from);
    readySource = source;
    if (!source?.isSignedIn()) {
      state.waiting = 'source';
      return emit();
    }
    emit();
    log('photos', `copying ${plan.names.length} photo files from ${plan.from}`);
    const r = await copyPhotos({
      source,
      target,
      onProgress: ({ done }) => {
        state.done = done;
        emit();
      },
    });
    log('photos', `copied ${r.copied}, already there ${r.skipped}, missing ${r.missing}, left ${r.left}`);
    state = r.left ? { ...state, done: state.total - r.left, error: 'Some photos could not be copied yet; they will be tried again next time.' } : null;
    emit();
  })().finally(() => {
    running = null;
  });
  return running;
}

/**
 * Sign in to the place the photos are coming from, then copy them. Call it
 * from a click (it may open a sign-in window).
 */
export function signInToSource() {
  const plan = read(localStorage);
  if (!plan) return Promise.resolve();
  // resumePhotoMove opened it already, so the sign-in window opens straight from the click.
  const source = readySource;
  if (!source) {
    return Promise.reject(new Error(`${sync.wordsFor(plan.from)?.name ?? 'The old place'} can't be reached right now. Reload the page and try again.`));
  }
  const signedIn = source.isSignedIn() ? Promise.resolve() : source.signIn();
  return signedIn.then(() => resumePhotoMove());
}
