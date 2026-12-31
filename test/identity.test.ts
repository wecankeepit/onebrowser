/**
 * Identity instead of a token for the browser UI, M25.
 *
 * The argument for doing without a token on a tailnet: is knowing the owner's tailscale account a weaker circle of
 * trust than knowing the token? It is not — **the token stops being a second factor the moment it is
 * stored**, and it lives in `localStorage` on every device that has ever opened
 * the dashboard. On every axis that survives that, Tailscale is stronger: a
 * node is individually revocable, individually visible, and its key expires.
 *
 * What this file pins is the part that argument does *not* cover: the
 * check is on **who**, not on **whether**, and it fails closed in every
 * direction it can.
 */
import { describe, expect, it, vi } from "vitest";
import {
  describeGrant,
  describeRefusal,
  forgetIdentities,
  sameAccount,
  verifyIdentity,
} from "../src/api/identity.ts";

const OPERATOR = "operator@example.com";

const relayed = (login?: string) => ({
  ip: "127.0.0.1",
  headers: {
    "x-forwarded-for": "100.84.65.35",
    ...(login ? { "tailscale-user-login": login } : {}),
  },
});
const direct = (headers: Record<string, string> = {}) => ({ ip: "100.84.65.35", headers });
const whoisSaying = (user: string) => async () => ({ machine: "tab.example.ts.net", user });

describe("identity is off until an account is named", () => {
  /**
   * The state this ships in. The code can land before the decision is written
   * down, and until it is, nothing is an identity and the token is required.
   */
  it("grants nothing with no configured account", async () => {
    forgetIdentities();
    expect(await verifyIdentity(relayed(OPERATOR), undefined, whoisSaying(OPERATOR))).toBeNull();
    expect(await verifyIdentity(relayed(OPERATOR), "", whoisSaying(OPERATOR))).toBeNull();
    expect(await verifyIdentity(direct(), null, whoisSaying(OPERATOR))).toBeNull();
  });
});

describe("the two doors, one rule", () => {
  it("believes the header only where it must have come from serve", async () => {
    forgetIdentities();
    const identity = await verifyIdentity(relayed(OPERATOR), OPERATOR, whoisSaying(OPERATOR));
    expect(identity).toMatchObject({ user: OPERATOR, how: "tailscale serve header" });
  });

  it("asks Tailscale about a peer that dialled us directly", async () => {
    forgetIdentities();
    const identity = await verifyIdentity(direct(), OPERATOR, whoisSaying(OPERATOR));
    expect(identity).toMatchObject({
      user: OPERATOR,
      machine: "tab.example.ts.net",
      how: "tailnet peer address",
    });
  });

  /**
   * The measured attack, as an assertion. A direct caller carrying a forged
   * `Tailscale-User-Login` was reported as the account it named, within a
   * minute of the measuring route existing — so a header is believed only from
   * loopback, where `tailscale serve` is the only thing that could have sent
   * it, and a direct peer is identified by the address it actually came from.
   */
  it("ignores a header from a peer that could have written it itself", async () => {
    forgetIdentities();
    const forged = direct({
      "x-forwarded-for": "100.1.2.3",
      "tailscale-user-login": OPERATOR,
    });
    // whois says somebody else, so the header is the only thing claiming the
    // owner — and it is not believed.
    expect(await verifyIdentity(forged, OPERATOR, whoisSaying("stranger@example.com"))).toBeNull();
  });

  /** And something on the mini itself is not an identity either. */
  it("grants nothing to plain loopback", async () => {
    forgetIdentities();
    expect(
      await verifyIdentity({ ip: "127.0.0.1", headers: {} }, OPERATOR, whoisSaying(OPERATOR)),
    ).toBeNull();
  });
});

/**
 * **Who, not whether.** Tailscale can share a single machine with another
 * person's account without their device joining the tailnet, and a tagged
 * device belongs to no user at all — both arrive as peers. "Any peer" would
 * quietly turn a future share into a key to a browser signed into Google.
 */
