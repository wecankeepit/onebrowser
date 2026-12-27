/**
 * Card NU5: the second address's own connection, in the stand-in's place: the same `data`, `ui` and presses, over a real sign-in and
 * database. No Firebase is named here: `fb` carries the calls (sdk.js), so this can be held by a test with a database in memory.
 *
 * What is sealed, written and checked is link.js's; this says when. It listens to the person's list of computers, each one's status and
 * the one question it is waiting on, and to the join while a code is shown. Nothing is asked for on a timer.
 *
 * Questions and answers are deleted after a day. Opening the page does that for every computer, for those that are off, looking only when
 * something can have become due; and nothing a day old is shown, whether or not it could be deleted.
 */
import { answeredPing, closeJoin, codeWrites, deleteEverything, howMany, nextCounts, openAnswer, openStatus, questionSlot, questionWrites, QUESTIONS_A_DAY, readAnswer, removeBrowser, removeComputer, sealQuestion, startJoin, sweepJoins, THERE_MS } from "./link.js";
import { ADD_WITHIN_MS, keyName, paths, publicOf, QUESTION_KEPT_MS, QUESTION_SLOTS, wordOf } from "../src/home/seal.js";

/** Everything the page says of its own accord when something was refused or failed. Fixed words of ours. */
export const NOTICES = {
  failed: "That didn't work. Check that you're online and press again.",
  codeSoon: "Wait half a minute, then press again.",
  tenFull: "Ten computers is as many as this page holds. Remove one first.",
  noPackage: "That package isn't published here yet.",
  notDeleted: "Nothing was deleted.",
  halfDeleted: "Not everything was deleted. Press again.",
  notTaken: "This browser couldn't be taken off that computer. Remove it there, in onebrowser.",
  notRemoved: "That browser couldn't be removed from every computer. Press Remove again, or remove it in onebrowser there.",
};
const NOT_SENT = "Your question didn't get out. Try again.";
const MADE_WAY = "That question has made way for newer ones. Try again.";
const FIVE_WAIT = "Five questions are already waiting for that computer. Try again in a few minutes.";
const TOO_MANY = `That's ${QUESTIONS_A_DAY} questions today, which is as many as this page takes. The count starts again at midnight UTC.`;
const SESSION = "onebrowser";
/** A write that waited longer than this (offline) was stamped long after it was sent, and says nothing about this device's clock. */
const SLOW_MS = 30_000;
/** A stamp further than this from this device's clock is not believed: the device's own clock is used, and the computer says if it is off. */
const MOST_AHEAD_MS = 86_400_000;

const refused = (error) => error?.code === "permission-denied";
const ms = (value) => (typeof value === "string" ? Date.parse(value) : value);
const sameDay = (a, b) => Math.floor(a / 86_400_000) === Math.floor(b / 86_400_000);

/**
 * `kept` is this browser's own store (keep.js); `session` a tab's storage, for what the two halves' pages hand each other; `open` goes to
 * a download; `data` is what boot knows already (system, canSeal, front, source, packages).
 */
