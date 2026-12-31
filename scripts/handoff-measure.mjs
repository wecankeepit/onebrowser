// The handoff extension in a throwaway Chrome for Testing profile, against a fixture page of our own on 127.0.0.1 and the
// daemon's own route code on a test port (never the live daemon on 7700, never the owner's Chrome, never a real site).
// Our own fixture bytes only: node scripts/handoff-measure.mjs '[{"label":"x","path":"/abs/file.mp4","mime":"video/mp4"}]'. The extension is a copy with its two ports and its three site patterns pointed at the fixture.
// A case may carry `fault` (cards x4a, x4c), a cut made by the route's side of the fixture: {"kind":"stall"|"cut","afterMb":20,"times":N}: the
// body goes quiet (stall) or breaks (cut) after that many megabytes of each request, for the first N requests (all, where `times` is
// absent). With `removeFrame: true` the page takes the extension's frame out of the document once, after the extension has reported
// progress; with `strip: true` the page takes every foreign child of its root element out every 100 ms, as gemini's page does.
// Expected words (card x4c: a removed frame or a broken stream is followed by a new frame asking for the rest from the offset held, at
// most 12 frames a file, each advancing): a cut or a removal that is followed ends `1:set`, the sha256 matching, the cuts counted in
// `data-onebrowser-cuts`; a cut at every request ends `1:refused:stream:<MB>` after 12 frames; a stall ends `1:refused:stalled:<MB>`
// after 20 s.
import { chromium } from "playwright-core";
import Fastify from "fastify";
import { createServer } from "node:http";
import { Transform } from "node:stream";
import { crc32 } from "node:zlib";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync, createReadStream } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Handoffs, registerHandoffRoute } from "../src/seats/handoff.ts";

// Chrome for Testing from the Playwright cache (override with CHROME_FOR_TESTING).
const EXE = process.env["CHROME_FOR_TESTING"] ?? process.env.HOME + "/Library/Caches/ms-playwright/chromium-1234/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing";
const D = 17701, P = 17702;
const files = JSON.parse(process.argv[2]); // [{label, path, mime}]
const work = mkdtempSync(join(tmpdir(), "ob-handoff-measure-"));
const ext = join(work, "ext");
cpSync(fileURLToPath(new URL("../extension", import.meta.url)), ext, { recursive: true });
const man = JSON.parse(readFileSync(join(ext, "manifest.json"), "utf8"));
man.host_permissions = [`http://127.0.0.1:${D}/*`];
man.content_scripts[0].matches = [`http://127.0.0.1:${P}/*`];
// The page driver's worker and page code are no part of this measure, and its worker would ask the live daemon for a turn.
delete man.background;
man.content_scripts.length = 1;
man.web_accessible_resources[0].matches = [`http://127.0.0.1:${P}/*`];
writeFileSync(join(ext, "manifest.json"), JSON.stringify(man));
writeFileSync(join(ext, "bridge.js"), readFileSync(join(ext, "bridge.js"), "utf8").replace("127.0.0.1:7700", `127.0.0.1:${D}`));

const handoffs = new Handoffs();
const api = Fastify({ forceCloseConnections: true });
let fault = null;
let faulted = 0;
api.addHook("onSend", async (_request, _reply, payload) => {
  if (!fault || !payload || typeof payload.pipe !== "function") return payload;
  if (fault.times !== undefined && faulted >= fault.times) return payload;
  faulted++;
  const { kind, afterMb } = fault;
  let passed = 0;
  const cutter = new Transform({
    transform(chunk, _encoding, done) {
      if (passed >= afterMb * 1024 * 1024) return kind === "cut" ? done(new Error("cut")) : undefined; // a stall never calls back
      passed += chunk.length;
      done(null, chunk);
    },
  });
  payload.pipe(cutter);
  return cutter;
});
registerHandoffRoute(api, handoffs);
await api.listen({ host: "127.0.0.1", port: D });
const seenOrigins = [];
const PAGE = `<!doctype html><meta charset=utf-8><button id=plus onclick="openMenu()">+</button><div id=menu></div><pre id=out></pre>
<script>
window.__got = [];
window.__strip = false;
// A page that takes whatever it did not put in its root element out again (gemini's does, turn 333).
setInterval(() => { if (!window.__strip) return; for (const c of [...document.documentElement.children]) if (c.tagName !== 'HEAD' && c.tagName !== 'BODY') c.remove(); }, 100);
function openMenu(){ if(document.getElementById('up')) return; const i=document.createElement('input'); i.type='file'; i.id='up'; i.accept='image/*,video/*'; i.hidden=true;
 i.addEventListener('change', async ()=>{ const f=i.files[0]; if(!f) return; const t0=performance.now();
  // Read in chunks and keep a running CRC-32: holding a 396 MB file twice (buffer and digest) in the page swapped this 16 GB machine.
  const T=new Uint32Array(256); for(let n=0;n<256;n++){ let c=n; for(let k=0;k<8;k++) c=c&1?0xEDB88320^(c>>>1):c>>>1; T[n]=c>>>0; }
  let crc=0xFFFFFFFF, size=0; const rd=f.stream().getReader();
  for(;;){ const r=await rd.read(); if(r.done) break; const u=r.value; size+=u.length; for(let j=0;j<u.length;j++) crc=T[(crc^u[j])&255]^(crc>>>8); }
  window.__got.push({name:f.name,type:f.type,size:f.size,read:size,crc:((crc^0xFFFFFFFF)>>>0),readMs:Math.round(performance.now()-t0)}); i.value=''; });
 document.getElementById('menu').append(i); }
</script>`;
const site = createServer((req, res) => { res.setHeader("content-type", "text/html"); res.end(PAGE); });
await new Promise((r) => site.listen(P, "127.0.0.1", r));
const sha = (path) => new Promise((ok) => { let c = 0; createReadStream(path).on("data", (b) => { c = crc32(b, c); }).on("end", () => ok(c)); });

