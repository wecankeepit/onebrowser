/**
 * The editable stage's store, M40 (plans 9e332f5 and 81890c9, 24 October
 * 2026): the owner's edits, the preferences and notes they teach, and the
 * seam with the registry's re-run (a happening an edit or a preference names).
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { pino } from "pino";
import { ConfigStore } from "../src/config/store.ts";
import { Registry } from "../src/registry/index.ts";
import { Store, type BmoretgifEditInput } from "../src/store/index.ts";
import { buildApp } from "../src/api/server.ts";
import { forgetIdentities } from "../src/api/identity.ts";
import { BmoretgifRunner } from "../src/bmoretgif/runner.ts";
import { BmoretgifFiles } from "../src/bmoretgif/files.ts";
import type { Issue, IssueHappening } from "../src/bmoretgif/issue.ts";
import { applyCardEdit, editAfter, materialHash, type CardMaterial } from "../src/bmoretgif/edits.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const FRIDAY = "2026-10-23";
const row = (host: string, over: Record<string, unknown> = {}) => ({
  sponsor_host: host,
  title: `At ${host}`,
  first_seen: FRIDAY,
  last_seen: FRIDAY,
  kind: "one-weekend" as const,
  primary_url: null,
  ticket_url: null,
  youtube_url: null,
  place_id: null,
  decided_by: "model",
  notes: null,
  ...over,
});
const listing = (source: string, friday = FRIDAY) => ({ friday, source, url: `https://${source}.example/e`, excerpt: null, start: `${friday}T20:00`, end: null, evidence: "same URL" });
const edit = (over: Partial<BmoretgifEditInput> = {}): BmoretgifEditInput => ({
  happening_id: null,
  friday: FRIDAY,
  card_key: "2026-10-24-a-show",
  kind: "exclude",
  before: { excluded: false },
  after: { excluded: true },
  ...over,
});
const at = (minute: number) => new Date(`2026-10-24T10:${String(minute).padStart(2, "0")}:00Z`);

/** A Friday's run with two happenings; their ids. */
function twoHappenings(store: Store): [number, number] {
  const { ids } = store.replaceBmoretgifListingsOn(FRIDAY, [
    { row: row("centerstage.org"), listings: [listing("bmoreart")] },
    { row: row("gone.example"), listings: [listing("bmoreart")] },
  ]);
  return [ids[0]!, ids[1]!];
}

describe("edits", () => {
  it("keeps an edit with its JSON, and lists a Friday's live edits oldest first", () => {
    const store = new Store(":memory:");
    const [stage] = twoHappenings(store);
    const first = store.addBmoretgifEdit(edit({ happening_id: stage, kind: "section", control: { section: "Music" }, before: { section: "Theatre" }, after: { section: "Music" } }), at(1));
    const second = store.addBmoretgifEdit(edit({ card_key: "2026-10-24-other" }), at(2));
    store.addBmoretgifEdit(edit({ friday: "2026-10-30", card_key: "2026-10-31-later" }), at(3));
    expect(store.bmoretgifEditsOn(FRIDAY).map((e) => e.id)).toEqual([first, second]);
    expect(store.bmoretgifEdit(first)).toEqual({
      id: first,
      happening_id: stage,
      friday: FRIDAY,
      card_key: "2026-10-24-a-show",
      kind: "section",
      control: { section: "Music" },
      prompt: null,
      material_hash: null,
      before: { section: "Theatre" },
      after: { section: "Music" },
      at: at(1).toISOString(),
      superseded_by: null,
      retired_at: null,
    });
    expect(store.bmoretgifEdit(9999)).toBeNull();
    store.close();
  });

  it("supersedes the same group on the same card: include and exclude together, other kinds apart", () => {
    const store = new Store(":memory:");
    const exclude = store.addBmoretgifEdit(edit(), at(1));
    const image = store.addBmoretgifEdit(edit({ kind: "image", control: { candidate: 2 }, before: { image: "a.jpg" }, after: { image: "b.jpg" } }), at(2));
    const include = store.addBmoretgifEdit(edit({ kind: "include", before: { excluded: true }, after: { excluded: false } }), at(3));
    expect(store.bmoretgifEdit(exclude)!.superseded_by).toBe(include);
    expect(store.bmoretgifEdit(image)!.superseded_by).toBeNull();
    expect(store.bmoretgifEditsOn(FRIDAY).map((e) => e.kind)).toEqual(["image", "include"]);
    // Another card, and the same card on another Friday, are untouched.
    const other = store.addBmoretgifEdit(edit({ card_key: "2026-10-24-other" }), at(4));
    const later = store.addBmoretgifEdit(edit({ friday: "2026-10-30" }), at(5));
    store.addBmoretgifEdit(edit(), at(6));
    expect(store.bmoretgifEdit(other)!.superseded_by).toBeNull();
    expect(store.bmoretgifEdit(later)!.superseded_by).toBeNull();
    store.close();
  });

  it("matches the card by its happening first, else by its key", () => {
    const store = new Store(":memory:");
    const [stage, gone] = twoHappenings(store);
    // A title edit changed the key; the happening is the same card.
    const before = store.addBmoretgifEdit(edit({ happening_id: stage, card_key: "2026-10-24-old-title" }), at(1));
    const after = store.addBmoretgifEdit(edit({ happening_id: stage, card_key: "2026-10-24-new-title" }), at(2));
    expect(store.bmoretgifEdit(before)!.superseded_by).toBe(after);
    // The same key on another happening is another card.
    const elsewhere = store.addBmoretgifEdit(edit({ happening_id: gone, card_key: "2026-10-24-new-title" }), at(3));
    expect(store.bmoretgifEdit(after)!.superseded_by).toBeNull();
    // A card without a happening (degraded, or excluded) is matched by key, against either.
    const keyed = store.addBmoretgifEdit(edit({ card_key: "2026-10-24-new-title" }), at(4));
    expect(store.bmoretgifEdit(after)!.superseded_by).toBe(keyed);
    expect(store.bmoretgifEdit(elsewhere)!.superseded_by).toBe(keyed);
    store.close();
  });

  it("retires a live edit as the undo, leaving the superseded one superseded", () => {
    const store = new Store(":memory:");
    const exclude = store.addBmoretgifEdit(edit(), at(1));
    const include = store.addBmoretgifEdit(edit({ kind: "include" }), at(2));
    expect(store.retireBmoretgifEdit(exclude, at(3))).toBe(false);
    expect(store.retireBmoretgifEdit(include, at(3))).toBe(true);
    expect(store.retireBmoretgifEdit(include, at(4))).toBe(false);
    expect(store.retireBmoretgifEdit(9999)).toBe(false);
    expect(store.bmoretgifEdit(include)!.retired_at).toBe(at(3).toISOString());
    expect(store.bmoretgifEditsOn(FRIDAY)).toEqual([]);
    store.close();
  });

  it("refuses an edit it cannot keep, keeping nothing", () => {
    const store = new Store(":memory:");
    expect(() => store.addBmoretgifEdit(edit({ kind: "prompt", prompt: "shorter" }))).toThrow(/prompt and the hash/);
    expect(() => store.addBmoretgifEdit(edit({ kind: "prompt", material_hash: "abc" }))).toThrow(/prompt and the hash/);
    expect(() => store.addBmoretgifEdit(edit({ kind: "section" }))).toThrow(/registry happening/);
    expect(() => store.addBmoretgifEdit(edit({ kind: "duplicate" }))).toThrow(/registry happening/);
    expect(() => store.addBmoretgifEdit(edit({ kind: "rename" as never }))).toThrow(/not an edit kind/);
    expect(() => store.addBmoretgifEdit(edit({ card_key: "A Show/../x" }))).toThrow(/not a card key/);
    expect(() => store.addBmoretgifEdit(edit({ friday: "Friday" }))).toThrow(/not a Friday/);
    expect(() => store.addBmoretgifEdit(edit({ happening_id: 9999 }))).toThrow(/FOREIGN KEY/);
    expect(store.bmoretgifEditsOn(FRIDAY)).toEqual([]);
    const prompt = store.addBmoretgifEdit(edit({ kind: "prompt", prompt: "shorter", material_hash: "abc", before: { blurb: "long" }, after: { blurb: "short" } }));
    expect(store.bmoretgifEdit(prompt)).toMatchObject({ prompt: "shorter", material_hash: "abc" });
    store.close();
  });

  it("answers live edits as examples, newest first, by host and kind", () => {
    const store = new Store(":memory:");
    const [stage, gone] = twoHappenings(store);
    const a = store.addBmoretgifEdit(edit({ happening_id: stage, kind: "image", card_key: "2026-10-24-a" }), at(1));
    const b = store.addBmoretgifEdit(edit({ happening_id: gone, kind: "image", card_key: "2026-10-24-b" }), at(2));
    const c = store.addBmoretgifEdit(edit({ happening_id: stage, kind: "exclude", card_key: "2026-10-24-a" }), at(3));
    const d = store.addBmoretgifEdit(edit({ kind: "exclude", card_key: "2026-10-24-c" }), at(4));
    const retired = store.addBmoretgifEdit(edit({ happening_id: stage, kind: "section", card_key: "2026-10-24-a" }), at(5));
    store.retireBmoretgifEdit(retired);
    expect(store.bmoretgifEditPairs({ limit: 10 }).map((e) => e.id)).toEqual([d, c, b, a]);
    expect(store.bmoretgifEditPairs({ sponsorHost: "centerstage.org", limit: 10 }).map((e) => [e.id, e.sponsor_host])).toEqual([
      [c, "centerstage.org"],
      [a, "centerstage.org"],
    ]);
    expect(store.bmoretgifEditPairs({ kind: "image", limit: 1 }).map((e) => e.id)).toEqual([b]);
    expect(store.bmoretgifEditPairs({ limit: 10 })[0]).toMatchObject({ id: d, sponsor_host: null, after: { excluded: true } });
    store.close();
  });
});

