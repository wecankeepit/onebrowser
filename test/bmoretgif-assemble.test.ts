/**
 * The runner's assembly, wired, M40 (23 October 2026): each source captured
 * for the weekend through worker two's captureTgifSource (stood in for here),
 * the locator's memory the store's, and the hop chooser on the front page's
 * key, resolved only when a hop is asked for.
 */
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { SecretResolver } from "../src/secrets/index.ts";
import { ASSEMBLY_PATIENCE_MS, BMORETGIF_CADENCE, CAPTURE_PICTURES, captureHash, capturingAssemble, IMAGE_MODEL, readForAssembly, waitForSlot, type CapturingDeps, CHECK_MODEL, CHECK_THINKING_BUDGET } from "../src/bmoretgif/assemble.ts";
import { BmoretgifFiles } from "../src/bmoretgif/files.ts";
import type { captureTgifSource, HopChooser } from "../src/bmoretgif/capture.ts";
import type { extractListings, ListingsFile } from "../src/bmoretgif/listings.ts";
import type { Ask, collate, CollateDeps } from "../src/bmoretgif/collate.ts";
import type { callGemini } from "../src/front-page/model.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const WEEKEND = { fri: "2026-10-23", sat: "2026-10-24", sun: "2026-10-25" };
const SOURCES: Record<string, unknown>[] = [
  { id: "bmoreart", label: "BmoreArt", profile: "anon", url: "https://bmoreart.com/events", kind: "page" },
  { id: "banner", label: "The Banner", profile: "nytimes", url: "https://www.thebanner.com/culture/things-to-do", kind: "article-list" },
  { id: "odette", label: "Odette Ramos", profile: "anon", url: "https://odetteramos.com/", kind: "newsletter" },
];

