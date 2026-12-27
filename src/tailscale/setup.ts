/**
 * Card TS1 (docs/tailscale.md): the computer's own Ask page, reachable from its owner's phone over their tailnet.
 *
 * It looks first and names one next step. Tailscale is started only with the command lines in {@link ARGS}: two that read, one that serves this
 * daemon's port to the tailnet, and two that end that. `funnel` is in none of them. Something already served on 443 is left as it is, and only what
 * this page itself set up can be ended from it: serving made by hand may be how its owner reaches the machine.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { delimiter, join } from "node:path";
import { sameAccount } from "../api/identity.ts";
import { execFileWithin } from "../run-within.ts";

export const PAGES = {
  download: "https://tailscale.com/download",
  machines: "https://login.tailscale.com/admin/machines",
  dns: "https://console.tailscale.com/admin/dns",
  rename: "https://tailscale.com/docs/concepts/machine-names#renaming-a-machine",
} as const;

export const ARGS = {
  status: ["status", "--json"],
  serving: ["serve", "status", "--json"],
  serve: (port: number) => ["serve", "--bg", "--https=443", `http://127.0.0.1:${port}`],
  /** Everything on 443 is ours. */
  stopAll: ["serve", "--https=443", "off"],
  /** Something else was added beside ours: only `/` goes. */
  stopOurs: ["serve", "--https=443", "--set-path=/", "off"],
} as const;

const OPERATOR_COMMAND = "sudo tailscale set --operator=$USER";

/** Where the program is: `ONEBROWSER_TAILSCALE` alone when that is set, else the places its installers use. */
export function findTailscale(env: NodeJS.ProcessEnv = process.env, exists: (path: string) => boolean = existsSync): string | null {
  const named = env["ONEBROWSER_TAILSCALE"];
  if (named) return exists(named) ? named : null;
  const folders = [...(env["PATH"] ?? "").split(delimiter).filter(Boolean), "/usr/local/bin", "/opt/homebrew/bin", "/usr/bin"];
  return [...folders.map((folder) => join(folder, "tailscale")), "/Applications/Tailscale.app/Contents/MacOS/Tailscale"].find((path) => exists(path)) ?? null;
}

export interface Ran {
  ok: boolean;
  stdout: string;
  stderr: string;
}
export type Run = (args: readonly string[]) => Promise<Ran>;

export function runner(binary: string, timeoutMs = 20_000): Run {
  return (args) =>
    new Promise((resolve) => {
      try {
        execFileWithin(binary, [...args], { timeout: timeoutMs, maxBuffer: 8_000_000 }, (error, stdout, stderr) => resolve({ ok: !error, stdout: String(stdout), stderr: String(stderr) }));
      } catch (error) {
        resolve({ ok: false, stdout: "", stderr: (error as Error).message });
      }
    });
}

export type Step = "install" | "start" | "sign-in" | "approve" | "connect" | "wait" | "tagged" | "taken" | "public" | "https" | "account" | "ready" | "on";

export interface Look {
  step: Step;
  /** Whether what is served on 443 includes this daemon. */
  ours: boolean;
  /** Whether this page set that up, on this port: only then is there a way back from here. */
  made?: boolean;
  /** The machine's full name on the tailnet: what goes into certificate lists. */
  host?: string;
  /** The tailnet login this machine is signed in as. */
  account?: string;
  /** The address for the phone, once on. */
  address?: string;
  /** What else is there (`taken`), the other account the settings name (`account`), or the other ports Funnel opens to this daemon (`public`). */
  detail?: string;
}

interface ServeConfig {
  TCP?: Record<string, { HTTPS?: boolean; TCPForward?: string } | undefined>;
  Web?: Record<string, { Handlers?: Record<string, { Proxy?: string; Path?: string; Text?: string } | undefined> } | undefined>;
  AllowFunnel?: Record<string, boolean | undefined>;
  Foreground?: Record<string, ServeConfig | undefined>;
}

/** What is on port 443: whether it is ours, whether anything else is there, and whether it is open to the internet. */
export function on443(config: ServeConfig, port: number): { ours: boolean; alone: boolean; other: string | null; funnel: boolean } {
  const all = [config, ...Object.values(config.Foreground ?? {}).filter((c): c is ServeConfig => !!c)];
  const funnel = all.some((c) => Object.entries(c.AllowFunnel ?? {}).some(([key, on]) => key.endsWith(":443") && on === true));
  const handlers = Object.entries(config.Web ?? {}).filter(([key]) => key.endsWith(":443")).flatMap(([, web]) => Object.entries(web?.Handlers ?? {}));
  const tcp = config.TCP?.["443"];
  const inForeground = all.slice(1).some((c) => c.TCP?.["443"] !== undefined || Object.keys(c.Web ?? {}).some((key) => key.endsWith(":443")));
  const root = handlers.find(([path]) => path === "/")?.[1];
  const ours = !inForeground && tcp?.HTTPS === true && [`http://127.0.0.1:${port}`, `http://localhost:${port}`].includes(root?.Proxy ?? "");
  const used = inForeground || tcp !== undefined || handlers.length > 0;
  const other = used && !ours ? (root?.Proxy ?? tcp?.TCPForward ?? (inForeground ? "a command running in a terminal" : "something else")) : null;
  return { ours, alone: ours && handlers.length === 1, other, funnel };
}

