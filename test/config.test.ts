import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ConfigError } from "../src/config/errors.ts";
import { parseConfig } from "../src/config/load.ts";
import { parseSecretRef } from "../src/secrets/index.ts";
import { configYaml, yaml } from "./helpers.ts";

/** Parse and return the problems, failing the test if the config was accepted. */
function problemsOf(text: string): { path: string; message: string }[] {
  try {
    parseConfig(text, "profiles.yaml");
  } catch (error) {
    if (error instanceof ConfigError) return error.problems;
    throw error;
  }
  throw new Error("expected the config to be rejected, but it was accepted");
}

describe("a valid config", () => {
  it("accepts the base document", () => {
    const config = parseConfig(configYaml());
    expect(config.profiles.map((p) => p.id)).toEqual(["anon", "nytimes"]);
  });

  it("accepts config/profiles.example.yaml", () => {
    const config = parseConfig(readFileSync("config/profiles.example.yaml", "utf8"));
    /**
     * **The roster is not asserted at all, and that is the finding.**
     *
     * It was thirteen names here, so the example could not gain a profile
     * without an edit in this file — and a hand-maintained list asserts what
     * somebody last remembered rather than what the file is.
     *
     * The obvious replacements are all worthless, and each was checked rather
     * than assumed by mutating a copy of the example and watching what
     * happened. `parseConfig` **already rejects** a duplicate id, a duplicate
     * `cdp_port`, a port outside the reserved band, a domain claimed twice, and
     * a second `anon` — that last with its own sentence, *"exactly one profile
     * of class anon is allowed"*. So every one of them is a check that **cannot
     * fail on anything that reached this line.**
     *
     * Which is the answer to what the old list was testing: **nothing except
     * whether somebody had remembered to update it.** Two properties below do
     * fire, and they are the file's whole share of the job.
     */

    /**
     * A keep-alive that visits a host the profile does not claim would be
     * refused by `decideNavigation` at run time and looks perfectly fine here:
     * a paste from another profile's block is the way it happens. Nothing
     * upstream checks it, so this does.
     */
    for (const profile of config.profiles) {
      const keepalive = (profile as { keepalive?: { url: string } }).keepalive;
      if (!keepalive) continue;
      const host = new URL(keepalive.url).hostname.toLowerCase();
      const claimed = (profile as { domains?: readonly string[] }).domains ?? [];
      expect(
        claimed.some((domain) => host === domain || host.endsWith(`.${domain}`)),
        `${profile.id} keeps alive ${host}, which it does not claim: ${claimed.join(", ")}`,
      ).toBe(true);
    }

    /**
     * **This list stays hardcoded, and it is the only one that should be.**
     *
     * The roster is unasserted because nothing about it can fail. *What a fresh
     * clone launches* is the opposite: the example is what somebody copies, and
     * a profile that starts a Chrome because it was pasted is the mistake this
     * arrangement cannot afford — which is exactly why the `social-linkedin`
     * assertions below were written. One name is a short thing to maintain
     * and a loud thing to change (card OS1: nothing that holds an identity
     * ships on).
     *
     * **`ft` was here until this assertion existed.** It carried no `enabled`
     * field, the schema defaults that to `true`, and so a fresh clone started a
     * Chrome for ft.com — while being described as a disabled illustration
     * twice in one day, by two people, neither of whom looked. It ships
     * `enabled: false` now.
     *
     * By name and not by count, for exactly that reason: a count would have
     * been four either way and would have hidden which four.
     */
    expect(config.profiles.filter((p) => p.enabled).map((p) => p.id)).toEqual(["anon"]);

    expect(config.daemon.bind).toBe("tailscale");

    /**
     * M19 ships in the example off, and the example is what someone copies.
     * A profile that carries the owner's real name and launches because it
     * was pasted is the one mistake this arrangement cannot afford.
     */
    const social = config.profiles.find((p) => p.id === "social-linkedin")!;
    expect(social.enabled).toBe(false);
    expect(social.grant_sessions).toBe(false);
    expect(social.reachable_by_consumers).toBe(true);
    expect(social.domains).toEqual(["linkedin.com"]);

    /**
     * Wired is the first profile that lists credentials nothing types: `.env`
     * is the registry of every domain with one, not a list of what is
     * automated. What makes that safe is that it carries no recipe at all.
     */
    const wired = config.profiles.find((p) => p.id === "wired")!;
    expect(wired.enabled).toBe(false);
    expect(wired.class === "subs" && wired.sign_in).toBeNull();
    expect(wired.class === "subs" && wired.refresh).toBeNull();
    expect(wired.class === "subs" && wired.keepalive?.calibrated).toBe(false);
    // The form is not on wired.com, so the identity host has to be listed or
    // the round trip is not allowed.
    expect(wired.class === "subs" && wired.login_urls).toContain("https://id.condenast.com/*");

    /**
     * The first Google-auth profile. Section 13 forbids this daemon typing the
     * primary Google password, a 2-step code, or anything a passkey replaces —
     * so it holds the account's address and **no password key at all**, absent
     * rather than empty, so nothing invites a future reader to fill it.
     */
    const runpod = config.profiles.find((p) => p.id === "runpod")!;
    expect(runpod.class === "subs" && runpod.login).toBe("google");
    expect(runpod.class === "subs" && Object.keys(runpod.secrets)).toEqual(["account_email"]);
    expect(runpod.class === "subs" && runpod.sign_in).toBeNull();
    expect(runpod.enabled).toBe(false);

    /**
     * The five news subscriptions added in M21 carry a `signed_in_when` rather
     * than `calibrated: false`. Each was read off the real signed-in page by
     * the keep-alive's own counted candidate read, so a fresh copy of this file
     * starts with a marker known to match something.
     *
     * The Post's is the one worth asserting by shape. Its control's full label
     * begins with the subscriber's own identifier, so the marker is a **suffix**
     * match on the furniture tail — matching the whole label would write that
     * identifier into this file, which is the leak the 15 September scrub
     * existed to clean out of the event store.
     */
    const news = ["theverge", "theatlantic", "washingtonpost", "newyorker", "baltimorebanner"];
    for (const id of news) {
      const profile = config.profiles.find((p) => p.id === id)!;
      const keepalive = profile.class === "subs" ? profile.keepalive : null;
      expect(keepalive?.signed_in_when, `${id} has no marker`).toBeTruthy();
      expect(keepalive?.calibrated, `${id} carries a marker and claims to be uncalibrated`).
        not.toBe(false);
      /**
       * And every one of them ships off. There is no blanket rule here — the
       * example runs `pgcmls`, `ft` and `tapesearch` on purpose, and writing
       * one would have been a rule invented to make an assertion pass. These
       * five are off because none of them can do anything until a person has
       * signed in by hand, so a copy of this file that launched them would
       * open five Chromes to five signed-out front pages.
       */
      expect(profile.enabled, `${id} ships enabled in the example`).toBe(false);
    }
    const post = config.profiles.find((p) => p.id === "washingtonpost")!;
    const marker = post.class === "subs" ? (post.keepalive?.signed_in_when ?? "") : "";
    expect(marker, "the Post's marker must match the label's tail, never the whole label").
      toContain('aria-label$=');

    /**
     * And the moved publisher keeps both domains. The old one still appears in
     * links, and an unclaimed domain routes to anon — signed out.
     */
    const banner = config.profiles.find((p) => p.id === "baltimorebanner")!;
    expect(banner.domains).toEqual(["thebaltimorebanner.com", "thebanner.com"]);
  });

  it("folds defaults into each profile and lets a profile override pacing", () => {
    const config = parseConfig(
      configYaml((doc) => {
        doc.profiles[1].pacing = { max_per_day: 60 };
      }),
    );
    const [anon, nytimes] = config.profiles;
    expect(anon!.pacing.max_per_day).toBe(5000);
    expect(nytimes!.pacing.max_per_day).toBe(60);
    expect(nytimes!.pacing.min_interval_ms).toBe(0);
    expect(nytimes!.breaker.trip_after).toBe(3);
    expect(nytimes!.google_sso.enabled).toBe(true);
  });

  /**
   * M16: per_domain merges a level deeper than the rest of pacing. A profile
   * that names one field inside it keeps the defaults for the others, rather
   * than losing them to a half-filled object.
   */
  it("merges per_domain field by field", () => {
    const config = parseConfig(
      configYaml((doc) => {
        doc.profiles[1].pacing = { per_domain: { max_per_day: 60 } };
      }),
    );
    const [anon, nytimes] = config.profiles;
    expect(anon!.pacing.per_domain).toEqual({ min_interval_ms: 2000, max_per_hour: 60, max_per_day: 400 });
    expect(nytimes!.pacing.per_domain).toEqual({ min_interval_ms: 2000, max_per_hour: 60, max_per_day: 60 });
    // And the profile's own ceiling is untouched by a per_domain override.
    expect(nytimes!.pacing.max_per_day).toBe(5000);
  });

  it("parses durations alongside the string the owner wrote", () => {
    const config = parseConfig(configYaml());
    const anon = config.profiles[0]!;
    const nytimes = config.profiles[1]!;
    expect(anon.class === "anon" && anon.reset).toMatchObject({
      every: "7d",
      every_ms: 604_800_000,
      on_breaker_trip: true,
    });
    expect(nytimes.class === "subs" && nytimes.keepalive).toMatchObject({
      every: "3d",
      every_ms: 259_200_000,
    });
  });

  it("keeps the document as written for the dashboard", () => {
    const config = parseConfig(configYaml());
    expect(config.raw.profiles).toHaveLength(2);
  });

  it("accepts an explicit bind IP as well as tailscale", () => {
    expect(
      parseConfig(configYaml((doc) => (doc.daemon.bind = "192.168.40.201"))).daemon.bind,
    ).toBe("192.168.40.201");
  });
});

