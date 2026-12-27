import { describe, expect, it } from "vitest";
import { type BakeRecord, PRICES, bakeFileName, bakeModel, bakeRecord, cost, readBlurbCall, readCheckCall, readTrailerCall, scoreBlurb, scoreCheck, scoreTrailer, stageOf, stageTable, unsupportedWords } from "../src/bmoretgif/bake-score.ts";
import { checkPrompt } from "../src/bmoretgif/check.ts";
import { blurbPrompt } from "../src/bmoretgif/collate.ts";
import type { CardMaterial } from "../src/bmoretgif/edits.ts";
import type { IssueHappening } from "../src/bmoretgif/issue.ts";
import { trailerPrompt, type Video } from "../src/bmoretgif/trailer.ts";

const WEEKEND = { fri: "2026-10-30", sat: "2026-10-31", sun: "2026-11-01" };
const card = (over: Partial<IssueHappening> = {}): IssueHappening =>
  ({ id: "c", title: "Fireside Collective", section: "one-weekend", start: "2026-10-31T21:00", dayLabel: "Sat 9p", venue: "Ottobar", primaryUrl: "https://ottobar.test/fireside", secondary: [], sources: ["beat"], blurb: "Bluegrass from Asheville at Ottobar.", ...over }) as IssueHappening;
const material = (over: Partial<CardMaterial> = {}): CardMaterial => ({ title: "Fireside Collective", texts: ["Fireside Collective live. Saturday, October 31 at 10:00 PM. Doors 9 PM."], where: "Venue as listed: Ottobar", links: ["https://ottobar.test/fireside", "https://tickets.test/e/fireside", "https://ottobar.test/"], candidates: [], ...over });
const near = card({ id: "n", title: "Bike Party", primaryUrl: "https://bike.test/" });
const checkUser = (images = true) => checkPrompt(card({ ...(images ? { image: { path: "/x.jpg", from: "primary", source: "own" } } : {}) } as Partial<IssueHappening>), material(), [near], WEEKEND, images ? 2 : null, [{ from: "primary", source: "own" }, { from: "secondary", source: "beat" }]).user;

const ok = { verdict: "ok", reason: "fine" };
const verdicts = (over: object = {}) => ({ json: { place: { ...ok, venue: null }, times: { ...ok, start: null, quote: null }, primary: { ...ok, link: null }, picture: { ...ok, candidate: null }, description: ok, duplicate: { same: "distinct", of: null, reason: "none" }, ...over } });
const rec = (answer: unknown, over: Partial<BakeRecord> = {}): BakeRecord => ({ stage: "check", hash: "a".repeat(64), card: "c", user: checkUser(), images: 3, answer, usage: { promptTokens: 1000, outputTokens: 200 }, ms: 900, ...over });
const keptOf = (answers: Record<string, unknown>) => (hash: string) => answers[hash];

