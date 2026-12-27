/**
 * Card NU5: the one file that names Firebase: Google sign-in and Firestore as cloud.js asks for them. Bundled into the second address
 * only, from our own packages. One script is not ours: to open its sign-in window, Firebase's code fetches Google's helper from
 * `apis.google.com`, on a phone as soon as a page opens. So the half that asks, which signs nobody in and shows questions and answers, has no
 * way to such a window (`signsIn: false`) and loads nothing of anybody else's. Times come out as ISO text.
 */
import { initializeApp } from "@firebase/app";
import {
  browserLocalPersistence, browserSessionPersistence, connectAuthEmulator, deleteUser, getAuth, indexedDBLocalPersistence, initializeAuth, OAuthProvider, onAuthStateChanged,
  reauthenticateWithPopup, signInWithPopup, signOut,
} from "@firebase/auth";
import { collection, connectFirestoreEmulator, deleteDoc, doc, getDoc, getDocs, getFirestore, limit, onSnapshot, orderBy, query, serverTimestamp, Timestamp, where, writeBatch } from "@firebase/firestore";

const plain = (value) => {
  if (value instanceof Timestamp) return value.toDate().toISOString();
  if (Array.isArray(value)) return value.map(plain);
  return value && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([name, v]) => [name, plain(v)])) : value;
};
/** A time the database hasn't set yet reads as nothing, so that this computer's own clock never stands for it. */
const data = (snapshot) => plain(snapshot.data({ serverTimestamps: "none" }));
const rows = (snapshot) => snapshot.docs.map((found) => ({ id: found.id, ...data(found) }));

/** `emulators`, for a test: `{auth: "http://host:port", firestore: [host, port]}`. */
export function sdk(project, { emulators = null, name = undefined, signsIn = true } = {}) {
  const app = initializeApp(project, name);
  // Kept in the same places either way, so that both halves know who is signed in.
  const auth = signsIn ? getAuth(app) : initializeAuth(app, { persistence: [indexedDBLocalPersistence, browserLocalPersistence, browserSessionPersistence] });
  const db = getFirestore(app);
  if (emulators) {
    connectAuthEmulator(auth, emulators.auth, { disableWarnings: true });
    connectFirestoreEmulator(db, ...emulators.firestore);
  }
  // Google by its name and not as Firebase's own `GoogleAuthProvider`, which asks for the person's name and picture (`profile`) by itself: the
  // address is all this page needs. What Google hands over without being asked shows only in its real window.
  const google = new OAuthProvider("google.com");
  google.setCustomParameters({ prompt: "select_account" });
  const at = (path) => doc(db, path);
  return {
    auth,
    onUser: (next) => onAuthStateChanged(auth, (user) => next(user ? { uid: user.uid, email: user.email } : null)),
    signIn: () => signInWithPopup(auth, google),
    signOut: () => signOut(auth),
    async reauth() {
      await reauthenticateWithPopup(auth.currentUser, google);
      // The database is to see the new sign-in's time at once.
      await auth.currentUser.getIdToken(true);
    },
    deleteUser: () => deleteUser(auth.currentUser),
    /** The cloud's own time, to the second: when it made the token asked for now. */
    time: async () => Date.parse((await auth.currentUser.getIdTokenResult(true)).issuedAtTime),
    async get(path) {
      const found = await getDoc(at(path));
      return found.exists() ? data(found) : null;
    },
    list: async (path) => rows(await getDocs(collection(db, path))),
    /** The one asked longest ago, or null: one read. */
    oldest: async (path) => rows(await getDocs(query(collection(db, path), orderBy("askedAt"), limit(1))))[0] ?? null,
    joinsOf: async (uid) => rows(await getDocs(query(collection(db, "joins"), where("owner", "==", uid)))),
    watchDoc: (path, next, failed) => onSnapshot(at(path), (found) => next(found.exists() ? data(found) : null), failed),
    watch: (path, next, failed) => onSnapshot(collection(db, path), (found) => next(rows(found)), failed),
    commit(writes) {
      const batch = writeBatch(db);
      for (const write of writes) {
        if ("remove" in write) {
          batch.delete(at(write.remove));
          continue;
        }
        const fields = { ...write.data };
        for (const field of write.stamps) fields[field] = serverTimestamp();
        if ("merge" in write) batch.update(at(write.merge), fields);
        else batch.set(at(write.set), fields);
      }
      return batch.commit();
    },
    remove: (path) => deleteDoc(at(path)),
  };
}
