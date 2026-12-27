/**
 * Card PC1 (contract multi-node §14.3a): the conversation on the Payments page goes with `job-payments`. The state in `jobs/payments` carries, under the key `chat`,
 * the newest 100 messages `[{at, role, text, actions, itemId}]` and the notices the page has raised `[{itemId, text, firstAt, resolvedAt}]`, so that a notice already said
 * or settled is not said again by the next holder.
 *
 * - **Never a key.** Every text passes the redactor's check again before it is written to the document and when it is taken in; one that fails is left out and counted, and
 *   its text goes in no log or event (`kept` says how many, nothing more).
 * - **At most 32 KB** for the two lists together, the oldest messages left out first. It never keeps the rest of the state from being written.
 * - **Taking in only adds.** The same `at`, `role` and `text` is one message; row numbers are each machine's own and are never carried; nothing is removed from a store.
 * - An allowlist field by field, like the rest of the state: an action keeps its type, its two ids, its value and its label, nothing else.
 */
import type { PaymentsChatRow, Store } from "../store/index.ts";
import { ACTION_TYPES, CHAT_MAX_TEXT } from "./chat.ts";
import { redact } from "./redact.ts";

export const CHAT_CARRY_MESSAGES = 100;
export const CHAT_CARRY_BYTES = 32 * 1024;
/** How far past this node's clock a stated time may be. */
const SKEW_MS = 10 * 60_000;

export interface CarriedMessage {
  at: string;
  role: PaymentsChatRow["role"];
  text: string;
  actions: unknown[] | null;
  itemId: string | null;
}
export interface CarriedItem {
  itemId: string;
  text: string;
  firstAt: string;
  resolvedAt: string | null;
}
export interface CarriedChat {
  messages: CarriedMessage[];
  items: CarriedItem[];
}

/** The chat's own refusal, again: anything key-shaped, or a placeholder the page left. (A web address is not a key: a notice may carry one.) */
export function keyShaped(text: string): boolean {
  return redact(text).keys.length > 0 || /\[secret\]|⟦K\d+⟧/i.test(text);
}

const isMap = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const idText = (v: unknown, max: number): string | null => (typeof v === "string" && v.length >= 1 && v.length <= max && !/[\s]/.test(v) ? v : null);

function time(v: unknown, now: number): string | null {
  if (typeof v !== "string") return null;
  const ms = Date.parse(v);
  return Number.isFinite(ms) && ms <= now + SKEW_MS && new Date(ms).toISOString() === v ? v : null;
}

function cleanAction(v: unknown): Record<string, unknown> | null {
  if (!isMap(v) || !(ACTION_TYPES as readonly unknown[]).includes(v["type"]) || typeof v["label"] !== "string" || v["label"].length < 1 || v["label"].length > 80) return null;
  const out: Record<string, unknown> = { type: v["type"], label: v["label"] };
  const account = idText(v["accountId"], 64);
  const subscription = idText(v["subscriptionId"], 64);
  if (account) out["accountId"] = account;
  if (subscription) out["subscriptionId"] = subscription;
  const value = v["value"];
  if (value === null || typeof value === "boolean" || (typeof value === "number" && Number.isFinite(value))) out["value"] = value;
  return keyShaped(JSON.stringify(out)) ? null : out;
}

/** One message as the allowlist takes it, or null (not well formed, or key-shaped: the second is the one `kept` counts). */
function cleanMessage(v: unknown, now: number): { message: CarriedMessage } | { kept: true } | null {
  if (!isMap(v)) return null;
  const at = time(v["at"], now);
  const role = v["role"];
  const text = v["text"];
  if (!at || (role !== "user" && role !== "onebrowser" && role !== "assistant") || typeof text !== "string" || text === "" || text.length > CHAT_MAX_TEXT) return null;
  const actions = Array.isArray(v["actions"]) ? v["actions"].slice(0, 5).map(cleanAction) : null;
  const itemId = v["itemId"] === null || v["itemId"] === undefined ? null : idText(v["itemId"], 120);
  if (v["itemId"] != null && itemId === null) return null;
  const fine = actions?.filter((a): a is Record<string, unknown> => a !== null) ?? null;
  // An action that does not pass is dropped alone; a text that does not pass leaves the message out.
  if (keyShaped(text)) return { kept: true };
  return { message: { at, role, text, actions: fine && fine.length ? fine : null, itemId } };
}