describe("a peer who is not the owner", () => {
  it("is refused, however genuinely it is on the tailnet", async () => {
    forgetIdentities();
    expect(await verifyIdentity(direct(), OPERATOR, whoisSaying("someone@else.test"))).toBeNull();
  });

  it("is refused through serve too", async () => {
    forgetIdentities();
    expect(
      await verifyIdentity(relayed("someone@else.test"), OPERATOR, whoisSaying(OPERATOR)),
    ).toBeNull();
  });

  /**
   * A tagged device has no user, so `whois` answers with an empty login — which
   * must be "we do not know" and never a match against an empty config value.
   */
  it("is refused when Tailscale names nobody", async () => {
    forgetIdentities();
    expect(await verifyIdentity(direct(), OPERATOR, async () => null)).toBeNull();
    expect(await verifyIdentity(direct(), OPERATOR, whoisSaying(""))).toBeNull();
  });
});

describe("failing closed on everything else", () => {
  it("refuses when Tailscale cannot be asked at all", async () => {
    forgetIdentities();
    expect(
      await verifyIdentity(direct(), OPERATOR, async () => {
        throw new Error("tailscale: command not found");
      }),
    ).toBeNull();
  });

  it("refuses an address that is neither loopback nor the tailnet", async () => {
    forgetIdentities();
    expect(
      await verifyIdentity({ ip: "192.168.1.9", headers: {} }, OPERATOR, whoisSaying(OPERATOR)),
    ).toBeNull();
  });
});

describe("what counts as the same account", () => {
  it("forgives case and whitespace, and nothing else", () => {
    expect(sameAccount("A@B.example", " a@b.EXAMPLE ")).toBe(true);
    // No domain matching, no prefixes: an account is the whole string.
    expect(sameAccount("a@b.example", "a@b.example.evil.test")).toBe(false);
    expect(sameAccount("a@b.example", "b.com")).toBe(false);
    expect(sameAccount("", "")).toBe(true);
  });
});

/**
 * A grant is never silent. "It let me in" and "it let me in because it knows
 * which device I am" are different states, and a scheme whose failure looks
 * like its success is not a check.
 */
describe("saying who it accepted", () => {
  it("names the account, the device and how it knew", () => {
    expect(
      describeGrant({ user: "a@b.example", machine: "tab.example.ts.net", how: "tailnet peer address" }),
    ).toBe("accepted a@b.example from tab.example.ts.net by tailnet peer address, so no token was needed");
  });

  it("says how it knew even when there is no device to name", () => {
    expect(describeGrant({ user: "a@b.example", machine: null, how: "tailscale serve header" })).toContain(
      "by tailscale serve header",
    );
  });
});

/**
 * The cache is short **on purpose**. Revoking a device in the Tailscale admin
 * console should take effect in about a minute, not at the next restart — and
 * a cache that outlived the decision would turn "individually revocable", the
 * strongest thing this scheme has over the token, into a promise the daemon
 * does not keep.
 */
describe("how long an answer is remembered", () => {
  it("asks once for repeated requests from one address", async () => {
    forgetIdentities();
    let asked = 0;
    const counting = async () => {
      asked += 1;
      return { machine: "tab.example.ts.net", user: OPERATOR };
    };
    await verifyIdentity(direct(), OPERATOR, counting);
    await verifyIdentity(direct(), OPERATOR, counting);
    await verifyIdentity(direct(), OPERATOR, counting);
    expect(asked, "a subprocess per request is not a thing to do on the hot path").toBe(1);
  });

  /** And a refusal is remembered too, or a stranger costs a subprocess a request. */
  it("remembers a refusal as well as a grant", async () => {
    forgetIdentities();
    let asked = 0;
    const counting = async () => {
      asked += 1;
      return null;
    };
    await verifyIdentity(direct(), OPERATOR, counting);
    await verifyIdentity(direct(), OPERATOR, counting);
    expect(asked).toBe(1);
  });
});