/**
 * The ports other than 443 that Funnel opens to the internet and that lead to this daemon. This page never makes such a thing and ends none: it says so.
 */
export function funnelledHere(config: ServeConfig, port: number): string[] {
  const all = [config, ...Object.values(config.Foreground ?? {}).filter((c): c is ServeConfig => !!c)];
  const here = new RegExp(`(^|//)(127\\.0\\.0\\.1|localhost|\\[::1\\]):${port}(/|$)`);
  const ports = new Set<string>();
  for (const [key, on] of all.flatMap((c) => Object.entries(c.AllowFunnel ?? {}))) {
    const funnel = key.slice(key.lastIndexOf(":") + 1);
    if (on !== true || funnel === "443") continue;
    const leads = all.some((c) => Object.values(c.Web?.[key]?.Handlers ?? {}).some((h) => here.test(h?.Proxy ?? "")) || here.test(c.TCP?.[funnel]?.TCPForward ?? ""));
    if (leads) ports.add(funnel);
  }
  return [...ports].sort();
}

/**
 * Which account on which tailnet, as a short digest: what is remembered beside "this page set it up", so that a look made while Tailscale is on
 * another account neither takes the serving for its own nor forgets it. The machine's own name is left out: it may be renamed.
 */
const identity = (account: string, host: string): string =>
  createHash("sha256").update(`${account.toLowerCase()} ${host.split(".").slice(1).join(".").toLowerCase()}`).digest("hex").slice(0, 12);

interface Status {
  BackendState?: string;
  Self?: { DNSName?: string; UserID?: number; Tags?: string[] };
  User?: Record<string, { LoginName?: string } | undefined>;
  CurrentTailnet?: { MagicDNSEnabled?: boolean } | null;
  CertDomains?: string[] | null;
}

const json = <T>(text: string): T | null => {
  try {
    return JSON.parse(text.trim() || "{}") as T;
  } catch {
    return null;
  }
};

export interface SetupDeps {
  port: () => number;
  /** `daemon.ui_identity.tailscale_user` as the running settings have it. */
  owner: () => string | undefined;
  writeOwner: (login: string) => Promise<void>;
  /** The store's newest event of a type: where it is remembered that this page set the serving up (never pruned). */
  newest: (type: string) => { at: string; msg: string } | null;
  record: (event: { level: "info"; type: string; msg: string }) => void;
  find?: () => string | null;
  run?: (binary: string) => Run;
}

export type Switched =
  | { ok: true; look: Look }
  /** `changed`: what was confirmed is no longer what is there; `not_made_here`: the serving wasn't set up from this page. Nothing was done. */
  | { ok: false; error: "changed" | "busy" | "not_made_here"; look?: Look }
  | { ok: false; error: "not_allowed_yet"; page: string; look: Look }
  | { ok: false; error: "needs_operator"; command: string; look: Look }
  | { ok: false; error: "failed"; look: Look };

export class TailscaleSetup {
  readonly #deps: SetupDeps;
  #busy = false;

  constructor(deps: SetupDeps) {
    this.#deps = deps;
  }

