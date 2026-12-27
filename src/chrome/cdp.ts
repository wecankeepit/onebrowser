/**
 * The daemon's own CDP connection to a profile.
 *
 * Chrome is spawned directly (see flags.ts) and Playwright is attached
 * afterwards over CDP, which is what plan section 3 asks for: the launch is
 * plain, the control surface is comfortable.
 */
import { chromium, type Browser } from "playwright-core";

export interface CdpVersion {
  Browser: string;
  webSocketDebuggerUrl: string;
}

export function cdpEndpoint(port: number): string {
  // Headed Chrome binds remote debugging to loopback only, which is why
  // consumers on other machines are proxied by the daemon rather than
  // connecting here directly.
  return `http://127.0.0.1:${port}`;
}

/** Poll `/json/version` until Chrome answers, which is when the port is usable. */
export async function waitForCdp(
  port: number,
  options: { timeoutMs?: number; intervalMs?: number; signal?: AbortSignal } = {},
): Promise<CdpVersion> {
  const timeoutMs = options.timeoutMs ?? 20_000;
  const intervalMs = options.intervalMs ?? 150;
  const deadline = Date.now() + timeoutMs;
  let lastError = "no attempt made";

  while (Date.now() < deadline) {
    if (options.signal?.aborted) throw new Error("cancelled while waiting for Chrome");
    try {
      const response = await fetch(`${cdpEndpoint(port)}/json/version`, {
        signal: AbortSignal.timeout(Math.min(2000, Math.max(200, deadline - Date.now()))),
      });
      if (response.ok) return (await response.json()) as CdpVersion;
      lastError = `/json/version returned ${response.status}`;
    } catch (error) {
      lastError = (error as Error).message;
    }
    await sleep(intervalMs);
  }
  throw new Error(
    `Chrome did not open its debugging port ${port} within ${timeoutMs}ms (${lastError})`,
  );
}

export function connectOverCdp(port: number): Promise<Browser> {
  return chromium.connectOverCDP(cdpEndpoint(port));
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