describe("the registry's re-run and the edits", () => {
  it("clears an edit's happening when a re-run drops it, and keeps the edit by its key", () => {
    const store = new Store(":memory:");
    const [stage, gone] = twoHappenings(store);
    const id = store.addBmoretgifEdit(edit({ happening_id: gone, kind: "image", card_key: "2026-10-24-at-gone-example" }));
    // Without migration 035's ON DELETE SET NULL this re-run rolled back on the foreign key.
    const again = store.replaceBmoretgifListingsOn(FRIDAY, [{ id: stage, row: row("centerstage.org"), listings: [listing("bmoreart")] }]);
    expect(again).toMatchObject({ orphans: 1 });
    expect(store.bmoretgifHappening(gone)).toBeNull();
    expect(store.bmoretgifEdit(id)).toMatchObject({ happening_id: null, card_key: "2026-10-24-at-gone-example" });
    expect(store.bmoretgifEditsOn(FRIDAY).map((e) => e.id)).toEqual([id]);
    store.close();
  });

  it("spares a happening a live preference names, and drops it once the preference is retired", () => {
    const store = new Store(":memory:");
    const [stage, gone] = twoHappenings(store);
    const made = store.addBmoretgifEdit(edit({ happening_id: gone, kind: "duplicate", control: { duplicateOf: stage } }));
    const preference = store.addBmoretgifPreference({ key_kind: "happening", key: String(gone), rule: "merge-with", value: { happening: stage }, edit_id: made });
    const set = [{ id: stage, row: row("centerstage.org"), listings: [listing("bmoreart")] }];
    expect(store.replaceBmoretgifListingsOn(FRIDAY, set)).toMatchObject({ orphans: 0 });
    expect(store.bmoretgifHappening(gone)).not.toBeNull();
    expect(store.bmoretgifEdit(made)!.happening_id).toBe(gone);

    // Only a happening preference spares: a sponsor-host one with the same text does not name the happening.
    store.retireBmoretgifPreference(preference);
    store.addBmoretgifPreference({ key_kind: "sponsor_host", key: String(gone), rule: "never-primary", edit_id: made });
    // The happening has no listing on this Friday any more, so the run no longer touches it; list it again, then drop it.
    store.replaceBmoretgifListingsOn(FRIDAY, [...set, { id: gone, row: row("gone.example"), listings: [listing("bmoreart")] }]);
    expect(store.replaceBmoretgifListingsOn(FRIDAY, set)).toMatchObject({ orphans: 1 });
    expect(store.bmoretgifHappening(gone)).toBeNull();
    expect(store.bmoretgifEdit(made)!.happening_id).toBeNull();
    store.close();
  });
});

