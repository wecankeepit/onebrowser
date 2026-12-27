/** `fetch` keeps to HTTP/1.1 (src/net/http1.ts), shown on a real connection to a server that offers both. */
import { execFile, execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createSecureServer, type Http2SecureServer } from "node:http2";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const root = mkdtempSync(join(tmpdir(), "http1-"));
const cert = join(root, "cert.pem");
let server: Http2SecureServer;
let address: string;

beforeAll(async () => {
  const key = join(root, "key.pem");
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert, "-days", "2", "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost"], { stdio: "ignore" });
  server = createSecureServer({ key: readFileSync(key), cert: readFileSync(cert), allowHTTP1: true }, (request, response) => {
    let body = "";
    request.on("data", (chunk) => (body += String(chunk)));
    request.on("end", () => response.end(`${request.httpVersion} ${request.method} ${body}`));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  address = `https://localhost:${(server.address() as AddressInfo).port}/`;
});
afterAll(() => {
  server.close();
  rmSync(root, { recursive: true, force: true });
});

/** A process of its own, since the connections are shared by everything in one. */
const said = (first: string): Promise<string> =>
  new Promise((done, fail) => {
    const script = `${first}
      const one = async (init) => (await fetch(${JSON.stringify(address)}, init)).text();
      console.log((await Promise.all([one({}), one({ method: "POST", body: "a" }), one({ method: "PATCH", body: "b", signal: AbortSignal.timeout(5000) })])).join("|"));`;
    execFile(process.execPath, ["--input-type=module", "-e", script], { env: { PATH: process.env["PATH"], NODE_EXTRA_CA_CERTS: cert }, timeout: 20_000 }, (error, stdout) => (error ? fail(error) : done(stdout.trim())));
  });

describe("the daemon's own fetch", () => {
  it("keeps to HTTP/1.1 with a server that offers HTTP/2, bodies and time limits included", async () => {
    const first = pathToFileURL(join(import.meta.dirname, "..", "src", "net", "http1-first.ts")).href;
    expect(await said(`await import(${JSON.stringify(first)});`)).toBe("1.1 GET |1.1 POST a|1.1 PATCH b");
  });

  it.runIf(Number(process.versions.node.split(".")[0]) >= 26)("wouldn't by itself on this Node: once it does, src/net/http1.ts can go", async () => {
    expect(await said("")).toBe("2.0 GET |2.0 POST a|2.0 PATCH b");
  });

  it("is set by both mains right after the name lookup, before any other module", () => {
    for (const file of ["src/main.ts", "src/main-programs.ts"]) {
      const imports = [...readFileSync(file, "utf8").matchAll(/^import (?:.* from )?"([^"]+)";$/gm)].map((m) => m[1]);
      expect(imports.slice(0, 2), file).toEqual(["./net/cloud-lookup-first.ts", "./net/http1-first.ts"]);
    }
  });
});
