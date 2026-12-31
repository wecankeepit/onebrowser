import type { DaemonSecretRef } from "./secrets-presence.ts";

/**
 * The secrets the daemon itself refers to, outside any profile: the front
 * page's model key (M30), bitsin's url and secret (M38), bmoreTGIF's Places key
 * (M40; its Google token is gog's, never in .env). Its models have none: they are
 * asked on the person's plans.
 */
export function daemonSecretRefs(config: {
  front_page: { api_key?: string | undefined } | null;
  bitsin?: { url: string; secret: string } | null;
  /** Card NT1: the address of notices to the phone, when it is a reference (`env:NOTIFY_URL`) rather than written in the config. */
  daemon?: { notify?: { url: string } } | undefined;
  bmoretgif?: { places_key: string } | null;
}): DaemonSecretRef[] {
  return [
    ...(config.bmoretgif ? [{ owner: "bmoretgif", ref: config.bmoretgif.places_key }] : []),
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