describe("preferences", () => {
  it("keeps a preference traced to its edit, lists the live, and retires one without its edit", () => {
    const store = new Store(":memory:");
    const made = store.addBmoretgifEdit(edit({ kind: "image", card_key: "2026-10-24-a" }));
    const crop = store.addBmoretgifPreference({ key_kind: "sponsor_host", key: "centerstage.org", rule: "crop", value: { top: 0.1 }, edit_id: made }, at(1));
    const never = store.addBmoretgifPreference({ key_kind: "curator", key: "bmoreart", rule: "never-primary", edit_id: made }, at(2));
    expect(store.bmoretgifPreferences()).toEqual([
      { id: crop, key_kind: "sponsor_host", key: "centerstage.org", rule: "crop", value: { top: 0.1 }, edit_id: made, at: at(1).toISOString(), retired_at: null },
      { id: never, key_kind: "curator", key: "bmoreart", rule: "never-primary", value: null, edit_id: made, at: at(2).toISOString(), retired_at: null },
    ]);
    expect(store.retireBmoretgifPreference(crop, at(3))).toBe(true);
    expect(store.retireBmoretgifPreference(crop, at(4))).toBe(false);
    expect(store.bmoretgifPreference(crop)!.retired_at).toBe(at(3).toISOString());
    expect(store.bmoretgifPreferences().map((p) => p.id)).toEqual([never]);
    // Retiring the edit leaves its preferences standing.
    store.retireBmoretgifEdit(made);
    expect(store.bmoretgifPreferences().map((p) => p.id)).toEqual([never]);
    store.close();
  });

  it("refuses a preference with no edit behind it, or a key it does not know", () => {
    const store = new Store(":memory:");
    const made = store.addBmoretgifEdit(edit());
    expect(() => store.addBmoretgifPreference({ key_kind: "venue", key: "x", rule: "exclude", edit_id: 9999 })).toThrow(/FOREIGN KEY/);
    expect(() => store.addBmoretgifPreference({ key_kind: "happening", key: "centerstage.org", rule: "exclude", edit_id: made })).toThrow(/not a happening id/);
    expect(() => store.addBmoretgifPreference({ key_kind: "city" as never, key: "x", rule: "exclude", edit_id: made })).toThrow(/not a preference key/);
    expect(() => store.addBmoretgifPreference({ key_kind: "venue", key: "x", rule: "boost" as never, edit_id: made })).toThrow(/not a preference rule/);
    expect(() => store.addBmoretgifPreference({ key_kind: "venue", key: "", rule: "exclude", edit_id: made })).toThrow(/needs its key/);
    expect(store.bmoretgifPreferences()).toEqual([]);
    store.close();
  });
});

describe("notes", () => {
  it("replaces a stage's notes in one go, leaving the other stages", () => {
    const store = new Store(":memory:");
    const [first] = store.replaceBmoretgifNotes("description", [{ text: "Lead with the act." }], at(1));
    const [image] = store.replaceBmoretgifNotes("image", [{ text: "No posters with dates." }], at(2));
    const now = store.replaceBmoretgifNotes("description", [{ text: " Name the venue last. ", from_edits: [4, 5] }, { text: "No exclamation marks." }], at(3));
    expect(store.bmoretgifNote(first!)!.retired_at).toBe(at(3).toISOString());
    expect(store.bmoretgifNotes("description")).toEqual([
      { id: now[0], stage: "description", text: "Name the venue last.", from_edits: [4, 5], at: at(3).toISOString(), retired_at: null },
      { id: now[1], stage: "description", text: "No exclamation marks.", from_edits: [], at: at(3).toISOString(), retired_at: null },
    ]);
    expect(store.bmoretgifNotes().map((n) => n.id)).toEqual([image, ...now]);
    expect(() => store.replaceBmoretgifNotes("description", [{ text: "ok" }, { text: "  " }])).toThrow(/needs its text/);
    expect(() => store.replaceBmoretgifNotes("layout" as never, [])).toThrow(/not a stage/);
    expect(store.bmoretgifNotes("description").map((n) => n.id)).toEqual(now);
    store.close();
  });

  it("rewords a live note as a new one of the same stage and edits, and retires one", () => {
    const store = new Store(":memory:");
    const [id] = store.replaceBmoretgifNotes("sections", [{ text: "Comedy under Theatre.", from_edits: [7] }], at(1));
    const reworded = store.rewordBmoretgifNote(id!, "Comedy has its own section.", at(2));
    expect(reworded).toMatchObject({ stage: "sections", text: "Comedy has its own section.", from_edits: [7], retired_at: null });
    expect(reworded!.id).not.toBe(id);
    expect(store.bmoretgifNote(id!)!.retired_at).toBe(at(2).toISOString());
    expect(store.rewordBmoretgifNote(id!, "again")).toBeNull();
    expect(store.rewordBmoretgifNote(9999, "again")).toBeNull();
    expect(() => store.rewordBmoretgifNote(reworded!.id, " ")).toThrow(/needs its text/);
    expect(store.retireBmoretgifNote(reworded!.id, at(3))).toBe(true);
    expect(store.retireBmoretgifNote(reworded!.id)).toBe(false);
    expect(store.bmoretgifNotes()).toEqual([]);
    store.close();
  });
});