describe("the bake-off's scoring (plan cd0de70)", () => {
  it("reads back what a check call carried: its card, weekend, links, pictures, nearby cards, and the material a fix is held to", () => {
    const call = readCheckCall(checkUser());
    expect(call).toMatchObject({ title: "Fireside Collective", weekend: WEEKEND, links: 3, others: 2, nearby: 1 });
    // The material, never the card's own printed words.
    expect(call.quotable.join("\n")).toContain("Saturday, October 31 at 10:00 PM");
    expect(call.quotable.join("\n")).not.toContain("Bluegrass from Asheville");
    expect(readCheckCall(checkUser(false)).others).toBeNull();
    const one = checkPrompt(card({ image: { path: "/x.jpg", from: "primary", source: "own" } } as Partial<IssueHappening>), material(), [], WEEKEND, 1, [{ from: "primary", source: "own" }]).user;
    expect(readCheckCall(one)).toMatchObject({ others: 1, nearby: 0 });
    const searched = checkPrompt(card({ startEvidence: { url: "https://s.test/", words: "Sat Oct 31, 8 PM sharp" } } as Partial<IssueHappening>), material(), [], WEEKEND, null).user;
    expect(readCheckCall(searched).quotable).toContain("Sat Oct 31, 8 PM sharp");
  });

  it("scores Gemini against itself at 100%, and counts each way another model departs from it", () => {
    const gemini = verdicts({ times: { verdict: "wrong", start: "2026-10-31T22:00", quote: "Saturday, October 31 at 10:00 PM", reason: "the page says 10" } });
    const kept = keptOf({ ["a".repeat(64)]: gemini, ["b".repeat(64)]: verdicts() });
    const self = scoreCheck([rec(gemini), rec(verdicts(), { hash: "b".repeat(64) })], kept);
    for (const f of Object.values(self.fields)) expect(f).toEqual({ same: 2, of: 2, strict: 0, lax: 0 });
    expect(self.fixes.times).toEqual({ given: 1, matched: 1, asGemini: 1 });
    expect(self).toMatchObject({ calls: 2, answered: 2, promptTokens: 2000, outputTokens: 400 });

    const other = scoreCheck(
      [
        // Passes the time Gemini fixed (laxer), calls the primary wrong with link 2 (stricter, a link it holds).
        rec(verdicts({ primary: { verdict: "wrong", link: 3, reason: "the venue's page" } })),
        // A time the material does not state, and a picture number past those shown.
        rec(verdicts({ times: { verdict: "wrong", start: "2026-10-31T21:00", quote: "nine o'clock", reason: "r" }, picture: { verdict: "wrong", candidate: 3, why: "another event", reason: "No picture was shown." } }), { hash: "b".repeat(64) }),
        rec(null, { error: "402 payment required", usage: null }),
        rec({ json: { place: "fine" } }, { schemaRetries: 1 }),
        rec(verdicts(), { hash: "c".repeat(64) }),
      ],
      kept,
    );
    expect(other.fields.times).toEqual({ same: 0, of: 2, strict: 1, lax: 1 });
    expect(other.fields.primary).toEqual({ same: 1, of: 2, strict: 1, lax: 0 });
    expect(other.fixes.primary).toEqual({ given: 1, matched: 1, asGemini: 0 });
    // A number past the links found is no fix the material bears out.
    expect(scoreCheck([rec(verdicts({ primary: { verdict: "wrong", link: 4, reason: "r" } }))], kept).fixes.primary).toEqual({ given: 1, matched: 0, asGemini: 0 });
    expect(other.fixes.times).toEqual({ given: 1, matched: 0, asGemini: 0 });
    expect(other.fixes.picture).toEqual({ given: 1, matched: 0, asGemini: 0 });
    expect(other).toMatchObject({ calls: 5, answered: 3, errors: 1, schemaMisses: 1, schemaRetries: 1, unreferenced: 1 });
    // Pictures shown and the model says it saw none.
    expect(other.pictures).toEqual({ calls: 3, same: 1, blind: 1 });
  });

  it("takes a placeholder's quoted words, or a call with no pictures, as no claim of blindness", () => {
    const quoted = verdicts({ picture: { ...ok, candidate: null, reason: "a candle, not a 'no image available' box" } });
    const kept = keptOf({ ["a".repeat(64)]: quoted });
    expect(scoreCheck([rec(quoted)], kept).pictures).toEqual({ calls: 1, same: 1, blind: 0 });
    const said = verdicts({ picture: { ...ok, candidate: null, reason: "No picture was shown for this card." } });
    expect(scoreCheck([rec(said, { images: 0, user: checkUser(false) })], kept).pictures).toEqual({ calls: 0, same: 0, blind: 0 });
  });

  it("holds a place fix and a duplicate's number to the call", () => {
    const answer = verdicts({ place: { verdict: "wrong", venue: "the Ottobar", reason: "r" }, duplicate: { same: "same", of: 1, reason: "same night" } });
    const s = scoreCheck([rec(answer)], keptOf({ ["a".repeat(64)]: answer }));
    expect(s.fixes.place).toEqual({ given: 1, matched: 0, asGemini: 1 });
    expect(s.fixes.duplicate).toEqual({ given: 1, matched: 1, asGemini: 1 });
    const two = verdicts({ duplicate: { same: "same", of: 2, reason: "r" } });
    expect(scoreCheck([rec(two)], keptOf({})).fixes.duplicate).toEqual({ given: 1, matched: 0, asGemini: 0 });
  });

  it("scores a blurb: its opening, its people and place held to the sources and to Gemini's, the place it names", () => {
    const { user } = blurbPrompt("Different Words for Happiness", ["Katie Kleiger's new play, directed by Laura Kepley, at Everyman Theatre."], null, "Venue as listed: Everyman Theatre");
    expect(readBlurbCall(user)).toMatchObject({ title: "Different Words for Happiness", venue: "Everyman Theatre" });
    const gemini = { blurb: "Katie Kleiger's new play, at Everyman Theatre.", people: ["Katie Kleiger", "Laura Kepley"], place: "Everyman Theatre" };
    const kept = keptOf({ ["a".repeat(64)]: gemini });
    const self = scoreBlurb([rec(gemini, { stage: "blurb", user })], kept);
    expect(self).toMatchObject({ answered: 1, stock: 0, peopleJaccard: 1, peopleInvented: 0, place: { given: 1, quoted: 1, asGemini: 1 }, namesPlace: { n: 1, of: 1 }, unsupported: { words: 0, blurbs: 0 } });
    const other = scoreBlurb(
      [rec({ blurb: "Join Katie Kleiger and Meryl Streep for a new play.", people: ["Katie Kleiger", "Meryl Streep"], place: "Baltimore Center Stage" }, { stage: "blurb", user }), rec({ blurb: "  " }, { stage: "blurb", user })],
      kept,
      [],
      40,
    );
    expect(other).toMatchObject({ answered: 1, schemaMisses: 1, stock: 1, over: 1, peopleInvented: 1, place: { given: 1, quoted: 0, asGemini: 0 }, namesPlace: { n: 0, of: 1 }, unsupported: { words: 2, blurbs: 1 } });
    expect(other.peopleJaccard).toBeCloseTo(1 / 3);
    // The venue as listed named counts, whatever place the model gave.
    const listed = scoreBlurb([rec({ blurb: "A new play at Everyman Theatre.", people: [], place: null }, { stage: "blurb", user })], kept);
    expect(listed.namesPlace).toEqual({ n: 1, of: 1 });
  });

  it("finds a blurb's capitalised words its sources lack, a sentence's first word aside", () => {
    expect(unsupportedWords("Bluegrass from Asheville. Tonight Ottobar hosts Billy Strings.", "Fireside Collective, bluegrass from Asheville, at the ottobar")).toEqual(["Billy", "Strings"]);
  });

  it("scores a trailer by the video the code keeps from each answer, and by the confident matches", () => {
    const videos: Video[] = [
      { n: 1, url: "u1", title: "DECEIVED | Katie Kleiger", channel: null, views: 546, age: null },
      { n: 2, url: "u2", title: "Meet Playwright Katie Kleiger | DIFFERENT WORDS FOR HAPPINESS", channel: "Everyman Theatre", views: 78, age: "10d ago" },
    ];
    const { user } = trailerPrompt("Different Words for Happiness", ["Katie Kleiger"], videos);
    const read = readTrailerCall(user);
    expect(read).toMatchObject({ title: "Different Words for Happiness", people: ["Katie Kleiger"] });
    expect(read.videos.map((v) => [v.n, v.title, v.channel, v.views, v.age])).toEqual([
      [1, "DECEIVED | Katie Kleiger", null, 546, null],
      [2, "Meet Playwright Katie Kleiger | DIFFERENT WORDS FOR HAPPINESS", "Everyman Theatre", 78, "10d ago"],
    ]);
    const happening = { matches: [{ n: 2, about: "happening", person: null, inVideo: null, confident: true }, { n: 1, about: "person", person: "Katie Kleiger", inVideo: "Katie Kleiger", confident: true }] };
    const person = { matches: [{ n: 1, about: "person", person: "Katie Kleiger", inVideo: "Katie Kleiger", confident: true }] };
    const kept = keptOf({ ["a".repeat(64)]: happening });
    const r = (answer: unknown) => rec(answer, { stage: "trailer", user });
    expect(scoreTrailer([r(happening)], kept)).toMatchObject({ pick: { same: 1, of: 1, bothSome: 1, sameSome: 1 }, confident: { given: 2, asGemini: 2, gemini: 2 } });
    expect(scoreTrailer([r(person), r({ matches: [] }), r({ matches: [{ n: 7, about: "person", confident: true }] })], kept)).toMatchObject({
      schemaMisses: 1,
      pick: { same: 0, of: 2, bothSome: 1, sameSome: 0, onlyThis: 0, onlyGemini: 1 },
      confident: { given: 1, asGemini: 1, gemini: 4 },
    });
    const spot = { stage: "trailer" as const, title: /^Different Words/, label: "own video", passes: (a: unknown) => (a as { about?: string }).about === "happening" };
    expect(scoreTrailer([r({ matches: [] }), r(happening)], kept, [spot]).spots).toEqual([{ label: "own video", passed: true }]);
    expect(scoreTrailer([r(person)], kept, [spot]).spots).toEqual([{ label: "own video", passed: false }]);
    expect(scoreTrailer([], kept, [spot]).spots).toEqual([{ label: "own video", passed: null }]);
  });

  it("prices a stage's tokens, thinking as output, and prints a column per model", () => {
    const answer = verdicts();
    const kept = keptOf({ ["a".repeat(64)]: answer });
    const luna = scoreCheck([rec(answer, { usage: { promptTokens: 2_000_000, outputTokens: 500_000, thinkingTokens: 500_000 } })], kept);
    expect(cost(luna, PRICES["openai/gpt-6-luna"])).toBeCloseTo(0.2 + 0.5);
    expect(cost(luna, undefined)).toBeNull();
    expect(cost(scoreCheck([rec(answer, { usage: null })], kept), PRICES["openai/gpt-6-luna"])).toBeNull();
    const table = stageTable("check", [{ model: "openai/gpt-6-luna", score: luna }, { model: "gemini-2.5-flash", score: scoreCheck([rec(answer)], kept) }]);
    expect(table.split("\n")[0]).toBe("| check | openai/gpt-6-luna | gemini-2.5-flash |");
    expect(table).toContain("| place as Gemini (stricter / laxer) | 100% (1/1) (0/0) | 100% (1/1) (0/0) |");
    expect(table).toContain("| cost | $0.700 | $0.001 |");
  });

  it("reads the bake's files (plan ae7e658): a kept call's stage, a bake file's model, and the two as one record", () => {
    const blurb = { kind: "ask", user: "Happening: X\n", schema: { properties: { blurb: {}, people: {}, place: {} } } };
    const trailer = { kind: "ask", user: "Happening: X\nIts people: Y\n\nVideos:\n1. a (channel: -; views unknown; age unknown)", schema: { properties: { matches: {} } } };
    expect(stageOf(blurb)).toBe("blurb");
    expect(stageOf(trailer)).toBe("trailer");
    expect(stageOf({ kind: "check", schema: { properties: {} } })).toBe("check");
    // The stage the call file names (plan 0ff3058) wins over what its schema suggests.
    expect(stageOf({ kind: "ask", stage: "trailer", user: "Happening: X", schema: { properties: { blurb: {} } } })).toBe("trailer");
    expect(stageOf({ kind: "ask", stage: "ask", user: "Happening: X", schema: { properties: { blurb: {} } } })).toBe("blurb");
    // The dedup's matches, an image's choice, a grounded description: not the bake-off's.
    expect(stageOf({ kind: "ask", user: "Listings:\n1. a", schema: { properties: { matches: {} } } })).toBeNull();
    expect(stageOf({ kind: "ask", user: "Happening: X", schema: { properties: { choice: {} } } })).toBeNull();
    expect(stageOf({ kind: "describe", user: "Happening: X" })).toBeNull();

    const hash = "f".repeat(64);
    expect(bakeFileName(`${hash}.bake.openai-compatible.anthropic~claude-haiku-5.5.json`)).toEqual({ hash, provider: "openai-compatible", model: "anthropic/claude-haiku-5.5" });
    // The model as the file names it (the name is lower-cased); the name's when it names none.
    expect(bakeModel({ model: "qwen/qwen3.8-flash" }, { model: "Qwen/Qwen3.8-Flash" })).toBe("Qwen/Qwen3.8-Flash");
    expect(bakeModel({ model: "qwen/qwen3.8-flash" }, {})).toBe("qwen/qwen3.8-flash");
    expect(bakeFileName(`${hash}.call.json`)).toBeNull();
    expect(bakeFileName(`${hash}.json`)).toBeNull();

    const call = { kind: "check", system: "s", user: checkUser(), images: [{ mimeType: "image/jpeg", sha256: "a" }, { mimeType: "image/jpeg", sha256: "b" }] };
    expect(bakeRecord(hash, "check", call, { json: { place: 1 }, usage: { promptTokens: 10, outputTokens: 2 }, latencyMs: 300, schemaMiss: true })).toEqual({
      stage: "check",
      hash,
      card: null,
      system: "s",
      user: checkUser(),
      images: 2,
      answer: { place: 1 },
      usage: { promptTokens: 10, outputTokens: 2, thinkingTokens: null },
      ms: 300,
      schemaRetries: 1,
      error: null,
    });
    expect(bakeRecord(hash, "check", call, { json: { place: 1 }, error: "429 too many requests", schemaRetries: 2 })).toMatchObject({ answer: null, error: "429 too many requests", schemaRetries: 2, usage: null, ms: null });
    expect(bakeRecord(hash, "blurb", { kind: "ask" }, { value: { blurb: "b" } })).toMatchObject({ user: "", images: 0, answer: { blurb: "b" } });
    expect(bakeRecord(hash, "check", { kind: "check", pictures: [{ mimeType: "image/jpeg", sha256: "a" }] }, {}).images).toBe(1);
    // Plan 0ff3058's names: the happening, `answer` and `ms`.
    expect(bakeRecord(hash, "blurb", { kind: "ask", happening: "2026-10-30-emo-nite" }, { answer: { blurb: "a" }, json: { blurb: "j" }, ms: 40, latencyMs: 50 })).toMatchObject({ card: "2026-10-30-emo-nite", answer: { blurb: "a" }, ms: 40 });
    expect(bakeRecord(hash, "blurb", { kind: "ask", stage: "blurb", card: "2026-10-30-bike-party", happening: "x" }, {}).card).toBe("2026-10-30-bike-party");
  });
});