describe("rule: exactly one anon profile", () => {
  it("rejects a config with no anon profile", () => {
    const problems = problemsOf(
      configYaml((doc) => {
        doc.profiles = [doc.profiles[1]];
      }),
    );
    expect(problems[0]!.message).toMatch(/exactly one profile of class anon.*found none/);
  });

  it("rejects two anon profiles and names them", () => {
    const problems = problemsOf(
      configYaml((doc) => {
        doc.profiles.push({ id: "anon2", class: "anon", cdp_port: 7713 });
      }),
    );
    expect(problems[0]!.message).toMatch(/found 2 \(anon, anon2\)/);
  });

  it("allows zero subs profiles", () => {
    const config = parseConfig(
      configYaml((doc) => {
        doc.profiles = [doc.profiles[0]];
      }),
    );
    expect(config.profiles).toHaveLength(1);
  });
});

describe("rule: subs profiles and their domains", () => {
  it("rejects a subs profile with no domains", () => {
    const problems = problemsOf(
      configYaml((doc) => {
        delete doc.profiles[1].domains;
      }),
    );
    expect(problems.some((p) => p.path === "profiles[1].domains")).toBe(true);
  });

  it("rejects a subs profile with an empty domain list", () => {
    const problems = problemsOf(
      configYaml((doc) => {
        doc.profiles[1].domains = [];
      }),
    );
    expect(problems[0]!.message).toMatch(/at least one domain/);
  });

  it("rejects the same domain in two profiles", () => {
    const problems = problemsOf(
      configYaml((doc) => {
        doc.profiles.push({ id: "ft", class: "subs", cdp_port: 7712, domains: ["nytimes.com"] });
      }),
    );
    expect(problems[0]).toMatchObject({ path: "profiles[2].domains[0]" });
    expect(problems[0]!.message).toMatch(/already claimed by profile "nytimes"/);
  });

  it("rejects the same domain twice inside one profile", () => {
    const problems = problemsOf(
      configYaml((doc) => {
        doc.profiles[1].domains = ["nytimes.com", "nytimes.com"];
      }),
    );
    expect(problems[0]!.message).toMatch(/already claimed/);
  });

  it("rejects a Google domain on a subs profile", () => {
    for (const domain of ["google.com", "google.co.uk", "youtube.com"]) {
      const problems = problemsOf(
        configYaml((doc) => {
          doc.profiles[1].domains = [domain];
        }),
      );
      expect(problems[0]!.message, domain).toMatch(/only the anon profile may serve Google/);
    }
  });

  it("rejects a domain written as a URL or with a port", () => {
    for (const bad of ["https://nytimes.com", "nytimes.com:443", "nytimes", "nyt imes.com"]) {
      const problems = problemsOf(
        configYaml((doc) => {
          doc.profiles[1].domains = [bad];
        }),
      );
      expect(problems[0]!.message, bad).toMatch(/registrable domain/);
    }
  });

  it("rejects domains on the anon profile, which has no allowlist", () => {
    const problems = problemsOf(
      configYaml((doc) => {
        doc.profiles[0].domains = ["nytimes.com"];
      }),
    );
    expect(problems.some((p) => /unrecognized|domains/i.test(p.message))).toBe(true);
  });
});

