/**
 * Card NU5: the shared page's signed-in part, built as it would be published and used in a real browser, with Firebase's own sign-in and
 * database code (hosting-app/sdk.js), against the two emulators on this machine. The computer is the real HomeService with its real
 * connection and its own anonymous account. Made up: the person, the project (`demo-…`, which no cloud has) and the AI program.
 *
 * Two things are not Google's here. The sign-in window is the emulator's. And Google's helper for frames (`apis.google.com/js/api.js`), which
 * both the page and that window ask for, is a small stand-in: nothing outside 127.0.0.1 is ever asked. The pages' policy is widened by the
 * emulators' two addresses in this test's own copy, and by nothing else.
 *
 * Skipped unless the emulators and a browser are named, so the ordinary suite starts nothing. To run it (no window opens):
 *
 *   HEADLESS_SHELL=<chrome-headless-shell> firebase emulators:exec --config firebase.home.json --only auth,firestore \
 *     --project demo-shared-page "node_modules/.bin/vitest run test/shared-page-run.test.ts"
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium, type Browser, type BrowserContext, type Page } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "../scripts/build-home-pages.mjs";
import { HomeService } from "../src/home/service.ts";
import { ANSWER, QUESTION, standInAsk } from "./home-kit.ts";

const SHELL = process.env["HEADLESS_SHELL"];
const AUTH = process.env["FIREBASE_AUTH_EMULATOR_HOST"];
const STORE = process.env["FIRESTORE_EMULATOR_HOST"];
const PROJECT = "demo-shared-page";
const DOCS = `http://${STORE}/v1/projects/${PROJECT}/databases/(default)/documents`;
const EMAIL = "anna@example.com";
const GOOGLE_HELPER = "https://apis.google.com/js/api.js";
const ADMIN = { authorization: "Bearer owner", "content-type": "application/json" };

/** What Google's helper does for the page and the emulator's frame: opens a frame, and carries messages with their answers between the two. */
function helper() {
  const w = window as any;
  if (w.gapi) return;
  const waiting = new Map<number, (answer: unknown) => void>();
  let made = 0;
  const end = (target: () => Window) => {
    const handlers = new Map<string, (message: unknown) => unknown>();
    addEventListener("message", async (event) => {
      const { helper: kind, id, name, message } = (event.data ?? {}) as any;
      if (event.source !== target()) return;
      if (kind === "answer") {
        try {
          waiting.get(id)?.(message);
        } catch {
          // Firebase's own code throws after one of its answers, always, and leaves it to Google's helper to say nothing of it.
        }
      }
      else if (kind === "ask") {
        if (name !== "ping" && !handlers.has(name)) return;
        target().postMessage({ helper: "answer", id, message: [name === "ping" ? true : await handlers.get(name)!(message)] }, "*");
      }
    });
    const send = (name: string, message: unknown, answered?: (answer: unknown) => void) => {
      const id = ++made + Math.random();
      if (answered) waiting.set(id, answered);
      target().postMessage({ helper: "ask", id, name, message }, "*");
    };
    return { register: (name: string, handler: (message: unknown) => unknown) => void handlers.set(name, handler), send, restyle: async () => undefined };
  };
  w.gapi = {
    load: (_name: string, how: any) => setTimeout(() => (typeof how === "function" ? how() : how.callback()), 0),
    iframes: {
      Iframe: true,
      CROSS_ORIGIN_IFRAMES_FILTER: {},
      getContext: () => ({
        getParentIframe: () => end(() => parent),
        open: ({ where, url, attributes }: any, opened: (frame: unknown) => unknown) => {
          const frame = document.createElement("iframe");
          Object.assign(frame.style, attributes.style);
          frame.src = url;
          where.append(frame);
          const at = end(() => frame.contentWindow!);
          const ping = (done: () => void) =>
            new Promise<void>((resolve) => {
              const again = setInterval(() => at.send("ping", null, () => (clearInterval(again), done(), resolve())), 100);
            });
          return opened({ ...at, ping });
        },
      }),
    },
  };
  const loaded = new URL((document.currentScript as HTMLScriptElement).src).searchParams.get("onload") ?? "gapi_onload";
  setTimeout(() => w[loaded]?.(), 0);
}

