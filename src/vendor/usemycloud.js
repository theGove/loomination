// Vendored from useMyCloud packages/client-sdk/usemycloud.js at commit 7c0c52c.
// Update by copying the file again; don't edit it here.

// usemycloud.js — zero-dependency browser SDK for UseMyCloud Personal Hubs.
//
//   import { createCloud } from './usemycloud.js';
//   const cloud = createCloud();
//   button.onclick = () => cloud.connect({ hub: 'usemycloud-hub.alex.workers.dev', scopes: ['data', 'files'] });
//   await cloud.data.put('notes', 'today', { text: 'hi' });
//   await cloud.files.put('photos/cat.jpg', blob, { contentType: 'image/jpeg' });
//
// A site only ever sees what it stored itself: the hub scopes every call to the
// token's origin. The token is kept in this site's localStorage and lasts until
// the hub's owner removes the site (calls then fail with 401 and the SDK forgets it).

const STORAGE_KEY = 'usemycloud';

export class UseMyCloudError extends Error {
  constructor(status, code, message) {
    super(message || code);
    this.name = 'UseMyCloudError';
    this.status = status;
    this.code = code;
  }
}

/** Accepts "usemycloud-hub.alex.workers.dev", "https://…/anything" and returns the hub origin, or null. */
export function normalizeHubUrl(input) {
  const s = String(input || '').trim();
  if (!s) return null;
  let u;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(s) ? s : `https://${s}`);
  } catch {
    return null;
  }
  const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) return null;
  return u.origin;
}

function safeStorage(storage) {
  return {
    read() {
      try {
        const raw = storage?.getItem(STORAGE_KEY);
        return raw ? JSON.parse(raw) : null;
      } catch {
        return null;
      }
    },
    write(value) {
      try {
        if (value) storage?.setItem(STORAGE_KEY, JSON.stringify(value));
        else storage?.removeItem(STORAGE_KEY);
      } catch {
        /* private mode etc.: the connection just won't survive a reload */
      }
    },
  };
}

const enc = encodeURIComponent;
const encPath = (path) => String(path).split('/').map(enc).join('/');
const query = (params) => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') q.set(k, String(v));
  const s = q.toString();
  return s ? `?${s}` : '';
};

/**
 * @param {object} [options]
 * @param {Storage} [options.storage]  where the connection is remembered (default localStorage)
 * @param {Window}  [options.window]   for connect() popups (default globalThis)
 * @param {Function} [options.fetch]   (default globalThis.fetch)
 */
