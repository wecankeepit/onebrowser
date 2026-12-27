/**
 * Card NU5: what one person, or a removed computer, can reach of another's, and the standing connection against a real Firestore.
 * firestore.home.rules in the local emulator under a `demo-` project (which never reaches a real one). The computers are the real
 * HomeService with its real connection; the sign-in is a stand-in that hands the emulator unsigned tokens.
 *
 * Skipped unless an emulator is named, so the ordinary suite starts nothing. To run it:
 *
 *   firebase emulators:exec --only firestore --project demo-onebrowser "npx vitest run test/home-rules.test.ts"
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { connect, createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cloud as pageCloud } from "../hosting-app/cloud.js";
import { kept as keyStore } from "../hosting-app/keep.js";
import { answeredPing, closeJoin, codeWrites, deleteEverything, grantFor, nextCounts, openAnswer, openStatus, questionWrites, readAnswer, removalWrites, removeComputer, type Cloud, type Write } from "../hosting-app/link.js";
import { COMPUTER_SLOTS, QUESTION_KEPT_MS } from "../src/home/seal.js";
import { HomeService, type HomeDeps } from "../src/home/service.ts";
import { firestoreWatch } from "../src/home/watch.ts";
import { decodeFields, encode, encodeFields } from "../src/seats/bridge/firestore.ts";
import { ANSWER, browserOf, PAGE, PROJECT, QUESTION, standInAsk, standInFetch, token } from "./home-kit.ts";

const HOST = process.env["FIRESTORE_EMULATOR_HOST"];
const BASE = `http://${HOST}/v1`;
const ROOT = `projects/${PROJECT}/databases/(default)/documents`;
const RULES = readFileSync("firestore.home.rules", "utf8");

/** `a.b` names a field inside another, as Firebase's own code takes it. */
const nested = (data: Record<string, unknown>) => {
  const made: Record<string, any> = {};
  for (const [name, value] of Object.entries(data)) {
    const [outer, inner] = name.split(".") as [string, string?];
    made[outer] = inner ? { ...made[outer], [inner]: value } : value;
  }
  return made;
};

/** A field's path as REST wants it: a name that is more than letters and digits stands in backquotes. */
const quoted = (path: string) => (path.includes("`") ? path : path.split(".").map((name) => (/^[A-Za-z_]\w*$/.test(name) ? name : `\`${name}\``)).join("."));