export function cloud({ fb, kept, session = null, open = () => {}, data: known = {}, clock = () => Date.now(), later = (fn, after) => setTimeout(fn, after) }) {
  const held = JSON.parse(session?.getItem(SESSION) ?? "null");
  const data = { user: null, downloadedAt: null, join: null, computers: [], browsers: [], question: null, notice: null, ...known };
  const ui = { page: "home", removing: null, removingBrowser: null, system: null, draft: "", copied: false, ...held?.ui };
  /**
   * The question this tab is waiting on or showing: `{slot, id, nonce, iv, sent, text, at}`. The tab keeps it before it is written, because leaving for
   * the other half ends whatever is under way here: with `nonce`, its answer can still be opened, and `iv`, out of its sealed box, tells its document
   * from another in the same place. Without the two it never left.
   */
  let asked = held?.asked ?? null;
  /** Whose words the tab holds: they are shown to nobody else. */
  let owner = held?.uid ?? null;
  const listeners = new Set();
  /** Stoppers of what is being listened to, by what it is. */
  const watching = new Map();
  let pair = null;
  /** This browser's short name, as the computers know it. */
  let me = null;
  /** Removed here and still listed by a computer that hasn't looked yet. */
  const dropped = new Set();
  let keys = {};
  let places = [];
  /** By place: the status document and what opened of it, the bell's time before this page rang it, whether it has had its time, and a promise of its first word. */
  const seen = new Map();
  let pending = null;
  /** A computer that said yes, until the person says it is theirs: nothing of it is kept before. `{was, read}`. */
  let offered = null;
  let tally = null;
  let reply = null;
  let ready;
  const whenReady = new Promise((resolve) => (ready = resolve));

  const keep = () => session?.setItem(SESSION, JSON.stringify({ uid: owner, ui, asked, downloadedAt: data.downloadedAt }));
  const changed = () => {
    arrange();
    keep();
    listeners.forEach((fn) => fn());
  };
  const watch = (name, stop) => {
    watching.get(name)?.();
    watching.set(name, stop);
  };
  const unwatch = (name) => {
    watching.get(name)?.();
    watching.delete(name);
  };
  const lost = () => {
    data.notice = NOTICES.failed;
    changed();
  };
  const uid = () => data.user.uid;
  /** link.js's `Cloud`, over `fb`, with the database's times as numbers. */
  const api = () => ({
    list: (path) => fb.list(path),
    joinsOf: async (owner) => (await fb.joinsOf(owner)).map((join) => ({ ...join, createdAt: ms(join.createdAt) })),
    commit: (writes) => fb.commit(writes),
    remove: (path) => fb.remove(path),
    get: (path) => fb.get(path),
    time: () => fb.time(),
    deleteAccount: () => fb.deleteUser(),
  });

  /**
   * How far the cloud's clock is ahead of this device's, learned from a write of this browser's own that the cloud stamped. It goes into the time
   * sealed inside a question and nowhere else: the computer trusts only that sealed time.
   */
  async function learn(stamp, sent, acked) {
    const at = ms(stamp);
    if (Number.isFinite(at) && acked - sent <= SLOW_MS) await kept.setAhead(uid(), Math.abs(at - sent) <= MOST_AHEAD_MS ? at - sent : 0);
  }

  /* ------------------------------------------------------------ what is shown */

  function there(place) {
    const at = seen.get(place.id);
    if (at?.doc && at.doc.up === false) return "closed";
    if (place.pingAt && place.pingAt !== at?.before && answeredPing(place.pingAt, at?.doc)) return "yes";
    return at?.late ? "no" : null;
  }

  /** The screens' list of computers, out of the places, this browser's keys and each status. */
  function arrange() {
    // A tab left open, or come back to: what is a day old goes off the screen and out of the tab's storage.
    if (asked && !(clock() - asked.at < QUESTION_KEPT_MS)) {
      if (ui.draft.trim() === asked.text) ui.draft = "";
      forget();
    }
    data.computers = [...places]
      .sort((a, b) => a.id.localeCompare(b.id))
      .map((place) => {
        const mine = keys[place.account];
        const at = seen.get(place.id);
        // A status written since this browser was let in, sealed to others and not to it: that computer has removed it.
        const removed = !!(mine?.at && at?.doc?.sealed && !at.doc.sealed[me] && ms(at.doc.lastSeen) > mine.at);
        return {
          slot: place.id,
          id: place.account,
          system: place.system,
          key: mine?.key,
          known: !!mine && !removed,
          name: at?.opened?.name ?? mine?.name ?? null,
          ready: at?.opened?.ready ?? null,
          next: at?.opened?.next ?? null,
          lastSeen: ms(at?.doc?.lastSeen) || ms(place.addedAt) || clock(),
          there: there(place),
        };
      });
    data.browsers = browsers();
    const index = asked ? data.computers.findIndex((c) => c.slot === asked.slot) : -1;
    data.question = index < 0 ? null : { computer: index, text: asked.text, status: "open", ...reply };
  }

  /** The browsers that may ask, out of what each computer says: one row a browser, however many computers let it in. */
  function browsers() {
    const all = new Map();
    for (const place of places) {
      for (const one of seen.get(place.id)?.opened?.list ?? []) {
        if (dropped.has(one.id)) continue;
        const row = all.get(one.id) ?? { id: one.id, name: one.name, added: null, asked: null, mine: one.id === me };
        if (one.added && !(row.added < one.added)) row.added = one.added;
        if (one.asked && !(row.asked > one.asked)) row.asked = one.asked;
        all.set(one.id, row);
      }
    }
    return [...all.values()].sort((a, b) => (a.added ?? 0) - (b.added ?? 0));
  }

  /* ------------------------------------------------------------- listening */

  /** "Are you there": rung on each computer when the page opens, and on "Look again". */
  function ping(place) {
    const at = seen.get(place.id);
    Object.assign(at, { before: place.pingAt, late: false });
    fb.commit([{ merge: paths.computer(uid(), place.id), data: {}, stamps: ["pingAt"] }]).catch((error) => {
      if (!refused(error)) return lost();
      // Rung moments ago, by this page or another of the person's: that ring is the one to wait for.
      at.before = undefined;
      changed();
    });
    later(() => {
      const now = places.find((p) => p.id === place.id);
      if (!now || there(now) === "yes") return;
      at.late = true;
      changed();
    }, THERE_MS);
  }

  async function status(place, doc) {
    const at = seen.get(place.id);
    if (!at) return;
    at.doc = doc;
    const mine = keys[place.account];
    at.opened = mine && doc ? await openStatus({ browser: pair, computer: { id: place.account, key: mine.key }, uid: uid(), doc }) : null;
    changed();
  }

  function listed(rows) {
    for (const [slot, at] of seen) {
      if (rows.some((p) => p.id === slot && p.account === at.account)) continue;
      unwatch(`status ${slot}`);
      seen.delete(slot);
    }
    places = rows;
    for (const place of rows) {
      if (seen.has(place.id)) continue;
      let heard;
      const first = new Promise((resolve) => (heard = resolve));
      seen.set(place.id, { account: place.account, doc: null, opened: null, before: place.pingAt, late: false, first });
      watch(`status ${place.id}`, fb.watchDoc(paths.status(uid(), place.id), (doc) => void status(place, doc).catch(lost).finally(heard), () => (lost(), heard())));
      ping(place);
    }
  }

  /**
   * Deletes what became a day old while nobody deleted it. Nothing can be due before the oldest left is a day old, nor, when none is left,
   * before a day from now: so the browser remembers that time, and asks the database nothing until then. One read a look.
   */
  async function sweep(place) {
    const owner = uid();
    const computer = `${place.id} ${place.account}`;
    if (clock() < (await kept.due(owner, computer))) return;
    // No more deletions than there are places, whatever the database says.
    for (let left = QUESTION_SLOTS.length; ; left -= 1) {
      const oldest = await fb.oldest(paths.questions(owner, place.id));
      // A time the database hasn't set yet is one just now.
      const asked = ms(oldest?.askedAt);
      const due = (Number.isFinite(asked) ? asked : clock()) + QUESTION_KEPT_MS;
      if (!oldest || due > clock() || !left) return kept.setDue(owner, computer, due);
      await fb.remove(paths.question(owner, place.id, oldest.id));
    }
  }

  /** One computer after another. Silent: what failed isn't remembered as done, and is tried at the next opening. */
  async function sweepAll(rows) {
    for (const place of rows) await sweep(place).catch(() => {});
  }

  /** Waits on the one question of this tab, and opens what comes back with the key of the computer it was sent to. */
  function awaitAnswer() {
    const mine = asked;
    const { slot, id, nonce } = mine;
    const missing = () => {
      reply = { status: "error", failure: "failed", message: mine.sent ? MADE_WAY : NOT_SENT };
      changed();
    };
    if (!nonce) return missing();
    const path = paths.question(uid(), slot, id);
    watch(
      "question",
      fb.watchDoc(
        path,
        async (doc) => {
          if (asked !== mine) return;
          // Still listened to: one written as the page was left can turn up a moment later.
          if (doc?.question?.iv !== mine.iv) return missing();
          mine.sent = true;
          if (doc.status === "cancelled") forget();
          if (doc.status === "open") reply = null;
          if (doc.status === "cancelled" || doc.status === "open") return changed();
          const computer = data.computers.find((c) => c.slot === slot);
          if (!computer?.key) return;
          const opened = await openAnswer({ browser: pair, computer, uid: uid(), id, nonce, doc });
          if (asked !== mine) return;
          if (opened?.ok) reply = { status: "done", answer: opened.answer, links: opened.links, by: opened.by, complete: opened.complete };
          else reply = { status: "error", failure: opened?.failure ?? "failed", message: opened?.message ?? "Your computer didn't send back an answer this browser can open.", next: opened?.next ?? null };
          unwatch("question");
          changed();
        },
        lost,
      ),
    );
  }

  async function signedIn(user) {
    for (const name of [...watching.keys()]) unwatch(name);
    seen.clear();
    places = [];
    tally = null;
    data.user = user;
    // Signed out, or somebody else signed in: what was typed and asked here was the one before's.
    if (owner && owner !== user?.uid) {
      asked = reply = null;
      data.downloadedAt = null;
      Object.assign(ui, { page: "home", removing: null, removingBrowser: null, draft: "", asked: false });
    }
    owner = user?.uid ?? null;
    if (!user) {
      asked = reply = pending = offered = null;
      data.join = null;
      changed();
      ready();
      return;
    }
    pair = await kept.pair(user.uid);
    me = await keyName(await publicOf(pair));
    dropped.clear();
    keys = await kept.computers(user.uid);
    let first = true;
    watch(
      "computers",
      fb.watch(
        paths.computers(user.uid),
        (rows) => {
          listed(rows);
          changed();
          // Only now is it known which screen this is; before it, a half would send the person to the other.
          if (first && asked) awaitAnswer();
          if (first) void sweepAll(rows);
          first = false;
          // A computer's own word says whether this browser has been taken off it, and that is the other half's screen: said too early, the two
          // halves would send a removed browser back and forth for as long as it is open.
          void Promise.all(rows.map((place) => keys[place.account] && seen.get(place.id)?.first)).then(ready);
        },
        () => {
          lost();
          ready();
        },
      ),
    );
    kept.ahead(user.uid).then((ahead) => sweepJoins(api(), user.uid, clock() + ahead)).catch(() => {});
  }

  /* ----------------------------------------------------------- the code */

  async function dropCode() {
    const was = pending ?? offered?.was;
    pending = offered = null;
    unwatch("join");
    if (was) await closeJoin(api(), uid(), was, null, []);
  }

  async function answered(doc) {
    const was = pending;
    if (!was) return;
    const read = await readAnswer(was, pair, doc, clock());
    if (!read || pending !== was) return;
    pending = null;
    unwatch("join");
    await learn(doc.createdAt, was.sent, was.acked);
    if (read.computer) {
      // Somebody who read the code off the screen can have answered with a computer of their own, so the person is asked first.
      const word = await wordOf(was.browserKey, read.computer.key);
      offered = { was, read, answeredAt: ms(doc.answeredAt) };
      // Half a minute short of what the computer waits, so that a late yes doesn't add one that has given up.
      data.join = { ...data.join, ask: { id: read.computer.id, name: read.computer.name, word, until: clock() + ADD_WITHIN_MS - 30_000 } };
    } else {
      data.join = { ...data.join, answer: read.declined ? "no" : "bad" };
      await closeJoin(api(), uid(), was, null, []);
    }
    changed();
  }

  /** The person's yes or no to the word: only a yes keeps the computer's key and gives it a place. */
  async function judged(yes) {
    const at = offered;
    // A yes too late adds nothing: the computer has given up. A no counts whenever it comes.
    if (!at || (yes && clock() >= data.join.ask.until)) return;
    offered = null;
    if (!yes) {
      // A computer already in the list let this browser in by its own yes: the no takes that back, and says so only once it is written.
      const had = data.computers.find((c) => c.id === at.read.computer.id);
      const owner = uid();
      const { code, startedAt, expiresAt } = data.join;
      const screen = (listed) => ({ code, startedAt, expiresAt, answer: "word", listed });
      const shown = (data.join = screen(had ? "taking" : false));
      if (had) {
        changed();
        let listed = "taken";
        try {
          await removeBrowser(api(), owner, me, [had]);
        } catch {
          listed = "refused";
        }
        if (data.join === shown) data.join = screen(listed);
        else if (listed === "refused") data.notice = NOTICES.notTaken;
      }
      // A join left behind is swept the next time the page opens.
      if (at.was) await closeJoin(api(), owner, at.was, null, []).catch(() => {});
      return;
    }
    let grant;
    try {
      // The key is kept before the place is written, so that the new computer is this browser's from the first look.
      keys = await kept.remember(uid(), { ...at.read.computer, at: at.answeredAt });
      dropped.clear();
      grant = await closeJoin(api(), uid(), at.was, at.read, data.computers);
    } catch (error) {
      offered = at; // the press can be made again
      throw error;
    }
    data.join = null;
    data.downloadedAt = null;
    ui.page = "home";
    if (!grant) data.notice = NOTICES.tenFull;
    else if (!grant.doc) await status(places.find((p) => p.id === grant.slot), seen.get(grant.slot)?.doc ?? null);
  }

  async function newCode() {
    await dropCode();
    const now = clock();
    const next = await startJoin({ uid: uid(), email: data.user.email, browser: pair, label: data.browserName, have: howMany(data.computers), now });
    try {
      await fb.commit(codeWrites(uid(), next));
    } catch (error) {
      if (!refused(error)) throw error;
      data.join = null;
      data.notice = NOTICES.codeSoon;
      return;
    }
    pending = { ...next, sent: now, acked: clock() };
    data.join = { code: next.code, startedAt: now, expiresAt: next.expiresAt, answer: null };
    ui.page = "home";
    watch("join", fb.watchDoc(paths.join(next.join), (doc) => void answered(doc).catch(lost), lost));
  }

  /* -------------------------------------------------------- questions */

  /** One go at writing a question into a place, with each count the day could ask for, while it is still wanted. True when the rules took it. */
  async function written(owner, computer, id, doc, still) {
    for (const count of nextCounts(tally, clock())) {
      if (!still()) return false;
      try {
        await fb.commit(questionWrites(owner, computer.slot, id, doc, count));
        tally = { at: clock(), count };
        return true;
      } catch (error) {
        if (!refused(error)) throw error;
      }
    }
    return false;
  }

  const readTally = async (owner) => {
    const doc = await fb.get(paths.questionTally(owner));
    return doc ? { at: ms(doc.at), count: doc.count } : null;
  };

  async function send(text) {
    const computer = data.computers.find((c) => c.slot === asked?.slot && c.known) ?? data.computers.find((c) => c.known && c.there === "yes" && c.ready) ?? data.computers.find((c) => c.known);
    if (!computer) return;
    const owner = uid();
    const mine = { slot: computer.slot, id: null, text, at: clock() };
    asked = mine;
    reply = null;
    unwatch("question");
    changed();
    /**
     * Not cancelled, signed out or given up since. If it was, nothing more is written or said. What is already on its way is stopped by the cancel
     * itself: the database takes one page's writes in their order. A second stop from here could hit the next question in the same place.
     */
    const still = () => asked === mine;
    const failed = (message) => {
      if (!still()) return;
      reply = { status: "error", failure: "failed", message };
      changed();
    };
    try {
      const ahead = await kept.ahead(owner);
      tally ??= await readTally(owner);
      // Twice at most: another browser of the person's may take the place or raise the count between the look and the write.
      for (const again of [false, true]) {
        if (again) tally = await readTally(owner);
        const rows = (await fb.list(paths.questions(owner, computer.slot))).map((q) => ({ ...q, askedAt: ms(q.askedAt) }));
        if (!still()) return;
        // Refused because it is there already: the line went before the confirmation, and Firebase wrote it a second time. Asked again elsewhere it
        // would be answered twice, on the person's plan.
        if (mine.iv && rows.some((q) => q.id === mine.id && q.question?.iv === mine.iv)) {
          mine.sent = true;
          awaitAnswer();
          return changed();
        }
        const id = questionSlot(rows, clock() + ahead);
        if (!id) return failed(FIVE_WAIT);
        const made = await sealQuestion({ browser: pair, computer, uid: owner, id, text, now: clock() + ahead });
        if (!still()) return;
        Object.assign(mine, { id, nonce: made.nonce, iv: made.doc.question.iv });
        keep();
        const sent = clock();
        const out = await written(owner, computer, id, made.doc, still);
        if (!still()) return;
        if (!out) continue;
        const acked = clock();
        mine.sent = true;
        awaitAnswer();
        changed();
        // Read once for the cloud's stamp, after everything else: the next question is sealed by it.
        const back = await fb.get(paths.question(owner, computer.slot, id)).catch(() => null);
        if (data.user?.uid === owner) await learn(back?.askedAt, sent, acked).catch(() => {});
        return;
      }
      failed(tally && tally.count >= QUESTIONS_A_DAY && sameDay(tally.at, clock()) ? TOO_MANY : FIVE_WAIT);
    } catch {
      failed(NOT_SENT);
    }
  }

  async function cancel() {
    const was = asked;
    asked = reply = null;
    unwatch("question");
    changed();
    // Without a nonce nothing of it was written, and nothing will be.
    if (!was?.nonce) return;
    try {
      await fb.commit([
        // It names the question by its sealed box, which the rules let nobody change: a cancel that waited for the network and comes when another
        // device's question has the place is refused.
        { merge: paths.question(uid(), was.slot, was.id), data: { status: "cancelled", "question.iv": was.iv }, stamps: [] },
        // The rules let the bell ring for a cancelled question that is named.
        { merge: paths.computer(uid(), was.slot), data: { stopped: was.id }, stamps: ["askedAt"] },
      ]);
    } catch (error) {
      // Answered already, never written, or its place given to another question: there is nothing left to stop.
      if (!refused(error)) throw error;
    }
  }

  const forget = () => {
    asked = reply = null;
    unwatch("question");
  };

  /* ---------------------------------------------------------- presses */

  const actions = {
    // Called straight from the press: a browser blocks a sign-in window that opens later.
    signIn: () => {
      ui.deleted = false;
      ui.page = "home";
      return fb.signIn();
    },
    // Home only once it is done (signedIn): with a computer, Home is the other half's page, and going there would cut the sign-out off.
    signOut: () => fb.signOut(),
    async deleteAll() {
      const owner = uid();
      try {
        // Firebase deletes an account only after a recent sign-in, so it is asked for before anything is deleted.
        await fb.reauth();
      } catch {
        data.notice = NOTICES.notDeleted;
        return;
      }
      for (const name of [...watching.keys()]) unwatch(name);
      try {
        await deleteEverything(api(), owner);
      } catch {
        data.notice = NOTICES.halfDeleted;
        return;
      }
      await kept.clear(owner);
      pending = offered = null;
      Object.assign(data, { user: null, computers: [], browsers: [], question: null, join: null, downloadedAt: null });
      Object.assign(ui, { page: "home", removing: null, removingBrowser: null, draft: "", asked: false, deleted: true });
      places = [];
      asked = reply = null;
    },
    download() {
      const address = data.packages?.[data.system];
      if (!address) {
        data.notice = NOTICES.noPackage;
        return;
      }
      data.downloadedAt = clock();
      open(address);
    },
    newCode,
    sameWord: () => judged(true),
    otherWord: () => judged(false),
    async stopCode() {
      data.join = null;
      await dropCode();
    },
    ask: ({ text }) => send(text),
    retry: () => asked && send(asked.text),
    cancel,
    clear() {
      forget();
      ui.draft = "";
    },
    checkAgain() {
      forget();
      places.forEach(ping);
    },
    async confirmRemoveBrowser() {
      const browser = data.browsers[ui.removingBrowser];
      ui.removingBrowser = null;
      if (!browser) return;
      if (browser.mine) forget();
      try {
        await removeBrowser(api(), uid(), browser.id, data.computers);
      } catch {
        data.notice = NOTICES.notRemoved;
        return;
      }
      dropped.add(browser.id);
      arrange();
    },
    async confirmRemove() {
      const computer = data.computers[ui.removing];
      ui.removing = null;
      if (!computer) return;
      if (asked?.slot === computer.slot) forget();
      await removeComputer(api(), uid(), computer.slot);
      keys = await kept.forget(uid(), computer.id);
      if (data.computers.length <= 1) ui.page = "home";
    },
  };

  data.downloadedAt = held?.downloadedAt ?? null;
  const stop = fb.onUser((user) => void signedIn(user).catch(() => (lost(), ready())));

  return {
    data,
    ui,
    now: clock,
    keep,
    events: [],
    ready: whenReady,
    subscribe: (fn) => (listeners.add(fn), () => listeners.delete(fn)),
    /** One of the page's presses; an unknown one does nothing. The promise is for a test: the page doesn't wait. */
    do(action, detail) {
      data.notice = null;
      let done;
      try {
        done = Promise.resolve(actions[action]?.(detail ?? {}));
      } catch (error) {
        done = Promise.reject(error);
      }
      changed();
      return done.then(changed, lost);
    },
    happen() {},
    /** A code that has run out is taken out of the database. */
    tick() {
      const late = offered && clock() >= (data.join?.ask?.until ?? 0);
      if (late && data.computers.some((c) => c.id === offered.read.computer.id)) {
        // That computer has its place already and may have let this browser in, so a no is still taken: only the code goes.
        const was = offered.was;
        offered.was = null;
        if (was) closeJoin(api(), uid(), was, null, []).catch(lost);
      } else if (late || (pending && clock() >= pending.expiresAt)) dropCode().catch(lost);
      changed();
    },
    stop() {
      stop();
      for (const name of [...watching.keys()]) unwatch(name);
    },
  };
}