const profile = join(work, "profile");
const ctx = await chromium.launchPersistentContext(profile, { executablePath: EXE, headless: false, args: ["--no-first-run", "--no-default-browser-check", `--disable-extensions-except=${ext}`, `--load-extension=${ext}`], viewport: { width: 700, height: 400 } });
try {
  let page = ctx.pages()[0] ?? (await ctx.newPage());
  await page.goto(`http://127.0.0.1:${P}/`);
  await page.waitForFunction(() => document.documentElement.getAttribute("data-onebrowser"), null, { timeout: 15000 }).catch(() => {});
  console.log(JSON.stringify({ mark: await page.evaluate(() => document.documentElement.getAttribute("data-onebrowser")) }));
  let first = true;
  for (const c of files) {
    // A new tab for each case after the first (the old one closed): the fixture reads the whole file to hash it, and a second 396 MB read in one page never
    // finishes (measured: the same with no strip and no resume), which is the fixture's memory, not the extension's.
    if (!first) {
      const old = page;
      page = await ctx.newPage();
      await old.close();
      await page.goto(`http://127.0.0.1:${P}/`);
      await page.waitForFunction(() => document.documentElement.getAttribute("data-onebrowser"), null, { timeout: 15000 }).catch(() => {});
    }
    first = false;
    const want = await sha(c.path);
    const ref = handoffs.issue(c.path, c.mime);
    // The page's own request, with the page's Origin, is refused and does not spend the reference.
    const own = await page.evaluate(async (args) => { const r = await fetch(`http://127.0.0.1:${args.D}/api/handoff`, { method: "POST", body: args.ref, headers: { "content-type": "text/plain" } }).catch((e) => ({ status: "blocked:" + e.message })); return r.status; }, { D, ref });
    await page.click("#plus"); // the driver's "+" click: the input stands now
    fault = c.fault ?? null;
    faulted = 0;
    if (c.strip) await page.evaluate(() => { window.__strip = true; });
    const t0 = Date.now();
    await page.evaluate((r) => window.postMessage({ onebrowser: "attach", ref: r, n: 1 }, location.origin), ref);
    let word = null;
    let removed = false;
    const trail = [];
    for (let i = 0; i < 1200; i++) {
      word = await page.evaluate(() => document.documentElement.getAttribute("data-onebrowser-attach"));
      if (word && trail.at(-1) !== word) trail.push(word);
      // The page takes the extension's frame out once the extension has said how far it got.
      if (c.removeFrame && !removed && /working:\d+/.test(word ?? "") && !/working:0$/.test(word)) {
        removed = await page.evaluate(() => { const f = document.documentElement.querySelector("iframe"); f?.remove(); return !!f; });
      }
      if (word && !/working/.test(word)) break;
      await page.waitForTimeout(250);
    }
    const setMs = Date.now() - t0;
    if (c.strip) await page.evaluate(() => { window.__strip = false; });
    // A case that ends set has a file on the page to read; one that ends refused has none.
    if (/:set$/.test(word ?? "")) await page.waitForFunction(() => window.__got.length > 0, null, { timeout: 120000 }).catch(() => {});
    const got = await page.evaluate(() => window.__got.shift() ?? null);
    const cuts = await page.evaluate(() => document.documentElement.getAttribute("data-onebrowser-cuts"));
    console.log(JSON.stringify({ case: c.label, bytes: got?.size ?? null, word, trail: trail.length > 8 ? [...trail.slice(0, 4), "...", ...trail.slice(-3)] : trail, setMs, pageReadMs: got?.readMs ?? null, shaMatch: got ? got.crc === want && got.read === got.size : null, name: got?.name, type: got?.type, pageOwnFetchStatus: own, cuts, standing: handoffs.standing, counts: handoffs.counts, fault: c.fault ?? null }));
    handoffs.revoke([ref]);
    fault = null;
    await page.evaluate(() => document.documentElement.removeAttribute("data-onebrowser-attach"));
  }
} finally {
  await ctx.close();
  site.close();
  await api.close();
  rmSync(work, { recursive: true, force: true });
}
