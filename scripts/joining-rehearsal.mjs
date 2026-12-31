#!/usr/bin/env node
/**
 * The rehearsal of docs/joining-ceremony.md: whole throwaway installations of onebrowser on one Linux computer that is itself thrown away (a container), joined
 * through their own pages in a browser. Real: the daemons, their pages, their files, TLS and the login check. Stood in for: Tailscale's program and its `serve`, the key store
 * (`secret-tool`), the window on the screen (`zenity`) and Codex. No account, no key and no address of anybody's.
 *
 *   sudo env REHEARSAL=throwaway node scripts/joining-rehearsal.mjs <folder that isn't there yet>
 *
 * It needs root, for port 443, /etc/hosts and a `zenity` of the system's own, and refuses where a real Tailscale, zenity or onebrowser is. The daemons run
 * under the account of uid 1000.
 */
import { execFileSync, spawn } from "node:child_process";
import { appendFileSync, chmodSync, chownSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:https";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { createSecureContext } from "node:tls";
import { buildScratchConfig } from "../src/config/scratch.ts";

const root = process.argv[2] && resolve(process.argv[2]);
const UID = 1000;
if (process.env.REHEARSAL !== "throwaway" || process.platform !== "linux" || process.getuid() !== 0 || !root || existsSync(root)) throw new Error("see the head of this file: only on a computer that is itself thrown away");
for (const real of ["/usr/bin/tailscale", "/usr/sbin/tailscaled", "/usr/bin/zenity", "/usr/bin/secret-tool"]) if (existsSync(real)) throw new Error(`${real} is there: this isn't a throwaway computer`);

const NAMES = ["desk", "lap", "study"];
const LOGIN = "somebody@example.com";
const DOMAIN = "made-up-tailnet.ts.net";
const SHOTS = join(root, "shots");
const own = (path) => (chownSync(path, UID, UID), path);
const dir = (path) => (mkdirSync(path, { recursive: true }), own(path));
const program = (path, text) => (writeFileSync(path, text), chmodSync(path, 0o755), path);
dir(root);
dir(SHOTS);
dir(join(root, "bin"));
const NODE = process.execPath;

const computers = NAMES.map((name, i) => ({ name, i, port: 17700 + i, ip: `100.64.0.${i + 1}`, id: `n${name}CNTRL`, host: `${name}.${DOMAIN}`, home: join(root, name), child: null }));
const phone = { name: "phone", ip: "100.64.0.9", id: "nphoneCNTRL", host: `phone.${DOMAIN}` };
const on = new Set([...NAMES, "phone"]);
/** Who asked whom through the made-up `serve`. */
const passed = [];

/* ---------------------------------------------------------------- stand-ins */

const state = join(root, "tailnet.json");
const tellTailnet = () => writeFileSync(state, JSON.stringify([...computers, phone].map(({ name, ip, id, host }) => ({ name, ip, id, host, on: on.has(name) }))));
tellTailnet();
program(
  join(root, "bin", "tailscale"),
  `#!${NODE}
const all = JSON.parse(require("fs").readFileSync(${JSON.stringify(state)}, "utf8")), me = process.env.REHEARSAL_ME, args = process.argv.slice(2).join(" ");
const row = (one) => ({ ID: one.id, HostName: one.name, DNSName: one.host + ".", UserID: 7, TailscaleIPs: [one.ip], Online: one.on });
const self = all.find((one) => one.name === me);
if (args === "status --json") console.log(JSON.stringify({ BackendState: "Running", Self: row(self), Peer: { ...Object.fromEntries(all.filter((one) => one !== self).map((one) => ["nodekey:" + one.name, row(one)])),
  "nodekey:friend": { ID: "nfriendCNTRL", DNSName: "friend.${DOMAIN}.", UserID: 8, TailscaleIPs: ["100.64.0.20"], Online: true }, "nodekey:server": { ID: "nserverCNTRL", DNSName: "server.${DOMAIN}.", UserID: 7, Tags: ["tag:server"], TailscaleIPs: ["100.64.0.21"], Online: true } },
  User: { 7: { LoginName: ${JSON.stringify(LOGIN)} } }, CurrentTailnet: { MagicDNSEnabled: true }, CertDomains: [self.host] }));
else if (args === "serve status --json") console.log(JSON.stringify({ TCP: { 443: { HTTPS: true } }, Web: { [self.host + ":443"]: { Handlers: { "/": { Proxy: "http://127.0.0.1:" + process.env.REHEARSAL_PORT } } } } }));
else process.exit(1);
`,
);
program(
  join(root, "bin", "secret-tool"),
  `#!${NODE}
const fs = require("fs"), file = process.env.HOME + "/made-up-key-store.json", args = process.argv.slice(2), at = (name) => args[args.indexOf(name) + 1];
if (fs.existsSync(process.env.HOME + "/locked")) { console.error("Cannot get secret of a locked object"); process.exit(1); }
const all = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, "utf8")) : {}, name = at("service") + "/" + at("account");
if (args[0] === "store") { all[name] = fs.readFileSync(0, "utf8"); fs.writeFileSync(file, JSON.stringify(all), { mode: 0o600 }); }
else if (args[0] === "lookup") { if (!(name in all)) process.exit(1); process.stdout.write(all[name]); }
else if (args[0] === "clear") { delete all[name]; fs.writeFileSync(file, JSON.stringify(all)); }
`,
);
program(join(root, "bin", "codex"), "#!/bin/sh\necho 'codex-cli 0.0.0-stand-in'\n");
const asked = own((writeFileSync(join(root, "windows.jsonl"), ""), join(root, "windows.jsonl")));
const answer = join(root, "answer");
program("/usr/bin/zenity", `#!${NODE}\nconst fs = require("fs");\nfs.appendFileSync(${JSON.stringify(asked)}, JSON.stringify({ on: process.env.REHEARSAL_ME, args: process.argv.slice(2) }) + "\\n");\nprocess.exit(fs.existsSync(${JSON.stringify(answer)}) ? 0 : 1);\n`);
const sayYes = (yes) => (yes ? writeFileSync(answer, "") : rmSync(answer, { force: true }));
const windows = () => readFileSync(asked, "utf8").trim().split("\n").filter(Boolean).map((line) => JSON.parse(line));

appendFileSync("/etc/hosts", [...computers, phone, { host: `friend.${DOMAIN}` }, { host: `server.${DOMAIN}` }].map(({ host }) => `127.0.0.1 ${host}\n`).join(""));
const ssl = (...args) => execFileSync("openssl", args, { cwd: root, stdio: "pipe" });
ssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "ca.key", "-out", "ca.pem", "-days", "2", "-subj", "/CN=made up for a rehearsal");
ssl("req", "-newkey", "rsa:2048", "-nodes", "-keyout", "leaf.key", "-out", "leaf.csr", "-subj", `/CN=*.${DOMAIN}`);
writeFileSync(join(root, "leaf.ext"), `subjectAltName=DNS:*.${DOMAIN}\n`);
ssl("x509", "-req", "-in", "leaf.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial", "-out", "leaf.pem", "-days", "2", "-extfile", "leaf.ext");