describe("rule: cdp ports", () => {
  it("rejects a duplicate cdp_port and names the other profile", () => {
    const problems = problemsOf(
      configYaml((doc) => {
        doc.profiles[1].cdp_port = 7710;
      }),
    );
    expect(problems[0]!.message).toMatch(/already used by profile "anon"/);
  });

  it("rejects a port outside the reserved range", () => {
    // 7780: the band's top moved to 7759 on 15 September when fourteen
    // end-to-end files and six live profiles filled it, to 7769 on 5 October
    // with the e2e band's ceiling, and to 7779 on 29 October when it filled
    // again. The floor and 9222 are the parts that matter and neither moved.
    for (const port of [9222, 7709, 7780, 80]) {
      const problems = problemsOf(
        configYaml((doc) => {
          doc.profiles[1].cdp_port = port;
        }),
      );
      expect(problems[0]!.message, String(port)).toMatch(/reserved range 7710-7779/);
    }
  });

  it("gives the e2e band 7900-7999 to test profiles only, so a live profile can never take a test's port (2 November 2026)", () => {
    for (const port of [7900, 7937, 7999]) {
      const problems = problemsOf(
        configYaml((doc) => {
          doc.profiles[1].cdp_port = port;
        }),
      );
      expect(problems.map((p) => p.message), String(port)).toContainEqual(expect.stringMatching(new RegExp(`cdp_port ${port} is in the e2e band 7900-7999, which only a test profile`)));
    }
    // A test profile takes one: renamed, the helper's nytimes profile on 7937 parses.
    expect(() =>
      parseConfig(
        configYaml((doc) => {
          doc.profiles[1].id = "e2eband";
          doc.profiles[1].cdp_port = 7937;
        }),
      ),
    ).not.toThrow();
    expect(problemsOf(configYaml((doc) => void (doc.profiles[1].cdp_port = 7899)))[0]!.message).toMatch(/reserved range 7710-7779/);
  });

  it("rejects a cdp_port that collides with the daemon port", () => {
    const problems = problemsOf(
      configYaml((doc) => {
        doc.daemon.port = 7710;
      }),
    );
    expect(problems[0]!.message).toMatch(/collides with daemon\.port/);
  });
});