describe("the editable stage's routes", () => {
  const TOKEN = "test-token-exampleeeeeeeeeeeeeeeeee";
  let dir: string;
  let app: ReturnType<typeof buildApp>;
  let store: Store;

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "bmoretgif-edits-"));
    mkdirSync(join(dir, FRIDAY));
    writeFileSync(join(dir, FRIDAY, "issue.json"), JSON.stringify({ friday: FRIDAY, happenings: [] }));
    const configFile = join(dir, "profiles.yaml");
    writeFileSync(configFile, configYaml((doc: any) => (doc.readers = ["reader@example.com"])));
    const configStore = new ConfigStore(configFile);
    await configStore.load();
    store = new Store(":memory:");
    const registry = new Registry({ config: configStore.current.config, store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    const schedule = () => ({ enabled: true, hour: 4, timezone: "America/New_York" });
    const runner = new BmoretgifRunner({ registry, schedule, assemble: async () => ({ counts: {} }) });
    app = buildApp({ logger: pino({ level: "silent" }), configStore, registry, token: TOKEN, version: "0.1.0", build: "test", startedAt: new Date(), whois: async () => null, bmoretgif: { registry, runner, schedule, dir } });
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const bearer = { authorization: `Bearer ${TOKEN}` };
  const reader = { "x-forwarded-for": "100.84.65.35", "tailscale-user-login": "reader@example.com" };
  const get = (url: string, headers: Record<string, string> = bearer) => app.inject({ method: "GET", url, headers });
  const post = (url: string, payload?: object, headers: Record<string, string> = bearer) => app.inject({ method: "POST", url, headers, ...(payload ? { payload } : {}) });

  it("lists a Friday's live edits for the owner, never a reader, and only a Friday with an issue", async () => {
    const id = store.addBmoretgifEdit(edit());
    const response = await get(`/api/bmoretgif/${FRIDAY}/edits`);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ friday: FRIDAY, edits: [expect.objectContaining({ id, kind: "exclude", after: { excluded: true } })] });
    expect((await get("/api/bmoretgif/2026-10-30/edits")).json()).toMatchObject({ error: "no_issue" });
    expect((await get("/api/bmoretgif/friday/edits")).statusCode).toBe(400);
    forgetIdentities();
    expect((await get(`/api/bmoretgif/${FRIDAY}/edits`, reader)).statusCode).toBe(401);
  });

  it("lists the live preferences and retires one, once", async () => {
    const made = store.addBmoretgifEdit(edit({ kind: "image", card_key: "2026-10-24-pref" }));
    const id = store.addBmoretgifPreference({ key_kind: "sponsor_host", key: "centerstage.org", rule: "never-primary", edit_id: made });
    expect((await get("/api/bmoretgif/preferences")).json()).toEqual({ preferences: [expect.objectContaining({ id, rule: "never-primary" })] });
    const retired = await post(`/api/bmoretgif/preferences/${id}/retire`);
    expect(retired.statusCode).toBe(200);
    expect(retired.json().preference).toMatchObject({ id, retired_at: expect.any(String) });
    expect((await post(`/api/bmoretgif/preferences/${id}/retire`)).statusCode).toBe(409);
    expect((await post("/api/bmoretgif/preferences/9999/retire")).statusCode).toBe(404);
    expect((await post("/api/bmoretgif/preferences/x/retire")).statusCode).toBe(400);
    expect((await get("/api/bmoretgif/preferences")).json()).toEqual({ preferences: [] });
    forgetIdentities();
    expect((await get("/api/bmoretgif/preferences", reader)).statusCode).toBe(401);
  });

  it("lists, rewords and retires notes; a reword takes JSON only", async () => {
    const [description] = store.replaceBmoretgifNotes("description", [{ text: "Lead with the act." }]);
    const [image] = store.replaceBmoretgifNotes("image", [{ text: "No posters." }]);
    expect((await get("/api/bmoretgif/notes")).json().notes.map((n: { id: number }) => n.id)).toEqual([description, image]);
    expect((await get("/api/bmoretgif/notes?stage=image")).json().notes.map((n: { id: number }) => n.id)).toEqual([image]);
    expect((await get("/api/bmoretgif/notes?stage=layout")).statusCode).toBe(400);

    const reworded = await post(`/api/bmoretgif/notes/${description}/reword`, { text: "Lead with the performer." });
    expect(reworded.statusCode).toBe(200);
    const { note, retired } = reworded.json();
    expect(retired).toBe(description);
    expect(note).toMatchObject({ stage: "description", text: "Lead with the performer.", retired_at: null });
    expect((await post(`/api/bmoretgif/notes/${description}/reword`, { text: "again" })).statusCode).toBe(409);
    expect((await post("/api/bmoretgif/notes/9999/reword", { text: "again" })).statusCode).toBe(404);
    expect((await post(`/api/bmoretgif/notes/${note.id}/reword`, { text: " " })).statusCode).toBe(400);
    const form = await app.inject({ method: "POST", url: `/api/bmoretgif/notes/${note.id}/reword`, headers: { ...bearer, "content-type": "application/x-www-form-urlencoded" }, payload: "text=hi" });
    expect(form.statusCode).toBe(415);

    expect((await post(`/api/bmoretgif/notes/${note.id}/retire`)).json().note).toMatchObject({ id: note.id, retired_at: expect.any(String) });
    expect((await post(`/api/bmoretgif/notes/${note.id}/retire`)).statusCode).toBe(409);
    expect((await get("/api/bmoretgif/notes")).json().notes.map((n: { id: number }) => n.id)).toEqual([image]);
    forgetIdentities();
    expect((await post(`/api/bmoretgif/notes/${image}/retire`, undefined, reader)).statusCode).toBe(401);
  });
});

