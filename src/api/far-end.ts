/**
 * Who holds the other end of a connection made on this computer, where somebody else could (docs/apart.md, O1).
 *
 * `tailscale serve` says who is calling in a header, and any program here can type that header. On a computer only one person has an
 * account on, that is nobody's business but theirs: their programs can read the token file anyway, so nothing is looked at, and no slow
 * or failed look can lock them out of their own computer. Where other accounts exist:
 *
 * - **Linux** lists every connection with its owner's id (`/proc/net/tcp`), readable without root. Serve runs as root or as Tailscale's
 *   own account, a person's program does not, so the header counts only where the far end is the system's. A closed connection is listed
 *   under 0, so only an open one with a file behind it counts. Whatever can't be told is no.
 * - **macOS** does not say who holds the other end (`netstat` gives a program started from Node an empty table, measured on 27.0, and
 *   `lsof` shows a person only their own programs), so the header is not believed at all. So too anywhere else. The token still opens.
 *
 * Serve is not the only way a program here is named: Tailscale calls this computer by its owner's login, so a program that dials the
 * computer's own tailnet address, or its own https name, comes with that name from Tailscale itself, whoever runs it. Where other
 * accounts exist, a caller that is the computer itself is therefore nobody (`sharedCaller`).
 *
 * Whether there are other accounts is counted at the start and once an hour. A computer that takes accounts from a directory is taken to
 * have others, since a directory may list none of its users. Where they can't be counted (a first count that fails, a system not known here),
 * the computer is taken to be shared, until a count works. Where a later count fails, the last one stands for an hour more.
 */
import { readFile, readdir, stat } from "node:fs/promises";
import { connect, type Socket } from "node:net";
import { networkInterfaces } from "node:os";
import { otherWindowsAccounts } from "../host/windows-accounts.ts";
import { execFileWithin } from "../run-within.ts";

export interface FarEndDeps {
  platform?: NodeJS.Platform;
  uid?: number;
  read?: (file: string) => Promise<string>;
  /** Resolves where the file is there; rejects as `stat` does. */
  there?: (file: string) => Promise<unknown>;
  /** What a folder holds; rejects as `readdir` does. */
  list?: (folder: string) => Promise<string[]>;
  /** Whether a service takes a connection on this socket; where that can't be told, yes. */
  answers?: (socket: string) => Promise<boolean>;
  /** A program's output, or a rejection where it fails. */
  run?: (file: string, args: string[], limitMs?: number) => Promise<string>;
  now?: () => number;
  /** This computer's own addresses. */
  addresses?: () => string[];
  /** Whether anybody else has an account here: the hourly count, unless a test stands one in. */
  others?: () => Promise<boolean>;
}

const addresses = (): string[] => Object.values(networkInterfaces()).flatMap((list) => (list ?? []).map((i) => i.address));
const read = (file: string): Promise<string> => readFile(file, "utf8");
/** A failure of a program that was let go and hasn't ended yet says when it does (`ended`). */
export const run = (file: string, args: string[], limitMs = 3_000, exec?: Parameters<typeof execFileWithin>[4]): Promise<string> =>
  new Promise((done, fail) => {
    const child = execFileWithin(file, args, { timeout: limitMs, maxBuffer: 4 << 20, windowsHide: true }, (error, stdout) => {
      if (!error) return done(stdout);
      const going = child.pid !== undefined && child.exitCode === null && child.signalCode === null;
      fail(Object.assign(error, { stdout }, going ? { ended: new Promise<void>((over) => child.once("exit", () => over())) } : {}));
    }, exec);
  });
export const answers = (socket: string): Promise<boolean> =>
  new Promise((done) => {
    const made = connect(socket);
    const say = (yes: boolean) => {
      made.destroy();
      done(yes);
    };
    made.setTimeout(3_000, () => say(true));
    made.on("connect", () => say(true));
    made.on("error", (error: NodeJS.ErrnoException) => say(error.code !== "ENOENT" && error.code !== "ECONNREFUSED"));
  });
const filled = (deps: FarEndDeps): Required<FarEndDeps> => ({ platform: process.platform, uid: process.getuid?.() ?? -1, read, there: (file) => stat(file), list: (folder) => readdir(folder), answers, run, now: Date.now, addresses, others: othersHaveAccounts, ...deps });

/* ------------------------------------------------------- other accounts */

