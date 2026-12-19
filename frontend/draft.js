// Keep large immutable assets in IndexedDB. Only the small edit snapshot needs
// a synchronous write on pagehide, when asynchronous work can be interrupted.
const slot = "pdf-editor:reload:v1";
const lifetime = 24 * 60 * 60 * 1000;
const range = id => IDBKeyRange.bound([id], [id, []]);

function connect() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("pdf-editor-drafts", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("assets");
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
}

export function createDraft(toast) {
  let database, id, warned = false;
  const pending = new Map();
  function warn(error) {
    console.warn("PDF reload storage unavailable", error);
    if (!warned) toast("Could not keep a complete draft. Export before reloading.", 6000);
    warned = true;
  }

  async function transact(mode, action) {
    const db = await (database ??= connect());
    return new Promise((resolve, reject) => {
      const tx = db.transaction("assets", mode);
      tx.onabort = () => reject(tx.error);
      const request = action(tx.objectStore("assets"));
      tx.oncomplete = () => resolve(request.result);
    });
  }

  function clear() {
    const old = id;
    id = null;
    pending.clear();
    try { sessionStorage.removeItem(slot); } catch (error) { warn(error); }
    if (old) transact("readwrite", store => store.delete(range(old))).catch(warn);
  }

  function save(snapshot) {
    if (!id) return;
    try {
      const data = { id, url: location.href, snapshot };
      // A final inline edit can push history during pagehide itself.
      if (pending.size) data.pending = [...pending.values()];
      sessionStorage.setItem(slot, JSON.stringify(data));
    } catch (error) { warn(error); }
  }

  // Each edit changes only the top of one stack. Store that entry immediately
  // instead of serializing the entire history into limited session storage.
  function record(stack, index, value) {
    if (!id) return;
    const owner = id;
    const entry = { stack, index, value };
    const key = stack + index;
    pending.set(key, entry);
    transact("readwrite", store => store.put(entry, [owner, stack, index])).then(() => {
      if (pending.get(key) === entry) pending.delete(key);
    }).catch(warn);
  }

  function discardRedo() {
    if (!id) return;
    const owner = id;
    for (const [key, entry] of pending) {
      if (entry.stack === "redo") pending.delete(key);
    }
    transact("readwrite", store => store.delete(
      IDBKeyRange.bound([owner, "redo"], [owner, "redo", []])
    )).catch(warn);
  }

  async function storeAsset(key, source) {
    const owner = id;
    if (!owner) return;
    try {
      let blob = source;
      if (!(source instanceof Blob)) {
        let canvas = source;
        if (!(source instanceof HTMLCanvasElement)) {
          canvas = document.createElement("canvas");
          canvas.width = source.width;
          canvas.height = source.height;
          canvas.getContext("2d").drawImage(source, 0, 0);
        }
        blob = await new Promise(resolve => canvas.toBlob(resolve));
        if (!blob) throw new Error("Image encoding failed");
      }
      if (owner === id) await transact("readwrite", store => store.put({ key, blob }, [owner, key]));
    } catch (error) { warn(error); }
  }

  function open(file) {
    clear();
    id = Date.now() + "-" + crypto.getRandomValues(new Uint32Array(4)).join("-");
    save(null);
    storeAsset("pdf", file);
  }

  async function read() {
    try {
      const cutoff = Date.now() - lifetime;
      transact("readwrite", store => store.delete(IDBKeyRange.upperBound([String(cutoff)]))).catch(console.warn);
      if (performance.getEntriesByType("navigation")[0]?.type !== "reload") return;
      const data = JSON.parse(sessionStorage.getItem(slot));
      if (!data || data.url !== location.href || parseInt(data.id, 10) < cutoff) return;
      id = data.id;
      const rows = await transact("readonly", store => store.getAll(range(data.id)));
      if (id !== data.id) return;
      const file = rows.find(row => row.key === "pdf")?.blob;
      if (!file) throw new Error("Missing PDF draft");
      const stacks = { undo: [], redo: [] };
      const assets = [];
      for (const row of rows) {
        if (row.stack) stacks[row.stack][row.index] = row.value;
        else if (row.key !== "pdf") assets.push(row);
      }
      for (const { stack, index, value } of data.pending || []) {
        stacks[stack][index] = value;
        record(stack, index, value);
      }
      // Popped entries may still be on disk. Never revive a discarded branch.
      for (const stack of ["undo", "redo"]) {
        const length = data.snapshot?.[stack] ?? 0;
        stacks[stack].length = length;
        if (stacks[stack].includes(undefined)) {
          stacks[stack] = [];
          warn(new Error("Incomplete " + stack + " history"));
        }
      }
      return { file, snapshot: data.snapshot, assets, ...stacks };
    } catch (error) {
      clear();
      warn(error);
    }
  }
  return { open, read, clear, save, record, discardRedo, storeAsset };
}
