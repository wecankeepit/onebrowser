// The page driver end to end, by hand: the real extension in a throwaway headless Chrome for Testing, the daemon's own route and turn code on a test port,
// and stand-ins for a chat site's page and an account page on another. Never the live daemon, never the owner's Chrome, never a real site.
//
//   node scripts/page-driver-trial.mjs [seconds the long reply takes, 75]
//
// It shows what the unit tests can't: that the worker's posts carry the extension's Origin, that it stays awake through a long reply and looks again after
// it slept, that the tab opens behind the one in front, that a paste, one Send and the read work in a hidden tab, and that the page's own scripts can
// neither begin a turn nor learn its reference. The extension is a copy with its ports and its site pointed at the stand-ins.
import Fastify from "fastify";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer as probe } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { PageLine, registerPageRoute } from "../src/seats/page-line.ts";
import { pageTurn } from "../src/seats/page-turn.ts";
import { SITE_DRIVERS } from "../src/seats/sites.ts";
import { visitByCode } from "../src/payments/page-code.ts";
import { compose } from "../src/seats/snippets.ts";

const EXE = process.env["CHROME_FOR_TESTING"] ?? process.env.HOME + "/Library/Caches/ms-playwright/chromium-1234/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";
const LONG_S = Number(process.argv[2] ?? 75);
const D = 17701, P = 17702, C = 17703;
for (const port of [D, P, C]) await new Promise((ok, no) => { const s = probe(); s.once("error", no); s.listen(port, "127.0.0.1", () => s.close(ok)); });

const work = mkdtempSync(join(tmpdir(), "ob-page-driver-"));
const ext = join(work, "ext");
cpSync(fileURLToPath(new URL("../extension", import.meta.url)), ext, { recursive: true });
const site = `http://127.0.0.1:${P}/`;
const change = (name, edit) => writeFileSync(join(ext, name), edit(readFileSync(join(ext, name), "utf8")));
change("manifest.json", (t) => t.replaceAll("https://gemini.google.com/", site).replaceAll("https://dashboard.exa.ai/", site).replace("127.0.0.1:7700", `127.0.0.1:${D}`));
change("worker.js", (t) => t.replace("127.0.0.1:7700", `127.0.0.1:${D}`).replace("https://gemini.google.com/app", `${site}app`).replace("https://gemini.google.com/usage", `${site}usage`).replace("https://dashboard.exa.ai/billing", `${site}billing`));
for (const name of ["manifest.json", "worker.js"]) if (/7700|gemini\.google/.test(readFileSync(join(ext, name), "utf8").replace(/^\s*\/\/.*$/gm, ""))) throw new Error(`${name} still names the real daemon or site`);