/** How long a count is taken to stand, and how soon a count that has never yet worked is tried again. */
export const COUNT_STANDS_MS = 3_600_000;
export const COUNT_AGAIN_MS = 60_000;

/** The places a Mac looks accounts up in that are its own. Any other is a directory. */
const OWN_NODES: ReadonlySet<string> = new Set(["/Local/Default", "/BSD/local"]);

/** Whether this Mac takes accounts from a directory: by the search path in effect, which holds what was set by hand and what the network handed out. */
async function macFromDirectory(deps: Required<FarEndDeps>): Promise<boolean> {
  const said = await deps.run("/usr/bin/dscl", ["/Search", "-read", "/", "SearchPath"]);
  const nodes = /^SearchPath:([\s\S]*)$/.exec(said.trim())?.[1]?.split(/\s+/).filter(Boolean) ?? [];
  if (nodes.length === 0) throw new Error("no search path listed");
  // A directory's name may have spaces in it: every part of it is then none of the two.
  return nodes.some((node) => !OWN_NODES.has(node));
}

/** A Mac's other accounts a person can sign in to, the guest's included; one that takes accounts from a directory has others. */
async function otherMacAccounts(deps: Required<FarEndDeps>): Promise<number> {
  if (await macFromDirectory(deps)) return 1;
  const list = await deps.run("/usr/bin/dscl", [".", "-list", "/Users", "UniqueID"]);
  const ids = list.split("\n").map((line) => Number(line.trim().split(/\s+/)[1])).filter(Number.isInteger);
  if (ids.length === 0) throw new Error("no accounts listed");
  // People's accounts are numbered from 501; the system's own are below.
  const people = ids.filter((id) => id >= 501 && id !== deps.uid).length;
  // No key means no guest; `defaults` ends with 1 then. Any other failure leaves the guest unknown, and so the count.
  const guest = await deps.run("/usr/bin/defaults", ["read", "/Library/Preferences/com.apple.loginwindow", "GuestEnabled"]).catch((error: { code?: unknown }) => {
    if (error.code !== 1) throw error;
    return "0";
  });
  return people + (guest.trim() === "1" ? 1 : 0);
}

/** The sources of accounts that list all they hold. Any other is a directory, which may not: `sssd` and `winbind` don't, as they come. */
const LISTS_ALL: ReadonlySet<string> = new Set(["files", "compat", "systemd", "db", "mymachines", "altfiles", "extrausers"]);

