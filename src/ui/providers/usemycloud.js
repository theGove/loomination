// UseMyCloud: the weaver's own Personal Cloud, a small server in their own free
// Cloudflare account (https://github.com/availabooks/useMyCloud). Opt-in; see
// providers/teather.js for the shape every provider has.
//
// Settings live in the hub's "settings" collection as {value, updatedAt} and
// are mirrored in this browser (umc:i:<key>), so reads are instant and changes
// made offline go up later; the newest updatedAt wins, as with Teather.
// Files go to the hub's File Vault under the same names Teather uses.

import { createCloud, normalizeHubUrl } from '../../vendor/usemycloud.js';

export const id = 'usemycloud';

const ITEM = 'umc:i:'; // {value, updatedAt}
const DIRTY = 'umc:dirty'; // keys changed here that haven't reached the hub
const ETAGS = 'umc:etags'; // file name -> {modifiedTime, etag} as last seen
const HUB = 'loomination.umc.hub'; // the hub address, kept after signing out
const SCOPES = ['data', 'files'];
const COLLECTION = 'settings';
const AI_MODEL = '@cf/meta/llama-3.1-8b-instruct'; // the hub's small built-in text model

let active = null; // the cloud of the provider made on this page, for words.manageUrl

/** How this provider is named in the site's own words. */
export const words = {
  name: 'Personal Cloud',
  where: 'your Personal Cloud',
  save: 'Save to my Personal Cloud',
  signIn: 'Connect my Personal Cloud',
  service: 'Your Personal Cloud',
  get manageUrl() {
    return active?.hub ? `${active.hub}/` : null;
  },
};

/** Nothing to wait for: the SDK is part of the site. */
export const load = () => Promise.resolve();

