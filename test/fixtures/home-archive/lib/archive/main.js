// A stand-in for googlong's lib/archive/main.js (card H1): speaks the pacing protocol on fd 3, in the mode ARCHIVE_TEST_MODE names. No network.
import { Socket } from "node:net";
import { createInterface } from "node:readline";

const mode = process.env.ARCHIVE_TEST_MODE ?? "claim";
const pipe = new Socket({ fd: 3, readable: true, writable: true });
const input = createInterface({ input: pipe });
const out = pipe;
const queue = [];
let waiter = null;
input.on("line", (line) => {
  const reply = JSON.parse(line);
  if (waiter) { const w = waiter; waiter = null; w(reply); } else queue.push(reply);
});
const say = (value) => out.write(`${JSON.stringify(value)}\n`);
const next = () => new Promise((resolve) => (queue.length ? resolve(queue.shift()) : (waiter = resolve)));
const ask = async (kind) => { say({ ask: "archive", kind }); return next(); };
const askPrimary = async (host, kind) => { say({ ask: "primary", host, kind }); return next(); };

// What a library prints on stdout must never be taken for the protocol; and the secret must come out scrubbed.
console.log("pdf.js says: Warning: TT: undefined function");
console.log(`debug ${process.env.ARCHIVE_TEST_SECRET ?? ""}`);
console.log('{"end":"none"}');

if (mode === "heap") {
  const hold = [];
  for (;;) hold.push(new Array(1e6).fill("x".repeat(64)));
}
if (mode === "crash") { console.error("boom"); process.exit(3); }
if (mode === "hang") setInterval(() => {}, 1000);
if (mode === "noise") { say("not an object"); }
if (mode === "none") { say({ end: "none", report: { jobs: 0 } }); process.exit(0); }
if (mode === "ocr") { console.log(`ocr=${process.env.ONEBROWSER_OCR ?? "absent"}`); }
if (mode === "claim" || mode === "ocr") {
  for (let i = 0; i < 2; i++) {
    const go = await ask("replay");
    if (!go.go) { say({ end: "waiting", until: go.until, why: go.why, report: { parts: 0 } }); process.exit(0); }
    say({ told: "archive", status: 200 });
  }
  const cdx = await ask("cdx");
  if (cdx.go) say({ told: "archive", status: 200, kind: "cdx" });
  say({ end: "claimed", report: { parts: 1, bytesIn: 1234 } });
  setTimeout(() => process.exit(0), 20);
}
if (mode === "giveback") {
  const go = await ask("replay");
  if (go.go) { say({ told: "archive", status: 429 }); const again = await ask("replay"); if (!again.go) process.exit(0); }
  process.exit(0);
}
if (mode === "primary") {
  // Card H2: robots first, then a fetch, then a fetch from a host nobody listed; the report says how many were granted.
  let granted = 0;
  let refused = 0;
  for (const [host, kind] of [["www.accessdata.fda.gov", "robots"], ["www.accessdata.fda.gov", "fetch"], ["www.fda.gov", "fetch"], ["elsewhere.example.com", "fetch"]]) {
    const reply = await askPrimary(host, kind);
    if (reply.go) { granted += 1; say({ told: "primary", host, status: 200, kind }); } else refused += 1;
  }
  say({ end: "claimed", report: { granted, refused } });
  setTimeout(() => process.exit(0), 20);
}
if (mode === "leave-silent") { process.exit(0); }
