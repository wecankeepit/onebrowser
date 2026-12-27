import type { AskOutcome, AskStatus } from "../ask/index.ts";
export function whoWords(status: AskStatus): string;
export function byWords(outcome: Extract<AskOutcome, { ok: true }>): string;
export function failWords(status: number, body: unknown): string;
export function safeHref(url: string): string | null;
