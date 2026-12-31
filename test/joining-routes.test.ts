/** Joining at its edges: the routes for other computers and for the page (src/api/joining.ts), whose press counts (src/api/whose.ts), and the page's words. Nothing is asked of any device. */
import Fastify from "fastify";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { registerJoiningRoutes } from "../src/api/joining.ts";
import type { Press, Question } from "../src/api/press.ts";
import { Presses } from "../src/api/press.ts";
import { barredBy, otherDevice } from "../src/api/whose.ts";
import { askComputer } from "../src/joining/ask.ts";
import type { Device } from "../src/tailscale/devices.ts";
import { devicesOf } from "../src/tailscale/devices.ts";
import { joinShows, joinWords, type JoinLocal, type JoinScreen } from "../src/ui/joining-view.js";
import { Net, type Computer } from "./helpers/joining-net.ts";

let net: Net;
let desk: Computer;
let lap: Computer;
beforeEach(async () => {
  net = new Net();
  desk = await net.add("Desk");
  lap = await net.add("Laptop");
});
const local: JoinLocal = { step: "", found: null, time: () => "Tuesday 9:20 PM" };
const words = (computer: Computer, more: Partial<JoinLocal> = {}): JoinScreen => joinWords(computer.joining.view(), { ...local, ...more });
const texts = (screen: JoinScreen): string => [...screen.lines.map((line) => (typeof line === "string" ? line : line.big)), ...screen.computers.map((one) => `${one.text} ${one.button?.label ?? ""}`), ...screen.buttons.map(({ label }) => label), screen.link?.text ?? ""].join("\n");

function served(computer: Computer, { from = null as Device | null, press = { ok: true, by: "here" } as Press } = {}) {
  const app = Fastify();
  const asked: (string | null)[] = [];
  const it = { from, press };
  registerJoiningRoutes(app, {
    joining: computer.joining,
    from: async () => it.from,
    press: async (_request, question) => {
      asked.push(question === null ? null : (question as Question).text);
      return it.press;
    },
    turns: () => null,
  });
  return { app, asked, it };
}
const LAPTOP: Device = { id: "nLaptopCNTRL", host: "laptop.made-up.ts.net", self: false, own: true, on: true, addresses: ["100.64.0.2"] };

describe("the routes for other computers", () => {
  it("answer nobody but the owner's own devices, and no page", async () => {
    const { app, it: set } = served(desk);
    const all = [["GET", "hello"], ...["note", "fetch", "back", "open", "say", "knock", "visit"].map((path) => ["POST", path])] as ["GET" | "POST", string][];
    const ask = (method: "GET" | "POST", path: string, headers = {}) => app.inject({ method, url: `/api/join/${path}`, headers, ...(method === "POST" ? { payload: {} } : {}) });
    for (const [method, path] of all) expect((await ask(method, path)).statusCode, path).toBe(403);
    set.from = LAPTOP;
    for (const [method, path] of all) {
      expect((await ask(method, path, { origin: "https://laptop.made-up.ts.net" })).statusCode, path).toBe(403);
      expect((await ask(method, path, { "sec-fetch-site": "none" })).statusCode, path).toBe(403);
    }
    expect((await ask("GET", "hello")).json()).toEqual({ onebrowser: true, join: 1, name: "Desk", can: "yes" });
    // A visit that can't be read is answered as anything else that isn't.
    expect((await ask("POST", "visit")).statusCode).toBe(403);
  });

  it("take no form, no other type, and nothing large", async () => {
    const { app } = served(desk, { from: LAPTOP });
    expect((await app.inject({ method: "POST", url: "/api/join/note", headers: { "content-type": "text/plain" }, payload: "{}" })).statusCode).toBe(415);
    expect((await app.inject({ method: "POST", url: "/api/join/note", payload: { note: "x".repeat(9_000) } })).statusCode).toBe(413);
    expect((await app.inject({ method: "POST", url: "/api/join/visit", payload: { sealed: "x".repeat(66_000) } })).statusCode).toBe(413);
    expect((await app.inject({ method: "POST", url: "/api/join/note", headers: { "content-type": "application/json" }, payload: "[" })).json()).toMatchObject({ message: "the request could not be read" });
  });
});

