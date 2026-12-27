import { describe, expect, it } from "vitest";
import { fetchThroughProfile, MAX_ASSET_BYTES, type CdpLike } from "../src/reading/fetch.ts";

/**
 * Fetching one asset through the profile's own browser.
 *
 * Tested against a fake CDP rather than a real one, because the flow — attach,
 * find a frame, load, read the stream to eof, release both handles — is where
 * the mistakes live, and a test that needs a browser is a test that is run
 * rarely. The thin edge that remains untested is whether Chrome answers these
 * calls as documented, and that is what the e2e will say.
 */
function fakeCdp(script: Record<string, (params: Record<string, unknown>) => unknown>): {
  cdp: CdpLike;
  calls: Array<{ method: string; params: Record<string, unknown>; sessionId?: string }>;
} {
  const calls: Array<{ method: string; params: Record<string, unknown>; sessionId?: string }> = [];
  return {
    calls,
    cdp: {
      async send(method, params = {}, sessionId) {
        calls.push({ method, params, sessionId });
        const handler = script[method];
        if (!handler) return {};
        return (handler(params) ?? {}) as Record<string, unknown>;
      },
    },
  };
}

const ATTACHED = {
  "Target.getTargets": () => ({ targetInfos: [{ targetId: "t1", type: "page" }] }),
  "Target.attachToTarget": () => ({ sessionId: "s1" }),
  "Page.getFrameTree": () => ({ frameTree: { frame: { id: "f1" } } }),
};

describe("fetching an asset through the profile's browser", () => {
  it("returns the bytes, the status and the type", async () => {
    let reads = 0;
    const { cdp, calls } = fakeCdp({
      ...ATTACHED,
      "Network.loadNetworkResource": () => ({
        resource: {
          success: true,
          httpStatusCode: 200,
          stream: "h1",
          headers: { "Content-Type": "image/png" },
        },
      }),
      "IO.read": () => {
        reads += 1;
        return reads === 1
          ? { data: Buffer.from("PNG").toString("base64"), base64Encoded: true, eof: false }
          : { data: Buffer.from("DATA").toString("base64"), base64Encoded: true, eof: true };
      },
    });

    const got = await fetchThroughProfile(cdp, "https://publisher.invalid/a.png", "t1");
    expect(got).not.toBeNull();
    expect(got!.status).toBe(200);
    // Header casing is the origin's choice, not ours.
    expect(got!.contentType).toBe("image/png");
    expect(got!.body.toString()).toBe("PNGDATA");

    /**
     * **Credentials included is the whole point.** The subscription is why the
     * mini fetches rather than the tablet, and an asset behind the owner's
     * own session must resolve.
     */
    const load = calls.find((c) => c.method === "Network.loadNetworkResource")!;
    expect((load.params["options"] as Record<string, unknown>)["includeCredentials"]).toBe(true);
    expect(load.params["url"]).toBe("https://publisher.invalid/a.png");
  });

  it("reads a text stream as text", async () => {
    const { cdp } = fakeCdp({
      ...ATTACHED,
      "Network.loadNetworkResource": () => ({
        resource: { success: true, httpStatusCode: 200, stream: "h1", headers: { "content-type": "text/css" } },
      }),
      "IO.read": () => ({ data: ".a{color:red}", eof: true }),
    });
    const got = await fetchThroughProfile(cdp, "https://publisher.invalid/a.css", "t1");
    expect(got!.body.toString()).toBe(".a{color:red}");
  });

  /**
   * A stream handle and an attached session are each something the browser
   * holds until told otherwise. **Released on the failure paths too**, which is
   * where a leak actually happens.
   */
  it("releases the stream and the session even when the read fails", async () => {
    const { cdp, calls } = fakeCdp({
      ...ATTACHED,
      "Network.loadNetworkResource": () => ({
        resource: { success: true, stream: "h1", headers: {} },
      }),
      // Neither data nor eof: the shape that would spin for ever.
      "IO.read": () => ({ eof: false }),
    });

    expect(await fetchThroughProfile(cdp, "https://publisher.invalid/a.png", "t1")).toBeNull();
    expect(calls.some((c) => c.method === "IO.close"), "the handle").toBe(true);
    expect(calls.some((c) => c.method === "Target.detachFromTarget"), "the session").toBe(true);
  });

  it("gives up rather than growing without limit", async () => {
    const chunk = Buffer.alloc(1024 * 1024, 0x41).toString("base64");
    const { cdp } = fakeCdp({
      ...ATTACHED,
      "Network.loadNetworkResource": () => ({
        resource: { success: true, stream: "h1", headers: {} },
      }),
      // Never ends. The cap is what stops it, not the origin's good manners.
      "IO.read": () => ({ data: chunk, base64Encoded: true, eof: false }),
    });
    expect(await fetchThroughProfile(cdp, "https://publisher.invalid/huge.bin", "t1")).toBeNull();
    expect(MAX_ASSET_BYTES).toBeGreaterThan(0);
  });

  it("answers null when the origin refused", async () => {
    const { cdp } = fakeCdp({
      ...ATTACHED,
      "Network.loadNetworkResource": () => ({ resource: { success: false, httpStatusCode: 403 } }),
    });
    expect(await fetchThroughProfile(cdp, "https://publisher.invalid/paywalled.jpg", "t1")).toBeNull();
  });

  it("answers null when there is no page to fetch from", async () => {
    const { cdp } = fakeCdp({ "Target.getTargets": () => ({ targetInfos: [] }) });
    expect(await fetchThroughProfile(cdp, "https://publisher.invalid/a.png", "t1")).toBeNull();
  });

  /**
   * A missing content type is not a guess. `octet-stream` renders nothing and
   * claims nothing, which is better than asserting `text/html` at a viewer.
   */
  it("does not invent a content type", async () => {
    const { cdp } = fakeCdp({
      ...ATTACHED,
      "Network.loadNetworkResource": () => ({
        resource: { success: true, httpStatusCode: 200, stream: "h1", headers: {} },
      }),
      "IO.read": () => ({ data: "x", eof: true }),
    });
    const got = await fetchThroughProfile(cdp, "https://publisher.invalid/a", "t1");
    expect(got!.contentType).toBe("application/octet-stream");
  });
});
