/**
 * Collation's searcher on the subscription (src/bmoretgif/web-search.ts, 5 November 2026): a grounded-call prompt
 * asked of the browse runner's search mode, its answer back in the grounded call's shape. Against the fake `claude`
 * replaying two real search calls of that day: test/fixtures/browse/search-start-time.jsonl (startTimePrompt through
 * searchRequest, as the pipeline asks it) and search-artbma.jsonl (an answer in another shape). Nothing here reaches
 * Claude.
 */
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { browseSchema } from "../src/config/schema.ts";
import { BrowseRunner, type BrowseOutcome } from "../src/browse/run.ts";
import { SEARCH_ANSWER_SCHEMA, SEARCH_EFFORT, searchedAnswer, searchRequest } from "../src/bmoretgif/web-search.ts";
import { citedDomain, citedStarts, startTimePrompt } from "../src/bmoretgif/collate.ts";

const DAYS = ["2026-11-06"];
const fixture = (name: string) => join(resolve("test/fixtures/browse"), name);

let bin: string;
let scratch: string;
let path: string | undefined;
beforeAll(() => {
  bin = mkdtempSync(join(tmpdir(), "web-search-bin-"));
  symlinkSync(resolve("test/fixtures/browse/fake-claude.mjs"), join(bin, "claude"));
  path = process.env["PATH"];
  process.env["PATH"] = `${bin}:${path ?? ""}`;
});
afterAll(() => {
  process.env["PATH"] = path;
  rmSync(bin, { recursive: true, force: true });
});
beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), "web-search-"));
  for (const key of ["FAKE_CLAUDE_DELAY_MS", "FAKE_CLAUDE_EXIT"]) delete process.env[key];
  process.env["FAKE_CLAUDE_ARGS"] = join(scratch, "args.json");
});

const runner = () =>
  new BrowseRunner({
    config: () =>
      browseSchema.parse({
        devices: ["0b5e0000-0000-4000-8000-00000000b001"],
        effort: { 1: { model: "claude-haiku-5-5" }, 2: { model: "claude-sonnet-5-5", effort: "low" }, 3: { model: "claude-sonnet-5-5" }, 4: { model: "claude-opus-5-5", effort: "high" }, 5: { model: "claude-fable-5-1", effort: "max" } },
      }),
    deps: { record: () => {}, appendPacerHistory: () => {}, noteBrowseDevice: () => {} },
  });

async function replay(name: string, call = startTimePrompt("Waterfall Dances: Jane Goodall in memoriam", "St. David's Episcopal Church", null, DAYS, false)) {
  process.env["FAKE_CLAUDE_STREAM"] = fixture(name);
  return (await runner().run(searchRequest(call)))!;
}

describe("the searcher's request", () => {
  it("is a search call at effort 1 asking for the grounded call's words, its citations and its sources", async () => {
    const call = { system: "You find when a happening starts.", user: "Happening: Swing Night" };
    expect(searchRequest(call)).toEqual({
      mode: "search",
      effort: 1,
      maxSteps: 25,
      timeoutMs: 180_000,
      schema: SEARCH_ANSWER_SCHEMA,
      prompt: 'You find when a happening starts.\n\nHappening: Swing Night\n\nGive the answer in "text", exactly as asked above; in "citations" each stretch of it a page supports, with that page; in "sources" every page it rests on.',
    });
    await replay("search-start-time.jsonl");
    const { args } = JSON.parse(readFileSync(join(scratch, "args.json"), "utf8")) as { args: string[] };
    expect(args).toEqual(expect.arrayContaining(["--tools=WebSearch,WebFetch", "--json-schema", JSON.stringify(SEARCH_ANSWER_SCHEMA)]));
  });

  it("is asked at its kind's effort, own pages at 2 and the rest at 1, unless the caller names one", async () => {
    const call = { system: "You find the own page of one happening.", user: "Happening: Swing Night" };
    expect(SEARCH_EFFORT).toEqual({ ownpage: 2, performer: 1, times: 1, facts: 1 });
    expect(searchRequest({ ...call, kind: "ownpage" }).effort).toBe(2);
    expect(searchRequest({ ...call, kind: "performer" }).effort).toBe(1);
    expect(searchRequest({ ...call, kind: "ownpage" }, 1).effort).toBe(1);
    // The kind is the caller's word, never the model's: the prompt is as it was without one.
    expect(searchRequest({ ...call, kind: "ownpage" }).prompt).toBe(searchRequest(call).prompt);
    process.env["FAKE_CLAUDE_STREAM"] = fixture("search-start-time.jsonl");
    await runner().run(searchRequest({ ...call, kind: "ownpage" }));
    const { args } = JSON.parse(readFileSync(join(scratch, "args.json"), "utf8")) as { args: string[] };
    expect(args.slice(args.indexOf("--model"), args.indexOf("--model") + 4)).toEqual(["--model", "claude-sonnet-5-5", "--effort", "low"]);
  });
});