describe("clear messages for an invalid config", () => {
  it("names the file and lists every problem at once", () => {
    let error: ConfigError | undefined;
    try {
      parseConfig(
        configYaml((doc) => {
          doc.profiles[1].cdp_port = 7710;
          doc.profiles.push({ id: "anon2", class: "anon", cdp_port: 7713 });
        }),
        "/Users/me/.config/onebrowser/profiles.yaml",
      );
    } catch (e) {
      error = e as ConfigError;
    }
    expect(error).toBeInstanceOf(ConfigError);
    expect(error!.problems.length).toBeGreaterThan(1);
    expect(error!.message).toContain("/Users/me/.config/onebrowser/profiles.yaml");
    expect(error!.message).toContain("problems in");
  });

  it("reports a syntax error rather than a schema error", () => {
    const problems = problemsOf("version: 1\n  bad indent: [\n");
    expect(problems[0]!.message).toMatch(/not valid YAML/);
  });

  it("reports an empty file", () => {
    expect(problemsOf("")[0]!.message).toMatch(/the file is empty/);
  });

  it("points at the exact path of a bad value", () => {
    const problems = problemsOf(
      configYaml((doc) => {
        doc.defaults.pacing.max_per_hour = "lots";
      }),
    );
    expect(problems[0]!.path).toBe("defaults.pacing.max_per_hour");
  });

  it("rejects an unknown key so a typo is visible", () => {
    const problems = problemsOf(
      configYaml((doc) => {
        doc.daemon.prot = 7700;
      }),
    );
    expect(problems[0]!.message).toMatch(/prot/i);
  });

  it("rejects an unknown version", () => {
    expect(problemsOf(configYaml((doc) => (doc.version = 2)))[0]!.path).toBe("version");
  });

  it("rejects a bind value that is neither tailscale nor an IP", () => {
    const problems = problemsOf(configYaml((doc) => (doc.daemon.bind = "eth0")));
    expect(problems[0]!.message).toMatch(/"tailscale" or an explicit IP/);
  });

  it("rejects a bad duration", () => {
    const problems = problemsOf(
      configYaml((doc) => {
        doc.profiles[1].keepalive.every = "3 days";
      }),
    );
    expect(problems[0]!.message).toMatch(/duration such as/);
  });

  it("rejects a document that is not a mapping", () => {
    expect(problemsOf(yaml([1, 2, 3])).length).toBeGreaterThan(0);
  });
});

