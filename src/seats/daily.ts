import { randomBytes } from "node:crypto";
import { levelFailure, temporaryPickerDiffers, type LevelTable, type SeatCatalog, type SeatSite } from "./catalog.ts";
import type { SeatAnswer, SeatTurnRequest } from "./turn.ts";

/** How long the test waits for peers' turns to finish before it is skipped for the day. */
export const DAILY_WAIT_MS = 2 * 3_600_000;
/** How often it looks again while a peer's turn runs or waits. */
export const DAILY_POLL_MS = 60_000;
/** The caller and the request ids' prefix that mark a daily test as ours. */
export const DAILY_CALLER = "daily";

export interface DailyTestDeps {
  enabled: () => boolean;
  levels: () => LevelTable;
  catalog: (site: SeatSite) => SeatCatalog | null;
  /** A peer's turn running or waiting for the runner, or a make holding the browser: the test waits its turn. */
  busy: () => boolean;
  /** Card V5: why this node makes no test turn on a site now (the readings' job is another node's), or null; asked just before the turn. */
  blocked?: (site: SeatSite) => string | null;
  turn: (request: SeatTurnRequest) => Promise<SeatAnswer>;
  /** The record's `restored` for a turn, where it has one. */
  restored: (turnId: number) => boolean | null;
  record: (event: { level: "info" | "warn"; type: string; msg: string }) => void;
  /** The owner's row: a failure's words, or null to clear it. */
  note: (site: SeatSite, failure: string | null) => void;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
}

/** The fixed filler a test sends, its nonce at the end. */
export function dailyPrompt(nonce: string): string {
  return `In one short sentence, say why the sky is blue. Then the line NONCE-${nonce}.`;
}

export type DailyOutcome = { site: SeatSite; result: "passed" | "failed" | "skipped"; why: string | null };

/** One site's test after its scheduled reading; `stored` false where the reading did not store. */
export async function dailyTest(deps: DailyTestDeps, site: SeatSite, stored: boolean): Promise<DailyOutcome> {
  const now = deps.now ?? (() => new Date());
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms).unref?.()));
  const skip = (why: string): DailyOutcome => {
    deps.record({ level: "info", type: "seat.daily_test", msg: `${site}: skipped; ${why}` });
    return { site, result: "skipped", why };
  };
  if (!deps.enabled()) return { site, result: "skipped", why: "seats.daily_test is off" };
  if (!stored) return skip("its scheduled reading did not store");
  const catalog = deps.catalog(site);
  // Card SE3a: a mode whose temporary chat shows a model picker of its own, which has not been read, is asked for nothing there (no level, no model): the test judges only the answer, "as found".
  const mode0 = catalog?.modes.find((m) => temporaryPickerDiffers(site, m.id) && m.temporary === true);
  const asFound = mode0 !== undefined;
  const choice = deps.levels()[site]?.[1];
  if (!asFound) {
    if (!choice) return skip("no level 1 is configured");
    const part = catalog ? levelFailure(catalog, choice) : "mode";
    if (part) return skip(`level 1 does not hold against its catalog (${part})`);
  }
  // The test's temporary chat is refused there on every day a connector of the account is on: that says nothing of whether the site can be asked.
  if ((asFound ? mode0! : catalog!.modes.find((m) => m.id === choice!.mode))?.refusing?.unless === "acting") {
    deps.note(site, null);
    return skip("a connector of the owner's account is on, which this test's temporary chat can't have; questions there run in an ordinary chat");
  }
  // Peers first: a turn running or waiting, or a make, holds the test back; after DAILY_WAIT_MS it is skipped.
  const until = now().getTime() + DAILY_WAIT_MS;
  while (deps.busy()) {
    if (now().getTime() >= until) return skip("peers' turns held the runner for its whole wait");
    await sleep(DAILY_POLL_MS);
  }
  const blocked = deps.blocked?.(site);
  if (blocked) return skip(blocked);
  const mode = asFound ? mode0! : catalog!.modes.find((m) => m.id === choice!.mode)!;
  const nonce = randomBytes(4).toString("hex");
  const day = now().toISOString().slice(0, 10);
  const request: SeatTurnRequest = {
    site,
    mode: mode.id,
    ...(asFound ? {} : { level: 1 }),
    step: "respond",
    tools: [],
    ...(mode.searchAlwaysOn ? { acceptSiteSearch: true } : {}),
    input: [{ role: "user", content: dailyPrompt(nonce) }],
    requestId: `${DAILY_CALLER}:${site}:${day}:${nonce}`,
    caller: DAILY_CALLER,
    // Card EA1b: the test reads `restored` from the record, so its turn is returned when the page is put back.
    whole: true,
  } as SeatTurnRequest;
  const answer = await deps.turn(request);
  const fails: string[] = [];
  if (!answer.ok) fails.push(`not answered (${answer.error})`);
  else if ("response" in answer) {
    if (!answer.response.text.includes(`NONCE-${nonce}`)) fails.push("the nonce is not in the reply");
    if (!asFound && answer.response.by.modelLabel !== choice!.modelLabel) fails.push("by.modelLabel is not level 1's model");
    if (deps.restored(answer.turnId) !== true) fails.push("the page was not put back");
  } else fails.push("not answered (no reply)");
  const turn = "turnId" in answer && answer.turnId !== null ? ` (turn ${answer.turnId})` : "";
  if (fails.length) {
    const why = fails.join("; ");
    deps.record({ level: "warn", type: "seat.daily_test", msg: `${site}: failed${turn}; ${why}` });
    deps.note(site, why);
    return { site, result: "failed", why };
  }
  deps.record({ level: "info", type: "seat.daily_test", msg: `${site}: passed${turn}${asFound ? "; as found: no level or model named, this site's temporary chat shows a model picker of its own" : ""}` });
  deps.note(site, null);
  return { site, result: "passed", why: null };
}
