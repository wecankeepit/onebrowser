/**
 * chatgpt.com's table as it stood before card G1 (two modes, Work and Chat, on one switch), for the tests of the reading and the
 * runner that are about how two modes on a site are read and driven (a ladder under one mode's router, a plain effort scale under the
 * other, a mode with no temporary chat, an ordinary chat that opens in a mode the turn must switch away from). The live table has one mode
 * since card G1; those engines are the same, so the tests run on the old table and the one-mode table has its own tests
 * (test/seats-g1.test.ts). `legacyChatgpt()` puts the old table in place and returns what restores the live one.
 */
import { SITE_RULES } from "../../../src/seats/catalog.ts";
import { SITE_DRIVERS } from "../../../src/seats/sites.ts";

type Rules = (typeof SITE_RULES)["chatgpt.com"];
type Driver = (typeof SITE_DRIVERS)["chatgpt.com"];

export function legacyChatgpt(): () => void {
  const rules = SITE_RULES["chatgpt.com"] as { modes: Rules["modes"] };
  const driver = SITE_DRIVERS["chatgpt.com"] as { -readonly [K in keyof Driver]: Driver[K] };
  const liveModes = rules.modes;
  const liveDriver = { chatModes: driver.chatModes, ordinaryOpensIn: driver.ordinaryOpensIn, product: driver.product, reading: driver.reading };
  rules.modes = [
    { id: "chat", via: [["Chat"]], formerly: [[["ChatGPT"], ["Chat"]]], searchAlwaysOn: true, temporary: true, makes: ["image"], images: ["ordinary"] },
    { id: "work", via: [["Work"]], formerly: [[["ChatGPT"], ["Work"]]], searchAlwaysOn: true, temporary: false, makes: ["image"], effortModels: ["Default"], images: ["ordinary"] },
  ] as unknown as Rules["modes"];
  driver.chatModes = [
    { id: "work", label: "Work" },
    { id: "chat", label: "Chat" },
  ];
  driver.ordinaryOpensIn = "work";
  driver.product = undefined;
  driver.reading = {
    ...driver.reading,
    modes: 'two modes on one switch: the Chat/Work switch at the top. Read Work (via ["Work"]) and Chat (via ["Chat"]), and put the switch back as found',
  };
  return () => {
    rules.modes = liveModes;
    Object.assign(driver, liveDriver);
  };
}