describe("refresh and secrets", () => {
  const withRefresh = (mutate: (doc: any) => void = () => {}) =>
    configYaml((doc) => {
      doc.profiles[1].refresh = {
        recipe: "pgcmls-nytimes",
        margin: "2h",
        params: { catalog_url: "https://catalog.example/logon", news_suite_url: "https://x.example/news" },
      };
      doc.profiles[1].secrets = {
        library_card: "env:PGCMLS_CARD",
        library_password: "env:PGCMLS_PASSWORD",
      };
      mutate(doc);
    });

  it("resolves a refresh block with its margin in milliseconds", () => {
    const profile = parseConfig(withRefresh()).profiles[1]!;
    expect(profile.class === "subs" && profile.refresh).toMatchObject({
      recipe: "pgcmls-nytimes",
      margin: "2h",
      margin_ms: 7_200_000,
    });
    expect(profile.class === "subs" && profile.refresh!.params["catalog_url"]).toBe(
      "https://catalog.example/logon",
    );
  });

  it("keeps secret references as references, never values", () => {
    const profile = parseConfig(withRefresh()).profiles[1]!;
    expect(profile.class === "subs" && profile.secrets).toEqual({
      library_card: "env:PGCMLS_CARD",
      library_password: "env:PGCMLS_PASSWORD",
    });
  });

  it("is null and empty on a profile that has neither", () => {
    const profile = parseConfig(configYaml()).profiles[1]!;
    expect(profile.class === "subs" && profile.refresh).toBeNull();
    expect(profile.class === "subs" && profile.secrets).toEqual({});
  });

  it("refuses a secret written as a literal value", () => {
    const problems = problemsOf(
      withRefresh((doc) => {
        doc.profiles[1].secrets.library_password = "hunter2";
      }),
    );
    expect(problems[0]!.message).toMatch(/env:<NAME>/);
  });

  /**
   * An account identifier is not a secret. Before `value:` it had to go into
   * `.env` anyway, because the schema had no other shape for it — which buries
   * a public fact among private ones and makes the secrets file look bigger
   * than it is.
   */
  it("accepts value: for something that is not secret, and resolves it as written", () => {
    const config = parseConfig(
      withRefresh((doc) => {
        doc.profiles[1].secrets.account_email = "value:someone@example.com";
      }),
    );
    const profile = config.profiles[1]!;
    expect(profile.class === "subs" && profile.secrets["account_email"]).toBe(
      "value:someone@example.com",
    );
    expect(parseSecretRef("value:someone@example.com")).toEqual({
      kind: "value",
      value: "someone@example.com",
    });
  });

  /**
   * **A config that can hold a password in plain text will eventually hold
   * one.** The refusal is on the key name and never on the value, because a
   * short password looks like nothing in particular and a long one looks like
   * an api token. The owner knows what they called it; the schema cannot
   * know what they pasted.
   */
  it("refuses value: for a key named like a secret, whatever the value looks like", () => {
    for (const [name, value] of [
      ["library_password", "value:hunter2"],
      ["api_token", "value:someone@example.com"],
      ["session_key", "value:x"],
      ["library_card", "value:12345"],
      ["door_pin", "value:0000"],
      ["login_otp", "value:123456"],
      ["account_pw", "value:anything"],
      ["client_secret", "value:not-really"],
    ] as const) {
      const problems = problemsOf(
        withRefresh((doc) => {
          doc.profiles[1].secrets[name] = value;
        }),
      );
      expect(problems.length, name).toBeGreaterThan(0);
      expect(problems[0]!.message, name).toContain(".env");
      // And it points at the key, so the owner knows which line to change.
      expect(problems[0]!.path, name).toContain(name);
    }
  });

  it("says nothing about the same key when it points at .env", () => {
    expect(() =>
      parseConfig(
        withRefresh((doc) => {
          doc.profiles[1].secrets.library_password = "env:PGCMLS_PASSWORD";
        }),
      ),
    ).not.toThrow();
  });

  /**
   * The refusal is about the name, so an innocent-looking value under an
   * innocent name is fine and a credential-looking value under one is too —
   * because the schema cannot tell, and pretending it can is worse.
   */
  it("allows a value that happens to look like a credential under a name that does not", () => {
    expect(() =>
      parseConfig(
        withRefresh((doc) => {
          doc.profiles[1].secrets.account_email = "value:a8Kd9-Zx2Q";
        }),
      ),
    ).not.toThrow();
  });

  it("still refuses a bare literal, which is what somebody writes without deciding", () => {
    const problems = problemsOf(
      withRefresh((doc) => {
        doc.profiles[1].secrets.account_email = "someone@example.com";
      }),
    );
    expect(problems[0]!.message).toMatch(/env:<NAME>/);
  });

  it("refuses a bad margin and a bad recipe name", () => {
    expect(problemsOf(withRefresh((doc) => (doc.profiles[1].refresh.margin = "soon"))).length).toBeGreaterThan(0);
    expect(problemsOf(withRefresh((doc) => (doc.profiles[1].refresh.recipe = "Not A Recipe"))).length).toBeGreaterThan(0);
  });

  it("refuses refresh on an anon profile, which has nothing to re-earn", () => {
    const problems = problemsOf(
      configYaml((doc) => {
        doc.profiles[0].refresh = { recipe: "x", margin: "2h" };
      }),
    );
    expect(problems.length).toBeGreaterThan(0);
  });
});