describe("the routes for the page", () => {
  it("do nothing without the owner's press", async () => {
    const { app } = served(desk, { press: { ok: false, why: "elsewhere" } });
    for (const path of ["look", "code", "add", "alone", "right"]) expect((await app.inject({ method: "POST", url: `/api/joining/${path}`, payload: {} })).statusCode, path).toBe(403);
    expect((await app.inject({ method: "POST", url: "/api/joining/words", payload: { yes: true } })).statusCode).toBe(403);
    // Not even a try at a code is used up.
    expect(desk.joining.view()["wrong"]).toBe(0);
    expect([desk.disk, net.sent]).toEqual([null, []]);
  });

  it("let a computer in by its code and a yes in the window, which says where the code has to come from", async () => {
    const [here, there] = [served(desk), served(lap)];
    expect((await there.app.inject({ method: "POST", url: "/api/joining/look", payload: {} })).json()).toEqual({ can: ["Desk"], elsewhere: [] });
    const { showing } = (await there.app.inject({ method: "POST", url: "/api/joining/code", payload: {} })).json();
    expect(texts(words(lap))).toMatch(/Type this code on Desk, under "Computers", "Add a computer":\n[0-9a-z]{4}( [0-9a-z]{4}){3}\nIt is good for ten minutes/);
    const added = await here.app.inject({ method: "POST", url: "/api/joining/add", payload: { code: showing.code.toLowerCase() } });
    expect(added.json()).toMatchObject({ coming: { phase: "answered", name: "Laptop", words: null } });
    expect(here.asked.at(-1)).toContain('It calls itself "Laptop". Is it in front of you, and did you read the code off its own screen?');
    await lap.look();
    const said = lap.joining.view()["showing"] as { asked: { words: string } };
    expect(texts(words(lap))).toContain(`Does Desk show these two words?\n${said.asked.words}\nYes\nNo`);
    expect(texts(words(desk))).toContain(said.asked.words);
    expect((await there.app.inject({ method: "POST", url: "/api/joining/words", payload: { yes: true } })).json()).toMatchObject({ is: "in", with: { name: "Desk" } });
    expect(texts(words(desk))).toContain("Laptop has joined.");
  });

  it("let nobody in after a no in the window", async () => {
    const { app, it: set, asked } = served(desk);
    await lap.joining.look();
    const code = await lap.joining.newCode();
    const pressed = app.inject({ method: "POST", url: "/api/joining/add", payload: { code } });
    // The first press, before the code is tried, asks nothing; the second is the window.
    while (asked.length === 0) await new Promise((done) => setTimeout(done, 1));
    set.press = { ok: false, why: "declined" };
    expect((await pressed).statusCode).toBe(403);
    await lap.look();
    expect([desk.is, desk.joining.coming()?.why, (lap.joining.view()["showing"] as { asked: unknown }).asked]).toEqual(["single", "cancelled", null]);
  });

  it("say in plain words why not", async () => {
    const { app } = served(desk);
    const add = () => app.inject({ method: "POST", url: "/api/joining/add", payload: { code: "nothing" } });
    expect((await add()).json()).toMatchObject({ error: "wrong_code", message: expect.stringContaining("No computer is waiting with this code") });
    await add();
    await add();
    expect((await add()).json()).toMatchObject({ error: "pause" });
    expect(texts(words(desk, { step: "add" }))).toContain("You can try again at Tuesday 9:20 PM.");
    expect((await app.inject({ method: "POST", url: "/api/joining/away", payload: { id: "m0" } })).statusCode).toBe(404);
  });
});