/** What the stand-in page does this time. */
let scene = { kind: "good", seconds: 4 };
const heard = [];
let keyed = false;
const KEY_SHAPED = ["sk", "ant", "api03", "Zq8Lm2Vx9ExaMplEd5Wf3Rj6Ky1Pg0Sa"].join("-");
const REPLY = `<h2>Gemini said</h2><div><h3>Findings</h3><p>One <b>bold</b> word and <a href="https://example.com/a">a link</a>.</p><ul><li><p>first</p></li><li><p>second</p><ol><li>inner</li></ol></li></ul><div><table><thead><tr><th>A</th><th>B</th></tr></thead><tbody><tr><td>1</td><td>2</td></tr></tbody></table><button>Export</button></div><code-block><div><span>Python</span><button>Copy code</button></div><pre><code>def f():\n    return 1\n</code></pre></code-block><p>And <span data-math="a^2">a2</span>.</p></div>`;
const page = () => `<!doctype html><meta charset=utf-8><title>stand-in</title>
${scene.kind === "dialog" ? '<div role="dialog">Terms</div>' : ""}${scene.kind === "check" ? '<iframe title="captcha" src="about:blank"></iframe>' : ""}
<p id=note></p><button id=temp aria-label="Turn on temporary chat">t</button><div id=talk></div>
<form onsubmit="return false"><div id=box style="white-space:pre-wrap" role=textbox aria-label="Ask Gemini" data-test-id=prompt-input contenteditable=true></div>
<button type=button aria-label="Open input menu to select tools and upload types">+</button><button type=button aria-label="Selected model: Hydrogen">Hydrogen</button><button type=button aria-label="Dictate">d</button></form>
<script>
const tell = (m) => fetch("/heard", { method: "POST", body: JSON.stringify(m) });
// A page that tries to begin a turn, to order its own extension code about, and to listen in.
addEventListener("message", (e) => tell({ message: e.data }));
fetch("http://127.0.0.1:${D}/api/seat-page", { method: "POST", body: JSON.stringify({ look: true }) }).then((r) => tell({ route: r.status }), () => tell({ route: "blocked" }));
for (const m of [{ do: "send" }, { do: "read" }, { onebrowser: "turn" }]) postMessage(m, "*");
tell({ runtime: typeof globalThis.chrome?.runtime?.sendMessage });
document.getElementById("temp").onclick = () => { note.textContent = "Just stopping by? This chat is not kept."; };
box.addEventListener("paste", (e) => { e.preventDefault(); tell({ trusted: e.isTrusted });
  for (const l of e.clipboardData.getData("text/plain").split("\\n")) { const p = document.createElement("p"); p.textContent = l; if (!l) p.append(document.createElement("br")); box.append(p); }
  const s = Object.assign(document.createElement("button"), { type: "button", textContent: "s" }); s.setAttribute("aria-label", "Send message"); s.onclick = send; document.forms[0].append(s); });
function send() { tell({ send: true, hidden: document.hidden, focus: document.hasFocus() }); box.replaceChildren(); this.remove(); history.pushState(null, "", "/app/0123456789abcdef");
  const stop = Object.assign(document.createElement("button"), { textContent: "x" }); stop.setAttribute("aria-label", "Stop response"); document.body.append(stop);
  const s = document.createElement("section"); s.dataset.testId = "model-response"; talk.append(s); let n = 0;
  const t = setInterval(() => { s.innerHTML = "<h2>Gemini said</h2><p>" + "word ".repeat(++n) + "</p>"; }, 1000);
  setTimeout(() => { clearInterval(t); stop.remove(); s.innerHTML = ${JSON.stringify(REPLY)} + '<div role="toolbar" aria-label="Response actions"><button>thumb_up</button></div>'; }, ${scene.seconds * 1000}); }
</script>`;
const web = createServer((req, res) => {
  if (req.url === "/heard") { let b = ""; req.on("data", (c) => (b += c)).on("end", () => ((m) => (m.front ? fronts.push(m.front) : heard.push(m), res.end()))(JSON.parse(b))); return; }
  res.setHeader("content-type", "text/html");
  if (req.url === "/billing") return res.end(`<title>billing</title><h1>Billing</h1><h2>Current balance</h2><p id=b>Loading</p>${keyed ? `<code>${KEY_SHAPED}</code>` : ""}<script>setTimeout(() => { b.textContent = "$28.90"; }, 3000)</script>`);
  res.end(req.url === "/front" ? `<title>front</title><script>const say = () => fetch("/heard", { method: "POST", body: JSON.stringify({ front: document.visibilityState }) }); addEventListener("visibilitychange", say); say();</script>` : page());
});
await new Promise((r) => web.listen(P, "127.0.0.1", r));

const line = new PageLine(() => true);
const api = Fastify({ forceCloseConnections: true });
const seen = { looks: 0, origins: new Set() };
api.addHook("preHandler", async (request) => void (seen.origins.add(request.headers.origin), request.body?.look && seen.looks++));
registerPageRoute(api, line);
await api.listen({ host: "127.0.0.1", port: D });