/** Every document there is, by path: asked with the emulator's own key to everything. */
const everything = async (): Promise<{ name: string; fields: unknown }[]> => {
  const found: { name: string; fields: unknown }[] = [];
  for (const collectionId of ["computers", "status", "questions", "gone", "limits", "joins"]) {
    const rows = (await (await fetch(`${DOCS}:runQuery`, { method: "POST", headers: ADMIN, body: JSON.stringify({ structuredQuery: { from: [{ collectionId, allDescendants: true }] } }) })).json()) as any[];
    for (const { document } of rows) if (document) found.push({ name: document.name.split("/documents/")[1], fields: document.fields });
  }
  return found;
};
const accounts = async (): Promise<any[]> =>
  ((await (await fetch(`http://${AUTH}/identitytoolkit.googleapis.com/v1/projects/${PROJECT}/accounts:query`, { method: "POST", headers: ADMIN, body: "{}" })).json()) as any).userInfo ?? [];

async function until(what: () => Promise<boolean> | boolean, ms = 15_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await what())) {
    if (Date.now() > end) throw new Error(`it did not happen: ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

/** The browsers people have: a phone's is handled otherwise by Firebase's code, which there readies its sign-in window as soon as a page opens. */
const BROWSERS: [string, Parameters<Browser["newContext"]>[0]][] = [
  ["on a computer", {}],
  ["on a phone", { userAgent: "Mozilla/5.0 (Linux; Android 16; Phone) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36", viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true }],
];

describe.skipIf(!SHELL || !AUTH || !STORE).each(BROWSERS)("the shared page in a real browser %s, against the emulators", (_where, options) => {
  const dir = mkdtempSync(join(tmpdir(), "ob-shared-page-"));
  let server: Server;
  let address: string;
  let browser: Browser;
  let context: BrowserContext;
  let page: Page;
  let home: HomeService;
  const programs = standInAsk();
  /** While `waits`, the made-up program answers nothing until that is over or the question is stopped. */
  const slow = { waits: false, stopped: 0 };
  const quick = programs.ask.ask;
  programs.ask.ask = async (question, how) => {
    if (!slow.waits) return quick(question, how);
    await until(() => !slow.waits || how?.cancelled?.() === true, 30_000);
    if (how?.cancelled?.()) slow.stopped += 1;
    return quick(question, how);
  };
  /** Addresses outside this machine that were asked for, by the page that asked. None is let out. */
  const outside: { from: string; url: string }[] = [];
  /** What the browser said against the page: its policy, an error of its own. */
  const complaints: string[] = [];

  beforeAll(async () => {
    const rules = await fetch(`http://${STORE}/emulator/v1/projects/${PROJECT}:securityRules`, { method: "PUT", body: JSON.stringify({ rules: { files: [{ name: "firestore.rules", content: readFileSync("firestore.home.rules", "utf8") }] } }) });
    expect(rules.status, await rules.text()).toBe(200);
    await fetch(`http://${STORE}/emulator/v1/projects/${PROJECT}/databases/(default)/documents`, { method: "DELETE" });
    await fetch(`http://${AUTH}/emulator/v1/projects/${PROJECT}/accounts`, { method: "DELETE" });

    const [storeHost, storePort] = STORE!.split(":") as [string, string];
    const out = join(dir, "app");
    await buildApp({ front: "https://one.example.org", app: "https://two.example.org", firebase: { projectId: PROJECT, appId: "made-up-app", apiKey: "made-up-key" } }, out, { emulators: { auth: `http://${AUTH}`, firestore: [storeHost, Number(storePort)] } });
    const widened = (csp: string) => {
      const wide = csp.replace("connect-src ", `connect-src http://${AUTH} http://${STORE} `).replace("frame-src ", `frame-src http://${AUTH} `);
      expect(wide).toContain(`connect-src http://${AUTH}`);
      return wide;
    };
    for (const name of ["index.html", "ask.html"]) writeFileSync(join(out, name), widened(readFileSync(join(out, name), "utf8")));
    const headers = Object.fromEntries(JSON.parse(readFileSync("firebase.home.json", "utf8")).hosting.find((h: any) => h.target === "shared").headers[0].headers.map(({ key, value }: any) => [key, key === "Content-Security-Policy" ? widened(value) : value]));
    server = createServer((request, response) => {
      const path = new URL(request.url!, "http://127.0.0.1").pathname;
      // What Firebase's hosting serves by itself, for the computer.
      if (path === "/__/firebase/init.json") return void response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ apiKey: "made-up-key", projectId: PROJECT }));
      try {
        const file = path === "/" ? "index.html" : path.slice(1);
        const body = readFileSync(join(out, file));
        response.writeHead(200, { ...headers, "content-type": { html: "text/html", js: "text/javascript", css: "text/css" }[file.split(".").pop()!] ?? "text/plain" }).end(body);
      } catch {
        response.writeHead(404).end();
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    address = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

    home = new HomeService({
      page: () => address,
      ask: programs.ask,
      dir: join(dir, "computer"),
      system: "mac",
      retryMs: 200,
      endpoints: { identity: `http://${AUTH}/identitytoolkit.googleapis.com/v1`, token: `http://${AUTH}/securetoken.googleapis.com/v1`, firestore: `http://${STORE}/v1`, listen: { host: storeHost, port: Number(storePort), insecure: true } },
    });

    browser = await chromium.launch({ executablePath: SHELL!, args: ["--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1"] });
    context = await open();
    page = await context.newPage();
  }, 120_000);

  /** That browser, with nothing let out of this machine. */
  async function open(): Promise<BrowserContext> {
    const made = await browser.newContext(options);
    await made.route("**/*", async (route) => {
      const url = new URL(route.request().url());
      if (url.hostname === "127.0.0.1") return route.continue();
      outside.push({ from: new URL(route.request().frame().url()).pathname, url: `${url.origin}${url.pathname}` });
      return `${url.origin}${url.pathname}` === GOOGLE_HELPER ? route.fulfill({ contentType: "text/javascript", body: `(${helper})()` }) : route.abort();
    });
    made.on("console", (message) => {
      if (message.type() === "error" && message.page()?.url().startsWith(address)) complaints.push(message.text());
    });
    made.on("weberror", (error) => void complaints.push(String(error.error().stack ?? error.error())));
    return made;
  }

  const screen = (on: Page, name: string) => on.waitForSelector(`body[data-screen="${name}"]`, { timeout: 20_000 }).catch(async () => {
    throw new Error(`waited for "${name}", shown: ${await on.evaluate(() => `${document.body.dataset["screen"]}: ${document.body.innerText}`)}\n${complaints.join("\n")}`);
  });
  const press = (on: Page, name: string) => on.getByRole("button", { name, exact: true }).click();

  /** Google's window, as the emulator has it: a new account the first time, the same one after that. */
  async function throughTheWindow(opening: () => Promise<unknown>, on = context): Promise<void> {
    const [popup] = await Promise.all([on.waitForEvent("page"), opening()]);
    // It asks Google for nothing beyond who it is: not the name and picture Firebase's own Google provider adds (`profile`).
    expect([new URL(popup.url()).searchParams.get("providerId"), new URL(popup.url()).searchParams.get("scopes")]).toEqual(["google.com", null]);
    const known = popup.locator(".js-reuse-account");
    await popup.locator(".js-new-account").waitFor();
    if (await known.count()) await known.first().click();
    else {
      await popup.locator(".js-new-account").click();
      await popup.locator("#email-input").fill(EMAIL);
      await popup.locator("#sign-in").click();
    }
    await popup.waitForEvent("close", { timeout: 15_000 });
  }

  afterAll(async () => {
    await context?.close();
    await browser?.close();
    await home?.stop();
    server?.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("signs in with Google", async () => {
    await page.goto(address);
    await screen(page, "signed-out");
    await throughTheWindow(() => press(page, "Sign in with Google"));
    await page.waitForFunction(() => document.body.dataset["screen"] !== "signed-out");
    expect((await accounts()).map((a) => [a.email, a.providerUserInfo[0].providerId])).toEqual([[EMAIL, "google.com"]]);
  }, 60_000);

  /** From a code on the page to a computer that answers it. */
  async function addComputer(on: Page): Promise<void> {
    await screen(on, "code");
    const entered = await home.enter(await on.locator(".code").innerText());
    expect(entered, entered.message).toMatchObject({ state: "confirm", account: EMAIL });
    const said = await home.answer(true);
    await screen(on, "word");
    expect(await on.locator(".code").innerText()).toBe(said.word);
    await press(on, "Yes, it shows it");
    await on.waitForURL(`${address}/ask.html`);
    await on.getByText("Your computer is connected").waitFor({ timeout: 20_000 });
    expect(home.status().state).toBe("joined");
  }
  async function ask(on: Page): Promise<void> {
    await on.locator("#question").fill(QUESTION);
    await press(on, "Ask");
  }

  it("adds a computer: a code, the computer's yes, the word", async () => {
    await press(page, "I already have it: show a code");
    await addComputer(page);
  }, 60_000);

  it("asks, and shows the answer the computer sealed", async () => {
    await ask(page);
    await screen(page, "answer");
    expect(await page.locator("#app").innerText()).toContain(ANSWER);
    expect(programs.asked).toEqual([QUESTION]);
    // Neither is in the database in words anybody could read.
    const held = JSON.stringify(await everything());
    expect(held).toContain("questions/q0");
    for (const word of ["high tide", "harbour", "Antigravity"]) expect(held).not.toContain(word);
  }, 60_000);

  /** How many questions stand open in the database. */
  const openOnes = async () => (await everything()).filter((d) => d.name.includes("/questions/") && (d.fields as any).status.stringValue === "open").length;

  it("waits for an answer, still does when the page is loaded again, and stops the question", async () => {
    slow.waits = true;
    await press(page, "Ask another question");
    await ask(page);
    await screen(page, "asking");
    await until(async () => (await openOnes()) === 1);
    await page.reload();
    await screen(page, "asking");
    await press(page, "Cancel");
    await screen(page, "connected");
    await until(() => slow.stopped === 1);
    slow.waits = false;
    await ask(page);
    await screen(page, "answer");
  }, 60_000);

  /** Two presses in one breath, with nothing in between but what the page does at once. */
  const atOnce = (on: Page, then: string) =>
    on.evaluate((name) => {
      const named = (words: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === words)!;
      named("Ask").click();
      named(name).click();
    }, then);

  it("keeps hold of a question when the person goes to Computers at once", async () => {
    await press(page, "Ask another question");
    await page.locator("#question").fill(QUESTION);
    const before = programs.asked.length;
    await atOnce(page, "Computers");
    await screen(page, "computers");
    await press(page, "Home");
    const shown = await page.waitForSelector('body[data-screen="answer"], body[data-screen="no-answer"]', { timeout: 20_000 }).then((body) => body.getAttribute("data-screen"));
    if (shown === "no-answer") {
      // It never left the page: that is said, nobody answered it, and one press sends it.
      await page.getByText("Your question didn't get out. Try again.").waitFor();
      expect(programs.asked.length).toBe(before);
      await press(page, "Try again");
      await screen(page, "answer");
    }
    expect(programs.asked.length).toBe(before + 1);

    // And as soon as it is in the database, with the computer still at work.
    slow.waits = true;
    await press(page, "Ask another question");
    await ask(page);
    await until(async () => (await openOnes()) === 1);
    await press(page, "Computers");
    await screen(page, "computers");
    await press(page, "Home");
    await screen(page, "asking");
    slow.waits = false;
    await screen(page, "answer");
    expect(programs.asked.length).toBe(before + 2);
  }, 60_000);

  it("leaves no question behind that was cancelled at once", async () => {
    slow.waits = true;
    await press(page, "Ask another question");
    await page.locator("#question").fill(QUESTION);
    await atOnce(page, "Cancel");
    await screen(page, "connected");
    // Nothing is told of it afterwards, and none is left for the computer to work on.
    await page.waitForTimeout(1_500);
    await screen(page, "connected");
    expect(await openOnes()).toBe(0);
    slow.waits = false;
    await ask(page);
    await screen(page, "answer");
  }, 60_000);

  it("lets a second browser ask with a code of its own, and takes it off again", async () => {
    const other = await open();
    const second = await other.newPage();
    await second.goto(address);
    await screen(second, "signed-out");
    await throughTheWindow(() => press(second, "Sign in with Google"), other);
    await screen(second, "new-browser");
    // A person's codes are half a minute apart, whichever browser asks for them.
    await press(second, "Show a code");
    await second.getByText("Wait half a minute, then press again.").waitFor();
    const [{ localId }] = (await accounts()).filter((a) => a.email === EMAIL);
    await fetch(`${DOCS}/users/${localId}/limits/code`, { method: "DELETE", headers: ADMIN });
    await press(second, "Show a code");
    await addComputer(second);
    await ask(second);
    await screen(second, "answer");

    await press(page, "Computers");
    await screen(page, "computers");
    const browsers = page.locator("h2:has-text('Browsers that may ask') + ul > li");
    await until(async () => (await browsers.count()) === 2);
    await browsers.filter({ hasNotText: "This one" }).getByRole("button", { name: "Remove" }).click();
    await screen(page, "remove-browser");
    await press(page, "Remove it");
    await screen(page, "computers");
    await until(async () => (await browsers.count()) === 1);
    await until(() => home.status().browsers === 1);
    // One change to the other half's page, and there it stays.
    let loads = 0;
    second.on("load", () => void (loads += 1));
    await press(second, "Ask another question");
    await second.waitForTimeout(2_000);
    expect(loads).toBe(1);
    await screen(second, "new-browser");
    await press(page, "Home");
    await screen(page, "answer");
    await other.close();
  }, 90_000);

  it("signs out, and shows nothing of the person until they sign in again", async () => {
    await press(page, "Computers");
    await screen(page, "computers");
    await press(page, "Sign out");
    await screen(page, "signed-out");
    const left = await page.evaluate(() => JSON.stringify({ ...sessionStorage }));
    expect(left).not.toContain(QUESTION);
    await throughTheWindow(() => press(page, "Sign in with Google"));
    await screen(page, "connected");
  }, 60_000);

  it("deletes everything about the person, the sign-in too", async () => {
    await press(page, "Computers");
    await screen(page, "computers");
    await press(page, "Delete everything about me");
    await screen(page, "delete");
    await throughTheWindow(() => press(page, "Delete everything"));
    await screen(page, "signed-out");
    await page.getByText("Everything about you was deleted from this page.").waitFor();
    await until(async () => (await accounts()).every((a) => a.email !== EMAIL));
    expect((await everything()).map((d) => d.name)).toEqual([]);
    // The computer notices its place gone, and lets its own account go too.
    await until(() => home.status().state === "off");
    await until(async () => (await accounts()).length === 0);
  }, 60_000);

  it("takes in a person who comes back after that as a new one, and removes one computer by itself", async () => {
    await throughTheWindow(() => press(page, "Sign in with Google"));
    await press(page, "I already have it: show a code");
    await addComputer(page);
    await press(page, "Computers");
    await screen(page, "computers");
    await page.locator("h1 + ul > li").getByRole("button", { name: "Remove" }).click();
    await screen(page, "remove");
    await press(page, "Remove it");
    await page.getByRole("button", { name: "I already have it: show a code" }).waitFor();
    // The page shows its own write at once; the database has it a moment later.
    const left = async () => (await everything()).map((d) => d.name.replace(/^users\/[^/]+/, "users/…")).join();
    await until(async () => (await left()) === "users/…/limits/code");
    await until(() => home.status().state === "off");
    expect(await left()).toBe("users/…/limits/code");
  }, 60_000);

  it("asked nobody outside but for Google's helper, that only where one signs in, and broke none of its own rules", () => {
    // What the emulator's own window asks for is not the page's.
    expect([...new Set(outside.filter(({ from }) => !from.startsWith("/emulator/")).map(({ from, url }) => `${from} ${url}`))]).toEqual([`/ ${GOOGLE_HELPER}`]);
    expect(complaints).toEqual([]);
  });
});