/** Plain REST calls as somebody: the status says whether the rules let it through. */
function as(bearer: string | null) {
  const call = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> => {
    const response = await fetch(`${BASE}/${path}`, {
      method,
      headers: { ...(bearer ? { authorization: `Bearer ${bearer}` } : {}), "content-type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    return { status: response.status, body: await response.json().catch(() => null) };
  };
  /** A whole document, or only `mask`; `stamps` are set to the server's clock. */
  const write = (path: string, data: Record<string, unknown>, options: { mask?: string[]; stamps?: string[]; on?: string | null } = {}) =>
    call("POST", `${ROOT}:commit`, {
      writes: [
        {
          update: { name: `${ROOT}/${path}`, fields: encodeFields(data) },
          ...(options.mask ? { updateMask: { fieldPaths: options.mask } } : {}),
          ...(options.stamps ? { updateTransforms: options.stamps.map((fieldPath) => ({ fieldPath: quoted(fieldPath), setToServerValue: "REQUEST_TIME" })) } : {}),
          ...(options.on === undefined ? {} : { currentDocument: options.on === null ? { exists: false } : { updateTime: options.on } }),
        },
      ],
    });
  /** Several writes, all or nothing, as the page asks for them. A `merge` changes only the fields it names, of a document that is there. */
  const commit = (writes: Write[]) =>
    call("POST", `${ROOT}:commit`, {
      writes: writes.map((w) => {
        if ("remove" in w) return { delete: `${ROOT}/${w.remove}` };
        const stamps = { updateTransforms: w.stamps.map((fieldPath) => ({ fieldPath: quoted(fieldPath), setToServerValue: "REQUEST_TIME" })) };
        return "merge" in w
          ? { update: { name: `${ROOT}/${w.merge}`, fields: encodeFields(nested(w.data)) }, updateMask: { fieldPaths: Object.keys(w.data) }, ...stamps }
          : { update: { name: `${ROOT}/${w.set}`, fields: encodeFields(w.data) }, ...stamps };
      }),
    });
  const query = (parent: string, collectionId: string, deep = false, where?: [string, unknown]) =>
    call("POST", `${ROOT}${parent ? `/${parent}` : ""}:runQuery`, {
      structuredQuery: {
        from: [{ collectionId, allDescendants: deep }],
        ...(where ? { where: { fieldFilter: { field: { fieldPath: where[0] }, op: "EQUAL", value: encode(where[1]) } } } : {}),
        limit: 20,
      },
    });
  return {
    get: (path: string) => call("GET", `${ROOT}/${path}`),
    list: (path: string) => call("GET", `${ROOT}/${path}`),
    remove: (path: string) => call("DELETE", `${ROOT}/${path}`),
    write,
    commit,
    query,
  };
}
type Caller = ReturnType<typeof as>;
/** The emulator's own key to everything: to look, and to set up what a clock would. */
const admin = as("owner");
const person = (uid: string, email = `${uid}@example.com`) => as(token(uid, "google.com", { email }));
const dataOf = (answer: { body: any }) => decodeFields(answer.body.fields) as Record<string, any>;

/** The tally as the page reads it, looked at with the key to everything so that a refusal below is never for want of the right count. */
async function tallyOf(uid: string): Promise<{ at: number; count: number } | null> {
  const held = await admin.get(`users/${uid}/limits/questions`);
  if (held.status !== 200) return null;
  const { at, count } = dataOf(held);
  return { at: Date.parse(at), count };
}
/** A question written the way the page writes it: with its count and the computer's bell. */
const put = async (who: Caller, uid: string, slot: string, id: string, doc: Record<string, unknown>) =>
  who.commit(questionWrites(uid, slot, id, doc, nextCounts(await tallyOf(uid), Date.now())[0]!));
/** A removal written the way the page writes it: with the computer's bell, which names it. */
const removal = (who: Caller, uid: string, slot: string, browser: string) => who.commit(removalWrites(uid, slot, browser));
/** A code's join written the way the page writes it, as if the thirty seconds were over. */
const make = async (who: Caller, uid: string, name: string, data: Record<string, unknown>) => {
  await admin.remove(`users/${uid}/limits/code`);
  return who.commit(codeWrites(uid, { join: name, doc: data }));
};
const accepted = (answer: { status: number; body: any }) => expect(answer.status, JSON.stringify(answer.body)).toBe(200);

async function until(what: () => Promise<boolean> | boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await what())) {
    if (Date.now() > end) throw new Error("it did not happen");
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

/** A relay between the computer and the emulator, so that the network can be cut. */
async function relay() {
  const [host, port] = HOST!.split(":") as [string, string];
  const open = new Set<Socket>();
  let up = true;
  const server: Server = createServer((inbound) => {
    if (!up) return void inbound.destroy();
    const outbound = connect(Number(port), host);
    for (const socket of [inbound, outbound]) {
      open.add(socket);
      socket.on("error", () => undefined).on("close", () => (open.delete(socket), inbound.destroy(), outbound.destroy()));
    }
    inbound.pipe(outbound).pipe(inbound);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    port: (server.address() as { port: number }).port,
    cut: () => {
      up = false;
      for (const socket of open) socket.destroy();
    },
    mend: () => (up = true),
    close: () => {
      for (const socket of open) socket.destroy();
      server.close();
    },
  };
}

/** A person with a browser and a computer, joined the way the page and the computer do it, with one question answered. */
async function side(uid: string, computerId: string, over: Partial<HomeDeps> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ob-home-rules-"));
  const network = await relay();
  const net = standInFetch([computerId], fetch);
  const programs = standInAsk();
  const listen = { host: "127.0.0.1", port: network.port, insecure: true };
  let listening = false;
  const home = new HomeService({
    page: () => PAGE,
    ask: programs.ask,
    dir,
    fetch: net.fetch,
    endpoints: { identity: "https://identity.invalid", token: "https://token.invalid", firestore: BASE, listen },
    watch: (to, events) => firestoreWatch(listen)(to, { ...events, docs: (name, docs) => ((listening = true), events.docs(name, docs)) }),
    system: "linux",
    retryMs: 200,
    ...over,
  });
  const browser = await browserOf(uid, `${uid}@example.com`);
  const me = person(uid);
  const pending = await browser.code();
  accepted(await me.commit(codeWrites(uid, pending)));
  expect(await home.enter(pending.code)).toMatchObject({ state: "confirm", account: `${uid}@example.com` });
  expect((await home.answer(true)).state).toBe("adding");
  const answeredJoin = dataOf(await me.get(`joins/${pending.join}`));
  expect(answeredJoin).not.toHaveProperty("email");
  const read = await readAnswer(pending, browser.pair, answeredJoin, Date.now());
  // A person compares two words before the page writes the place. Written within the milliseconds in which the emulator makes up its first answer
  // to the computer, that answer lacks it and nothing says so later.
  await until(() => listening);
  const grant = (await closeJoin({ list: async () => [], commit: async (writes: Write[]) => accepted(await me.commit(writes)) } as unknown as Cloud, uid, pending, read, []))!;
  const at = `users/${uid}/computers/${grant.slot}`;
  expect((await admin.get(`joins/${pending.join}`)).status).toBe(404);
  await until(async () => (await me.get(`${at}/status/now`)).status === 200);
  const ask = async (slot: string) => put(me, uid, grant.slot, slot, await browser.question(read.computer, slot));
  const question = async (slot: string) => dataOf(await me.get(`${at}/questions/${slot}`));
  const answered = async (slot: string) => {
    await until(async () => (await question(slot))["status"] !== "open");
    return openAnswer({ browser: browser.pair, computer: read.computer, uid, id: slot, nonce: browser.nonces.get(slot)!, doc: await question(slot) });
  };
  expect((await ask("q0")).status).toBe(200);
  await answered("q0");
  return { uid, me, computer: read.computer, computerRest: as(token(computerId, "anonymous")), home, programs, browser, at, grant: grant.doc!, dir, network, ask, question, answered };
}
type Side = Awaited<ReturnType<typeof side>>;

/** The page's own cloud calls, over REST as that person. */
const cloudOf = (s: Side, deleted: string[]): Cloud => ({
  list: async (collection) => ((await s.me.list(collection)).body.documents ?? []).map((d: { name: string }) => ({ id: d.name.split("/").at(-1)! })),
  joinsOf: async (uid) => ((await s.me.query("", "joins", false, ["owner", uid])).body as any[]).filter((r) => r.document).map((r) => ({ id: r.document.name.split("/").at(-1)!, createdAt: Date.parse(dataOf({ body: r.document })["createdAt"]) })),
  commit: async (writes) => {
    let answer = await s.me.commit(writes);
    // Crossed with a write of the computer's: ABORTED, and Firebase's own code sends it again (`isPermanentWriteError`).
    for (let more = 2; more > 0 && answer.body?.error?.status === "ABORTED"; more--) answer = await s.me.commit(writes);
    if (answer.status === 403) throw Object.assign(new Error("refused"), { code: "permission-denied" });
    accepted(answer);
  },
  get: async (path) => {
    const answer = await s.me.get(path);
    return answer.status === 200 ? dataOf(answer) : null;
  },
  remove: async (path) => {
    const { status } = await s.me.remove(path);
    if (status === 403) throw Object.assign(new Error(path), { code: "permission-denied" });
    expect(status, path).toBe(200);
  },
  time: async () => Date.now(),
  deleteAccount: async () => void deleted.push(s.uid),
});

describe.skipIf(!HOST)("the shared page's rules and connection, in the emulator", () => {
  let a: Side;
  let b: Side;
  /** A join of Anna's that is still there: answered, and not yet deleted by the page. */
  const HERS = "a".repeat(32);
  const sides: Side[] = [];

  beforeAll(async () => {
    await fetch(`http://${HOST}/emulator/v1/${ROOT}`, { method: "DELETE" });
    const set = await fetch(`http://${HOST}/emulator/v1/projects/${PROJECT}:securityRules`, { method: "PUT", body: JSON.stringify({ rules: { files: [{ name: "firestore.rules", content: RULES }] } }) });
    expect(set.status, await set.text().catch(() => "")).toBe(200);
    sides.push((a = await side("anna", "computer-a")), (b = await side("ben", "computer-b")));
    await admin.write(`joins/${HERS}`, { owner: "anna", answer: "yes", computer: "computer-a", system: "linux", createdAt: new Date(), answeredAt: new Date() });
  }, 60_000);
  afterAll(async () => {
    for (const s of sides) {
      await s.home.stop();
      s.network.close();
      rmSync(s.dir, { recursive: true, force: true });
    }
  });

  it("lets a person and their own computer do the whole round", async () => {
    for (const s of [a, b]) {
      expect((await s.answered("q0")).answer).toBe(ANSWER);
      expect(s.programs.asked).toEqual([QUESTION]);
      const status = dataOf(await s.me.get(`${s.at}/status/now`));
      expect(await openStatus({ browser: s.browser.pair, computer: s.computer, uid: s.uid, doc: status })).toMatchObject({ name: "Linux computer", ready: "Antigravity" });
    }
    // Nothing of a question or an answer is readable even with the key to everything.
    const everything = JSON.stringify([(await admin.query("", "questions", true)).body, (await admin.query("", "status", true)).body]);
    for (const word of ["high tide", "harbour", "Linux computer", "Antigravity"]) expect(everything).not.toContain(word);
  });

  /** Every way there is to read, list, write or delete what is Anna's. */
  const reach = (who: Caller): [string, () => Promise<{ status: number; body: any }>][] => [
    ["read the join", () => who.get(`joins/${HERS}`)],
    ["read the place", () => who.get(a.at)],
    ["read the status", () => who.get(`${a.at}/status/now`)],
    ["read the question", () => who.get(`${a.at}/questions/q0`)],
    ["guess a join", () => who.get("joins/0123456789abcdef0123456789abcdef")],
    ["guess a question", () => who.get(`${a.at}/questions/q1`)],
    ["list joins", () => who.list("joins")],
    ["list users", () => who.list("users")],
    ["list her computers", () => who.list("users/anna/computers")],
    ["list her questions", () => who.list(`${a.at}/questions`)],
    ["list the status", () => who.list(`${a.at}/status`)],
    ["query her computer by its account", () => who.query("users/anna", "computers", false, ["account", "computer-a"])],
    ["query her open questions", () => who.query(a.at, "questions", false, ["status", "open"])],
    ["query joins", () => who.query("", "joins")],
    ["query joins by owner", () => who.query("", "joins", false, ["owner", "anna"])],
    ["query every question", () => who.query("", "questions", true)],
    ["query every computer", () => who.query("", "computers", true)],
    ["query every status", () => who.query("", "status", true)],
    ["ping her computer", () => who.write(a.at, {}, { mask: [], stamps: ["pingAt"] })],
    ["ring her computer", () => who.write(a.at, {}, { mask: [], stamps: ["askedAt"] })],
    ["take her computer's place", () => who.write(a.at, { account: "computer-b" }, { mask: ["account"] })],
    ["write her computer's status", () => who.write(`${a.at}/status/now`, { up: true, ready: true, sealed: {} }, { stamps: ["lastSeen"] })],
    ["ask her computer", () => who.write(`${a.at}/questions/q1`, { browser: "b", question: { iv: "a", box: "b" }, status: "open" }, { stamps: ["askedAt"] })],
    ["change her question", () => who.write(`${a.at}/questions/q0`, { status: "cancelled" }, { mask: ["status"] })],
    ["delete her question", () => who.remove(`${a.at}/questions/q0`)],
    ["delete her status", () => who.remove(`${a.at}/status/now`)],
    ["delete her computer", () => who.remove(a.at)],
    ["read her question tally", () => who.get("users/anna/limits/questions")],
    ["read her code tally", () => who.get("users/anna/limits/code")],
    ["raise her question tally", () => who.write("users/anna/limits/questions", { count: 2, last: "c0/q1" }, { stamps: ["at"] })],
    ["delete her question tally", () => who.remove("users/anna/limits/questions")],
    ["ring her computer as for a removal", () => who.write("users/anna/computers/c0", { removed: "b0123456789abcdef" }, { mask: ["removed"], stamps: ["pingAt"] })],
    ["write a tally of a new kind under her name", () => who.write("users/anna/limits/removals", { count: 1, last: "c0/b0123456789abcdef" }, { stamps: ["at"] })],
    ["delete her join", () => who.remove(`joins/${HERS}`)],
    ["write over her join", () => who.write(`joins/${HERS}`, { answer: "yes" }, { mask: ["answer"] })],
    ["claim her join", () => who.write(`joins/${HERS}`, { claim: "computer-b" }, { mask: ["claim"] })],
    ["remove a browser from her computer", () => who.write(`${a.at}/gone/b0123456789abcdef`, {}, { stamps: ["at"] })],
    ["read a removal of hers", () => who.get(`${a.at}/gone/b0123456789abcdef`)],
    ["list her removals", () => who.list(`${a.at}/gone`)],
    ["take back a removal of hers", () => who.remove(`${a.at}/gone/b0123456789abcdef`)],
  ];
  const nothingOfAnna = async (who: Caller, except: string[] = []) => {
    const got: string[] = [];
    for (const [what, attempt] of reach(who)) {
      if (except.includes(what)) continue;
      const { status } = await attempt();
      if (status !== 403) got.push(`${what}: ${status}`);
    }
    expect(got).toEqual([]);
  };
  const stillThere = async () => {
    expect((await admin.get(a.at)).status).toBe(200);
    expect(dataOf(await admin.get(`${a.at}/questions/q0`))["status"]).toBe("done");
    expect((await admin.get(`joins/${HERS}`)).status).toBe(200);
  };

  it("lets another person do nothing with it", async () => {
    await nothingOfAnna(b.me);
    await stillThere();
  });

  it("lets another person's computer do nothing with it", async () => {
    await nothingOfAnna(b.computerRest);
    await stillThere();
  });

  it("lets nobody else do anything with it: signed out, a new anonymous account, an address Google hasn't verified", async () => {
    await nothingOfAnna(as(null));
    await nothingOfAnna(as(token("somebody", "anonymous")));
    await nothingOfAnna(as(token("anna2", "google.com", { email: "anna@example.com", verified: false })));
    // A computer account is never a person, whatever uid it has.
    await nothingOfAnna(as(token("anna", "anonymous")));
    await stillThere();
  });

  it("lets a person remove a browser and never take it back, and only their computer can", async () => {
    const name = "b0123456789abcdef";
    const gone = `${b.at}/gone/${name}`;
    const spoiled = async (slot: string, browser: string, spoil: (writes: Write[]) => Write[] = (writes) => writes) => (await b.me.commit(spoil(removalWrites("ben", slot, browser)))).status;
    expect(await spoiled("c0", "somebody")).toBe(403);
    expect(await spoiled("c0", name, ([, bell]) => [{ set: gone, data: { more: "x" }, stamps: ["at"] }, bell!])).toBe(403);
    expect(await spoiled("c0", name, ([, bell]) => [{ set: gone, data: { at: new Date(Date.now() - 60_000) }, stamps: [] }, bell!])).toBe(403);
    expect(await spoiled("c9", name)).toBe(403);
    accepted(await removal(b.me, "ben", "c0", name));
    // Written again: the removal alone is taken, the bell with it not until it has rested.
    accepted(await b.me.commit([removalWrites("ben", "c0", name)[0]!]));
    expect((await b.me.remove(gone)).status).toBe(403);
    expect((await b.computerRest.get(gone)).status).toBe(200);
    expect((await b.computerRest.write(`${b.at}/gone/bfedcba9876543210`, {}, { stamps: ["at"] })).status).toBe(403);
    // The computer takes it back, when its person lets that browser in again.
    expect((await b.computerRest.remove(gone)).status).toBe(200);
    expect((await b.computerRest.get(gone)).status).toBe(404);
  });

  it("lets no removed browser back in by a join that was left behind", async () => {
    const [join, place] = ["e".repeat(32), "users/erin/computers/c0"];
    const gone = `${place}/gone/b0123456789abcdef`;
    const me = person("erin");
    const left = (minutes: number) => admin.write(`joins/${join}`, { owner: "erin", answer: "yes", computer: "computer-e", system: "linux", createdAt: new Date(Date.now() - (minutes + 1) * 60_000), answeredAt: new Date(Date.now() - minutes * 60_000) });
    const again = () => me.commit([{ set: place, data: { join, account: "computer-e", system: "linux" }, stamps: ["addedAt"] }, { remove: `joins/${join}` }]);
    for (const [minutes, status] of [[11, 403], [9, 200]] as const) {
      await admin.write(place, { account: "computer-e" });
      await left(minutes);
      accepted(await removal(me, "erin", "c0", "b0123456789abcdef"));
      expect((await me.remove(gone)).status).toBe(403);
      // With the computer off: the place goes, then its removal, and the place is made again from the join.
      accepted(await me.remove(place));
      accepted(await me.remove(gone));
      expect((await again()).status, `${minutes} minutes after the yes`).toBe(status);
    }
    for (const path of [place, `joins/${join}`]) await admin.remove(path);
  });

  it("holds a computer's status and bells to a rest, which a new removal passes and one commit passes once", async () => {
    const place = "users/fay/computers/c0";
    const me = person("fay");
    const computer = as(token("computer-f", "anonymous"));
    await admin.write(place, { account: "computer-f" });
    const said = () => computer.write(`${place}/status/now`, { up: true, ready: true, sealed: {} }, { stamps: ["lastSeen"] });
    const rings = (stamps: string[], data: Record<string, unknown> = {}) => me.write(place, data, { mask: Object.keys(data), stamps });
    accepted(await said());
    expect((await said()).status).toBe(403);
    accepted(await rings(["pingAt"]));
    expect((await rings(["pingAt"])).status).toBe(403);
    // The questions' bell never rings by itself, `stopped` never changes alone, and there is no write that changes nothing.
    expect((await rings(["askedAt"])).status).toBe(403);
    expect((await rings(["askedAt"], { stopped: "q1" })).status).toBe(403);
    expect((await rings([], { stopped: "q1" })).status).toBe(403);
    expect((await rings([])).status).toBe(403);
    await new Promise((resolve) => setTimeout(resolve, 5_100));
    accepted(await rings(["pingAt"]));
    accepted(await said());
    // The bell of a cancel: with the question it names going from open to cancelled in the same write, so once a question.
    await admin.write(`${place}/questions/q1`, { status: "open", askedAt: new Date() });
    const cancel = () => me.commit([{ merge: `${place}/questions/q1`, data: { status: "cancelled" }, stamps: [] }, { merge: place, data: { stopped: "q1" }, stamps: ["askedAt"] }]);
    accepted(await cancel());
    expect((await cancel()).status).toBe(403);
    expect((await rings(["askedAt"])).status).toBe(403);
    // A removal rings "are you there" without the rest, naming itself: once, for one that wasn't there. No count holds it.
    const [first, second] = ["b0123456789abcdef", "bfedcba9876543210"];
    accepted(await removal(me, "fay", "c0", first));
    accepted(await removal(me, "fay", "c0", second));
    expect((await removal(me, "fay", "c0", first)).status).toBe(403);
    expect((await rings(["pingAt"], { removed: first })).status).toBe(403);
    expect((await rings(["pingAt"], { removed: "b1111111111111111" })).status).toBe(403);
    await admin.write(place, { account: "computer-f" });
    expect((await rings(["pingAt"], { removed: "anything at all" })).status).toBe(403);
    // What the rest holds: a page that writes again and again. Not one that puts the writes in one commit.
    await admin.write(`${place}/status/now`, { up: true, ready: true, sealed: {}, lastSeen: new Date(Date.now() - 10_000) });
    accepted(await computer.commit(Array.from({ length: 500 }, () => ({ set: `${place}/status/now`, data: { up: true, ready: true, sealed: {} }, stamps: ["lastSeen"] }))));
    expect((await said()).status).toBe(403);
    for (const path of [`${place}/status/now`, `${place}/questions/q1`, `${place}/gone/${first}`, `${place}/gone/${second}`, place]) await admin.remove(path);
  }, 30_000);

  it("gives a person no more than ten places and five questions, each as written", async () => {
    // A join that is there and answered, so that each refusal below is for its own reason and not for want of one.
    const J = "b".repeat(32);
    await admin.write(`joins/${J}`, { owner: "anna", answer: "yes", computer: "computer-z", system: "linux", createdAt: new Date(), answeredAt: new Date() });
    const mine = { join: J, account: "computer-z", system: "linux" };
    const place = (slot: string, doc: Record<string, unknown>, who = a.me, owner = "anna") => who.commit([{ set: `users/${owner}/computers/${slot}`, data: doc, stamps: ["addedAt"] }, { remove: `joins/${J}` }]);
    // Nobody else's join into one's own list, and no computer that never said yes.
    expect((await place("c1", mine, b.me, "ben")).status).toBe(403);
    expect((await place("c1", { ...mine, account: "computer-b" })).status).toBe(403);
    for (const slot of ["c10", "extra"]) expect((await place(slot, mine)).status, slot).toBe(403);
    expect((await place("c1", { ...mine, system: "mac" })).status).toBe(403);
    expect((await place("c1", { ...mine, name: "Desk" })).status).toBe(403);
    // A join that stays behind could be used again.
    expect((await a.me.write("users/anna/computers/c1", mine, { stamps: ["addedAt"] })).status).toBe(403);
    accepted(await place("c8", mine));
    expect((await a.me.write("users/anna/computers/c7", mine, { stamps: ["addedAt"] })).status).toBe(403);
    await admin.remove("users/anna/computers/c8");
    for (const bell of ["pingAt", "askedAt"]) expect((await a.me.write(a.at, { [bell]: new Date(Date.now() + 60_000) }, { mask: [bell] })).status, bell).toBe(403);
    expect((await a.me.write(a.at, { account: "computer-b" }, { mask: ["account"] })).status).toBe(403);
    const plain = { browser: "b", question: { iv: "a", box: "b" }, status: "open" };
    const ask = (id: string, doc: Record<string, unknown> = plain, slot = "c0") => put(a.me, "anna", slot, id, doc);
    expect((await ask("q5")).status).toBe(403);
    expect((await ask("q1", { ...plain, program: "x" })).status).toBe(403);
    expect((await ask("q1", { ...plain, status: "done" })).status).toBe(403);
    expect((await ask("q1", { ...plain, question: { iv: "a", box: "x".repeat(100_001) } })).status).toBe(403);
    // A date of one's own would keep a question alive.
    const dated = questionWrites("anna", "c0", "q1", { ...plain, askedAt: new Date(Date.now() + 3_600_000) }, nextCounts(await tallyOf("anna"), Date.now())[0]!);
    Object.assign(dated[1]!, { stamps: [] });
    expect((await a.me.commit(dated)).status).toBe(403);
    expect((await ask("q0", plain, "c3")).status).toBe(403);
    // A place whose question is still open and new is not written over; a finished one is.
    await a.home.stop();
    accepted(await ask("q1"));
    expect((await ask("q1")).status).toBe(403);
    expect((await a.me.write(`${a.at}/questions/q1`, { status: "cancelled" }, { mask: ["status"] })).status).toBe(200);
    accepted(await ask("q1"));
    expect((await a.me.remove(`${a.at}/questions/q1`)).status).toBe(200);
    await a.home.start();
  });

  const plain = { browser: "b", question: { iv: "a", box: "b" }, status: "open" };

  it("takes no question that isn't counted in the same write, and no one count for two", async () => {
    const at = "users/anna/computers/c0";
    const before = (await tallyOf("anna"))!.count;
    expect((await a.me.write(`${at}/questions/q4`, plain, { stamps: ["askedAt"] })).status).toBe(403);
    // Counted for another question, or one count for two.
    const [tally, question, bell] = questionWrites("anna", "c0", "q4", plain, before + 1) as [Write, Write, Write];
    expect((await a.me.commit([{ ...tally, data: { count: before + 1, last: "c0/q3" } } as Write, question, bell])).status).toBe(403);
    expect((await a.me.commit([tally, question, { set: `${at}/questions/q3`, data: plain, stamps: ["askedAt"] }])).status).toBe(403);
    // The count goes up by one and no other way.
    for (const count of [before, before + 2, 1]) expect((await a.me.commit(questionWrites("anna", "c0", "q4", plain, count))).status, String(count)).toBe(403);
    expect((await tallyOf("anna"))!.count).toBe(before);
  });

  it("stops at a hundred a day, begins again the next, and lets the count be deleted only just after a sign-in", async () => {
    const path = "users/anna/limits/questions";
    const ask = async (count: number) => (await a.me.commit(questionWrites("anna", "c0", "q4", plain, count))).status;
    const clear = () => a.me.remove("users/anna/computers/c0/questions/q4");
    // Anna's computer would be answering these meanwhile, and writing where this writes.
    await a.home.stop();
    try {
      await admin.write(path, { at: new Date(), count: 99, last: "c0/q0" });
      expect(await ask(100)).toBe(200);
      await clear();
      expect(await ask(101)).toBe(403);
      expect(await ask(1)).toBe(403);
      // The same person, signed in six minutes ago.
      const earlier = as(token("anna", "google.com", { email: "anna@example.com", signedInAt: Math.floor(Date.now() / 1000) - 360 }));
      expect((await earlier.remove(path)).status).toBe(403);
      expect((await earlier.remove("users/anna/limits/code")).status).toBe(403);
      expect((await a.me.write(path, { count: 0 }, { mask: ["count"], stamps: ["at"] })).status).toBe(403);
      await admin.write(path, { at: new Date(Date.now() - 86_400_000), count: 100, last: "c0/q0" });
      expect(await ask(1)).toBe(200);
      await clear();
      accepted(await a.me.remove(path));
    } finally {
      await a.home.start();
    }
  });

  it("takes a new code at most every thirty seconds, and none without saying so", async () => {
    const forged = { owner: "ben", email: "ben@example.com", browserKey: "k", browser: "Chrome on Android", have: { mac: 0, windows: 0, linux: 0 }, check: "c" };
    const n = (i: number) => `f${String(i).padStart(31, "0")}`;
    const path = "users/ben/limits/code";
    expect((await b.me.write(`joins/${n(1)}`, forged, { stamps: ["createdAt"] })).status).toBe(403);
    accepted(await make(b.me, "ben", n(2), forged));
    expect((await b.me.commit(codeWrites("ben", { join: n(3), doc: forged }))).status).toBe(403);
    const earlier = as(token("ben", "google.com", { email: "ben@example.com", signedInAt: Math.floor(Date.now() / 1000) - 360 }));
    expect((await earlier.remove(path)).status).toBe(403);
    await admin.write(path, { at: new Date(Date.now() - 31_000), join: n(2) });
    // A tally that names another join does not let this one through.
    const [tally, join] = codeWrites("ben", { join: n(4), doc: forged }) as [Write, Write];
    expect((await b.me.commit([{ ...tally, data: { join: n(5) } } as Write, join])).status).toBe(403);
    accepted(await b.me.commit([tally, join]));
  });

  it("takes a join only in the person's own name, and one answer to it within ten minutes", async () => {
    const forged = { owner: "ben", email: "ben@example.com", browserKey: "k", browser: "Chrome on Android", have: { mac: 0, windows: 0, linux: 0 }, check: "c" };
    const n = (i: number) => String(i).padStart(32, "0");
    expect((await make(b.me, "ben", n(1), { ...forged, email: "anna@example.com" })).status).toBe(403);
    expect((await make(b.me, "ben", n(2), { ...forged, owner: "anna" })).status).toBe(403);
    expect((await make(as(token("x", "anonymous")), "x", n(3), { ...forged, owner: "x" })).status).toBe(403);
    expect((await make(b.me, "ben", "short", forged)).status).toBe(403);
    expect((await make(b.me, "ben", n(4), { ...forged, more: "x" })).status).toBe(403);
    expect((await make(b.me, "ben", n(5), { ...forged, have: { mac: 1000, windows: 0, linux: 0 } })).status).toBe(403);
    await admin.remove("users/ben/limits/code");
    const dated = codeWrites("ben", { join: n(6), doc: { ...forged, createdAt: new Date(Date.now() + 3_600_000) } });
    Object.assign(dated[1]!, { stamps: [] });
    expect((await b.me.commit(dated)).status).toBe(403);
    accepted(await make(b.me, "ben", n(7), forged));
    // Nobody writes over a join that is there.
    expect((await make(b.me, "ben", n(7), forged)).status).toBe(403);

    const first = as(token("first", "anonymous"));
    const second = as(token("second", "anonymous"));
    const yes = (computer: string) => ({ computer, computerKey: "k", sealedName: { iv: "a", box: "b" }, system: "mac", computerCheck: "c", answer: "yes" });
    const answer = (who: Caller, data: Record<string, unknown>, name = n(7)) => who.write(`joins/${name}`, data, { mask: [...Object.keys(data), "email"], stamps: ["answeredAt"] });
    // One try: a code is answered only by the computer that claimed it, and the first claim stands.
    const claim = (who: Caller, data: Record<string, unknown>) => who.write(`joins/${n(7)}`, data, { mask: Object.keys(data) });
    expect((await answer(first, yes("first"))).status).toBe(403);
    expect((await claim(first, { claim: "second" })).status).toBe(403);
    expect((await claim(first, { claim: "first", email: "x@example.com" })).status).toBe(403);
    expect((await claim(b.me, { claim: "ben" })).status).toBe(403);
    expect((await claim(first, { claim: "first" })).status).toBe(200);
    expect((await claim(second, { claim: "second" })).status).toBe(403);
    expect((await answer(second, yes("second"))).status).toBe(403);
    // An answer that leaves the person's address on the join, or puts another there, is refused.
    expect((await first.write(`joins/${n(7)}`, yes("first"), { mask: Object.keys(yes("first")), stamps: ["answeredAt"] })).status).toBe(403);
    expect((await answer(first, { ...yes("first"), email: "x@example.com" })).status).toBe(403);
    expect((await answer(second, yes("first"))).status).toBe(403);
    expect((await answer(first, { ...yes("first"), owner: "first" })).status).toBe(403);
    expect((await answer(first, { ...yes("first"), computerName: "Anna's MacBook" })).status).toBe(403);
    expect((await answer(first, yes("first"))).status).toBe(200);
    expect((await answer(second, yes("second"))).status).toBe(403);
    // Once answered, not even that computer reads it again.
    expect((await first.get(`joins/${n(7)}`)).status).toBe(403);
    await admin.write(`joins/${n(8)}`, { ...forged, createdAt: new Date(Date.now() - 11 * 60_000) });
    expect((await second.get(`joins/${n(8)}`)).status).toBe(403);
    expect((await answer(second, yes("second"), n(8))).status).toBe(403);
  });

  it("holds a computer to answering: it can't ask, change a question, move itself or look around", async () => {
    const own = a.computerRest;
    const plain = { browser: "b", question: { iv: "a", box: "b" }, status: "open" };
    expect((await own.write(`${a.at}/questions/q3`, plain, { stamps: ["askedAt"] })).status).toBe(403);
    expect((await own.write(`${a.at}/questions/q0`, { question: { iv: "a", box: "b" } }, { mask: ["question"] })).status).toBe(403);
    expect((await own.write(`${a.at}/questions/q0`, { status: "open" }, { mask: ["status"] })).status).toBe(403);
    expect((await own.list("users/anna/computers")).status).toBe(403);
    expect((await own.query("users/anna", "computers", false, ["account", "computer-a"])).status).toBe(200);
    expect((await own.write(a.at, { system: "mac" }, { mask: ["system"] })).status).toBe(403);
    expect((await own.remove(a.at)).status).toBe(403);
    expect((await own.get("users/anna/computers/c1/status/now")).status).toBe(403);
    expect((await own.write(`${a.at}/status/now`, { up: true, ready: true, sealed: {}, name: "x" }, { stamps: ["lastSeen"] })).status).toBe(403);
    expect((await own.write(`joins/${HERS}`, { answer: "no", computer: "computer-a" }, { mask: ["answer", "computer"] })).status).toBe(403);
  });

  it("lets nobody take another's computer into their own list, by its account or by the other's join", async () => {
    const mine = "b".repeat(32);
    await admin.write(`joins/${mine}`, { owner: "ben", answer: "yes", computer: "computer-b", system: "linux", createdAt: new Date(), answeredAt: new Date() });
    const place = (join: string, account: string) => b.me.write("users/ben/computers/c5", { join, account, system: "linux" }, { stamps: ["addedAt"] });
    const got = await Promise.all([place(mine, "computer-a"), place(HERS, "computer-a"), place(HERS, "computer-b")]);
    expect(got.map((g) => g.status)).toEqual([403, 403, 403]);
    await admin.remove(`joins/${mine}`);
  });

  it("gives the computer that had a place nothing once another computer has it", async () => {
    const slot = "users/anna/computers/c8";
    const old = as(token("computer-old", "anonymous"));
    await admin.write(slot, { account: "computer-new" });
    await admin.write(`${slot}/questions/q0`, { browser: "b", question: { iv: "a", box: "b" }, status: "open", askedAt: new Date() });
    const tries = [
      old.get(slot),
      old.get(`${slot}/questions/q0`),
      old.list(`${slot}/questions`),
      old.write(`${slot}/questions/q0`, { status: "done" }, { mask: ["status"], stamps: ["answeredAt"] }),
      old.write(`${slot}/status/now`, { up: true, ready: true, sealed: {} }, { stamps: ["lastSeen"] }),
      old.remove(`${slot}/questions/q0`),
    ];
    expect((await Promise.all(tries)).map((t) => t.status)).toEqual([403, 403, 403, 403, 403, 403]);
    for (const path of [`${slot}/questions/q0`, slot]) await admin.remove(path);
  });

  /* What somebody with a Google sign-in of their own, and any number of computer accounts, might try. Elsewhere in this file already:
   * everything under another person's name, their tallies and joins included ("lets another person do nothing with it"); a second answer to a
   * join ("takes a join only in the person's own name"); a removed computer ("gives a removed computer nothing", and the day-old test); a
   * question's count, its time and its extra fields. A sealed box moved to another place or computer is not the rules' to see: the computer
   * drops it unread (test/home-nu5.test.ts, "moved to another place" and "moved to another of the person's computers"). */
  describe("refuses", () => {
    const PLACE = "users/anna/computers/c9";
    const computer = as(token("computer-x", "anonymous"));
    const box = (size: number) => ({ iv: "a", box: "x".repeat(size) });
    const HOUR = 3_600_000;
    beforeAll(async () => void (await admin.write(PLACE, { account: "computer-x" })));
    afterAll(async () => {
      for (const path of [`${PLACE}/status/now`, `${PLACE}/questions/q0`, PLACE]) await admin.remove(path);
    });
    /** Every attempt refused; `afresh` sets the document up again before each, so that none is refused for what an earlier one did. */
    const each = async (attempts: Record<string, () => Promise<{ status: number }>>, afresh: () => Promise<unknown> = async () => {}) => {
      const got: string[] = [];
      for (const [what, attempt] of Object.entries(attempts)) {
        await afresh();
        const { status } = await attempt();
        if (status !== 403) got.push(`${what}: ${status}`);
      }
      expect(got).toEqual([]);
    };

    it("a write anywhere but the few documents there are, also under one's own name", async () => {
      const paths = ["users/ben", "users/ben/notes/x", "users/ben/limits/other", "users/ben/computers/c0/other/x", "users/ben/computers/c0/status/later", "users/ben/computers/c0/questions/q0/more/x", "things/x", "users/nobody/limits/code", "users/anna/limits/questions"];
      await each(Object.fromEntries(paths.map((path) => [path, () => b.me.write(path, { a: 1 })])));
    });

    it("any other way of signing in, even with the person's own uid and address", async () => {
      await nothingOfAnna(as(token("anna", "password" as never, { email: "anna@example.com" })));
    });

    it("anything beside a no on a join", async () => {
      const J = "c".repeat(32);
      const open = () => admin.write(`joins/${J}`, { owner: "ben", email: "ben@example.com", claim: "computer-x", createdAt: new Date() });
      const no = (extra: Record<string, unknown>) => {
        const data = { computer: "computer-x", answer: "no", ...extra };
        return computer.write(`joins/${J}`, data, { mask: [...Object.keys(data), "email"], stamps: ["answeredAt"] });
      };
      await each({
        "a large key": () => no({ computerKey: "x".repeat(500_000) }),
        "a large name": () => no({ sealedName: box(500_000) }),
        "a field of its own": () => no({ more: "x" }),
        "a system": () => no({ system: "mac" }),
      }, open);
      await open();
      accepted(await no({}));
      await admin.remove(`joins/${J}`);
    });

    it("a status that is anything but small sealed boxes under short names", async () => {
      const write = (sealed: unknown, extra: Record<string, unknown> = {}) => computer.write(`${PLACE}/status/now`, { up: true, ready: true, sealed, ...extra }, { stamps: ["lastSeen"] });
      const many = (count: number, size: number) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`b${i}`, box(size)]));
      await each({
        "a large box": () => write({ b1: box(10_001) }),
        "a large box among small ones": () => write({ ...many(9, 10), b9: box(10_001) }),
        "words in place of a box": () => write({ b1: "x".repeat(100_000) }),
        "more beside a box": () => write({ b1: { ...box(10), more: "x" } }),
        "a map within a box": () => write({ b1: { iv: "a", box: { a: "b" } } }),
        "a long name": () => write({ ["b".repeat(41)]: box(10) }),
        "eleven browsers": () => write(many(11, 10)),
        "a field of its own": () => write({}, { name: "x" }),
      });
      accepted(await write(many(10, 10_000)));
    });

    it("a time of anybody's own choosing", async () => {
      const open = () => admin.write(`${PLACE}/questions/q0`, { browser: "b", question: box(4), status: "open", askedAt: new Date() });
      await open();
      const finish = (data: Record<string, unknown>, stamps: string[] = ["answeredAt"]) => computer.write(`${PLACE}/questions/q0`, data, { mask: Object.keys(data), stamps });
      const then = new Date(Date.now() - 25 * HOUR);
      await each({
        "a computer ageing a question, to delete it": () => finish({ status: "done", askedAt: then }),
        "a computer dating its own answer": () => finish({ status: "done", answeredAt: then }, []),
        "a person ageing a question": () => a.me.write(`${PLACE}/questions/q0`, { askedAt: then }, { mask: ["askedAt"] }),
        "a person cancelling and ageing": () => a.me.write(`${PLACE}/questions/q0`, { status: "cancelled", askedAt: then }, { mask: ["status", "askedAt"] }),
        "a computer dating when it was seen": () => computer.write(`${PLACE}/status/now`, { up: true, ready: true, sealed: {}, lastSeen: new Date(Date.now() + HOUR) }),
        "a person dating their tally": () => a.me.write("users/anna/limits/questions", { at: then, count: 1, last: "c9/q0" }),
        "a person dating their code": () => a.me.write("users/anna/limits/code", { at: then, join: "d".repeat(32) }),
        "a person moving a computer's arrival": () => a.me.write(PLACE, { addedAt: then }, { mask: ["addedAt"] }),
      });
      accepted(await finish({ status: "done", answer: box(4) }));
    });

    it("an answer or a tally with more in it, or larger, than it holds", async () => {
      const open = () => admin.write(`${PLACE}/questions/q0`, { browser: "b", question: box(4), status: "open", askedAt: new Date() });
      const finish = (data: Record<string, unknown>) => computer.write(`${PLACE}/questions/q0`, data, { mask: Object.keys(data), stamps: ["answeredAt"] });
      await each({
        "a large answer": () => finish({ status: "done", answer: box(600_001) }),
        "words in place of a sealed answer": () => finish({ status: "done", answer: "x" }),
        "more beside the answer": () => finish({ status: "done", answer: { ...box(4), more: "x" } }),
        "a new question put in by the computer": () => finish({ status: "done", question: box(5) }),
        "a status of its own making": () => finish({ status: "kept" }),
        "a long browser name": () => put(b.me, "ben", "c0", "q3", { browser: "b".repeat(41), question: box(4), status: "open" }),
        "a tally with more in it": () => a.me.write("users/anna/limits/questions", { count: 1, last: "c9/q0", more: "x" }, { stamps: ["at"] }),
        "a code tally with a long join": () => a.me.write("users/anna/limits/code", { join: "d".repeat(33) }, { stamps: ["at"] }),
      }, open);
    });

    /* Not refused, and written down so that nobody thinks otherwise: a person who has just signed in may delete their own tally, which
     * "Delete everything about me" needs. So the hundred a day holds a page that runs away, not a person who means it. */
    it("not this: a person just signed in can start their own count again", async () => {
      await admin.write("users/ben/limits/questions", { at: new Date(), count: 100, last: "c0/q0" });
      const plainBox = { browser: "b", question: box(4), status: "open" };
      expect((await b.me.commit(questionWrites("ben", "c0", "q4", plainBox, 101))).status).toBe(403);
      accepted(await b.me.remove("users/ben/limits/questions"));
      accepted(await b.me.commit(questionWrites("ben", "c0", "q4", plainBox, 1)));
      await b.me.remove("users/ben/computers/c0/questions/q4");
    });
  });

  it("answers the page's are-you-there over the standing connection", async () => {
    await new Promise((resolve) => setTimeout(resolve, 5_200));
    expect((await a.me.write(a.at, {}, { mask: [], stamps: ["pingAt"] })).status).toBe(200);
    const ping = dataOf(await a.me.get(a.at))["pingAt"] as string;
    await until(async () => answeredPing(ping, dataOf(await a.me.get(`${a.at}/status/now`))));
  }, 20_000);

  it("loses no question to a network that was cut and came back", async () => {
    a.network.cut();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect((await a.ask("q2")).status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 1_000));
    expect((await a.question("q2"))["status"]).toBe("open");
    a.network.mend();
    await until(async () => (await a.question("q2"))["status"] === "done", 30_000);
    expect((await a.answered("q2")).answer).toBe(ANSWER);
    expect(a.programs.asked).toEqual([QUESTION, QUESTION]);
  }, 45_000);

  it("lets a computer delete a question only once it is a day old, and nothing once it is removed", async () => {
    const place = "users/anna/computers/c9";
    const computer = as(token("computer-x", "anonymous"));
    const asked = async (id: string, ago: number) => {
      await admin.write(`${place}/questions/${id}`, { status: "done", askedAt: new Date(Date.now() - ago) });
      return (await computer.remove(`${place}/questions/${id}`)).status;
    };
    await admin.write(place, { account: "computer-x" });
    expect(await asked("q0", QUESTION_KEPT_MS - 60_000)).toBe(403);
    expect(await asked("q1", QUESTION_KEPT_MS + 60_000)).toBe(200);
    // Another computer, of the same person or of another, deletes nothing here.
    await admin.write(`${place}/questions/q2`, { askedAt: new Date(0) });
    for (const other of [a.computerRest, b.computerRest]) expect((await other.remove(`${place}/questions/q2`)).status).toBe(403);
    await admin.remove(place);
    expect(await asked("q3", 3 * QUESTION_KEPT_MS)).toBe(403);
    for (const id of ["q0", "q2", "q3"]) await admin.remove(`${place}/questions/${id}`);
  });

  it("has the computer find and delete its own day-old questions when it starts", async () => {
    await a.home.stop();
    const at = (id: string) => `${a.at}/questions/${id}`;
    await admin.write(at("q3"), { status: "done", askedAt: new Date(Date.now() - 2 * QUESTION_KEPT_MS) });
    await admin.write(at("q4"), { status: "done", askedAt: new Date(Date.now() - QUESTION_KEPT_MS + 3_600_000) });
    await a.home.start();
    await until(async () => (await admin.get(at("q3"))).status === 404);
    expect((await admin.get(at("q4"))).status).toBe(200);
    await admin.remove(at("q4"));
  });

  it("hears a cancel while the program is at work, and writes no answer", async () => {
    let heard = false;
    let started = false;
    const slow = standInAsk();
    const s = await side("cleo", "computer-c");
    sides.push(s);
    await s.home.stop();
    const again = new HomeService({
      page: () => PAGE,
      dir: s.dir,
      fetch: standInFetch([], fetch).fetch,
      endpoints: { identity: "https://identity.invalid", token: "https://token.invalid", firestore: BASE, listen: { host: "127.0.0.1", port: s.network.port, insecure: true } },
      system: "linux",
      ask: {
        status: slow.ask.status,
        ask: async (question, options) => {
          started = true;
          await until(() => options!.cancelled!(), 8_000);
          heard = true;
          return slow.ask.ask(question, options);
        },
      },
    });
    sides.push({ ...s, home: again, dir: mkdtempSync(join(tmpdir(), "ob-home-rules-")) });
    await again.start();
    expect((await s.ask("q1")).status).toBe(200);
    await until(() => started);
    accepted(await s.me.commit([{ merge: `${s.at}/questions/q1`, data: { status: "cancelled" }, stamps: [] }, { merge: s.at, data: { stopped: "q1" }, stamps: ["askedAt"] }]));
    await until(() => heard);
    await again.idle();
    expect((await s.question("q1"))["answer"]).toBeUndefined();
  }, 30_000);

  describe("the turns' document", () => {
    const TURNS = "users/dora/turns/now";
    const row = (place: string, over: Record<string, unknown> = {}) => ({ place, no: 0, at: 1, has: { codex: 1 }, wants: { codex: 2 }, hand: [], ...over });
    const [one, two, stranger] = ["computer-1", "computer-2", "computer-x"].map((id) => as(token(id, "anonymous"))) as [Caller, Caller, Caller];
    const dora = person("dora");
    /** A computer's write, as HomeService makes it. */
    const put = (who: Caller, id: string, n: number, mine: Record<string, unknown> | null, more: { on?: string | null; strike?: string; lost?: number } = {}) =>
      who.write(TURNS, { n, lost: more.lost ?? 0, ...(more.strike ? { struck: more.strike } : {}), rows: mine ? { [id]: { ...mine, at: n } } : {} }, { mask: ["n", "lost", "struck", `rows.\`${id}\``, ...(more.strike ? [`rows.\`${more.strike}\``] : [])], ...(more.on === undefined ? {} : { on: more.on }) });
    const doc = async () => dataOf(await admin.get(TURNS));
    const removes = (slot: string) => [...["q0", "q1", "q2", "q3", "q4"].map((id) => `questions/${id}`), "status/now"].map((path) => ({ remove: `users/dora/computers/${slot}/${path}` })).concat({ remove: `users/dora/computers/${slot}` });
    const page = { ...cloudOf({ me: dora, uid: "dora" } as unknown as Side, []) };

    beforeEach(async () => {
      for (const slot of ["c0", "c1"]) await admin.write(`users/dora/computers/${slot}`, { account: `computer-${slot === "c0" ? 1 : 2}`, join: "x", system: "linux", addedAt: new Date() });
      await admin.remove(TURNS);
    });

    it("is one whole document to its person's computers, each writing its own row", async () => {
      // No document and no row yet: the places say who may look.
      for (const who of [one, two, dora]) expect((await who.get(TURNS)).status).toBe(404);
      for (const who of [stranger, a.me, a.computerRest, as(null)]) expect((await who.get(TURNS)).status).toBe(403);
      expect((await put(stranger, "computer-x", 1, row("c0"), { on: null })).status).toBe(403);
      accepted(await put(one, "computer-1", 1, row("c0"), { on: null }));
      expect((await two.get(TURNS)).status).toBe(200);
      accepted(await put(two, "computer-2", 2, row("c1", { no: 1 })));
      accepted(await put(one, "computer-1", 3, null));
      expect(Object.keys((await doc())["rows"])).toEqual(["computer-2"]);
      expect((await one.get(TURNS)).status).toBe(200);
      accepted(await put(two, "computer-2", 4, null));
      expect(await doc()).toMatchObject({ n: 4, rows: {} });
      accepted(await put(one, "computer-1", 5, row("c0")));
    });

    it("takes one of two writes made on the same reading, and none on an old one", async () => {
      accepted(await put(one, "computer-1", 1, row("c0"), { on: null }));
      const on = (await one.get(TURNS)).body.updateTime as string;
      const both = await Promise.all([put(one, "computer-1", 2, row("c0", { has: { codex: 2 } }), { on }), put(two, "computer-2", 2, row("c1"), { on })]);
      expect(both.filter((answer) => answer.status === 200)).toHaveLength(1);
      expect([400, 409]).toContain((await put(two, "computer-2", 9, row("c1"), { on })).status);
      // As if there were none yet: here the rules (a wrong count) may speak before the condition does. The service reads again after either.
      expect([400, 403, 409]).toContain((await put(two, "computer-2", 9, row("c1"), { on: null })).status);
    });

    it("refuses a row that isn't one's own, isn't as it should be, or goes back in the count", async () => {
      accepted(await put(one, "computer-1", 5, row("c0"), { on: null }));
      for (const [what, write] of Object.entries({
        "another's row": () => put(two, "computer-1", 6, row("c0")),
        "another's place": () => put(two, "computer-2", 6, row("c0")),
        "a lower count": () => put(two, "computer-2", 5, row("c1")),
        "a mark on its own row": () => put(two, "computer-2", 6, row("c1", { gone: new Date() })),
        "a program nobody knows": () => put(two, "computer-2", 6, row("c1", { has: { "a private word": 1 } })),
        "less than none": () => put(two, "computer-2", 6, row("c1", { has: { codex: -1 } })),
        "a name among the hand-divided": () => put(two, "computer-2", 6, row("c1", { hand: ["Laptop"] })),
        "a field more": () => put(two, "computer-2", 6, row("c1", { name: "Laptop" })),
        "a loss later than now": () => put(two, "computer-2", 6, row("c1"), { lost: 6 }),
        "striking one that isn't marked": () => put(two, "computer-2", 6, row("c1"), { strike: "computer-1" }),
        "deleting it": () => two.remove(TURNS),
        "a row by the person's page": () => dora.write(TURNS, { rows: { "computer-9": row("c5") } }, { mask: ["rows.`computer-9`"] }),
      })) expect((await write()).status, what).toBe(403);
      accepted(await put(two, "computer-2", 6, row("c1")));
    });

    it("lets a place go only with its row marked, and the row two hours later", async () => {
      accepted(await put(one, "computer-1", 1, row("c0"), { on: null }));
      accepted(await put(two, "computer-2", 2, row("c1")));
      expect((await dora.commit(removes("c0"))).status).toBe(403);
      const mark: Write = { merge: TURNS, data: { left: "computer-1" }, stamps: ["rows.computer-1.gone"] };
      expect((await dora.commit([mark])).status, "marked with its place still there").toBe(403);
      await removeComputer(page, "dora", "c0");
      expect((await doc())["rows"]["computer-1"]).toMatchObject({ has: { codex: 1 }, gone: expect.any(String) });
      expect((await one.get(TURNS)).status).toBe(403);
      expect((await put(one, "computer-1", 3, row("c0"))).status).toBe(403);
      expect((await put(one, "computer-1", 3, null)).status).toBe(403);
      expect((await put(two, "computer-2", 3, row("c1"), { strike: "computer-1" })).status, "too soon").toBe(403);
      await admin.write(TURNS, { rows: { "computer-1": { ...row("c0"), gone: new Date(Date.now() - 121 * 60_000) } } }, { mask: ["rows.`computer-1`"] });
      accepted(await put(two, "computer-2", 3, row("c1", { has: { codex: 2 } }), { strike: "computer-1" }));
      expect(Object.keys((await doc())["rows"])).toEqual(["computer-2"]);
      // The next write names nobody any more.
      accepted(await put(two, "computer-2", 4, row("c1")));
      expect(await doc()).not.toHaveProperty("struck");
      await deleteEverything(page, "dora");
      expect((await admin.get(TURNS)).status).toBe(404);
    });

    it("is read and written by a joined computer's own service", async () => {
      const { turns } = a.home;
      const me = turns.me()!;
      expect(me).toEqual({ id: "computer-a", place: a.at.split("/").at(-1) });
      expect(await turns.read()).toBeNull();
      const mine = { place: me.place, no: 0, at: 1, has: { codex: 2 }, wants: { codex: 2 }, hand: ["hermes"] };
      const version = await turns.write(null, { id: me.id, n: 1, lost: 0, mine, strike: null });
      expect(version).toMatch(/^\d{4}-/);
      expect(await turns.read()).toEqual({ version, data: { n: 1, lost: 0, rows: { "computer-a": mine } } });
      expect(await turns.write(null, { id: me.id, n: 2, lost: 0, mine: { ...mine, at: 2 }, strike: null })).toBe(false);
      expect(await turns.write(version as string, { id: me.id, n: 2, lost: 0, mine: { ...mine, at: 2 }, strike: null })).toMatch(/./);
      expect(await turns.write(version as string, { id: me.id, n: 3, lost: 0, mine: { ...mine, at: 3 }, strike: null })).toBe(false);
    });
  });

  it("gives a removed computer nothing, and the computer forgets the account", async () => {
    const all: Write[] = [...["q0", "q1", "q2", "q3", "q4"].map((id) => `questions/${id}`), "status/now"].map((path) => ({ remove: `users/ben/computers/c0/${path}` }));
    all.push({ remove: "users/ben/computers/c0" });
    // Everything of a computer goes in one write, places that hold nothing included; nobody else can make it, and nothing of it goes then.
    for (const who of [a.me, b.computerRest]) expect((await who.commit(all)).status).toBe(403);
    expect((await admin.get("users/ben/computers/c0/questions/q0")).status).toBe(200);
    expect((await admin.get("users/ben/computers/c0/questions/q4")).status).toBe(404);
    accepted(await removal(b.me, "ben", "c0", `b${"0".repeat(16)}`));
    await removeComputer(cloudOf(b, []), "ben", "c0");
    for (const path of [...all.map((w) => (w as { remove: string }).remove), `users/ben/computers/c0/gone/b${"0".repeat(16)}`]) expect((await admin.get(path)).status, path).toBe(404);
    await until(() => b.home.status().state === "off");
    expect(b.home.status().message).toMatch(/removed/);
    const gone = b.computerRest;
    for (const attempt of [() => gone.get("users/ben/computers/c0/questions/q0"), () => gone.write("users/ben/computers/c0/status/now", { up: true, ready: true, sealed: {} }, { stamps: ["lastSeen"] }), () => gone.get("users/ben/computers/c0")]) {
      expect((await attempt()).status).toBe(403);
    }
    expect((await gone.query("users/ben", "computers", false, ["account", "computer-b"])).body.filter((r: any) => r.document)).toEqual([]);
    // Nothing is left to ask it with.
    expect((await put(b.me, "ben", "c0", "q1", { browser: "b", question: { iv: "a", box: "b" }, status: "open" })).status).toBe(403);
    expect(a.home.status().state).toBe("joined");
  });

  it("deletes everything about a person with the rules alone, and their computer stops", async () => {
    const deleted: string[] = [];
    await deleteEverything(cloudOf(a, deleted), "anna");
    expect(deleted).toEqual(["anna"]);
    await until(() => a.home.status().state === "off");
    const left = await Promise.all(["joins", "computers", "status", "questions", "gone", "turns"].map(async (name) => ((await admin.query("", name, true)).body as any[]).filter((r) => r.document).map((r) => r.document.name as string)));
    const annas = left.flat().filter((name) => name.includes("/users/anna/"));
    expect(annas).toEqual([]);
    for (const tally of ["questions", "removals", "code"]) expect((await admin.get(`users/anna/limits/${tally}`)).status, tally).toBe(404);
    expect(((await admin.query("", "joins", false, ["owner", "anna"])).body as any[]).filter((r) => r.document)).toEqual([]);
    // Cleo's computer is untouched.
    expect((await admin.get("users/cleo/computers/c0")).status).toBe(200);
  }, 30_000);
});

