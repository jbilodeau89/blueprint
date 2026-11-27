// Projects are saved in the browser's IndexedDB, which (unlike localStorage) has room for
// background images. Nothing leaves the device.
const DB_NAME = 'blueprint', STORE = 'projects';
let dbp = null;

function db() {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE, { keyPath: 'id' });
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbp;
}

function tx(mode, fn) {
  return db().then(d => new Promise((resolve, reject) => {
    const t = d.transaction(STORE, mode);
    const store = t.objectStore(STORE);
    let out;
    Promise.resolve(fn(store, v => (out = v))).catch(reject);
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}
const req2p = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

/** Summary of every project: [{id, name, updated}], newest first. */
export async function listProjects() {
  const all = await tx('readonly', (s, set) => req2p(s.getAll()).then(set));
  return (all || []).map(r => ({ id: r.id, name: r.name, updated: r.updated })).sort((a, b) => b.updated - a.updated);
}
export const getProject = id => tx('readonly', (s, set) => req2p(s.get(id)).then(set));
export const putProject = rec => tx('readwrite', s => req2p(s.put(rec)));
export const deleteProject = id => tx('readwrite', s => req2p(s.delete(id)));

export async function storageAvailable() {
  try { await db(); return true; } catch { return false; }
}