/**
 * Saying that a device was turned away, which nothing used to say at all.
 *
 * The owner's tablet raised a token form on 16 September and the daemon had
 * no record of having refused anything — a grant writes a line, the token path
 * needs none, and the 401 wrote nothing. The whole value of these sentences is
 * that they separate the cases a screenshot cannot.
 */
describe("saying that it refused somebody", () => {
  it("says which door was tried and what it answered", () => {
    expect(
      describeRefusal({
        path: "/api/live/ticket",
        arrived: "direct",
        bearer: "absent",
        identity: "no match",
      }),
    ).toBe(
      "refused /api/live/ticket, arrived direct: no token was presented, " +
        "and identity did not answer for a configured account",
    );
  });

  /**
   * The distinction that matters most on the day: a device sending a token
   * that is wrong is a different problem from one sending none, and both
   * produce the same 401 and, until this, the same silence.
   */
  it("tells a wrong token apart from no token", () => {
    const shape = { path: "/api/status", arrived: "relayed" } as const;
    expect(
      describeRefusal({ ...shape, bearer: "wrong", identity: "not configured" }),
    ).toContain("the token presented did not match");
    expect(
      describeRefusal({ ...shape, bearer: "absent", identity: "not configured" }),
    ).toContain("no token was presented");
  });

  /**
   * And it carries no secret. The token never appears, not even shortened —
   * this line goes to the event store, which the dashboard shows and a
   * consuming project reads.
   */
  it("never carries the token itself", () => {
    const said = describeRefusal({
      path: "/api/status",
      arrived: "loopback",
      bearer: "wrong",
      identity: "not tried",
    });
    expect(said).not.toMatch(/[A-Za-z0-9_-]{16,}/);
  });
});

/** How long an answer is kept: a minute for a name, seconds for none, each counted from the answer. */
describe("remembering who a device is", () => {
  const asks = (answers: ({ machine: string; user: string } | null)[], takesMs = 0) => {
    const state = { asked: 0 };
    const whois = async () => {
      const answer = answers[Math.min(state.asked++, answers.length - 1)] ?? null;
      if (takesMs > 0) await new Promise((resolve) => setTimeout(resolve, takesMs));
      return answer;
    };
    return { state, ask: () => verifyIdentity(direct(), OPERATOR, whois) };
  };
  const me = { machine: "tab.example.ts.net", user: OPERATOR };
  const at = async (run: () => Promise<void>) => {
    vi.useFakeTimers();
    forgetIdentities();
    try {
      await run();
    } finally {
      forgetIdentities();
      vi.useRealTimers();
    }
  };

  it("asks again five seconds after an answer that named nobody", () =>
    at(async () => {
      const { state, ask } = asks([null, me]);
      expect(await ask()).toBeNull();
      vi.advanceTimersByTime(4_999);
      expect(await ask()).toBeNull();
      expect(state.asked).toBe(1);
      vi.advanceTimersByTime(1);
      expect(await ask()).not.toBeNull();
      expect(state.asked).toBe(2);
    }));

  it("keeps a name for a minute and no longer, so a device taken away is out by then", () =>
    at(async () => {
      const { state, ask } = asks([me, null]);
      expect(await ask()).not.toBeNull();
      vi.advanceTimersByTime(59_999);
      expect(await ask()).not.toBeNull();
      expect(state.asked).toBe(1);
      vi.advanceTimersByTime(1);
      expect(await ask()).toBeNull();
      expect(state.asked).toBe(2);
    }));

  it("counts from the answer, and shares one slow lookup among requests that arrive meanwhile", () =>
    at(async () => {
      const { state, ask } = asks([null, me], 7_000);
      const first = ask();
      await vi.advanceTimersByTimeAsync(6_000);
      const second = ask();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(await first).toBeNull();
      expect(await second).toBeNull();
      await vi.advanceTimersByTimeAsync(4_000);
      expect(await ask()).toBeNull();
      expect(state.asked).toBe(1);
    }));
});
