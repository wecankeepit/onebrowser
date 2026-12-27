// Card u2 (plan 65e29de): files into a seat — the checks on the bytes, the turn's own folder, the request's `files`,
// the published `takes`, and the stream's rule on file_upload.
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { checkFacts, checkFile, copyScanned, extOf, factsOf, factsOfFile, fileFacts, FileTooLarge, imageMime, kindOf, removeFiles, sweepFiles, writeFiles, type SeatFileClaim } from "../src/seats/files.ts";
import { seatRequestFrom } from "../src/api/seats.ts";
import { FILE_CAPS, FILE_KINDS, fileCapOf, SITE_RULES, TAKES_NOTE, takesOf, temporaryTakes, totalCapOf, withLimits, type SeatCatalog } from "../src/seats/catalog.ts";
import { BrowseStream } from "../src/browse/stream.ts";

/** A plain circle of our own, 16 by 16, as the hand checks used. */
function circle(): Buffer {
  const crc = (b: Buffer) => {
    let c = ~0;
    for (const x of b) {
      c ^= x;
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return ~c >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc(body));
    return Buffer.concat([len, body, sum]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(16, 0);
  ihdr.writeUInt32BE(16, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const rows: number[] = [];
  for (let y = 0; y < 16; y++) {
    rows.push(0);
    for (let x = 0; x < 16; x++) rows.push(...((x - 7.5) ** 2 + (y - 7.5) ** 2 <= 36 ? [30, 90, 200] : [255, 255, 255]));
  }
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", ihdr), chunk("IDAT", deflateSync(Buffer.from(rows))), chunk("IEND", Buffer.alloc(0))]);
}

const PNG = circle();
const SUM = createHash("sha256").update(PNG).digest("hex");
const claim = (over: Partial<SeatFileClaim> = {}): SeatFileClaim => ({ n: 1, kind: "image", mime: "image/png", bytes: PNG.length, sha256: SUM, name: "circle.png", path: "bridge-outbox/owner/req-1/1", ...over });

let dir: string;
beforeEach(() => (dir = mkdtempSync(join(tmpdir(), "seat-files-"))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("a file's bytes against its claim", () => {
  it("knows the image types by their first bytes", () => {
    expect(imageMime(PNG)).toBe("image/png");
    expect(imageMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(imageMime(Buffer.from("RIFF0000WEBPVP8 ", "latin1"))).toBe("image/webp");
    expect(imageMime(Buffer.from("GIF89a", "latin1"))).toBe("image/gif");
    expect(imageMime(Buffer.from("hello"))).toBeNull();
  });

  it("holds when the length, the sum and the type agree; else says which, by n", () => {
    expect(checkFile(claim(), PNG)).toBeNull();
    expect(checkFile(claim({ bytes: PNG.length + 1 }), PNG)).toEqual({ kind: "hash", detail: `file 1 is ${PNG.length} bytes, not the ${PNG.length + 1} its request says` });
    expect(checkFile(claim({ sha256: "0".repeat(64) }), PNG)).toEqual({ kind: "hash", detail: "file 1's sha256 is not the one its request says" });
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2]);
    expect(checkFile(claim({ n: 2, bytes: jpeg.length, sha256: createHash("sha256").update(jpeg).digest("hex") }), jpeg)).toEqual({ kind: "type", detail: "file 2's bytes are image/jpeg, not the image/png its request says" });
  });
});

describe("the turn's own folder", () => {
  it("is 0700 with its parent, holds each file as <n>.<ext>, and goes when removed or swept", () => {
    const root = join(dir, "root");
    const { dir: turn, files } = writeFiles([{ claim: claim(), data: PNG }], root);
    expect(statSync(root).mode & 0o777).toBe(0o700);
    expect(statSync(turn).mode & 0o777).toBe(0o700);
    expect(readdirSync(turn)).toEqual(["1.png"]);
    expect(files).toEqual([{ n: 1, kind: "image", mime: "image/png", bytes: PNG.length, sha256: SUM, file: join(turn, "1.png") }]);
    // Records keep n, kind, bytes and sha256; never the name.
    expect(fileFacts(files)).toBe(`1 image ${PNG.length} bytes sha256 ${SUM}`);
    expect(fileFacts(files)).not.toContain("circle");
    removeFiles(turn);
    expect(existsSync(turn)).toBe(false);
    writeFiles([{ claim: claim(), data: PNG }], root);
    sweepFiles(root);
    // A dead turn's folder goes; the folder holding them stays (the local-in folder is in it, card x3).
    expect(readdirSync(root)).toEqual([]);
  });
});

describe("a file streamed past, not held (card x4)", () => {
  let work: string;
  beforeEach(() => void (work = mkdtempSync(join(tmpdir(), "seat-stream-"))));
  afterEach(() => rmSync(work, { recursive: true, force: true }));
  const put = (name: string, data: Buffer) => {
    const file = join(work, name);
    writeFileSync(file, data);
    return file;
  };
  const claimFor = (mime: string, data: Buffer): SeatFileClaim => ({ n: 1, kind: kindOf(mime), mime, bytes: data.length, sha256: createHash("sha256").update(data).digest("hex"), name: "f", path: "p" });
  // Bigger than the read stream's 64 KiB chunk, so the scan sees several pieces.
  const BIG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(300_000, 7)]);

  it("copies with the length, sum and head the whole bytes show, and the file is the same", async () => {
    const dest = join(work, "out.png");
    const facts = await copyScanned(put("in.png", BIG), dest, { mime: "image/png" }, BIG.length);
    expect(facts).toMatchObject({ bytes: BIG.length, sha256: factsOf(BIG).sha256 });
    expect(facts.head.equals(BIG.subarray(0, 16))).toBe(true);
    expect(readFileSync(dest).equals(BIG)).toBe(true);
    expect(statSync(dest).mode & 0o777).toBe(0o600);
    expect(checkFacts(claimFor("image/png", BIG), facts)).toBeNull();
  });

  it("ends past its limit with FileTooLarge and no partial file", async () => {
    const dest = join(work, "out.bin");
    await expect(copyScanned(put("in.bin", BIG), dest, { mime: "application/octet-stream" }, BIG.length - 1)).rejects.toBeInstanceOf(FileTooLarge);
    expect(existsSync(dest)).toBe(false);
  });

  it("reads a text kind's UTF-8 across the pieces: a character split between two is whole, a bad byte or a NUL is not text", async () => {
    // "é" is two bytes; put it across the 64 KiB boundary.
    const split = Buffer.concat([Buffer.alloc(65_535, 0x61), Buffer.from("é"), Buffer.alloc(1_000, 0x62)]);
    expect((await copyScanned(put("a.txt", split), join(work, "a.out"), { mime: "text/plain" }, split.length)).textOk).toBe(true);
    const bad = Buffer.concat([Buffer.alloc(70_000, 0x61), Buffer.from([0xc3, 0x28]), Buffer.alloc(10, 0x62)]);
    const badFacts = await copyScanned(put("b.txt", bad), join(work, "b.out"), { mime: "text/plain" }, bad.length);
    expect(badFacts.textOk).toBe(false);
    expect(checkFacts(claimFor("text/plain", bad), badFacts)).toMatchObject({ kind: "type" });
    const nul = Buffer.concat([Buffer.alloc(70_000, 0x61), Buffer.from([0]), Buffer.alloc(10, 0x62)]);
    expect((await copyScanned(put("c.txt", nul), join(work, "c.out"), { mime: "text/plain" }, nul.length)).textOk).toBe(false);
    // A cut character at the very end is not text either.
    const cut = Buffer.concat([Buffer.alloc(10, 0x61), Buffer.from([0xc3])]);
    expect((await copyScanned(put("d.txt", cut), join(work, "d.out"), { mime: "text/plain" }, cut.length)).textOk).toBe(false);
  });

  it("agrees with the whole-bytes check for every kind: factsOfFile reads the head, and a text kind's pass", async () => {
    for (const [mime, data] of [["image/png", BIG], ["application/pdf", Buffer.from("%PDF-1.7 hello")], ["application/pdf", Buffer.from("not a pdf")], ["text/plain", Buffer.from("fine ünï")], ["text/plain", Buffer.from([0xff, 0xfe])], ["video/mp4", Buffer.alloc(100, 1)]] as const) {
      const claim = claimFor(mime, data);
      const file = put("x", data);
      const known = factsOf(data);
      const facts = await factsOfFile(file, claim, { bytes: known.bytes, sha256: known.sha256 });
      expect(checkFacts(claim, facts), mime).toEqual(checkFile(claim, data));
    }
  });

  it("refuses a wrong length or sum from the facts, as from the bytes, and a claim's image type by the head alone", () => {
    const facts = factsOf(BIG);
    expect(checkFacts({ ...claimFor("image/png", BIG), bytes: BIG.length + 1 }, facts)).toMatchObject({ kind: "hash" });
    expect(checkFacts({ ...claimFor("image/png", BIG), sha256: "0".repeat(64) }, facts)).toMatchObject({ kind: "hash" });
    expect(checkFacts({ ...claimFor("image/jpeg", BIG) }, facts)).toMatchObject({ kind: "type" });
  });
});

describe("the caps by site and kind (card x4)", () => {
  it("gives gemini's chat a video or audio file 400 MB, and every other site, mode and kind FILE_CAPS", () => {
    const MB = 1024 * 1024;
    expect(fileCapOf("gemini.google.com", "chat", "video")).toBe(400 * MB);
    expect(fileCapOf("gemini.google.com", "chat", "audio")).toBe(400 * MB);
    expect(fileCapOf("gemini.google.com", "chat", "image")).toBe(50 * MB);
    expect(fileCapOf("gemini.google.com", "chat", "text")).toBe(50 * MB);
    expect(fileCapOf("gemini.google.com", "task", "video")).toBe(50 * MB);
    expect(fileCapOf("chatgpt.com", "chat", "video")).toBe(50 * MB);
    expect(fileCapOf("claude.ai", "chat", "audio")).toBe(50 * MB);
  });

  it("lets a request carrying one total as much as that cap, and any other FILE_CAPS.total", () => {
    const MB = 1024 * 1024;
    expect(totalCapOf("gemini.google.com", "chat", ["video"])).toBe(400 * MB);
    expect(totalCapOf("gemini.google.com", "chat", ["image", "audio"])).toBe(400 * MB);
    expect(totalCapOf("gemini.google.com", "chat", ["image", "text"])).toBe(200 * MB);
    expect(totalCapOf("chatgpt.com", "chat", ["video"])).toBe(200 * MB);
  });
});

describe("a request's files", () => {
  const body = (files: unknown) => ({ site: "gemini.google.com", mode: "chat", input: [{ role: "user", content: "What shape?" }], files });

  it("are read in order, n counting from 1, the sum in lower case", () => {
    const asked = seatRequestFrom(body([{ ...claim(), sha256: SUM.toUpperCase() }]));
    expect(typeof asked).toBe("object");
    expect((asked as { files: unknown }).files).toEqual([claim()]);
    expect(seatRequestFrom(body([]))).not.toHaveProperty("files");
  });

  it("refuses a list out of order or short of a fact", () => {
    expect(seatRequestFrom(body([claim({ n: 2 })]))).toBe('"files" item 1 must have n 1: n counts from 1, in order');
    expect(seatRequestFrom(body([{ ...claim(), mime: "" }]))).toBe('"files" item 1\'s "mime" must be a non-empty string');
    expect(seatRequestFrom(body([claim({ bytes: 0 })]))).toBe('"files" item 1\'s "bytes" must be a whole number above 0');
    expect(seatRequestFrom(body([claim({ sha256: "abc" })]))).toBe('"files" item 1\'s "sha256" must be 64 hex digits');
    expect(seatRequestFrom(body("x"))).toBe('"files" must be a list of {n, kind, mime, bytes, sha256, name, path}');
  });

  it("takes the bytes inline on the local route only", () => {
    const inline = [{ ...claim(), data_base64: PNG.toString("base64") }];
    expect(seatRequestFrom(body(inline))).toBe('"files" item 1\'s "data_base64" is the local route\'s only');
    const asked = seatRequestFrom(body(inline), Date.now(), { local: true }) as { files: SeatFileClaim[] };
    expect(asked.files[0]!.data!.equals(PNG)).toBe(true);
  });
});

describe("what a mode's upload takes, as published", () => {
  const catalog = (site: SeatCatalog["site"]): SeatCatalog => ({ site, readAt: "2026-11-12T19:00:00.000Z", plan: "Pro", temporaryChat: null, memory: null, modes: [{ id: "chat", label: "Chat", via: ["Chat"], address: null, effort: null, tools: [], models: [] }], levels: {} }) as unknown as SeatCatalog;

  const MB50 = 50 * 1024 * 1024;
  it("is published for the chats our file turns measured (turns 106 to 109), and none on claude.ai until one has", () => {
    // Turns 126 and 127 (17 November): a .txt and a .pdf in one request on chatgpt.com, both chats.
    // Card S3 (14 December), turns 360 and 361: 12 JPEGs at once, read right in order, so count 12; no `mimes` (S3b: webp stays listed).
    // Card V1 (16 December, the owner's ask): video joins, at the ordinary cap; the first file turn measures it.
    expect(takesOf("chatgpt.com", "chat")).toEqual({ kinds: ["image", "pdf", "text", "video"], count: 12, bytes: MB50, chats: ["temporary", "ordinary"], note: TAKES_NOTE });
    // gemini tries png, jpeg and webp (D1); it publishes what a turn of ours has carried.
    // Turns 136 to 139: image and text in both chats (pdf in the temporary chat only), png and jpeg.
    // Card x4 (7 December): video in both chats (turns 329 to 331), with its own cap; audio takes the cap but is not a kind carried yet.
    // Card S3 (14 December), turns 355 to 358: 10 files in both chats; the 11th never shows in the box.
    expect(takesOf("gemini.google.com", "chat")).toEqual({ kinds: ["image", "text", "audio", "video"], count: 10, bytes: MB50, chats: ["temporary", "ordinary"], mimes: ["image/png", "image/jpeg"], bytesByKind: { video: 419430400, audio: 419430400 }, videoSeconds: 3600, hears: ["video", "audio"], note: TAKES_NOTE });
    // bytesByKind is gemini's alone: no other site's takes carries one.
    expect(takesOf("chatgpt.com", "chat")).not.toHaveProperty("bytesByKind");
    expect(takesOf("claude.ai", "chat")).not.toHaveProperty("bytesByKind");
    expect(takesOf("chatgpt.com", "work")).toBeNull();
    // Turn 131 (17 November): our circle in an ordinary chat on claude.ai.
    // Card S4 (turn 364): 12 JPEG stills in an ordinary chat, read right and in order; no `mimes` (webp stays listed).
    // Card V4 (16 December), turn 386: an audio file in an ordinary chat, its words returned by the sandbox's speech-to-text; temporary chats take pdf and text only, unmeasured.
    expect(takesOf("claude.ai", "chat")).toEqual({ kinds: ["image", "audio"], count: 12, bytes: MB50, chats: ["ordinary"], hears: ["audio"], note: TAKES_NOTE });
    expect(withLimits(catalog("chatgpt.com"), null).modes[0]!.takes).toMatchObject({ chats: ["temporary", "ordinary"] });
    expect(TAKES_NOTE).toContain("bytes is our cap");
  });

  it("takes a video on chatgpt.com's chat at the ordinary cap, in both chats, with no cut, no video limit and no cap of its own (card V1)", () => {
    const takes = takesOf("chatgpt.com", "chat")!;
    expect(takes.kinds).toContain("video");
    expect(takes.chats).toEqual(["temporary", "ordinary"]);
    expect(takes.bytes).toBe(FILE_CAPS.bytes);
    expect(takes).not.toHaveProperty("bytesByKind");
    expect(takes).not.toHaveProperty("videoSeconds");
    expect(fileCapOf("chatgpt.com", "chat", "video")).toBe(FILE_CAPS.bytes);
    expect(totalCapOf("chatgpt.com", "chat", ["video", "image"])).toBe(FILE_CAPS.total);
    for (const mime of ["video/mp4", "video/quicktime", "video/webm"]) {
      expect(kindOf(mime)).toBe("video");
      expect(temporaryTakes("chatgpt.com", "chat", [{ kind: "video", mime }])).toBe(true);
    }
    // gemini keeps its own: the larger cap, the cut and the limit are not chatgpt.com's.
    expect(fileCapOf("gemini.google.com", "chat", "video")).toBeGreaterThan(FILE_CAPS.bytes);
    // Audio is not published there (card V4, turn 384: opened, no words returned).
    expect(takes.kinds).not.toContain("audio");
  });

  it("publishes `hears` only where a turn measured the spoken words coming back: gemini's chat video and audio, claude.ai's ordinary chat audio, chatgpt.com none (cards V3, V4)", () => {
    // Turns 331, 339 and 340 quoted the spoken words right on gemini (video), turn 385 for audio; turn 386 on claude.ai by its sandbox's speech-to-text.
    // Turns 382 to 384 on chatgpt.com saw the video and opened the audio and returned no words.
    expect(takesOf("gemini.google.com", "chat")).toHaveProperty("hears", ["video", "audio"]);
    expect(takesOf("claude.ai", "chat")).toHaveProperty("hears", ["audio"]);
    expect(takesOf("claude.ai", "chat")!.chats).toEqual(["ordinary"]);
    expect(takesOf("chatgpt.com", "chat")).not.toHaveProperty("hears");
    expect(takesOf("chatgpt.com", "chat")!.kinds).not.toContain("audio");
    // Only where set, as videoSeconds is: a rule with no (or an empty) list publishes nothing, and the published list is a copy.
    const rules = SITE_RULES["chatgpt.com"].files as unknown as { hears?: readonly string[] };
    try {
      rules.hears = [];
      expect(takesOf("chatgpt.com", "chat")).not.toHaveProperty("hears");
      rules.hears = ["video"];
      const takes = takesOf("chatgpt.com", "chat")!;
      expect(takes.hears).toEqual(["video"]);
      takes.hears!.push("audio");
      expect(takesOf("chatgpt.com", "chat")!.hears).toEqual(["video"]);
    } finally {
      delete rules.hears;
    }
    expect(takesOf("chatgpt.com", "chat")).not.toHaveProperty("hears");
    // Every kind it names is a kind the mode takes.
    for (const site of ["gemini.google.com", "chatgpt.com", "claude.ai"] as const) {
      const takes = takesOf(site, "chat")!;
      for (const kind of takes.hears ?? []) expect(takes.kinds).toContain(kind);
    }
  });

  it("lists only the kinds carried in every measured chat, the most files carried, and mimes only for images", () => {
    const rules = SITE_RULES["chatgpt.com"].files as unknown as { measured: Record<string, readonly string[]>; count: number };
    const before = { measured: rules.measured, count: rules.count };
    rules.measured = { temporary: ["image", "pdf", "text"], ordinary: ["image", "text"] };
    rules.count = 2;
    try {
      expect(takesOf("chatgpt.com", "chat")).toEqual({ kinds: ["image", "text"], count: 2, bytes: MB50, chats: ["temporary", "ordinary"], note: TAKES_NOTE });
      rules.measured = { temporary: ["pdf"] };
      expect(takesOf("chatgpt.com", "chat")).toEqual({ kinds: ["pdf"], count: 2, bytes: MB50, chats: ["temporary"], note: TAKES_NOTE });
    } finally {
      rules.measured = before.measured;
      rules.count = before.count;
    }
    const gemini = SITE_RULES["gemini.google.com"].files as unknown as { measured: Record<string, readonly string[]> };
    const was = gemini.measured;
    gemini.measured = { temporary: ["text"] };
    try {
      // No image among the kinds: no `mimes` (plan 964fed4's are image types).
      // Card V3: and no `hears`, since video is not among the kinds it takes there.
      expect(takesOf("gemini.google.com", "chat")).toEqual({ kinds: ["text"], count: 10, bytes: MB50, chats: ["temporary"], bytesByKind: { video: 419430400, audio: 419430400 }, videoSeconds: 3600, note: TAKES_NOTE });
    } finally {
      gemini.measured = was;
    }
  });

  it("is tried where the site's rules say: paste on gemini, the page's input elsewhere, no image in claude.ai's incognito", () => {
    expect(SITE_RULES["gemini.google.com"].files).toMatchObject({ way: "paste", mode: "chat", mimes: ["image/png", "image/jpeg", "image/webp"], measuredMimes: ["image/png", "image/jpeg"] });
    expect(SITE_RULES["chatgpt.com"].files).toMatchObject({ way: "input", mode: "chat", chats: { temporary: FILE_KINDS, ordinary: FILE_KINDS }, mimes: ["image/png", "image/jpeg", "image/webp"] });
    expect(SITE_RULES["claude.ai"].files).toMatchObject({ way: "input", mode: "chat", chats: { ordinary: FILE_KINDS, temporary: ["pdf", "text"] } });
    expect(FILE_CAPS).toEqual({ count: 20, bytes: MB50, total: 200 * 1024 * 1024 });
  });
});

describe("a file's kind, name and checks by kind (card f1, plan c4e6864)", () => {
  const of = (data: Buffer, mime: string, n = 1): SeatFileClaim => ({ n, kind: kindOf(mime), mime, bytes: data.length, sha256: createHash("sha256").update(data).digest("hex"), name: "x", path: "p" });

  it("takes the kind from the type, an SVG as text", () => {
    expect(["image/png", "image/svg+xml", "application/pdf", "text/plain", "application/json", "text/csv; charset=utf-8", "audio/mpeg", "video/mp4", "application/zip"].map(kindOf)).toEqual(["image", "text", "pdf", "text", "text", "text", "audio", "video", "binary"]);
  });

  it("names a file by the claim's plain extension, else its type's", () => {
    expect(extOf({ name: "Report.PDF", mime: "application/pdf" })).toBe("pdf");
    expect(extOf({ name: "notes", mime: "text/markdown" })).toBe("md");
    expect(extOf({ name: "x.tar.gz-but-long-ext", mime: "application/gzip" })).toBe("bin");
    expect(extOf({ name: "data.csv", mime: "text/plain" })).toBe("csv");
  });

  it("checks a pdf by its first bytes and text as UTF-8 without NUL; audio, video and binary by length and sum only", () => {
    const pdf = Buffer.from("%PDF-1.4\n%ours\n");
    expect(checkFile(of(pdf, "application/pdf"), pdf)).toBeNull();
    const notPdf = Buffer.from("hello");
    expect(checkFile(of(notPdf, "application/pdf"), notPdf)).toMatchObject({ kind: "type" });
    const text = Buffer.from("a small text of ours, with é\n");
    expect(checkFile(of(text, "text/plain"), text)).toBeNull();
    const nul = Buffer.from([0x61, 0x00, 0x62]);
    expect(checkFile(of(nul, "text/plain"), nul)).toMatchObject({ kind: "type" });
    const bad = Buffer.from([0xc3, 0x28]);
    expect(checkFile(of(bad, "text/csv"), bad)).toMatchObject({ kind: "type" });
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>');
    expect(checkFile(of(svg, "image/svg+xml"), svg)).toBeNull();
    const any = Buffer.from([1, 2, 3, 0, 255]);
    expect(checkFile(of(any, "audio/mpeg"), any)).toBeNull();
    expect(checkFile(of(any, "application/zip"), any)).toBeNull();
  });
});

describe("the stream's rule on file_upload", () => {
  const DEVICE = "0b5e0000-0000-4000-8000-00000000b001";
  let ids = 0;
  const use = (name: string, input: object) => JSON.stringify({ type: "assistant", message: { role: "assistant", content: [{ type: "tool_use", id: `toolu_${++ids}`, name: `mcp__claude-in-chrome__${name}`, input } ] } });
  const result = (text: string, error = false) => JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "tool_result", tool_use_id: `toolu_${ids}`, ...(error ? { is_error: true } : {}), content: [{ type: "text", text }] }] } });
  const ready = (uploads?: () => readonly string[]) => {
    const reader = new BrowseStream({ devices: [DEVICE], hosts: ["chatgpt.com"], maxSteps: 20, ...(uploads ? { uploads } : {}) });
    reader.line(use("list_connected_browsers", {}));
    reader.line(result(JSON.stringify([{ deviceId: DEVICE, name: "Browser 1", osPlatform: "macOS", isLocal: true, inUse: true }])));
    return reader;
  };

  it("lets a seat turn set only its own files, and never upload_image", () => {
    expect(ready(() => ["/t/1.png"]).line(use("file_upload", { ref: "ref_1", paths: ["/t/1.png"], tabId: 1 }))).toBeNull();
    expect(ready(() => ["/t/1.png"]).line(use("file_upload", { ref: "ref_1", paths: ["/Users/x/secret.pdf"], tabId: 1 }))).toEqual({ kind: "tool", detail: "file_upload of a file this turn did not give" });
    expect(ready(() => ["/t/1.png"]).line(use("file_upload", { ref: "ref_1", paths: ["/t/1.png", "/t/2.png"], tabId: 1 }))).toEqual({ kind: "tool", detail: "file_upload of a file this turn did not give" });
    expect(ready(() => []).line(use("file_upload", { ref: "ref_1", paths: [], tabId: 1 }))).toEqual({ kind: "tool", detail: "file_upload of a file this turn did not give" });
    expect(ready(() => ["/t/1.png"]).line(use("upload_image", { imageId: "x", tabId: 1 }))).toEqual({ kind: "tool", detail: "upload_image of a file this turn did not give" });
  });

  it("keeps file_upload's own refusal for the record (plan d99a224)", () => {
    const reader = ready(() => ["/t/1.png"]);
    expect(reader.line(use("file_upload", { ref: "ref_1", paths: ["/t/1.png"], tabId: 1 }))).toBeNull();
    reader.line(result("Cannot upload \"/t/1.png\": only files this session is allowed to read can be uploaded.", true));
    expect(reader.summary.uploadRefusals).toEqual(['Cannot upload "/t/1.png": only files this session is allowed to read can be uploaded.']);
  });

  it("leaves other calls as they were", () => {
    expect(ready().line(use("file_upload", { ref: "ref_1", paths: ["/t/1.png"], tabId: 1 }))).toBeNull();
  });
});
