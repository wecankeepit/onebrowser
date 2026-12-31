/**
 * The pay-per-use accounts' routes (payments card P1, plan 3b3a8e2). Behind the API token like every `/api` route;
 * changes (POST, PATCH, PUT, DELETE) answer the owner in person only, as the bridge's pairing code does: whoever
 * can add or remove a key can put their own in the place of the owner's.
 *
 *   GET    /api/payments/accounts              -> { accounts }
 *   GET    /api/payments/chat?since            -> { messages, latest } (card C1: the conversation; `since` a message id or an ISO time)
 *   POST   /api/payments/chat                  { text }                                         -> { messages: [yours, the answer], actions, dropped, ms }
 *   POST   /api/payments/accounts/:id/check                                                     -> { account } (a check now, paced like the probe)
 *   GET    /api/payments/overview              -> { at, top, needsYou, plans, payg } (card D3: the integrated view, from the store only)
 *   GET    /api/payments/pages                 -> { daily, pages } (card D2: each account page's last visit and whether it is held; no address)
 *   POST   /api/payments/pages/:id/read                                                         -> 202 { page, started } (one page now in the owner's Chrome, once an hour at most)
 *   POST   /api/payments/subscriptions/:id/refresh { how? }   -> 200 { id, how, outcome: read|current, at } or 202 { id, how, outcome: started, page, lastAt } (a plan's usage now, at its row's button)
 *   GET    /api/payments/scheme                                                          -> the fallback order for bloomwinnow: saved, else the built-in order (card P4)
 *   POST   /api/payments/scheme                { tiers, crowdMax }                              -> the saved order (the owner's Save press; refused in plain words)
 *   POST   /api/payments/choices               { provider, choice: console|export }             -> { provider, choice } (a note: what the owner chose for a provider whose key gives no spend)
 *   POST   /api/payments/pages/:id/release                                                      -> { page, released } (the manager's ruling on a held page)
 *   GET    /api/payments/readings?account&since -> { readings } (what the providers' own APIs said: balance, spend, a usage note; oldest first)
 *   POST   /api/payments/accounts              { provider, label, key, capPerDayUsd?, shared? } -> 201 { account }
 *   PATCH  /api/payments/accounts/:id          { label?, capPerDayUsd?, shared? }               -> { account }
 *   PUT    /api/payments/accounts/:id/key      { key }                                          -> { account, check } (check: the entry check's outcome, card D3c)
 *   DELETE /api/payments/accounts/:id                                                           -> { id, removed, message }
 *   POST   /api/payments/fits                  { key }                                          -> { providers: [{ id, name, checked }] }
 *   POST   /api/payments/interpret             { text, hints }                                  -> { subscriptions, keys, newProviders, dropped, steps, ms, model }
 *
 * **No answer carries a key, and no request's body is logged.** The routes sit in their own Fastify scope with their
 * own JSON parser and error handler, because the default of each repeats something of the request: Node's JSON error
 * quotes a piece of the text it could not read, and Fastify's error log writes the error's message. Here a refusal is
 * one fixed sentence and the log line is the route's name, the status and the error's code, never its message. The
 * request logger already writes the method, the URL and the address only (see `createLogger`). A body is also capped at
 * 4 KiB: a key is under 600 characters.
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { AccountError, type PaygAccounts } from "../payments/accounts.ts";
import { checkKeyValue, KeyValueError } from "../payments/key-store.ts";
import { CHAT_MAX_TEXT, type Chat } from "../payments/chat.ts";
import type { Interpreter } from "../payments/interpret.ts";
import type { PageReader, PageRefusal } from "../payments/pages.ts";
import type { PlanRefresh } from "../payments/plan-refresh.ts";
import { isProviderId, PROVIDERS, providersFitting } from "../payments/providers.ts";
import type { PaygSubscriptions } from "../payments/subscriptions.ts";
import { ENV_KEYS, type Payments } from "../payments/service.ts";
import type { OperatorHere } from "./bridge.ts";
import { NOT_HERE } from "./bridge.ts";
import { refusal, type PressHere } from "./press.ts";

export const PAYMENTS_BODY_LIMIT = 4096;
/** The interpret route takes a pasted record: 40,000 characters, each up to three bytes in UTF-8, in JSON. */
export const INTERPRET_BODY_LIMIT = 160 * 1024;

