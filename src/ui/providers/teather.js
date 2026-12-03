// Teather (https://teather.technologylearningcompany.com): the weaver's own
// Google Drive. This is the default storage provider.
//
// A storage provider is what sync.js hands the rest of the site. Its shape:
//   id, words                       which service it is and how to name it to weavers
//   isSignedIn, user, pictureUrl, status, onStatus, onAuthChange, signIn, signOut
//   get, set, keys, onChange, ready settings, kept as {value, updatedAt} items
//   files.list/get/put/remove       My drafts, My Projects and photos
// files.list() returns [{name, modifiedTime}] for the top level only; get()
// returns a Blob and throws {status: 404}; put(name, data, {contentType,
// ifUnmodifiedSince}) throws {status: 412} when the file changed since.
// Optional: share(name, data, {contentType, expiresIn}) -> {url, expiresAt},
// a public download link (Teather doesn't offer one).

export const id = 'teather';

/** How this provider is named in the site's own words. */
export const words = {
  name: 'Google Drive',
  where: 'your Google Drive',
  save: 'Save to Google Drive',
  signIn: 'Sign in with Google',
  service: 'Google sign-in',
  manageUrl: 'https://teather.technologylearningcompany.com/manage?site=loomination.org',
};

/**
 * Wait up to `ms` for the page's teather.js tag to load. Pages load it with
 * `async`, so a slow Teather can't stall the page.
 */
export function load(ms = 2000) {
  if (typeof window === 'undefined' || window.Teather) return Promise.resolve();
  const tag = document.querySelector('script[src*="teather"]');
  if (!tag) return Promise.resolve();
  return new Promise((resolve) => {
    tag.addEventListener('load', resolve, { once: true });
    tag.addEventListener('error', resolve, { once: true });
    setTimeout(resolve, ms);
  });
}

/** The provider, or null when teather.js didn't load (offline, blocked, embedded in a blog). */
export function create() {
  const t = typeof window !== 'undefined' ? window.Teather : null;
  if (!t) return null;
  try {
    // Batch typing (AI notes, warp plan) into one Drive write every few seconds.
    t.init({ pushDelay: 3000 });
  } catch {
    return null;
  }
  return {
    id,
    words,
    isSignedIn: () => t.isSignedIn(),
    user: () => t.user(),
    pictureUrl: (size) => t.pictureUrl(size),
    status: () => t.status(),
    onStatus: (fn) => t.onStatus(fn),
    onAuthChange: (fn) => t.onAuthChange(fn),
    signIn: () => t.signIn(),
    signOut: () => t.signOut(),
    get: (key, fallback) => t.get(key, fallback),
    set: (key, value) => t.set(key, value),
    keys: () => t.keys(),
    onChange: (fn) => t.onChange(fn),
    ready: () => t.ready(),
    get files() {
      return t.files;
    },
  };
}