describe("enabled", () => {
  it("defaults to true, so an existing config keeps working", () => {
    const config = parseConfig(configYaml());
    expect(config.profiles.every((p) => p.enabled)).toBe(true);
  });

  it("can be turned off per profile", () => {
    const config = parseConfig(
      configYaml((doc) => {
        doc.profiles[1].enabled = false;
      }),
    );
    expect(config.profiles[0]!.enabled).toBe(true);
    expect(config.profiles[1]!.enabled).toBe(false);
  });

  it("must be a boolean", () => {
    expect(problemsOf(configYaml((doc) => (doc.profiles[0].enabled = "no"))).length).toBeGreaterThan(0);
  });

  it("does not excuse a disabled profile from the rules", () => {
    // A disabled subs profile still claims its domains, so the loader still
    // refuses a duplicate or a Google one.
    const problems = problemsOf(
      configYaml((doc) => {
        doc.profiles[1].enabled = false;
        doc.profiles[1].domains = ["google.com"];
      }),
    );
    expect(problems[0]!.message).toMatch(/only the anon profile may serve Google/);
  });
});

describe("on_challenge per profile", () => {
  it("defaults from defaults.on_challenge", () => {
    const config = parseConfig(configYaml());
    expect(config.profiles.map((p) => p.on_challenge)).toEqual(["notify", "notify"]);
  });

  it("can be set on a profile", () => {
    const config = parseConfig(
      configYaml((doc) => {
        doc.profiles[1].on_challenge = "notify";
      }),
    );
    expect(config.profiles[1]!.on_challenge).toBe("notify");
  });

  it("rejects a handler nothing implements", () => {
    const problems = problemsOf(configYaml((doc) => (doc.profiles[1].on_challenge = "smoke-signal")));
    expect(problems.length).toBeGreaterThan(0);
  });
});

