// The UseMyCloud storage provider, against an in-memory hub that behaves like
// the real one (etags, If-Match / If-None-Match, upload times).
import { test, assert, assertEqual, Skip } from './harness.js';
import { create, encodeKey, decodeKey } from '../src/ui/providers/usemycloud.js';
import { createMyProjects } from '../src/ui/my-projects.js';
import { createMyDrafts } from '../src/ui/my-drafts.js';
import { copySettings, markForUpload } from '../src/ui/storage-choice.js';
import { newProject, makeSnapshot } from '../src/core/project.js';
import { createDraft } from '../src/core/draft.js';

function freshStorage() {
  if (typeof window !== 'undefined') throw new Skip('Node only');
  const map = new Map();
  globalThis.localStorage = {
    get length() { return map.size; },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
  return globalThis.localStorage;
}

const fail = (status, code) => Object.assign(new Error(code), { status, code });

/** Stands in for the UseMyCloud SDK (packages/client-sdk), over an in-memory hub. */
function fakeCloud(storage = globalThis.localStorage) {
  // Writes 1.5 s apart, so two can land in the same second: only etags tell them apart.
  let clock = Date.parse('2026-12-01T00:00:00Z');
  let n = 0;
  const vault = new Map(); // path -> {data, etag, uploaded}
  const rows = new Map(); // key -> value
  const fns = new Set();
  const changed = () => fns.forEach((f) => f(new Event('change')));
  const C = {
    hub: null,
    scopes: ['data'],
    grantedScopes: [],
    offline: false,
    vault,
    rows,
    connects: [],
    asked: [],
    get connected() {
      return !!C.hub;
    },
    get lastHub() {
      return storage?.getItem('usemycloud:hub') ?? null;
    },
    addEventListener: (_type, fn) => fns.add(fn),
    async connect(hubInput) {
      const name = String(hubInput);
      C.connects.push([...C.scopes]);
      C.hub = name.startsWith('https://') ? name : `https://usemycloud-hub.${name}.workers.dev`;
      C.grantedScopes = [...C.scopes];
      storage?.setItem('usemycloud:hub', C.hub);
      changed();
      return { hub: C.hub, scopes: C.grantedScopes };
    },
    disconnect() {
      C.hub = null;
      changed();
    },
    ai: {
      async chat(input, { maxTokens } = {}) {
        if (!C.grantedScopes.includes('ai')) throw fail(403, 'scope_required');
        C.asked.push({ input, maxTokens });
        return 'Try Y1 in a 2/2 twill.\n```json\n{"recommendations": []}\n```';
      },
    },
    db: {
      collection: () => ({
        async all() {
          if (C.offline) throw fail(0, 'network');
          return [...rows].map(([key, value]) => ({ key, value: structuredClone(value) }));
        },
        async put(key, value) {
          if (C.offline) throw fail(0, 'network');
          rows.set(key, structuredClone(value));
          return { key };
        },
      }),
    },
    files: {
      async list({ prefix = '' } = {}) {
        if (C.offline) throw fail(0, 'network');
        const files = [...vault].map(([path, f]) => ({ path, uploaded: f.uploaded, etag: f.etag }));
        return { files: files.filter((f) => f.path.startsWith(prefix)), cursor: null };
      },
      async download(path) {
        if (!vault.has(path)) throw fail(404, 'not_found');
        const { data } = vault.get(path);
        return { text: async () => String(data) };
      },
      async upload(path, data, { ifMatch, ifNoneMatch } = {}) {
        if (C.offline) throw fail(0, 'network');
        const cur = vault.get(path);
        if (ifMatch && (!cur || cur.etag !== ifMatch)) throw fail(412, 'precondition_failed');
        if (ifNoneMatch === '*' && cur) throw fail(412, 'precondition_failed');
        const f = { data, etag: `"e${++n}"`, uploaded: new Date((clock += 1500)).toISOString() };
        vault.set(path, f);
        return { path, etag: f.etag, uploaded: f.uploaded };
      },
      async delete(path) {
        vault.delete(path);
        return { ok: true };
      },
      async share(path, { expiresIn }) {
        if (!vault.has(path)) throw fail(404, 'not_found');
        return { url: `${C.hub}/s/token-for-${path}`, id: 's1', expiresAt: Math.floor(clock / 1000) + expiresIn };
      },
    },
  };
  return C;
}

const typeHub = (connect) => Promise.resolve({ connected: connect('weaver') });

function provider(storage = freshStorage(), cloud = fakeCloud(storage)) {
  return { P: create({ cloud, storage, askHub: typeHub, pushDelay: 0 }), cloud, storage };
}

const plan = { finishedWidth: 18, finishedLength: 28, pieces: 2, allowance: 4, sampling: 12, loomWaste: 27, drawIn: 0.05, shrinkWidth: 0.1, takeUp: 0.1, shrinkLength: 0.1, warpYarn: 'cotton-8-2', weftYarn: 'same', epi: 24, ppi: 0 };
function snap() {
  const d = createDraft({ shafts: 4, treadles: 4, numEnds: 16, numPicks: 16 });
  return makeSnapshot({ draft: { ...d, meta: { ...d.meta, title: 'Twill towels' } }, warpPlan: plan, loom: { id: 'main', name: 'Baby Wolf', shafts: 8, treadles: 10 } });
}

test('usemycloud: setting keys are stored in the names the hub allows', () => {
  for (const key of ['loom:abc', 'warpPlan', 'a~b', 'Rosé (2)!', 'x*y']) {
    const name = encodeKey(key);
    assert(/^[A-Za-z0-9._~-]{1,128}$/.test(name), `${key} -> ${name}`);
    assertEqual(decodeKey(name), key);
  }
  assertEqual(encodeKey('loom:abc'), 'loom~3Aabc');
});

test('usemycloud: settings stay here when signed out, then go up on sign-in', async () => {
  const { P, cloud } = provider();
  assertEqual(P.isSignedIn(), false);
  assertEqual(P.status(), 'signed-out');
  P.set('loom:l1', { shafts: 8 });
  assertEqual(P.get('loom:l1'), { shafts: 8 });
  assertEqual(P.keys(), ['loom:l1']);
  assertEqual(cloud.rows.size, 0);

  const auth = [];
  P.onAuthChange((u) => auth.push(u?.email ?? null));
  await P.signIn();
  assertEqual(P.isSignedIn(), true);
  assertEqual(P.user().email, 'usemycloud-hub.weaver.workers.dev');
  assertEqual(P.user().name, "weaver's Personal Cloud");
  assertEqual(auth, ['usemycloud-hub.weaver.workers.dev']);
  assertEqual(cloud.rows.get('loom~3Al1').value, { shafts: 8 });
  assertEqual(P.status(), 'synced');

  // A later change is sent after the push delay.
  P.set('warpPlan', { epi: 24 });
  await new Promise((r) => setTimeout(r, 10));
  assertEqual(cloud.rows.get('warpPlan').value, { epi: 24 });
});

test('usemycloud: newer settings from another computer arrive; older ones do not win', async () => {
  const { P, cloud } = provider();
  await P.signIn();
  P.set('cone', { yards: 100 });
  await P.flush();
  const mine = cloud.rows.get('cone');
  const seen = [];
  P.onChange((c) => seen.push(`${c.key}:${c.source}`));

  cloud.rows.set('cone', { value: { yards: 50 }, updatedAt: mine.updatedAt + 1000 });
  cloud.rows.set('ai', { value: { notes: 'hi' }, updatedAt: 5 });
  await P.syncNow();
  assertEqual(P.get('cone'), { yards: 50 });
  assertEqual(P.get('ai'), { notes: 'hi' });
  assertEqual(seen.sort(), ['ai:remote', 'cone:remote']);

  cloud.rows.set('cone', { value: { yards: 1 }, updatedAt: 3 });
  await P.syncNow();
  assertEqual(P.get('cone'), { yards: 50 }, 'kept the newer local value');
  assertEqual(cloud.rows.get('cone').value, { yards: 50 }, 'and sent it back up');
});

test('usemycloud: offline changes wait, then go up', async () => {
  const { P, cloud } = provider();
  await P.signIn();
  cloud.offline = true;
  P.set('cone', { yards: 7 });
  await P.flush();
  assertEqual(P.status(), 'offline');
  cloud.offline = false;
  await P.syncNow();
  assertEqual(cloud.rows.get('cone').value, { yards: 7 });
  assertEqual(P.status(), 'synced');
});

test('usemycloud: signing out removes settings from this browser and keeps the address', async () => {
  const { P, cloud, storage } = provider();
  await P.signIn();
  P.set('cone', { yards: 7 });
  await P.signOut();
  assertEqual(P.isSignedIn(), false);
  assertEqual(P.get('cone'), undefined);
  assertEqual(P.status(), 'signed-out');
  assertEqual(cloud.rows.get('cone').value, { yards: 7 }, 'still in the cloud');
  // Next time it reconnects to the same hub without asking.
  const again = create({ cloud, storage, askHub: () => { throw new Error('should not ask'); }, pushDelay: 0 });
  await again.signIn();
  assertEqual(again.get('cone'), { yards: 7 });
});

test('usemycloud: signing out while offline keeps what could not be sent', async () => {
  const { P, cloud } = provider();
  await P.signIn();
  P.set('sent', 1);
  await P.flush();
  cloud.offline = true;
  P.set('unsent', 2);
  await P.signOut();
  assertEqual(P.get('sent'), undefined);
  assertEqual(P.get('unsent'), 2);
  cloud.offline = false;
  await P.signIn();
  assertEqual(cloud.rows.get('unsent').value, 2);
});

test('usemycloud: closing the consent window or saying no is a quiet cancel', async () => {
  for (const code of ['cancelled', 'denied']) {
    const storage = freshStorage();
    const cloud = fakeCloud(storage);
    cloud.connect = async () => { throw fail(0, code); };
    const { P } = provider(storage, cloud);
    assertEqual((await P.signIn().catch((e) => e)).code, 'cancelled', code);
  }
  const storage = freshStorage();
  const none = create({ cloud: fakeCloud(storage), storage, askHub: () => Promise.resolve(null) });
  assertEqual((await none.signIn().catch((e) => e)).code, 'cancelled', 'closed the address dialog');
});

test('usemycloud: a remembered cloud that can no longer be found is asked for again', async () => {
  const { P, cloud, storage } = provider();
  await P.signIn();
  await P.signOut();
  assertEqual(cloud.lastHub, 'https://usemycloud-hub.weaver.workers.dev');
  cloud.connect = async () => { throw fail(0, 'hub_not_found'); };
  assertEqual((await P.signIn().catch((e) => e)).code, 'hub_not_found');
  assertEqual(storage.getItem('usemycloud:hub'), null, 'forgotten');
});

test('usemycloud: My Projects saves, renames and lists through the provider', async () => {
  const { P, cloud } = provider();
  await P.signIn();
  const store = createMyProjects({ teather: () => P });
  assertEqual((await store.save(newProject(snap(), { id: 'pone' }))).where, 'drive');
  assertEqual([...cloud.vault.keys()], ['project-Twill-towels-pone.json']);
  store.put({ ...store.get('pone'), title: 'Blue towels' });
  assertEqual((await store.flush('pone')).where, 'drive');
  assertEqual([...cloud.vault.keys()], ['project-Blue-towels-pone.json']);
  await store.list();
  assertEqual(store.local().map((x) => x.id), ['pone']);
  // Saving again (no one else touched it) is not a conflict.
  store.put({ ...store.get('pone'), notes: 'second' });
  assertEqual((await store.flush('pone')).where, 'drive');
});

test('usemycloud: a project changed on another computer in the same second is kept as a copy', async () => {
  const { P, cloud } = provider();
  await P.signIn();
  const store = createMyProjects({ teather: () => P });
  await store.save(newProject(snap(), { id: 'pconf' }));
  const name = 'project-Twill-towels-pconf.json';
  // Another computer writes; with 1.5 s steps its time may share our second, so only the etag shows it.
  const other = JSON.parse(cloud.vault.get(name).data);
  await cloud.files.upload(name, JSON.stringify({ ...other, notes: 'from the other computer' }));
  store.put({ ...store.get('pconf'), notes: 'from here' });
  const r = await store.flush('pconf');
  assertEqual(r.where, 'copy');
  await store.list();
  assertEqual(store.local().length, 2);
  assertEqual(store.get('pconf').notes, 'from the other computer');
  assertEqual(store.get(r.id).notes, 'from here');
});

test('usemycloud: a file deleted elsewhere is written again, not copied', async () => {
  const { P, cloud } = provider();
  await P.signIn();
  const store = createMyProjects({ teather: () => P });
  await store.save(newProject(snap(), { id: 'pgone' }));
  cloud.vault.clear();
  store.put({ ...store.get('pgone'), notes: 'still here' });
  assertEqual((await store.flush('pgone')).where, 'drive');
  assertEqual([...cloud.vault.keys()], ['project-Twill-towels-pgone.json']);
});

test('usemycloud: photos go in the vault under projects/photos and are not listed as projects', async () => {
  const { P, cloud } = provider();
  await P.signIn();
  const store = createMyProjects({ teather: () => P });
  const p = newProject(snap(), { id: 'pph' });
  p.photos.push(await store.uploadPhoto('pph', { full: 'FULL', thumb: 'THUMB' }, { id: 'ph1' }));
  await store.save(p);
  assertEqual([...cloud.vault.keys()].sort(), ['project-Twill-towels-pph.json', 'projects/photos/pph-ph1-t.jpg', 'projects/photos/pph-ph1.jpg']);
  assertEqual((await P.files.list()).map((f) => f.name), ['project-Twill-towels-pph.json']);
  assertEqual(await (await store.photoBlob('projects/photos/pph-ph1.jpg')).text(), 'FULL');
  await store.remove('pph');
  assertEqual(cloud.vault.size, 0);
});

test('usemycloud: My drafts saves .wif files through the provider', async () => {
  const { P, cloud } = provider();
  await P.signIn();
  const drafts = createMyDrafts({ teather: () => P });
  const d = createDraft({ shafts: 4, treadles: 4, numEnds: 8, numPicks: 8 });
  const { id, where } = await drafts.save({ ...d, meta: { ...d.meta, title: 'Rosepath' } });
  assertEqual(where, 'drive');
  assertEqual([...cloud.vault.keys()], [`draft-Rosepath-${id}.wif`]);
  assertEqual((await drafts.list()).map((x) => x.title), ['Rosepath']);
});

test('usemycloud: share stores the file and returns a 30-day link', async () => {
  const { P, cloud } = provider();
  await P.signIn();
  const link = await P.share('shared/blue-towels-p1.html', '<html>sheet</html>', { contentType: 'text/html' });
  assertEqual(cloud.vault.get('shared/blue-towels-p1.html').data, '<html>sheet</html>');
  assert(link.url.includes('/s/'), link.url);
  assertEqual(link.expiresAt - Math.floor(Date.parse(cloud.vault.get('shared/blue-towels-p1.html').uploaded) / 1000) >= 30 * 86400 - 2, true);
  // Shared files aren't mistaken for projects or drafts.
  assertEqual((await P.files.list()).length, 0);
});

test('usemycloud: the built-in AI asks for permission once, then answers', async () => {
  const { P, cloud } = provider();
  await P.signIn();
  assertEqual(cloud.connects, [['data', 'files']], 'files and data only at sign-in');
  await P.allowAi();
  assertEqual(cloud.connects[1], ['data', 'files', 'ai'], 'reconnected with AI added');
  assertEqual(cloud.hub, 'https://usemycloud-hub.weaver.workers.dev', 'same hub');
  await P.allowAi();
  assertEqual(cloud.connects.length, 2, 'not asked again');
  const answer = await P.ask('What should I weave?');
  assert(answer.startsWith('Try Y1'), answer);
  assertEqual(cloud.asked[0], { input: [{ role: 'user', content: 'What should I weave?' }], maxTokens: 1024 });
});

test('usemycloud: saying no to AI is a quiet cancel, and signed out it refuses', async () => {
  const { P, cloud } = provider();
  assertEqual((await P.allowAi().catch((e) => e)).code, 'not_connected');
  await P.signIn();
  cloud.connect = async () => { throw fail(403, 'denied'); };
  assertEqual((await P.allowAi().catch((e) => e)).code, 'cancelled');
});

test('usemycloud: switching providers carries settings and marks drafts and projects for upload', () => {
  const storage = freshStorage();
  storage.setItem('teather:i:loom:l1', JSON.stringify({ value: { shafts: 8 }, updatedAt: 10 }));
  storage.setItem('teather:i:cone', JSON.stringify({ value: { yards: 1 }, updatedAt: 10 }));
  storage.setItem('umc:i:cone', JSON.stringify({ value: { yards: 2 }, updatedAt: 20 }));
  storage.setItem('loomination.myProjects.pa', JSON.stringify({ id: 'pa', project: { id: 'pa' }, file: { name: 'project-pa.json', modifiedTime: 'x' }, pending: false, trash: ['old.jpg'] }));
  storage.setItem('loomination.myDrafts.da', JSON.stringify({ id: 'da', draft: {}, file: { name: 'draft-da.wif' }, pending: false }));
  storage.setItem('loomination.myDrafts.db', JSON.stringify({ id: 'db', deleted: true, file: { name: 'draft-db.wif' } }));

  assertEqual(copySettings('teather', 'usemycloud', storage), 1);
  assertEqual(JSON.parse(storage.getItem('umc:i:loom:l1')).value, { shafts: 8 });
  assertEqual(JSON.parse(storage.getItem('umc:i:cone')).value, { yards: 2 }, 'the newer copy wins');

  assertEqual(markForUpload(storage), 2);
  assertEqual(JSON.parse(storage.getItem('loomination.myProjects.pa')), { id: 'pa', project: { id: 'pa' }, file: null, pending: true, trash: [] });
  assertEqual(JSON.parse(storage.getItem('loomination.myDrafts.da')).pending, true);
  assertEqual(storage.getItem('loomination.myDrafts.db'), null, 'a deletion meant for the old place is dropped');
});
