// Turning projects into documents: the images a sheet needs (drawdown, draft,
// photos as data URLs), printing through the browser's dialog (where "Save as
// PDF" is one of the printers), downloading a standalone .html file, and
// sharing one as a link when the weaver's storage can (their Personal Cloud).

import { toWif } from '../core/wif.js';
import { coverPhoto } from '../core/project.js';
import { paintThumbnail, paintDraft } from './draft-view.js';
import { projectSheetHtml, bookHtml, sheetDocument } from './project-sheet.js';
import { shrinkPhoto, blobToDataUrl } from './photo.js';
import { downloadBlob } from './html.js';
import { slugify } from './slug.js';
import { log } from './debug.js';
import * as sync from './sync.js';

// Drafts bigger than this print as a drawdown only; the full draft (threading,
// tie-up, treadling) would be unreadably small on a page.
const MAX_DRAFT_THREADS = 320;

function drawdownUrl(draft) {
  if (!draft || !draft.numEnds || !draft.numPicks) return null;
  const c = document.createElement('canvas');
  paintThumbnail(c, draft, 480);
  return c.toDataURL('image/png');
}

function draftUrl(draft) {
  if (!draft || !draft.numEnds || draft.numEnds > MAX_DRAFT_THREADS || draft.numPicks > MAX_DRAFT_THREADS) return null;
  const across = draft.numEnds + draft.treadles + 3;
  const cell = Math.max(3, Math.min(10, Math.floor(900 / across)));
  const c = document.createElement('canvas');
  paintDraft(c, draft, { cell, major: 4 });
  return c.toDataURL('image/png');
}

/** The pictures of the draft itself, with the .wif as a data URL (no photos). */
export const draftImages = (draft) => ({ drawdown: drawdownUrl(draft), draft: draftUrl(draft), wif: wifUrl(draft), photos: {} });

const wifUrl = (draft) => (draft ? `data:text/plain;charset=utf-8,${encodeURIComponent(toWif(draft))}` : null);

/**
 * Everything a project's sheet shows. Photos come from Drive (when signed in),
 * redrawn at 1200 px so a book of many projects stays a sensible size.
 * allPhotos false: the cover only. onPhoto(done, total) reports progress.
 */
export async function sheetImages(project, store, { allPhotos = true, onPhoto = () => {}, counter = { done: 0, total: 0 } } = {}) {
  const images = draftImages(project.snapshot?.draft);
  if (!store.signedIn()) return images;
  const list = allPhotos ? project.photos : [coverPhoto(project)].filter(Boolean);
  for (const ph of list) {
    try {
      const blob = await store.photoBlob(ph.file);
      if (blob) images.photos[ph.id] = await blobToDataUrl(await shrinkPhoto(blob, 1200, 0.8));
    } catch (err) {
      log('projects', `photo ${ph.file} left out: ${err?.message ?? err}`);
    }
    counter.done++;
    onPhoto(counter.done, counter.total);
  }
  return images;
}

export const photoCount = (projects, allPhotos) =>
  projects.reduce((n, p) => n + (allPhotos ? p.photos.length : coverPhoto(p) ? 1 : 0), 0);

export async function projectDocument(project, store, opts = {}) {
  const images = await sheetImages(project, store, { ...opts, counter: { done: 0, total: photoCount([project], opts.allPhotos ?? true) } });
  return sheetDocument(project.title || 'Weaving project', projectSheetHtml(project, { images }));
}

export async function bookDocument(projects, store, { title, subtitle, allPhotos = true, onPhoto } = {}) {
  const counter = { done: 0, total: store.signedIn() ? photoCount(projects, allPhotos) : 0 };
  const byId = new Map();
  for (const p of projects) byId.set(p.id, await sheetImages(p, store, { allPhotos, onPhoto, counter }));
  return sheetDocument(title, bookHtml(projects, { title, subtitle, imagesFor: (p) => byId.get(p.id) }));
}

/** Print a standalone document (the browser's dialog offers Save as PDF). */
export function printDocument(html) {
  const frame = document.createElement('iframe');
  frame.setAttribute('aria-hidden', 'true');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;visibility:hidden';
  document.body.append(frame);
  frame.addEventListener('load', () => {
    const w = frame.contentWindow;
    // Let the images decode before the print preview is made.
    const imgs = [...w.document.images];
    Promise.all(imgs.map((img) => (img.decode ? img.decode().catch(() => {}) : null))).then(() => {
      // Some browsers return from print() at once, so remove the frame after
      // printing ends (or after a minute, if afterprint never comes).
      const done = () => setTimeout(() => frame.remove(), 500);
      w.addEventListener('afterprint', done, { once: true });
      setTimeout(() => frame.remove(), 60_000);
      w.focus();
      w.print();
    });
  }, { once: true });
  frame.srcdoc = html;
}

/** True when the weaver's storage can make a public link (and they're signed in). */
export function canShare() {
  const T = sync.provider();
  return !!(T && T.share && T.isSignedIn());
}

/**
 * Put a standalone document in the weaver's storage and return a public link
 * to download it: { url, expiresAt }. Sharing the same thing again replaces
 * the file, so older links get the newer version until they expire.
 */
export async function shareDocument(title, html, { key = '' } = {}) {
  if (!canShare()) throw new Error(`Sharing needs ${sync.words().where}, signed in.`);
  const name = `shared/${slugify(title) || 'weaving-project'}${key ? `-${key}` : ''}.html`;
  return sync.provider().share(name, new Blob([html], { type: 'text/html' }), { contentType: 'text/html' });
}

/** Show a share link in a note, copied to the clipboard when the browser allows. */
export async function showShareLink(note, { url, expiresAt }, what) {
  let copied = false;
  try {
    await navigator.clipboard.writeText(url);
    copied = true;
  } catch {
    // Not allowed here: the weaver can copy it from the note.
  }
  const until = new Date(expiresAt * 1000).toLocaleDateString();
  note.textContent = `Anyone with this link can download ${what} until ${until}${copied ? ' (copied)' : ''}: `;
  const a = document.createElement('a');
  a.href = url;
  a.textContent = url.length > 60 ? `${url.slice(0, 57)}…` : url;
  a.rel = 'noopener';
  a.title = url;
  note.append(a);
}

export function downloadDocument(title, html) {
  downloadBlob(`${slugify(title) || 'weaving-project'}.html`, new Blob([html], { type: 'text/html' }));
}
