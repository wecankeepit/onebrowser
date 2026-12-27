/**
 * bmoreTGIF's way into Google, M40 (23 October 2026): gog's token for one
 * operation, the newsletters, the doc built here, its publishing, and the two
 * routes. gog is a stand-in script; the Google calls are a stand-in GoogleApi.
 * Nothing here asks Google, and no real token is read.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { pino } from "pino";
import { parseConfig } from "../src/config/load.ts";
import { ConfigStore } from "../src/config/store.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { buildApp } from "../src/api/server.ts";
import { forgetIdentities } from "../src/api/identity.ts";
import { BmoretgifRunner } from "../src/bmoretgif/runner.ts";
import {
  addressOf,
  driveReason,
  EXPORT_TOO_LARGE,
  exportPdf,
  fetchExportLink,
  googleAuth,
  GoogleError,
  htmlOf,
  ISSUE_IMAGE_BUDGET,
  issueDocx,
  issuePayload,
  previewDocs,
  previewIssue,
  publishPreview,
  trashPreviews,
  PREVIEW_SUBFOLDER,
  type Previewed,
  TRAILER_LABEL,
  ROW_SEPARATOR,
  readIcons,
  newsletters,
  publishIssue,
  printedPages,
  weekendWords,
  fitIssue,
  docsLine,
  type DriveFile,
  type GmailMessage,
  type GoogleApi,
  type GoogleContext,
  type Newsletter,
  type Published,
} from "../src/bmoretgif/google.ts";
import { CARD_GAP_PT, CARD_TYPE, CONTENT, cardBudget } from "../src/bmoretgif/card.ts";
import { defaultGogBin } from "../src/paths.ts";
import { configYaml, TEST_QUIET_FILE } from "./helpers.ts";

const ACCOUNT = "operator@example.com";
const REFRESH = "fixture-refresh-token-rrrrrrrr";
let root: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "bmoretgif-google-"));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

/**
 * A stand-in gog: it records its arguments and where it was asked to write,
 * and writes a token file, or fails, as told.
 */
function fakeGog(name: string, behaviour: "token" | "no-refresh" | "fail") {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  const log = join(dir, "args.log");
  const body =
    behaviour === "fail"
      ? `echo "keyring locked for $4" >&2; exit 3`
      : `out=""; while [ $# -gt 0 ]; do if [ "$1" = "--out" ]; then out="$2"; fi; shift; done; echo "$out" >> "${log}.out"; ` +
        (behaviour === "token" ? `printf '{"email":"x","refresh_token":"${REFRESH}"}' > "$out"` : `printf '{"email":"x"}' > "$out"`);
  const bin = join(dir, "gog");
  writeFileSync(bin, `#!/bin/sh\necho "$@" >> "${log}"\n${body}\n`);
  chmodSync(bin, 0o755);
  const configDir = join(dir, "gogcli");
  mkdirSync(configDir);
  writeFileSync(join(configDir, "credentials.json"), JSON.stringify({ client_id: "fixture-client.apps.googleusercontent.com", client_secret: "fixture-client-xxxxet" }));
  return { bin, log, configDir };
}

const SITE = { origin: "https://bmoretgif.example.org", name: "bmoreTGIF.example.org", subscribe: "https://subscribe.example.org" };

const blockWith = (google: Record<string, unknown> | undefined, extra: Record<string, unknown> = {}) =>
  parseConfig(configYaml((doc: any) => (doc.bmoretgif = { ...(google ? { google } : {}), folder: "Weekend picks", site: SITE, ...extra }))).bmoretgif!;

/** A stand-in for the Google calls, recording each. */
function standIn(over: Partial<GoogleApi> = {}) {
  const calls: { op: string; args: unknown[] }[] = [];
  const record =
    <A extends unknown[], R>(op: string, f: (...args: A) => Promise<R>) =>
    (...args: A) => {
      calls.push({ op, args });
      return f(...args);
    };
  let n = 0;
  const api: GoogleApi = {
    gmailList: record("gmailList", over.gmailList ?? (async () => [])),
    gmailGet: record("gmailGet", over.gmailGet ?? (async () => ({}))),
    driveFind: record("driveFind", over.driveFind ?? (async () => [])),
    // A kept folder is there unless a test says otherwise.
    driveGet: record("driveGet", over.driveGet ?? (async (id: string) => ({ id }))),
    driveCreate: record(
      "driveCreate",
      over.driveCreate ??
        (async (meta: { name: string }): Promise<DriveFile> => {
          n += 1;
          return { id: `new${n}`, name: meta.name, webViewLink: `https://drive.google.com/file/d/new${n}/view` };
        }),
    ),
    driveExport: record("driveExport", over.driveExport ?? (async () => Buffer.from("%PDF-1.7 fixture"))),
    driveExportLink: record("driveExportLink", over.driveExportLink ?? (async () => Buffer.from("%PDF-1.7 by the link"))),
    driveTrash: record("driveTrash", over.driveTrash ?? (async () => undefined)),
    driveMove: record(
      "driveMove",
      over.driveMove ?? (async (id: string, move: { name: string }): Promise<DriveFile> => ({ id, name: move.name, webViewLink: `https://docs.google.com/document/d/${id}/edit` })),
    ),
    driveList: record("driveList", over.driveList ?? (async () => [])),
    driveDownload: record("driveDownload", over.driveDownload ?? (async () => Buffer.from("%PDF-1.7 fixture"))),
  };
  return { api, calls };
}

function context(gog: ReturnType<typeof fakeGog>, api: GoogleApi, extra: Record<string, unknown> = {}, store = new Store(":memory:")): GoogleContext & { store: Store } {
  const block = blockWith({ account: ACCOUNT, gog_bin: gog.bin, config_dir: gog.configDir }, extra);
  return { config: () => ({ bmoretgif: block }), store, api: () => api };
}

describe("the token, from gog", () => {
  it("exports the account's token into a private folder that is gone after, and pairs it with gog's client", async () => {
    const gog = fakeGog("token", "token");
    const auth = await googleAuth({ config: () => ({ bmoretgif: blockWith({ account: ACCOUNT, gog_bin: gog.bin, config_dir: gog.configDir }) }) });
    expect(auth.credentials.refresh_token).toBe(REFRESH);
    expect(auth._clientId).toBe("fixture-client.apps.googleusercontent.com");
    const args = readFileSync(gog.log, "utf8").trim().split(" ");
    expect(args.slice(0, 4)).toEqual(["auth", "tokens", "export", ACCOUNT]);
    expect(args).toContain("--overwrite");
    const out = readFileSync(`${gog.log}.out`, "utf8").trim();
    expect(out.startsWith(tmpdir())).toBe(true);
    expect(existsSync(out)).toBe(false);
    expect(existsSync(join(out, ".."))).toBe(false);
  });

  it("is not configured without a google block, without gog, or without its client, and never says the token or the account", async () => {
    const none = await googleAuth({ config: () => ({ bmoretgif: blockWith(undefined) }) }).catch((e: GoogleError) => e);
    expect(none).toMatchObject({ kind: "not_configured" });
    expect((none as Error).message).toMatch(/no google block/);

    const missing = await googleAuth({ config: () => ({ bmoretgif: blockWith({ account: ACCOUNT, gog_bin: join(root, "nowhere", "gog") }) }) }).catch((e: GoogleError) => e);
    // No client either at the default dir is possible on a test machine; either refusal is not_configured.
    expect(missing).toMatchObject({ kind: "not_configured" });

    const failing = fakeGog("fail", "fail");
    const failed = (await googleAuth({ config: () => ({ bmoretgif: blockWith({ account: ACCOUNT, gog_bin: failing.bin, config_dir: failing.configDir }) }) }).catch((e: GoogleError) => e)) as GoogleError;
    expect(failed.kind).toBe("not_configured");
    expect(failed.message).toBe("gog could not export the account's token (exit 3)");
    expect(failed.message).not.toContain(ACCOUNT);

    const empty = fakeGog("no-refresh", "no-refresh");
    const noToken = (await googleAuth({ config: () => ({ bmoretgif: blockWith({ account: ACCOUNT, gog_bin: empty.bin, config_dir: empty.configDir }) }) }).catch((e: GoogleError) => e)) as GoogleError;
    expect(noToken.message).toMatch(/no refresh token/);
    expect(existsSync(readFileSync(`${empty.log}.out`, "utf8").trim())).toBe(false);

    const noClient = fakeGog("no-client", "token");
    rmSync(join(noClient.configDir, "credentials.json"));
    const unreadable = (await googleAuth({ config: () => ({ bmoretgif: blockWith({ account: ACCOUNT, gog_bin: noClient.bin, config_dir: noClient.configDir }) }) }).catch((e: GoogleError) => e)) as GoogleError;
    expect(unreadable.message).toMatch(/OAuth client is not readable/);
    expect(existsSync(noClient.log)).toBe(false);
  });
});

