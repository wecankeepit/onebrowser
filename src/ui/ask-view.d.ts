import type { AskOutcome, AskStatus } from "../ask/index.ts";
export function whoWords(status: AskStatus): string;
export function chromeWords(status: Pick<AskStatus, "ready" | "in_chrome">): { offer: string; buttons: { site: string; text: string }[]; rows: { site: string; text: string; open: { url: string; text: string } | null; stop: string }[] } | null;
export function plainWords(answer: string): string;
export function byWords(outcome: Extract<AskOutcome, { ok: true }>): string;
export function failWords(status: number, body: unknown): string;
export function safeHref(url: string): string | null;
export function pressWords(press: { program: string; kind: "install" | "sign_in"; name: string }, setUp?: { program: string; kind: string; state: "running" | "done" | "failed" } | null): { button: string; busy: boolean; say: string };
