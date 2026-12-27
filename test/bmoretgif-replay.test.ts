import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { cardBudget } from "../src/bmoretgif/card.ts";
import { applyCardEdit, cardFields, editAfter, type CardMaterial, editedIssue, materialHash, rewriteIssue } from "../src/bmoretgif/edits.ts";
import { BmoretgifFiles } from "../src/bmoretgif/files.ts";
import type { Issue, IssueExcluded, IssueHappening } from "../src/bmoretgif/issue.ts";
import type { BmoretgifEdit } from "../src/store/index.ts";

const card = (id: string, registryId: number | null, extra: Partial<IssueHappening> = {}): IssueHappening => ({
  id,
  registryId,
  title: id.slice(11),
  start: `${id.slice(0, 10)}T19:00`,
  dayLabel: "Fri 7p",
  venue: "Hall",
  mapUrl: null,
  primaryUrl: `https://${id.slice(11)}.test/e`,
  row1: [{ label: `${id.slice(11)}.test`, url: `https://${id.slice(11)}.test/e`, kind: "primary" }],
  secondary: [{ source: "beat", url: `https://beat.test/${id}` }],
  image: { path: `/pics/${id}.jpg`, width: 1000, height: 750, from: "primary", source: "primary" },
  blurb: "A good evening.",
  sources: ["beat"],
  icons: [{ source: "beat", questionable: false }],
  section: "one-weekend",
  ...extra,
});

const leftOut = (id: string, reason: IssueExcluded["reason"], registryId: number | null = null): IssueExcluded => ({
  id,
  registryId,
  title: id.slice(11),
  reason,
  why: "why",
  start: `${id.slice(0, 10)}T10:00`,
  sources: ["beat"],
});

const ISSUE: Issue = {
  weekend: { fri: "2026-10-23", sat: "2026-10-24", sun: "2026-10-25" },
  assembledAt: "2026-10-23T08:30:00.000Z",
  sources: [],
  happenings: [card("2026-10-23-concert", 11), card("2026-10-24-play", 12), card("2026-10-24-play-again", 13, { sources: ["fishbowl"], secondary: [{ source: "fishbowl", url: "https://fishbowl.test/p" }], icons: [{ source: "fishbowl", questionable: true }] })],
  excluded: [leftOut("2026-10-23-trivia", "standing", 21), leftOut("2026-10-24-mystery", "no-start-time")],
};

let next = 1;
const edit = (kind: BmoretgifEdit["kind"], card_key: string, happening_id: number | null, extra: Partial<BmoretgifEdit> = {}): BmoretgifEdit => ({
  id: next++,
  happening_id,
  friday: "2026-10-23",
  card_key,
  kind,
  control: null,
  prompt: null,
  material_hash: null,
  before: {},
  after: {},
  at: "2026-10-23T09:00:00.000Z",
  superseded_by: null,
  retired_at: null,
  ...extra,
});

const everywhere = () => true;