describe("the newsletters", () => {
  const SENDER = "news@odette.example";
  const message = (id: string, from: string, html: string | null, at = 1_792_000_000_000): GmailMessage => ({
    id,
    internalDate: String(at),
    payload: {
      mimeType: "multipart/alternative",
      headers: [
        { name: "From", value: from },
        { name: "Subject", value: `Subject ${id}` },
      ],
      parts: [
        { mimeType: "text/plain", body: { data: Buffer.from("plain").toString("base64url") } },
        ...(html === null ? [] : [{ mimeType: "text/html", body: { data: Buffer.from(html).toString("base64url") } }]),
      ],
    },
  });

  it("asks Gmail for the listed sender only, within the days allowed, and keeps only that sender's HTML", async () => {
    const gog = fakeGog("news", "token");
    const mail: Record<string, GmailMessage> = {
      m1: message("m1", `Odette Ramos <${SENDER.toUpperCase()}>`, "<p>District 14</p>"),
      m2: message("m2", "someone@else.example", "<p>not listed</p>"),
      m3: message("m3", SENDER, null),
    };
    const { api, calls } = standIn({ gmailList: async () => ["m1", "m2", "m3"], gmailGet: async (id) => mail[id]! });
    const c = context(gog, api, { newsletters: [{ source: "odetteramos", from: SENDER }] });
    const found = await newsletters("odetteramos", 90, c);
    expect(found).toEqual([{ subject: "Subject m1", date: new Date(1_792_000_000_000).toISOString(), from: `Odette Ramos <${SENDER.toUpperCase()}>`, html: "<p>District 14</p>" }]);
    expect(calls[0]).toEqual({ op: "gmailList", args: [`from:${SENDER} newer_than:31d`, 20] });
    expect(calls.map((call) => call.op)).toEqual(["gmailList", "gmailGet", "gmailGet", "gmailGet"]);

    await expect(newsletters("bmoreart", 7, c)).rejects.toMatchObject({ kind: "not_configured", message: "no newsletter sender is listed for bmoreart" });
  });

  it("reads a From header's address and a message's first HTML part", () => {
    expect(addressOf("Odette Ramos <News@Odette.Example>")).toBe("news@odette.example");
    expect(addressOf(" news@odette.example ")).toBe("news@odette.example");
    expect(htmlOf({ mimeType: "text/html", body: { data: Buffer.from("<b>x</b>").toString("base64url") } })).toBe("<b>x</b>");
    expect(htmlOf({ mimeType: "text/plain", body: { data: "eA" } })).toBeNull();
  });

  it("says what Gmail answered when it fails, and nothing of the request", async () => {
    const gog = fakeGog("news-fail", "token");
    const { api } = standIn({ gmailList: async () => Promise.reject(Object.assign(new Error("Insufficient Permission"), { status: 403 })) });
    const c = context(gog, api, { newsletters: [{ source: "odetteramos", from: SENDER }] });
    const error = (await newsletters("odetteramos", 7, c).catch((e: GoogleError) => e)) as GoogleError;
    expect(error).toMatchObject({ kind: "refused", message: "Gmail answered 403: Insufficient Permission" });
    expect(error.message).not.toContain(REFRESH);
  });
});

/** A weekend's folder with an issue and its images, as collation writes it. */
function weekendFolder(images: Record<string, { bytes: Buffer; width: number; height: number }>, extra: Record<string, unknown>[] = [], issueExtra: Record<string, unknown> = {}) {
  const dir = mkdtempSync(join(tmpdir(), "bmoretgif-issue-"));
  const folder = join(dir, "2026-10-23");
  mkdirSync(join(folder, "images"), { recursive: true });
  const happenings = Object.entries(images).map(([id, image]) => {
    writeFileSync(join(folder, "images", `${id}.jpg`), image.bytes);
    return { id, title: `Happening ${id}`, start: "2026-10-23T19:00", dayLabel: "Fri 7p", image: { path: `images/${id}.jpg`, width: image.width, height: image.height, from: "primary", source: "bmoreart" } };
  });
  writeFileSync(join(folder, "issue.json"), JSON.stringify({ weekend: { fri: "2026-10-23", sat: "2026-10-24", sun: "2026-10-25" }, sources: [], happenings: [...happenings, ...extra], ...issueExtra }));
  return dir;
}
const jpeg = (size: number) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(size - 4, 7)]);