describe("which device it was", () => {
  const status = {
    BackendState: "Running",
    Self: { ID: "nDeskCNTRL", DNSName: "desk.made-up.ts.net.", UserID: 1, TailscaleIPs: ["100.64.0.1"] },
    Peer: {
      a: { ID: "nLaptopCNTRL", DNSName: "Laptop.made-up.ts.net.", UserID: 1, Online: true, TailscaleIPs: ["100.64.0.2", "fd7a:115c:a1e0::2"] },
      b: { ID: "nPhoneCNTRL", DNSName: "phone.made-up.ts.net.", UserID: 1, Online: true, TailscaleIPs: ["100.64.0.3"] },
      c: { ID: "nFriendCNTRL", DNSName: "friend.made-up.ts.net.", UserID: 2, Online: true, TailscaleIPs: ["100.64.0.4"] },
      d: { ID: "nServerCNTRL", DNSName: "server.made-up.ts.net.", UserID: 1, Tags: ["tag:x"], Online: true, TailscaleIPs: ["100.64.0.5"] },
    },
  };
  const devices = { at: async (address: string) => devicesOf(status).find((one) => one.addresses.includes(address)) ?? null };
  const through = (forwarded: string) => ({ ip: "127.0.0.1", headers: { "x-forwarded-for": forwarded, "tailscale-user-login": "owner@example.com", host: "desk.made-up.ts.net" } as Record<string, unknown> });

  it("is told by the one address Tailscale passed on, and only another device of the same person is one", async () => {
    const here = { it: desk.joining, devices };
    const of = async (forwarded: string) => (await otherDevice(here, through(forwarded)))?.id ?? null;
    expect(await Promise.all(["100.64.0.2", "100.64.0.1", "100.64.0.4", "100.64.0.5", "100.64.0.9", "100.64.0.3, 100.64.0.2", ""].map(of))).toEqual(["nLaptopCNTRL", null, null, null, null, null, null]);
    // Not through `tailscale serve`: on this computer, or from the network.
    expect(await otherDevice(here, { ip: "127.0.0.1", headers: {} })).toBeNull();
    expect(await otherDevice(here, { ip: "100.64.0.2", headers: {} })).toBeNull();
  });

  it("keeps a joined computer's press out, lets the phone's through, and changes nothing where nobody ever joined", async () => {
    const here = { it: desk.joining, devices };
    const nobody = { it: desk.joining, devices: { at: () => Promise.reject(new Error("asked")) } };
    expect(await barredBy(nobody, through("100.64.0.2"))).toBeNull();
    await lap.joins(desk);
    expect(await Promise.all(["100.64.0.2", "100.64.0.3", "100.64.0.1", "100.64.0.9", "100.64.0.3, 100.64.0.2"].map((from) => barredBy(here, through(from))))).toEqual(["joined", null, null, "whose", "whose"]);
    expect(await barredBy(here, { ip: "100.64.0.2", headers: {} })).toBe("joined");
  });

  it("is asked at every press with the owner's login", async () => {
    const window = { able: async () => true, ask: async () => true };
    const headers = { origin: "https://desk.made-up.ts.net", host: "desk.made-up.ts.net", "sec-fetch-site": "same-origin" };
    const request = { ip: "127.0.0.1", headers, raw: { socket: null } };
    const press = (barred: () => Promise<"joined" | "whose" | null>) => new Presses({ token: "t", owner: async () => true, window: window as never, barred });
    expect(await press(async () => null).press(request, null)).toEqual({ ok: true, by: "tailscale" });
    expect(await press(async () => "joined").press(request, null)).toEqual({ ok: false, why: "joined" });
    expect(await press(async () => "joined").may(request)).toEqual({ ok: false, why: "joined" });
    expect(await press(() => Promise.reject(new Error("no answer"))).press(request, null)).toEqual({ ok: false, why: "whose" });
  });
});

describe("one request to another computer", () => {
  const answered = (text: string, status = 200) => (async () => new Response(text, { status })) as unknown as typeof fetch;
  it("goes to 443 by its name, follows nothing, and takes only a plain answer", async () => {
    let seen: { url: string; init: RequestInit } | null = null;
    const get = (async (url: string, init: RequestInit) => ((seen = { url, init }), new Response('{"c":1}'))) as unknown as typeof fetch;
    expect(await askComputer("laptop.made-up.ts.net", "/api/join/knock", {}, get)).toEqual({ c: 1 });
    expect(seen).toMatchObject({ url: "https://laptop.made-up.ts.net/api/join/knock", init: { method: "POST", redirect: "error", body: "{}" } });
    expect(await Promise.all([answered("[1]"), answered("null"), answered("{"), answered("{}", 403), answered(`{"a":"${"x".repeat(600_000)}"}`), (() => Promise.reject(new Error("no"))) as unknown as typeof fetch].map((one) => askComputer("a.made-up.ts.net", "/", null, one)))).toEqual([null, null, null, null, null, null]);
  });
});