/** The directories for accounts that /etc/nsswitch.conf names. */
const directories = (nsswitch: string): string[] =>
  nsswitch.split("\n").flatMap((line) => {
    const sources = /^\s*passwd\s*:(.*)$/.exec(line.replace(/#.*/, "").replace(/\[[^\]]*\]/g, " "))?.[1];
    return sources?.split(/\s+/).filter((source) => source !== "" && !LISTS_ALL.has(source)) ?? [];
  });

const absent = (error: unknown): boolean => (error as NodeJS.ErrnoException)?.code === "ENOENT";

/** Where programs ask sssd for names; open to every account while it serves them. */
const SSSD_NAMES = "/var/lib/sss/pipes/nss";

/**
 * Whether sssd has settings: Ubuntu's desktop carries it, and names it, with none. Where that can't be seen, it has, but for one case: the settings file
 * is plainly absent and only the folder of further ones can't be listed (a system may keep it from ordinary accounts; sssd with no settings does not start), and
 * then it is whether sssd answers.
 */
async function sssdHasSettings(deps: Required<FarEndDeps>): Promise<boolean> {
  try {
    await deps.there("/etc/sssd/sssd.conf");
    return true;
  } catch (error) {
    if (!absent(error)) return true;
  }
  try {
    return (await deps.list("/etc/sssd/conf.d")).length > 0;
  } catch (error) {
    return !absent(error) && (await deps.answers(SSSD_NAMES));
  }
}

/** Whether this computer takes accounts from a directory. */
async function fromDirectory(deps: Required<FarEndDeps>): Promise<boolean> {
  // A system without the file has no directory; one that can't be read might.
  const named = directories(
    await deps.read("/etc/nsswitch.conf").catch((error: unknown) => {
      if (!absent(error)) throw error;
      return "";
    }),
  );
  if (named.some((source) => source !== "sss")) return true;
  return named.length > 0 && (await sssdHasSettings(deps));
}

/**
 * A Linux account a person signs in to: numbered from 1000 (a directory's far above the rest), with a shell. The system's own, `nobody`
 * and those nobody signs in to are not.
 */
async function otherLinuxAccounts(deps: Required<FarEndDeps>): Promise<number> {
  if (await fromDirectory(deps)) return 1;
  const list = await deps.run("getent", ["passwd"]).catch(() => deps.read("/etc/passwd"));
  const people = list.split("\n").map((line) => line.split(":")).filter((cells) => cells.length >= 7);
  if (people.length === 0) throw new Error("no accounts listed");
  return people.filter(([, , id, , , , shell]) => Number(id) >= 1000 && Number(id) !== 65534 && Number(id) !== deps.uid && !/(nologin|false)$/.test(shell!.trim())).length;
}

let uncounted: (line: string) => void = () => {};
/** Where the one line about accounts that can't be counted goes. */
export const sayUncountedTo = (to: (line: string) => void): void => void (uncounted = to);

/**
 * Whether anybody else has an account here. The first count is waited for; after that the last one answers while the next is being
 * made, so that a machine that is slow holds nobody up.
 *
 * A count that fails is made again within a minute. The last one that worked stands for an hour from the first failure, so that a machine
 * short of memory for a moment doesn't ask for the key though nobody was added; after that, and where none has worked yet, yes. Counts are made only when asked,
 * so after an idle stretch the one kept may be more than two hours old.
 */
export function accountCounter(deps: Omit<FarEndDeps, "others"> = {}): () => Promise<boolean> {
  let last: boolean | null = null;
  let at = -Infinity;
  /** When the counts since the last good one began to fail. */
  let failing: number | null = null;
  let counting: Promise<void> | null = null;
  let said = false;
  return async () => {
    const full = filled({ ...deps, others: async () => false });
    if (failing !== null && full.now() - failing >= COUNT_STANDS_MS) last = null;
    if (!counting && full.now() - at >= (last === null || failing !== null ? COUNT_AGAIN_MS : COUNT_STANDS_MS)) {
      const count = full.platform === "linux" ? otherLinuxAccounts : full.platform === "darwin" ? otherMacAccounts : full.platform === "win32" ? (from: typeof full) => otherWindowsAccounts(from.run) : null;
      counting = (count ? count(full) : Promise.reject(new Error("no way to count here")))
        .then(
          (others) => {
            last = others > 0;
            failing = null;
          },
          () => {
            failing ??= full.now();
            if (said) return;
            said = true;
            uncounted("the other accounts on this computer couldn't be counted. The last count that worked stands for an hour; with none the computer is taken to be shared, where a login header from Tailscale counts only if the sender is known to be Tailscale. The key still opens");
          },
        )
        .finally(() => {
          at = full.now();
          counting = null;
        });
    }
    if (last === null && counting) await counting;
    return last ?? true;
  };
}

export const othersHaveAccounts = accountCounter();

/* ---------------------------------------------------------------- Linux */

/** An address as /proc writes it, on a little-endian machine. */
const loopback = (hex: string): boolean =>
  hex.length === 8 ? hex.endsWith("7F") : hex === "00000000000000000000000001000000" || (hex.startsWith("0000000000000000FFFF0000") && hex.endsWith("7F"));
const ESTABLISHED = "01";

/** The account whose open connection this is, by its number; null where that can't be told. */
async function linuxOwner(ours: number, theirs: number, deps: Required<FarEndDeps>): Promise<number | null> {
  const at = (cell: string | undefined, port: number): boolean => {
    const [address, hex] = (cell ?? "").split(":");
    return !!address && !!hex && loopback(address) && parseInt(hex, 16) === port;
  };
  const owners: number[] = [];
  for (const file of ["/proc/net/tcp", "/proc/net/tcp6"]) {
    const table = await deps.read(file).catch(() => "");
    for (const line of table.split("\n")) {
      // sl, local, remote, state, queues, timer, retransmits, uid, timeout, inode
      const cells = line.trim().split(/\s+/);
      if (at(cells[1], theirs) && at(cells[2], ours) && cells[3] === ESTABLISHED && cells[9] !== "0") owners.push(Number(cells[7]));
    }
  }
  return owners.length === 1 && Number.isInteger(owners[0]) ? owners[0]! : null;
}

async function linux(ours: number, theirs: number, deps: Required<FarEndDeps>): Promise<boolean> {
  const owner = await linuxOwner(ours, theirs, deps);
  if (owner === null || owner === deps.uid) return false;
  if (owner === 0) return true;
  const passwd = await deps.read("/etc/passwd").catch(() => "");
  return passwd.split("\n").some((line) => {
    const [name, , id] = line.split(":");
    return (name === "tailscale" || name === "tailscaled") && Number(id) === owner;
  });
}

/* ---------------------------------------------------------------- */

/** Whether any of `callers` is this computer itself while other accounts exist, so that the name Tailscale gives it may be anybody's here. */
export async function sharedCaller(callers: readonly string[], deps: FarEndDeps = {}): Promise<boolean> {
  const full = filled(deps);
  const bare = (address: string): string => address.trim().toLowerCase().replace(/^::ffff:/, "").replace(/%.*$/, "");
  const own = new Set(full.addresses().map(bare));
  return callers.some((caller) => own.has(bare(caller))) && (await full.others());
}

const looked = new WeakMap<Socket, Promise<boolean>>();

/**
 * Whether a login header on this connection may be believed: always on a computer that is one person's, and elsewhere only where the
 * program at the far end is the system's own (looked at once for each connection).
 */
export async function heldByTheSystem(socket: Socket, deps: FarEndDeps = {}): Promise<boolean> {
  const full = filled(deps);
  if (!(await full.others())) return true;
  const { localPort: ours, remotePort: theirs } = socket;
  if (full.platform !== "linux" || !ours || !theirs) return false;
  let answer = looked.get(socket);
  if (!answer) looked.set(socket, (answer = linux(ours, theirs, full).catch(() => false)));
  return answer;
}

/* ------------------------------------------------- a browser of this account's */

/** `no`: another account's, or nobody's. `silent`: the system didn't say. Neither is a yes. */
export type Held = "yes" | "no" | "silent";

/** How long a Mac's `lsof` is waited for. It takes 15 to 28 ms, and at times stands still for seconds (measured 26 December 2026, macOS 27.0.1). */
const LSOF_MS = 3_000;
/** More looks than this waiting behind one that stands still are not begun. */
const LSOF_WAITING = 3;
let lsofs: Promise<unknown> = Promise.resolve();
let waiting = 0;
/** One that was let go and hasn't really ended: a Mac can hold them up for minutes, and each new one would stand still beside it. */
let still = false;

/** One look at a time, so that a Mac that stands still collects no crowd of them. */
async function oneByOne<T>(look: () => Promise<T>): Promise<T | null> {
  if (still || waiting >= LSOF_WAITING) return null;
  waiting += 1;
  const mine = lsofs.then(() => (still ? null : look()));
  lsofs = mine.catch(() => undefined);
  try {
    return await mine;
  } finally {
    waiting -= 1;
  }
}

/** `lsof` shows a person only their own programs, so a line that is the browser's end proves it theirs. This program's own end is listed too, the other way round. */
async function macHeld(ours: number, theirs: number, deps: Required<FarEndDeps>): Promise<Held> {
  const args = ["-w", "-nP", "-a", "-u", String(deps.uid), `-iTCP@127.0.0.1:${theirs}`, "-Fpn"];
  const said = await oneByOne(() =>
    deps.run("/usr/sbin/lsof", args, LSOF_MS).catch((error: { code?: unknown; stdout?: unknown; ended?: Promise<void> }) => {
      if (error.ended) {
        still = true;
        void error.ended.then(() => (still = false));
      }
      // It ends with 1 where it found nothing.
      if (error.code === 1) return String(error.stdout ?? "");
      throw error;
    }),
  );
  if (said === null) return "silent";
  return said.split("\n").includes(`n127.0.0.1:${theirs}->127.0.0.1:${ours}`) ? "yes" : "no";
}

/**
 * Whether the browser at the other end runs under this account (press.ts): always on a computer that is one person's, and elsewhere only where the system
 * says that this very connection is. Asked afresh each time, since what a press sets off is asked about once more after the person's yes.
 */
export async function heldByThisAccount(socket: { localPort?: number | undefined; remotePort?: number | undefined } | null | undefined, deps: FarEndDeps = {}): Promise<Held> {
  const full = filled(deps);
  if (!(await full.others())) return "yes";
  const { localPort: ours, remotePort: theirs } = socket ?? {};
  if (!ours || !theirs) return "no";
  try {
    if (full.platform === "linux") return (await linuxOwner(ours, theirs, full)) === full.uid ? "yes" : "no";
    return full.platform === "darwin" ? await macHeld(ours, theirs, full) : "no";
  } catch {
    return "silent";
  }
}
