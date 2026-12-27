export function signInFromHash(win: {
  location: { hash: string; pathname: string; search: string };
  history: { replaceState(data: unknown, unused: string, url: string): void };
  localStorage: { setItem(key: string, value: string): void };
  fetch: (url: string, init: { method: string; cache: string; headers: Record<string, string>; body: string }) => Promise<{ ok: boolean; json(): Promise<unknown> }>;
}): Promise<boolean>;
export function canAsk(win: { location: { hostname: string }; localStorage: Pick<Storage, "getItem">; onebrowserSigningIn?: boolean; onebrowserLeaving?: boolean }): boolean;
export function tradeCode(
  win: Parameters<typeof signInFromHash>[0] &
    Parameters<typeof canAsk>[0] & { location: { reload(): void }; Event: typeof Event; dispatchEvent(event: Event): unknown },
): Promise<void>;
