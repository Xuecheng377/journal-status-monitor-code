// Keeps passwords unreadable in the browser's storage. The key is made in this
// browser, sits in IndexedDB and cannot be exported by any script. Somebody who
// controls this computer account can still use it, just like the browser's own
// password list.
const NAME = "vault";

function database() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore("keys");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function keys(mode, work) {
  const db = await database();
  try {
    return await new Promise((resolve, reject) => {
      const request = work(db.transaction("keys", mode).objectStore("keys"));
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  } finally {
    db.close();
  }
}

const readKey = () => keys("readonly", (store) => store.get("main"));
async function makeKey() {
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  await keys("readwrite", (store) => store.put(key, "main"));
  return key;
}

const toText = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)));
const toBytes = (text) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));

export async function lock(text) {
  const key = (await readKey()) || (await makeKey());
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(text));
  return { iv: toText(iv), data: toText(data) };
}

export async function unlock({ iv, data }) {
  try {
    const bytes = await crypto.subtle.decrypt({ name: "AES-GCM", iv: toBytes(iv) }, await readKey(), toBytes(data));
    return new TextDecoder().decode(bytes);
  } catch {
    throw new Error("本机保存的密码读不出来了，请重新填一次");
  }
}

/** Forget the key, which makes everything locked with it useless. */
export const forget = () => keys("readwrite", (store) => store.delete("main"));