// Hub keys allow only A-Z a-z 0-9 . _ ~ -, so "loom:abc" is kept as "loom~3Aabc".
export const encodeKey = (key) =>
  encodeURIComponent(key)
    .replace(/[!'()*~]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%/g, '~');
export const decodeKey = (name) => decodeURIComponent(name.replace(/~/g, '%'));

const seconds = (time) => Math.floor(Date.parse(time) / 1000);

const ICON = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 28 28"><rect width="28" height="28" fill="#5b6f8a"/>' +
    '<path d="M9 19h10.5a3.5 3.5 0 0 0 .4-7 5 5 0 0 0-9.6 1.2A3 3 0 0 0 9 19z" fill="#fff"/></svg>',
)}`;

function storageOf(storage) {
  const s = storage ?? (() => {
    try {
      return globalThis.localStorage ?? null;
    } catch {
      return null;
    }
  })();
  const read = (k, fallback) => {
    try {
      const raw = s?.getItem(k);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  };
  const write = (k, v) => {
    try {
      if (v === undefined) s?.removeItem(k);
      else s?.setItem(k, JSON.stringify(v));
      return true;
    } catch {
      return false;
    }
  };
  const keys = () => {
    const out = [];
    try {
      for (let i = 0; i < (s?.length ?? 0); i++) out.push(s.key(i));
    } catch {
      /* storage unavailable */
    }
    return out.filter(Boolean);
  };
  return { read, write, keys };
}

/**
 * @param {object} [o]
 * @param {object} [o.cloud]     an SDK cloud (tests pass a fake)
 * @param {Storage} [o.storage]  this browser's storage (default localStorage)
 * @param {Function} [o.askHub]  resolves to the hub address typed by the weaver
 * @param {number} [o.pushDelay] ms to batch setting changes before sending them
 */
export function create({ cloud = createCloud(), storage, askHub = askHubDialog, pushDelay = 3000 } = {}) {
  const store = storageOf(storage);
  active = cloud;

  const changeFns = new Set();
  const authFns = new Set();
  const statusFns = new Set();
  const emit = (fns, arg) => {
    for (const fn of fns) {
      try {
        fn(arg);
      } catch (err) {
        console.error(err);
      }
    }
  };

  // ---- status ----
  let status = cloud.isConnected() ? 'synced' : 'signed-out';
  const setStatus = (s) => {
    if (s === status) return;
    status = s;
    emit(statusFns, s);
  };
  const failed = (err) => setStatus(err?.code === 'network_error' ? 'offline' : 'error');

  const user = () => (cloud.isConnected() ? { name: 'Personal Cloud', email: new URL(cloud.hub).host } : null);
  cloud.onChange(({ connected }) => {
    if (!connected) setStatus('signed-out');
    emit(authFns, user());
  });

  // ---- settings ----
  const readItem = (key) => store.read(ITEM + key, null);
  const dirty = () => new Set(store.read(DIRTY, []));
  const saveDirty = (set) => store.write(DIRTY, set.size ? [...set] : undefined);
  const markDirty = (key) => saveDirty(dirty().add(key));
  const localKeys = () => store.keys().filter((k) => k.startsWith(ITEM)).map((k) => k.slice(ITEM.length));

  let timer = null;
  function schedulePush() {
    if (!cloud.isConnected()) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      push().catch(failed);
    }, pushDelay);
  }

  async function push() {
    const keys = dirty();
    if (!keys.size || !cloud.isConnected()) return;
    setStatus('syncing');
    for (const key of keys) {
      const item = readItem(key);
      if (item) await cloud.data.put(COLLECTION, encodeKey(key), item);
      const now = dirty();
      // Only clear it if it wasn't changed again while sending.
      if (readItem(key)?.updatedAt === item?.updatedAt) now.delete(key);
      saveDirty(now);
    }
    setStatus('synced');
  }

  async function pull() {
    const remote = await cloud.data.listAll(COLLECTION);
    const seen = new Set();
    for (const r of remote) {
      let key;
      try {
        key = decodeKey(r.key);
      } catch {
        continue;
      }
      const item = r.value;
      if (!item || typeof item.updatedAt !== 'number') continue;
      seen.add(key);
      const local = readItem(key);
      if (!local || item.updatedAt > local.updatedAt) {
        store.write(ITEM + key, { value: item.value ?? null, updatedAt: item.updatedAt });
        const d = dirty();
        d.delete(key);
        saveDirty(d);
        emit(changeFns, { key, value: item.value ?? null, source: 'remote' });
      } else if (local.updatedAt > item.updatedAt) {
        markDirty(key);
      }
    }
    // Settings made here before connecting (or on another provider) go up too.
    for (const key of localKeys()) if (!seen.has(key)) markDirty(key);
  }

  let syncing = null;
  function syncNow() {
    if (!cloud.isConnected()) return Promise.resolve();
    if (!syncing) {
      setStatus('syncing');
      syncing = (async () => {
        try {
          await pull();
          await push();
          setStatus('synced');
        } catch (err) {
          failed(err);
        } finally {
          syncing = null;
        }
      })();
    }
    return syncing;
  }

  const first = syncNow();
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') syncNow();
    });
  }

  // ---- files ----
  const etags = () => store.read(ETAGS, {});
  const remember = (name, info) => {
    const all = etags();
    if (info) all[name] = info;
    else delete all[name];
    store.write(ETAGS, Object.keys(all).length ? all : undefined);
  };
  async function current(name) {
    const page = await cloud.files.list({ prefix: name, limit: 10 });
    return page.files.find((f) => f.path === name) ?? null;
  }
  const preconditionFailed = () =>
    Object.assign(new Error('The file changed since this browser read it.'), { status: 412, code: 'precondition_failed' });

  const files = {
    /** The top level of the folder only, like Teather. */
    async list() {
      const all = await cloud.files.listAll();
      const known = {};
      for (const f of all) known[f.path] = { modifiedTime: f.uploaded, etag: f.etag };
      store.write(ETAGS, Object.keys(known).length ? known : undefined);
      return all.filter((f) => !f.path.includes('/')).map((f) => ({ name: f.path, modifiedTime: f.uploaded }));
    },
    get: (name) => cloud.files.get(name),
    /**
     * ifUnmodifiedSince (an HTTP date) refuses with 412 when the file changed
     * since then. It's turned into an exact If-Match on the version this
     * browser saw, so two devices saving at once can't both win.
     */
    async put(name, data, { contentType, ifUnmodifiedSince } = {}) {
      let ifMatch;
      if (ifUnmodifiedSince) {
        const since = seconds(ifUnmodifiedSince);
        let seen = etags()[name];
        if (!seen || seconds(seen.modifiedTime) !== since) {
          const now = await current(name);
          if (now && seconds(now.uploaded) > since) throw preconditionFailed();
          seen = now ? { modifiedTime: now.uploaded, etag: now.etag } : null;
        }
        ifMatch = seen?.etag;
      }
      let r;
      try {
        r = await cloud.files.put(name, data, { contentType, ifMatch });
      } catch (err) {
        // The version we expected is gone because the file was deleted: just write it.
        if (err?.status === 412 && ifMatch && !(await current(name))) r = await cloud.files.put(name, data, { contentType, ifNoneMatch: '*' });
        else throw err;
      }
      remember(name, { modifiedTime: r.uploaded, etag: r.etag });
      return { name, modifiedTime: r.uploaded };
    },
    async remove(name) {
      await cloud.files.remove(name);
      remember(name, null);
    },
  };

  // ---- sign-in ----
  function connectTo(hub) {
    return cloud.connect({ hub, scopes: SCOPES }).then(
      async () => {
        try {
          store.write(HUB, cloud.hub);
        } catch {
          /* ignore */
        }
        await syncNow();
        return user();
      },
      (err) => {
        // Closing the window or saying no isn't an error worth an alert.
        if (['popup_closed', 'denied'].includes(err?.code)) err.code = 'cancelled';
        throw err;
      },
    );
  }

  return {
    id,
    words,
    isSignedIn: () => cloud.isConnected(),
    user,
    pictureUrl: () => ICON,
    status: () => status,
    onStatus: (fn) => (statusFns.add(fn), () => statusFns.delete(fn)),
    onAuthChange: (fn) => (authFns.add(fn), () => authFns.delete(fn)),
    /** Must be called from a click: the hub's consent window opens straight away. */
    signIn() {
      const hub = store.read(HUB, null);
      if (hub) {
        // If it doesn't work out (moved, mistyped, closed), ask for the address next time.
        return connectTo(hub).catch((err) => {
          store.write(HUB, undefined);
          throw err;
        });
      }
      // The first time, ask for the address; the dialog connects from its own click.
      return askHub(connectTo).then((typed) => {
        if (!typed) throw Object.assign(new Error('Cancelled'), { code: 'cancelled' });
        return typed.connected;
      });
    },
    async signOut() {
      clearTimeout(timer);
      // Send what's waiting first, or the last few seconds of changes would be lost.
      await push().catch(failed);
      cloud.disconnect();
      // Like Teather: the weaver's data stays in their cloud and leaves this browser.
      // Anything that couldn't be sent (offline) stays, and goes up at the next sign-in.
      const unsent = dirty();
      for (const k of store.keys()) if (k.startsWith(ITEM) && !unsent.has(k.slice(ITEM.length))) store.write(k, undefined);
      store.write(ETAGS, undefined);
    },

    get: (key, fallback) => {
      const item = readItem(key);
      return item && item.value !== null && item.value !== undefined ? item.value : fallback;
    },
    set(key, value) {
      const prev = readItem(key);
      const item = { value: value ?? null, updatedAt: Math.max(Date.now(), prev ? prev.updatedAt + 1 : 0) };
      store.write(ITEM + key, item);
      markDirty(key);
      emit(changeFns, { key, value: item.value, source: 'local' });
      schedulePush();
    },
    keys: () => localKeys().filter((k) => readItem(k)?.value !== null),
    onChange: (fn) => (changeFns.add(fn), () => changeFns.delete(fn)),
    ready: () => first,
    /**
     * Store a file and make a public download link for it (60 s to 30 days).
     * Only some providers can do this; views check for it before offering.
     */
    async share(name, data, { contentType, expiresIn = 30 * 86400 } = {}) {
      await cloud.files.put(name, data, { contentType });
      return cloud.files.share(name, { expiresIn });
    },
    /**
     * Make sure this site may use the hub's AI. Call it straight from a click:
     * if the weaver hasn't allowed AI yet, the consent window opens now.
     */
    allowAi() {
      if (!cloud.isConnected()) return Promise.reject(Object.assign(new Error('Sign in first.'), { code: 'not_connected' }));
      if (cloud.scopes.includes('ai')) return Promise.resolve();
      return cloud.connect({ hub: cloud.hub, scopes: [...SCOPES, 'ai'] }).then(
        () => undefined,
        (err) => {
          if (['popup_closed', 'denied'].includes(err?.code)) err.code = 'cancelled';
          throw err;
        },
      );
    },
    /** Ask the hub's built-in AI; resolves to its answer as text. */
    async ask(prompt, { maxTokens = 1024 } = {}) {
      const r = await cloud.ai.run(AI_MODEL, { messages: [{ role: 'user', content: prompt }], max_tokens: maxTokens });
      return String(r?.result?.response ?? '');
    },
    /** Send waiting setting changes now (e.g. before leaving the page). */
    flush: () => push().catch(failed),
    /** Fetch newer settings from the hub and send this browser's. */
    syncNow,
    files,
  };
}

/**
 * Ask for the Personal Cloud's address in a small dialog. Its Connect button
 * opens the hub's consent window from the weaver's own click (browsers block
 * pop-ups opened any other way). Resolves to { connected: connect(hub) } or null.
 */
function askHubDialog(connect) {
  return new Promise((resolve) => {
    const dlg = document.createElement('dialog');
    dlg.className = 'ldm ldm-umc-dialog';
    dlg.innerHTML = `<form method="dialog">
        <h2>Connect your Personal Cloud</h2>
        <p>Your Personal Cloud is your own small server, set up with UseMyCloud. Loomination keeps your drafts, projects, photos and settings there.</p>
        <label class="ldm-field">Its address <input name="hub" type="text" inputmode="url" autocomplete="url" spellcheck="false"
          placeholder="usemycloud-hub.yourname.workers.dev" required></label>
        <p class="ldm-hint" data-err role="alert"></p>
        <div class="ldm-row">
          <button type="submit" class="ldm-primary" value="connect">Connect</button>
          <button type="button" value="cancel" data-cancel>Cancel</button>
        </div>
      </form>`;
    document.body.append(dlg);
    const input = dlg.querySelector('input');
    const err = dlg.querySelector('[data-err]');
    const close = (result) => {
      dlg.close();
      dlg.remove();
      resolve(result);
    };
    dlg.querySelector('[data-cancel]').addEventListener('click', () => close(null));
    dlg.addEventListener('cancel', () => close(null));
    dlg.querySelector('form').addEventListener('submit', (ev) => {
      ev.preventDefault();
      const hub = normalizeHubUrl(input.value);
      if (!hub) {
        err.textContent = 'That doesn’t look like an address. It usually ends in .workers.dev.';
        return;
      }
      // Still inside the weaver's click: open the consent window now.
      close({ connected: connect(hub) });
    });
    dlg.showModal();
    input.focus();
  });
}
