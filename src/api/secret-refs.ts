import type { DaemonSecretRef } from "./secrets-presence.ts";

/**
 * The secrets the daemon itself refers to, outside any profile: the front
 * page's model key (M30), bitsin's url and secret (M38), bmoreTGIF's Places key
 * (M40; its Google token is gog's, never in .env) and its routed models' keys
 * (plan cd0de70).
 */
export function daemonSecretRefs(config: {
  front_page: { api_key?: string | undefined } | null;
  bitsin?: { url: string; secret: string } | null;
  /** Card NT1: the address of notices to the phone, when it is a reference (`env:NOTIFY_URL`) rather than written in the config. */
  daemon?: { notify?: { url: string } } | undefined;
  bmoretgif?: { places_key: string; models?: Record<string, { key?: string | undefined; fallback?: { key?: string | undefined } | undefined } | object | undefined> } | null;
}): DaemonSecretRef[] {
  // A routed stage's keys (plan cd0de70), each named once: the Nous Portal's, say, for ask and check alike. The image
  // model (plan 8413cf9) names none: it is on the front page's key.
  type Keyed = { key?: string; fallback?: { key?: string } } | undefined;
  const modelKeys = [
    ...new Set(
      Object.values(config.bmoretgif?.models ?? {})
        .flatMap((stage) => [(stage as Keyed)?.key, (stage as Keyed)?.fallback?.key])
        .filter((ref): ref is string => typeof ref === "string"),
    ),
  ];
  return [
    ...(config.bmoretgif ? [{ owner: "bmoretgif", ref: config.bmoretgif.places_key }] : []),
    ...modelKeys.map((ref) => ({ owner: "bmoretgif", ref })),
    ...(config.front_page?.api_key !== undefined ? [{ owner: "front_page", ref: config.front_page.api_key }] : []),
    ...(typeof config.daemon?.notify?.url === "string" && config.daemon.notify.url.startsWith("env:") ? [{ owner: "daemon.notify", ref: config.daemon.notify.url }] : []),
    ...(config.bitsin
      ? [
          { owner: "bitsin", ref: config.bitsin.url },
          { owner: "bitsin", ref: config.bitsin.secret },
        ]
      : []),
  ];
}
