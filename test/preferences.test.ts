/**
 * What Chrome is told not to do with a credential.
 *
 * The owner was shown "Save password?" during a live run, clicked it, and
 * was then offered "Sign in to Chrome". Neither should have been on the table:
 * the daemon's .env is the only place a credential lives, and a signed-in
 * Chrome is one click from the class boundary.
 */
import { mkdtemp, readFile, rm, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { seedProfilePreferences, seededPreferences } from "../src/chrome/preferences.ts";
import { chromeArgs } from "../src/chrome/flags.ts";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "onebrowser-prefs-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

const read = async (): Promise<Record<string, any>> =>
  JSON.parse(await readFile(join(dir, "Default", "Preferences"), "utf8"));

describe("the preference seed", () => {
  it("turns off the password manager and the prompt that comes with it", () => {
    const seeded = JSON.parse(seededPreferences(null));

    expect(seeded.credentials_enable_service).toBe(false);
    expect(seeded.credentials_enable_autosignin).toBe(false);
    expect(seeded.profile.password_manager_enabled).toBe(false);
  });

  it("turns off signing in to Chrome, on this start and the next", () => {
    const seeded = JSON.parse(seededPreferences(null));

    expect(seeded.signin.allowed).toBe(false);
    expect(seeded.signin.allowed_on_next_startup).toBe(false);
    expect(seeded.sync.requested).toBe(false);
  });

  it("turns off the other things Chrome offers to remember", () => {
    const seeded = JSON.parse(seededPreferences(null));

    expect(seeded.autofill.profile_enabled).toBe(false);
    expect(seeded.autofill.credit_card_enabled).toBe(false);
  });

  /**
   * Everything else in that file is Chrome's. The daemon has no business
   * rewriting a profile's history, its window geometry, or the sessions it is
   * holding — which is the whole reason a subs profile has a profile directory.
   */
  it("keeps everything it did not come to change", () => {
    const before = JSON.stringify({
      profile: { name: "Person 1", exit_type: "Normal", content_settings: { x: 1 } },
      browser: { isConnected: () => true, window_placement: { top: 40 } },
      signin: { PasswordSignInPromoShownCount: 3 },
    });
    const after = JSON.parse(seededPreferences(before));

    expect(after.profile.name).toBe("Person 1");
    expect(after.profile.exit_type).toBe("Normal");
    expect(after.profile.content_settings).toEqual({ x: 1 });
    expect(after.browser.window_placement.top).toBe(40);
    expect(after.signin.PasswordSignInPromoShownCount).toBe(3);
    // And still did what it came for.
    expect(after.profile.password_manager_enabled).toBe(false);
    expect(after.signin.allowed).toBe(false);
  });

  it("starts from the seed rather than refusing when the file is unreadable", () => {
    const after = JSON.parse(seededPreferences("{not json at all"));
    expect(after.credentials_enable_service).toBe(false);
  });

  it("does not mistake a non-object for something to merge into", () => {
    expect(JSON.parse(seededPreferences("[1,2,3]")).signin.allowed).toBe(false);
    expect(JSON.parse(seededPreferences("null")).signin.allowed).toBe(false);
  });

  it("replaces a value that is in the way of a section it needs", () => {
    // Chrome would never write this, but a merge that assumes it will not is a
    // merge that throws on the day it does.
    const after = JSON.parse(seededPreferences(JSON.stringify({ signin: "yes please" })));
    expect(after.signin.allowed).toBe(false);
  });
});

describe("seeding a profile directory", () => {
  it("creates Default/Preferences when the profile is new", async () => {
    seedProfilePreferences(dir);

    expect((await read()).credentials_enable_service).toBe(false);
  });

  it("merges into one that is already there", async () => {
    await mkdir(join(dir, "Default"), { recursive: true });
    await writeFile(
      join(dir, "Default", "Preferences"),
      JSON.stringify({ profile: { name: "kept" }, credentials_enable_service: true }),
    );

    seedProfilePreferences(dir);
    const after = await read();

    expect(after.profile.name).toBe("kept");
    expect(after.credentials_enable_service).toBe(false);
  });

  it("leaves nothing half-written behind", async () => {
    seedProfilePreferences(dir);
    seedProfilePreferences(dir);

    // The temporary file is renamed over the real one, never left.
    await expect(readFile(join(dir, "Default", "Preferences.onebrowser"))).rejects.toThrow();
  });
});

describe("the launch flags", () => {
  it("disable sync, which the preference seed cannot do alone", () => {
    expect(chromeArgs({ userDataDir: "/tmp/x", cdpPort: 7710 })).toContain("--disable-sync");
  });

  it("are headed unless a test asks otherwise", () => {
    // The daemon never passes headless: a headed Chrome is the premise, and it
    // is what makes the live view a takeover rather than a puppet show.
    expect(chromeArgs({ userDataDir: "/tmp/x", cdpPort: 7710 })).not.toContain("--headless=new");
    expect(chromeArgs({ userDataDir: "/tmp/x", cdpPort: 7710, headless: false })).not.toContain(
      "--headless=new",
    );
    expect(chromeArgs({ userDataDir: "/tmp/x", cdpPort: 7710, headless: true })).toContain(
      "--headless=new",
    );
  });

  it("still do not announce themselves as automation", () => {
    const args = chromeArgs({ userDataDir: "/tmp/x", cdpPort: 7710 });
    expect(args).not.toContain("--enable-automation");
    expect(args).not.toContain("--headless");
  });
});
