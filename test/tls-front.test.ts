import { mkdtempSync, rmSync } from "node:fs";
import { connect } from "node:tls";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { pino } from "pino";
import { caPaths, ensureCa } from "../src/tls/ca.ts";
import {
  ASSET_PATH,
  assetTarget,
  contextFor,
  startFront,
  targetFor,
  type FrontDeps,
} from "../src/tls/front.ts";

const logger = pino({ level: "silent" });
const root = mkdtempSync(join(tmpdir(), "onebrowser-front-"));
const paths = caPaths(root);
const DOMAINS = ["nytimes.com", "pgcmls.info"];

afterAll(() => rmSync(root, { recursive: true, force: true }));

const deps = (over: Partial<FrontDeps> = {}): FrontDeps => ({
  domains: () => DOMAINS,
  caPaths: paths,
  logger,
  fetch: async () => ({ kind: "page", html: "<html><body>a page</body></html>" }),
  ...over,
});

describe("which name a request is really for", () => {
  it("rebuilds the site's own URL from the Host and the path", () => {
    expect(
      targetFor({ headers: { host: "www.nytimes.com" }, url: "/2026/09/08/x.html?a=b" } as never),
    ).toBe("https://www.nytimes.com/2026/09/08/x.html?a=b");
  });

  it("ignores the port the phone connected on", () => {
    expect(targetFor({ headers: { host: "www.nytimes.com:8443" }, url: "/" } as never)).toBe(
      "https://www.nytimes.com/",
    );
  });

  it("has nothing to serve without a Host", () => {
    expect(targetFor({ headers: {}, url: "/" } as never)).toBeNull();
  });
});

describe("assets from outside the answered domains", () => {
  it("comes back through a path on the site's own name", () => {
    expect(
      assetTarget({ url: `${ASSET_PATH}?url=${encodeURIComponent("https://cdn.example/x.png")}` } as never),
    ).toBe("https://cdn.example/x.png");
  });

  it("is not an asset request when the path is something else", () => {
    expect(assetTarget({ url: "/2026/09/08/x.html" } as never)).toBeNull();
  });

  /** A path that can fetch on request is a path worth being narrow about. */
  it("refuses a scheme that is not http or https", () => {
    for (const url of ["file:///etc/passwd", "gopher://x/", "javascript:alert(1)"]) {
      expect(assetTarget({ url: `${ASSET_PATH}?url=${encodeURIComponent(url)}` } as never), url).toBeNull();
    }
  });
});

describe("which certificate the handshake gets", () => {
  it("mints one for a name a profile claims", async () => {
    await ensureCa(DOMAINS, paths);
    expect(await contextFor("www.nytimes.com", deps())).not.toBeNull();
  }, 60_000);

  /**
   * No context rather than a certificate that would be rejected: a clean TLS
   * failure names the problem, where a rejected certificate looks like an
   * attack to the person holding the phone.
   */
  it("has none for a name outside the constraints", async () => {
    await ensureCa(DOMAINS, paths);
    expect(await contextFor("bank.example", deps())).toBeNull();
  }, 60_000);

  it("caches, so a second connection is not a second signature", async () => {
    await ensureCa(DOMAINS, paths);
    const cache = new Map();
    const first = await contextFor("www.nytimes.com", deps(), cache);
    const second = await contextFor("www.nytimes.com", deps(), cache);
    expect(second).toBe(first);
  }, 60_000);
});

describe("a real handshake", () => {
  it("serves the page under the site's own name, with the CA's certificate", async () => {
    const ca = await ensureCa(DOMAINS, paths);
    const front = await startFront(deps(), { port: 0, address: "127.0.0.1" });
    try {
      const html = await new Promise<string>((resolve, reject) => {
        const socket = connect(
          {
            host: "127.0.0.1",
            port: front.port,
            servername: "www.nytimes.com",
            ca: [ca.cert],
            // The certificate is for the name, and we dialled an address.
            checkServerIdentity: () => undefined,
          },
          () => {
            socket.write("GET /x HTTP/1.1\r\nHost: www.nytimes.com\r\nConnection: close\r\n\r\n");
          },
        );
        const chunks: Buffer[] = [];
        socket.on("data", (chunk) => chunks.push(chunk));
        socket.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
        socket.on("error", reject);
      });
      expect(html).toContain("200");
      expect(html).toContain("a page");
    } finally {
      await front.stop();
    }
  }, 60_000);

  it("refuses the handshake for a name it may not vouch for", async () => {
    await ensureCa(DOMAINS, paths);
    const front = await startFront(deps(), { port: 0, address: "127.0.0.1" });
    try {
      const failed = await new Promise<boolean>((resolve) => {
        const socket = connect(
          { host: "127.0.0.1", port: front.port, servername: "bank.example", rejectUnauthorized: false },
          () => resolve(false),
        );
        socket.on("error", () => resolve(true));
        socket.setTimeout(5_000, () => resolve(false));
      });
      expect(failed).toBe(true);
    } finally {
      await front.stop();
    }
  }, 60_000);
});