/**
 * The page's calls over REST as that person, looking again every tenth of a second where the real one is told. It is the same writes
 * cloud.js makes in a browser, so these rules take or refuse them here; the Firebase library itself (sdk.js) is not in this.
 */
function pageFb(uid: string) {
  const me = person(uid);
  let told: (user: { uid: string; email: string } | null) => void = () => {};
  const live = new Set<() => void>();
  const read = async (path: string) => {
    const found = await me.get(path);
    return found.status === 200 ? dataOf(found) : null;
  };
  const rows = async (path: string) => (((await me.list(path)).body.documents ?? []) as { name: string; fields: any }[]).map((d) => ({ id: d.name.split("/").at(-1)!, ...(decodeFields(d.fields) as object) }));
  const listen = <T>(look: () => Promise<T>, next: (value: T) => void) => {
    let on = true;
    let sent: string | undefined;
    const stop = () => {
      on = false;
      live.delete(stop);
    };
    live.add(stop);
    void (async () => {
      while (on) {
        const value = await look();
        const now = JSON.stringify(value);
        if (on && now !== sent) {
          sent = now;
          next(value);
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
    })();
    return stop;
  };
  return {
    stopAll: () => [...live].forEach((stop) => stop()),
    onUser: (next: typeof told) => {
      told = next;
      queueMicrotask(() => next({ uid, email: `${uid}@example.com` }));
      return () => {};
    },
    signIn: async () => told({ uid, email: `${uid}@example.com` }),
    signOut: async () => told(null),
    reauth: async () => {},
    deleteUser: async () => told(null),
    get: read,
    list: rows,
    oldest: async (path: string) => (await rows(path)).sort((a: any, b: any) => Date.parse(a.askedAt) - Date.parse(b.askedAt))[0] ?? null,
    joinsOf: async (owner: string) =>
      ((await me.query("", "joins", false, ["owner", owner])).body as any[]).filter((r) => r.document).map((r) => ({ id: r.document.name.split("/").at(-1)!, ...(dataOf({ body: r.document }) as object) })),
    watchDoc: (path: string, next: (doc: any) => void) => listen(() => read(path), next),
    watch: (path: string, next: (docs: any[]) => void) => listen(() => rows(path), next),
    commit: async (writes: Write[]) => {
      const done = await me.commit(writes);
      if (done.status === 403) throw Object.assign(new Error("refused"), { code: "permission-denied" });
      accepted(done);
    },
    remove: async (path: string) => {
      const { status } = await me.remove(path);
      if (status === 403) throw Object.assign(new Error(path), { code: "permission-denied" });
      expect(status, path).toBe(200);
    },
    time: async () => Date.now(),
  };
}

describe.skipIf(!HOST)("the page's own connection under these rules, with a real computer", () => {
  it("goes from a code to two answers and to nothing left", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ob-home-rules-"));
    const programs = standInAsk();
    const [host, port] = HOST!.split(":") as [string, string];
    const home = new HomeService({
      page: () => PAGE,
      ask: programs.ask,
      dir,
      fetch: standInFetch(["computer-d"], fetch).fetch,
      endpoints: { identity: "https://identity.invalid", token: "https://token.invalid", firestore: BASE, listen: { host, port: Number(port), insecure: true } },
      system: "mac",
      retryMs: 200,
    });
    const fb = pageFb("dana");
    const held = new Map<string, unknown>();
    const store = { get: async (key: string) => held.get(key), set: async (key: string, value: unknown) => void held.set(key, value), del: async (key: string) => void held.delete(key) };
    const page = pageCloud({ fb, kept: keyStore(store), data: { system: "mac", canSeal: true, packages: {} }, later: () => {} });
    const soon = (look: () => unknown) => vi.waitFor(() => expect(look()).toBeTruthy(), { timeout: 15_000, interval: 50 });
    try {
      await page.ready;
      await page.do("newCode");
      expect(page.data.notice).toBeNull();
      expect((await home.enter(page.data.join.code)).state).toBe("confirm");
      await home.answer(true);
      await soon(() => page.data.join?.ask);
      await page.do("sameWord");
      await soon(() => page.data.computers[0]?.there === "yes");
      expect(page.data.join).toBeNull();
      expect(((await admin.query("", "joins", false, ["owner", "dana"])).body as any[]).filter((r) => r.document)).toEqual([]);
      for (const count of [1, 2]) {
        await page.do("ask", { text: QUESTION });
        await soon(() => page.data.question?.status === "done");
        expect(page.data.question.answer).toBe(ANSWER);
        expect((await tallyOf("dana"))!.count).toBe(count);
        await page.do("clear");
      }
      // A removal as the page makes it: written, rung, and heard by the computer.
      await soon(() => page.data.browsers.length === 1);
      page.ui.removingBrowser = 0;
      await page.do("confirmRemoveBrowser");
      expect(page.data.notice).toBeNull();
      await soon(() => home.status().browsers === 0);
      // A code within thirty seconds of the last is refused by the rules, and the page says to wait.
      await page.do("newCode");
      expect(page.data.notice).toMatch(/half a minute/);
      await page.do("deleteAll");
      expect(page.data.notice).toBeNull();
      expect(page.data.user).toBeNull();
      await soon(() => home.status().state === "off");
      for (const path of ["computers/c0", "limits/questions", "limits/code"]) expect((await admin.get(`users/dana/${path}`)).status, path).toBe(404);
    } finally {
      page.stop();
      fb.stopAll();
      await home.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 90_000);
});

describe.skipIf(!HOST)("two devices of one person under these rules, with a real computer", () => {
  it("a cancel that comes late, from a device that was out of reach, stops nothing of the other's", async () => {
    const dir = mkdtempSync(join(tmpdir(), "ob-home-rules-"));
    const programs = standInAsk();
    const work = { waits: false, stopped: 0 };
    const [host, port] = HOST!.split(":") as [string, string];
    const home = new HomeService({
      page: () => PAGE,
      ask: {
        status: programs.ask.status,
        ask: async (question, how) => {
          await until(() => !work.waits || how!.cancelled!(), 20_000);
          if (how!.cancelled!()) work.stopped += 1;
          return programs.ask.ask(question, how);
        },
      },
      dir,
      fetch: standInFetch(["computer-e"], fetch).fetch,
      endpoints: { identity: "https://identity.invalid", token: "https://token.invalid", firestore: BASE, listen: { host, port: Number(port), insecure: true } },
      system: "mac",
      retryMs: 200,
    });
    const soon = (look: () => unknown) => vi.waitFor(() => expect(look()).toBeTruthy(), { timeout: 15_000, interval: 50 });
    const devices: { fb: ReturnType<typeof pageFb>; page: ReturnType<typeof pageCloud> }[] = [];
    /** A browser with a key of its own, let in by a code. */
    const device = async () => {
      const fb = pageFb("elin");
      const held = new Map<string, unknown>();
      const store = { get: async (key: string) => held.get(key), set: async (key: string, value: unknown) => void held.set(key, value), del: async (key: string) => void held.delete(key) };
      const page = pageCloud({ fb, kept: keyStore(store), data: { system: "mac", canSeal: true, packages: {} }, later: () => {} });
      devices.push({ fb, page });
      await page.ready;
      // The half minute between two codes is over.
      await admin.remove("users/elin/limits/code");
      await page.do("newCode");
      expect((await home.enter(page.data.join.code)).state).toBe("confirm");
      await home.answer(true);
      await soon(() => page.data.join?.ask);
      await page.do("sameWord");
      await soon(() => page.data.computers[0]?.known && page.data.computers[0].name);
      return { fb, page };
    };
    const place = "users/elin/computers/c0/questions";
    const statusOf = async (id: string) => dataOf(await admin.get(`${place}/${id}`))["status"];
    try {
      const phone = await device();
      const laptop = await device();
      work.waits = true;
      await phone.page.do("ask", { text: "the phone's" });
      expect(await statusOf("q0")).toBe("open");
      // Out of reach: what the phone writes now waits in it.
      const { commit } = phone.fb;
      const waiting: (() => Promise<unknown>)[] = [];
      phone.fb.commit = async (writes: Write[]) => void waiting.push(() => commit(writes));
      await phone.page.do("cancel");
      expect(waiting).toHaveLength(1);
      work.waits = false;
      await until(async () => (await statusOf("q0")) === "done");
      // The other four places hold younger answers, so the laptop's question takes this one.
      for (const id of ["q1", "q2", "q3", "q4"]) await admin.write(`${place}/${id}`, { browser: "b", question: { iv: id, box: "b" }, status: "done", askedAt: new Date() });
      work.waits = true;
      await laptop.page.do("ask", { text: "the laptop's" });
      expect((await tallyOf("elin"))!.count).toBe(2);
      expect(await statusOf("q0")).toBe("open");
      await expect(waiting[0]!()).rejects.toMatchObject({ code: "permission-denied" });
      expect([await statusOf("q0"), work.stopped]).toEqual(["open", 0]);
      work.waits = false;
      await soon(() => laptop.page.data.question?.status === "done");
      expect([laptop.page.data.question.answer, programs.asked]).toEqual([ANSWER, ["the phone's", "the laptop's"]]);
      // Its own cancel, in time, still stops it.
      work.waits = true;
      await laptop.page.do("ask", { text: "one more" });
      await laptop.page.do("cancel");
      expect(laptop.page.data.notice).toBeNull();
      await until(() => work.stopped === 1);
    } finally {
      work.waits = false;
      for (const { fb, page } of devices) (page.stop(), fb.stopAll());
      await home.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 90_000);
});

describe("the rules that would be published", () => {
  it("are a whole file of their own that opens nothing to everybody", () => {
    expect(RULES.match(/service cloud\.firestore/g)).toHaveLength(1);
    expect(RULES).not.toMatch(/if true|=\*\*\}/);
    expect(RULES.split("{").length).toBe(RULES.split("}").length);
  });

  it("look through every place there is for a computer that has no row among the turns yet, and no more than one request may look up", () => {
    const [, looked] = /allow get: if owner\(\)\s*\|\| \(computerAccount\(\)([^;]*);/.exec(RULES)!;
    expect([...looked!.matchAll(/isAt\('(c\d+)'\)/g)].map(([, slot]) => slot)).toEqual([...COMPUTER_SLOTS]);
    expect(COMPUTER_SLOTS.length).toBeLessThanOrEqual(10);
  });
});