  /** This page set the serving up on this port, as this account where that can be told, and hasn't ended it, nor seen it gone, since. */
  #madeHere(as: string | undefined): boolean {
    const on = this.#deps.newest("tailscale.on");
    const off = this.#deps.newest("tailscale.off");
    if (!on || !on.msg.endsWith(`(port ${this.#deps.port()})`) || (off && off.at >= on.at)) return false;
    const by = /\(as ([0-9a-f]{12})\)/.exec(on.msg)?.[1];
    return by === undefined || as === undefined || by === as;
  }

  #run(): Run | null {
    const binary = (this.#deps.find ?? findTailscale)();
    return binary ? (this.#deps.run ?? runner)(binary) : null;
  }

  async look(): Promise<Look> {
    const run = this.#run();
    if (!run) return { step: "install", ours: false };
    const answered = await run(ARGS.status);
    const status = answered.ok ? json<Status>(answered.stdout) : null;
    if (!status?.BackendState) return { step: "start", ours: false };
    const state = status.BackendState;
    if (state === "NeedsLogin" || state === "NoState") return { step: "sign-in", ours: false };
    if (state === "NeedsMachineAuth") return { step: "approve", ours: false };
    if (state === "Stopped") return { step: "connect", ours: false };
    if (state !== "Running") return { step: "wait", ours: false };
    const host = (status.Self?.DNSName ?? "").replace(/\.$/, "");
    const account = status.User?.[String(status.Self?.UserID)]?.LoginName;
    if ((status.Self?.Tags?.length ?? 0) > 0 || !account || account === "tagged-devices") return { step: "tagged", ours: false, ...(host ? { host } : {}) };

    const serving = await run(ARGS.serving);
    const config = serving.ok ? json<ServeConfig>(serving.stdout) : null;
    if (!config) return { step: "start", ours: false };
    const there = on443(config, this.#deps.port());
    let made = this.#madeHere(identity(account, host));
    // Ended some other way: forgotten, so that what somebody sets up by hand later isn't taken for this page's.
    if (made && !there.ours) {
      this.#deps.record({ level: "info", type: "tailscale.off", msg: "the serving this computer's page had set up was found ended" });
      made = false;
    }
    const known = { ours: there.ours, made, ...(host ? { host } : {}), account };
    if (there.funnel) return { step: "public", ...known };
    const funnelled = funnelledHere(config, this.#deps.port());
    if (funnelled.length > 0) return { step: "public", ...known, detail: funnelled.join(", ") };
    if (there.other !== null) return { step: "taken", ...known, detail: there.other };
    if (!host || status.CurrentTailnet?.MagicDNSEnabled !== true || !(status.CertDomains?.length ?? 0)) return { step: "https", ...known };
    const owner = this.#deps.owner();
    if (owner && !sameAccount(owner, account)) return { step: "account", ...known, detail: owner };
    const address = `https://${host}/ui/`;
    if (there.ours && owner) return { step: "on", ...known, address };
    return { step: "ready", ...known, ...(there.ours ? { address } : {}) };
  }

  /** The press. `confirmed` is the name and the account the person was shown; anything else now and nothing is done. */
  async switchOn(confirmed: { host: string; account: string }): Promise<Switched> {
    if (this.#busy) return { ok: false, error: "busy" };
    this.#busy = true;
    try {
      const before = await this.look();
      const run = this.#run();
      if (!run || before.step !== "ready" || before.host !== confirmed.host || before.account !== confirmed.account) return { ok: false, error: "changed", look: before };
      if (!before.ours) {
        const served = await run(ARGS.serve(this.#deps.port()));
        if (!served.ok) {
          const said = `${served.stdout}\n${served.stderr}`;
          const page = /https:\/\/login\.tailscale\.com\/[^\s"'<>]+/.exec(said)?.[0];
          if (page) return { ok: false, error: "not_allowed_yet", page, look: before };
          if (/access denied|--operator/i.test(said)) return { ok: false, error: "needs_operator", command: OPERATOR_COMMAND, look: before };
          return { ok: false, error: "failed", look: before };
        }
        // Remembered as soon as it is served, so that there is a way back even if what follows fails.
        this.#deps.record({ level: "info", type: "tailscale.on", msg: `the dashboard was made reachable over Tailscale from this computer's page (as ${identity(before.account!, before.host!)}) (port ${this.#deps.port()})` });
      }
      // Only once it is served, so that a refusal leaves the settings as they were.
      await this.#deps.writeOwner(before.account!);
      const after = await this.look();
      if (after.step !== "on") return { ok: false, error: "failed", look: after };
      this.#deps.record({ level: "info", type: "tailscale.account", msg: "the owner's Tailscale account was written into the settings from this computer's page" });
      return { ok: true, look: after };
    } finally {
      this.#busy = false;
    }
  }

  /** The way back. Ends only what this page set up. */
  async switchOff(): Promise<Switched> {
    if (this.#busy) return { ok: false, error: "busy" };
    this.#busy = true;
    try {
      const run = this.#run();
      const serving = run ? await run(ARGS.serving) : null;
      const config = serving?.ok ? json<ServeConfig>(serving.stdout) : null;
      const there = config ? on443(config, this.#deps.port()) : null;
      if (!run || !there?.ours) return { ok: false, error: "changed", look: await this.look() };
      const before = await this.look();
      // Where the account can't be told (Tailscale not running as a person), what this page set up can still be ended.
      if (!(before.made ?? this.#madeHere(undefined))) return { ok: false, error: "not_made_here", look: before };
      const stopped = await run(there.alone ? ARGS.stopAll : ARGS.stopOurs);
      const look = await this.look();
      if (!stopped.ok || look.ours) {
        const said = `${stopped.stdout}\n${stopped.stderr}`;
        if (/access denied|--operator/i.test(said)) return { ok: false, error: "needs_operator", command: OPERATOR_COMMAND, look };
        return { ok: false, error: "failed", look };
      }
      // `look` above has already recorded that it is gone; this says who ended it.
      this.#deps.record({ level: "info", type: "tailscale.off", msg: "serving over Tailscale was ended from this computer's page" });
      return { ok: true, look };
    } finally {
      this.#busy = false;
    }
  }
}