describe("per-profile overrides", () => {
  it("merges a partial breaker override over the defaults on any profile", () => {
    const config = parseConfig(
      configYaml((doc) => {
        doc.profiles[0].breaker = { cooldown_minutes: 30 };
        doc.profiles[1].breaker = { trip_after: 1, within_minutes: 5 };
      }),
    );
    expect(config.profiles[0]!.breaker).toEqual({
      trip_after: 3,
      within_minutes: 30,
      cooldown_minutes: 30,
    });
    expect(config.profiles[1]!.breaker).toEqual({
      trip_after: 1,
      within_minutes: 5,
      cooldown_minutes: 180,
    });
  });

  it("merges a partial google_sso override on a subs profile", () => {
    const config = parseConfig(
      configYaml((doc) => {
        doc.profiles[1].google_sso = { clear_session_after_takeover: true };
      }),
    );
    expect(config.profiles[1]!.google_sso).toEqual({
      enabled: true,
      clear_session_after_takeover: true,
    });
  });

  it("leaves profiles that override nothing on the defaults", () => {
    const config = parseConfig(configYaml());
    for (const profile of config.profiles) {
      expect(profile.breaker).toEqual({
        trip_after: 3,
        within_minutes: 30,
        cooldown_minutes: 180,
      });
      expect(profile.google_sso).toEqual({ enabled: true, clear_session_after_takeover: false });
    }
  });

  it("rejects google_sso on the anon profile, which reaches Google directly", () => {
    const problems = problemsOf(
      configYaml((doc) => {
        doc.profiles[0].google_sso = { enabled: false };
      }),
    );
    expect(problems.some((p) => /google_sso/.test(p.message))).toBe(true);
  });

  it("rejects an unknown key inside any override", () => {
    for (const [field, value] of [
      ["pacing", { max_per_dya: 60 }],
      ["breaker", { trip_aftr: 1 }],
      ["google_sso", { enabld: true }],
    ] as const) {
      const problems = problemsOf(
        configYaml((doc) => {
          doc.profiles[1][field] = value;
        }),
      );
      expect(problems.length, field).toBeGreaterThan(0);
    }
  });
});

/**
 * How a profile signs in, declared rather than discovered.
 *
 * Tapesearch's sign-in hands off to Google, and on 6 September 2026 that was
 * found out by walking into it: a Cloudflare check, an Auth0 redirect, and no
 * password field anywhere. Saying so in the config means the daemon expects no
 * password, asks for none, and tells the owner what they will actually be
 * asked to do.
 */
