// "Save to Google Drive" (or the chosen provider's equivalent) in the site
// header. Signing in keeps My drafts and settings in the weaver's own storage,
// so they follow them to any computer. Signed in, it shows their picture, sync
// status and a menu.

import * as sync from './sync.js';
import { log } from './debug.js';
import { alternatives, switchTo } from './storage-choice.js';
import { onPhotoMove, photoMoveState, signInToSource } from './photo-move.js';

const statusText = (w) => ({
  'signed-out': 'Not signed in',
  syncing: `Saving to ${w.where}…`,
  synced: `Saved in ${w.where}`,
  offline: 'Offline. Changes will save when you reconnect.',
  error: `Couldn't reach ${w.where}. Changes are kept here and will be retried.`,
});

export function mountAccount(header) {
  const T = sync.provider();
  if (!T) return;
  const w = T.words;
  const STATUS_TEXT = statusText(w);

  const box = document.createElement('div');
  box.className = 'ldm-account';
  header.append(box);

  // Data that arrives from Drive while signing in may differ from what this
  // page loaded, so reload once sign-in has synced.
  let sawRemote = false;
  T.onChange((c) => {
    if (c.source === 'remote') sawRemote = true;
  });

  function render() {
    const user = T.user();
    if (!user) {
      box.innerHTML = '<button type="button" class="ldm-account-signin"></button>';
      const btn = box.querySelector('button');
      btn.textContent = w.save;
      btn.title = `Keep your saved drafts and settings in ${w.where.replace(/^your /, 'your own ')}, so they follow you to any computer.`;
      btn.addEventListener('click', signIn);
      for (const other of alternatives()) {
        const alt = document.createElement('button');
        alt.type = 'button';
        alt.className = 'ldm-account-other';
        alt.textContent = `or ${other.words.name}`;
        alt.title = `Keep your work in ${other.words.where} instead`;
        alt.addEventListener('click', () => offerSwitch(other));
        box.append(alt);
      }
      return;
    }
    box.innerHTML = `<details>
        <summary title="Your account"><img alt="" referrerpolicy="no-referrer" width="28" height="28"><span class="ldm-account-dot"></span></summary>
        <div class="ldm-account-menu">
          <strong class="ldm-account-name"></strong>
          <small class="ldm-account-email"></small>
          <small class="ldm-account-status"></small>
          <small class="ldm-account-photos" hidden></small>
          <a target="_blank" rel="noopener">Manage your saved data</a>
          <span data-switch></span>
          <button type="button" data-signout>Sign out</button>
        </div>
      </details>`;
    const manage = box.querySelector('.ldm-account-menu a');
    if (w.manageUrl) manage.href = w.manageUrl;
    else manage.remove();
    box.querySelector('img').src = T.pictureUrl(56);
    box.querySelector('.ldm-account-name').textContent = user.name || user.email;
    box.querySelector('.ldm-account-email').textContent = user.name ? user.email : '';
    box.querySelector('[data-signout]').addEventListener('click', signOut);
    const switches = box.querySelector('[data-switch]');
    for (const other of alternatives()) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = `Use ${other.words.where.replace(/^your /, 'my ')} instead`;
      b.addEventListener('click', () => offerSwitch(other));
      switches.before(b);
    }
    switches.remove();
    showStatus(T.status());
    showPhotoMove(photoMoveState());
  }

  // Photos coming over from the place the weaver switched away from.
  function showPhotoMove(s) {
    const el = box.querySelector('.ldm-account-photos');
    if (!el) return;
    el.hidden = !s;
    if (!s) return;
    const from = sync.wordsFor(s.from) ?? { where: 'the old place', name: 'the old place' };
    const count = `${s.total} photo file${s.total === 1 ? '' : 's'}`;
    if (s.waiting === 'source') {
      el.textContent = `${count} are still in ${from.where}. `;
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = `Sign in to ${from.name} to bring them over`;
      b.addEventListener('click', () => {
        const done = () => { b.disabled = false; };
        b.disabled = true;
        signInToSource().then(done, (err) => {
          done();
          if (err && !['cancelled', 'timeout'].includes(err.code)) alert(err.message || 'Sign-in did not finish.');
        });
      });
      el.append(b);
    } else if (s.error) {
      el.textContent = `Copied ${s.done} of ${s.total} photo files from ${from.where}. ${s.error}`;
    } else if (!s.waiting) {
      el.textContent = `Copying photos from ${from.where}: ${s.done} of ${s.total}…`;
    } else {
      el.hidden = true;
    }
  }

  onPhotoMove(showPhotoMove);

  // Keep the weaver's work somewhere else from now on (see storage-choice.js).
  function offerSwitch(other) {
    const ok = confirm(
      `Keep your drafts, projects and settings in ${other.words.where} instead of ${w.where}?\n\n` +
        `What's in this browser comes along and is saved there once you sign in, ` +
        `and your project photos are copied over from ${w.where}.`,
    );
    if (ok) switchTo(other.id);
  }

  function showStatus(s) {
    box.dataset.status = s;
    const el = box.querySelector('.ldm-account-status');
    if (el) el.textContent = STATUS_TEXT[s] || '';
  }

  async function signIn() {
    const btn = box.querySelector('button');
    btn.disabled = true;
    btn.textContent = 'Signing in…';
    btn.classList.add('ldm-working');
    // If the weaver closes the sign-in window, let them try again.
    const retry = setTimeout(() => {
      if (!T.user()) render();
    }, 4000);
    sawRemote = false;
    try {
      await T.signIn();
      clearTimeout(retry);
      if (sawRemote) {
        log('sync', `signed in; reloading to show the data from ${w.name}`);
        location.reload();
      }
      else render();
    } catch (err) {
      clearTimeout(retry);
      render();
      if (err && !['cancelled', 'timeout'].includes(err.code)) alert(err.message || 'Sign-in did not finish.');
    }
  }

  async function signOut() {
    if (!confirm(`Sign out? Your drafts and settings stay in ${w.where}, and are removed from this browser.`)) return;
    await T.signOut();
    location.reload();
  }

  T.onAuthChange(render);
  T.onStatus(showStatus);
  render();
}
