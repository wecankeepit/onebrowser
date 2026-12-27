import { describe, expect, it } from "vitest";
import { clearGoogleCookies, googleCookies } from "../src/policy/google-cookies.ts";
import { isGoogleCookieDomain } from "../src/policy/google-domains.ts";

describe("isGoogleCookieDomain", () => {
  it("recognises the domains a Google session actually writes to", () => {
    // The session cookie lives on the parent domain, not on the auth host,
    // which is the whole reason the scope is not "the auth hosts".
    for (const domain of [
      ".google.com",
      "google.com",
      "accounts.google.com",
      ".accounts.google.com",
      "myaccount.google.com",
      ".youtube.com",
      "google.co.uk",
      ".gstatic.com",
    ]) {
      expect(isGoogleCookieDomain(domain), domain).toBe(true);
    }
  });

  it("leaves everything else alone", () => {
    for (const domain of [".nytimes.com", "ft.com", "notgoogle.com", "", "  "]) {
      expect(isGoogleCookieDomain(domain), domain).toBe(false);
    }
  });
});

describe("googleCookies", () => {
  it("picks out only the Google ones", () => {
    const cookies = [
      { name: "SID", domain: ".google.com" },
      { name: "nyt-a", domain: ".nytimes.com" },
      { name: "__Secure-1PSID", domain: ".google.com" },
      { name: "session", domain: "www.ft.com" },
    ];
    expect(googleCookies(cookies).map((c) => c.name)).toEqual(["SID", "__Secure-1PSID"]);
  });
});

describe("clearGoogleCookies", () => {
  function fakeClient(cookies: Array<{ name: string; domain: string; path?: string }>) {
    const calls: Array<{ method: string; params?: Record<string, unknown>; sessionId?: string }> =
      [];
    return {
      calls,
      client: {
        async send(method: string, params?: Record<string, unknown>, sessionId?: string) {
          calls.push({ method, ...(params ? { params } : {}), ...(sessionId ? { sessionId } : {}) });
          if (method === "Storage.getCookies") return { cookies };
          return {};
        },
      },
    };
  }

  it("deletes every Google cookie and nothing else", async () => {
    const { client, calls } = fakeClient([
      { name: "SID", domain: ".google.com", path: "/" },
      { name: "nyt-a", domain: ".nytimes.com" },
      { name: "LSID", domain: "accounts.google.com" },
    ]);

    expect(await clearGoogleCookies(client, "session-1")).toBe(2);

    const deletes = calls.filter((c) => c.method === "Network.deleteCookies");
    expect(deletes.map((c) => c.params!["name"])).toEqual(["SID", "LSID"]);
    // Cookies are the browser's; deleteCookies lives on a page session.
    expect(deletes.every((c) => c.sessionId === "session-1")).toBe(true);
  });

  it("defaults the path, since a cookie without one is still a cookie", async () => {
    const { client, calls } = fakeClient([{ name: "SID", domain: ".google.com" }]);
    await clearGoogleCookies(client, "s");
    expect(calls.find((c) => c.method === "Network.deleteCookies")!.params!["path"]).toBe("/");
  });

  it("keeps going when one cookie will not go", async () => {
    let first = true;
    const client = {
      async send(method: string) {
        if (method === "Storage.getCookies") {
          return {
            cookies: [
              { name: "a", domain: ".google.com" },
              { name: "b", domain: ".google.com" },
            ],
          };
        }
        if (first) {
          first = false;
          throw new Error("gone already");
        }
        return {};
      },
    };
    expect(await clearGoogleCookies(client, "s")).toBe(1);
  });

  it("does nothing when the browser has no Google cookies", async () => {
    const { client, calls } = fakeClient([{ name: "nyt-a", domain: ".nytimes.com" }]);
    expect(await clearGoogleCookies(client, "s")).toBe(0);
    expect(calls.filter((c) => c.method === "Network.deleteCookies")).toEqual([]);
  });
});
