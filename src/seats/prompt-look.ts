/**
 * One look at how four of the owner's history pages are built: Google's activity pages for the
 * home speaker and for Gemini, and on chatgpt.com and claude.ai the chat list and the newest chat. It answers whether message ids and times are on them.
 *
 * The extension's look.js reads the page and says names, counts and forms, never a word of it, and no AI model takes part. That is checked here again:
 * `cleaned` keeps only what can be written with a short list of words, so page text can't come through even if look.js had a fault.
 *
 * Once: a page's look is written down as a file before its tab is asked for, and with that file there it is refused. Only where the extension says that it
 * opened nothing, or was never given the order, is the file taken back.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { FastifyReply, FastifyRequest } from "fastify";
import type { PageAnswer, PageLine, PageOrder, PageSaid, PageTab } from "./page-line.ts";

/** The worker opens these four addresses and no other of their sites; a test holds the two lists together. */
export const LOOKS = {
  speaker: "https://myactivity.google.com/product/home",
  gemini: "https://myactivity.google.com/product/gemini",
  chatgpt: "https://chatgpt.com/",
  claude: "https://claude.ai/new",
} as const;
export type LookName = keyof typeof LOOKS;

export const TAKE_MS = 45_000;
export const ORDER_MS = 15_000;
const READY_MS = 40_000;
const EVERY_MS = 1_000;
const STILL = 4;

/** Every word a form may hold: look.js's own list, its placeholders, and the words of a time. */
const FORM_WORDS = new Set(
  ("user human assistant message messages turn conversation chat content text time date stamp timestamp bubble id item list row button link article section main heading history sidebar prompt response query activity entry card file attachment thumbnail image audio more expand collapse true false none test render count index author role created updated " +
    "a uuid empty seconds milliseconds yyyymmdd Month Weekday AM T Z ago at on now just today yesterday last second minute hour day week month year minutes hours days weeks months years utc gmt et est edt").split(" "),
);
const TAG = /^[a-z][a-z0-9-]{0,40}\[(?:data-[a-z0-9-]{1,40}|aria-label|datetime|title|role|id)\]=/;

/** Whether a text is a form: its words all from the list, and no digit but 9. */
export function isForm(text: string): boolean {
  return text.length <= 160 && /^[A-Za-z9 _:.,•·/+-]+$/.test(text) && (text.match(/[A-Za-z]+/g) ?? []).every((w) => FORM_WORDS.has(w));
}
const isMark = (text: string): boolean => TAG.test(text) && isForm(text.replace(TAG, ""));

const COUNTS = ["nodes", "tall", "timeElements", "chats", "apart", "deletes", "details", "mores", "cut", "longest"] as const;
const FLAGS = ["hidden", "ask", "chk", "dlg"] as const;

export type Survey = Record<string, unknown>;

/** What the extension said, built anew from what is allowed; `dropped` counts what wasn't. */
export function cleaned(said: PageSaid): Survey {
  let dropped = 0;
  const pairs = (value: unknown, good: (text: string) => boolean): [string, number][] =>
    (Array.isArray(value) ? value.slice(0, 120) : []).flatMap((p: unknown): [string, number][] => {
      if (Array.isArray(p) && typeof p[0] === "string" && good(p[0]) && Number.isSafeInteger(p[1])) return [[p[0], p[1] as number]];
      dropped++;
      return [];
    });
  const out: Survey = { at: ["activity", "chat", "list"].includes(said["at"] as string) ? said["at"] : null };
  for (const name of FLAGS) out[name] = said[name] === true;
  for (const name of COUNTS) out[name] = Number.isSafeInteger(said[name]) ? said[name] : null;
  out["attrs"] = pairs(said["attrs"], isMark);
  out["chatAttrs"] = pairs(said["chatAttrs"], isMark);
  out["times"] = pairs(said["times"], isForm);
  out["chatTimes"] = pairs(said["chatTimes"], isForm);
  out["mine"] = (Array.isArray(said["mine"]) ? said["mine"].slice(0, 10) : []).filter((p: unknown) => Array.isArray(p) && p.length === 2 && p.every((n) => Number.isSafeInteger(n)));
  out["ups"] = (Array.isArray(said["ups"]) ? said["ups"].slice(0, 6) : []).map((level: unknown) =>
    (Array.isArray(level) ? level.slice(0, 12) : []).filter((m: unknown) => (typeof m === "string" && isMark(m) ? true : (dropped++, false))),
  );
  out["dropped"] = dropped;
  return out;
}

export interface LookDeps {
  line: PageLine;
  /** The browser's one queue; null where it takes nothing. */
  exclusive: <T>(job: () => Promise<T>) => Promise<T> | null;
  /** Where the looks are written down. */
  folder: string;
  record: (event: { level: "info" | "warn"; type: string; msg: string }) => void;
  /** A test's: every wait divided by this. */
  hurry?: number;
}

export type LookAnswer = { ok: true; surveys: Survey[] } | { ok: false; opened: boolean; why: string; surveys: Survey[] };

