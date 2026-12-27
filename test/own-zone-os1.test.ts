/**
 * Card OS1: every clock a config does not name follows the computer's own zone, none a zone written in the source.
 */
import { afterEach, describe, expect, it } from "vitest";
import { ownZone } from "../src/config/zone.ts";
import { parseConfig } from "../src/config/load.ts";
import { dayWords } from "../src/failing/names.ts";
import { spendDay } from "../src/payments/spend.ts";
import { configYaml } from "./helpers.ts";

const before = process.env["TZ"];
afterEach(() => {
  process.env["TZ"] = before;
});

const zoneOf = (block: "bmoretgif" | "seats", value: Record<string, unknown>) =>
  (parseConfig(configYaml((doc: any) => (doc[block] = value)))[block] as { timezone: string }).timezone;

describe("the computer's zone (card OS1)", () => {
  it.each(["Pacific/Auckland", "America/New_York"])("is the default of every clock in %s", (zone) => {
    process.env["TZ"] = zone;
    expect(ownZone()).toBe(zone);
    expect(zoneOf("bmoretgif", {})).toBe(zone);
    expect(zoneOf("seats", {})).toBe(zone);
    // Noon UTC on 9 December is the 10th in Auckland and the 9th in New York.
    const at = Date.parse("2026-12-09T12:00:00Z");
    const day = zone === "Pacific/Auckland" ? "10" : "09";
    expect(spendDay(at)).toBe(`2026-12-${day}`);
    expect(dayWords("2026-12-09T12:00:00Z")).toBe(`${Number(day)} December`);
  });

  it("gives way to a zone the config names", () => {
    process.env["TZ"] = "Pacific/Auckland";
    expect(zoneOf("bmoretgif", { timezone: "America/New_York" })).toBe("America/New_York");
  });
});
