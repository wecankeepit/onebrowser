/**
 * chatgpt.com as a catalog of two modes, for tests of the resolver, the publisher and the runner that are about modes in general
 * (a model held by one and not the other, a ladder beside a plain effort, a mode with no temporary chat). Since card G1 the site's table
 * holds one mode (`chat`, the old Work picker under the product switch's ChatGPT), so catalogFrom cannot make this: the old Chat's reading and
 * the old Work's are each made by it and put together, `work` as it was (via ChatGPT, Work; no temporary chat; the Default router's ladder).
 */
import { catalogFrom, withRows, type OpenRouterFile, type Reading, type SeatCatalog } from "../../../src/seats/catalog.ts";
import { answer, fromSecondReading } from "./legacy.ts";

export interface TwoModesOptions {
  readonly openrouter?: OpenRouterFile["rows"];
  readonly noRow?: OpenRouterFile["noRow"];
  readonly levels?: Parameters<typeof catalogFrom>[2] extends infer O ? (O extends { levels?: infer L } ? L : never) : never;
}

/** A reading of the old chatgpt.com, its modes the old Work and Chat, to take apart. */
export const oldReading = (name = "third-chatgpt.com"): Reading => (name.startsWith("third") ? (answer(name) as unknown as Reading) : fromSecondReading(answer(name)));

export function twoModes(reading: Reading = oldReading(), at = "2026-11-24T19:30:00Z", opts: TwoModesOptions = {}): SeatCatalog {
  const chatRead = { ...reading, modes: reading.modes.filter((m) => m.via.at(-1) === "Chat") } as Reading;
  const workRead = { ...reading, modes: reading.modes.filter((m) => m.via.at(-1) === "Work").map((m) => ({ ...m, mode: "ChatGPT", via: ["ChatGPT"] })) } as Reading;
  const chat = catalogFrom(chatRead, at, {})!.catalog;
  const work = catalogFrom(workRead, at, {})!.catalog.modes[0]!;
  // The old Chat's effort a plain control, as it was: the site's rule now puts the router's ladder on the one mode.
  const modes = [
    { ...work, id: "work", label: "Work", via: ["ChatGPT", "Work"], temporary: false },
    ...chat.modes.map((m) => ({ ...m, via: ["ChatGPT", "Chat"], effort: m.effort ? { ...m.effort, models: undefined } : null })),
  ];
  const both = { ...chat, modes } as SeatCatalog;
  const withLevels = opts.levels ? { ...both, levels: Object.fromEntries(Object.entries(opts.levels["chatgpt.com"] ?? {}).filter(([, l]) => modes.some((m) => m.id === l!.mode))) } : both;
  return opts.openrouter ? withRows(withLevels as SeatCatalog, { rows: opts.openrouter, noRow: opts.noRow ?? [] }) : (withLevels as SeatCatalog);
}