function harness(
  over: {
    frontPageKey?: string | null;
    capture?: typeof captureTgifSource;
    extract?: typeof extractListings;
    collate?: typeof collate;
    newsletters?: CapturingDeps["newsletters"];
    callImage?: CapturingDeps["callImage"];
    callGrounded?: CapturingDeps["callGrounded"];
    sources?: Record<string, unknown>[];
    models?: Record<string, unknown>;
    kept?: (source: string) => (ListingsFile & { captureHash?: string }) | null;
  } = {},
) {
  const config = parseConfig(
    configYaml((doc: any) => (doc.bmoretgif = { model: "gemini-2.5-pro", timezone: "America/New_York", sources: over.sources ?? SOURCES, ...(over.models ? { models: over.models } : {}) })),
  );
  // Only the key's reference matters here; the rest of a front page block is beside the point.
  config.front_page = over.frontPageKey === null ? null : ({ api_key: over.frontPageKey ?? "env:GEMINI_API_KEY" } as never);
  const store = new Store(":memory:");
  const registry = new Registry({ config, store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  const resolved: string[] = [];
  const choosers: { apiKey: string; model: string }[] = [];
  const nav = store.bmoretgifNav();
  const seen: { source: string; timeZone: string; weekend: string; navIsStore: boolean }[] = [];
  const written: { friday: string; source: string; listings: number }[] = [];
  const keptHashes: { source: string; hash: string }[] = [];
  const extracted: { source: string; apiKey: string; model: string; picturesUnder?: boolean; listsOwn?: boolean }[] = [];
  const collated: { inputs: { source: string; state: string; listings: number | null }[]; ask: Ask; check: CollateDeps["check"]; write: CollateDeps["write"]; reencodeIs: unknown }[] = [];
  const calls: Parameters<typeof callGemini>[0][] = [];
  let closed = 0;
  const reencode = async () => null;
  const assemble = capturingAssemble({
    registry,
    // No listings kept from an earlier make: every capture is extracted.
    files: { writeListings: (friday: string, file: ListingsFile & { captureHash?: string }) => (keptHashes.push({ source: file.source, hash: file.captureHash ?? "" }), written.push({ friday, source: file.source, listings: file.listings.length })), readListings: (_friday: string, source: string) => over.kept?.(source) ?? null } as unknown as BmoretgifFiles,
    nav,
    config: () => config,
    secrets: {
      resolve: async (ref: string) => {
        resolved.push(ref);
        if (ref === "env:MISSING") return new SecretResolver({ envFile: "/nonexistent/.env" }).resolve("env:MISSING");
        return "fixture-key";
      },
    },
    chooser: (options) => {
      choosers.push(options);
      return async () => 3;
    },
    extract:
      over.extract ??
      (async (capture, _weekend, deps) => {
        extracted.push({ source: capture.source, apiKey: deps.apiKey, model: deps.model, ...(deps.picturesUnder ? { picturesUnder: true } : {}), ...(deps.listsOwn ? { listsOwn: true } : {}) });
        return { source: capture.source, kind: capture.kind, extractedAt: "x", model: deps.model, usage: null, listings: [{}, {}] as never, dropped: {} as never };
      }),
    collate:
      over.collate ??
      (async (collateDeps, _weekend, inputs) => {
        collated.push({
          inputs: inputs.map((i) => ({ source: i.source.id, state: i.state, listings: i.listings ? i.listings.listings.length : null })),
          ask: collateDeps.ask,
          check: collateDeps.check,
          write: collateDeps.write,
          reencodeIs: collateDeps.reencode,
        });
        return { issue: {} as never, counts: { listings: 4, happenings: 3, primaries: 2, images: 2, blurbsMissing: 0, matchFailed: false } };
      }),
    call: async (call) => {
      calls.push(call);
      return { json: { answer: true }, usage: { promptTokens: 120, outputTokens: 30, thinkingTokens: 400 }, latencyMs: 1 };
    },
    reencoder: () => ({ reencode, close: async () => void (closed += 1) }),
    ...(over.newsletters ? { newsletters: over.newsletters } : {}),
    ...(over.callImage ? { callImage: over.callImage } : {}),
    ...(over.callGrounded ? { callGrounded: over.callGrounded } : {}),
    capture:
      over.capture ??
      (async (deps, source, weekend) => {
        seen.push({ source: source.id, timeZone: deps.timeZone, weekend: weekend.fri, navIsStore: deps.nav === nav });
        if (source.id === "banner") return { state: "walled", reason: "a sign-in wall on thebanner.com", capture: null, woke: false };
        if (source.id === "odette") return { state: "skipped", reason: "the Google bridge is not configured yet", capture: null, woke: false };
        return { state: "ok", reason: null, capture: null, woke: false };
      }),
  });
  return { assemble, store, registry, resolved, choosers, seen, config, written, keptHashes, extracted, collated, calls, closed: () => closed, reencode };
}

describe("an assembly", () => {
  it("captures every source in order, for the weekend, in the block's time zone, with the store's memory", async () => {
    const h = harness();
    const result = await h.assemble(WEEKEND);
    expect(h.seen).toEqual([
      { source: "bmoreart", timeZone: "America/New_York", weekend: "2026-10-23", navIsStore: true },
      { source: "banner", timeZone: "America/New_York", weekend: "2026-10-23", navIsStore: true },
      { source: "odette", timeZone: "America/New_York", weekend: "2026-10-23", navIsStore: true },
    ]);
    expect(result.counts).toMatchObject({ sources: 3, read: 1, walled: 1, failed: 0, skipped: 1, extracted: 0, listed: 0 });
  });

  it("says each source it did not read, and never stops at one", async () => {
    const h = harness({
      capture: async (_deps, source) => {
        if (source.id === "bmoreart") throw new Error("the page threw");
        return { state: "ok", reason: null, capture: null, woke: false };
      },
    });
    const result = await h.assemble(WEEKEND);
    expect(result.counts).toMatchObject({ sources: 3, read: 2, walled: 0, failed: 1, skipped: 0, extracted: 0, listed: 0 });
    const lines = h.store.recentEvents(20).filter((e) => e.type === "bmoretgif.source").map((e) => e.msg);
    expect(lines).toEqual(["2026-10-23 bmoreart: failed: the page threw"]);
  });

  it("refuses without a block", async () => {
    const h = harness();
    h.config.bmoretgif = null;
    await expect(h.assemble(WEEKEND)).rejects.toThrow(/no bmoretgif block/);
  });
});

describe("the listings, after each source read", () => {
  const read = (kinds: Record<string, "page" | "gcal">): typeof captureTgifSource => async (_deps, source) => ({
    state: "ok",
    reason: null,
    capture: { source: source.id, kind: kinds[source.id] ?? "page", finalUrl: `https://${source.id}.test/`, text: "", links: [], images: [] } as never,
    woke: false,
  });

  it("are extracted with the block's model and written beside the capture, for collation", async () => {
    const h = harness({ frontPageKey: "env:FRONT_PAGE_GEMINI", capture: read({}) });
    const result = await h.assemble(WEEKEND);
    expect(h.extracted).toEqual(SOURCES.map((s) => ({ source: s.id, apiKey: "fixture-key", model: "gemini-2.5-pro" })));
    expect(h.written).toEqual(SOURCES.map((s) => ({ friday: "2026-10-23", source: s.id, listings: 2 })));
    expect(result.counts).toMatchObject({ read: 3, extracted: 3, listed: 6 });
    expect(h.resolved).toEqual(["env:FRONT_PAGE_GEMINI"]);
  });

  it("give collation the card descriptions' writer only when the block names its stage (card 9)", async () => {
    const unnamed = harness({ capture: read({}) });
    await unnamed.assemble(WEEKEND);
    expect(unnamed.collated[0]!.write).toBeUndefined();
    const named = harness({ capture: read({}), models: { describe: { provider: "gemini", model: "gemini-3.5-flash" } } });
    await named.assemble(WEEKEND);
    expect(typeof named.collated[0]!.write).toBe("function");
  });

  it("tell the extraction a source whose pictures sit under their listings (pictures: under, run 38's SoBo Post)", async () => {
    const h = harness({ capture: read({}), sources: SOURCES.map((s) => (s["id"] === "bmoreart" ? { ...s, pictures: "under" } : s)) });
    await h.assemble(WEEKEND);
    expect(h.extracted.map((e) => [e.source, e.picturesUnder ?? false])).toEqual([["bmoreart", true], ["banner", false], ["odette", false]]);
    // Only "under" is a setting.
    expect(() => harness({ sources: SOURCES.map((s) => ({ ...s, pictures: "above" })) })).toThrow();
  });

  it("re-make a source's kept listings when its pictures setting changes, the page unchanged, and reuse them when not", async () => {
    // A first make keeps each source's listings beside its capture's hash.
    const first = harness({ capture: read({}) });
    await first.assemble(WEEKEND);
    const hashOf = Object.fromEntries(first.keptHashes.map((k) => [k.source, k.hash]));
    const kept = (source: string) => ({ source, kind: "page" as const, extractedAt: "x", model: "m", usage: null, listings: [], dropped: {} as never, answer: { json: { listings: [] }, capturedAt: "x" }, captureHash: hashOf[source] });
    // The same pages again: nothing extracted.
    const again = harness({ capture: read({}), kept });
    await again.assemble(WEEKEND);
    expect(again.extracted).toEqual([]);
    // Each judged again and written back under its own hash.
    expect(again.keptHashes).toEqual(first.keptHashes);
    // The same pages, bmoreart now pictures: under: it alone is extracted again, its key saying so.
    const under = harness({ capture: read({}), kept, sources: SOURCES.map((s) => (s["id"] === "bmoreart" ? { ...s, pictures: "under" } : s)) });
    await under.assemble(WEEKEND);
    expect(under.extracted.map((e) => e.source)).toEqual(["bmoreart"]);
    expect(under.keptHashes).toEqual([{ source: "bmoreart", hash: `${hashOf["bmoreart"]}:pictures-under` }, ...first.keptHashes.filter((k) => k.source !== "bmoreart")]);
    // render: late is part of the key too (the manager's ruling on run 46): set, its listings are made again.
    const late = harness({ capture: read({}), kept, sources: SOURCES.map((s) => (s["id"] === "banner" ? { ...s, render: "late" } : s)) });
    await late.assemble(WEEKEND);
    expect(late.extracted.map((e) => e.source)).toEqual(["banner"]);
    expect(late.keptHashes.find((k) => k.source === "banner")).toEqual({ source: "banner", hash: `${hashOf["banner"]}:render-late` });
  });

  it("hash a capture without how each of its reads went, which changes when the page does not (the manager's ruling on run 46)", () => {
    const page = { source: "x", kind: "page", url: "https://x.test/", finalUrl: "https://x.test/", capturedAt: "a", text: "t", links: [], images: [], signature: { links: 0, images: 0, dated: 0 } };
    const tried = { ...page, capturedAt: "b", tries: [{ url: "https://x.test/", ok: false, state: "failed", reason: "net::ERR_ABORTED" }] };
    expect(captureHash(tried as never)).toBe(captureHash(page as never));
    expect(captureHash({ ...page, text: "u" } as never)).not.toBe(captureHash(page as never));
  });

  it("tell the extraction, and a kept answer's judging, a source that lists only its own happenings (run 53's Baltimore Heritage)", async () => {
    const own = SOURCES.map((s) => (s["id"] === "bmoreart" ? { ...s, lists: "own" } : s));
    const h = harness({ capture: read({}), sources: own });
    await h.assemble(WEEKEND);
    expect(h.extracted.map((e) => [e.source, e.listsOwn ?? false])).toEqual([["bmoreart", true], ["banner", false], ["odette", false]]);
    // Kept, its answer judged again by the same rule: its own site's titled link is its own page.
    const page = { kind: "page", finalUrl: "https://bmoreart.test/events/", capturedAt: "2026-10-22T20:00:00.000Z", text: "⟦1⟧ Opening night Friday October 23", links: [{ n: 1, url: "https://bmoreart.test/event/opening-night/", text: "Opening night tour" }], images: [] };
    const answer = { json: { listings: [{ title: "Opening night tour", startDate: "2026-10-23", links: [], images: [], sourceText: "Opening night Friday October 23" }] }, capturedAt: page.capturedAt };
    const primaries: string[][] = [];
    const again = harness({
      sources: own,
      capture: async (_deps, source) => (source.id === "bmoreart" ? { state: "ok", reason: null, capture: { source: source.id, ...page } as never, woke: false } : { state: "walled", reason: "fixture", capture: null, woke: false }),
      kept: (source) => (source === "bmoreart" ? { source, kind: "page", extractedAt: "x", model: "m", usage: null, listings: [], dropped: {} as never, answer, captureHash: captureHash({ source: "bmoreart", ...page } as never) } : null),
      collate: async (_deps, _weekend, inputs) => (primaries.push(...inputs.flatMap((i) => (i.listings?.listings ?? []).map((l) => l.primaryUrls.map((p) => p.url)))), { issue: {} as never, counts: { listings: 0, happenings: 0, primaries: 0, images: 0, blurbsMissing: 0, matchFailed: false } }),
    });
    await again.assemble(WEEKEND);
    expect(again.extracted).toEqual([]);
    expect(primaries).toEqual([["https://bmoreart.test/event/opening-night/"]]);
  });

  it("judge a pictures: under source's kept answer again with its pictures under (the manager's ruling on run 44)", async () => {
    const page = { kind: "page", finalUrl: "https://bmoreart.test/", capturedAt: "2026-10-22T20:00:00.000Z", text: "Opening night Friday October 23\n⟦img 1⟧", links: [], images: [{ n: 1, src: "https://bmoreart.test/a.jpg", alt: "", width: 600, height: 400 }] };
    const answer = { json: { listings: [{ title: "Opening night", startDate: "2026-10-23", links: [], images: [], sourceText: "Opening night Friday October 23" }] }, capturedAt: page.capturedAt };
    const hash = `${captureHash({ source: "bmoreart", ...page } as never)}:pictures-under`;
    const pictures: number[][] = [];
    const h = harness({
      sources: SOURCES.map((s) => (s["id"] === "bmoreart" ? { ...s, pictures: "under" } : s)),
      capture: async (_deps, source) => (source.id === "bmoreart" ? { state: "ok", reason: null, capture: { source: source.id, ...page } as never, woke: false } : { state: "walled", reason: "fixture", capture: null, woke: false }),
      kept: (source) => (source === "bmoreart" ? { source, kind: "page", extractedAt: "x", model: "m", usage: null, listings: [], dropped: {} as never, answer, captureHash: hash } : null),
      collate: async (_deps, _weekend, inputs) => (pictures.push(...inputs.flatMap((i) => (i.listings?.listings ?? []).map((l) => l.images.map((image) => image.n)))), { issue: {} as never, counts: { listings: 0, happenings: 0, primaries: 0, images: 0, blurbsMissing: 0, matchFailed: false } }),
    });
    await h.assemble(WEEKEND);
    expect(h.extracted).toEqual([]);
    expect(pictures).toEqual([[1]]);
  });

  it("give a JSON feed's capture the hosts the block's other sources read, and no key", async () => {
    const seen: (ReadonlySet<string> | undefined)[] = [];
    const sources = [...SOURCES, { id: "codecollective", label: "Code Collective", profile: "anon", url: "https://codecollective.test/city/upcoming_events.json", kind: "json", curated: "questionable" }];
    const h = harness({
      sources,
      capture: async (deps, source) => {
        if (source.id === "codecollective") seen.push((deps as { readElsewhere?: ReadonlySet<string> }).readElsewhere);
        return source.id === "codecollective" ? { state: "ok", reason: null, capture: { source: source.id, kind: "json", url: source.url, capturedAt: "x", events: [] } as never, woke: false } : { state: "walled", reason: "fixture", capture: null, woke: false };
      },
    });
    await h.assemble(WEEKEND);
    // The page and the article list by their sites; the newsletter, which has no home here, by none (its url is its mail's).
    expect([...seen[0]!].sort()).toEqual(["bmoreart.com", "thebanner.com"]);
    expect(h.extracted.find((e) => e.source === "codecollective")).toMatchObject({ apiKey: "" });
  });

  it("need no key for a calendar", async () => {
    const h = harness({ capture: read({ bmoreart: "gcal", banner: "gcal", odette: "gcal" }) });
    await h.assemble(WEEKEND);
    expect(h.extracted.every((e) => e.apiKey === "")).toBe(true);
    expect(h.resolved).toEqual([]);
  });

  it("failing for one source, say so and go on to the next", async () => {
    const h = harness({
      capture: read({}),
      extract: async (capture) => {
        if (capture.source === "banner") throw new Error("the model answered nothing");
        return { source: capture.source, kind: "page", extractedAt: "x", model: "m", usage: null, listings: [], dropped: {} as never };
      },
    });
    const result = await h.assemble(WEEKEND);
    expect(result.counts).toMatchObject({ read: 3, extracted: 2 });
    const lines = h.store.recentEvents(20).filter((e) => e.type === "bmoretgif.source").map((e) => e.msg);
    expect(lines).toEqual(["2026-10-23 banner: failed: read, but its listings could not be extracted: the model answered nothing"]);
  });
});

describe("the collation, after every source", () => {
  it("is given every source with its capture's state and its listings, and its counts become the run's", async () => {
    const h = harness();
    const result = await h.assemble(WEEKEND);
    expect(h.collated).toHaveLength(1);
    expect(h.collated[0]!.inputs).toEqual([
      { source: "bmoreart", state: "ok", listings: null },
      { source: "banner", state: "walled", listings: null },
      { source: "odette", state: "skipped", listings: null },
    ]);
    expect(h.collated[0]!.reencodeIs).toBe(h.reencode);
    expect(result.counts).toMatchObject({ read: 1, listings: 4, happenings: 3, primaries: 2, images: 2, blurbsMissing: 0, matchFailed: false });
    expect(h.closed()).toBe(1);
  });

  it("checks each card on Flash with a 1024-token thinking budget, and answers its usage (plan 7664a3f)", async () => {
    const h = harness({ frontPageKey: "env:FRONT_PAGE_GEMINI" });
    await h.assemble(WEEKEND);
    const answer = await h.collated[0]!.check!({ system: "s", user: "u", schema: { type: "object" }, images: [{ mimeType: "image/jpeg", base64: "AAAA" }] });
    expect(answer).toEqual({ json: { answer: true }, usage: { promptTokens: 120, outputTokens: 30, thinkingTokens: 400 } });
    expect(h.calls.at(-1)).toMatchObject({ apiKey: "fixture-key", model: CHECK_MODEL, thinkingBudget: CHECK_THINKING_BUDGET, system: "s", user: "u", images: [{ mimeType: "image/jpeg", base64: "AAAA" }] });
    expect([CHECK_MODEL, CHECK_THINKING_BUDGET]).toEqual(["gemini-2.5-flash", 1024]);
  });

  it("asks the model with the front page's key and the block's model, pictures included", async () => {
    const h = harness({ frontPageKey: "env:FRONT_PAGE_GEMINI" });
    await h.assemble(WEEKEND);
    const answer = await h.collated[0]!.ask({ system: "s", user: "u", schema: { type: "object" }, images: [{ mimeType: "image/jpeg", base64: "AAAA" }] });
    expect(answer).toEqual({ answer: true });
    expect(h.calls[0]).toMatchObject({ apiKey: "fixture-key", model: "gemini-2.5-pro", system: "s", user: "u", schema: { type: "object" }, images: [{ mimeType: "image/jpeg", base64: "AAAA" }] });
    expect(h.resolved).toEqual(["env:FRONT_PAGE_GEMINI"]);
  });

  it("failing, fails the run with its message, and still closes the re-encoder's page", async () => {
    const h = harness({
      collate: async () => {
        throw new Error("no listing survived the weekend window");
      },
    });
    await expect(h.assemble(WEEKEND)).rejects.toThrow("no listing survived the weekend window");
    expect(h.closed()).toBe(1);
  });
});

describe("the image model and the grounded description collation is given", () => {
  it("are passed, on the front page's key: the image model for pictures, the block's model for words; the unwired counts reach the run", async () => {
    const images: { apiKey: string; model: string; prompt: string }[] = [];
    const grounded: { apiKey: string; model: string; system: string; user: string }[] = [];
    const h = harness({
      frontPageKey: "env:FRONT_KEY",
      capture: async () => ({ state: "skipped", reason: null, capture: null, woke: false }),
      callImage: async (call) => {
        images.push({ apiKey: call.apiKey, model: call.model, prompt: call.prompt });
        return { mimeType: "image/png", base64: "iVBO", usage: { promptTokens: 1, outputTokens: 2 } };
      },
      callGrounded: async (call) => {
        grounded.push({ apiKey: call.apiKey, model: call.model, system: call.system, user: call.user });
        return { text: "A night of songs.", grounded: true, usage: { promptTokens: 1, outputTokens: 2 } };
      },
      collate: async (deps) => {
        expect(deps.image).toBeTypeOf("function");
        expect(deps.describe).toBeTypeOf("function");
        expect((await deps.image!({ prompt: "draw it, no text" }))!.mimeType).toBe("image/png");
        expect((await deps.describe!({ system: "s", user: "u" }))!.text).toBe("A night of songs.");
        return { issue: {} as never, counts: { listings: 0, happenings: 0, primaries: 0, images: 0, blurbsMissing: 0, matchFailed: false, drawingsUnwired: 3, imageEditsUnwired: 1 } as never };
      },
    });
    const result = await h.assemble(WEEKEND);
    expect(images).toEqual([{ apiKey: "fixture-key", model: IMAGE_MODEL, prompt: "draw it, no text" }]);
    expect(grounded).toEqual([{ apiKey: "fixture-key", model: "gemini-2.5-pro", system: "s", user: "u" }]);
    // The key resolved once, by the front page's reference.
    expect(h.resolved.filter((ref) => ref === "env:FRONT_KEY")).toEqual(["env:FRONT_KEY"]);
    expect(result.counts).toMatchObject({ drawingsUnwired: 3, imageEditsUnwired: 1 });
  });
});

describe("a make's browse and search calls (card V5)", () => {
  it("run nothing where `anon` is another node's, and run where it is this one's", async () => {
    const got: unknown[] = [];
    const ran: unknown[] = [];
    let held = true;
    const h = harness({
      capture: async () => ({ state: "skipped", reason: null, capture: null, woke: false }),
      collate: async (deps) => {
        got.push(deps.browse!({} as never), deps.search!({ system: "s", user: "u" } as never));
        return { issue: {} as never, counts: { listings: 0, happenings: 0, primaries: 0, images: 0, blurbsMissing: 0, matchFailed: false } as never };
      },
    });
    h.registry.setBrowse({ run: (request: unknown) => (ran.push(request), Promise.resolve({ ok: false })) } as never);
    h.registry.holds = { governs: (id: string) => id === "anon", blockedUntil: () => (held ? Date.now() + 30_000 : null) } as never;
    h.registry.setHolds(h.registry.holds);
    await h.assemble(WEEKEND);
    expect(got).toEqual([null, null]);
    expect(ran).toEqual([]);
    held = false;
    await h.assemble(WEEKEND);
    expect(ran).toHaveLength(2);
  });
});

describe("the curator rank", () => {
  it("reaches collation as the make carried it, and is absent when it carried none", async () => {
    const seen: unknown[] = [];
    const h = harness({
      capture: async () => ({ state: "skipped", reason: null, capture: null, woke: false }),
      collate: async (deps) => {
        seen.push((deps as { curatorRank?: unknown }).curatorRank);
        return { issue: {} as never, counts: { listings: 0, happenings: 0, primaries: 0, images: 0, blurbsMissing: 0, matchFailed: false } as never };
      },
    });
    await h.assemble(WEEKEND, { sources: null, pictures: "now", draft: null, curatorRank: ["banner", "bmoreart"] });
    await h.assemble(WEEKEND, { sources: null, pictures: "now", draft: null });
    expect(seen).toEqual([["banner", "bmoreart"], undefined]);
  });
});

describe("a newsletter's trackers", () => {
  it("are summed over the run's captures into its counts, 0 when none was unwrapped", async () => {
    const newsletterCapture = (source: string, resolved: number, failed: number) =>
      ({ source, kind: "newsletter", trackers: { resolved, failed } }) as never;
    const h = harness({
      capture: async (_deps, source) =>
        source.id === "odette" ? { state: "ok", reason: null, capture: newsletterCapture("odette", 7, 2), woke: false } : source.id === "bmoreart" ? { state: "ok", reason: null, capture: newsletterCapture("bmoreart", 1, 0), woke: false } : { state: "skipped", reason: null, capture: null, woke: false },
    });
    expect((await h.assemble(WEEKEND)).counts).toMatchObject({ trackersResolved: 8, trackersFailed: 2 });
    const quiet = harness({ capture: async () => ({ state: "skipped", reason: null, capture: null, woke: false }) });
    expect((await quiet.assemble(WEEKEND)).counts).toMatchObject({ trackersResolved: 0, trackersFailed: 0 });
  });
});

describe("the mail reader capture is given", () => {
  it("is google.ts's newsletters on the block and the registry's store, for each source", async () => {
    const readers: { source: string; read: ((source: string, days: number) => Promise<unknown>) | undefined }[] = [];
    const asked: { source: string; days: number; storeIsRegistry: boolean; hasBlock: boolean }[] = [];
    const h = harness({
      capture: async (deps, source) => {
        readers.push({ source: source.id, read: deps.newsletters });
        return { state: "skipped", reason: null, capture: null, woke: false };
      },
      newsletters: async (source, days, ctx) => {
        asked.push({ source, days, storeIsRegistry: ctx.store === h.store, hasBlock: !!ctx.config().bmoretgif });
        return [];
      },
    });
    await h.assemble(WEEKEND);
    expect(readers.map((r) => [r.source, typeof r.read])).toEqual([
      ["bmoreart", "function"],
      ["banner", "function"],
      ["odette", "function"],
    ]);
    expect(await readers[2]!.read!("odette", 14)).toEqual([]);
    expect(asked).toEqual([{ source: "odette", days: 14, storeIsRegistry: true, hasBlock: true }]);
  });

  it("by default reads through google.ts: not configured, and nothing asked, without a google block", async () => {
    let read: ((source: string, days: number) => Promise<unknown>) | undefined;
    const h = harness({
      capture: async (deps) => {
        read = deps.newsletters;
        return { state: "skipped", reason: null, capture: null, woke: false };
      },
    });
    await h.assemble(WEEKEND);
    await expect(read!("odette", 14)).rejects.toMatchObject({ kind: "not_configured" });
  });
});

describe("the registry's history collation is given", () => {
  it("is the store's, by host: de-duplication and the standing judgment read the registry", async () => {
    let history: ((host: string) => readonly unknown[]) | undefined;
    const h = harness({
      capture: async () => ({ state: "skipped", reason: null, capture: null, woke: false }),
      collate: async (deps) => {
        history = deps.history;
        return { issue: {} as never, counts: { listings: 0, happenings: 0, primaries: 0, images: 0, blurbsMissing: 0, matchFailed: false } };
      },
    });
    const id = h.store.addBmoretgifHappening({
      sponsor_host: "ottobar.com",
      title: "Trivia",
      first_seen: "2026-09-04",
      last_seen: "2026-10-16",
      kind: "one-weekend",
      primary_url: null,
      ticket_url: null,
      youtube_url: null,
      place_id: null,
      decided_by: "archive",
      notes: null,
    });
    for (const friday of ["2026-09-04", "2026-10-16"]) h.store.addBmoretgifListing({ happening_id: id, friday, source: "archive", url: null, excerpt: null, start: null, end: null, evidence: null });
    await h.assemble(WEEKEND);
    expect(history!("ottobar.com")).toEqual([{ title: "Trivia", kind: "one-weekend", firstSeen: "2026-09-04", lastSeen: "2026-10-16", weekends: 2 }]);
    expect(history!("nowhere.example")).toEqual([]);
  });
});

describe("the place lookup collation is given", () => {
  it("is places.ts's placeLookup on the registry's store, the block and the secrets; null, asking nothing, without the key", async () => {
    let place: ((name: string, address: string | null) => Promise<unknown>) | undefined;
    const h = harness({
      capture: async () => ({ state: "skipped", reason: null, capture: null, woke: false }),
      collate: async (deps) => {
        place = deps.place;
        return { issue: {} as never, counts: { listings: 0, happenings: 0, primaries: 0, images: 0, blurbsMissing: 0, matchFailed: false } };
      },
    });
    // The harness's resolver fails env:MISSING as a missing .env line does: the lookup's "no key".
    h.config.bmoretgif!.places_key = "env:MISSING";
    await h.assemble(WEEKEND);
    expect(place).toBeTypeOf("function");
    expect(await place!("Center Stage", "700 N Calvert St")).toBeNull();
    expect(h.resolved).toContain("env:MISSING");
  });
});

describe("the browse call collation is given", () => {
  it("is the registry's runner, each call a read of the assembly's day; none without a runner or once the reads are spent", async () => {
    let browse: CollateDeps["browse"];
    const h = harness({
      capture: async () => ({ state: "skipped", reason: null, capture: null, woke: false }),
      collate: async (deps) => {
        browse = deps.browse;
        return { issue: {} as never, counts: { listings: 0, happenings: 0, primaries: 0, images: 0, blurbsMissing: 0, matchFailed: false } };
      },
    });
    await h.assemble(WEEKEND);
    const request = { prompt: "find it", effort: 2 as const, schema: {}, maxSteps: 25, timeoutMs: 180_000 };
    expect(browse!(request)).toBeNull();
    const asked: unknown[] = [];
    const answer = { ok: true, failure: null, answer: { ownPageUrl: null }, device: "mini", steps: 3 };
    h.registry.setBrowse({ run: (r: unknown) => (asked.push(r), Promise.resolve(answer)) } as never);
    const pacer = h.registry.enginePacer("anon", `${BMORETGIF_CADENCE.key}:fetch`, BMORETGIF_CADENCE.fetch);
    const before = pacer.navigationsToday;
    expect(await browse!(request)).toEqual(answer);
    expect(asked).toEqual([request]);
    expect(pacer.navigationsToday).toBe(before + 1);
    for (let n = 1; n < BMORETGIF_CADENCE.fetch.max_per_hour; n++) pacer.record();
    expect(browse!(request)).toBeNull();
    expect(asked).toHaveLength(1);
  });
});

describe("the searcher collation is given (5 November 2026)", () => {
  it("is the registry's runner in its search mode, answering in the grounded call's shape, each call a read of the day; none without a runner or once the reads are spent", async () => {
    let search: CollateDeps["search"];
    const h = harness({
      capture: async () => ({ state: "skipped", reason: null, capture: null, woke: false }),
      collate: async (deps) => {
        search = deps.search;
        return { issue: {} as never, counts: { listings: 0, happenings: 0, primaries: 0, images: 0, blurbsMissing: 0, matchFailed: false } };
      },
    });
    await h.assemble(WEEKEND);
    const call = { system: "You find when a happening starts.", user: "Happening: Swing Night" };
    expect(search!(call)).toBeNull();
    const asked: { mode?: string; effort: number; prompt: string }[] = [];
    const ran = { ok: true, failure: null, answer: { text: "2026-11-06 20:00 Swing Night 8 PM", citations: [{ text: "Swing Night 8 PM", url: "https://mobtownballroom.com/", title: "Mobtown" }], sources: [] }, device: null, listed: [], pages: [{ url: "https://mobtownballroom.com/", title: null, at: "" }], actions: [], steps: 4, webSearches: 1, modelUsage: null, usage: null };
    h.registry.setBrowse({ run: (r: { mode?: string; effort: number; prompt: string }) => (asked.push(r), Promise.resolve(ran)) } as never);
    const pacer = h.registry.enginePacer("anon", `${BMORETGIF_CADENCE.key}:fetch`, BMORETGIF_CADENCE.fetch);
    const before = pacer.navigationsToday;
    expect(await search!(call)).toMatchObject({ ok: true, answer: { text: "2026-11-06 20:00 Swing Night 8 PM", grounded: true, citations: [{ text: "Swing Night 8 PM", uri: "https://mobtownballroom.com/" }] } });
    expect(asked).toEqual([expect.objectContaining({ mode: "search", effort: 1, prompt: expect.stringContaining("You find when a happening starts.\n\nHappening: Swing Night") })]);
    expect(pacer.navigationsToday).toBe(before + 1);
    for (let n = 1; n < BMORETGIF_CADENCE.fetch.max_per_hour; n++) pacer.record();
    expect(search!(call)).toBeNull();
    expect(asked).toHaveLength(1);
  });
});

describe("the reads the assembly makes", () => {
  it("go through the assembly's own levers: capture through a reader per source, collation directly", async () => {
    const readers: unknown[] = [];
    let collationRead: unknown;
    const h = harness({
      capture: async (deps) => {
        readers.push(deps.read);
        return { state: "skipped", reason: null, capture: null, woke: false };
      },
      collate: async (deps) => {
        collationRead = deps.read;
        return { issue: {} as never, counts: { listings: 0, happenings: 0, primaries: 0, images: 0, blurbsMissing: 0, matchFailed: false } };
      },
    });
    await h.assemble(WEEKEND);
    expect(readers).toHaveLength(3);
    expect(new Set(readers).size).toBe(3);
    expect(collationRead).toBe(readForAssembly);
    expect(BMORETGIF_CADENCE).toEqual({
      key: "bmoretgif",
      fetch: { min_interval_ms: 0, jitter_ms: 0, max_per_hour: 400, max_per_day: 5_000 },
      scroll: { min_interval_ms: 0, jitter_ms: 0, max_per_hour: 400, max_per_day: 5_000 },
    });
  });

  /**
   * A capture's pictures, 23 October 2026: bmoreart refuses a picture asked
   * for from anywhere but its own page, so they come back from the tab.
   */
  it("ask an extracting capture read for the page's numbered pictures, and write them by source", async () => {
    const asked: { url: string; options: Record<string, unknown> }[] = [];
    const written: { friday: string; source: string; ns: number[] }[] = [];
    const picture = (n: number) => ({ n, url: `https://bmoreart.com/p${n}.jpg`, contentType: "image/jpeg", base64: "AAAA", bytes: 3 });
    const config = parseConfig(configYaml((doc: any) => (doc.bmoretgif = { sources: SOURCES.slice(0, 1) })));
    const store = new Store(":memory:");
    const registry = new Registry({ config, store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    const assemble = capturingAssemble({
      registry,
      files: { writeListings: () => undefined } as unknown as BmoretgifFiles,
      nav: store.bmoretgifNav(),
      config: () => config,
      secrets: { resolve: async () => "k" },
      read: (async (_registry: unknown, _profile: string, url: string, _settle: string, options: Record<string, unknown> = {}) => {
        asked.push({ url, options });
        // Its declared icon as picture 0, written with them but no page picture.
        const pictures = options.pictures ? [picture(0), picture(1), picture(2)] : undefined;
        return { ok: true, pictures } as never;
      }) as never,
      writePictures: (friday, source, pictures) => written.push({ friday, source, ns: pictures.map((p) => p.n) }),
      capture: async (deps) => {
        // The seed, then a hop: an extracting read each; and one plain read that asks for nothing.
        await deps.read!(registry, "anon", "https://bmoreart.com/", "scroll", { extract: "x" });
        await deps.read!(registry, "anon", "https://bmoreart.com/events", "scroll", { extract: "x" });
        await deps.read!(registry, "anon", "https://bmoreart.com/plain", "load", {});
        return { state: "ok", reason: null, capture: null, woke: false };
      },
      collate: async (deps) => {
        // Collation's primary reads name their own pictures, and those pass through untouched.
        const own = { select: () => [{ n: 9, url: "https://x/9.jpg" }] };
        await deps.read!(registry, "anon", "https://event.example/", "load", { pictures: own });
        expect(asked.at(-1)!.options.pictures).toBe(own);
        return { issue: {} as never, counts: { listings: 0, happenings: 0, primaries: 0, images: 0, blurbsMissing: 0, matchFailed: false } };
      },
      reencoder: () => ({ reencode: async () => null, close: async () => undefined }),
    });
    const result = await assemble(WEEKEND);
    expect(asked.slice(0, 3).map((a) => [a.url, Boolean(a.options.pictures)])).toEqual([
      ["https://bmoreart.com/", true],
      ["https://bmoreart.com/events", true],
      ["https://bmoreart.com/plain", false],
    ]);
    expect(asked[0]!.options.pictures).toBe(CAPTURE_PICTURES);
    expect(written).toEqual([
      { friday: "2026-10-23", source: "bmoreart", ns: [0, 1, 2] },
      { friday: "2026-10-23", source: "bmoreart", ns: [0, 1, 2] },
    ]);
    expect(result.counts.pagePictures).toBe(2);
  });

  it("select a capture's pictures by the extraction's own numbers", () => {
    const extracted = { title: "", finalUrl: "https://bmoreart.com/events", text: "t", links: [], images: [{ n: 3, src: "https://bmoreart.com/a.jpg", alt: "", width: 100, height: 100 }] };
    expect(CAPTURE_PICTURES.select(extracted)).toEqual([{ n: 3, url: "https://bmoreart.com/a.jpg" }]);
    expect(CAPTURE_PICTURES.select({ not: "an extraction" })).toEqual([]);
    // Its declared icon first, as picture 0, so the pictures' cap never cuts it (the manager's ruling on run 45).
    const icon = "https://bmoreart.com/wp-content/uploads/2025/11/cropped-BmoreArt-examplem-1-32x32.png";
    expect(CAPTURE_PICTURES.select({ ...extracted, icon })).toEqual([{ n: 0, url: icon }, { n: 3, url: "https://bmoreart.com/a.jpg" }]);
    expect(CAPTURE_PICTURES.select({ ...extracted, icon: null })).toEqual([{ n: 3, url: "https://bmoreart.com/a.jpg" }]);
  });
});

/**
 * Assembly 2 (23 October 2026): six sources and 91 primary reads refused a
 * slot five seconds away. The assembly waits for a slot up to two minutes
 * away, before the read, so the wait never comes out of the read's budget.
 */
describe("waiting for a slot", () => {
  const registryWith = (gapMs: number) => {
    const config = parseConfig(configYaml((doc: any) => (doc.defaults.pacing.per_domain.min_interval_ms = gapMs)));
    return new Registry({ config, store: new Store(":memory:"), version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
  };
  const URL_ = "https://bmoreart.com/events";

  it("does not wait when every lever allows the read now", async () => {
    const slept: number[] = [];
    expect(await waitForSlot(registryWith(0), "anon", URL_, "scroll", ASSEMBLY_PATIENCE_MS, async (ms) => void slept.push(ms))).toBe(0);
    expect(slept).toEqual([]);
  });

  it("waits out a near slot: the site's gap just used", async () => {
    const registry = registryWith(1_500);
    registry.domainPacer("anon", URL_)!.record(Date.now());
    const slept: number[] = [];
    const waited = await waitForSlot(registry, "anon", URL_, "scroll", ASSEMBLY_PATIENCE_MS, async (ms) => void slept.push(ms));
    expect(waited).toBeGreaterThan(1_000);
    expect(waited).toBeLessThanOrEqual(1_500);
    expect(slept).toEqual([waited]);
  });

  it("does not wait for a slot further than its patience, leaving the read to refuse", async () => {
    const registry = registryWith(0);
    const scroll = registry.enginePacer("anon", "bmoretgif:scroll", BMORETGIF_CADENCE.scroll);
    const now = Date.now();
    for (let i = 0; i < BMORETGIF_CADENCE.scroll.max_per_hour; i++) scroll.record(now - i * 1_000);
    const slept: number[] = [];
    expect(await waitForSlot(registry, "anon", URL_, "scroll", ASSEMBLY_PATIENCE_MS, async (ms) => void slept.push(ms))).toBe(0);
    expect(slept).toEqual([]);
  });
});

describe("the hop chooser's key", () => {
  const asking = (answer: (choose: HopChooser) => Promise<unknown>): typeof captureTgifSource => async (deps) => {
    try {
      await answer(deps.chooseHop);
      return { state: "ok", reason: null, capture: null, woke: false };
    } catch (error) {
      return { state: "failed", reason: (error as Error).message, capture: null, woke: false };
    }
  };
  const input = {} as Parameters<HopChooser>[0];

  it("is not resolved for an assembly that asks no hop", async () => {
    const h = harness();
    await h.assemble(WEEKEND);
    expect(h.resolved).toEqual([]);
    expect(h.choosers).toEqual([]);
  });

  it("is the front page's, resolved once, with the block's model", async () => {
    const h = harness({ frontPageKey: "env:FRONT_PAGE_GEMINI", capture: asking((choose) => choose(input)) });
    await h.assemble(WEEKEND);
    expect(h.resolved).toEqual(["env:FRONT_PAGE_GEMINI"]);
    expect(h.choosers).toEqual([{ apiKey: "fixture-key", model: "gemini-2.5-pro" }]);
  });

  it("is none where the settings name none, whatever the environment holds: nothing is resolved and nothing asked", async () => {
    const h = harness({ frontPageKey: null, capture: asking((choose) => choose(input)) });
    const result = await h.assemble(WEEKEND);
    expect(h.resolved).toEqual([]);
    expect(h.choosers).toEqual([]);
    expect(result.counts.failed).toBe(3);
    expect(h.store.recentEvents(20).find((e) => e.type === "bmoretgif.source")!.msg).toContain("name no key for Gemini");
  });

  it("fails only the sources that ask a hop when it is missing, naming the key", async () => {
    const h = harness({ frontPageKey: "env:MISSING", capture: asking((choose) => choose(input)) });
    const result = await h.assemble(WEEKEND);
    expect(result.counts.failed).toBe(3);
    const line = h.store.recentEvents(20).find((e) => e.type === "bmoretgif.source")!;
    expect(line.msg).toContain("MISSING");
    expect(line.msg).not.toContain("fixture-key");
  });
});