describe("an edit of a card, and its undo", () => {
  const TOKEN = "test-token-examplefffffffffffffffff";
  let dir: string;
  let folder: string;
  let app: ReturnType<typeof buildApp>;
  let store: Store;
  let registry: Registry;
  let files: BmoretgifFiles;
  let writes: { fail: boolean };
  let mirrored = 0;
  let ids: number[];
  let collated: Issue;
  let runner: BmoretgifRunner;
  /** What the fake model answers a prompt edit, and what it does while asked. */
  let answer: Record<string, unknown> = {};
  let whileAsked: () => void = () => {};
  let closed = 0;
  let gate: Promise<void> = Promise.resolve();
  let asked: { system: string; user: string } | null = null;
  let distilled = 0;
  let distilAnswer: () => Promise<{ replaced: Record<string, number[]>; dropped: number; failed?: string }> = async () => ({ replaced: { description: [1] }, dropped: 0 });
  const material: CardMaterial = { title: "concert", texts: ["A concert at the Hall, 7pm, with the band."], where: "Hall", links: ["https://www.concert.example/e", "https://tickets.example/concert"], candidates: [] };

  const card = (id: string, registryId: number | null, extra: Partial<IssueHappening> = {}): IssueHappening => ({
    id,
    registryId,
    title: id.slice(11),
    start: `${id.slice(0, 10)}T19:00`,
    dayLabel: "Fri 7p",
    venue: "Hall",
    mapUrl: null,
    primaryUrl: `https://www.${id.slice(11)}.example/e`,
    row1: [],
    secondary: [],
    image: { path: join(folder, "images", `${id}.jpg`), width: 1000, height: 750, from: "primary", source: "primary" },
    blurb: "A good evening.",
    sources: ["beat"],
    icons: [],
    section: "one-weekend",
    ...extra,
  });

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "bmoretgif-card-edits-"));
    folder = join(dir, FRIDAY);
    mkdirSync(join(folder, "images"), { recursive: true });
    mkdirSync(join(folder, "candidates"), { recursive: true });
    const configFile = join(dir, "profiles.yaml");
    writeFileSync(configFile, configYaml((doc: any) => (doc.readers = ["reader@example.com"])));
    const configStore = new ConfigStore(configFile);
    await configStore.load();
    store = new Store(":memory:");
    ids = store.replaceBmoretgifListingsOn(FRIDAY, [
      { row: row("concert.example"), listings: [listing("beat")] },
      { row: row("play.example"), listings: [listing("beat")] },
    ]).ids;
    registry = new Registry({ config: configStore.current.config, store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    const schedule = () => ({ enabled: true, hour: 4, timezone: "America/New_York" });
    // Its weekend is this Friday's, so a run of it is "that Friday being assembled".
    runner = new BmoretgifRunner({ registry, schedule, now: () => new Date("2026-10-21T12:00:00-04:00"), assemble: async () => (await gate, { counts: {} }) });
    const run = store.startBmoretgifRun(FRIDAY, "assemble");
    store.finishBmoretgifRun(run, { state: "ok", counts: {} });
    const real = new BmoretgifFiles(dir);
    writes = { fail: false };
    files = Object.assign(Object.create(real), {
      readCollated: (f: string) => real.readCollated(f),
      readMaterial: (f: string, k: string) => real.readMaterial(f, k),
      writeIssue: (f: string, issue: Issue) => {
        if (writes.fail) throw new Error("the disk is full");
        real.writeIssue(f, issue);
      },
    }) as BmoretgifFiles;
    const candidate = join(folder, "candidates", "2026-10-23-concert-0123456789ab.jpg");
    writeFileSync(candidate, "the candidate");
    collated = {
      weekend: { fri: FRIDAY, sat: "2026-10-24", sun: "2026-10-25" },
      assembledAt: "2026-10-23T08:30:00.000Z",
      sources: [],
      happenings: [
        card("2026-10-23-concert", ids[0]!, { candidates: [{ path: candidate, width: 1000, height: 500, from: "secondary", source: "beat" }] }),
        card("2026-10-24-play", ids[1]!),
        card("2026-10-24-degraded", null),
      ],
      excluded: [
        { id: "2026-10-24-trivia", registryId: null, title: "trivia", reason: "standing", why: "a standing night", start: "2026-10-24T20:00", sources: ["beat"] },
        { id: "2026-10-24-mystery", registryId: null, title: "mystery", reason: "no-start-time", why: "no start time", start: "2026-10-24", sources: ["beat"] },
      ],
    } as Issue;
    for (const h of collated.happenings) writeFileSync(h.image!.path, "jpeg");
    real.writeMaterial(FRIDAY, "2026-10-23-concert", material);
    real.writeCollated(FRIDAY, collated);
    real.writeIssue(FRIDAY, collated);
    app = buildApp({
      logger: pino({ level: "silent" }),
      configStore,
      registry,
      token: TOKEN,
      version: "0.1.0",
      build: "test",
      startedAt: new Date(),
      whois: async () => null,
      bmoretgif: {
        registry,
        runner,
        schedule,
        dir,
        files,
        edited: () => mirrored++,
        publish: async () => ({ docUrl: "https://docs.google.com/d", pdfUrl: "https://drive.google.com/p", images: 0, imagesDropped: 0, imageBytes: 0 }),
        distil: async () => (distilled++, distilAnswer()),
        promptDeps: (friday) => ({
          deps: {
            ask: async (call: { system: string; user: string }) => ((asked = call), whileAsked(), answer),
            reencode: async () => ({ base64: Buffer.from("small").toString("base64"), width: 512, height: 384 }),
            files: real,
            friday,
          },
          close: async () => void closed++,
        }),
      },
    });
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const bearer = { authorization: `Bearer ${TOKEN}` };
  const reader = { "x-forwarded-for": "100.84.65.35", "tailscale-user-login": "reader@example.com" };
  const post = (url: string, payload?: object) => app.inject({ method: "POST", url, headers: bearer, ...(payload ? { payload } : {}) });
  const onDisk = () => JSON.parse(readFileSync(join(folder, "issue.json"), "utf8")) as Issue;
  const cards = (key: string) => `/api/bmoretgif/${FRIDAY}/cards/${key}/edits`;

  it("excludes a card: kept, issue.json rewritten, the card answered as applied, the mirror told", async () => {
    const response = await post(cards("2026-10-24-play"), { kind: "exclude" });
    expect(response.statusCode).toBe(200);
    const { edit, card, conflict } = response.json();
    expect(edit).toMatchObject({ kind: "exclude", happening_id: ids[1], card_key: "2026-10-24-play", before: { excluded: false }, after: { excluded: true } });
    expect(card).toMatchObject({ id: "2026-10-24-play", reason: "operator", edited: { kinds: ["exclude"], ids: [edit.id] } });
    expect(conflict).toBeNull();
    expect(onDisk().happenings.map((h) => h.id)).toEqual(["2026-10-23-concert", "2026-10-24-degraded"]);
    expect(mirrored).toBe(1);

    // The undo: the card back as collation made it.
    const undone = await post(`/api/bmoretgif/${FRIDAY}/edits/${edit.id}/retire`);
    expect(undone.statusCode).toBe(200);
    expect(undone.json().edit.retired_at).toEqual(expect.any(String));
    expect(undone.json().card).toMatchObject({ id: "2026-10-24-play", section: "one-weekend" });
    expect(onDisk()).toEqual(collated);
    expect(mirrored).toBe(2);
    expect((await post(`/api/bmoretgif/${FRIDAY}/edits/${edit.id}/retire`)).statusCode).toBe(409);
    expect((await post("/api/bmoretgif/2026-10-30/edits/1/retire")).statusCode).toBe(404);
  });

  it("chooses another picture from the card's candidates, and refuses a control that is not one, keeping nothing", async () => {
    const candidate = collated.happenings[0]!.candidates![0]!.path;
    const response = await post(cards("2026-10-23-concert"), { kind: "image", control: { candidate } });
    expect(response.statusCode).toBe(200);
    expect(response.json().card.image).toMatchObject({ path: candidate, width: 1000, height: 500 });
    expect(response.json().edit.after.image.path).toBe(candidate);
    expect(onDisk().happenings[0]!.image!.path).toBe(candidate);
    const before = store.bmoretgifEditsOn(FRIDAY).length;
    const refused = await post(cards("2026-10-23-concert"), { kind: "image", control: { candidate: "/etc/hosts" } });
    expect(refused.statusCode).toBe(400);
    expect(refused.json().message).toMatch(/one of the card's candidates/);
    expect((await post(cards("2026-10-23-concert"), { kind: "section", control: { section: "front" } })).statusCode).toBe(400);
    expect((await post(cards("2026-10-23-concert"), { kind: "duplicate", control: { duplicateOf: "x" } })).statusCode).toBe(400);
    expect(store.bmoretgifEditsOn(FRIDAY)).toHaveLength(before);
    store.retireBmoretgifEdit(response.json().edit.id);
  });

  it("keeps an include of a left-out card for the next assembly, and keeps one it cannot print with its conflict", async () => {
    const included = await post(cards("2026-10-24-trivia"), { kind: "include" });
    expect(included.statusCode).toBe(200);
    expect(included.json()).toMatchObject({ conflict: null, edit: { after: { excluded: false } }, card: { id: "2026-10-24-trivia", edited: { pending: expect.stringContaining("next assembly") } } });
    const unprintable = await post(cards("2026-10-24-mystery"), { kind: "include" });
    expect(unprintable.statusCode).toBe(200);
    expect(unprintable.json().conflict).toMatch(/cannot be printed: no start time/);
    expect(store.bmoretgifEdit(unprintable.json().edit.id)).toMatchObject({ kind: "include", retired_at: null });
    for (const e of store.bmoretgifEditsOn(FRIDAY)) store.retireBmoretgifEdit(e.id);
  });

  it("moves a card's section and remembers it, both in one go, the key the card's own", async () => {
    const response = await post(cards("2026-10-23-concert"), { kind: "section", control: { section: "sold-out" }, remember: { key_kind: "sponsor_host", rule: "section", value: "sold-out" } });
    expect(response.statusCode).toBe(200);
    const { edit, preference, card } = response.json();
    expect(card.section).toBe("sold-out");
    expect(preference).toMatchObject({ key_kind: "sponsor_host", key: "concert.example", rule: "section", value: "sold-out", edit_id: edit.id });
    // A curator must be named; a bad rule is refused; neither keeps anything.
    const count = store.bmoretgifEditsOn(FRIDAY).length;
    expect((await post(cards("2026-10-23-concert"), { kind: "exclude", remember: { key_kind: "curator", rule: "exclude" } })).statusCode).toBe(400);
    expect((await post(cards("2026-10-23-concert"), { kind: "exclude", remember: { key_kind: "venue", rule: "boost" } })).statusCode).toBe(400);
    // A value collation cannot read is refused (plan 01a32f4): a section that is not one, a crop that is not a box, a merge with no happening.
    for (const remember of [
      { key_kind: "sponsor_host", rule: "section", value: { section: "sold-out" } },
      { key_kind: "sponsor_host", rule: "crop", value: { x: 0, y: 0, w: 2, h: 1 } },
      { key_kind: "happening", rule: "merge-with", value: "x" },
      { key_kind: "happening", rule: "merge-with", value: 9999 },
      { key_kind: "sponsor_host", rule: "never-primary", value: 3 },
    ]) {
      const refused = await post(cards("2026-10-23-concert"), { kind: "exclude", remember });
      expect(refused.statusCode).toBe(400);
      expect(refused.json().message).toMatch(/remember\.value/);
    }
    expect(store.bmoretgifEditsOn(FRIDAY)).toHaveLength(count);
    store.retireBmoretgifEdit(edit.id);
    store.retireBmoretgifPreference(preference.id);
  });

  it("takes the edit and its preference back when issue.json cannot be written", async () => {
    writes.fail = true;
    try {
      const response = await post(cards("2026-10-24-play"), { kind: "exclude", remember: { key_kind: "happening", rule: "exclude" } });
      expect(response.statusCode).toBe(500);
      expect(response.json().message).toMatch(/the disk is full/);
    } finally {
      writes.fail = false;
    }
    expect(store.bmoretgifEditsOn(FRIDAY).filter((e) => e.card_key === "2026-10-24-play")).toEqual([]);
    expect(store.bmoretgifPreferences().filter((p) => p.key === String(ids[1]))).toEqual([]);
    expect(store.recentEvents(5).find((e) => e.type === "bmoretgif.failed")!.msg).toMatch(/edit 2026-10-24-play.*disk is full/);
  });

  it("follows the owner's words for a card: one model call, kept with its prompt and material hash, the notes answered", async () => {
    answer = { refused: null, description: "The band plays the Hall at 7.", primary: 1, tickets: 2, picture: 0, crop: null, pictureEdit: null };
    const [note] = store.replaceBmoretgifNotes("description", [{ text: "Name the performer first." }]);
    store.replaceBmoretgifNotes("image", [{ text: "Never a poster." }]);
    const response = await post(cards("2026-10-23-concert"), { kind: "prompt", prompt: "  Shorter, and name the band.  " });
    // The description's notes reach the model; another stage's do not.
    expect(`${asked!.system}\n${asked!.user}`).toContain("Name the performer first.");
    expect(`${asked!.system}\n${asked!.user}`).not.toContain("Never a poster.");
    store.retireBmoretgifNote(note!);
    expect(response.statusCode).toBe(200);
    const { edit, card, conflict, notes } = response.json();
    expect(edit).toMatchObject({ kind: "prompt", prompt: "Shorter, and name the band.", material_hash: materialHash(material), before: { blurb: "A good evening." }, after: { blurb: "The band plays the Hall at 7.", primary: "https://www.concert.example/e" } });
    expect(card).toMatchObject({ blurb: "The band plays the Hall at 7.", edited: { kinds: ["prompt"], ids: [edit.id] } });
    expect(card.edited.sourceChanged).toBeUndefined();
    expect([conflict, notes]).toEqual([null, []]);
    expect(onDisk().happenings[0]!.blurb).toBe("The band plays the Hall at 7.");
    expect(closed).toBe(1);
    store.retireBmoretgifEdit(edit.id);
  });

  it("keeps nothing when the model refuses, when the card has no material, or when the Friday starts assembling mid-call", async () => {
    const count = () => store.bmoretgifEditsOn(FRIDAY).length;
    const before = count();
    answer = { refused: "the material does not name the band", description: "" };
    const refused = await post(cards("2026-10-23-concert"), { kind: "prompt", prompt: "Name the band." });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ error: "conflict", message: "the material does not name the band", notes: [] });
    expect((await post(cards("2026-10-24-play"), { kind: "prompt", prompt: "Shorter." })).json()).toMatchObject({ error: "no_material" });
    expect((await post(cards("2026-10-24-trivia"), { kind: "prompt", prompt: "Shorter." })).statusCode).toBe(400);
    expect((await post(cards("2026-10-23-concert"), { kind: "prompt", prompt: " " })).statusCode).toBe(400);
    expect((await post(cards("2026-10-23-concert"), { kind: "prompt", prompt: "x".repeat(2001) })).statusCode).toBe(400);

    answer = { refused: null, description: "The band plays the Hall at 7.", primary: 1, tickets: null, picture: 0, crop: null, pictureEdit: null };
    let release!: () => void;
    gate = new Promise((resolve) => (release = resolve));
    whileAsked = () => void runner.run("assemble");
    try {
      const raced = await post(cards("2026-10-23-concert"), { kind: "prompt", prompt: "Shorter." });
      expect(raced.statusCode).toBe(409);
      expect(raced.json()).toMatchObject({ error: "running" });
    } finally {
      whileAsked = () => {};
      release();
      gate = Promise.resolve();
      await vi.waitFor(() => expect(runner.status.running).toBe(false));
    }
    expect(count()).toBe(before);
  });

  it("distils the notes on demand, one at a time, and answers a failure 502", async () => {
    const before = distilled;
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    distilAnswer = async () => (await held, { replaced: { description: [1], image: [2] }, dropped: 1 });
    const first = post("/api/bmoretgif/notes/distil");
    const second = post("/api/bmoretgif/notes/distil");
    await new Promise((resolve) => setTimeout(resolve, 20));
    release();
    const [a, b] = await Promise.all([first, second]);
    expect([a.statusCode, b.statusCode]).toEqual([200, 200]);
    expect(a.json()).toMatchObject({ replaced: { description: [1], image: [2] }, dropped: 1, notes: expect.any(Array) });
    expect(distilled - before).toBe(1);
    expect(store.recentEvents(5).find((e) => e.type === "bmoretgif.distilled")!.msg).toBe("description 1, image 1 replaced, 1 dropped (asked)");
    distilAnswer = async () => ({ replaced: {}, dropped: 0, failed: "the model did not answer" });
    const failed = await post("/api/bmoretgif/notes/distil");
    expect(failed.statusCode).toBe(502);
    expect(failed.json()).toMatchObject({ error: "distil_failed", message: "the model did not answer" });
    expect(store.recentEvents(5).find((e) => e.type === "bmoretgif.failed")!.msg).toBe("distilling notes (asked): the model did not answer");
  });

  it("distils after a successful publish, and a distil that throws never fails the publish", async () => {
    const before = distilled;
    distilAnswer = async () => {
      throw new Error("no key");
    };
    const published = await post("/api/bmoretgif/publish", { friday: FRIDAY });
    expect(published.statusCode).toBe(200);
    await vi.waitFor(() => expect(store.recentEvents(5).some((e) => e.msg === "distilling notes (after a publish): no key")).toBe(true));
    expect(distilled - before).toBe(1);
    distilAnswer = async () => ({ replaced: {}, dropped: 0 });
  });

  it("serves the card's own picture by its id: the chosen candidate after an image edit, the collated one after the undo (plan 2877d1e)", async () => {
    const picture = () => app.inject({ method: "GET", url: `/api/bmoretgif/images/${FRIDAY}/2026-10-23-concert.jpg`, headers: bearer });
    expect((await picture()).body).toBe("jpeg");
    const candidate = collated.happenings[0]!.candidates![0]!.path;
    const { edit } = (await post(cards("2026-10-23-concert"), { kind: "image", control: { candidate } })).json();
    const chosen = await picture();
    expect([chosen.statusCode, chosen.headers["content-type"], chosen.body]).toEqual([200, "image/jpeg", "the candidate"]);
    // A reader too: the picture route is theirs.
    forgetIdentities();
    expect((await app.inject({ method: "GET", url: `/api/bmoretgif/images/${FRIDAY}/2026-10-23-concert.jpg`, headers: reader })).body).toBe("the candidate");
    await post(`/api/bmoretgif/${FRIDAY}/edits/${edit.id}/retire`);
    expect((await picture()).body).toBe("jpeg");
  });

  it("serves a picture only from the weekend's images, candidates or edited, never from elsewhere", async () => {
    const file = join(folder, "issue.json");
    const issue = JSON.parse(readFileSync(file, "utf8")) as Issue;
    mkdirSync(join(folder, "edited"), { recursive: true });
    writeFileSync(join(folder, "edited", "2026-10-24-play-aaaaaaaaaaaa.jpg"), "edited");
    writeFileSync(join(dir, "outside.jpg"), "outside");
    symlinkSync(join(dir, "outside.jpg"), join(folder, "edited", "escape.jpg"));
    const at = (path: string) => {
      issue.happenings[1]!.image = { path, width: 10, height: 10, from: "primary", source: "primary" };
      writeFileSync(file, JSON.stringify(issue));
      return app.inject({ method: "GET", url: `/api/bmoretgif/images/${FRIDAY}/2026-10-24-play.jpg`, headers: bearer });
    };
    try {
      expect((await at(join(folder, "edited", "2026-10-24-play-aaaaaaaaaaaa.jpg"))).body).toBe("edited");
      expect((await at("edited/2026-10-24-play-aaaaaaaaaaaa.jpg")).body).toBe("edited");
      for (const path of [join(folder, "edited", "escape.jpg"), join(dir, "outside.jpg"), join(folder, "issue.json"), "../outside.jpg", join(folder, "edited", "gone.jpg")]) {
        expect((await at(path)).statusCode, path).toBe(404);
      }
      issue.happenings[1]!.image = null;
      writeFileSync(file, JSON.stringify(issue));
      expect((await app.inject({ method: "GET", url: `/api/bmoretgif/images/${FRIDAY}/2026-10-24-play.jpg`, headers: bearer })).statusCode).toBe(404);
    } finally {
      new BmoretgifFiles(dir).writeIssue(FRIDAY, collated);
    }
  });

  it("serves a candidate to the owner by its file name, from candidates only, never to a reader", async () => {
    const thumb = (file: string, headers: Record<string, string> = bearer) => app.inject({ method: "GET", url: `/api/bmoretgif/images/${FRIDAY}/candidates/${file}`, headers });
    const ok = await thumb("2026-10-23-concert-0123456789ab.jpg");
    expect([ok.statusCode, ok.headers["content-type"], ok.body]).toEqual([200, "image/jpeg", "the candidate"]);
    symlinkSync(join(dir, "outside.jpg"), join(folder, "candidates", "2026-10-23-concert-ffffffffffff.jpg"));
    for (const file of ["2026-10-23-concert-ffffffffffff.jpg", "2026-10-23-concert-example789AB.jpg", "concert.jpg", "..%2Fissue.json", "2026-10-23-concert-000000000000.jpg"]) {
      expect((await thumb(file)).statusCode, file).toBe(404);
    }
    forgetIdentities();
    expect((await thumb("2026-10-23-concert-0123456789ab.jpg", reader)).statusCode).toBe(401);
  });

  it("counts each Friday's corrections by kind: live and superseded, not retired", async () => {
    const trendBefore = store.bmoretgifEditTrend();
    const base = { happening_id: null, friday: "2026-10-30", card_key: "2026-10-31-a", before: {}, after: {} } as const;
    store.addBmoretgifEdit({ ...base, kind: "exclude" });
    store.addBmoretgifEdit({ ...base, kind: "include" });
    store.addBmoretgifEdit({ ...base, kind: "image", card_key: "2026-10-31-b" });
    store.retireBmoretgifEdit(store.addBmoretgifEdit({ ...base, kind: "image", card_key: "2026-10-31-c" }));
    const response = await app.inject({ method: "GET", url: "/api/bmoretgif/edits/trend", headers: bearer });
    expect(response.statusCode).toBe(200);
    expect(response.json().trend.filter((t: { friday: string }) => t.friday === "2026-10-30")).toEqual([
      { friday: "2026-10-30", kind: "exclude", n: 1 },
      { friday: "2026-10-30", kind: "image", n: 1 },
      { friday: "2026-10-30", kind: "include", n: 1 },
    ]);
    expect(response.json().trend.filter((t: { friday: string }) => t.friday !== "2026-10-30")).toEqual(trendBefore);
    forgetIdentities();
    expect((await app.inject({ method: "GET", url: "/api/bmoretgif/edits/trend", headers: reader })).statusCode).toBe(401);
  });

  it("refuses what it cannot edit: no card, no registry row, a bad kind, a form, an issue before the stage", async () => {
    expect((await post(cards("2026-10-24-nothing"), { kind: "exclude" })).statusCode).toBe(404);
    expect((await post(cards("2026-10-24-degraded"), { kind: "section", control: { section: "sold-out" } })).json()).toMatchObject({ error: "no_registry" });
    expect((await post(cards("2026-10-24-play"), { kind: "rename" })).statusCode).toBe(400);
    expect((await post(cards("A%20Show"), { kind: "exclude" })).statusCode).toBe(400);
    const form = await app.inject({ method: "POST", url: cards("2026-10-24-play"), headers: { ...bearer, "content-type": "application/x-www-form-urlencoded" }, payload: "kind=exclude" });
    expect(form.statusCode).toBe(415);
    expect((await post("/api/bmoretgif/2026-10-30/cards/2026-10-31-x/edits", { kind: "exclude" })).json()).toMatchObject({ error: "no_issue" });
    rmSync(join(folder, "issue.collated.json"));
    try {
      expect((await post(cards("2026-10-24-play"), { kind: "exclude" })).json()).toMatchObject({ error: "not_editable" });
    } finally {
      new BmoretgifFiles(dir).writeCollated(FRIDAY, collated);
    }
  });
});

