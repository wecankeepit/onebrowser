/**
 * Card NU5: what the shared page puts into the cloud and takes out of it, and every check it makes on the way. No Firebase here: these
 * make and read the documents of docs/new-users-cloud.md, and the page's own sign-in and Firestore (not built) carry them.
 *
 * A computer's public key is taken only from a join that checks out against the code this browser made, never from another document;
 * an answer is shown only if it opens with that key and names the question it answers.
 */
import {
  belongs, browserFields, checkHolds, CODE_LIFE_MS, COMPUTER_SLOTS, computerFields, deriveCode, directionKeys, keyName, makeCheck, newCode, newNonce,
  paths, publicOf, QUESTION_LIFE_MS, QUESTION_SLOTS, seal, unseal,
} from "../src/home/seal.js";

/** After a press or a question, how long the page waits before it says the computer isn't answering. */
export const THERE_MS = 15_000;

/** How many computers of each system the account already has, for the new one's suggested name. */
export const howMany = (computers) => Object.fromEntries(["mac", "windows", "linux"].map((system) => [system, computers.filter((c) => c.system === system).length]));

/** A new code and the join to write under its name. `browser` is this browser's own pair, `label` what it says it is. `createdAt` is the cloud's clock, set on writing. */
export async function startJoin({ uid, email, browser, label = "A browser", have, now }) {
  const code = newCode();
  const { join, checkKey } = await deriveCode(code);
  const browserKey = await publicOf(browser);
  const doc = { owner: uid, email, browserKey, browser: label, have };
  doc.check = await makeCheck(checkKey, "browser", browserFields(doc));
  return { code, join, checkKey, expiresAt: now + CODE_LIFE_MS, browserKey, doc };
}

async function keysFor({ browser, computer, uid }) {
  const name = await keyName(await publicOf(browser));
  return { name, keys: await directionKeys(browser.privateKey, computer.key, { uid, computer: computer.id, browser: name }) };
}

/**
 * What a join says now: null while unanswered; `{declined}` when the computer said no; `{bad}` when something was changed on the way or
 * it came after the code ran out; else the computer, with the key to seal to and the name it was given there.
 */
export async function readAnswer(pending, browser, doc, now) {
  if (!doc?.answer) return null;
  if (now >= pending.expiresAt) return { bad: true };
  if (doc.answer !== "yes") return { declined: true };
  // The page's own account, key and counts, not the document's: what was checked is what this browser wrote.
  const read = { ...doc, owner: pending.doc.owner, browserKey: pending.browserKey };
  if (!(await checkHolds(pending.checkKey, doc.computerCheck, "computer", computerFields(read)))) return { bad: true };
  const computer = { id: doc.computer, key: doc.computerKey, system: doc.system };
  const { keys } = await keysFor({ browser, computer, uid: pending.doc.owner });
  const named = await unseal(keys.answer, doc.sealedName, belongs(pending.doc.owner, computer.id, pending.join, "name"));
  if (typeof named?.name !== "string") return { bad: true };
  return { computer: { ...computer, name: named.name } };
}

/**
 * The computer's place and the document to write there, for a computer that answered yes. A computer the account already has keeps its
 * place (`doc` is null: nothing to write). Null when all ten places are taken.
 */
export function grantFor(pending, computer, computers) {
  const held = computers.find((c) => c.id === computer.id);
  if (held) return { slot: held.slot, doc: null };
  const slot = COMPUTER_SLOTS.find((s) => !computers.some((c) => c.slot === s));
  return slot ? { slot, doc: { join: pending.join, account: computer.id, system: computer.system } } : null;
}

/**
 * The join holds the person's e-mail address, so it goes as soon as its computer is added or refused, its code cancelled or run out: in one
 * write with the computer's place where there is one to make. `read` is what `readAnswer` gave, or null where there was no answer.
 * Returns the computer's place, or null where none was made.
 */
export async function closeJoin(cloud, uid, pending, read, computers) {
  const grant = read?.computer ? grantFor(pending, read.computer, computers) : null;
  // What a removal that broke off left there is not this computer's.
  if (grant?.doc) await removeGones(cloud, uid, grant.slot);
  const place = grant?.doc ? [{ set: paths.computer(uid, grant.slot), data: grant.doc, stamps: ["addedAt"] }] : [];
  await cloud.commit([...place, { remove: paths.join(pending.join) }]);
  return grant;
}

