// Card negative-money (the manager's follow-up to nous-usage): a negative amount reads "−$0.05", never "$-0.05", in both Payments UI files.
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { money, promoWords } from "../src/ui/payments-view.js";

describe("dollars in the Payments page", () => {
  it("puts a negative amount's minus sign before the dollar sign, and none on an amount that rounds to zero", () => {
    expect(money(-0.05)).toBe("−$0.05");
    expect(money(-12.5)).toBe("−$12.50");
    expect(money(42.1)).toBe("$42.10");
    expect(money(0)).toBe("$0.00");
    expect(money(-0.004)).toBe("$0.00");
    expect(money("7")).toBe("$7.00");
  });

  it("is the one formatter of both UI files: payments.js imports it and formats no dollars itself", () => {
    const page = readFileSync(new URL("../src/ui/payments.js", import.meta.url), "utf8");
    expect(page).toMatch(/import \{[^}]*\bmoney\b[^}]*\} from "\.\/payments-view\.js"/);
    expect(page).not.toMatch(/function money|\.toFixed\(2\)/);
    const view = readFileSync(new URL("../src/ui/payments-view.js", import.meta.url), "utf8");
    expect(view.match(/\.toFixed\(2\)/g)).toHaveLength(1);
  });

  it("keeps a whole-dollar promo as before", () => {
    expect(promoWords([{ name: "API credit", remainingUsd: 200, ofUsd: 200, expiresAt: "2026-12-19" }] as never)).toContain("$200");
  });
});