/** A history page looked at (`look`, look.js's own) until it stands still and is `good`; null then, or why it can't be read. */
export async function settle(look: () => Promise<PageSaid | null>, good: (said: PageSaid) => boolean, quick: (ms: number) => number): Promise<string | null> {
  const until = Date.now() + quick(READY_MS);
  let still = 0;
  let nodes = -1;
  let away = 0;
  let asks = 0;
  while (Date.now() < until) {
    await new Promise((done) => setTimeout(done, quick(EVERY_MS)));
    const said = await look();
    if (!said) return "the extension stopped answering";
    if (said["gone"] === "closed") return "the tab was closed";
    away = said["gone"] === "away" ? away + 1 : 0;
    if (away >= STILL) return "the page went to another address (a sign-in, perhaps)";
    if (said["gone"] !== undefined || said["broke"] !== undefined) continue;
    if (said["chk"] === true) return "the page showed a verification check";
    asks = said["ask"] === true ? asks + 1 : 0;
    if (asks >= STILL) return "the page asks for a sign-in";
    still = good(said) && said["nodes"] === nodes ? still + 1 : 0;
    nodes = said["nodes"] as number;
    if (still >= STILL) return null;
  }
  return "the page did not come to rest in time";
}

export async function promptLook(deps: LookDeps, name: LookName): Promise<LookAnswer> {
  const quick = (ms: number) => Math.max(1, ms / (deps.hurry ?? 1));
  const google = name === "speaker" || name === "gemini";
  const file = join(deps.folder, `${name}.json`);
  const surveys: Survey[] = [];
  let opened = false;
  const no = (why: string): LookAnswer => ({ ok: false, opened, why, surveys });
  if (!deps.line.present) return no("the owner's Chrome is not open, or onebrowser's extension is not loaded in it");

  const job = deps.exclusive(async (): Promise<LookAnswer> => {
    mkdirSync(deps.folder, { recursive: true, mode: 0o700 });
    try {
      writeFileSync(file, JSON.stringify({ name, at: new Date().toISOString() }), { flag: "wx", mode: 0o600 });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return no("this page has had its one look");
      throw error;
    }
    const tab: PageTab = deps.line.offer();
    const ask = (order: PageOrder, ms = ORDER_MS): Promise<PageAnswer> => tab.ask(order, quick(ms));
    const history = async (what: "look" | "survey" | "open" | "scroll") => (await ask({ do: "history", what })).said;

    const settled = (good: (said: PageSaid) => boolean) => settle(() => history("look"), good, quick);
    /** The page's build, also where it never came to rest. */
    const survey = async () => {
      const said = await history("survey");
      if (said && said["gone"] === undefined && said["broke"] === undefined) surveys.push(cleaned(said));
    };

    const run = async (): Promise<LookAnswer> => {
      const first = await ask({ do: "open", url: LOOKS[name] }, TAKE_MS);
      if (first.said ? first.said["opened"] !== true : !first.handed) {
        rmSync(file);
        return no("the extension opened no tab (an older version of it, no window, or it did not look in time)");
      }
      opened = true;
      const stuck = await settled((said) => google || (said["chats"] as number) > 0);
      if (stuck && !stuck.includes("come to rest")) return no(stuck);
      await survey();
      if (google) {
        if ((await history("scroll"))?.["scrolled"] !== true) return no("the page could not be scrolled");
      } else if ((await history("open"))?.["clicked"] !== true) return no("no chat was found to open");
      const then = await settled((said) => google || said["at"] === "chat");
      if (then && !then.includes("come to rest")) return no(then);
      await survey();
      return surveys.length === 2 ? { ok: true, surveys } : no("the page could not be read");
    };
    let answer: LookAnswer;
    try {
      answer = await run();
    } finally {
      await deps.line.end(tab, quick(10_000));
    }
    if (opened) writeFileSync(file, JSON.stringify({ name, at: new Date().toISOString(), ...answer }), { mode: 0o600 });
    deps.record({ level: answer.ok ? "info" : "warn", type: "seat.prompt_look", msg: `${name}: ${answer.ok ? "read" : answer.why}` });
    return answer;
  });
  return job ? await job : no("the browser takes no work now");
}

/** `POST /api/prompt-look {page}`: the owner's computer alone, as every route that opens something private. */
export function registerLookRoute(
  app: { post: (path: string, handler: (request: FastifyRequest, reply: FastifyReply) => unknown) => unknown },
  deps: LookDeps,
  operatorHere: (request: FastifyRequest) => Promise<boolean>,
): void {
  app.post("/api/prompt-look", async (request, reply) => {
    if (!(await operatorHere(request))) return reply.code(403).send({ error: "forbidden" });
    const page = (request.body as { page?: unknown } | null)?.page;
    if (typeof page !== "string" || !Object.hasOwn(LOOKS, page)) return reply.code(400).send({ error: "bad_request", message: `"page" must be one of ${Object.keys(LOOKS).join(", ")}` });
    const answer = await promptLook(deps, page as LookName);
    return reply.code(answer.ok ? 200 : 409).header("cache-control", "no-store").send(answer);
  });
}