/** The manager's measure on 97b319d: a standing card included by its key and row, re-made with a new row, lost its include. */
describe("an edit's card, by its row or its key", () => {
  const card = (id: string, registryId: number | null) => ({ id, registryId, title: id.slice(11), start: `${id.slice(0, 10)}T19:00` }) as unknown as IssueHappening;
  const issue = (...cards: IssueHappening[]): Issue => ({ weekend: { fri: FRIDAY, sat: "2026-10-24", sun: "2026-10-25" }, assembledAt: "x", sources: [], happenings: cards, excluded: [] });
  const include = (key: string, happeningId: number | null) => ({ key, happeningId, kind: "include" as const, control: null, after: {}, id: 1, materialHash: null });

  it("finds it by its row while a card holds that row, whatever its key now", () => {
    const got = applyCardEdit(issue(card("2026-10-23-trivia-night", 7), card("2026-10-23-renamed-quiz", 2)), include("2026-10-23-trivia-night", 2), () => true);
    expect(got.card?.id).toBe("2026-10-23-renamed-quiz");
  });

  it("finds it by its key when no card holds its row any more: re-made, its row new", () => {
    const got = applyCardEdit(issue(card("2026-10-23-trivia-night", 9)), include("2026-10-23-trivia-night", 1), () => true);
    expect(got.card?.id).toBe("2026-10-23-trivia-night");
    expect(got.unmatched).toBeUndefined();
    // Neither its row nor its key: unmatched.
    expect(applyCardEdit(issue(card("2026-10-23-other", 9)), include("2026-10-23-trivia-night", 1), () => true).unmatched).toBe(true);
  });
});