function cleanItem(v: unknown, now: number): { item: CarriedItem } | { kept: true } | null {
  if (!isMap(v)) return null;
  const itemId = idText(v["itemId"], 120);
  const firstAt = time(v["firstAt"], now);
  const resolvedAt = v["resolvedAt"] === null || v["resolvedAt"] === undefined ? null : time(v["resolvedAt"], now);
  const text = v["text"];
  if (!itemId || !firstAt || (v["resolvedAt"] != null && resolvedAt === null) || typeof text !== "string" || text === "" || text.length > CHAT_MAX_TEXT) return null;
  if (keyShaped(text)) return { kept: true };
  return { item: { itemId, text, firstAt, resolvedAt } };
}

/** A `chat` key from anywhere, as the allowlist takes it: null when the key is absent or is not a map; `kept` counts what was left out for looking like a key. */
export function cleanChat(v: unknown, now: number = Date.now()): { chat: CarriedChat; kept: number } | null {
  if (!isMap(v)) return null;
  const chat: CarriedChat = { messages: [], items: [] };
  let kept = 0;
  for (const m of Array.isArray(v["messages"]) ? v["messages"].slice(0, 1000) : []) {
    const got = cleanMessage(m, now);
    if (got && "message" in got) chat.messages.push(got.message);
    else if (got) kept += 1;
  }
  for (const i of Array.isArray(v["items"]) ? v["items"].slice(0, 1000) : []) {
    const got = cleanItem(i, now);
    if (got && "item" in got) chat.items.push(got.item);
    else if (got) kept += 1;
  }
  return { chat, kept };
}

const bytes = (chat: CarriedChat): number => Buffer.byteLength(JSON.stringify(chat));

/**
 * This node's conversation as the state carries it: the newest 100 messages and the notices, every text checked again, within 32 KB (the oldest messages go first, then
 * the oldest settled notices). `kept` counts what a key-shaped text left out.
 */
export function exportChat(store: Pick<Store, "paymentsChat" | "paymentsChatItems">, now: number = Date.now()): { chat: CarriedChat; kept: number } {
  const own = {
    messages: store.paymentsChat({ limit: CHAT_CARRY_MESSAGES }).map((r) => ({ at: r.at, role: r.role, text: r.text, actions: r.actions, itemId: r.itemId })),
    items: store.paymentsChatItems(),
  };
  const got = cleanChat(own, now + SKEW_MS) ?? { chat: { messages: [], items: [] }, kept: 0 };
  const chat = got.chat;
  while (chat.messages.length > 0 && bytes(chat) > CHAT_CARRY_BYTES) chat.messages.shift();
  // Open notices stay as long as they can; the oldest settled go first.
  while (chat.items.length > 0 && bytes(chat) > CHAT_CARRY_BYTES) {
    const at = chat.items.findIndex((i) => i.resolvedAt !== null);
    chat.items.splice(at === -1 ? 0 : at, 1);
  }
  return { chat, kept: got.kept };
}

/**
 * Where this node's own conversation stops: on a node whose own rows are not the record (`own` false: any but the mini), at the first export or take-in, so that a node carries on
 * only from what the state says and what it raised itself while it did not hold the job (nothing, since this card) stays in its store, unwritten and unshown among the carried.
 */
export function startCarrying(store: Pick<Store, "cutChat">, own: boolean, now: number = Date.now()): void {
  if (!own) store.cutChat(new Date(now));
}

/** Another holder's conversation, taken in: messages not here (by `at`, `role` and `text`) and notices by the later event. Returns what was added or changed. */
export function takeChat(store: Pick<Store, "takePaymentsChat" | "takeChatItem">, carried: unknown, now: number = Date.now()): { messages: number; items: number; kept: number } {
  const got = cleanChat(carried, now);
  if (!got) return { messages: 0, items: 0, kept: 0 };
  let messages = 0;
  let items = 0;
  // Oldest first, so the rows here are in the order they were said.
  for (const m of [...got.chat.messages].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0))) if (store.takePaymentsChat(m)) messages += 1;
  for (const i of got.chat.items) if (store.takeChatItem(i)) items += 1;
  return { messages, items, kept: got.kept };
}
