/**
 * Card RA1 (24 December 2026): a sign-in attempt that ended at a check is not re-armed by `.env`'s time or a recipe change; a standby's lapse while the holder is signed
 * in does not ring the phone; and an address in an event's words has no query string. Stand-ins only: no site, no Chrome, no recipe run.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { NotifyHandler } from "../src/challenge/handler.ts";
import { DisabledNotifier } from "../src/notify/index.ts";
import type { Challenge } from "../src/store/index.ts";
import { readFileSync, readdirSync } from "node:fs";
import { checkRequired, loadRecipes, loginRequired } from "../src/recipes/index.ts";
import { withoutQueries } from "../src/recipes/run.ts";
import { INSTAGRAM, landing } from "../src/recipes/social-sign-in.ts";
import { baseConfig, yaml, TEST_QUIET_FILE } from "./helpers.ts";

await loadRecipes();

let registry: Registry;
let store: Store;
let envMtime = 1000;

beforeEach(() => {
  envMtime = 1000;
  const doc = baseConfig() as { profiles: Array<Record<string, unknown>> };
  doc.profiles.push({
    id: "social-linkedin",
    class: "subs",
    cdp_port: 7714,
    domains: ["linkedin.com"],
    login_urls: ["https://www.linkedin.com/login*"],
    sign_in: { recipe: "linkedin" },
    secrets: { account_email: "value:someone@example.com", account_password: "env:LINKEDIN_PASSWORD" },
  });
  store = new Store(":memory:");
  registry = new Registry({ config: parseConfig(yaml(doc)), store, version: "0.1.0", startedAt: new Date(), bindAddress: "127.0.0.1", port: 7700, quietFile: TEST_QUIET_FILE, envMtime: () => envMtime });
});

describe("an attempt that ended at a check", () => {
  it("is re-armed by a new .env time when it failed some other way (as before)", () => {
    store.recordSignInAttempt("social-linkedin", envMtime);
    store.noteSignInFailure("social-linkedin", "the sign-in page came back after submitting");
    envMtime = 2000;
    expect(registry.signInAllowed("social-linkedin")).toBe(true);
  });

  it("is not re-armed by a new .env time, and says so in its record", () => {
    store.recordSignInAttempt("social-linkedin", envMtime);
    store.noteSignInCheck("social-linkedin", "Instagram put a captcha in front of the sign-in");
    expect(store.signInAttempt("social-linkedin")!.outcome).toBe("checked");
    envMtime = 2000;
    expect(registry.signInAllowed("social-linkedin")).toBe(false);
    expect(registry.signInAllowed("social-linkedin", Date.now(), true)).toBe(false);
    expect(store.queryEvents({ profile: "social-linkedin", type: "challenge.sign_in_rearmed", limit: 5 })).toHaveLength(0);
  });

  it("is ended by the owner's own look: the record cleared", () => {
    store.recordSignInAttempt("social-linkedin", envMtime);
    store.noteSignInCheck("social-linkedin", "a captcha");
    store.clearSignInAttempt("social-linkedin");
    expect(registry.signInAllowed("social-linkedin")).toBe(true);
  });
});

describe("what a recipe's stop counts as a check", () => {
  it("is only what is certainly a check: checkRequired says so, loginRequired does not", () => {
    expect((checkRequired("answer", "Instagram is asking for a code") as { check?: true }).check).toBe(true);
    expect(checkRequired("answer", "x").ok).toBe(false);
    expect((loginRequired("answer", "a captcha, or a rejected password") as { check?: true }).check).toBeUndefined();
  });

  it("never marks an either-or text as a check: no checking call in a recipe carries words about a rejected password or an either-or (LinkedIn's of 27 November among them)", () => {
    const dir = "src/recipes";
    const marked: string[] = [];
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".ts"))) {
      const source = readFileSync(`${dir}/${file}`, "utf8");
      for (const m of source.matchAll(/\b(?:checking|checkRequired)\(/g)) {
        const at = m.index ?? 0;
        if (source.slice(Math.max(0, at - 30), at).includes("function")) continue;
        const text = source.slice(at, source.indexOf(");", at));
        marked.push(`${file}: ${text.replace(/\s+/g, " ").slice(0, 160)}`);
        expect(text, `${file}: a certain-check call carries an either-or`).not.toMatch(/\beither\b|may have been rejected|was rejected|or the password|rejected the credential/i);
      }
    }
    expect(marked.length).toBeGreaterThan(10);
    // LinkedIn's sentence of 27 November, which is not a check: it stays a plain login_required.
    const linkedin = readFileSync(`${dir}/linkedin.ts`, "utf8");
    const either = linkedin.indexOf("Either LinkedIn wants something this daemon did not recognise");
    expect(either).toBeGreaterThan(0);
    expect(linkedin.slice(Math.max(0, either - 200), either)).toMatch(/loginRequired\(\s*"answer"/);
  });

  it("reads Instagram's reCAPTCHA landing as a check, not an unknown answer", () => {
    expect(landing(INSTAGRAM, "https://www.instagram.com/auth_platform/recaptcha/?apc=x&token=y")).toBe("challenge");
    expect(landing(INSTAGRAM, "https://www.instagram.com/recaptcha/")).toBe("challenge");
    expect(landing(INSTAGRAM, "https://www.instagram.com/accounts/login/")).toBe("sign-in");
  });
});

describe("an address in an event's words", () => {
  it("has no query string or fragment", () => {
    expect(withoutQueries("landed on https://www.instagram.com/auth_platform/recaptcha/?apc=x&token=one-time#top and stopped")).toBe(
      "landed on https://www.instagram.com/auth_platform/recaptcha/ and stopped",
    );
    expect(withoutQueries("(https://a.example/p?q=1)")).toBe("(https://a.example/p)");
    expect(withoutQueries("no address here")).toBe("no address here");
  });
});

describe("a standby's lapse while the holder's session is good", () => {
  const challenge = (over: Partial<Challenge> = {}): Challenge => ({
    id: "ch_ra1",
    profile: "social-linkedin",
    kind: "login",
    url: "https://www.linkedin.com/login",
    title: "Log in",
    detected_at: new Date().toISOString(),
    detected_during: "keepalive",
    session_id: null,
    handler: "notify",
    resolved_at: null,
    resolution: null,
    resolve_seconds: null,
    acknowledged_at: null,
    ...over,
  });
  const run = async (standbyCovered: boolean | undefined, over: Partial<Challenge> = {}) => {
    const notifier = new DisabledNotifier();
    const events: Array<{ type: string; msg: string }> = [];
    await new NotifyHandler().handle(challenge(over), {
      profile: registry.profile("social-linkedin")!,
      cdp: null,
      notifier,
      store,
      dashboardUrl: "http://100.101.102.103:7700/ui/",
      ...(standbyCovered === undefined ? {} : { standbyCovered }),
      record: (event: { level: string; type: string; msg: string }) => events.push({ type: event.type, msg: event.msg }),
      resolve: () => {},
    });
    return { notifier, events };
  };

  it("sends nothing and says why in an event", async () => {
    const { notifier, events } = await run(true);
    expect(notifier.suppressed).toHaveLength(0);
    expect(events.map((e) => e.type)).toEqual(["notify.skipped"]);
    expect(events[0]!.msg).toContain("standby");
  });

  it("rings as before for the holder, and for a rehearsal even on a standby", async () => {
    expect((await run(false)).notifier.suppressed).toHaveLength(1);
    expect((await run(undefined)).notifier.suppressed).toHaveLength(1);
    expect((await run(true, { detected_during: "rehearsal" })).notifier.suppressed).toHaveLength(1);
  });
});

describe("a standby's wall, through the registry's own question (card RA1, with a stand-in for the holds)", () => {
  /** Every method the registry may ask of the holds answers "no" unless it is named here. */
  const holds = (own: Partial<Record<"governs" | "held" | "known" | "living" | "pause", unknown>> = {}) =>
    new Proxy(
      {
        governs: () => own.governs ?? true,
        held: () => own.held ?? false,
        known: () => own.known ?? true,
        livingHolderDocument: () => (own.living === false ? null : { holder: "linuxbox", holdUntil: Date.now() + 60_000 }),
        pauseOpen: () => (own.pause as string | null | undefined) ?? null,
      } as Record<string, unknown>,
      { get: (target, name: string) => target[name] ?? (() => false) },
    ) as never;

  /** A wall on the profile with the holds as given; resolves to what the phone was and was not told. */
  const wall = async (state: Parameters<typeof holds>[0]) => {
    registry.setHolds(holds(state));
    registry.raiseChallenge({ profile: "social-linkedin", kind: "captcha", url: "https://www.linkedin.com/login", reason: "a bot check", during: "keepalive" });
    const notifier = registry.notifier as unknown as { suppressed: unknown[] };
    await vi.waitFor(
      () => expect(notifier.suppressed.length > 0 || store.queryEvents({ profile: "social-linkedin", type: "notify.skipped", limit: 5 }).length > 0).toBe(true),
      { timeout: 5_000, interval: 5 },
    );
    return { rang: notifier.suppressed.length, skipped: store.queryEvents({ profile: "social-linkedin", type: "notify.skipped", limit: 5 }).map((e) => e.msg) };
  };

  it("does not ring while the holder's hold is running and no pause is open, and says so in an event", async () => {
    const seen = await wall({});
    expect(seen.rang).toBe(0);
    expect(seen.skipped.join(" ")).toContain("standby");
  });

  it("rings where the holder is not renewing (its hold has run out): this node is about to take over", async () => {
    expect((await wall({ living: false })).rang).toBe(1);
  });

  it("rings where the holder has an open pause (its own failure)", async () => {
    expect((await wall({ pause: "login:social-linkedin" })).rang).toBe(1);
  });

  it("rings where this node is the holder", async () => {
    expect((await wall({ held: true })).rang).toBe(1);
  });
  it("rings where nothing is governed by hold", async () => {
    expect((await wall({ governs: false })).rang).toBe(1);
  });
  it("rings where the document has not been read yet", async () => {
    expect((await wall({ known: false })).rang).toBe(1);
  });
});