describe("the page", () => {
  it("shows nothing of it until there is a list or one can be made", () => {
    desk.mayLook = false;
    expect(joinShows(desk.joining.view())).toBe(false);
    expect(words(desk)).toEqual({ lines: [], computers: [], field: false, link: null, buttons: [] });
    desk.mayLook = true;
    expect(words(desk).buttons.map(({ does }) => does)).toEqual(["connect", "adding"]);
  });

  it("names the computer that keeps the list, with a way there, on each of the others", async () => {
    await lap.joins(desk);
    await net.pass(20, 30_000);
    const screen = words(lap);
    expect(screen.lines).toEqual(["Desk keeps the list of your computers. Add one there."]);
    expect(screen.link).toEqual({ text: "Open Desk's page", href: "https://desk.made-up.ts.net/" });
    expect(screen.computers.map(({ text }) => text)).toEqual(["Desk", "Laptop: this one"]);
    expect(words(desk).computers).toMatchObject([{ text: "Desk: this one" }, { text: "Laptop", button: { does: "away" } }]);
  });

  it("uses none of the words for how it works, in any state", async () => {
    const all: string[] = [];
    const look = (more: Partial<JoinLocal> = {}): void => void all.push(texts(words(desk, more)), texts(words(lap, more)));
    look();
    for (const found of [null, { can: [], elsewhere: [] }, { can: [], elsewhere: ["Desk"] }, { can: ["Desk", "Old"], elsewhere: [] }]) look({ step: "connect", found });
    look({ step: "add" });
    await lap.showsCodeTo(desk);
    look();
    net.backAgain = () => null;
    await lap.joining.answerWords(true);
    look();
    net.backAgain = (_f, _t, _p, answer) => answer;
    await net.pass(20, 30_000);
    look();
    const [disk, kept] = [desk.disk, structuredClone(desk.kept)];
    const old = await net.add("Old");
    await old.joins(desk);
    await net.pass(20, 30_000);
    [desk.disk, desk.kept] = [disk, kept];
    desk.boot();
    await net.pass(20, 30_000);
    look();
    desk.joining.lookedThrough();
    desk.joining.takeAway((desk.joining.view()["computers"] as { id: string; self: boolean }[]).find(({ self }) => !self)!.id);
    look();
    await net.pass(20, 30_000);
    look();
    for (const why of ["used", "no", "cancelled", "late", "joined"]) all.push(texts(joinWords({ ...desk.joining.view(), coming: { phase: "over", name: "Laptop", why } }, local)));
    for (const ended of ["late", "no", "not_joined"]) all.push(texts(joinWords({ ...lap.joining.view(), is: "single", ended }, local)));
    all.push(texts(joinWords({ is: "unreadable" }, local)));
    const said = all.join("\n");
    expect(said).not.toMatch(/\b(keeper|place|slot|mark|note|pin|hash|undefined|null)s?\b/i);
    for (const once of ["took this computer away", "Do all of these belong to you?", "Your yes is on its way to Desk", "may still be finishing a turn", "Allow it again", "can't be read"]) expect(said).toContain(once);
  });

  it("has its hands on the page", () => {
    expect(readFileSync("src/ui/index.html", "utf8")).toContain('<div id="join"></div>');
    expect(readFileSync("src/main.ts", "utf8")).toContain("mayLook: () => true,");
    // Other devices are asked at the owner's press and never by themselves.
    expect(readFileSync("src/joining/joining.ts", "utf8").match(/\/api\/join\/hello/g)).toHaveLength(1);
    expect(readFileSync("src/joining/joining.ts", "utf8")).not.toContain("this.look(");
  });
});
