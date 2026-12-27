/**
 * Card NU5: what both home tests use. No network: `standInFetch` answers for the page's configuration and for Firebase's sign-in, and
 * passes everything else on to `through` (the emulator), or refuses it.
 */
import type { AskOutcome, AskStatus } from "../src/ask/index.ts";
import { sealQuestion, startJoin } from "../hosting-app/link.js";
import { makePair, type Pair } from "../src/home/seal.js";

export const PROJECT = "demo-onebrowser";
export const PAGE = "https://page.test";

const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
/** An unsigned token, which only the emulator takes. */
export function token(uid: string, provider: "google.com" | "anonymous", extra: { email?: string; verified?: boolean; signedInAt?: number } = {}): string {
  const at = Math.floor(Date.now() / 1000);
  const email = extra.email ? { email: extra.email, email_verified: extra.verified ?? true } : {};
  return `${b64({ alg: "none", typ: "JWT" })}.${b64({ iss: `https://securetoken.google.com/${PROJECT}`, aud: PROJECT, auth_time: extra.signedInAt ?? at, iat: at, exp: at + 3600, sub: uid, user_id: uid, ...email, firebase: { identities: {}, sign_in_provider: provider } })}.`;
}

export function standInFetch(uids: string[], through?: typeof fetch): { fetch: typeof fetch; calls: string[] } {
  const calls: string[] = [];
  let made = 0;
  let last = "";
  const reply = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  return {
    calls,
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push(url.split("?")[0]!);
      if (url === `${PAGE}/__/firebase/init.json`) return reply({ apiKey: "test-key", projectId: PROJECT });
      if (url.includes("accounts:signUp")) {
        last = uids[made++] ?? `computer-${made}`;
        return reply({ localId: last, refreshToken: `refresh-${last}`, idToken: token(last, "anonymous"), expiresIn: "3600" });
      }
      if (url.includes("/token?")) {
        const uid = String(init?.body).split("refresh_token=refresh-")[1]!.split("&")[0]!;
        return reply({ user_id: uid, id_token: token(uid, "anonymous"), refresh_token: `refresh-${uid}`, expires_in: "3600" });
      }
      if (through) return through(input, init);
      throw new Error("no network in this test");
    }) as typeof fetch,
  };
}

export const QUESTION = "When is high tide in Annapolis tomorrow?";
export const ANSWER = "High tide is at nine, says the harbour office.";
export const NEXT = "Sign in to Antigravity on this computer.";

export function standInAsk(): { asked: string[]; given: string[][]; ask: { ask(question: string, options?: { cancelled?: () => boolean }): Promise<AskOutcome>; status(): AskStatus } } {
  const asked: string[] = [];
  /** The names of what came with each question besides its words. */
  const given: string[][] = [];
  return {
    asked,
    given,
    ask: {
      status: () => ({ ready: "Antigravity", looked: [], not_asked: [], next: { text: NEXT } }),
      ask: async (question, options) => {
        asked.push(question);
        given.push(Object.keys(options ?? {}));
        return { ok: true, answer: ANSWER, links: [{ url: "https://example.org/tides", title: "Tides" }], by: { program: "antigravity", name: "Antigravity", model: null }, complete: true, ms: 5 };
      },
    },
  };
}

/** The page in one browser of one person: its pair, the code it shows, and the documents it writes. */
export async function browserOf(uid: string, email: string, label = "Chrome on Android") {
  const pair: Pair = await makePair();
  /** The name sealed inside each question this browser asked, by its place. */
  const nonces = new Map<string, string>();
  return {
    uid,
    email,
    pair,
    nonces,
    code: (have = { mac: 0, windows: 0, linux: 0 }, now = Date.now()) => startJoin({ uid, email, browser: pair, label, have, now }),
    question: async (computer: unknown, id: string, text = QUESTION, now = Date.now()) => {
      const made = await sealQuestion({ browser: pair, computer, uid, id, text, now });
      nonces.set(id, made.nonce);
      return made.doc;
    },
  };
}
