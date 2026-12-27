import { describe, expect, it } from "vitest";
import {
  allowsQueryToken,
  presentedToken,
  redactTokenInUrl,
  tokenMatches,
} from "../src/api/auth.ts";
import { createLogger } from "../src/logging.ts";

const TOKEN = "a-token";

describe("allowsQueryToken", () => {
  /**
   * This used to include the live view, and the assertion moved when the rule
   * did. `tailscale serve` fronts the daemon now, so a live-socket URL travels
   * through a proxy and nobody here knows what Tailscale records about proxied
   * paths. The live view exchanges the token for a one-time ticket instead.
   * The CDP proxy keeps the query because its clients are consumers with their
   * own HTTP libraries, which can set a header on the upgrade.
   */
  it("is true only for the CDP proxy", () => {
    expect(allowsQueryToken("/api/cdp/anon")).toBe(true);
    for (const path of [
      "/api/live/nytimes",
      "/api/live/ticket",
      "/api/status",
      "/api/config",
      "/api/search",
      "/api/cdp",
      "/ui/",
    ]) {
      expect(allowsQueryToken(path), path).toBe(false);
    }
  });
});

describe("presentedToken", () => {
  it("reads the bearer header on any path", () => {
    expect(presentedToken({ authorization: `Bearer ${TOKEN}` }, {}, "/api/status")).toBe(TOKEN);
  });

  it("reads ?token= only on the CDP proxy's path", () => {
    expect(presentedToken({}, { token: TOKEN }, "/api/cdp/anon")).toBe(TOKEN);
    // The live socket used to be here. It takes a one-time ticket now, checked
    // in the server's hook rather than by this function.
    expect(presentedToken({}, { token: TOKEN }, "/api/live/anon")).toBeNull();
    expect(presentedToken({}, { token: TOKEN }, "/api/status")).toBeNull();
  });

  it("prefers the header when both are present", () => {
    expect(presentedToken({ authorization: `Bearer ${TOKEN}` }, { token: "other" }, "/api/cdp/x"))
      .toBe(TOKEN);
  });

  it("returns null when nothing is presented", () => {
    expect(presentedToken({}, {}, "/api/status")).toBeNull();
    expect(presentedToken({ authorization: "Basic abc" }, {}, "/api/status")).toBeNull();
  });
});

describe("tokenMatches", () => {
  it("accepts only the exact token", () => {
    expect(tokenMatches(TOKEN, TOKEN)).toBe(true);
    for (const wrong of ["", "a-toke", "a-tokenx", "b-token"]) {
      expect(tokenMatches(TOKEN, wrong), wrong).toBe(false);
    }
  });
});

describe("redactTokenInUrl", () => {
  it("removes the token value and leaves everything else", () => {
    expect(redactTokenInUrl("/api/live/anon?token=secret")).toBe("/api/live/anon?token=REDACTED");
    expect(redactTokenInUrl("/api/live/anon?tab=2&token=secret&x=1")).toBe(
      "/api/live/anon?tab=2&token=REDACTED&x=1",
    );
  });

  it("leaves a URL with no token alone", () => {
    expect(redactTokenInUrl("/api/status")).toBe("/api/status");
    expect(redactTokenInUrl("/api/events?profile=anon")).toBe("/api/events?profile=anon");
  });
});

describe("request logging", () => {
  it("never writes the token, even when the URL carries one", () => {
    const lines: string[] = [];
    const logger = createLogger({
      destination: { write: (line: string) => lines.push(line) },
    });

    logger.info({ req: { method: "GET", url: "/api/live/anon?token=xxxxr-secret" } }, "incoming");

    expect(lines.join("")).not.toContain("xxxxr-secret");
    expect(lines.join("")).toContain("token=REDACTED");
  });
});