describe("login: site or google", () => {
  it("defaults to site, so every existing config keeps working", () => {
    const config = parseConfig(configYaml());
    const subs = config.profiles.find((p) => p.class === "subs")!;
    expect(subs.class === "subs" && subs.login).toBe("site");
  });

  it("accepts google, and carries it through to the resolved profile", () => {
    const config = parseConfig(
      configYaml((doc) => {
        (doc.profiles[1] as Record<string, unknown>)["login"] = "google";
      }),
    );
    const subs = config.profiles.find((p) => p.id === "nytimes")!;
    expect(subs.class === "subs" && subs.login).toBe("google");
  });

  it("rejects a value that is neither", () => {
    expect(() =>
      parseConfig(
        configYaml((doc) => {
          (doc.profiles[1] as Record<string, unknown>)["login"] = "facebook";
        }),
      ),
    ).toThrow(ConfigError);
  });

  it("refuses login on the anon profile, which signs in to nothing", () => {
    expect(() =>
      parseConfig(
        configYaml((doc) => {
          (doc.profiles[0] as Record<string, unknown>)["login"] = "google";
        }),
      ),
    ).toThrow(ConfigError);
  });

  /**
   * The two settings mean opposite things on the same profile: one says the
   * Google session is what authenticates this profile, the other throws that
   * session away when the live view closes.
   */
  it("refuses to clear the Google session on a profile Google authenticates", () => {
    const build = () =>
      parseConfig(
        configYaml((doc) => {
          (doc.profiles[1] as Record<string, unknown>)["login"] = "google";
          (doc.profiles[1] as Record<string, unknown>)["google_sso"] = {
            clear_session_after_takeover: true,
          };
        }),
      );
    expect(build).toThrow(ConfigError);
    try {
      build();
    } catch (error) {
      expect((error as ConfigError).message).toContain("signs in with Google");
    }
  });

  it("catches it when the default is what turns clearing on", () => {
    // Set globally rather than on the profile: the profile still ends up
    // clearing the session that keeps it signed in.
    expect(() =>
      parseConfig(
        configYaml((doc) => {
          (doc.defaults as Record<string, Record<string, unknown>>)["google_sso"]![
            "clear_session_after_takeover"
          ] = true;
          (doc.profiles[1] as Record<string, unknown>)["login"] = "google";
        }),
      ),
    ).toThrow(ConfigError);
  });

  it("allows it when the profile turns clearing back off", () => {
    expect(() =>
      parseConfig(
        configYaml((doc) => {
          (doc.defaults as Record<string, Record<string, unknown>>)["google_sso"]![
            "clear_session_after_takeover"
          ] = true;
          (doc.profiles[1] as Record<string, unknown>)["login"] = "google";
          (doc.profiles[1] as Record<string, unknown>)["google_sso"] = {
            clear_session_after_takeover: false,
          };
        }),
      ),
    ).not.toThrow();
  });
});

/**
 * Who may reach the browser UI without a token, M25.
 *
 * The owner asked to be rid of the token and argued it themselves: joining
 * their tailnet is token-equivalent, and the token stops being a second factor
 * the moment it is stored in `localStorage` on every device that has used it.
 *
 * What the config carries is the part that is *not* their argument: **an
 * account, not a tailnet.** Tailscale can share a single machine with somebody
 * else's account without their device joining, and a tagged device belongs to
 * no user at all — both arrive as peers, and "any peer" would quietly turn a
 * future share into a key to a browser signed into Google.
 */
describe("the account allowed to reach the UI without a token", () => {
  it("is absent by default, which means the token is still required", () => {
    const config = parseConfig(configYaml());
    expect(config.daemon.ui_identity.tailscale_user).toBeUndefined();
  });

  it("is a plain account name when the owner writes one", () => {
    const config = parseConfig(
      configYaml((doc: any) => {
        doc.daemon.ui_identity = { tailscale_user: "someone@example.com" };
      }),
    );
    expect(config.daemon.ui_identity.tailscale_user).toBe("someone@example.com");
  });

  /**
   * An empty string is not an account. It would otherwise be a value that looks
   * configured and matches nothing — or, worse, matches an empty answer from a
   * tagged device that has no user.
   */
  it("refuses something that is not an account name", () => {
    const problems = (mutate: (doc: any) => void): string => {
      try {
        parseConfig(configYaml(mutate));
        return "";
      } catch (error) {
        return JSON.stringify((error as { problems?: unknown[] }).problems ?? (error as Error).message);
      }
    };
    expect(problems((doc: any) => (doc.daemon.ui_identity = { tailscale_user: "" }))).not.toBe("");
    expect(problems((doc: any) => (doc.daemon.ui_identity = { who: "x" }))).not.toBe("");
  });
});
