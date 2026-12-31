import { dayWords } from "../failing/names.ts";
import { accountRefusal } from "../model/refusal.ts";
import { keysUrlOf, keyTilePageOf, providerName } from "../payments/providers.ts";

/** The one name this has in the list of failing things (kind `page-model`). */
export const FRONT_AI = "front_page";
/** The pages' key is one for Google's API: nothing else is asked with it (`callGemini`). */
const PROVIDER = "google";
const AT = providerName(PROVIDER).replace(/ \(.*$/, "");

/** An answer out of order counts once this many sources met one on a day nothing was sorted, and once this long has passed: a run may still be going, or trying again. */
const DOWN_SOURCES = 3;
const DOWN_SETTLED_MS = 20 * 60_000;

export interface SortRun {
  at: string;
  day: string;
  state: string;
  reason: string | null;
}

/** `credit`, `key`, `limit`, `no_key`: no call can work until the owner sees to it. `down`: the model gave no answer, or an odd one, to everybody. */
interface Fault {
  kind: "credit" | "key" | "limit" | "no_key" | "down";
  why: string;
}

export interface SortingTrouble extends Fault {
  /** The first and the newest failure since the last sorting that went well. */
  first: string;
  last: string;
  oneDay: boolean;
  /** Some stories were sorted on the first of those days. */
  some: boolean;
}

/** What the page shows at its top: plain lines, and at most one link. */
export interface PageSorting {
  since: string;
  lines: string[];
  link: { text: string; url: string } | null;
}

/** How the reason of a source begins that was read and that nobody sorted: it says nothing of its site. */
export const NOT_SORTED = "not sorted today: ";

function faultOf(run: Pick<SortRun, "state" | "reason">): Fault | null {
  const reason = run.reason ?? "";
  if (run.state !== "failed") return null;
  if (reason.startsWith("the model's key is not available")) return { kind: "no_key", why: "its key isn't on this computer" };
  if (!reason.startsWith("model: ")) return null;
  const refused = accountRefusal(reason);
  if (refused === "credit") return { kind: refused, why: `its ${/prepa(?:id|y)/i.test(reason) ? "prepaid credit" : "credit"} at ${AT} is used up` };
  if (refused === "key") return { kind: refused, why: `${AT} refuses its key` };
  if (refused === "limit") return { kind: refused, why: `its quota at ${AT} is used up` };
  const status = /\bthe model answered HTTP (\d{3})\b/.exec(reason)?.[1];
  if (status) return { kind: "down", why: status === "429" ? `${AT} took no more requests from it (429)` : Number(status) < 500 ? `${AT} refused its requests (${status})` : `it was out of order at ${AT} (${status})` };
  if (/did not answer within/.test(reason)) return { kind: "down", why: "it did not answer in time" };
  return /could not be reached/.test(reason) ? { kind: "down", why: "it could not be reached" } : null;
}

/** Whether a source's failed run says nothing of its site: it was read and nobody could sort it, the AI couldn't be used at all, or was out of order for every source. */
export function sortingFault(run: SortRun, trouble: SortingTrouble | null): boolean {
  if (run.reason?.startsWith(NOT_SORTED)) return true;
  const fault = faultOf(run);
  return fault !== null && (fault.kind !== "down" || (trouble !== null && run.at >= trouble.first));
}

/** When a run says that stories were sorted: here, or by another machine that had the page. One source another machine read for this one says nothing of this one's key. */
function sortedAt(run: SortRun): string | null {
  const elsewhere = /\bran on \S+: (\w+) at ([^\s)]+)/.exec(run.reason ?? "");
  if (elsewhere) return elsewhere[1] === "ok" ? elsewhere[2]! : null;
  return run.state === "ok" && !run.reason?.startsWith("made on ") ? run.at : null;
}