/** Whose program holds the other end, as `tailscaled` knows it by the address: here by the process, and any other is the phone. */
function callerOf(port) {
  const hex = port.toString(16).toUpperCase().padStart(4, "0");
  const inode = ["/proc/net/tcp", "/proc/net/tcp6"].filter(existsSync).flatMap((file) => readFileSync(file, "utf8").split("\n")).map((line) => line.trim().split(/\s+/)).find((cells) => cells[1]?.endsWith(`:${hex}`) && cells[2]?.endsWith(":01BB"))?.[9];
  return (
    computers.find(({ child }) => {
      try {
        return child && readdirSync(`/proc/${child.pid}/fd`).some((fd) => {
          try {
            return readlinkSync(`/proc/${child.pid}/fd/${fd}`) === `socket:[${inode}]`;
          } catch {
            return false;
          }
        });
      } catch {
        return false;
      }
    }) ?? phone
  );
}
const tls = { key: readFileSync(join(root, "leaf.key")), cert: readFileSync(join(root, "leaf.pem")) };
createServer({ ...tls, SNICallback: (_name, done) => done(null, createSecureContext(tls)) }, (from, to) => {
  const there = computers.find(({ host }) => host === from.headers.host);
  const caller = (from.socket.caller ??= callerOf(from.socket.remotePort));
  passed.push(`${caller.name}>${from.headers.host?.split(".")[0]} ${from.method} ${from.url}`);
  if (!there?.child || !on.has(there.name) || !on.has(caller.name)) return from.socket.destroy();
  // As `serve` does it: whatever the caller wrote in these is replaced.
  const headers = { ...from.headers, "x-forwarded-for": caller.ip, "x-forwarded-host": there.host, "x-forwarded-proto": "https", "tailscale-user-login": LOGIN, "tailscale-user-name": "Somebody" };
  from.pipe(request({ host: "127.0.0.1", port: there.port, method: from.method, path: from.url, headers }, (said) => (to.writeHead(said.statusCode, said.headers), said.pipe(to))).on("error", () => from.socket.destroy()));
}).on("tlsClientError", (error) => console.log("   TLS:", error.message)).listen(443, "0.0.0.0");

