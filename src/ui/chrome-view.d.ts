export type GuidePart = "elsewhere" | "get-chrome" | "other-browser" | "steps" | "ai" | "done";
export function partFor(at: { here: boolean; chromeHere: boolean; view: { connected: boolean; chrome: boolean | null }; answered: boolean }): GuidePart;
export function isChrome(nav: { userAgentData?: { brands?: { brand: string }[] } }): boolean;
export function keysFor(platform: string): string;