describe("the issue sent", () => {
  it("carries each happening's JPEG by id, without its local path", async () => {
    const dir = weekendFolder({ h1: { bytes: jpeg(1000), width: 800, height: 600 }, h2: { bytes: jpeg(2000), width: 1000, height: 500 } });
    try {
      const payload = await issuePayload(dir, "2026-10-23", null);
      expect(Object.keys(payload.images)).toEqual(["h1", "h2"]);
      expect(payload.images.h1).toMatchObject({ contentType: "image/jpeg", width: 800, height: 600 });
      expect(Buffer.from(payload.images.h1!.base64, "base64").length).toBe(1000);
      expect(JSON.stringify(payload.issue)).not.toContain("images/h1.jpg");
      expect(payload.issue.happenings![0]!.image).toEqual({ width: 800, height: 600 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("sends no local path anywhere: not an image's, not a candidate's, on a printed card or a left-out one (plan 0bf33c2)", async () => {
    const dir = weekendFolder({ h1: { bytes: jpeg(1000), width: 800, height: 600 } });
    try {
      const folder = join(dir, "2026-10-23");
      const candidate = (n: number) => ({ path: join(folder, "candidates", `h1-${n}.jpg`), width: 1000, height: 750, from: "secondary", source: "bmoreart" });
      const issue = JSON.parse(readFileSync(join(folder, "issue.json"), "utf8"));
      issue.happenings[0].image.path = join(folder, "images", "h1.jpg");
      issue.happenings[0].candidates = [candidate(1), candidate(2)];
      issue.happenings[0].registryId = 7;
      issue.excluded = [{ id: "2026-10-24-left-out", registryId: null, title: "Left out", reason: "unplaced", why: "no place", candidates: [candidate(3)], image: { path: join(folder, "images", "x.jpg") } }];
      writeFileSync(join(folder, "issue.json"), JSON.stringify(issue));
      const payload = await issuePayload(dir, "2026-10-23", null);
      // The whole payload, every string: none is an absolute local path, whichever field carries it.
      const absolute: string[] = [];
      const walk = (value: unknown, at: string): void => {
        if (typeof value === "string") {
          if (/^(\/(?!\/)|[A-Za-z]:[\\/]|file:)/.test(value) || value.includes(tmpdir())) absolute.push(at);
        } else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) walk(v, `${at}.${k}`);
      };
      walk(payload.issue, "issue");
      expect(absolute).toEqual([]);
      expect(payload.issue.happenings![0]).toMatchObject({ registryId: 7, image: { width: 800, height: 600 } });
      expect(payload.issue.happenings![0]).not.toHaveProperty("candidates");
      expect(payload.issue.excluded).toEqual([{ id: "2026-10-24-left-out", registryId: null, title: "Left out", reason: "unplaced", why: "no place" }]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("refuses to send a local path in a field it does not know", async () => {
    const dir = weekendFolder({ h1: { bytes: jpeg(1000), width: 800, height: 600 } });
    const home = weekendFolder({}, [{ id: "h3", title: "y", file: join(homedir(), "Desktop", "a.jpg") }]);
    try {
      // A path under the data folder, beside the weekend's own, in a field nothing strips.
      const issue = JSON.parse(readFileSync(join(dir, "2026-10-23", "issue.json"), "utf8"));
      issue.happenings.push({ id: "h2", title: "x", notes: { kept: join(dir, "2026-10-16", "images", "a.jpg") } });
      writeFileSync(join(dir, "2026-10-23", "issue.json"), JSON.stringify(issue));
      await expect(issuePayload(dir, "2026-10-23", null)).rejects.toThrow(/still holds a local path, at issue\.happenings\[1\]\.notes\.kept/);
      await expect(issuePayload(home, "2026-10-23", null)).rejects.toThrow(/local path/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
      rmSync(home, { recursive: true, force: true });
    }
  });

  it("refuses an image outside the weekend's folder, and one that is not a JPEG", async () => {
    const outside = weekendFolder({}, [{ id: "x", image: { path: "../../etc/hosts", width: 10, height: 10 } }]);
    const notJpeg = weekendFolder({ h1: { bytes: Buffer.from("\x89PNG\r\n\x1a\nxxxx", "binary"), width: 10, height: 10 } });
    try {
      writeFileSync(join(outside, "secret.jpg"), jpeg(100));
      const escaped = weekendFolder({}, [{ id: "y", image: { path: join(outside, "secret.jpg"), width: 10, height: 10 } }]);
      await expect(issuePayload(escaped, "2026-10-23", null)).rejects.toThrow(/outside the weekend's folder/);
      rmSync(escaped, { recursive: true, force: true });
      await expect(issuePayload(notJpeg, "2026-10-23", null)).rejects.toThrow(/not a JPEG/);
      await expect(issuePayload(outside, "../x", null)).rejects.toThrow(/not a Friday/);
    } finally {
      rmSync(outside, { recursive: true, force: true });
      rmSync(notJpeg, { recursive: true, force: true });
    }
  });

  it("re-encodes only what is over 1000 px, then drops the largest past 20 MB", async () => {
    const big = Math.ceil(ISSUE_IMAGE_BUDGET * 0.6);
    const dir = weekendFolder({
      wide: { bytes: jpeg(5000), width: 2400, height: 1200 },
      large1: { bytes: jpeg(big), width: 900, height: 900 },
      large2: { bytes: jpeg(big), width: 900, height: 900 },
    });
    try {
      const rounds: { ids: string[]; maxSide: number }[] = [];
      const payload = await issuePayload(dir, "2026-10-23", async (images, round) => {
        rounds.push({ ids: images.map((i) => i.cid), maxSide: round.maxSide });
        return images.map((i) => (i.cid === "wide" ? { ...i, width: 1000, height: 500 } : i));
      });
      expect(rounds[0]).toEqual({ ids: ["wide"], maxSide: 1000 });
      expect(rounds[1]!.ids.sort()).toEqual(["large1", "large2", "wide"]);
      expect(payload.images.wide).toMatchObject({ width: 1000, height: 500 });
      expect(payload.dropped).toBe(1);
      expect(Object.keys(payload.images)).toHaveLength(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/** The files in a .docx (a zip), by name: enough of the format to read the doc back. */
function unzip(zip: Buffer): Map<string, Buffer> {
  const files = new Map<string, Buffer>();
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let at = zip.readUInt32LE(end + 16);
  const count = zip.readUInt16LE(end + 10);
  for (let i = 0; i < count; i++) {
    const method = zip.readUInt16LE(at + 10);
    const size = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const extra = zip.readUInt16LE(at + 30);
    const comment = zip.readUInt16LE(at + 32);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.subarray(at + 46, at + 46 + nameLength).toString("utf8");
    const dataAt = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = zip.subarray(dataAt, dataAt + size);
    files.set(name, method === 8 ? inflateRawSync(data) : Buffer.from(data));
    at += 46 + nameLength + extra + comment;
  }
  return files;
}
/** Row 1 as the doc sets it: its items joined by the bound separator (plan d14be3c). */
const row = (...items: string[]) => items.join(ROW_SEPARATOR);
/** The doc's visible text, paragraph by paragraph. */
const entities: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const paragraphsOf = (xml: string) =>
  [...xml.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)]
    .map((p) => [...p[0].matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((t) => t[1]!.replace(/&(\w+);/g, (m, e: string) => entities[e] ?? m)).join(""))
    .filter(Boolean);

describe("the doc, built here", () => {
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 1)]);
  const issue = {
    weekend: { fri: "2026-10-23" },
    sources: [
      { id: "bmoreart", label: "BmoreArt", url: "https://bmoreart.com/" },
      { id: "citypaper", label: "City Paper", url: "https://citypaper.example/" },
      { id: "baltimoreorg", label: "Visit Baltimore", url: "https://baltimore.org/", curated: "questionable" },
    ],
    happenings: [
      {
        id: "late",
        title: "Late",
        start: "2026-10-24T20:00",
        section: "one-weekend",
        blurb: "A late one.",
        dayLabel: "Sat 8p",
        primaryUrl: "https://www.ottobar.com/e/1",
        ticketUrl: "https://www.eventbrite.com/e/2",
        venue: "Ottobar",
        place: { label: "The Ottobar", name: "Ottobar", mapsUrl: "https://maps.google.com/?cid=9" },
        trailer: { url: "https://www.youtube.com/watch?v=abc" },
        sources: ["bmoreart", "citypaper"],
      },
      {
        id: "early",
        title: "Early",
        start: "2026-10-23T18:00",
        section: "one-weekend",
        blurb: "An early one.",
        dayLabel: "Fri 6p (also Sat 6p)",
        primaryUrl: "https://centerstage.org/x",
        ticketUrl: "https://centerstage.org/tickets/x",
        venue: "Center Stage",
        mapUrl: "https://www.google.com/maps/search/?api=1&query=Center+Stage",
        sources: ["bmoreart", "baltimoreorg"],
      },
      { id: "run", title: "Run", start: "2026-10-23T20:00", through: "2026-11-08", section: "multi-weekend", blurb: "A run.", dayLabel: "Fri-Sat 8p, Sun 2p through Nov 8", primaryUrl: "https://everyman.example/r", place: { label: "Everyman Theatre", mapsUrl: "https://maps.google.com/?cid=1" }, icons: [{ source: "citypaper" }] },
      { id: "gone", title: "Gone", start: "2026-10-24T19:00", section: "sold-out", blurb: "", dayLabel: "Sat 7p", primaryUrl: "https://ccbc.example/p", sources: [] },
    ],
  };

  it("is the phone-shaped page with 0.1-inch margins on a black page: two front pages, then each section's page and the same card for every happening in it, one a page (plan d0d3afa)", async () => {
    const picture = (size: number) => ({ base64: jpeg(size).toString("base64"), contentType: "image/jpeg", width: 2000, height: 1000 });
    const files = unzip(await issueDocx(issue, { early: picture(500), run: picture(600) }, { bmoreart: PNG, baltimoreorg: PNG }, SITE));
    const xml = files.get("word/document.xml")!.toString("utf8");
    expect(xml).toMatch(/<w:background w:color="000000"/);
    // 390 by 530 points, in twentieths: two front pages, three section pages, four cards.
    expect(xml.match(/<w:pgSz w:w="7800" w:h="10600"/g)).toHaveLength(9);
    // 0.1" margins; the bottom one clears the foot's icons (card.ts).
    expect(xml).toMatch(/<w:pgMar w:top="144" w:right="144" w:bottom="480" w:left="144" w:header="\d+" w:footer="144"/);
    const text = paragraphsOf(xml);
    // Page 1 as March's, the dates as the Review page says them; the sources by their names, no marks (plan d0d3afa).
    expect(text.slice(0, 9)).toEqual([
      "welcome to this week's bmoreTGIF",
      "happiness rhymes with happening",
      "Friday, October 23 – Sunday, October 25, 2026",
      "subscription link: subscribe.example.org",
      "archive link: bmoreTGIF.example.org",
      "thank you sources! BmoreArt, City Paper, Visit Baltimore",
      "one-weekend happenings this weekend",
      "multi-weekend happenings this weekend",
      "sold out maybe next time",
    ]);
    expect(xml.slice(0, xml.indexOf("sold out maybe next time")).match(/<pic:pic/g)).toBeNull();
    // Page 2, the key, a line a bracket as March's.
    expect(text.slice(9, 14)).toEqual(["scroll down to see one happening per page", "[graphic excerpt]", "[blurb excerpt]", "[link to learn more]", "[start time]"]);
    const body = text.slice(14);
    expect(body).toEqual([
      "one-weekend happenings this weekend",
      "chronological order, earliest first",
      "back to top",
      // Every card's band says its section.
      "one-weekend happenings this weekend",
      "An early one.",
      // The sponsor sells its own tickets: one domain. Lower case (plan d14be3c).
      row("centerstage.org", "center stage"),
      "Fri 6p (also Sat 6p)",
      "one-weekend happenings this weekend",
      "A late one.",
      // Its trailer, the fourth item (plan 289b728).
      row("ottobar.com", "eventbrite.com", "the ottobar", "youtube"),
      "Sat 8p",
      "multi-weekend happenings this weekend",
      "closing soonest first",
      "back to top",
      "multi-weekend happenings this weekend",
      "A run.",
      row("everyman.example", "everyman theatre"),
      "Fri-Sat 8p, Sun 2p through Nov 8",
      "sold out maybe next time",
      "chronological order, earliest first",
      "back to top",
      "sold out maybe next time",
      "ccbc.example",
      "Sat 7p",
    ]);
    // No title, venue or via line.
    expect(body.join(" ")).not.toMatch(/via |Late/);
    // A section per page; the rows centred.
    expect(xml.match(/<w:sectPr/g)).toHaveLength(9);
    expect(xml).not.toContain('w:type="page"');
    expect(xml).toMatch(/<w:jc w:val="center"\/>[\s\S]*?ottobar\.com/);
    const rels = files.get("word/_rels/document.xml.rels")!.toString("utf8");
    expect(rels).toContain("https://maps.google.com/?cid=9");
    expect(rels).toContain("https://www.google.com/maps/search/?api=1&amp;query=Center+Stage");
    expect(rels).toContain("https://www.youtube.com/watch?v=abc");
    expect([...files.keys()].filter((name) => /^word\/media\/.+\.jpe?g$/.test(name))).toHaveLength(2);
    // The contents link to the section pages, and each section page back to the front page.
    for (const anchor of ["one-weekend", "multi-weekend", "sold-out"]) expect(xml).toContain(`w:anchor="${anchor}"`);
    expect(xml.match(/w:anchor="top"/g)).toHaveLength(3);
    expect(xml).toMatch(/<w:bookmarkStart w:name="top" [^>]*\/>[\s\S]*?welcome to this week&apos;s bmoreTGIF/);
    const subscribe = files.get("word/_rels/document.xml.rels")!.toString("utf8");
    expect(subscribe).toContain('Target="https://subscribe.example.org"');
    expect(subscribe).toContain('Target="https://bmoretgif.example.org"');
  });

  it("gives no subscription or archive link where the config names none (card OS1)", async () => {
    const files = unzip(await issueDocx(issue, {}, {}));
    const xml = files.get("word/document.xml")!.toString("utf8");
    expect(xml).not.toContain("subscription link");
    expect(xml).not.toContain("archive link");
    expect(files.get("word/_rels/document.xml.rels")!.toString("utf8")).not.toContain("example.org\"");
  });

  it("fits each card to the page at print: the picture cropped by the cropper, else scaled, the words cut at a sentence (plan d0d3afa)", async () => {
    const long = Array.from({ length: 30 }, (_, i) => `Sentence ${i + 1} says a little more.`).join(" ");
    const middling = Array.from({ length: 8 }, (_, i) => `Sentence ${i + 1} says a little more.`).join(" ");
    const picture = { base64: jpeg(300).toString("base64"), contentType: "image/jpeg", width: 1200, height: 900 };
    const fitting = {
      ...issue,
      happenings: [
        { ...issue.happenings[0]!, blurb: middling },
        { ...issue.happenings[1]!, blurb: long },
        { ...issue.happenings[2]!, blurb: "A run." },
        issue.happenings[3]!,
      ],
    };
    const asked: { id: string; crop: { x: number; y: number; w: number; h: number } }[] = [];
    const cropper = async (pictures: readonly { id: string; image: { width: number }; crop: { x: number; y: number; w: number; h: number } }[]) => {
      for (const { id, crop } of pictures) asked.push({ id, crop });
      // The early one's crop made; the late one's not (as a canvas that could not decode it).
      return { early: { base64: jpeg(200).toString("base64"), contentType: "image/jpeg", width: 1000, height: 333 } };
    };
    const fitted = await fitIssue(fitting, { late: picture, early: picture, run: picture }, cropper);
    // The late one's crop was not given back: scaled, and said so.
    expect(fitted.counts).toEqual({ descriptionsCut: 1, picturesCroppedAtPrint: 2, picturesScaledAtPrint: 1 });
    expect(asked.map((a) => a.id).sort()).toEqual(["early", "late"]);
    const late = fitted.issue.happenings!.find((h) => h.id === "late")!;
    const early = fitted.issue.happenings!.find((h) => h.id === "early")!;
    expect(late.blurb).toBe(middling);
    expect(early.blurb!.endsWith("more.")).toBe(true);
    expect(long.startsWith(early.blurb!)).toBe(true);
    expect(early.blurb!.length).toBeLessThan(long.length);
    // Cropped by the cropper: its bytes, printed at the box fitAtPrint gave.
    expect(fitted.images.early).toMatchObject({ width: 1000, height: 333, printBox: { width: expect.closeTo(CONTENT.width, 1), height: expect.closeTo(CONTENT.width / 3, 1) } });
    // Not cropped: its own bytes, scaled to that height, narrower, its proportion kept.
    const scaled = fitted.images.late!;
    expect(scaled.base64).toBe(picture.base64);
    expect(scaled.printBox!.width / scaled.printBox!.height).toBeCloseTo(1200 / 900, 2);
    expect(scaled.printBox!.width).toBeLessThan(CONTENT.width);
    // A card that fits is untouched; the issue passed in is not changed.
    expect(fitted.images.run).toBe(picture);
    expect(fitting.happenings[1]!.blurb).toBe(long);
    // The doc prints each at its printBox.
    const xml = unzip(await issueDocx(fitted.issue, fitted.images, {}, SITE)).get("word/document.xml")!.toString("utf8");
    // In points, each within a pixel of its box and never over it: whole pixels rounded down (plan f27e411).
    const extents = [...xml.matchAll(/<wp:extent cx="(\d+)" cy="(\d+)"\/>/g)].map((m) => [Number(m[1]) / 12_700, Number(m[2]) / 12_700]);
    const printedAt = (box: { width: number; height: number }) =>
      extents.some(([w, h]) => w! <= box.width + 1e-6 && box.width - w! < 0.75 && h! <= box.height + 1e-6 && box.height - h! < 0.75);
    expect(printedAt(fitted.images.early!.printBox!)).toBe(true);
    expect(printedAt(scaled.printBox!)).toBe(true);
    // No cropper at all: both scaled, the counts the same.
    const bare = await fitIssue(fitting, { late: picture, early: picture }, null);
    expect(bare.counts).toEqual({ descriptionsCut: 1, picturesCroppedAtPrint: 2, picturesScaledAtPrint: 2 });
    expect(bare.images.early!.base64).toBe(picture.base64);
    // A cropper that fails is as none.
    const failed = await fitIssue(fitting, { early: picture }, async () => Promise.reject(new Error("no canvas")));
    expect(failed.images.early!.printBox!.width).toBeLessThan(CONTENT.width);
  });

  it("says where each card prints, as the doc built lays its pages out (plan ef71ef8)", async () => {
    const xml = unzip(await issueDocx(issue, {}, {}, SITE)).get("word/document.xml")!.toString("utf8");
    // A page each section of the document: its paragraphs end at its sectPr.
    const pages = xml.split(/<\/w:sectPr>/).slice(0, -1).map((chunk) => paragraphsOf(chunk));
    const layout = printedPages(issue);
    expect(layout.pages).toBe(pages.length);
    expect(layout.cards).toEqual([
      { page: 4, id: "early" },
      { page: 5, id: "late" },
      { page: 7, id: "run" },
      { page: 9, id: "gone" },
    ]);
    // Each card's page is the one carrying its time line; the front, key and section pages are not listed.
    const byId = new Map(issue.happenings.map((h) => [h.id, h]));
    for (const { page, id } of layout.cards) expect(pages[page - 1], id).toContain(byId.get(id)!.dayLabel);
    expect(pages[0]).toContain("welcome to this week's bmoreTGIF");
    for (const page of [3, 6, 8]) expect(pages[page - 1]).toContain("back to top");
  });

  it("says a weekend as the Review page does, from its Friday when the issue names no Sunday", () => {
    expect(weekendWords({ fri: "2026-11-06", sun: "2026-11-08" }, "2026-11-06")).toBe("Friday, November 6 – Sunday, November 8, 2026");
    expect(weekendWords(undefined, "2026-12-25")).toBe("Friday, December 25 – Sunday, December 27, 2026");
    expect(weekendWords({ fri: "2026-12-31" }, "2026-12-31")).toBe("Thursday, December 31 – Saturday, January 2, 2027");
  });

  it("lays the card out as card.ts budgets it: the picture's box, the type sizes, the line pitches as Google Docs honours them", async () => {
    const picture = { base64: jpeg(700).toString("base64"), contentType: "image/jpeg", width: 2000, height: 1000 };
    const files = unzip(await issueDocx(issue, { early: picture }, {}, SITE));
    const xml = files.get("word/document.xml")!.toString("utf8");
    const box = cardBudget({ width: 2000, height: 1000 }).imageBox!;
    const [, cx, cy] = /<wp:extent cx="(\d+)" cy="(\d+)"\/>/.exec(xml)!;
    // EMU: 12 700 a point; the box rounds to whole pixels.
    expect(Math.abs(Number(cx) / 12_700 - box.width)).toBeLessThan(1);
    expect(Math.abs(Number(cy) / 12_700 - box.height)).toBeLessThan(1);
    const paragraph = (needle: string) => [...xml.matchAll(/<w:p>[\s\S]*?<\/w:p>|<w:p [\s\S]*?<\/w:p>/g)].map((m) => m[0]).find((p) => p.includes(needle))!;
    const description = paragraph("An early one.");
    expect(description).toContain(`<w:sz w:val="${CARD_TYPE.descriptionPt * 2}"/>`);
    // Docs has no exact rule: it reads `line` as 240ths of its single line, 1.15 × the size (plan d8731ea: an "exact"
    // 420 printed 34.2 pt apart). So the description's 21 pt is 258 (21 / 19.55 × 240), auto; the gap after, points.
    const spacing = /<w:spacing [^>]*\/>/.exec(description)![0];
    expect(spacing).toContain('w:line="258"');
    expect(spacing).toContain('w:lineRule="auto"');
    expect(spacing).toContain(`w:after="${CARD_GAP_PT * 20}"`);
    expect((258 / 240) * 1.15 * CARD_TYPE.descriptionPt).toBeCloseTo(CARD_TYPE.descriptionLinePt, 1);
    const times = paragraph("Fri 6p (also Sat 6p)");
    expect(times).toContain(`<w:sz w:val="${CARD_TYPE.rowPt * 2}"/>`);
    expect(times).toMatch(/w:line="240" w:lineRule="auto"/);
    const rowOne = paragraph("centerstage.org");
    expect(rowOne).toContain(`<w:sz w:val="${CARD_TYPE.rowPt * 2}"/>`);
    // Rows 1 and 2, navigation (plan d14be3c): one tight block at the rows' 1.15 pitch, no space between them or after.
    expect(CARD_TYPE.rowLinePt).toBe(CARD_TYPE.rowPt * 1.15);
    for (const block of [rowOne, times]) {
      // 17.25 pt at 15 pt is Docs' own single line: 240.
      expect(block).toMatch(/w:line="240" w:lineRule="auto"/);
      expect(/<w:spacing [^>]*\/>/.exec(block)![0]).toContain('w:after="0"');
    }
    // The bar bound to the item before it: a no-break space before, a breaking one after; a wrapped line never opens with "|".
    expect(ROW_SEPARATOR).toBe("\u00a0| ");
    expect(rowOne).toContain("<w:t xml:space=\"preserve\">\u00a0| </w:t>");
    expect(files.get("word/styles.xml")!.toString("utf8")).toContain(`w:ascii="${CARD_TYPE.font}"`);
    // The band and the section page's title: 19 pt at 15 pt, 264. Nothing anywhere is asked "exact".
    const titled = [...xml.matchAll(/<w:p>[\s\S]*?<\/w:p>|<w:p [\s\S]*?<\/w:p>/g)].map((m) => m[0]).filter((p) => p.includes("multi-weekend happenings this weekend</w:t>") && !p.includes("w:hyperlink"));
    expect(titled).toHaveLength(2);
    for (const p of titled) expect(p).toMatch(/w:line="264" w:lineRule="auto"/);
    expect(xml).not.toContain('w:lineRule="exact"');
    expect(docsLine(CARD_TYPE.descriptionLinePt, CARD_TYPE.descriptionPt)).toEqual({ line: 258, lineRule: "auto" });
    expect(docsLine(CARD_TYPE.headingLinePt, CARD_TYPE.headingPt).line).toBe(264);
  });

  it("centres the front matter, the key and the section pages, as March's (plan d8731ea)", async () => {
    const xml = unzip(await issueDocx(issue, {}, {}, SITE)).get("word/document.xml")!.toString("utf8");
    const paragraphs = [...xml.matchAll(/<w:p>[\s\S]*?<\/w:p>|<w:p [\s\S]*?<\/w:p>/g)].map((m) => m[0]);
    const said = (needle: string) => paragraphs.find((p) => paragraphsOf(p).join("") === needle)!;
    for (const needle of [
      "welcome to this week's bmoreTGIF",
      "happiness rhymes with happening",
      "Friday, October 23 – Sunday, October 25, 2026",
      "subscription link: subscribe.example.org",
      "thank you sources! BmoreArt, City Paper, Visit Baltimore",
      "sold out maybe next time",
      "scroll down to see one happening per page",
      "[start time]",
      "closing soonest first",
      "back to top",
    ]) {
      expect(said(needle), needle).toContain('<w:jc w:val="center"/>');
      expect(said(needle), needle).toMatch(/w:lineRule="auto"/);
    }
    // A card's description stays as it was, set from the left.
    expect(said("An early one.")).not.toContain('<w:jc w:val="center"/>');
  });

  it("prints row 1 exactly as issue.json's row1 says, its order and labels, lower case: the owner's domain linking its own ticket page, the street last; never a mailing address", async () => {
    const withRow = {
      weekend: { fri: "2026-10-23" },
      sources: [],
      happenings: [
        {
          id: "own",
          start: "2026-10-23T19:00",
          section: "one-weekend",
          blurb: "Its own tickets.",
          dayLabel: "Fri 7p",
          primaryUrl: "https://everyman.example/show",
          ticketUrl: "https://everyman.example/tickets/show",
          place: { label: "Everyman Theatre", mapsUrl: "https://maps.google.com/?cid=5" },
          row1: [
            { label: "everyman.example", url: "https://everyman.example/tickets/show", kind: "tickets" },
            { label: "315 W Fayette St", url: "https://maps.google.com/?cid=5", kind: "place" },
          ],
          sources: [],
        },
        {
          id: "addressed",
          start: "2026-10-23T20:00",
          section: "one-weekend",
          blurb: "No place name.",
          dayLabel: "Fri 8p",
          primaryUrl: "https://hall.example/e",
          address: "100 N Charles St, Baltimore, MD 21201",
          place: { address: "100 N Charles St, Baltimore, MD 21201", mapsUrl: null },
          sources: [],
        },
      ],
    };
    const files = unzip(await issueDocx(withRow, {}, {}, SITE));
    const text = paragraphsOf(files.get("word/document.xml")!.toString("utf8"));
    // Not relabelled with place.label (plan d14be3c): collation's street address, as it ordered it.
    expect(text).toContain(row("everyman.example", "315 w fayette st"));
    expect(text.join(" ")).not.toContain("Everyman");
    expect(text).toContain("hall.example");
    expect(text.join(" ")).not.toContain("MD 21201");
    const rels = files.get("word/_rels/document.xml.rels")!.toString("utf8");
    expect(rels).toContain("https://everyman.example/tickets/show");
    expect(rels).not.toContain('Target="https://everyman.example/show"');
  });

  it("prints a kept trailer as row 1's fourth item, once, and nothing for a link that is not one (plan 289b728)", async () => {
    const card = (id: string, extra: Record<string, unknown>) => ({
      id,
      start: "2026-10-23T19:00",
      section: "one-weekend",
      blurb: `Card ${id}.`,
      dayLabel: "Fri 7p",
      row1: [
        { label: `${id}.example`, url: `https://${id}.example/e`, kind: "primary" },
        { label: "tix.example", url: "https://tix.example/e", kind: "tickets" },
        { label: "The Hall", url: "https://maps.google.com/?cid=9", kind: "place" },
      ],
      sources: [],
      ...extra,
    });
    const withTrailers = {
      weekend: { fri: "2026-10-23" },
      sources: [],
      happenings: [
        card("film", { trailer: { url: "https://www.youtube.com/watch?v=abc", title: "T", channel: null, views: null, human: null, from: "curator" } }),
        card("carried", { trailer: { url: "https://www.youtube.com/watch?v=def" }, row1: [{ label: "carried.example", url: "https://carried.example/e", kind: "primary" }, { label: "youtube", url: "https://www.youtube.com/watch?v=def", kind: "trailer" }] }),
        card("bad", { trailer: { url: "javascript:alert(1)" } }),
      ],
    };
    const files = unzip(await issueDocx(withTrailers, {}, {}, SITE));
    const text = paragraphsOf(files.get("word/document.xml")!.toString("utf8"));
    expect(text).toContain(row("film.example", "tix.example", "the hall", TRAILER_LABEL));
    expect(text).toContain(row("carried.example", "youtube"));
    expect(text).toContain(row("bad.example", "tix.example", "the hall"));
    const rels = files.get("word/_rels/document.xml.rels")!.toString("utf8");
    expect(rels).toContain("https://www.youtube.com/watch?v=abc");
    expect(rels.match(/watch\?v=def/g)).toHaveLength(1);
    expect(rels).not.toContain("javascript:");
  });

  it("puts each card's curators at its own page foot: the cached icon, else initials, a questionable one in grey", async () => {
    const files = unzip(await issueDocx(issue, {}, { bmoreart: PNG, baltimoreorg: PNG }, SITE));
    const footers = [...files.keys()].filter((name) => /^word\/footer\d+\.xml$/.test(name)).map((name) => files.get(name)!.toString("utf8"));
    const feet = footers.map((xml) => ({ text: paragraphsOf(xml).join(""), icons: (xml.match(/<pic:pic/g) ?? []).length, grey: xml.includes('w:val="808080"') }));
    // The two front pages', the three section pages', the four cards' (one empty), in some order.
    expect(feet).toHaveLength(9);
    // "late": BmoreArt's icon and City Paper's initials.
    expect(feet).toContainEqual({ text: "  CP", icons: 1, grey: false });
    // "early": BmoreArt's icon; Visit Baltimore questionable, its initials in grey though its icon is cached.
    expect(feet).toContainEqual({ text: "  VB", icons: 1, grey: true });
    // "run": the icons issue.json names.
    expect(feet).toContainEqual({ text: "CP", icons: 0, grey: false });
    expect([...files.keys()].filter((name) => /^word\/media\/.+\.png$/.test(name)).length).toBeGreaterThan(0);
  });

  it("links each mark to its curator's creditUrl, the icon or initials inside the link, and none without one (plan 9987ed3)", async () => {
    const credited = {
      ...issue,
      sources: [
        { ...issue.sources[0]!, creditUrl: "https://bmoreart.com/2026/10/weekend" },
        { ...issue.sources[1]!, creditUrl: "javascript:alert(1)" },
        { ...issue.sources[2]!, creditUrl: "https://baltimore.org/events" },
      ],
    };
    const files = unzip(await issueDocx(credited, {}, { bmoreart: PNG, baltimoreorg: PNG }, SITE));
    const footers = [...files.keys()].filter((name) => /^word\/footer\d+\.xml$/.test(name));
    const feet = footers.map((name) => {
      const xml = files.get(name)!.toString("utf8");
      const rels = files.get(name.replace("word/", "word/_rels/") + ".rels")?.toString("utf8") ?? "";
      const target = (id: string) => new RegExp(`Id="${id}"[^>]*Target="([^"]+)"`).exec(rels)?.[1] ?? new RegExp(`Target="([^"]+)"[^>]*Id="${id}"`).exec(rels)?.[1];
      const links = [...xml.matchAll(/<w:hyperlink [^>]*r:id="([^"]+)"[^>]*>([\s\S]*?)<\/w:hyperlink>/g)].map((m) => ({ url: target(m[1]!), icon: m[2]!.includes("<pic:pic"), text: paragraphsOf(`<w:p>${m[2]}</w:p>`).join(""), grey: m[2]!.includes('w:val="808080"') }));
      return { text: paragraphsOf(xml).join(""), links };
    });
    // "late": BmoreArt's icon linked; City Paper's initials unlinked (its creditUrl is not http(s)).
    expect(feet).toContainEqual({ text: "  CP", links: [{ url: "https://bmoreart.com/2026/10/weekend", icon: true, text: "", grey: false }] });
    // "early": Visit Baltimore questionable: its grey initials, linked.
    expect(feet).toContainEqual({ text: "  VB", links: [{ url: "https://bmoreart.com/2026/10/weekend", icon: true, text: "", grey: false }, { url: "https://baltimore.org/events", icon: false, text: "VB", grey: true }] });
    // "run": City Paper only, no link.
    expect(feet).toContainEqual({ text: "CP", links: [] });
    // The front page: the names link to the creditUrl, as the marks do; without one, no link at all (plan 9776bd8),
    // never the source's url. The name alone now: the marks stay in the cards' feet (plan d0d3afa).
    const rels = files.get("word/_rels/document.xml.rels")!.toString("utf8");
    expect(rels.match(/bmoreart\.com\/2026\/10\/weekend/g)).toHaveLength(1);
    expect(rels).not.toContain("https://citypaper.example/");
    expect(rels).not.toContain("javascript:");
    // Without creditUrl, as before: no mark is a link.
    const plain = unzip(await issueDocx(issue, {}, { bmoreart: PNG }, SITE));
    for (const name of [...plain.keys()].filter((n) => /^word\/footer\d+\.xml$/.test(n))) expect(plain.get(name)!.toString("utf8")).not.toContain("<w:hyperlink");
    // Nor any name in the key: the sources' urls are never its links.
    const plainRels = plain.get("word/_rels/document.xml.rels")!.toString("utf8");
    for (const url of ["https://bmoreart.com/", "https://citypaper.example/", "https://baltimore.org/"]) expect(plainRels).not.toContain(`Target="${url}"`);
  });

  it("reads the icons cached for the issue's sources only, PNGs only", () => {
    const dir = mkdtempSync(join(tmpdir(), "bmoretgif-icons-"));
    try {
      mkdirSync(join(dir, "icons"));
      writeFileSync(join(dir, "icons", "bmoreart.png"), PNG);
      writeFileSync(join(dir, "icons", "citypaper.png"), Buffer.from("<svg/>"));
      writeFileSync(join(dir, "icons", "other.png"), PNG);
      expect(Object.keys(readIcons(dir, issue))).toEqual(["bmoreart"]);
      expect(readIcons(join(dir, "nowhere"), issue)).toEqual({});
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/**
 * files.export's refusal as the client threw it on 6 November 2026 (doc 1fc3EeSd…, 12.9 MB): status 403, no
 * `errors` on the error, the reason in the answer's parsed body.
 */
const tooLarge = () =>
  Object.assign(new Error("Request failed with status code 403"), { status: 403, code: 403, errors: null, response: { status: 403, data: { error: { code: 403, errors: [{ reason: EXPORT_TOO_LARGE, domain: "global" }] } } } });

describe("Drive's reason, and the PDF past the export cap (plan 99b79c6)", () => {
  it("reads the reason from the error, or from its answer's body however the body came", () => {
    expect(driveReason(tooLarge())).toBe("exportSizeLimitExceeded");
    expect(driveReason({ errors: [{ reason: "notFound" }] })).toBe("notFound");
    const body = JSON.stringify({ error: { errors: [{ reason: "exportSizeLimitExceeded" }] } });
    expect(driveReason({ response: { data: body } })).toBe("exportSizeLimitExceeded");
    expect(driveReason({ response: { data: Buffer.from(body) } })).toBe("exportSizeLimitExceeded");
    expect(driveReason({ response: { data: new TextEncoder().encode(body).buffer } })).toBe("exportSizeLimitExceeded");
    for (const none of [null, new Error("x"), { response: { data: "<html>" } }, { response: { data: { error: {} } } }]) expect(driveReason(none)).toBeNull();
  });

  it("takes the export link only when files.export refuses the PDF as too large", async () => {
    const plain = standIn();
    expect(await exportPdf(plain.api, "d1")).toEqual({ pdf: Buffer.from("%PDF-1.7 fixture"), exported: "export" });
    expect(plain.calls.map((call) => call.op)).toEqual(["driveExport"]);
    const large = standIn({ driveExport: async () => Promise.reject(tooLarge()) });
    expect(await exportPdf(large.api, "d1")).toEqual({ pdf: Buffer.from("%PDF-1.7 by the link"), exported: "link" });
    expect(large.calls.map((call) => [call.op, ...call.args])).toEqual([
      ["driveExport", "d1", "application/pdf"],
      ["driveExportLink", "d1", "application/pdf"],
    ]);
    const forbidden = Object.assign(new Error("Request failed with status code 403"), { status: 403, response: { data: { error: { errors: [{ reason: "insufficientFilePermissions" }] } } } });
    const other = standIn({ driveExport: async () => Promise.reject(forbidden) });
    await expect(exportPdf(other.api, "d1")).rejects.toBe(forbidden);
    expect(other.calls.map((call) => call.op)).toEqual(["driveExport"]);
  });

  it("fetches the export link with the bearer on Google's host only, and says a refusal by its status, never the token", async () => {
    // The link files.get gave on 6 November 2026, its query a stand-in's.
    const link = "https://docs.google.com/feeds/download/documents/export/Export?id=doc&exportFormat=pdf";
    const sent: { url: string; authorization: string | null }[] = [];
    const answering = (status: number, type: string, body = "%PDF-1.7 by the link") =>
      (async (url: URL | RequestInfo, init?: RequestInit) => {
        sent.push({ url: String(url), authorization: new Headers(init?.headers).get("authorization") });
        return new Response(body, { status, headers: { "content-type": type } });
      }) as typeof fetch;
    const token = async () => "fixture-bearer";
    expect((await fetchExportLink(link, "application/pdf", token, answering(200, "application/pdf"))).toString()).toBe("%PDF-1.7 by the link");
    expect(sent).toEqual([{ url: link, authorization: "Bearer fixture-bearer" }]);
    for (const elsewhere of [undefined, null, "", "not a url", "http://docs.google.com/x", "https://docs.google.com.example.net/x", "https://example.com/?u=docs.google.com"]) {
      await expect(fetchExportLink(elsewhere, "application/pdf", token, answering(200, "application/pdf")), String(elsewhere)).rejects.toThrow("Drive gave no application/pdf export link");
    }
    expect(sent).toHaveLength(1);
    const refused = fetchExportLink(link, "application/pdf", token, answering(401, "text/html", "<html>"));
    await expect(refused).rejects.toMatchObject({ status: 401, message: "the export link answered 401" });
    await expect(fetchExportLink(link, "application/pdf", token, answering(200, "text/html", "<html>"))).rejects.toThrow("the export link answered text/html, not application/pdf");
    await expect(fetchExportLink(link, "application/pdf", async () => null, answering(200, "application/pdf"))).rejects.toThrow("the account gave no access token");
    const said = (await refused.catch((error: unknown) => error)) as Error & { status: number };
    expect(`${said.message} ${said.stack ?? ""} ${JSON.stringify(said)}`).not.toContain("fixture-bearer");
  });
});

describe("publishing to Drive", () => {
  const folderFind = (found: Record<string, string>) => async (query: string) => {
    for (const [name, id] of Object.entries(found)) if (query.includes(`name = '${name}'`) && query.includes("folder")) return [{ id, name }];
    if (query.includes("name = 'bmoreTGIF.example.org 20261023'")) return [{ id: "olddoc" }];
    if (query.includes("name = 'bmoreTGIF.example.org 20261023.pdf'")) return [{ id: "oldpdf" }];
    return [];
  };

  it("previews: the doc uploaded to convert into the private previews folder, its PDF exported, nothing published", async () => {
    const dir = weekendFolder({ h1: { bytes: jpeg(1000), width: 800, height: 600 } });
    const gog = fakeGog("preview", "token");
    try {
      const { api, calls } = standIn({ driveFind: folderFind({ "Weekend picks": "curates" }) });
      const c = context(gog, api);
      const preview: Previewed = await previewIssue(dir, "2026-10-23", c, null);
      expect(preview).toEqual({ docId: "new2", pdf: Buffer.from("%PDF-1.7 fixture"), pdfBytes: 16, exported: "export", images: 1, imagesDropped: 0, imageBytes: 1000, descriptionsCut: 0, picturesCroppedAtPrint: 0, picturesScaledAtPrint: 0, cards: [{ page: 4, id: "h1" }], printedPages: 6 });
      const creates = calls.filter((call) => call.op === "driveCreate").map((call) => call.args);
      expect(creates[0]![0]).toEqual({ name: PREVIEW_SUBFOLDER, mimeType: "application/vnd.google-apps.folder", parents: ["curates"] });
      expect(creates[1]![0]).toEqual({ name: "bmoreTGIF.example.org 20261023 (preview)", mimeType: "application/vnd.google-apps.document", parents: ["new1"] });
      expect((creates[1]![1] as { mimeType: string; body: Buffer }).mimeType).toBe("application/vnd.openxmlformats-officedocument.wordprocessingml.document");
      expect((creates[1]![1] as { body: Buffer }).body.subarray(0, 2).toString()).toBe("PK");
      expect(creates).toHaveLength(2);
      expect(calls.find((call) => call.op === "driveExport")!.args).toEqual(["new2", "application/pdf"]);
      expect(calls.some((call) => call.op === "driveTrash" || call.op === "driveMove")).toBe(false);
      expect(c.store.bmoretgifDriveFolder(`Weekend picks/${PREVIEW_SUBFOLDER}`)).toBe("new1");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("previews an issue whose PDF passes Drive's 10 MB export cap through the doc's export link (plan 99b79c6)", async () => {
    const dir = weekendFolder({ h1: { bytes: jpeg(1000), width: 800, height: 600 } });
    const gog = fakeGog("preview-link", "token");
    try {
      const { api, calls } = standIn({ driveFind: folderFind({ "Weekend picks": "curates" }), driveExport: async () => Promise.reject(tooLarge()) });
      const preview = await previewIssue(dir, "2026-10-23", context(gog, api), null);
      expect(preview).toMatchObject({ docId: "new2", pdf: Buffer.from("%PDF-1.7 by the link"), pdfBytes: 20, exported: "link" });
      expect(calls.find((call) => call.op === "driveExportLink")!.args).toEqual(["new2", "application/pdf"]);
      expect(calls.some((call) => call.op === "driveTrash")).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("trashes the doc a preview made when its PDF cannot be had, and says Drive's reason (plan 99b79c6)", async () => {
    const dir = weekendFolder({ h1: { bytes: jpeg(1000), width: 800, height: 600 } });
    const gog = fakeGog("preview-failed", "token");
    try {
      // As the night of 5 November, with no link to fall back on: the doc made, its export refused.
      const { api, calls } = standIn({ driveFind: folderFind({ "Weekend picks": "curates" }), driveExport: async () => Promise.reject(tooLarge()) });
      delete (api as Partial<GoogleApi>).driveExportLink;
      await expect(previewIssue(dir, "2026-10-23", context(gog, api), null)).rejects.toThrow("Drive answered 403 exportSizeLimitExceeded: Request failed with status code 403");
      expect(calls.filter((call) => call.op === "driveTrash").map((call) => call.args[0])).toEqual(["new2"]);
      // The link refused too: the doc trashed, the link's answer said.
      const linked = standIn({
        driveFind: folderFind({ "Weekend picks": "curates" }),
        driveExport: async () => Promise.reject(tooLarge()),
        driveExportLink: async () => Promise.reject(Object.assign(new Error("the export link answered 401"), { status: 401 })),
      });
      await expect(previewIssue(dir, "2026-10-23", context(gog, linked.api), null)).rejects.toThrow("Drive answered 401: the export link answered 401");
      expect(linked.calls.filter((call) => call.op === "driveTrash").map((call) => call.args[0])).toEqual(["new2"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("finds the weekend's preview docs in the previews folder, not trashed, for the clean-up", async () => {
    const gog = fakeGog("preview-docs", "token");
    const { api, calls } = standIn({ driveFind: folderFind({ "Weekend picks": "curates" }), driveList: async () => [{ id: "lost1" }, { id: "lost2" }] });
    const c = context(gog, api);
    c.store.setBmoretgifDriveFolder(`Weekend picks/${PREVIEW_SUBFOLDER}`, "previews");
    expect(await previewDocs(c, "2026-11-06")).toEqual(["lost1", "lost2"]);
    expect(calls.find((call) => call.op === "driveList")!.args).toEqual([
      "name = 'bmoreTGIF.example.org 20261106 (preview)' and mimeType = 'application/vnd.google-apps.document' and 'previews' in parents and trashed = false",
    ]);
    expect(calls.some((call) => call.op === "driveTrash" || call.op === "driveCreate")).toBe(false);
  });

  it("publishes a preview byte for byte: the last pair trashed, its doc moved and renamed, its very PDF bytes put in the subfolder", async () => {
    const gog = fakeGog("publish", "token");
    const { api, calls } = standIn({ driveFind: folderFind({ "Weekend picks": "curates" }) });
    const c = context(gog, api);
    c.store.setBmoretgifDriveFolder(`Weekend picks/${PREVIEW_SUBFOLDER}`, "previews");
    const bytes = Buffer.from("%PDF-1.7 the reviewed one");
    const published = await publishPreview("2026-10-23", c, { docId: "previewdoc", pdf: bytes });
    expect(published).toEqual({ docUrl: "https://docs.google.com/document/d/previewdoc/edit", pdfUrl: "https://drive.google.com/file/d/new2/view" });
    expect(calls.filter((call) => call.op === "driveTrash").map((call) => call.args[0])).toEqual(["olddoc", "oldpdf"]);
    expect(calls.find((call) => call.op === "driveMove")!.args).toEqual(["previewdoc", { name: "bmoreTGIF.example.org 20261023", addParent: "curates", removeParent: "previews" }]);
    const creates = calls.filter((call) => call.op === "driveCreate").map((call) => call.args);
    expect(creates[0]![0]).toEqual({ name: "bmoreTGIF.example.org", mimeType: "application/vnd.google-apps.folder", parents: ["curates"] });
    expect(creates[1]![0]).toEqual({ name: "bmoreTGIF.example.org 20261023.pdf", parents: ["new1"] });
    expect((creates[1]![1] as { body: Buffer }).body).toBe(bytes);
    // Nothing rendered again: no export, no new doc.
    expect(calls.some((call) => call.op === "driveExport")).toBe(false);
    // Trashed before the published pair is made.
    expect(calls.findIndex((call) => call.op === "driveTrash")).toBeLessThan(calls.findIndex((call) => call.op === "driveMove"));
    // A preview's own doc is never trashed as "the last one".
    const again = standIn({ driveFind: async (query: string) => (query.includes("20261023'") ? [{ id: "previewdoc" }] : (await folderFind({ "Weekend picks": "curates" })(query))) });
    await publishPreview("2026-10-23", context(gog, again.api, {}, c.store), { docId: "previewdoc", pdf: bytes });
    expect(again.calls.filter((call) => call.op === "driveTrash").map((call) => call.args[0])).toEqual(["oldpdf"]);
  });

  it("publishes in one step as a preview then its publish, and trashes previews no longer wanted", async () => {
    const dir = weekendFolder({ h1: { bytes: jpeg(1000), width: 800, height: 600 } });
    const gog = fakeGog("publish-both", "token");
    try {
      const { api, calls } = standIn({ driveFind: folderFind({ "Weekend picks": "curates" }) });
      const c = context(gog, api);
      const published: Published = await publishIssue(dir, "2026-10-23", c, null);
      expect(published).toEqual({ docUrl: "https://docs.google.com/document/d/new2/edit", pdfUrl: "https://drive.google.com/file/d/new4/view", images: 1, imagesDropped: 0, imageBytes: 1000 });
      expect(calls.find((call) => call.op === "driveMove")!.args[0]).toBe("new2");
      await trashPreviews(c, ["p1", "p2"]);
      await trashPreviews(c, []);
      expect(calls.filter((call) => call.op === "driveTrash").map((call) => call.args[0]).slice(-2)).toEqual(["p1", "p2"]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("asks for a kept folder by id, finds it again when it is gone, and refuses when the block's folder is missing", async () => {
    const dir = weekendFolder({});
    const gog = fakeGog("publish-kept", "token");
    try {
      const store = new Store(":memory:");
      store.setBmoretgifDriveFolder("Weekend picks", "curates");
      store.setBmoretgifDriveFolder("Weekend picks/bmoreTGIF.example.org", "gone");
      const { api, calls } = standIn({
        driveGet: async (id) => (id === "curates" ? { id } : { id, trashed: true }),
        driveFind: folderFind({ "bmoreTGIF.example.org": "pdfs" }),
      });
      await publishIssue(dir, "2026-10-23", context(gog, api, {}, store), null);
      expect(calls.filter((call) => call.op === "driveFind").some((call) => String(call.args[0]).includes("name = 'Weekend picks'"))).toBe(false);
      expect(store.bmoretgifDriveFolder("Weekend picks/bmoreTGIF.example.org")).toBe("pdfs");

      const nothing = standIn();
      const error = (await publishIssue(dir, "2026-10-23", context(gog, nothing.api), null).catch((e: GoogleError) => e)) as GoogleError;
      expect(error).toMatchObject({ kind: "refused", message: "there is no Drive folder named Weekend picks" });
      expect(nothing.calls.some((call) => call.op === "driveCreate")).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("says what Drive answered when it fails", async () => {
    const dir = weekendFolder({});
    const gog = fakeGog("publish-fail", "token");
    try {
      const { api } = standIn({ driveFind: async () => Promise.reject(Object.assign(new Error("Request had insufficient authentication scopes."), { status: 403 })) });
      const error = (await publishIssue(dir, "2026-10-23", context(gog, api), null).catch((e: GoogleError) => e)) as GoogleError;
      expect(error).toMatchObject({ kind: "refused", message: "Drive answered 403: Request had insufficient authentication scopes." });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("the publish and newsletters routes", () => {
  const TOKEN = "test-token-exampleppppppppppppppppp";
  let dir: string;
  let app: ReturnType<typeof buildApp>;
  let store: Store;
  let next: () => Promise<Published> = async () => ({ docUrl: "https://docs.google.com/d", pdfUrl: "https://drive.google.com/p", images: 3, imagesDropped: 1, imageBytes: 4096 });
  let mail: () => Promise<Newsletter[]> = async () => [{ subject: "S", date: "2026-10-20T12:00:00.000Z", from: "news@odette.example", html: "<p>ok</p>" }];

  beforeAll(async () => {
    dir = weekendFolder({ h1: { bytes: jpeg(100), width: 10, height: 10 } });
    const configFile = join(dir, "profiles.yaml");
    writeFileSync(configFile, configYaml((doc: any) => (doc.readers = ["reader@example.com"])));
    const configStore = new ConfigStore(configFile);
    await configStore.load();
    store = new Store(":memory:");
    const registry = new Registry({ config: configStore.current.config, store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE });
    const schedule = () => ({ enabled: true, hour: 4, timezone: "America/New_York" });
    const runner = new BmoretgifRunner({ registry, schedule, assemble: async () => ({ counts: {} }) });
    app = buildApp({
      logger: pino({ level: "silent" }),
      configStore,
      registry,
      token: TOKEN,
      version: "0.1.0",
      build: "test",
      startedAt: new Date(),
      whois: async () => null,
      bmoretgif: { registry, runner, schedule, dir, publish: () => next(), newsletters: () => mail() },
    });
    await app.ready();
  });
  afterAll(async () => {
    await app.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const post = (url: string, headers: Record<string, string>, payload: object = {}) => app.inject({ method: "POST", url, headers, payload });
  const bearer = { authorization: `Bearer ${TOKEN}` };
  const reader = { "x-forwarded-for": "100.84.65.35", "tailscale-user-login": "reader@example.com" };

  it("publishes only an assembled issue, stores both addresses on its run, and says so", async () => {
    expect((await post("/api/bmoretgif/publish", bearer)).statusCode).toBe(404);
    const id = store.startBmoretgifRun("2026-10-23", "assemble");
    store.finishBmoretgifRun(id, { state: "ok", counts: {} });
    const response = await post("/api/bmoretgif/publish", bearer);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ friday: "2026-10-23", docUrl: "https://docs.google.com/d", pdfUrl: "https://drive.google.com/p" });
    expect(store.latestBmoretgifRun("2026-10-23")).toMatchObject({ doc_url: "https://docs.google.com/d", pdf_url: "https://drive.google.com/p" });
    const event = store.recentEvents(10).find((e) => e.type === "bmoretgif.published")!;
    expect(event.msg).toBe("2026-10-23: 3 image(s), 4096 bytes, 1 dropped for size");
  });

  it("answers what Google said when publishing fails, 503 when it is not configured, and refuses a reader and a bad Friday", async () => {
    next = async () => {
      throw new GoogleError("there is no Drive folder named Weekend picks", "refused");
    };
    const failed = await post("/api/bmoretgif/publish", bearer);
    expect(failed.statusCode).toBe(502);
    expect(failed.json()).toMatchObject({ error: "refused", message: "there is no Drive folder named Weekend picks" });
    next = async () => {
      throw new GoogleError("there is no google block (account, gog_bin) in the bmoretgif config", "not_configured");
    };
    expect((await post("/api/bmoretgif/publish", bearer)).statusCode).toBe(503);
    forgetIdentities();
    expect((await post("/api/bmoretgif/publish", reader)).statusCode).toBe(401);
    expect((await post("/api/bmoretgif/publish", bearer, { friday: "../x" })).statusCode).toBe(400);
  });

  it("sends a reader the issue without a local path, and the owner with them, for the image control (plan 22e71a2)", async () => {
    if (!store.latestOkBmoretgifRun("2026-10-23")) store.finishBmoretgifRun(store.startBmoretgifRun("2026-10-23", "assemble"), { state: "ok", counts: {} });
    const file = join(dir, "2026-10-23", "issue.json");
    const issue = JSON.parse(readFileSync(file, "utf8"));
    const candidate = join(dir, "2026-10-23", "candidates", "h1-2.jpg");
    issue.happenings[0].candidates = [{ path: candidate, width: 10, height: 10, from: "secondary", source: "bmoreart" }];
    issue.excluded = [{ id: "2026-10-24-left", title: "Left", reason: "standing", why: "w", candidates: [{ path: candidate }] }];
    writeFileSync(file, JSON.stringify(issue));
    forgetIdentities();
    const asReader = await app.inject({ method: "GET", url: "/api/bmoretgif", headers: reader });
    expect(asReader.statusCode).toBe(200);
    expect(asReader.json().operator).toBe(false);
    expect(asReader.body).not.toContain(dir);
    expect(asReader.body).not.toContain("images/h1.jpg");
    expect(asReader.json().issue.happenings[0]).toMatchObject({ id: "h1", image: { width: 10, height: 10 } });
    expect(asReader.json().issue.happenings[0]).not.toHaveProperty("candidates");
    expect(asReader.json().issue.excluded).toEqual([{ id: "2026-10-24-left", title: "Left", reason: "standing", why: "w" }]);
    const asOperator = await app.inject({ method: "GET", url: "/api/bmoretgif", headers: bearer });
    expect(asOperator.json().operator).toBe(true);
    expect(asOperator.json().issue.happenings[0].candidates[0].path).toBe(candidate);
    expect(asOperator.json().issue.happenings[0].image.path).toBe("images/h1.jpg");
  });

  it("reads a newsletter source for the owner: how many, when and how large, never the mail", async () => {
    const response = await post("/api/bmoretgif/newsletters", bearer, { source: "odetteramos", days: 14 });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ source: "odetteramos", days: 14, messages: [{ date: "2026-10-20T12:00:00.000Z", htmlBytes: 9 }] });
    expect(response.body).not.toContain("<p>ok</p>");
    expect((await post("/api/bmoretgif/newsletters", bearer, { days: 7 })).statusCode).toBe(400);
    expect((await post("/api/bmoretgif/newsletters", bearer, { source: "odetteramos", days: 90 })).statusCode).toBe(400);
    expect((await post("/api/bmoretgif/newsletters", reader, { source: "odetteramos" })).statusCode).toBe(401);
    mail = async () => {
      throw new GoogleError("no newsletter sender is listed for odetteramos", "not_configured");
    };
    expect((await post("/api/bmoretgif/newsletters", bearer, { source: "odetteramos" })).json()).toMatchObject({ error: "not_configured" });
  });
});

describe("the block", () => {
  it("names gog's account and binary, the newsletters' senders, and still loads a config with the retired bridge keys", () => {
    const block = blockWith({ account: "Operator@Example.com" }, { newsletters: [{ source: "odetteramos", from: "News@Odette.Example" }], bridge_url: "env:BMORETGIF_BRIDGE_URL" });
    expect(block.google).toEqual({ account: "operator@example.com", gog_bin: defaultGogBin(process.platform, homedir()) });
    expect(block.newsletters).toEqual([{ source: "odetteramos", from: "news@odette.example" }]);
    expect(blockWith(undefined).google).toBeUndefined();
  });
});
