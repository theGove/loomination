// Copying project photos from the old storage place to the new one after a switch.
import { test, assertEqual, Skip } from './harness.js';
import { localPhotoNames, planPhotoMove, pendingPhotoMove, copyPhotos } from '../src/ui/photo-move.js';

function freshStorage() {
  if (typeof window !== 'undefined') throw new Skip('Node only');
  const map = new Map();
  return {
    get length() { return map.size; },
    key: (i) => [...map.keys()][i] ?? null,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

const fail = (status, code) => Object.assign(new Error(code), { status, code });

/** A provider whose files are a Map; `failing` names throw a network error once. */
function place(files = {}, { failing = [] } = {}) {
  const folder = new Map(Object.entries(files));
  const flaky = new Set(failing);
  return {
    folder,
    files: {
      async list() {
        return [...folder.keys()].filter((n) => !n.includes('/')).map((name) => ({ name }));
      },
      async get(name) {
        if (flaky.delete(name)) throw fail(0, 'network');
        if (!folder.has(name)) throw fail(404, 'not_found');
        return { type: 'image/jpeg', data: folder.get(name) };
      },
      async put(name, blob, { contentType } = {}) {
        folder.set(name, blob.data);
        return { name, contentType };
      },
    },
  };
}

function withProjects(storage) {
  const photo = (id) => ({ id, file: `projects/photos/p1-${id}.jpg`, thumb: `projects/photos/p1-${id}-t.jpg` });
  storage.setItem('loomination.myProjects.p1', JSON.stringify({ id: 'p1', project: { id: 'p1', photos: [photo('a'), photo('b')] } }));
  storage.setItem('loomination.myProjects.p2', JSON.stringify({ id: 'p2', project: { id: 'p2', photos: [] } }));
  storage.setItem('loomination.myProjects.p3', JSON.stringify({ id: 'p3', deleted: true, project: { id: 'p3', photos: [{ id: 'z', file: 'gone.jpg' }] } }));
  return storage;
}

test('photo move: the plan lists every photo and thumbnail of the projects here', () => {
  const storage = withProjects(freshStorage());
  assertEqual(localPhotoNames(storage), [
    'projects/photos/p1-a-t.jpg', 'projects/photos/p1-a.jpg', 'projects/photos/p1-b-t.jpg', 'projects/photos/p1-b.jpg',
  ]);
  assertEqual(planPhotoMove('teather', 'usemycloud', storage), 4);
  assertEqual(pendingPhotoMove(storage).from, 'teather');
});

test('photo move: no photos, no plan; switching back drops an unfinished copy', () => {
  const empty = freshStorage();
  assertEqual(planPhotoMove('teather', 'usemycloud', empty), 0);
  assertEqual(pendingPhotoMove(empty), null);

  const storage = withProjects(freshStorage());
  planPhotoMove('teather', 'usemycloud', storage);
  // Back to Drive before anything was copied: the photos are all still there.
  storage.setItem('loomination.myProjects.p1', JSON.stringify({ id: 'p1', project: { id: 'p1', photos: [] } }));
  planPhotoMove('usemycloud', 'teather', storage);
  assertEqual(pendingPhotoMove(storage), null);
});

test('photo move: copies each photo, skips ones already there, drops ones that are gone', async () => {
  const storage = withProjects(freshStorage());
  planPhotoMove('teather', 'usemycloud', storage);
  const source = place({
    'projects/photos/p1-a.jpg': 'A', 'projects/photos/p1-a-t.jpg': 'a', 'projects/photos/p1-b.jpg': 'B',
  });
  const target = place();
  const progress = [];
  const r = await copyPhotos({ source, target, storage, onProgress: ({ done, total }) => progress.push(`${done}/${total}`) });
  assertEqual(r, { copied: 3, skipped: 0, missing: 1, left: 0 });
  assertEqual(target.folder.get('projects/photos/p1-a.jpg'), 'A');
  assertEqual(target.folder.get('projects/photos/p1-b.jpg'), 'B');
  assertEqual(progress.at(-1), '4/4');
  assertEqual(pendingPhotoMove(storage), null, 'done: nothing left to copy');
});

test('photo move: a failed copy stays in the plan and is tried again', async () => {
  const storage = withProjects(freshStorage());
  planPhotoMove('usemycloud', 'teather', storage);
  const files = {
    'projects/photos/p1-a.jpg': 'A', 'projects/photos/p1-a-t.jpg': 'a', 'projects/photos/p1-b.jpg': 'B', 'projects/photos/p1-b-t.jpg': 'b',
  };
  const source = place(files, { failing: ['projects/photos/p1-b.jpg'] });
  const target = place();
  const first = await copyPhotos({ source, target, storage });
  assertEqual(first, { copied: 3, skipped: 0, missing: 0, left: 1 });
  assertEqual(pendingPhotoMove(storage), { from: 'usemycloud', names: ['projects/photos/p1-b.jpg'] });
  const second = await copyPhotos({ source, target, storage });
  assertEqual(second, { copied: 1, skipped: 0, missing: 0, left: 0 });
  assertEqual(target.folder.size, 4);
  assertEqual(pendingPhotoMove(storage), null);
});

test('photo move: files the new place already lists are not copied again', async () => {
  const storage = freshStorage();
  storage.setItem('loomination.myProjects.p1', JSON.stringify({ id: 'p1', project: { id: 'p1', photos: [{ id: 'a', file: 'top.jpg' }] } }));
  planPhotoMove('teather', 'usemycloud', storage);
  const source = place({ 'top.jpg': 'old' });
  const target = place({ 'top.jpg': 'already here' });
  assertEqual((await copyPhotos({ source, target, storage })).skipped, 1);
  assertEqual(target.folder.get('top.jpg'), 'already here');
});
