/**
 * The cookie-file read at the end of a hand-off: names, hosts, the persistent flag and times, never a value.
 * The fixture jar has Chrome's column names and a canary in both value columns.
 */
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { describeCookies, readCookieFile, summarizeCookies } from "../src/chrome/cookie-file.ts";

const CANARY = "CANARY-VALUE-DO-NOT-LEAK";
/** Chrome's epoch: microseconds since 1601-01-01. */
const chromeTime = (iso: string) => (Date.parse(iso) / 1000 + 11644473600) * 1_000_000;

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "cookie-fixture-"));
  mkdirSync(join(dir, "Default"));
  const db = new DatabaseSync(join(dir, "Default", "Cookies"));
  db.exec(`CREATE TABLE cookies (creation_utc INTEGER NOT NULL, host_key TEXT NOT NULL, top_frame_site_key TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL, value TEXT NOT NULL, encrypted_value BLOB NOT NULL, path TEXT NOT NULL DEFAULT '/',
    expires_utc INTEGER NOT NULL, is_secure INTEGER NOT NULL DEFAULT 1, is_httponly INTEGER NOT NULL DEFAULT 0,
    last_access_utc INTEGER NOT NULL DEFAULT 0, has_expires INTEGER NOT NULL DEFAULT 1, is_persistent INTEGER NOT NULL DEFAULT 1,
    last_update_utc INTEGER NOT NULL)`);
  const insert = db.prepare("INSERT INTO cookies (creation_utc, host_key, name, value, encrypted_value, expires_utc, has_expires, is_persistent, last_update_utc) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
  const row = (host: string, name: string, created: string, updated: string, expires: string | null) =>
    insert.run(chromeTime(created), host, name, CANARY, Buffer.from(CANARY), expires ? chromeTime(expires) : 0, expires ? 1 : 0, expires ? 1 : 0, chromeTime(updated));
  row(".example.com", "old_pref", "2026-11-24T10:00:00Z", "2026-11-24T10:00:00Z", "2027-11-24T10:00:00Z");
  row(".example.com", "login_token", "2026-12-06T22:27:00Z", "2026-12-06T22:27:30Z", "2026-12-07T22:27:00Z");
  row("www.example.com", "sess", "2026-12-06T22:27:10Z", "2026-12-06T22:27:10Z", null);
  row(".elsewhere.test", "other", "2026-12-06T22:27:10Z", "2026-12-06T22:27:10Z", "2027-01-01T00:00:00Z");
  db.close();
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("readCookieFile", () => {
  it("reads host, name, persistence and times for the profile's own domains, newest first", () => {
    const rows = readCookieFile(dir, ["example.com"])!;
    expect(rows.map((r) => `${r.host} ${r.name}`)).toEqual([".example.com login_token", "www.example.com sess", ".example.com old_pref"]);
    expect(rows[0]).toEqual({
      host: ".example.com",
      name: "login_token",
      persistent: true,
      created: "2026-12-06T22:27:00.000Z",
      updated: "2026-12-06T22:27:30.000Z",
      expires: "2026-12-07T22:27:00.000Z",
    });
    expect(rows[1]).toMatchObject({ name: "sess", persistent: false, expires: null });
  });

  it("never carries a value, in the rows, the summary or the line", () => {
    const rows = readCookieFile(dir, ["example.com"])!;
    const summary = summarizeCookies(rows, "2026-12-06T22:26:00.000Z");
    expect(JSON.stringify([rows, summary, describeCookies(summary)])).not.toContain(CANARY);
    expect(Object.keys(rows[0]!).sort()).toEqual(["created", "expires", "host", "name", "persistent", "updated"]);
  });

  it("summarizes what was written since the hand-off began, and counts the session ones", () => {
    const summary = summarizeCookies(readCookieFile(dir, ["example.com"])!, "2026-12-06T22:26:00.000Z");
    expect(summary).toMatchObject({ total: 3, session: 1, written_total: 2 });
    expect(describeCookies(summary)).toBe(
      "cookie file at the quit: 3 on its own sites, 1 session; 2 written since the hand-off began: example.com login_token (persistent); www.example.com sess (session)",
    );
    expect(describeCookies(summarizeCookies([], "2026-12-06T22:26:00.000Z"))).toBe("cookie file at the quit: 0 on its own sites, 0 session; 0 written since the hand-off began");
  });

  it("leaves nothing behind and answers null for a profile with no file", () => {
    const before = readdirSync(tmpdir()).filter((n) => n.startsWith("onebrowser-cookies-"));
    readCookieFile(dir, ["example.com"]);
    expect(readdirSync(tmpdir()).filter((n) => n.startsWith("onebrowser-cookies-"))).toEqual(before);
    expect(readCookieFile(join(dir, "nowhere"), ["example.com"])).toBeNull();
  });
});
