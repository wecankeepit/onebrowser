import { describe, expect, it } from "vitest";
import { actingOnlyMode, noTemporaryChat, seatRequestFrom, temporaryPickerUnread } from "../src/api/seats.ts";
import { takesOf, temporaryTakes } from "../src/seats/catalog.ts";

const INPUT = [{ role: "user", content: "grade these" }];
const file = (n: number, mime: string, kind: string) => ({ n, kind, mime, bytes: 10, sha256: "ab".repeat(32), name: `f${n}`, path: `outbox/${n}` });
const grade = (site: string, files?: ReturnType<typeof file>[], over: Record<string, unknown> = {}) =>
  seatRequestFrom({ site, mode: "chat", modelLabel: "Any", input: INPUT, step: "grade", chat: "ordinary", ...(files ? { files } : {}), ...over });
const PNG = (n = 1) => file(n, "image/png", "image");
const NONE = "a grade step runs in a temporary chat; an ordinary one only for a file its temporary chat does not take, and this grade carries none";

describe("a grade in an ordinary chat (card g2)", () => {
  it("is taken on claude.ai, whose temporary chat is published as taking no file at all", () => {
    expect(takesOf("claude.ai", "chat")).toMatchObject({ chats: ["ordinary"] });
    expect(grade("claude.ai", [PNG()])).toMatchObject({ site: "claude.ai", step: "grade", chat: "ordinary", files: [expect.objectContaining({ n: 1, mime: "image/png" })] });
    expect(grade("claude.ai", [file(1, "application/pdf", "pdf")])).toMatchObject({ chat: "ordinary" });
  });

  it("stays refused without a file, whatever the site", () => {
    // Card SE3a: but chatgpt.com's chat, whose temporary chat offers nothing by name (`temporaryPicker: null`), takes one (the describe below).
    for (const site of ["claude.ai", "gemini.google.com"]) expect(grade(site), site).toBe(NONE);
    expect(grade("claude.ai", [])).toBe(NONE);
  });

  it("stays refused where the temporary chat takes every one of its files, and says which", () => {
    expect(grade("gemini.google.com", [PNG()])).toBe(
      "a grade step runs in a temporary chat, and gemini.google.com's chat temporary chat takes this grade's files (image/png); an ordinary one only for a file it does not take",
    );
    expect(grade("gemini.google.com", [file(1, "text/plain", "text")])).toMatch(/takes this grade's files \(text\)/);
    // Judged by the file's type, not by the kind its claim says (a claim that disagrees is refused at the turn anyway).
    expect(grade("gemini.google.com", [file(1, "text/plain", "pdf")])).toMatch(/takes this grade's files \(text\)/);
  });

  it("is taken where one of its files is a kind the temporary chat is not published as taking", () => {
    // gemini publishes image, text, audio and video (its pdf is measured in the temporary chat only, so not in every chat listed).
    expect(takesOf("gemini.google.com", "chat")).toMatchObject({ kinds: ["image", "text", "audio", "video"] });
    expect(grade("gemini.google.com", [file(1, "application/pdf", "pdf")])).toMatchObject({ chat: "ordinary" });
    expect(grade("chatgpt.com", [PNG(), file(2, "audio/mpeg", "audio")])).toMatchObject({ chat: "ordinary" });
    // Card x4: gemini's video is published as taken in the temporary chat now, so a grade carrying one stays there; so does its audio (card V4, turn 385).
    expect(grade("gemini.google.com", [file(1, "video/mp4", "video")])).toMatch(/takes this grade's files \(video\)/);
    expect(grade("gemini.google.com", [file(1, "audio/mpeg", "audio")])).toMatch(/takes this grade's files \(audio\)/);
  });

  it("narrows by `mimes` for an image only: gemini's published PNG and JPEG, so a WebP is not taken there", () => {
    expect(takesOf("gemini.google.com", "chat")).toMatchObject({ mimes: ["image/png", "image/jpeg"] });
    expect(grade("gemini.google.com", [file(1, "image/webp", "image")])).toMatchObject({ chat: "ordinary" });
    expect(grade("gemini.google.com", [file(1, "image/jpeg", "image")])).toMatch(/takes this grade's files \(image\/jpeg\)/);
    // chatgpt.com publishes no `mimes`: all three image types (card S3b: JPEG and PNG measured, webp listed by default).
    expect(takesOf("chatgpt.com", "chat")).not.toHaveProperty("mimes");
    expect(takesOf("chatgpt.com", "chat")).not.toHaveProperty("mimes");
  });

  it("leaves every other grade and step as it was", () => {
    expect(grade("chatgpt.com", [PNG()], { chat: "temporary" })).toMatchObject({ step: "grade" });
    expect(grade("chatgpt.com", [PNG()], { chat: undefined })).not.toHaveProperty("chat");
    expect(grade("gemini.google.com", undefined, { step: "respond" })).toMatchObject({ chat: "ordinary", step: "respond" });
    expect(grade("gemini.google.com", undefined, { step: "synthesize" })).toMatchObject({ chat: "ordinary", step: "synthesize" });
  });
});

describe("whether the temporary chat takes these files (card g2)", () => {
  it("reads the published takes: chats, kinds, and mimes for an image only", () => {
    expect(temporaryTakes("chatgpt.com", "chat", [{ kind: "image", mime: "image/png" }, { kind: "text", mime: "text/plain" }])).toBe(true);
    expect(temporaryTakes("chatgpt.com", "chat", [{ kind: "image", mime: "IMAGE/PNG; charset=x" }])).toBe(true);
    expect(temporaryTakes("chatgpt.com", "chat", [{ kind: "binary", mime: "application/zip" }])).toBe(false);
    expect(temporaryTakes("gemini.google.com", "chat", [{ kind: "text", mime: "text/csv" }])).toBe(true);
    expect(temporaryTakes("gemini.google.com", "chat", [{ kind: "image", mime: "image/gif" }])).toBe(false);
    expect(temporaryTakes("claude.ai", "chat", [{ kind: "text", mime: "text/plain" }])).toBe(false);
    // A mode that takes no files, and a site with no rules: nothing is taken.
    expect(temporaryTakes("chatgpt.com", "work", [{ kind: "image", mime: "image/png" }])).toBe(false);
    expect(temporaryTakes("nowhere.example", "chat", [{ kind: "image", mime: "image/png" }])).toBe(false);
    expect(temporaryTakes("chatgpt.com", "chat", [])).toBe(true);
  });
});

describe("a grade in an ordinary chat where the mode has no temporary chat (card g3)", () => {
  const inMode = (site: string, mode: string, files?: ReturnType<typeof file>[], over: Record<string, unknown> = {}) => grade(site, files, { mode, ...over });

  it("is taken in claude.ai's code, with or without a file; chatgpt.com has no such mode since card G1", () => {
    expect(noTemporaryChat("chatgpt.com", "work")).toBe(false);
    expect(noTemporaryChat("claude.ai", "code")).toBe(true);
    expect(inMode("claude.ai", "code")).toMatchObject({ site: "claude.ai", mode: "code", step: "grade", chat: "ordinary" });
    expect(inMode("claude.ai", "code")).not.toHaveProperty("files");
    expect(inMode("claude.ai", "code", [PNG()])).toMatchObject({ mode: "code", chat: "ordinary", files: [expect.objectContaining({ mime: "image/png" })] });
    // claude.ai's code has no temporary chat either: taken here, the runner deciding the rest (it runs long).
    expect(inMode("claude.ai", "code")).toMatchObject({ mode: "code", chat: "ordinary" });
  });

  it("keeps today's refusal, words and all, where the mode has a temporary chat or is not in the table", () => {
    expect(noTemporaryChat("chatgpt.com", "chat")).toBe(false);
    expect(inMode("gemini.google.com", "chat")).toBe(NONE);
    expect(inMode("chatgpt.com", "nowhere")).toBe(NONE);
    expect(inMode("nowhere.example", "work")).toBe(NONE);
    for (const [site, mode] of [["toString", "work"], ["__proto__", "work"], ["chatgpt.com", "constructor"]]) {
      expect(noTemporaryChat(site!, mode!), `${site} ${mode}`).toBe(false);
      expect(inMode(site!, mode!), `${site} ${mode}`).toBe(NONE);
    }
    // gemini's chat has one: refused as before.
    expect(inMode("gemini.google.com", "chat")).toBe(NONE);
  });

  // Card t1d (contract 1.3.31-draft §5.4 `actingSteps`): Task runs every step in an ordinary chat, a grade included.
  it("is taken in gemini's task, which runs every step in an ordinary chat, with no file", () => {
    expect(actingOnlyMode("gemini.google.com", "task")).toBe(true);
    expect(inMode("gemini.google.com", "task", undefined, { acting: true })).toMatchObject({ site: "gemini.google.com", mode: "task", step: "grade", chat: "ordinary", acting: true });
    for (const [site, mode] of [["gemini.google.com", "chat"], ["chatgpt.com", "work"], ["claude.ai", "chat"], ["toString", "task"], ["gemini.google.com", "constructor"]]) expect(actingOnlyMode(site!, mode!), `${site} ${mode}`).toBe(false);
  });

  // Card CO2: with the owner's connectors on, claude.ai's chat grades as it answers.
  it("is taken in claude.ai's chat where it acts, with or without a file; one that does not act is refused as before", () => {
    expect(inMode("claude.ai", "chat", undefined, { acting: true })).toMatchObject({ mode: "chat", step: "grade", chat: "ordinary", acting: true });
    expect(inMode("claude.ai", "chat", [PNG()], { acting: true })).toMatchObject({ acting: true, files: [expect.objectContaining({ n: 1 })] });
    expect(inMode("claude.ai", "chat")).toBe(NONE);
  });

  it("passes `acting` through untouched: its refusal lives in the runner", () => {
    expect(inMode("claude.ai", "code", undefined, { acting: true })).toMatchObject({ mode: "code", step: "grade", chat: "ordinary", acting: true });
    // and changes nothing else: an acting grade where the mode has a temporary chat is refused here as before.
    expect(inMode("gemini.google.com", "chat", undefined, { acting: true })).toBe(NONE);
  });
});

describe("a grade in an ordinary chat where the temporary picker is null (card SE3a)", () => {
  it("T1: chatgpt.com's chat takes it when it names a model, a level or an effort: with no file, with a file its temporary chat takes, and with several", () => {
    expect(temporaryPickerUnread("chatgpt.com", "chat")).toBe(true);
    expect(grade("chatgpt.com")).toMatchObject({ site: "chatgpt.com", mode: "chat", step: "grade", chat: "ordinary" });
    expect(grade("chatgpt.com")).not.toHaveProperty("files");
    expect(grade("chatgpt.com", [PNG()])).toMatchObject({ chat: "ordinary", files: [expect.objectContaining({ mime: "image/png" })] });
    expect(grade("chatgpt.com", [PNG(), file(2, "application/pdf", "pdf")])).toMatchObject({ chat: "ordinary" });
    for (const names of [{ model: "test/gpt-6.1-sol", modelLabel: undefined }, { level: 1, modelLabel: undefined }, { modelLabel: "GPT-6", effort: "High" }, { modelLabel: undefined, effort: "High" }]) {
      expect(grade("chatgpt.com", undefined, names), JSON.stringify(names)).toMatchObject({ chat: "ordinary", step: "grade" });
    }
  });

  it("T1b: a grade that names neither a model nor an effort needs no ordinary chat there (a temporary chat works as found): refused as before, with today's sentences", () => {
    const none = { modelLabel: undefined };
    expect(grade("chatgpt.com", undefined, none)).toBe(NONE);
    expect(grade("chatgpt.com", [PNG()], none)).toMatch(/takes this grade's files/);
    expect(grade("chatgpt.com", [file(1, "image/webp", "image")], none)).toMatch(/takes this grade's files/);
  });

  it("T2: gemini and claude.ai stay as they were, words and all; so does a grade that does not ask for an ordinary chat", () => {
    for (const site of ["gemini.google.com", "claude.ai"]) {
      expect(temporaryPickerUnread(site, "chat"), site).toBe(false);
      expect(grade(site), site).toBe(NONE);
    }
    expect(grade("gemini.google.com", [PNG()])).toBe(
      "a grade step runs in a temporary chat, and gemini.google.com's chat temporary chat takes this grade's files (image/png); an ordinary one only for a file it does not take",
    );
    expect(grade("chatgpt.com", undefined, { chat: undefined })).not.toHaveProperty("chat");
  });

  it("T3: a mode the table does not mark, or lists not, or a site it does not know, keeps today's refusal; `work` is as before", () => {
    expect(temporaryPickerUnread("chatgpt.com", "work")).toBe(false);
    expect(grade("chatgpt.com", undefined, { mode: "work" })).toBe(NONE);
    expect(grade("chatgpt.com", undefined, { mode: "nowhere" })).toBe(NONE);
    for (const [site, mode] of [["toString", "chat"], ["__proto__", "chat"], ["chatgpt.com", "constructor"], ["nowhere.example", "chat"]]) {
      expect(temporaryPickerUnread(site!, mode!), `${site} ${mode}`).toBe(false);
      expect(grade(site!, undefined, { mode }), `${site} ${mode}`).toBe(NONE);
    }
  });
});