/**
 * On opening: joins left by a page that was closed before their code ran out. One without a time is one being written this moment (a code asked for
 * right after signing in): the cloud hasn't set its time yet, and it is no old one. `now` is this device's best guess at the cloud's time and only
 * says whether to look closer: a code may be on another device's screen, so what is deleted goes by the cloud's own time, asked for only then.
 */
export async function sweepJoins(cloud, uid, now) {
  const over = (at) => (join) => Number.isFinite(join.createdAt) && at - join.createdAt >= CODE_LIFE_MS;
  const old = (await cloud.joinsOf(uid)).filter(over(now));
  if (!old.length) return;
  for (const join of old.filter(over(await cloud.time()))) await cloud.remove(paths.join(join.id));
}

/**
 * The place for the next question, out of what the page already sees of this computer's (`{id, status, askedAt}`): an empty one, else
 * the oldest finished one, else one left open longer than a computer would answer. Null when five are waiting.
 */
export function questionSlot(questions, now) {
  const held = new Map(questions.map((q) => [q.id, q]));
  const free = QUESTION_SLOTS.find((id) => !held.has(id));
  if (free) return free;
  const oldest = (list) => list.sort((a, b) => a.askedAt - b.askedAt)[0]?.id ?? null;
  return oldest(questions.filter((q) => q.status !== "open")) ?? oldest(questions.filter((q) => now - q.askedAt > QUESTION_LIFE_MS));
}

/** As the rules have it: so many questions a day (UTC), and a new code at most this often. */
export const QUESTIONS_A_DAY = 100;
export const CODE_EVERY_MS = 30_000;

const day = (ms) => Math.floor(ms / 86_400_000);

/**
 * The counts to try for the next question, the likelier first, out of the tally as last read (`{at, count}` or null). Which day it is, the
 * cloud's clock decides, not this one's: near midnight the second is the right one. None over the day's most.
 */
export function nextCounts(tally, now) {
  if (!tally) return [1];
  const both = day(tally.at) === day(now) ? [tally.count + 1, 1] : [1, tally.count + 1];
  return both.filter((count) => count <= QUESTIONS_A_DAY);
}

/**
 * One question's write, all or nothing: the tally, the question and the computer's bell. `count` is one of `nextCounts`.
 */
export const questionWrites = (uid, slot, id, doc, count) => [
  { set: paths.questionTally(uid), data: { count, last: `${slot}/${id}` }, stamps: ["at"] },
  { set: paths.question(uid, slot, id), data: doc, stamps: ["askedAt"] },
  { merge: paths.computer(uid, slot), data: {}, stamps: ["askedAt"] },
];

/** A new code's write: the join, and the tally that names it. Refused within thirty seconds of the last. */
export const codeWrites = (uid, pending) => [
  { set: paths.codeTally(uid), data: { join: pending.join }, stamps: ["at"] },
  { set: paths.join(pending.join), data: pending.doc, stamps: ["createdAt"] },
];

/**
 * The question document for a computer this browser knows, and the name its answer must carry. `askedAt` is set by the cloud on writing.
 * The page writes it together with the computer's bell (`askedAt` on its place), and rings the same bell when it cancels.
 */
export async function sealQuestion({ browser, computer, uid, id, text, now }) {
  const { name, keys } = await keysFor({ browser, computer, uid });
  const nonce = newNonce();
  return { nonce, doc: { browser: name, question: await seal(keys.question, { id: nonce, text, askedAt: now }, belongs(uid, computer.id, id, "question")), status: "open" } };
}

/** The answer inside a question document, or null when there is none this browser can trust. */
export async function openAnswer({ browser, computer, uid, id, nonce, doc }) {
  if (!doc?.answer) return null;
  const { keys } = await keysFor({ browser, computer, uid });
  const reply = await unseal(keys.answer, doc.answer, belongs(uid, computer.id, id, "answer"));
  return reply?.id === nonce ? reply : null;
}

/** A computer's status: that it is up is in the clear; its name, which program, and what to do next, are sealed to this browser. */
export async function openStatus({ browser, computer, uid, doc }) {
  const { name, keys } = await keysFor({ browser, computer, uid });
  const mine = doc?.sealed?.[name];
  return mine ? unseal(keys.answer, mine, belongs(uid, computer.id, "status", "status")) : null;
}

