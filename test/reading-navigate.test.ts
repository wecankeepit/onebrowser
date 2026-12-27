/**
 * Driving the claiming profile to the address the owner typed.
 *
 * **The navigation M27 deferred**, and the only place in the reading path where
 * the daemon makes a page happen rather than reading one that already had.
 * Everything the publisher sees comes from here, which is why the failures are
 * forwarded in the browser's own words rather than flattened.
 */
import { describe, expect, it } from "vitest";
import { NavigationFailed, navigateAndSettle } from "../src/reading/navigate.ts";

interface Call {
  method: string;
  params: Record<string, unknown>;
}

function fakeCdp(options: { errorText?: string; readyAfter?: number; attach?: boolean } = {}) {
  const calls: Call[] = [];
  let reads = 0;
  return {
    calls,
    async send(method: string, params: Record<string, unknown> = {}) {
      calls.push({ method, params });
      if (method === "Target.attachToTarget") {
        return options.attach === false ? {} : { sessionId: "S1" };
      }
      if (method === "Page.navigate") {
        return options.errorText ? { errorText: options.errorText } : { frameId: "F1" };
      }
      if (method === "Runtime.evaluate") {
        reads += 1;
        const ready = reads >= (options.readyAfter ?? 1);
        return { result: { value: ready ? "complete" : "loading" } };
      }
      return {};
    },
  };
}

const drive = (cdp: ReturnType<typeof fakeCdp>, url = "https://www.nytimes.com/live") =>
  navigateAndSettle({ cdp, targetId: "T1", url, loadTimeoutMs: 300, pollMs: 5 });

describe("driving a profile to an address", () => {
  it("navigates the tab it was told to, and waits for the document", async () => {
    const cdp = fakeCdp({ readyAfter: 3 });
    await drive(cdp);

    const navigate = cdp.calls.find((c) => c.method === "Page.navigate");
    expect(navigate!.params["url"]).toBe("https://www.nytimes.com/live");

    const attach = cdp.calls.find((c) => c.method === "Target.attachToTarget");
    expect(attach!.params["targetId"], "a tab was guessed rather than named").toBe("T1");

    expect(
      cdp.calls.filter((c) => c.method === "Runtime.evaluate").length,
      "it did not wait for the page",
    ).toBeGreaterThanOrEqual(3);
  });

  /**
   * **Giving up is not a failure.** A page still loading after the budget has
   * usually rendered its article and is waiting on a font or an ad, and a
   * reader would rather have the piece than a spinner — the recorder keeps
   * running, so what arrives late still arrives.
   */
  it("records what loaded rather than failing, when a page never finishes", async () => {
    const cdp = fakeCdp({ readyAfter: Number.MAX_SAFE_INTEGER });
    await expect(drive(cdp)).resolves.toBeUndefined();
  });

  /**
   * `net::ERR_BLOCKED_BY_CLIENT` is **our own navigation watch refusing**, and
   * a reader who typed an address and got a blank page has nothing to act on.
   * Chrome's words are forwarded rather than flattened into "could not open".
   */
  it("forwards the browser's own reason for refusing an address", async () => {
    const cdp = fakeCdp({ errorText: "net::ERR_BLOCKED_BY_CLIENT" });
    const failure = await drive(cdp).then(
      () => null,
      (error: unknown) => error as Error,
    );

    expect(failure).toBeInstanceOf(NavigationFailed);
    expect(failure!.message).toContain("net::ERR_BLOCKED_BY_CLIENT");
  });

  it("says so when there is no tab to drive", async () => {
    const cdp = fakeCdp({ attach: false });
    await expect(drive(cdp)).rejects.toBeInstanceOf(NavigationFailed);
  });

  /**
   * An attached session is a thing the browser holds until told otherwise —
   * on every path, including the one where the navigation was refused.
   */
  it("releases the session whatever happened", async () => {
    for (const cdp of [fakeCdp(), fakeCdp({ errorText: "net::ERR_FAILED" })]) {
      await drive(cdp).catch(() => undefined);
      expect(
        cdp.calls.filter((c) => c.method === "Target.detachFromTarget").length,
        "a session was left attached",
      ).toBe(1);
    }
  });
});
