/**
 * Card NB1 (23 December 2026): `payments.pages` takes `true`, `false` or a list of page ids. The config's side: what it accepts and refuses, what each
 * form allows, who needs which key, and what the install's guard says on a node that is not the mini. The reading's side (which pages are opened by the
 * daily pass, the button and hermes's reads) is in payments-d2 and payments-n1.
 */
import { describe, expect, it } from "vitest";
import { parseConfig } from "../src/config/load.ts";
import { paymentsSchema } from "../src/config/schema.ts";
import { configNames } from "../src/node-keys/names.ts";
import { pageAllowed, pagesListed, pagesOn } from "../src/payments/pages-config.ts";
import { allPages } from "../src/payments/providers.ts";
import { nodeCheck } from "../src/systemd/guard.ts";
import { baseConfig, configYaml, yaml } from "./helpers.ts";

const problemsOf = (pages: unknown): string[] => {
  try {
    paymentsSchema.parse({ pages });
    return [];
  } catch (error) {
    return (error as { issues: { path: (string | number)[]; message: string }[] }).issues.map((issue) => `${issue.path.join(".")}: ${issue.message}`);
  }
};

describe("what payments.pages accepts", () => {
  it("takes true, false, absent and a list of the catalog's page ids; true and false are as they were", () => {
    expect(paymentsSchema.parse({}).pages).toBe(false);
    expect(paymentsSchema.parse({ pages: true }).pages).toBe(true);
    expect(paymentsSchema.parse({ pages: false }).pages).toBe(false);
    expect(paymentsSchema.parse({ pages: ["nous:billing"] }).pages).toEqual(["nous:billing"]);
    expect(paymentsSchema.parse({ pages: [] }).pages).toEqual([]);
    const every = allPages().map((page) => page.id);
    expect(paymentsSchema.parse({ pages: every }).pages).toEqual(every);
  });

  it("refuses an id that is no page, naming it and the place in the list, and a value that is no list", () => {
    const wrong = problemsOf(["nous:billing", "nous:bilnig"]);
    expect(wrong).toEqual([expect.stringMatching(/^pages\.1: "nous:bilnig" is no account page; the pages are .*nous:billing/)]);
    expect(problemsOf(["nous"])).toHaveLength(1);
    expect(problemsOf([""])).not.toEqual([]);
    expect(problemsOf("nous:billing")).not.toEqual([]);
    expect(problemsOf([1])).not.toEqual([]);
    expect(problemsOf(null)).not.toEqual([]);
  });

  it("is refused in a whole config's load with its path", () => {
    expect(() => parseConfig(`${configYaml()}\npayments:\n  pages: [nous:nothing]\n`)).toThrow(/payments\.pages/);
    expect(parseConfig(`${configYaml()}\npayments:\n  pages: [nous:billing]\n`).payments?.pages).toEqual(["nous:billing"]);
  });
});

describe("what each form allows", () => {
  it("true allows every page and the daily slot; a list allows its pages; false and an empty list allow none", () => {
    expect([pagesOn(true), pagesOn(["nous:billing"]), pagesOn([]), pagesOn(false), pagesOn(undefined)]).toEqual([true, true, false, false, false]);
    expect([pageAllowed(true, "x:y"), pageAllowed(["nous:billing"], "nous:billing"), pageAllowed(["nous:billing"], "nous:subscription")]).toEqual([true, true, false]);
    expect([pageAllowed(false, "nous:billing"), pageAllowed([], "nous:billing"), pageAllowed(undefined, "nous:billing")]).toEqual([false, false, false]);
    // Only a non-empty list restricts the button.
    expect([pagesListed(["nous:billing"]), pagesListed([]), pagesListed(true), pagesListed(false), pagesListed(undefined)]).toEqual([true, false, false, false, false]);
  });
});

describe("who needs the Nous key", () => {
  const needed = (pages: unknown) => {
    const config = parseConfig(`${configYaml()}\npayments:\n  pages: ${JSON.stringify(pages)}\n`);
    return configNames(config).find((row) => row.name === "NOUS_API_KEY")?.need;
  };
  it("is needed where the daily slot reads anything, listed or not, and not where it is off", () => {
    expect(needed(true)).toBe("needed");
    expect(needed(["nous:billing"])).toBe("needed");
    expect(needed(false)).toBe("optional");
    expect(needed([])).toBe("optional");
  });
});

describe("the install's guard on a node that is not the mini", () => {
  const check = (pages: unknown) =>
    nodeCheck(
      parseConfig(
        yaml(
          (() => {
            const doc: any = baseConfig();
            doc.node = "linuxbox";
            doc.holds = { enabled: true, identities: ["anon", "job-payments"], prefer: { "job-payments": "mini" }, peers: ["mini"] };
            doc.payments = { pages };
            return doc;
          })(),
        ),
      ),
    ).refusals.join("\n");

  it("allows the list where job-payments is named and says where it lives, as it allows the rest of the section", () => {
    expect(check(["nous:billing"])).not.toMatch(/payments/);
    expect(check(true)).not.toMatch(/payments/);
    expect(check(false)).not.toMatch(/payments/);
  });

  it("still asks for the job under the section, whatever pages says", () => {
    const without = nodeCheck(parseConfig(yaml((() => { const doc: any = baseConfig(); doc.node = "linuxbox"; doc.payments = { pages: ["nous:billing"] }; return doc; })()))).refusals.join("\n");
    expect(without).toMatch(/payments: .*job-payments/);
  });
});