/** Whether a computer has answered the page's "are you there": both times are the cloud's own. */
export const answeredPing = (pingAt, status) => !!status && status.up === true && Date.parse(status.lastSeen) >= Date.parse(pingAt);

/**
 * "Delete everything about me": every document of this person, then the sign-in account itself. `cloud` is the page's own connection
 * (`list`, `joinsOf`, `commit`, `remove`, `deleteAccount`). Each computer notices its place gone and forgets this account. A run broken off can be
 * run again: the removals are looked for in all ten places, whether or not a computer is still listed there.
 */
export async function deleteEverything(cloud, uid) {
  for (const { id: slot } of await cloud.list(paths.computers(uid))) await removePlace(cloud, uid, slot);
  // Once no computer has a place, none can write it again.
  await cloud.remove(paths.turns(uid));
  for (const slot of COMPUTER_SLOTS) await removeGones(cloud, uid, slot);
  for (const join of await cloud.joinsOf(uid)) await cloud.remove(paths.join(join.id));
  // The tallies, which the rules let go of only just after a sign-in: the caller asks for one first.
  for (const path of [paths.questionTally(uid), paths.codeTally(uid)]) await cloud.remove(path);
  await cloud.deleteAccount();
}

/** Removing one computer: the same, for its place. */
export async function removeComputer(cloud, uid, slot) {
  await removePlace(cloud, uid, slot);
  await removeGones(cloud, uid, slot);
}

/**
 * A computer's place with its questions and status, all in one write: a computer still at work may write until its place is gone, and what it wrote
 * between two deletions would stay for good, as nobody lists what is under a place that isn't there.
 */
const placeRemovals = (uid, slot) => [...QUESTION_SLOTS.map((id) => paths.question(uid, slot, id)), paths.status(uid, slot), paths.computer(uid, slot)].map((remove) => ({ remove }));

/**
 * The same write marks the computer's row among the turns (src/computers/turns.ts), so that the others get them back two hours later. The rules let the place go only so;
 * where the computer wrote its first row between the look and the write, it is looked at once more.
 */
async function removePlace(cloud, uid, slot) {
  for (let more = 2; ; more--) {
    const [computer, turns] = [await cloud.get(paths.computer(uid, slot)), await cloud.get(paths.turns(uid))];
    const row = computer && turns?.rows?.[computer.account];
    const mark = row && !row.gone ? [{ merge: paths.turns(uid), data: { left: computer.account }, stamps: [`rows.${computer.account}.gone`] }] : [];
    try {
      return void (await cloud.commit([...placeRemovals(uid, slot), ...mark]));
    } catch (error) {
      if (error?.code !== "permission-denied" || more === 0) throw error;
    }
  }
}

/**
 * Removals are let go only once their computer's place is gone: before that nobody takes one back. So this can't be in that write, and what a run
 * broken off here leaves is cleared before the place is given again, and by "Delete everything about me".
 */
async function removeGones(cloud, uid, slot) {
  for (const gone of await cloud.list(paths.gones(uid, slot))) await cloud.remove(paths.gone(uid, slot, gone.id));
}

/** One removal's write, all or nothing: the removal, and the computer's bell, which names it. */
export const removalWrites = (uid, slot, browser) => [
  { set: paths.gone(uid, slot, browser), data: {}, stamps: ["at"] },
  { merge: paths.computer(uid, slot), data: { removed: browser }, stamps: ["pingAt"] },
];

/**
 * Removing one browser: a removal written under every computer, and each computer rung so that it looks now. A computer that is off
 * looks when it is on again. `computers` are the page's (`{slot}`). Not counted: the browser being removed could use a count up first.
 * Returns only once every computer's removal is written.
 */
export async function removeBrowser(cloud, uid, browser, computers) {
  for (const { slot } of computers) {
    try {
      await cloud.commit(removalWrites(uid, slot, browser));
    } catch (error) {
      // A second try within the bell's rest, where the removal already stands: nothing is left to do there.
      if (error?.code !== "permission-denied" || !(await cloud.get(paths.gone(uid, slot, browser)))) throw error;
    }
  }
}