export function createCloud(options = {}) {
  const win = options.window ?? globalThis;
  const doFetch = options.fetch ?? ((...a) => globalThis.fetch(...a));
  const store = safeStorage(options.storage ?? (() => {
    try {
      return globalThis.localStorage;
    } catch {
      return null;
    }
  })());
  let conn = store.read(); // { hub, token, scopes }
  const listeners = new Set();

  function setConnection(next) {
    conn = next;
    store.write(next);
    for (const fn of listeners) {
      try {
        fn(next ? { connected: true, hub: next.hub, scopes: next.scopes } : { connected: false });
      } catch (err) {
        console.error(err);
      }
    }
  }

  async function request(method, path, { body, headers = {}, raw = false } = {}) {
    if (!conn) throw new UseMyCloudError(401, 'not_connected', 'Connect to a personal cloud first.');
    const init = { method, headers: { Authorization: `Bearer ${conn.token}`, ...headers } };
    if (body !== undefined) init.body = body;
    let res;
    try {
      res = await doFetch(conn.hub + path, init);
    } catch (err) {
      throw new UseMyCloudError(0, 'network_error', err?.message || 'Could not reach your personal cloud.');
    }
    if (res.ok) return raw ? res : res.json();
    let info = {};
    try {
      info = await res.json();
    } catch {
      /* not JSON */
    }
    if (res.status === 401) setConnection(null);
    throw new UseMyCloudError(res.status, info.error || `http_${res.status}`, info.message);
  }

  const jsonBody = (value) => ({ body: JSON.stringify(value), headers: { 'Content-Type': 'application/json' } });

  async function collectAll(pageFn, pick, nextOf) {
    const out = [];
    let next;
    do {
      const page = await pageFn(next);
      out.push(...pick(page));
      next = nextOf(page);
    } while (next);
    return out;
  }

  const data = {
    /** @returns {Promise<{key, value, updatedAt} | null>} */
    async get(collection, key) {
      try {
        return await request('GET', `/api/v1/data/${enc(collection)}/${enc(key)}`);
      } catch (err) {
        if (err.status === 404) return null;
        throw err;
      }
    },
    /** @returns {Promise<{key, updatedAt}>} updatedAt is Unix seconds. */
    put(collection, key, value) {
      return request('PUT', `/api/v1/data/${enc(collection)}/${enc(key)}`, jsonBody(value));
    },
    remove(collection, key) {
      return request('DELETE', `/api/v1/data/${enc(collection)}/${enc(key)}`);
    },
    /** One page: { items: [{key, value, updatedAt}], next } */
    list(collection, { prefix, after, limit } = {}) {
      return request('GET', `/api/v1/data/${enc(collection)}${query({ prefix, after, limit })}`);
    },
    /** Every item in the collection (follows pages). */
    listAll(collection, { prefix } = {}) {
      return collectAll(
        (after) => data.list(collection, { prefix, after, limit: 1000 }),
        (p) => p.items,
        (p) => p.next,
      );
    },
  };

  const files = {
    /** One page: { files: [{path, size, uploaded, etag}], cursor } */
    list({ prefix, cursor, limit } = {}) {
      return request('GET', `/api/v1/files${query({ prefix, cursor, limit })}`);
    },
    listAll({ prefix } = {}) {
      return collectAll(
        (cursor) => files.list({ prefix, cursor, limit: 1000 }),
        (p) => p.files,
        (p) => p.cursor,
      );
    },
    /** The raw Response (headers include ETag and Content-Type). Throws 404 when missing. */
    fetch(path) {
      return request('GET', `/api/v1/files/${encPath(path)}`, { raw: true });
    },
    /** @returns {Promise<Blob>} */
    async get(path) {
      return (await files.fetch(path)).blob();
    },
    /**
     * Upload a string, Blob, ArrayBuffer or typed array (not a stream: the hub needs a Content-Length).
     * ifMatch: only overwrite that etag (412 otherwise). ifNoneMatch: '*' to only create.
     * @returns {Promise<{path, size, etag, uploaded}>}  uploaded is an ISO time, as in list()
     */
    put(path, content, { contentType, ifMatch, ifNoneMatch } = {}) {
      if (content && typeof content.getReader === 'function') {
        throw new UseMyCloudError(400, 'stream_not_supported', 'Pass a Blob, string or ArrayBuffer, not a stream.');
      }
      const headers = {};
      const type = contentType || (typeof Blob !== 'undefined' && content instanceof Blob && content.type) || '';
      if (type) headers['Content-Type'] = type;
      if (ifMatch) headers['If-Match'] = ifMatch;
      if (ifNoneMatch) headers['If-None-Match'] = ifNoneMatch;
      return request('PUT', `/api/v1/files/${encPath(path)}`, { body: content, headers });
    },
    remove(path) {
      return request('DELETE', `/api/v1/files/${encPath(path)}`);
    },
    /** A public, expiring download link. expiresIn is seconds (60 s – 30 days, default 7 days). */
    share(path, { expiresIn } = {}) {
      return request('POST', '/api/v1/share', jsonBody({ path, expiresIn }));
    },
  };

  const ai = {
    async models() {
      return (await request('GET', '/api/v1/ai')).models;
    },
    /** input: { prompt } or { messages: [{role, content}] } for text models; { text } for embeddings. */
    run(model, input) {
      return request('POST', '/api/v1/ai', jsonBody({ model, input }));
    },
  };

  /**
   * Opens the hub's consent popup. Call it straight from a click handler:
   * the popup must open before any await or browsers will block it.
   * @returns {Promise<{hub, scopes}>}
   */
  function connect({ hub, scopes = ['data'] } = {}) {
    const hubOrigin = normalizeHubUrl(hub ?? conn?.hub);
    if (!hubOrigin) return Promise.reject(new UseMyCloudError(400, 'invalid_hub', 'That does not look like a personal cloud address.'));
    const url = `${hubOrigin}/connect${query({ origin: win.location.origin, scopes: scopes.join(',') })}`;
    const popup = win.open(url, 'usemycloud-connect', 'popup,width=480,height=640');
    if (!popup) return Promise.reject(new UseMyCloudError(0, 'popup_blocked', 'Allow pop-ups for this site, then try again.'));

    return new Promise((resolve, reject) => {
      let done = false;
      const finish = (fn, value) => {
        if (done) return;
        done = true;
        win.removeEventListener('message', onMessage);
        win.clearInterval(timer);
        fn(value);
      };
      function onMessage(event) {
        if (event.origin !== hubOrigin || event.source !== popup) return;
        const msg = event.data || {};
        if (msg.type === 'usemycloud:connected' && typeof msg.token === 'string') {
          setConnection({ hub: hubOrigin, token: msg.token, scopes: msg.scopes || scopes });
          finish(resolve, { hub: hubOrigin, scopes: msg.scopes || scopes });
        } else if (msg.type === 'usemycloud:denied') {
          finish(reject, new UseMyCloudError(403, 'denied', 'Access was not allowed.'));
        }
      }
      // The popup can't always tell us it closed (e.g. the user shut the window).
      // It also closes itself right after posting, so give that message a moment to arrive.
      const timer = win.setInterval(() => {
        if (!popup.closed) return;
        win.clearInterval(timer);
        win.setTimeout(
          () => finish(reject, new UseMyCloudError(0, 'popup_closed', 'The window was closed before connecting.')),
          1000,
        );
      }, 500);
      win.addEventListener('message', onMessage);
    });
  }

  return {
    get hub() {
      return conn?.hub ?? null;
    },
    get scopes() {
      return conn?.scopes ?? [];
    },
    isConnected: () => !!conn,
    connect,
    /** Forgets the connection on this device. (The owner removes access for good from their hub.) */
    disconnect: () => setConnection(null),
    /** fn({ connected, hub?, scopes? }) whenever the connection changes. Returns an unsubscribe function. */
    onChange(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    /** { origin, scopes, features: {data, files, ai}, files: {used, quota} | null } */
    me: () => request('GET', '/api/v1/me'),
    data,
    files,
    ai,
  };
}