// However this ends, nothing of it goes on running.
process.on("exit", () => {
  for (const { child } of computers) child?.kill("SIGKILL");
  rmSync("/usr/bin/zenity", { force: true });
});

/* ---------------------------------------------------------------- the installations */

/** Made-up keys: the laptop has two, and a second one for the first name later. */
const KEYS = { MADE_UP_KEY: "made-up-value-one-7f3a", OTHER_MADE_UP_KEY: "made-up-value-two-91bc" };
const ANOTHER = "made-up-value-three-c05e";
for (const one of computers) one.names = Object.keys(KEYS);
computers[1].keys = { ...KEYS };
const HERE = resolve(import.meta.dirname, "..");

const settings = (one) => {
  const config = buildScratchConfig({ port: one.port, cdpPort: 7770 + one.i, headless: true });
  config.node = one.name;
  config.profiles[0].enabled = false;
  config.daemon.ui_identity = { tailscale_user: LOGIN };
  config.programs = { enabled: true, parallel: 4, parallel_total: 4, surfaces: { codex: { enabled: true, binary: join(root, "bin", "codex") }, "claude-code": { enabled: false } } };
  if (one.names) config.node_keys = { names: one.names };
  return config;
};
async function start(one) {
  for (const sub of ["", ".config", ".config/onebrowser", "data", "cache", "logs"]) dir(join(one.home, sub));
  own((writeFileSync(join(one.home, ".config/onebrowser/profiles.yaml"), JSON.stringify(settings(one))), join(one.home, ".config/onebrowser/profiles.yaml")));
  // Its own copy of the program, since `.env` lies in the program's folder.
  const app = join(one.home, "app");
  if (!existsSync(app)) {
    mkdirSync(app);
    for (const entry of readdirSync(HERE)) if (!["node_modules", ".git", ".env"].includes(entry)) cpSync(join(HERE, entry), join(app, entry), { recursive: true });
    symlinkSync(join(HERE, "node_modules"), join(app, "node_modules"));
  }
  if (one.keys) own((writeFileSync(join(app, ".env"), Object.entries(one.keys).map(([name, value]) => `${name}=${value}\n`).join(""), { mode: 0o600 }), join(app, ".env")));
  one.child = spawn(NODE, ["src/main.ts", "--config", join(one.home, ".config/onebrowser/profiles.yaml")], {
    cwd: app,
    uid: UID,
    gid: UID,
    env: { PATH: `${join(root, "bin")}:/usr/bin:/bin`, HOME: one.home, LANG: "C.UTF-8", DISPLAY: ":99", ONEBROWSER_DATA_DIR: join(one.home, "data"), ONEBROWSER_CACHE_DIR: join(one.home, "cache"), ONEBROWSER_LOG_DIR: join(one.home, "logs"), ONEBROWSER_BACKUP_DIR: join(one.home, "no-drive"), ONEBROWSER_TAILSCALE: join(root, "bin", "tailscale"), NODE_EXTRA_CA_CERTS: join(root, "ca.pem"), REHEARSAL_ME: one.name, REHEARSAL_PORT: String(one.port) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  one.said = "";
  for (const out of [one.child.stdout, one.child.stderr]) out.on("data", (text) => (one.said += text));
  await until(`${one.name} is up`, async () => (await fetch(`http://127.0.0.1:${one.port}/api/health`)).ok, 60_000);
  one.token = readFileSync(join(one.home, ".config/onebrowser/token"), "utf8").trim();
}
async function stop(one, signal = "SIGTERM") {
  const { child } = one;
  const ended = new Promise((done) => child.once("exit", done));
  child.kill(signal);
  await ended;
  one.child = null;
}
async function until(what, test, ms = 30_000) {
  const end = Date.now() + ms;
  for (;;) {
    const last = await Promise.resolve().then(test).catch(() => false);
    if (last) return last;
    if (Date.now() > end) throw new Error(`not within ${ms / 1000} s: ${what}`);
    await new Promise((done) => setTimeout(done, 200));
  }
}
const get = async (one, path) => (await fetch(`http://127.0.0.1:${one.port}${path}`, { headers: { authorization: `Bearer ${one.token}` } })).json();
const joining = (one) => get(one, "/api/joining");
const codexOf = async (one) => (await joining(one)).turns?.programs?.find?.(({ program: name }) => name === "codex")?.mine ?? null;

let steps = 0;
function check(what, ok, more = "") {
  if (!ok) throw new Error(`NOT SO: ${what} ${more}`);
  console.log(`${String(++steps).padStart(2)} ok  ${what}`);
}

const { chromium } = createRequire("/opt/node-tools/")("playwright");
const browser = await chromium.launch({ args: ["--no-sandbox", "--no-proxy-server"] });
async function open(one) {
  const page = await browser.newPage({ viewport: { width: 1000, height: 900 } });
  await page.addInitScript((token) => localStorage.setItem("onebrowser.token", token), one.token);
  page.on("pageerror", (error) => console.log(`   page of ${one.name}: ${error.message}`));
  await page.goto(`http://127.0.0.1:${one.port}/ui/`);
  await page.waitForSelector("#join button", { timeout: 20_000 });
  return page;
}
const press = (page, label) => page.locator("#join button", { hasText: new RegExp(`^${label}$`) }).first().click();
const says = (page, text, ms = 20_000) => until(`the page says ${text}`, async () => (await page.locator("#join").innerText()).match(text), ms);
const shot = (page, name) => page.locator("#computers-section").screenshot({ path: join(SHOTS, `${name}.png`) });

/** One joins the other, by hand on both pages. */
async function join2(fresh, freshPage, keeper, keeperPage, label = "Connect it to my others") {
  await press(freshPage, label);
  await press(freshPage, "Look");
  await says(freshPage, /Found:/);
  await press(freshPage, "Show a code");
  await says(freshPage, /good for ten minutes/);
  const code = await freshPage.locator("#join .big").innerText();
  await press(keeperPage, "Add a computer");
  await keeperPage.fill("#join-code", code);
  sayYes(true);
  await press(keeperPage, "Go on");
  await says(freshPage, /show these two words/);
  await says(keeperPage, /which must be these/);
  return { code, here: await freshPage.locator("#join .big").innerText(), there: await keeperPage.locator("#join .big").innerText() };
}

/* ---------------------------------------------------------------- the rehearsal */

const [desk, lap, study] = computers;
let failed = false;
try {
  await Promise.all(computers.map(start));
  check("three installations are up, each with its own folders", true);
  const before = passed.length;
  await new Promise((done) => setTimeout(done, 5_000));
  check("none asks another anything by itself", passed.length === before && before === 0, passed.join());
  const pages = Object.fromEntries(await Promise.all(computers.map(async (one) => [one.name, await open(one)])));

  // A wrong code, and a no in the window.
  await press(pages.lap, "Connect it to my others");
  await press(pages.lap, "Look");
  await says(pages.lap, /Found:/);
  check("the look asked the person's own computers and nobody else's device", passed.every((line) => /^lap>(desk|study|phone) GET \/api\/join\/hello$/.test(line)) && passed.length === 3, passed.join());
  await press(pages.lap, "Show a code");
  await says(pages.lap, /good for ten minutes/);
  await shot(pages.lap, "1-code");
  const code = await pages.lap.locator("#join .big").innerText();
  await press(pages.desk, "Add a computer");
  await pages.desk.fill("#join-code", code.replace(/.$/, (last) => (last === "0" ? "1" : "0")));
  await press(pages.desk, "Go on");
  await says(pages.desk, /No computer is waiting with this code/);
  check("a wrong code lets nobody in, and no window opens for it", windows().length === 0);
  sayYes(false);
  await pages.desk.fill("#join-code", code);
  await press(pages.desk, "Go on");
  await says(pages.desk, /didn't agree/);
  check("a no in the window lets nobody in", windows().length === 1 && (await joining(desk)).is === "single" && (await joining(lap)).is === "single");
  await press(pages.lap, "Cancel");
  await press(pages.desk, "OK");
  await pages.desk.waitForSelector("#join button");

  const words = await join2(lap, pages.lap, desk, pages.desk);
  await shot(pages.lap, "2-words-new");
  await shot(pages.desk, "2-words-keeper");
  check("both screens show the same two words, and nobody is in yet", words.here === words.there && (await joining(desk)).is === "single");
  await press(pages.lap, "Yes");
  await until("joined", async () => (await joining(lap)).is === "in" && (await joining(desk)).is === "keeper");
  check("one yes each, and they belong together", true);
  await until("the turns are divided 2 and 2", async () => (await codexOf(desk)) === 2 && (await codexOf(lap)) === 2, 240_000);
  check("Codex's four turns are 2 and 2", true);
  await shot(pages.desk, "3-joined-keeper");
  await shot(pages.lap, "3-joined-new");

  // From a joined computer nothing is pressed on another.
  const pressedOn = (caller) => new Promise((done, failed) => {
    // As the browser there sends it, and `serve` passes it on.
    const headers = { "content-type": "application/json", host: desk.host, origin: `https://${desk.host}`, "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors", "x-forwarded-for": caller.ip, "x-forwarded-proto": "https", "x-forwarded-host": desk.host, "tailscale-user-login": LOGIN };
    request({ host: "127.0.0.1", port: desk.port, method: "POST", path: "/api/joining/look", headers }, async (said) => done({ status: said.statusCode, ...JSON.parse(Buffer.concat(await said.toArray()).toString()) })).on("error", failed).end("{}");
  });
  const [fromLap, fromPhone] = [await pressedOn(lap), await pressedOn(phone)];
  check("a press sent from the joined computer counts for nothing on the other, and one from the phone counts", fromLap.status === 403 && fromLap.no === "joined" && fromPhone.status === 409 && fromPhone.error === "not_now", JSON.stringify([fromLap, fromPhone]));

  // A third one, let in by the one that keeps the list.
  await press(pages.desk, "OK");
  const third = await join2(study, pages.study, desk, pages.desk);
  await press(pages.study, "Yes");
  await until("the third is in", async () => (await joining(study)).is === "in" && (await joining(lap)).computers.length === 3, 90_000 + 300_000);
  await until("2, 1 and 1", async () => (await codexOf(desk)) === 2 && (await codexOf(lap)) === 1 && (await codexOf(study)) === 1, 480_000);
  check("a third computer joins by one code, and the turns are 2, 1 and 1", third.here === third.there);

  // Keys, by the Keys page: from the laptop to the third, which only the keeper's word makes known to it.
  const keysPage = async (one) => {
    const page = await browser.newPage({ viewport: { width: 1000, height: 1400 } });
    await page.addInitScript((token) => localStorage.setItem("onebrowser.token", token), one.token);
    page.on("pageerror", (error) => console.log(`   Keys page of ${one.name}: ${error.message}`));
    await page.goto(`http://127.0.0.1:${one.port}/ui/keys.html`);
    return page;
  };
  const cardOf = (page, name) => page.locator("#peers section", { has: page.locator("h2", { hasText: new RegExp(`^${name}$`) }) });
  const rowsOf = async (one, name) => (await get(one, "/api/node-keys")).peers.find((peer) => peer.name === name)?.names ?? [];
  const stateOf = async (one, to, key) => (await rowsOf(one, to)).find((row) => row.name === key);
  await until("the laptop knows what the third lacks", async () => (await stateOf(lap, "study", "MADE_UP_KEY"))?.there === "lacks", 200_000);
  pages.lapKeys = await keysPage(lap);
  await cardOf(pages.lapKeys, "study").waitFor();
  await pages.lapKeys.screenshot({ path: join(SHOTS, "4-keys-before.png"), fullPage: true });
  const sendAll = async () => {
    const card = cardOf(pages.lapKeys, "study");
    await card.locator("button", { hasText: /^Send \d keys? to study$/ }).click();
  };
  sayYes(false);
  const asked4 = windows().length;
  await sendAll();
  await until("a window asked", () => windows().length === asked4 + 1);
  await new Promise((done) => setTimeout(done, 1_500));
  const text = windows().at(-1).args.join(" ");
  check("the window names the new computer and who let it in; a no sends nothing", /Send 2 keys to study\?/.test(text) && /New: let in by desk on /.test(text) && (await stateOf(lap, "study", "MADE_UP_KEY")).last === null, text);
  sayYes(true);
  await sendAll();
  await until("both keys are there", async () => (await get(study, "/api/node-keys")).names.filter((row) => row.name in KEYS && row.here).length === 2, 200_000);
  /** What a computer's made-up key store holds, as it was before it was written in pieces (held.ts). */
  const stored = (one) => Object.values(JSON.parse(readFileSync(join(one.home, "made-up-key-store.json"), "utf8"))).map((text) => Buffer.from(text.split(".").at(-1), "base64url").toString()).join("\n");
  check("two keys went from one joined computer to another, and the one that passed them on has neither", Object.values(KEYS).every((value) => stored(study).includes(value) && !stored(desk).includes(value)));
  await until("the laptop hears it", async () => (await stateOf(lap, "study", "MADE_UP_KEY")).last?.state === "received", 200_000);
  await pages.lapKeys.waitForTimeout(6_000);
  await pages.lapKeys.screenshot({ path: join(SHOTS, "5-keys-sent.png"), fullPage: true });

  // Another key under a name the third has.
  await stop(lap);
  lap.keys = { ...KEYS, MADE_UP_KEY: ANOTHER };
  await start(lap);
  await until("the laptop knows the third again", async () => (await stateOf(lap, "study", "MADE_UP_KEY"))?.there === "has", 200_000);
  const again = (await get(lap, "/api/node-keys")).peers.find((peer) => peer.name === "study");
  const byToken = await fetch(`http://127.0.0.1:${lap.port}/api/node-keys/peers/${again.node}/send`, { method: "POST", headers: { authorization: `Bearer ${lap.token}`, "content-type": "application/json" }, body: JSON.stringify({ code: again.code, names: ["MADE_UP_KEY"], replace: true }) });
  check("a program that only has the token sends nothing", byToken.status === 403, String(byToken.status));
  await pages.lapKeys.reload();
  const card = cardOf(pages.lapKeys, "study");
  await card.waitFor();
  await card.locator("summary", { hasText: /^The other/ }).click();
  const row = card.locator("li", { hasText: /^MADE_UP_KEY/ });
  if (!(await row.locator("input").isChecked())) await row.locator("input").click();
  await card.locator("label", { hasText: "Replace what is already there" }).locator("input").check();
  await card.locator("button", { hasText: "Send 1 key to study" }).click();
  const offers = async () => (await get(study, "/api/node-keys")).offers;
  await until("the third asks", async () => (await offers()).length === 1, 200_000);
  check("another key for the same name waits on the computer that gets it, which keeps its own meanwhile", /asks there first/.test(windows().at(-1).args.join(" ")) && stored(study).includes(KEYS.MADE_UP_KEY) && !stored(study).includes(ANOTHER), windows().at(-1).args.join(" "));
  pages.studyKeys = await keysPage(study);
  await pages.studyKeys.locator("#offers button", { hasText: "Take it" }).waitFor();
  await pages.studyKeys.screenshot({ path: join(SHOTS, "6-offer.png"), fullPage: true });
  await pages.studyKeys.locator("#offers button", { hasText: "Take it" }).click();
  await until("it is taken", () => stored(study).includes(ANOTHER) && !stored(study).includes(KEYS.MADE_UP_KEY));
  check("it takes the old one's place after a press there", (await offers()).length === 0);
  await pages.lapKeys.close();
  await pages.studyKeys.close();

  // The one that keeps the list ends abruptly and comes back.
  await stop(desk, "SIGKILL");
  await stop(lap);
  await start(lap);
  await new Promise((done) => setTimeout(done, 8_000));
  check("with the keeper gone, a joined computer starts with the turns it had", (await codexOf(lap)) === 1, String(await codexOf(lap)));
  await start(desk);
  await until("the keeper is as it was", async () => (await joining(desk)).computers.length === 3 && (await codexOf(desk)) === 2);
  check("the keeper comes back with its list and its turns", true);
  Object.assign(pages, { desk: await open(desk), lap: await open(lap) });

  // Taking one away, and leaving.
  sayYes(true);
  await press(pages.desk, "Take away");
  await until("lap hears it", async () => (await joining(lap)).is === "out", 400_000);
  check("a computer that is taken away hears it and starts no turns", (await codexOf(lap)) === 0, String(await codexOf(lap)));
  await pages.lap.reload();
  await pages.lap.waitForSelector("#join button");
  await press(pages.lap, "Use it alone");
  await until("lap is alone with all turns", async () => (await joining(lap)).is === "single" && (await joining(lap)).turns?.programs?.length === undefined);
  await press(pages.study, "Leave");
  await until("study is alone", async () => (await joining(study)).is === "single");
  await until("desk is alone again", async () => (await joining(desk)).is === "single", 200_000);
  check("all three are single again, by their own pages", true);

  // The key store is locked: said in words.
  own((writeFileSync(join(lap.home, "locked"), ""), join(lap.home, "locked")));
  await pages.lap.reload();
  await pages.lap.waitForSelector("#join button");
  await press(pages.lap, "Connect it to my others");
  await press(pages.lap, "Look");
  await says(pages.lap, /Found:/);
  await press(pages.lap, "Show a code");
  await says(pages.lap, /key store doesn't open/, 40_000);
  check("a locked key store is said in words", true);
  rmSync(join(lap.home, "locked"));

  // Nothing secret in what they wrote down.
  const secrets = computers.flatMap(({ home }) => Object.values(JSON.parse(readFileSync(join(home, "made-up-key-store.json"), "utf8"))).map(String));
  for (const one of computers) {
    const wrote = one.said + readdirSync(join(one.home, "logs")).map((file) => readFileSync(join(one.home, "logs", file), "utf8")).join("") + JSON.stringify(await get(one, "/api/events?limit=500"));
    check(`${one.name}: no key, code or word of the ceremony in a log or an event`, ![...secrets, ...Object.values(KEYS), ANOTHER, code, words.code, third.code, words.here, third.here].some((secret) => secret.length > 5 && wrote.toLowerCase().includes(secret.toLowerCase())));
  }
  check("every request between them was one of the ceremony's", passed.every((line) => / (GET \/api\/join\/hello|POST \/api\/join\/(note|fetch|back|open|say|knock|visit))$/.test(line)), [...new Set(passed)].join());
  console.log(`\nall ${steps} as they should be; ${passed.length} requests between the computers, ${windows().length} windows`);
} catch (error) {
  failed = true;
  console.log(String(error.stack ?? error));
  console.log("the last between them:", passed.slice(-8).join(" | "));
  for (const page of browser.contexts().flatMap((context) => context.pages())) console.log(page.url(), "says:", (await page.locator("#join").innerText().catch(() => "")).replaceAll("\n", " / "));
  for (const one of computers) if (one.child) console.log(one.name, JSON.stringify(await joining(one).catch(() => null)), one.said.split("\n").filter((line) => line.includes("join/") || !line.includes('"level":30')).slice(-6).join("\n").slice(-900));
} finally {
  await browser.close().catch(() => undefined);
  process.exit(failed ? 1 : 0);
}