/** The newest sorting that went well, and the trouble since, from the runs of every source of every page. `before`: a good time already known, from another machine too. */
export function sortingOf(bySource: readonly (readonly SortRun[])[], now: number, before: string | null = null): { good: string | null; trouble: SortingTrouble | null } {
  let good: { at: string; day: string } | null = null;
  for (const run of bySource.flat()) {
    const at = sortedAt(run);
    if (at !== null && (good === null || at > good.at)) good = { at, day: run.day };
  }
  const from = [good?.at ?? "", before ?? ""].sort().at(-1)!;
  const failed = bySource
    .flatMap((runs, source) => runs.flatMap((run) => (run.at > from ? [faultOf(run)].flatMap((fault) => (fault ? [{ ...fault, source, at: run.at, day: run.day }] : [])) : [])))
    .sort((a, b) => a.at.localeCompare(b.at));
  const none = { good: good?.at ?? null, trouble: null };
  const whole = failed.filter((one) => one.kind !== "down");
  const met = whole.length > 0 ? whole : failed;
  const [first, last] = [met[0], met.at(-1)];
  if (!first || !last) return none;
  if (whole.length === 0) {
    const sources = new Set(met.filter((one) => one.day === last.day).map((one) => one.source));
    if (sources.size < Math.min(DOWN_SOURCES, bySource.length) || good?.day === last.day || now - Date.parse(last.at) < DOWN_SETTLED_MS) return none;
  }
  return { good: none.good, trouble: { kind: last.kind, why: last.why, first: first.at, last: last.at, oneDay: first.day === last.day, some: good?.day === first.day } };
}

const sentence = (words: string): string => `${words[0]!.toUpperCase()}${words.slice(1)}`;

function storiesWords(trouble: SortingTrouble): string {
  const day = dayWords(trouble.first);
  if (!trouble.oneDay) return `no stories have been sorted since ${day}`;
  return `${trouble.some ? "not all" : "no"} stories were sorted on ${day}`;
}

const HELP: Readonly<Record<Fault["kind"], string>> = {
  credit: ". Add credit there, then press Refresh on the page",
  key: ". Put in a key that works, then press Refresh on the page",
  limit: ". Once the quota is renewed or raised, press Refresh on the page",
  no_key: ". Put the key on this computer, then press Refresh on the page",
  down: "",
};

/** For the list of failing things and its notice, after "The front page's AI: ". */
export const troubleWords = (trouble: SortingTrouble): string => `${trouble.why}; ${storiesWords(trouble)}${HELP[trouble.kind]}`;

/** The hosted copy's one sentence about its stories: it has no unsorted headlines, so what it shows is older. */
export function olderWords(trouble: SortingTrouble): string {
  return `${sentence(storiesWords(trouble))}${trouble.oneDay && trouble.some ? "; a source that wasn't sorted shows its older ones." : ", so this page shows older ones."}`;
}

export function pageSorting(trouble: SortingTrouble): PageSorting {
  const { kind, why } = trouble;
  const help = {
    credit: `Add credit at ${AT}, then press Refresh.`,
    key: "Put in a key that works, then press Refresh.",
    limit: `Once ${AT} renews the quota, or you raise it there, press Refresh.`,
    no_key: "Put the key on this computer, then press Refresh.",
    down: "This often passes by itself: press Refresh to try again, or leave it to the next daily run.",
  }[kind];
  const url = kind === "credit" || kind === "limit" ? keyTilePageOf(PROVIDER) : kind === "key" ? keysUrlOf(PROVIDER) : null;
  return {
    since: trouble.first,
    lines: [`The AI that sorts these stories ${kind === "down" ? "didn't work" : "can't be used"}: ${why}.`, `${sentence(storiesWords(trouble))}: a source that was read and not sorted shows its site's own headlines.`, help],
    link: url === null ? null : { text: `Open ${AT}'s page for this key`, url },
  };
}

/** What a source says in place of the model's own words, where the AI couldn't be used at all; the page's top says why. */
export function notSortedNote(run: Pick<SortRun, "state" | "reason"> | null): string | null {
  const fault = run ? faultOf(run) : null;
  return fault !== null && fault.kind !== "down" ? `${NOT_SORTED}the AI that sorts the stories couldn't be used` : null;
}
