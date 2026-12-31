import type { AccountsView } from "../seats/chrome-accounts.ts";
export interface Cell { site: string; name: string; words: string; tone: "good" | "bad" | "dim"; at: string; mine?: { n: number; site: string } }
export function shows(body: unknown): boolean;
export function table(body: AccountsView, now?: Date): { sites: string[]; rows: { name: string; note: string; cells: Cell[] }[] };