/** 030a00d (g): run 57's Friday Nite Smorgasbord, which the owner could not move to standing by hand. */
describe("a card moved to standing", () => {
  const card = (over: Partial<IssueHappening> = {}) =>
    ({ id: "2026-10-23-smorgasbord", registryId: 2537, title: "Friday Nite Smorgasbord", start: "2026-10-23T18:00", starts: ["2026-10-23T18:00"], dayLabel: "Fri 6p", venue: "Old Major", place: { name: "Old Major", address: null, mapsUrl: null, inCity: true }, primaryUrl: "https://oldmajor.test/events", section: "one-weekend", sources: ["baltshowplace"], secondary: [], blurb: "Karaoke and games.", image: null, mapUrl: null, ...over }) as unknown as IssueHappening;
  const issue = (...cards: IssueHappening[]): Issue => ({ weekend: { fri: FRIDAY, sat: "2026-10-24", sun: "2026-10-25" }, assembledAt: "x", sources: [], happenings: cards, excluded: [], standing: [{ title: "Swing Night", venue: "Mobtown", words: "weekly Fri 7p", links: [], starts: ["2026-10-23T19:00"], lastSeen: "2026-10-16", from: "record" }] });
  const move = (key: string) => ({ key, happeningId: 2537, kind: "section" as const, control: { section: "standing" }, id: 4 });

  it("leaves the cards for the issue's standing rows, its repeat as its card marks it, else none said", () => {
    const got = applyCardEdit(issue(card(), card({ id: "2026-10-23-other", registryId: 9, title: "Other" })), move("2026-10-23-smorgasbord"), () => true);
    expect(got.issue.happenings.map((h) => h.id)).toEqual(["2026-10-23-other"]);
    expect(got.issue.standing).toEqual([
      { title: "Friday Nite Smorgasbord", venue: "Old Major", words: "", links: ["https://oldmajor.test/events"], starts: ["2026-10-23T18:00"], lastSeen: FRIDAY, from: "operator" },
      { title: "Swing Night", venue: "Mobtown", words: "weekly Fri 7p", links: [], starts: ["2026-10-23T19:00"], lastSeen: "2026-10-16", from: "record" },
    ]);
    expect(got.after).toMatchObject({ section: "standing" });
    expect(got.card).toMatchObject({ edited: { kinds: ["section"], ids: [4] } });
    // Marked weekly already, by a starred source: said so.
    const marked = applyCardEdit(issue(card({ recurs: "weekly", coords: { lat: 39.31, lng: -76.62 } })), move("2026-10-23-smorgasbord"), () => true);
    expect(marked.issue.standing![0]).toMatchObject({ title: "Friday Nite Smorgasbord", words: "weekly Fri 6p", coords: { lat: 39.31, lng: -76.62 } });
    // An issue with no standing rows yet gets them.
    const bare = applyCardEdit({ ...issue(card()), standing: undefined }, move("2026-10-23-smorgasbord"), () => true);
    expect(bare.issue.standing!.map((s) => s.title)).toEqual(["Friday Nite Smorgasbord"]);
  });

  it("takes standing as a section edit's control, and nothing that is not a section or standing", () => {
    expect(editAfter(card(), "section", { section: "standing" })).toEqual({ section: "standing" });
    expect(() => editAfter(card(), "section", { section: "front" })).toThrow(/one-weekend, multi-weekend, sold-out, standing/);
    expect(applyCardEdit(issue(card()), { ...move("2026-10-23-smorgasbord"), control: { section: "front" } }, () => true).conflict).toBe('"front" is not a section');
  });
});
