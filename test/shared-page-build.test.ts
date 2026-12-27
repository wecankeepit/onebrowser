/**
 * Card NU5: the shared page's signed-in part builds, out of our own packages, and what comes out is what may be published. No network and
 * nothing started but the bundler. In a real browser: test/shared-page-run.test.ts.
 */
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CODE, PERSON } from "../hosting-app/stand-in.js";
import { buildApp } from "../scripts/build-home-pages.mjs";

const SETTINGS = { front: "https://one.example.org", app: "https://two.example.org", source: "", packages: { mac: "" }, firebase: { projectId: "made-up-project", appId: "made-up-app", apiKey: "made-up-key" } };
const EMULATORS = { auth: "http://127.0.0.1:9099", firestore: ["127.0.0.1", 8789] as [string, number] };

describe("building the second address", () => {
  const out = mkdtempSync(join(tmpdir(), "ob-app-"));
  const read = (name: string) => readFileSync(join(out, name), "utf8");
  /** What a page's script asks for, followed to the end. */
  const loaded = (name: string, seen = new Set<string>()): Set<string> => {
    if (seen.has(name)) return seen;
    seen.add(name);
    for (const [, next] of read(name).matchAll(/(?:from|import)\s*["']\.\/([^"']+)["']/g)) loaded(next!, seen);
    return seen;
  };

  beforeAll(() => buildApp(SETTINGS, out), 60_000);
  afterAll(() => rmSync(out, { recursive: true, force: true }));

  it("gives two pages, each with a script of its own over one shared part", () => {
    const files = readdirSync(out);
    expect(files.filter((name) => !name.startsWith("chunk-")).sort()).toEqual(["app.css", "app.js", "ask-app.js", "ask.html", "index.html"]);
    for (const entry of ["app.js", "ask-app.js"]) expect([...loaded(entry)].filter((name) => !name.startsWith("chunk-"))).toEqual([entry]);
    expect(read("index.html")).toContain('src="./app.js"');
    expect(read("ask.html")).toContain('src="./ask-app.js"');
  });

  it("has the publisher's project in it, signs in from its own address, and has nothing of the stand-in or of a trial", () => {
    const all = readdirSync(out).filter((name) => name.endsWith(".js")).map(read).join("\n");
    for (const word of ["made-up-project", "made-up-app", "made-up-key", "two.example.org"]) expect(all.includes(word), word).toBe(true);
    for (const word of ["127.0.0.1", CODE, PERSON.email]) expect(all.includes(word), word).toBe(false);
  });

  it("stays within what a phone loads in a moment: 250 kB as it travels", () => {
    for (const entry of ["app.js", "ask-app.js"]) {
      const bytes = [...loaded(entry)].reduce((sum, name) => sum + gzipSync(read(name)).length, 0);
      expect(bytes, entry).toBeGreaterThan(50_000);
      expect(bytes, entry).toBeLessThan(250_000);
    }
  });

  it("points at emulators only for a made-up project, and only on this machine", async () => {
    const trial = { ...SETTINGS, firebase: { ...SETTINGS.firebase, projectId: "demo-made-up" } };
    const other = join(out, "trial");
    await expect(buildApp(SETTINGS, other, { emulators: EMULATORS })).rejects.toThrow(/demo-/);
    await expect(buildApp(trial, other, { emulators: { ...EMULATORS, auth: "http://emulators.example.org:9099" } })).rejects.toThrow(/127\.0\.0\.1/);
    await expect(buildApp(trial, other, { emulators: { ...EMULATORS, firestore: ["emulators.example.org", 8789] } })).rejects.toThrow(/127\.0\.0\.1/);
    await buildApp(trial, other, { emulators: EMULATORS });
    expect(readdirSync(other).filter((name) => name.endsWith(".js")).map((name) => readFileSync(join(other, name), "utf8")).join("\n")).toContain("127.0.0.1:9099");
  }, 60_000);
});