const FIXED: Record<number, { error: string; message: string }> = {
  400: { error: "bad_request", message: "the request could not be read; send JSON ({\"provider\": …, \"label\": …, \"key\": …}) or a form" },
  413: { error: "too_large", message: "the request is larger than this route takes" },
  415: { error: "unsupported_media_type", message: "send application/json or a form (application/x-www-form-urlencoded)" },
};

export function registerPaymentsRoutes(app: FastifyInstance, payments: { accounts: PaygAccounts; view: Payments; subscriptions: PaygSubscriptions; interpreter?: Interpreter; chat?: Chat; pages?: PageReader; refresh?: PlanRefresh; pagesDaily?: () => boolean; /** Card PC1: who runs payments now, and the address of its page where the heartbeat says one (for the owner's page only). */ chatHolder?: () => Promise<{ node: string | null; url: string | null }> }, operatorHere: OperatorHere, press?: PressHere): void {
  const { accounts, view, subscriptions, interpreter, chat, pages } = payments;
  app.register(async (scope) => {
    // JSON read here, so a bad body is one fixed sentence and not Node's quote of it.
    scope.removeContentTypeParser("application/json");
    scope.addContentTypeParser("application/json", { parseAs: "string", bodyLimit: PAYMENTS_BODY_LIMIT }, (_request, body, done) => {
      try {
        done(null, body === "" ? {} : JSON.parse(body as string));
      } catch {
        const error = new Error("unreadable body") as Error & { statusCode: number; code: string };
        error.statusCode = 400;
        error.code = "PAYMENTS_BODY_UNREADABLE";
        done(error, undefined);
      }
    });

    scope.setErrorHandler((error: Error & { statusCode?: number; code?: string }, request, reply) => {
      if (error instanceof AccountError) {
        return reply.code(error.status).header("cache-control", "no-store").send({ error: error.code, message: error.message });
      }
      const status = error.statusCode && error.statusCode >= 400 && error.statusCode < 500 ? error.statusCode : 500;
      // The error's code and the status; never its message, which may quote the body.
      request.log.warn({ route: "payments", status, code: typeof error.code === "string" ? error.code : undefined }, "payments request refused");
      const fixed = FIXED[status];
      if (status === 500) return reply.code(500).send({ error: "payments_failed", message: "the request could not be completed" });
      return reply.code(status).header("cache-control", "no-store").send(fixed ?? FIXED[400]);
    });

    // A boolean, and the handler sends the 403 itself: a FastifyReply is thenable, so awaiting one that a helper had
    // sent returns nothing, and a handler written `if (await refuse(...)) return` would carry on and change the store.
    const refuse = async (request: FastifyRequest, reply: FastifyReply): Promise<boolean> => {
      if (await operatorHere(request)) return false;
      void reply.code(403).send(NOT_HERE);
      return true;
    };
    /** A key typed in: the person's own press as well (press.ts), with no window, since they are typing it. */
    const refuseKey = async (request: FastifyRequest, reply: FastifyReply): Promise<boolean> => {
      if (await refuse(request, reply)) return true;
      const pressed = press ? await press(request, null) : null;
      if (!pressed || pressed.ok) return false;
      void reply.code(403).header("cache-control", "no-store").send(refusal(pressed.why));
      return true;
    };
    const bodyOf = (request: FastifyRequest): Record<string, unknown> => {
      const body = request.body;
      if (body === null || typeof body !== "object" || Array.isArray(body)) throw new AccountError(400, "bad_request", FIXED[400]!.message);
      return body as Record<string, unknown>;
    };
    const idOf = (request: FastifyRequest): string => {
      const id = String((request.params as { id?: unknown }).id ?? "");
      // The daemon's own `.env` keys are listed beside the owner's and are not changed here.
      if (ENV_KEYS.some((k) => k.id === id)) throw new AccountError(409, "env_key", "this is one of the daemon's own keys, from its .env file: it is not changed here. Enter the same key in the form to move it to the Keychain.");
      return id;
    };
    const opts = { bodyLimit: PAYMENTS_BODY_LIMIT };

    scope.get("/api/payments/accounts", async (_request, reply) => reply.header("cache-control", "no-store").send({ accounts: await view.accounts() }));
    // Card D3: the integrated view, one model for the page and for the chat; built from what the store holds, no provider called.
    scope.get("/api/payments/overview", async (_request, reply) => reply.header("cache-control", "no-store").send(await view.overview()));
    // Card D1: the providers' own readings of the accounts, a time series. `account` is an account id, `since` an ISO date or time.
    scope.get("/api/payments/readings", async (request, reply) => {
      const q = request.query as { account?: unknown; since?: unknown };
      if (q.account !== undefined && (typeof q.account !== "string" || q.account === "" || q.account.length > 80)) throw new AccountError(400, "bad_account", "account must be an account id");
      let since: string | undefined;
      if (q.since !== undefined) {
        const t = typeof q.since === "string" ? Date.parse(q.since) : NaN;
        if (!Number.isFinite(t)) throw new AccountError(400, "bad_since", "since must be an ISO date or time (2026-12-01 or 2026-12-01T00:00:00Z)");
        since = new Date(t).toISOString();
      }
      return reply.header("cache-control", "no-store").send({ readings: view.readings({ ...(q.account !== undefined ? { accountId: q.account as string } : {}), ...(since ? { since } : {}) }) });
    });
    scope.get("/api/payments/subscriptions", async (_request, reply) => reply.header("cache-control", "no-store").send({ subscriptions: view.subscriptions() }));
    scope.get("/api/payments/totals", async (_request, reply) => reply.header("cache-control", "no-store").send(await view.totals()));
    // The catalog as data, for the form's provider list and plan prefills. Names, shapes and prices; no check URL, no key.
    scope.get("/api/payments/providers", async (_request, reply) =>
      reply.header("cache-control", "no-store").send({
        providers: PROVIDERS.map((p) => ({ id: p.id, name: p.name, aliases: p.aliases, kind: p.kind, keyShapes: p.keyShapes, checked: p.check !== null, plans: p.plans })),
      }),
    );

    scope.post("/api/payments/subscriptions", opts, async (request, reply) => {
      if (await refuse(request, reply)) return reply;
      const b = bodyOf(request);
      const subscription = subscriptions.create({ provider: b["provider"], plan: b["plan"], priceUsd: b["priceUsd"], interval: b["interval"], renewDay: b["renewDay"], surfaces: b["surfaces"], note: b["note"] });
      return reply.code(201).header("cache-control", "no-store").send({ subscription });
    });
    scope.patch("/api/payments/subscriptions/:id", opts, async (request, reply) => {
      if (await refuse(request, reply)) return reply;
      const b = bodyOf(request);
      const subscription = subscriptions.update(String((request.params as { id?: unknown }).id ?? ""), { provider: b["provider"], plan: b["plan"], priceUsd: b["priceUsd"], interval: b["interval"], renewDay: b["renewDay"], surfaces: b["surfaces"], note: b["note"] });
      return reply.header("cache-control", "no-store").send({ subscription });
    });
    scope.delete("/api/payments/subscriptions/:id", async (request, reply) => {
      if (await refuse(request, reply)) return reply;
      return reply.header("cache-control", "no-store").send(subscriptions.remove(String((request.params as { id?: unknown }).id ?? "")));
    });

    // The check call for a key not stored: the word, and a balance where the provider states one. Nothing is kept.
    scope.post("/api/payments/probe", opts, async (request, reply) => {
      if (await refuse(request, reply)) return reply;
      const b = bodyOf(request);
      if (!isProviderId(b["provider"])) throw new AccountError(400, "bad_provider", "the provider must be one of the catalog's ids, or other:<a name for it>");
      let key: string;
      try {
        key = checkKeyValue(b["key"]);
      } catch (error) {
        throw new AccountError(400, "bad_key", error instanceof KeyValueError ? error.message : "the key cannot be used");
      }
      return reply.header("cache-control", "no-store").send(await view.probe(b["provider"], key));
    });

    // Which catalog providers a key's public shape could belong to, best first, at most three (card P2c's review table
    // tries them one by one after the model's own guess fails its check). A pure function of the key; nothing is kept.
    scope.post("/api/payments/fits", opts, async (request, reply) => {
      if (await refuse(request, reply)) return reply;
      let key: string;
      try {
        key = checkKeyValue(bodyOf(request)["key"]);
      } catch (error) {
        throw new AccountError(400, "bad_key", error instanceof KeyValueError ? error.message : "the key cannot be used");
      }
      return reply.header("cache-control", "no-store").send({ providers: providersFitting(key, 3).map((p) => ({ id: p.id, name: p.name, checked: p.check !== null })) });
    });

    // Card P2c: the owner's pasted record, redacted on the page and again here, read into rows by one search-mode call.
    // Its body is the one thing here that is not a key's size; it is never logged (the error handler above logs a code only).
    scope.post("/api/payments/interpret", { bodyLimit: INTERPRET_BODY_LIMIT }, async (request, reply) => {
      if (await refuse(request, reply)) return reply;
      if (!interpreter) throw new AccountError(503, "browse_off", "reading a record is not available in this daemon");
      return reply.header("cache-control", "no-store").send(await interpreter.interpret(request.body));
    });

    // Card C1: the conversation. A message is read here by one search-mode call over the overview snapshot; it can only propose actions,
    // which the page shows as buttons that call the routes below under their own gate. 4000 characters, each up to three bytes, in JSON.
    scope.get("/api/payments/chat", async (request, reply) => {
      if (!chat) throw new AccountError(503, "chat_off", "the chat is not available in this daemon");
      const q = request.query as { since?: unknown };
      let sinceId: number | undefined;
      let sinceAt: string | undefined;
      if (q.since !== undefined) {
        if (typeof q.since === "string" && /^\d{1,12}$/.test(q.since)) sinceId = Number(q.since);
        else if (typeof q.since === "string" && Number.isFinite(Date.parse(q.since))) sinceAt = new Date(Date.parse(q.since)).toISOString();
        else throw new AccountError(400, "bad_since", "since must be a message id or an ISO date or time");
      }
      // What needs the owner is told before the page reads, so it never waits for the sweep.
      await view.syncChat().catch(() => undefined);
      const messages = chat.log.list({ ...(sinceId !== undefined ? { sinceId } : {}), ...(sinceAt ? { sinceAt } : {}) });
      return reply.header("cache-control", "no-store").send({ messages, latest: chat.log.latestId() });
    });
    scope.post("/api/payments/chat", { bodyLimit: CHAT_MAX_TEXT * 3 + 1024 }, async (request, reply) => {
      if (await refuse(request, reply)) return reply;
      if (!chat) throw new AccountError(503, "chat_off", "the chat is not available in this daemon");
      // Card PC1 (contract multi-node §14.3a): only the holder adds to the conversation. Asked before anything is read, written or sent to a model; the page keeps the typed text.
      if (view.chatBlocked() !== null) {
        const holder = await payments.chatHolder?.().catch(() => null);
        const node = holder?.node ?? null;
        const message = node ? `Payments runs on ${node} now. Send this message there.` : "Payments is not running on this machine now. Try again in a moment, or send this message on the machine that runs it.";
        return reply.code(409).header("cache-control", "no-store").send({ error: "held_elsewhere", message, holder: node ? { node, url: holder?.url ?? null } : null });
      }
      return reply.header("cache-control", "no-store").send(await chat.turn(request.body));
    });
    // Card D2: the account pages read in the owner's Chrome.
    const REFUSED: Record<PageRefusal, [number, string, string]> = {
      unknown_page: [404, "no_such_page", "there is no such page"],
      nothing_to_read: [409, "nothing_to_read", "there is no plan or account of this provider to read it for"],
      held: [409, "held", "this page is held (it showed keys or a check) until it is released"],
      paced: [429, "paced", "this page was read less than an hour ago; try again later"],
      reading: [409, "reading", "a page is being read now"],
      make_running: [409, "make_running", "a make is running and holds your Chrome"],
      driver_waiting: [409, "driver_waiting", "the driver is signed out of Claude or waiting out its allowance"],
      not_configured: [503, "browse_off", "browsing is not configured"],
      held_elsewhere: [409, "held_elsewhere", "this node does not run payments now; another node holds job-payments"],
      not_listed: [409, "not_listed", "this node opens only the pages `payments.pages` lists, and this is not one of them"],
    };
    scope.get("/api/payments/pages", async (_request, reply) => {
      if (!pages) throw new AccountError(503, "pages_off", "account pages are not available in this daemon");
      return reply.header("cache-control", "no-store").send({ daily: payments.pagesDaily?.() ?? false, pages: await pages.pages() });
    });
    scope.post("/api/payments/pages/:id/read", async (request, reply) => {
      if (await refuse(request, reply)) return reply;
      if (!pages) throw new AccountError(503, "pages_off", "account pages are not available in this daemon");
      const id = String((request.params as { id?: unknown }).id ?? "");
      const begun = await pages.readNow(id);
      if ("refused" in begun) {
        const [status, error, message] = REFUSED[begun.refused];
        throw new AccountError(status, error, message);
      }
      // The visit runs on; a failure of it is its own event, never this request's.
      void begun.started.catch(() => undefined);
      return reply.code(202).header("cache-control", "no-store").send({ page: id, started: true });
    });
    // A plan's usage now, from its own source (plan-refresh.ts). A page's refusals are those of the route above, a few in plainer words: this button stands on the plan's row.
    const PLAN_REFUSED: Record<PageRefusal | "no_such_plan" | "no_source", [number, string, string]> = {
      ...REFUSED,
      no_such_plan: [404, "no_such_subscription", "there is no such subscription"],
      no_source: [409, "no_source", "nothing on this computer can read this plan's usage"],
      reading: [409, "reading", "another page is being read; try again in a minute"],
      make_running: [409, "make_running", "bmoreTGIF is being made and is using your Chrome; try again when it is done"],
      driver_waiting: [409, "driver_waiting", "Claude does this reading, and it is signed out or out of allowance now"],
      not_configured: [503, "browse_off", "Claude is not set up on this computer, and it does this reading"],
      held_elsewhere: [409, "held_elsewhere", "Payments runs on your other computer now; press it there"],
      not_listed: [409, "not_listed", "this computer is not set to open this plan's page"],
    };
    scope.post("/api/payments/subscriptions/:id/refresh", opts, async (request, reply) => {
      if (await refuse(request, reply)) return reply;
      const refresh = payments.refresh;
      if (!refresh) throw new AccountError(503, "refresh_off", "a plan's usage cannot be read on request in this daemon");
      const id = String((request.params as { id?: unknown }).id ?? "");
      const named = request.body === undefined || request.body === null ? undefined : bodyOf(request)["how"];
      if (named !== undefined && typeof named !== "string") throw new AccountError(400, "bad_request", "how must be one of the plan's refresh entries");
      const { how, answer } = await refresh.refresh(id, named);
      void reply.header("cache-control", "no-store");
      if (answer.outcome === "failed") return reply.code(502).send({ error: "not_read", message: answer.why });
      if (answer.outcome === "refused") {
        const [status, error, message] = PLAN_REFUSED[answer.why];
        return reply.code(status).send({ error, message, ...(answer.nextAt ? { nextAt: answer.nextAt } : {}) });
      }
      return reply.code(answer.outcome === "started" ? 202 : 200).send({ id, how, ...answer });
    });
    scope.post("/api/payments/pages/:id/release", async (request, reply) => {
      if (await refuse(request, reply)) return reply;
      if (!pages) throw new AccountError(503, "pages_off", "account pages are not available in this daemon");
      const id = String((request.params as { id?: unknown }).id ?? "");
      return reply.header("cache-control", "no-store").send({ page: id, released: pages.release(id) });
    });
    // Card D3b: what the owner chose for a provider whose key gives no spend (Google): `console` or `export`. A note in the store; nothing acts on it yet.
    scope.post("/api/payments/choices", opts, async (request, reply) => {
      if (await refuse(request, reply)) return reply;
      const b = bodyOf(request);
      return reply.header("cache-control", "no-store").send(await view.choose(b["provider"], b["choice"]));
    });
    // Card P4 (payments-profile section 12): the fallback order for bloomwinnow. GET shows what is saved, else bloomwinnow's built-in order (`set: false`);
    // POST is the owner's Save press, the only write: the whole scheme, refused in plain words unless every plan appears once, each paid entry is shared with a month cap above 0, and crowdMax is 1 to 5.
    scope.get("/api/payments/scheme", async (_request, reply) => reply.header("cache-control", "no-store").send(await view.schemeView()));
    scope.post("/api/payments/scheme", opts, async (request, reply) => {
      if (await refuse(request, reply)) return reply;
      return reply.header("cache-control", "no-store").send(await view.saveScheme(bodyOf(request)));
    });
    // A check now, at the owner's button: the same call as the hourly one, paced with the probe. Any account, the daemon's own `.env` keys included.
    scope.post("/api/payments/accounts/:id/check", async (request, reply) => {
      if (await refuse(request, reply)) return reply;
      return reply.header("cache-control", "no-store").send({ account: await view.recheck(String((request.params as { id?: unknown }).id ?? "")) });
    });

    scope.post("/api/payments/accounts", opts, async (request, reply) => {
      if (await refuseKey(request, reply)) return reply;
      const body = bodyOf(request);
      const since = view.clock();
      const account = await accounts.create({ provider: body["provider"], label: body["label"], key: body["key"], capPerDayUsd: body["capPerDayUsd"], shared: body["shared"], kind: body["kind"], separate: body["separate"] });
      // The entry check starts at once; the answer waits for it and says its outcome (codes and words, never the key).
      return reply.code(201).header("cache-control", "no-store").send({ account, check: await view.keyOutcome(account.id, since) });
    });

    scope.patch("/api/payments/accounts/:id", opts, async (request, reply) => {
      if (await refuse(request, reply)) return reply;
      const body = bodyOf(request);
      if ("key" in body) throw new AccountError(400, "use_put_key", "a key is replaced with PUT /api/payments/accounts/:id/key, not changed here");
      const account = accounts.update(idOf(request), { label: body["label"], capPerDayUsd: body["capPerDayUsd"], shared: body["shared"] });
      return reply.header("cache-control", "no-store").send({ account });
    });

    scope.put("/api/payments/accounts/:id/key", opts, async (request, reply) => {
      if (await refuseKey(request, reply)) return reply;
      const since = view.clock();
      const account = await accounts.replaceKey(idOf(request), bodyOf(request)["key"]);
      return reply.header("cache-control", "no-store").send({ account, check: await view.keyOutcome(account.id, since) });
    });

    scope.delete("/api/payments/accounts/:id", async (request, reply) => {
      if (await refuse(request, reply)) return reply;
      return reply.header("cache-control", "no-store").send(await accounts.remove(idOf(request)));
    });
  });
}
