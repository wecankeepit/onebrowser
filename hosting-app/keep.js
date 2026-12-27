/**
 * Card NU5: what this browser keeps for itself, per account: its key pair (the private half can't be taken out), each computer's public
 * key and name, taken only from a join that checked out, and when each computer may next have a question a day old. `store` is `get`, `set`, `del`.
 */
import { makePair } from "../src/home/seal.js";

export function kept(store) {
  const computers = async (uid) => (await store.get(`computers ${uid}`)) ?? {};
  const put = async (uid, all) => {
    await store.set(`computers ${uid}`, all);
    return all;
  };
  return {
    async pair(uid) {
      let pair = await store.get(`pair ${uid}`);
      if (!pair) {
        const made = await makePair();
        pair = { publicKey: made.publicKey, privateKey: made.privateKey };
        await store.set(`pair ${uid}`, pair);
      }
      return pair;
    },
    computers,
    remember: async (uid, computer) => put(uid, { ...(await computers(uid)), [computer.id]: { key: computer.key, name: computer.name, at: computer.at } }),
    async forget(uid, id) {
      const { [id]: _gone, ...rest } = await computers(uid);
      return put(uid, rest);
    },
    /** How far the cloud's clock is ahead of this device's, as last learned. */
    ahead: async (uid) => (await store.get(`ahead ${uid}`)) ?? 0,
    setAhead: (uid, by) => store.set(`ahead ${uid}`, by),
    due: async (uid, computer) => (await store.get(`due ${uid}`))?.[computer] ?? 0,
    setDue: async (uid, computer, at) => store.set(`due ${uid}`, { ...(await store.get(`due ${uid}`)), [computer]: at }),
    async clear(uid) {
      for (const what of ["pair", "computers", "due", "ahead"]) await store.del(`${what} ${uid}`);
    },
  };
}

/** The browser's own database, which can hold a key that can't be read out. */
export function browserStore(name = "onebrowser") {
  const done = (request) =>
    new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  let opened = null;
  const table = async (mode) => {
    opened ??= (() => {
      const request = indexedDB.open(name, 1);
      request.onupgradeneeded = () => request.result.createObjectStore("kept");
      return done(request);
    })();
    return (await opened).transaction("kept", mode).objectStore("kept");
  };
  return {
    get: async (key) => done((await table("readonly")).get(key)),
    set: async (key, value) => void (await done((await table("readwrite")).put(value, key))),
    del: async (key) => void (await done((await table("readwrite")).delete(key))),
  };
}
