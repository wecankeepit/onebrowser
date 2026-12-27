export const BROWSER_MB: number;
export const BUTTONS: Record<"done" | "signin" | "byword" | "open" | "remove", string>;
export function rowView(row: { domain: string; state: string; saw?: string; since?: string; judges?: boolean }): { name: string; text: string; actions: (keyof typeof BUTTONS)[] };
export function formNotes(places: { others: boolean; memory_short: boolean }): string[];
export function addedSays(added: { window?: boolean; look?: "failed"; why?: string }): string;
export function removeQuestion(domain: string, data: string): string;
export function refusal(answer: { status: number; body: { message?: string } | null }): string;