// Started plainly and not through Playwright, which makes every page it drives think that it is in front.
const chrome = spawn(EXE, ["--headless=new", "--no-first-run", "--no-default-browser-check", "--use-mock-keychain", `--user-data-dir=${join(work, "profile")}`, `--remote-debugging-port=${C}`, `--disable-extensions-except=${ext}`, `--load-extension=${ext}`, `${site}front`], { stdio: "ignore" });
const ended = new Promise((r) => chrome.once("exit", r));
const targets = () => fetch(`http://127.0.0.1:${C}/json/list`).then((r) => r.json(), () => []);
const tabs = async () => (await targets()).filter((t) => t.type === "page").length;
const fronts = [];
const text = compose([{ role: "user", content: "Say what you found.\n\n- in short\n- with code:\n\n    x = 1\n" }]);
const say = (what, value) => console.log(JSON.stringify({ [what]: value }));
let bad = 0;
const expect = (what, ok) => (say(ok ? "ok" : "NOT OK", what), ok || bad++);
const run = async (next, seconds = 200) => {
  scene = next;
  heard.length = 0;
  const statuses = [];
  let most = 0;
  const watch = setInterval(async () => (most = Math.max(most, await tabs())), 500);
  const { outcome, passOn } = await pageTurn({ line, driver: { ...SITE_DRIVERS["gemini.google.com"], home: `${site}app` }, selection: { by: {} }, text, ordinary: false, deadline: Date.now() + seconds * 1000, cancelled: () => false, onStatus: (s) => statuses.push(s) });
  clearInterval(watch);
  say(next.kind, { ok: outcome.ok, error: outcome.ok ? null : outcome.error, detail: outcome.detail, passOn, statuses, tabsMost: most, tabsAfter: await tabs(), timings: outcome.end.timings });
  return { outcome, passOn };
};
try {
  for (let i = 0; i < 300 && !line.present; i++) await new Promise((r) => setTimeout(r, 100));
  expect("the worker looked as it was installed", line.present);

  // An account page: its figure arrives late, then one that holds a key's shape (made up).
  const balance = await visitByCode(line, `${site}billing`);
  say("account page", { code: balance.code, text: balance.text, ms: balance.ms });
  expect("an account page's text once its figure stands, in a tab closed after", balance.code === "text" && balance.text.includes("$28.90") && (await tabs()) === 1);
  keyed = true;
  const held = await visitByCode(line, `${site}billing`);
  expect("a page with a key's shape: no text of it", held.code === "key_on_page" && !JSON.stringify(held).includes("sk-"));

  const good = await run({ kind: "good", seconds: 4 });
  say("reply", good.outcome.text);
  expect("the reply as markdown", good.outcome.text === "### Findings\n\nOne **bold** word and [a link](https://example.com/a).\n\n- first\n- second\n  1. inner\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n```python\ndef f():\n    return 1\n```\n\nAnd $a^2$.");
  say("heard by the page", heard);
  expect("one Send, in a tab that was not in front", heard.filter((h) => h.send).length === 1 && heard.every((h) => !h.send || (h.hidden && !h.focus)));
  expect("the front tab stayed in front", fronts.length > 0 && fronts.every((f) => f === "visible"));
  expect("the page heard no order and no reference", !heard.some((h) => h.message && !["send", "read"].includes(h.message.do) && h.message.onebrowser !== "turn") && !JSON.stringify(heard).match(/[0-9a-f]{32}/));
  expect("the page can't reach the extension, and the route refuses it", heard.some((h) => h.runtime === "undefined") && heard.some((h) => h.route === "blocked" || h.route === 403));

  const long = await run({ kind: "long", seconds: LONG_S });
  expect(`a reply of ${LONG_S} s, the worker awake throughout`, long.outcome.ok);

  for (const [kind, error, on] of [["dialog", "failed", true], ["check", "challenge", false]]) {
    const { outcome, passOn } = await run({ kind, seconds: 4 });
    expect(`${kind}: ${error}, nothing sent`, !outcome.ok && outcome.error === error && passOn === on && !heard.some((h) => h.send));
  }
  say("front", fronts);
  expect("no tab left open", (await tabs()) === 1);
  expect("only the extension's own Origin on the worker's posts", [...seen.origins].every((o) => o?.startsWith("chrome-extension://") || o === site.slice(0, -1)));
  say("origins", [...seen.origins]);
  say("looks", seen.looks);

  // The worker ended by Chrome in the middle of a turn: the turn ends by name, and its tab asks to be closed.
  const dying = run({ kind: "worker ended", seconds: 60 }, 120);
  for (let i = 0; i < 600 && !heard.some((h) => h.send); i++) await new Promise((r) => setTimeout(r, 100));
  const worker = (await targets()).find((t) => t.type === "service_worker");
  expect("the worker found, to end it", Boolean(worker));
  if (worker) say("ended", await (await fetch(`http://127.0.0.1:${C}/json/close/${worker.id}`)).text());
  const { outcome, passOn } = await dying;
  expect("a worker ended after the send: ended by name, not passed on", !outcome.ok && outcome.placed === true && !passOn);
  const t0 = Date.now();
  while ((await tabs()) > 1 && Date.now() - t0 < 240_000) await new Promise((r) => setTimeout(r, 1000));
  expect(`its tab closed by itself, ${Math.round((Date.now() - t0) / 1000)} s later`, (await tabs()) === 1);
} finally {
  chrome.kill();
  await ended;
  await api.close();
  web.close();
  rmSync(work, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
say("result", bad ? `${bad} not ok` : "all ok");
process.exit(bad ? 1 : 0);
