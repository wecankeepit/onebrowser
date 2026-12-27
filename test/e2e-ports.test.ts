/**
 * No two end-to-end files may ask for the same port, and none may ask for one a
 * real profile can hold.
 *
 * Vitest runs files in parallel, and each of these launches a real Chrome and
 * connects to `127.0.0.1:<port>`. Two files on one port do not fail cleanly:
 * they connect to **whichever Chrome got there first**, and then one file's
 * teardown closes the other file's browser. What that looks like from inside
 * the victim is `Target page, context or browser has been closed` at whatever
 * line it happened to be on — and it passes when that file is run alone, which
 * is how it survives.
 *
 * Found on 15 September 2026 by writing a new e2e on port 7743 without
 * checking, and discovering while chasing it that **7746 and 7748 were already
 * shared** between existing pairs. Three collisions, none of them visible as a
 * collision.
 *
 * The victim was a live profile on 2 November 2026. The tests then sat above the
 * profiles in one band, with the floor read from the example config; the live
 * config had since given jewishtimes 7738 and bizjournals 7737, and a scratch
 * run's keepalive and via files connected to those two Chromes, drove them to
 * fixture pages, rang the owner three times and closed them. So the suite has
 * its own band now, E2E_PORT_MIN-E2E_PORT_MAX, apart from every profile's: the
 * config refuses a port there to any profile that is not a test's, a test
 * profile on a held port fails before it launches (supervisor.ts), and this file
 * reads the live config's ports too, where it is present.
 *
 * This is the cheap guard: a list nobody has to remember to read.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { E2E_PORT_MAX, E2E_PORT_MIN, inE2eBand } from "../src/paths.ts";

/** The owner's config, read for its ports alone when it is on this machine. */
const LIVE_CONFIG = join(homedir(), ".config", "onebrowser", "profiles.yaml");

/** Every `cdp_port:` a config gives, and nothing else of it. */
function configPorts(text: string): number[] {
  return [...text.matchAll(/^\s*-?\s*cdp_port:\s*(\d{4})\s*$/gm)].map((m) => Number(m[1]));
}

/**
 * Every port an e2e file names: `const CDP_PORT = 7905;` and its siblings,
 * `const DAEMON_PORT = 7955;`, and a literal `port:` or `cdp_port:` in a config
 * or registry it builds. A port computed from one (`CDP_PORT + 1`) is not read.
 */
const PORTS = [/const\s+(?:CDP|DAEMON)_PORT[A-Z_]*\s*=\s*(\d{4})\s*;/g, /\b(?:cdp_)?port:\s*(\d{4})\b/g];

function portsByFile(): Map<string, number[]> {
  const found = new Map<string, number[]>();
  for (const name of readdirSync("test")) {
    if (!name.endsWith(".e2e.test.ts") && !name.endsWith(".soak.ts")) continue;
    const source = readFileSync(`test/${name}`, "utf8");
    const ports = [...new Set(PORTS.flatMap((pattern) => [...source.matchAll(pattern)].map((m) => Number(m[1]))))];
    if (ports.length > 0) found.set(name, ports);
  }
  return found;
}

describe("the ports the end-to-end suite launches Chrome and daemons on", () => {
  it("has files to check, so this cannot pass by finding nothing", () => {
    expect(portsByFile().size).toBeGreaterThan(5);
  });

  it("gives every file its own, because a shared one fails as somebody else's bug", () => {
    const owners = new Map<number, string[]>();
    for (const [file, ports] of portsByFile()) {
      for (const port of ports) owners.set(port, [...(owners.get(port) ?? []), file]);
    }

    const shared = [...owners.entries()]
      .filter(([, files]) => files.length > 1)
      .map(([port, files]) => `${port}: ${files.join(", ")}`);

    expect(shared, "these files would connect to each other's Chrome").toEqual([]);
  });

  it(`keeps every one inside the e2e band ${E2E_PORT_MIN}-${E2E_PORT_MAX}`, () => {
    const outside = [...portsByFile()].flatMap(([file, ports]) => ports.filter((port) => !inE2eBand(port)).map((port) => `${file}: ${port}`));
    expect(outside, "move these into the e2e band").toEqual([]);
  });

  /**
   * And no profile in the band, the example's or the owner's. The schema
   * refuses one whose id is not a test's; this says it again for the live file,
   * which no other test reads, ports only.
   */
  it("finds no real profile in the band, in the example config or the live one", () => {
    const sources: [string, string][] = [["config/profiles.example.yaml", readFileSync("config/profiles.example.yaml", "utf8")]];
    if (existsSync(LIVE_CONFIG)) sources.push([LIVE_CONFIG, readFileSync(LIVE_CONFIG, "utf8")]);
    const example = configPorts(sources[0]![1]);
    expect(example.length, "no cdp_port in the example config; has its shape changed?").toBeGreaterThan(0);
    for (const [where, text] of sources) {
      expect(configPorts(text).filter(inE2eBand), `${where} gives a profile a port in the e2e band`).toEqual([]);
    }
  });

  /**
   * How much room is left, said out loud.
   *
   * The old band filled up on 15 September and the next file to want a port
   * found out by failing with a number nobody could act on.
   */
  it("has room for more files, and says how much", () => {
    const used = new Set([...portsByFile().values()].flat());
    const free: number[] = [];
    for (let port = E2E_PORT_MIN; port <= E2E_PORT_MAX; port += 1) if (!used.has(port)) free.push(port);
    // eslint-disable-next-line no-console
    console.log(`[ports] ${used.size} in use, ${free.length} free`);
    expect(free.length, "the e2e port band is full; widen it and say so in the commit").toBeGreaterThan(0);
  });
});
