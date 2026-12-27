/**
 * Card CF1 (24 December 2026): a config's shape, and two machines' shapes compared.
 *
 * The switch that made linuxbox answer less than the mini was `true` in one config and `false` in the other, and nobody had ever compared the two as a
 * whole. A config holds addresses, paths and the names of secrets, so the files themselves are never put side by side: each machine prints its own shape
 * (one line a setting; switches, numbers and a few fixed words, any other text as `<text>`), and the shapes are compared.
 *
 * What a shape can't say: whether two hidden texts are the same. Those are counted by `compareShapes` and named, never guessed.
 */

/** The shape's own format. Two shapes of different formats, or read by different code (its defaults are filled in), aren't comparable. */
export const SHAPE_FORMAT = 2;

/** A list's name (an identity, a site, a mode) or a node's, never an address. */
const PLAIN = /^[a-z][a-z0-9_-]{0,23}$/;
/** A route's name: `search`, `tapesearch/episode`. */
const ROUTE = /^[a-z][a-z0-9_]{0,23}(\/[a-z][a-z0-9_]{0,23})?$/;
/** Settings whose text is a fixed word or a product's own label, printed when it looks like one. */
const WORDS = /^(class|every|idle_after|kind|read|sleep|window|on_challenge|recipe|profile|margin|fallback_every|timezone|hour|read_at|model|default_model|model_label|effort|mode|node|role|provider|quiet|archive_not_before)$/;
const WORD = /^[A-Za-z0-9 _:/.-]{1,40}$/;
/** Settings never printed as text, whatever they hold. */
const WITHHELD = /secret|token|key|password|email|url|address|topic|account$/i;
/** An item's or a key's name as part of a path. */
const NAME = /^[A-Za-z0-9 ._/:'&-]{1,80}$/;

const printable = (name: unknown): name is string => typeof name === "string" && NAME.test(name) && !name.includes("://");

/** One line a setting, sorted: `path = value`. Reads any parsed config; `raw`, the file's own text as parsed, is left out. */
export function shapeLines(config: object): string[] {
  const out: string[] = [];
  const walk = (value: unknown, path: string, last: string): void => {
    if (typeof value === "boolean" || typeof value === "number") out.push(`${path} = ${value}`);
    else if (value === null || value === undefined) out.push(`${path} = none`);
    else if (WITHHELD.test(last)) out.push(`${path} = ${typeof value === "object" ? `<${value instanceof Map ? value.size : Object.keys(value).length} entries>` : "<withheld>"}`);
    else if (typeof value === "string") {
      const plainWord = (WORDS.test(last) && WORD.test(value) && !value.includes("://")) || (path.startsWith("holds.prefer.") && PLAIN.test(value));
      out.push(`${path} = ${value === "" ? "<empty>" : plainWord ? value : "<text>"}`);
    } else if (value instanceof Map) walk(Object.fromEntries(value), path, last);
    else if (Array.isArray(value)) {
      const names = value.map((item: unknown) => (item !== null && typeof item === "object" ? ((item as Record<string, unknown>)["id"] ?? (item as Record<string, unknown>)["name"] ?? (item as Record<string, unknown>)["label"]) : undefined));
      if (value.length > 0 && names.every(printable) && new Set(names).size === names.length) {
        value.forEach((item, i) => walk(item, `${path}[${names[i]}]`, ""));
        // The order is a setting too: a front page's sources are shown in it.
        out.push(`${path} order = ${names.join(", ")}`);
      } else {
        const plain = value.length > 0 && value.every((item) => typeof item === "string" && (last === "routes" ? ROUTE : PLAIN).test(item));
        out.push(`${path} = [${value.length}]${plain ? ` ${[...value].sort().join(" ")}` : ""}`);
      }
    } else if (typeof value === "object") {
      const keys = Object.keys(value);
      if (keys.length === 0) out.push(`${path} = {}`);
      let hidden = 0;
      for (const key of keys) {
        // A key that could be an address or an account isn't printed; it is counted, so that a difference still shows.
        if (printable(key)) walk((value as Record<string, unknown>)[key], path ? `${path}.${key}` : key, key);
        else hidden += 1;
      }
      if (hidden > 0) out.push(`${path} hidden names = ${hidden}`);
    }
  };
  const { raw: _raw, ...rest } = config as Record<string, unknown>;
  walk(rest, "", "");
  return out.sort();
}

export interface Shape {
  /** The machine's own name, from its `node` line. */
  node: string;
  /** The first line's format and code, or null for a shape without one. */
  format: number | null;
  code: string | null;
  values: Map<string, string>;
}

export function shapeHeader(code: string): string {
  return `# config-shape ${SHAPE_FORMAT} code ${code}`;
}

export function readShape(text: string): Shape {
  const values = new Map<string, string>();
  let format: number | null = null;
  let code: string | null = null;
  for (const line of text.split("\n")) {
    if (line.trim() === "") continue;
    const head = /^# config-shape (\d+) code (\S+)$/.exec(line);
    if (head) {
      format = Number(head[1]);
      code = head[2]!;
      continue;
    }
    const at = line.indexOf(" = ");
    if (at < 0) throw new Error("this isn't a config's shape: a line has no ` = `");
    values.set(line.slice(0, at), line.slice(at + 3));
  }
  return { node: values.get("node") ?? "unnamed", format, code, values };
}

/** `meant`: the machines are supposed to differ. `gap`: something is missing with the other machine off. `unknown`: seen, and not yet explained. */
export type KnownWord = "meant" | "gap" | "unknown";

export interface KnownDifference {
  /** A setting's path; `*` stands for any text. */
  path: string;
  word: KnownWord;
  why: string;
  /** The values it is known with, by the machine's name (`none here` for a setting that isn't there). With other values, it is a new difference. */
  values?: Record<string, string>;
}

export const ABSENT = "none here";

export interface Difference {
  path: string;
  /** Each machine's value, in the order the shapes were given. */
  values: [string, string];
  known: KnownDifference | null;
  /** Listed, but with other values than these. */
  changed: boolean;
}

export interface ShapeComparison {
  same: number;
  /** Settings with a text on both sides that the shape hides: they may differ. */
  unseen: string[];
  differences: Difference[];
  /** Entries of the list that no difference matches any more. */
  over: KnownDifference[];
  /** Why the two can't be fully compared: another format or other code. */
  warnings: string[];
}

const HIDDEN = /^<(text|withheld)>$/;

const matcher = (path: string): RegExp => new RegExp(`^${path.split("*").map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`);

/** `none` is a setting that isn't there; and an order counts only for the names both machines have (the others are differences of their own). */
function alike(path: string, values: readonly [string, string]): boolean {
  const [x, y] = values;
  if ([x, y].every((v) => v === ABSENT || v === "none")) return true;
  if (!path.endsWith(" order") || x === ABSENT || y === ABSENT) return false;
  const [left, right] = [x.split(", "), y.split(", ")];
  return left.filter((name) => right.includes(name)).join() === right.filter((name) => left.includes(name)).join();
}

export function compareShapes(a: Shape, b: Shape, known: readonly KnownDifference[]): ShapeComparison {
  const list = known.map((entry) => ({ entry, test: matcher(entry.path), met: false }));
  const differences: Difference[] = [];
  const unseen: string[] = [];
  let same = 0;
  for (const path of [...new Set([...a.values.keys(), ...b.values.keys()])].sort()) {
    const values: [string, string] = [a.values.get(path) ?? ABSENT, b.values.get(path) ?? ABSENT];
    if (values[0] === values[1] || alike(path, values)) {
      same += 1;
      if (HIDDEN.test(values[0])) unseen.push(path);
      continue;
    }
    // An entry with values decides over one without, so that a wide entry (`bmoretgif*`) doesn't hide a switch that has a line of its own.
    const every = list.filter((item) => item.test.test(path));
    for (const item of every) item.met = true;
    const naming = every.some((item) => item.entry.values) ? every.filter((item) => item.entry.values) : every;
    const asKnown = (entry: KnownDifference): boolean => {
      const given = entry.values;
      return given === undefined || ((given[a.node] ?? values[0]) === values[0] && (given[b.node] ?? values[1]) === values[1]);
    };
    const hit = naming.find((item) => asKnown(item.entry)) ?? naming[0];
    differences.push({ path, values, known: hit?.entry ?? null, changed: hit !== undefined && !asKnown(hit.entry) });
  }
  const warnings: string[] = [];
  if ([a, b].some((shape) => shape.format !== SHAPE_FORMAT)) warnings.push(`the shapes were not both printed by this format (${SHAPE_FORMAT}): some differences may be the script's`);
  if (a.code !== b.code || a.code === null || a.code === "unknown") warnings.push("the shapes were not read by the same code: a default that changed shows as a difference");
  return { same, unseen, differences, over: list.filter((item) => !item.met).map((item) => item.entry), warnings };
}

/** The settings one block or one item adds, as one line: `bmoretgif (41 settings)` where the other machine has nothing under that name. */
function gathered(differences: readonly Difference[], a: Shape, b: Shape): { label: string; values: [string, string] }[] {
  const rows = new Map<string, { label: string; values: [string, string]; count: number }>();
  for (const { path, values } of differences) {
    const other = values[0] === ABSENT ? a : values[1] === ABSENT ? b : null;
    let top = path;
    if (other) {
      // The shortest beginning of the path that the machine without it has nothing under.
      for (const cut of path.matchAll(/(?=\.|\[)|\]/g)) {
        const begin = path.slice(0, cut.index + cut[0].length);
        if (begin === "" || begin === path) continue;
        if (![...other.values.keys()].some((key) => key === begin || key.startsWith(`${begin}.`) || key.startsWith(`${begin}[`) || key.startsWith(`${begin} `))) {
          top = begin;
          break;
        }
      }
    }
    const row = rows.get(top);
    if (row) row.count += 1;
    else rows.set(top, { label: top, values, count: 1 });
  }
  return [...rows.values()].map(({ label, values, count }) => (count === 1 && differences.some((d) => d.path === label) ? { label, values } : { label: `${label} (${count} settings)`, values: values.map((v) => (v === ABSENT ? ABSENT : "there")) as [string, string] }));
}

/** The comparison in words, and whether anything in it is new. */
export function comparisonReport(a: Shape, b: Shape, result: ShapeComparison): { lines: string[]; news: boolean } {
  const lines: string[] = [];
  const fresh = result.differences.filter((d) => d.known === null || d.changed);
  const row = ({ label, values }: { label: string; values: [string, string] }): string => `  ${label}: ${a.node} ${values[0]} | ${b.node} ${values[1]}`;
  lines.push(`${a.node} and ${b.node}: ${result.same} settings the same, ${result.differences.length} differ, ${fresh.length} of them new.`);
  for (const warning of result.warnings) lines.push(`Note: ${warning}.`);
  if (fresh.length > 0) {
    lines.push("", "New, in no list:");
    const unlisted = fresh.filter((d) => !d.changed);
    lines.push(...gathered(unlisted, a, b).map(row));
    for (const d of fresh.filter((item) => item.changed)) lines.push(`${row({ label: d.path, values: d.values })} (listed as "${d.known!.word}" with other values)`);
  }
  for (const [word, title] of [["gap", "Gaps we know:"], ["unknown", "Seen and not explained:"], ["meant", "Meant:"]] as const) {
    const by = new Map<KnownDifference, Difference[]>();
    for (const d of result.differences) if (d.known?.word === word && !d.changed) by.set(d.known, [...(by.get(d.known) ?? []), d]);
    if (by.size === 0) continue;
    lines.push("", title);
    for (const [entry, found] of by) lines.push(`  ${entry.path}${found.length > 1 ? ` (${found.length})` : `: ${a.node} ${found[0]!.values[0]} | ${b.node} ${found[0]!.values[1]}`}: ${entry.why}`);
  }
  if (result.over.length > 0) {
    lines.push("", "In the list, and no longer different (take them out):");
    for (const entry of result.over) lines.push(`  ${entry.path} (${entry.word})`);
  }
  if (result.unseen.length > 0) lines.push("", `${result.unseen.length} settings hold a text on both machines that a shape hides; whether it is the same can't be seen here (--unseen names them).`);
  return { lines, news: fresh.length > 0 };
}