describe("the searcher's answer", () => {
  it("is the call's in the grounded call's shape, its start kept by citedStarts on a cited line, its tokens the whole call's", async () => {
    const outcome = await replay("search-start-time.jsonl");
    expect(outcome.pages.map((page) => new URL(page.url).host)).toEqual(["baltimore.org", "www.nipo.test"]);
    const searched = searchedAnswer(outcome);
    expect(searched).toMatchObject({ ok: true, failure: null, device: null, steps: 5, by: { effort: 1, model: "claude-haiku-5-5" } });
    expect(searched.answer!.grounded).toBe(true);
    expect(searched.answer!.citations!.map((c) => [new URL(c.uri).host, c.url === c.uri])).toEqual([
      ["baltimore.org", true],
      ["www.nipo.test", true],
    ]);
    // The model listed both pages it fetched, baltimore.org's with its query: neither is listed again.
    expect(searched.answer!.sources!.map((s) => s.url)).toEqual(["https://baltimore.org/?p=307614", "https://www.nipo.test/community-calendar/event/gilavogil-netamo-bira-sopavop-in-filukeva-19-10-2026-09-46-34"]);
    expect(citedStarts(searched.answer!, DAYS).map((kept) => [kept.start, new URL(kept.evidence.url).host])).toEqual([["2026-11-06T19:30", "baltimore.org"]]);
    // modelUsage's totals, under the usage block's names: the block itself is the last turn's.
    const result = JSON.parse(readFileSync(fixture("search-start-time.jsonl"), "utf8").trim().split("\n").pop()!) as { modelUsage: Record<string, Record<string, number>>; usage: Record<string, number> };
    const haiku = result.modelUsage["claude-haiku-5-5"]!;
    expect(searched.usage).toEqual({ input_tokens: haiku["inputTokens"], output_tokens: haiku["outputTokens"], cache_read_input_tokens: haiku["cacheReadInputTokens"], cache_creation_input_tokens: haiku["cacheCreationInputTokens"], web_search_requests: 2 });
    expect(result.usage["output_tokens"]).toBeLessThan(haiku["outputTokens"]!);
  });

  it("lists a page it fetched and left out of its sources, so collation does not refuse that page's address as uncited", async () => {
    // A variant of the recorded call, made here: its answer lists and cites baltimore.org only, as worker two saw answers do.
    const lines = readFileSync(fixture("search-start-time.jsonl"), "utf8").trim().split("\n");
    const result = JSON.parse(lines.pop()!) as { structured_output: { citations: { url: string }[]; sources: { url: string }[] } };
    const kept = (pages: { url: string }[]) => pages.filter((page) => page.url.startsWith("https://baltimore.org/"));
    result.structured_output.citations = kept(result.structured_output.citations);
    result.structured_output.sources = kept(result.structured_output.sources);
    const variant = join(scratch, "left-out.jsonl");
    writeFileSync(variant, [...lines, JSON.stringify(result)].join("\n") + "\n");
    process.env["FAKE_CLAUDE_STREAM"] = variant;
    const searched = searchedAnswer((await runner().run(searchRequest({ system: "s", user: "u" })))!);
    expect(searched.answer!.sources).toEqual([
      { uri: "https://baltimore.org/?p=307614", url: "https://baltimore.org/?p=307614", title: expect.anything() },
      { uri: "https://www.nipo.test/community-calendar/event/gilavogil-netamo-bira-sopavop-in-filukeva-19-10-2026-09-46-34", url: "https://www.nipo.test/community-calendar/event/gilavogil-netamo-bira-sopavop-in-filukeva-19-10-2026-09-46-34", title: null },
    ]);
    expect(citedDomain(searched.answer!, "https://www.nipo.test/community-calendar/event/gilavogil-netamo-bira-sopavop-in-filukeva-19-10-2026-09-46-34")).toBe(true);
    expect(citedDomain({ ...searched.answer!, sources: searched.answer!.sources!.filter((s) => s.uri.startsWith("https://baltimore.org/")) }, "https://www.nipo.test/x")).toBe(false);
  });

  it("is no answer when the call answered in another shape, or failed, so the grounded call answers instead", async () => {
    expect(searchedAnswer(await replay("search-artbma.jsonl"))).toMatchObject({ ok: false, failure: "no answer in the search answer's shape", answer: null });
    process.env["FAKE_CLAUDE_EXIT"] = "1";
    const failed = await replay("search-start-time.jsonl");
    expect(searchedAnswer({ ...failed, ok: false, failure: "claude exited 1" })).toMatchObject({ ok: false, failure: "claude exited 1", answer: null });
  });

  it("keeps only http pages, and a blank title as none", () => {
    const outcome = {
      ok: true,
      failure: null,
      answer: { text: "NONE", citations: [{ text: "x", url: "javascript:alert(1)", title: "x" }, { text: "", url: "https://a.example/", title: "a" }], sources: [{ url: "https://b.example/", title: " " }, { url: "mailto:a@b.example", title: null }] },
      pages: [],
      webSearches: 0,
      modelUsage: null,
      usage: { output_tokens: 3 },
      steps: 2,
      effort: 2,
      model: "claude-sonnet-5-5",
    } as unknown as BrowseOutcome;
    expect(searchedAnswer(outcome)).toEqual({ ok: true, failure: null, answer: { text: "NONE", grounded: false, citations: [], sources: [{ uri: "https://b.example/", url: "https://b.example/", title: null }] }, device: null, steps: 2, by: { effort: 2, model: "claude-sonnet-5-5" }, usage: { output_tokens: 3 } });
  });
});