describe("the owner's edits, replayed on the collated issue (plans 9e332f5, 81890c9)", () => {
  it("leaves the collated issue as it was, and finds a card by its registry row before its key", () => {
    const before = structuredClone(ISSUE);
    // The concert's key changed since the edit (a new start time): its row still finds it.
    const { issue, applied, unmatched } = editedIssue(ISSUE, [edit("exclude", "2026-10-22-concert", 11), edit("exclude", "2026-10-24-play", null), edit("exclude", "2026-10-30-gone", 99)], {}, everywhere);
    expect(ISSUE).toEqual(before);
    expect(issue.happenings.map((h) => h.id)).toEqual(["2026-10-24-play-again"]);
    expect([applied, unmatched]).toEqual([2, 1]);
  });

  it("matches by key alone when the card has no registry row, as a degraded run's", () => {
    const degraded = { ...ISSUE, happenings: ISSUE.happenings.map((h) => ({ ...h, registryId: null })) };
    expect(editedIssue(degraded, [edit("exclude", "2026-10-23-concert", 11)], {}, everywhere).issue.happenings.map((h) => h.id)).toEqual(["2026-10-24-play", "2026-10-24-play-again"]);
    expect(editedIssue(degraded, [edit("exclude", "2026-10-22-concert", 11)], {}, everywhere).unmatched).toBe(1);
  });

  it("moves an excluded card among the left out, said to be the owner's", () => {
    const { issue } = editedIssue(ISSUE, [edit("exclude", "2026-10-23-concert", 11)], {}, everywhere);
    expect(issue.excluded!.at(-1)).toEqual({
      id: "2026-10-23-concert",
      registryId: 11,
      title: "concert",
      reason: "operator",
      why: "you left it out",
      start: "2026-10-23T19:00",
      sources: ["beat"],
      url: "https://concert.test/e",
      edited: { kinds: ["exclude"], ids: [expect.any(Number)] },
    });
  });

  it("marks an include for the next assembly, and lists one that cannot be printed as a conflict", () => {
    const { issue, applied, conflicts } = editedIssue(ISSUE, [edit("include", "2026-10-23-trivia", 21), edit("include", "2026-10-24-mystery", null)], {}, everywhere);
    const [trivia, mystery] = issue.excluded!;
    expect(trivia!.edited).toMatchObject({ kinds: ["include"], pending: "included by you over: why; its card is built at the next assembly" });
    expect(mystery!.edited!.conflicts).toEqual([{ id: expect.any(Number), kind: "include", why: "it cannot be printed: why" }]);
    expect([applied, conflicts]).toEqual([1, 1]);
    // Unplaced with a name the map did not find is included; with no place at all it cannot be printed.
    const named = { ...leftOut("2026-10-24-loft", "unplaced"), place: { name: "The Loft", address: null, mapsUrl: null } };
    const nowhere = leftOut("2026-10-24-nowhere", "unplaced");
    const places = editedIssue({ ...ISSUE, excluded: [named, nowhere] }, [edit("include", "2026-10-24-loft", null), edit("include", "2026-10-24-nowhere", null)], {}, everywhere);
    expect(places.issue.excluded!.map((x) => [x.edited?.pending !== undefined, x.edited?.conflicts?.length ?? 0])).toEqual([
      [true, 0],
      [false, 1],
    ]);
    // Once built, the include marks its card.
    expect(editedIssue(ISSUE, [edit("include", "2026-10-23-concert", 11)], {}, everywhere).issue.happenings[0]!.edited!.kinds).toEqual(["include"]);
  });

  it("moves a card to another section, a run ending this weekend when it has no last day", () => {
    const { issue, conflicts } = editedIssue(ISSUE, [edit("section", "2026-10-23-concert", 11, { control: { section: "multi-weekend" } }), edit("section", "2026-10-24-play", 12, { control: { section: "elsewhere" } })], {}, everywhere);
    expect(issue.happenings[0]).toMatchObject({ section: "multi-weekend", through: "2026-10-25" });
    expect(issue.happenings[1]!.section).toBe("one-weekend");
    expect(conflicts).toBe(1);
  });

  it("merges a duplicate into the card it repeats, its curators beside the other's", () => {
    const { issue } = editedIssue(ISSUE, [edit("duplicate", "2026-10-24-play-again", 13, { control: { duplicateOf: 12 } })], {}, everywhere);
    expect(issue.happenings.map((h) => h.id)).toEqual(["2026-10-23-concert", "2026-10-24-play"]);
    expect(issue.happenings[1]).toMatchObject({
      sources: ["beat", "fishbowl"],
      secondary: [
        { source: "beat", url: "https://beat.test/2026-10-24-play" },
        { source: "fishbowl", url: "https://fishbowl.test/p" },
      ],
      icons: [
        { source: "beat", questionable: false },
        { source: "fishbowl", questionable: true },
      ],
      edited: { kinds: ["duplicate"] },
    });
    const missing = editedIssue(ISSUE, [edit("duplicate", "2026-10-24-play-again", 13, { control: { duplicateOf: 77 } })], {}, everywhere);
    expect(missing.issue.happenings).toHaveLength(3);
    expect(missing.conflicts).toBe(1);
  });

  it("takes another picture and its fitted description, unless the picture is gone or the page cannot hold it", () => {
    const tall = { path: "/pics/tall.jpg", width: 600, height: 1200, from: "secondary" as const, source: "beat" };
    const room = cardBudget(tall).descriptionChars;
    const fits = "x".repeat(room);
    const { issue } = editedIssue(ISSUE, [edit("image", "2026-10-23-concert", 11, { after: { ...cardFields(ISSUE.happenings[0]!), image: tall, blurb: fits } })], {}, everywhere);
    expect(issue.happenings[0]).toMatchObject({ image: tall, blurb: fits, edited: { kinds: ["image"] } });
    const gone = editedIssue(ISSUE, [edit("image", "2026-10-23-concert", 11, { after: { image: tall, blurb: fits } })], {}, (path) => path !== tall.path);
    expect(gone.issue.happenings[0]!.image).toEqual(ISSUE.happenings[0]!.image);
    expect(gone.issue.happenings[0]!.edited!.conflicts![0]!.why).toBe("the picture it chose is gone");
    const long = editedIssue(ISSUE, [edit("image", "2026-10-23-concert", 11, { after: { image: tall, blurb: `${fits}x` } })], {}, everywhere);
    expect(long.issue.happenings[0]!.edited!.conflicts![0]!.why).toBe(`its description is ${room + 1} characters, and the page holds ${room}`);
  });

  it("replays a prompt edit's fields, and says when the card's material has changed since", () => {
    const material: CardMaterial = { title: "concert", texts: ["A concert."], where: "", links: ["https://concert.test/e", "https://tickets.test/c"], candidates: [] };
    const hash = materialHash(material);
    const links = [{ label: "tickets.test", url: "https://tickets.test/c", kind: "tickets" as const }];
    const prompt = edit("prompt", "2026-10-23-concert", 11, { prompt: "shorter", material_hash: hash, after: { blurb: "Short.", image: null, links, primary: "https://tickets.test/c" } });
    const same = editedIssue(ISSUE, [prompt], { "2026-10-23-concert": hash }, everywhere);
    expect(same.issue.happenings[0]).toMatchObject({ blurb: "Short.", image: null, row1: links, primaryUrl: "https://tickets.test/c", edited: { kinds: ["prompt"] } });
    expect(same.issue.happenings[0]!.edited!.sourceChanged).toBeUndefined();
    const changed = editedIssue(ISSUE, [prompt], { "2026-10-23-concert": materialHash({ ...material, texts: ["A concert, moved."] }) }, everywhere);
    expect(changed.issue.happenings[0]).toMatchObject({ blurb: "Short.", edited: { sourceChanged: true } });
    expect(changed.sourceChanged).toBe(1);
  });

  it("hashes the material's words, links and pictures, not where the pictures are kept or the links' order", () => {
    const material: CardMaterial = { title: "t", texts: ["a"], where: "w", links: ["https://a.test/", "https://b.test/"], candidates: [{ path: "/x/1.jpg", width: 10, height: 10, from: "primary", source: "primary" }] };
    expect(materialHash({ ...material, links: [...material.links].reverse(), candidates: [{ ...material.candidates[0]!, path: "/y/1.jpg" }] })).toBe(materialHash(material));
    for (const other of [{ texts: ["b"] }, { where: "v" }, { links: ["https://a.test/"] }, { candidates: [] }, { title: "u" }]) expect(materialHash({ ...material, ...other })).not.toBe(materialHash(material));
  });

  it("makes a new image edit from one of the card's own candidates only, its description cut to whole sentences", () => {
    const tall = { path: "/cands/tall.jpg", width: 600, height: 1200, from: "secondary" as const, source: "beat" };
    const room = cardBudget(tall).descriptionChars;
    const sentence = "A sentence of twenty-nine ch. ";
    const long = sentence.repeat(Math.ceil(room / sentence.length) + 1).trim();
    const issue = structuredClone({ ...ISSUE, happenings: [card("2026-10-23-concert", 11, { blurb: long, candidates: [tall] })] });
    const made = applyCardEdit(issue, { key: "2026-10-23-concert", kind: "image", control: { candidate: tall.path } }, everywhere);
    expect(made.conflict).toBeUndefined();
    expect(made.before!.blurb).toBe(long);
    expect(made.after).toMatchObject({ image: tall, excluded: false });
    expect(made.after!.blurb.length).toBeLessThanOrEqual(room);
    expect(long.startsWith(made.after!.blurb)).toBe(true);
    expect(made.after!.blurb.endsWith(".")).toBe(true);
    // A path the card was not given is refused, whatever the body says.
    const other = applyCardEdit(structuredClone(ISSUE), { key: "2026-10-23-concert", kind: "image", control: { candidate: "/etc/passwd" } }, everywhere);
    expect(other.conflict).toBe("that picture is not one of its candidates");
    expect(other.issue.happenings[0]!.image).toEqual(ISSUE.happenings[0]!.image);
    // An unknown key is the route's 404.
    expect(applyCardEdit(structuredClone(ISSUE), { key: "2026-10-23-nothing", kind: "exclude" }, everywhere).unmatched).toBe(true);
  });

  it("rewrites a Friday's issue from its collated issue, so a retired edit is the collated card again", () => {
    const dir = mkdtempSync(join(tmpdir(), "bmoretgif-replay-"));
    try {
      const files = new BmoretgifFiles(dir);
      expect(rewriteIssue(files, ISSUE.weekend.fri, [])).toBeNull();
      files.writeCollated(ISSUE.weekend.fri, ISSUE);
      rewriteIssue(files, ISSUE.weekend.fri, [edit("exclude", "2026-10-23-concert", 11)]);
      expect(files.readIssue(ISSUE.weekend.fri)!.happenings).toHaveLength(2);
      rewriteIssue(files, ISSUE.weekend.fri, []);
      expect(files.readIssue(ISSUE.weekend.fri)).toEqual(ISSUE);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("makes a control edit's after for the route, refusing a control that is not one, and replays it as made", () => {
    const tall = { path: "/cands/tall.jpg", width: 600, height: 1200, from: "secondary" as const, source: "beat" };
    const concert = card("2026-10-23-concert", 11, { candidates: [tall] });
    expect(editAfter(concert, "exclude", null)).toEqual({ excluded: true });
    expect(editAfter(ISSUE.excluded![0]!, "include", null)).toEqual({ excluded: false });
    expect(editAfter(concert, "section", { section: "sold-out" })).toEqual({ section: "sold-out" });
    expect(editAfter(concert, "duplicate", { duplicateOf: 12 })).toEqual({});
    expect(editAfter(concert, "image", { candidate: tall.path })).toEqual({ image: tall, blurb: "A good evening." });
    expect(() => editAfter(concert, "section", { section: "nowhere" })).toThrow(/"section" must be one of/);
    expect(() => editAfter(concert, "duplicate", { duplicateOf: "12" })).toThrow(/"duplicateOf"/);
    expect(() => editAfter(concert, "image", { candidate: "/pics/2026-10-23-concert.jpg" })).toThrow(/"candidate"/);
    expect(() => editAfter(ISSUE.excluded![0]!, "image", { candidate: tall.path })).toThrow(/"candidate"/);
    expect(() => editAfter(concert, "prompt", null)).toThrow(/applyCardPrompt/);
    // Stored and replayed, it is the card the control made.
    const issue = { ...ISSUE, happenings: [concert] };
    const stored = edit("image", concert.id, 11, { control: { candidate: tall.path }, after: editAfter(concert, "image", { candidate: tall.path }) });
    expect(editedIssue(issue, [stored], {}, everywhere).issue.happenings[0]!.image).toEqual(tall);
  });
});
