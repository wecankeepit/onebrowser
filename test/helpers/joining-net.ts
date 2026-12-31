/** Computers of one person that can join each other: the real `Joining` and the real `TurnShares`, a made-up Tailscale, a made-up clock, and wires that can be cut. */
import { TurnShares, type Kept } from "../../src/computers/turns.ts";
import { Joining, type JoiningDeps } from "../../src/joining/joining.ts";
import { makePair, type MadePair } from "../../src/node-keys/pair.ts";
import type { Device } from "../../src/tailscale/devices.ts";

export const PROGRAM = "codex";
type Body = Record<string, unknown>;

export class Net {
  ms = 1_000_000;
  readonly all = new Map<string, Computer>();
  /** Every request, as `from>to path`. */
  readonly sent: string[] = [];
  /** Changes or drops what is on its way there; null: it never arrives. Or what comes back. */
  there: (from: string, to: string, path: string, body: Body | null) => Body | null | undefined = (_from, _to, _path, body) => body;
  backAgain: (from: string, to: string, path: string, answer: Body | null) => Body | null = (_from, _to, _path, answer) => answer;

  /** How many turns of the loop a request, and its answer, are on their way: so that others come in between. */
  lag: () => number = () => 0;
  async onItsWay(): Promise<void> {
    for (let left = this.lag(); left > 0; left--) await null;
  }

  async add(name: string, wants = 2): Promise<Computer> {
    const computer = new Computer(this, name, await makePair(), wants);
    this.all.set(name, computer);
    computer.boot();
    return computer;
  }
  devices(self: string): Device[] {
    return [...this.all.values()].map(({ name, on, device, host }) => ({ id: device, host, self: name === self, own: true, on, addresses: [] }));
  }
  /** So many looks of every computer, a step of the clock before each. */
  async pass(steps: number, step = 5_000): Promise<void> {
    for (let i = 0; i < steps; i++) {
      this.ms += step;
      for (const computer of this.all.values()) if (computer.on) await computer.look();
    }
  }
}

export class Computer {
  readonly device: string;
  host: string;
  on = true;
  cut = false;
  /** A disk that is full. */
  full = false;
  /** So many more writes to either of its files, and right after the last of them the process ends and starts anew; null: it doesn't. */
  diesAfterWrites: number | null = null;
  disk: string | null = null;
  kept: Kept | null = null;
  running = 0;
  mayLook = true;
  bySettings = false;
  readonly events: string[] = [];
  joining!: Joining;
  turns!: TurnShares;

  #run = 0;
  readonly net: Net;
  readonly name: string;
  pair: MadePair;
  wants: number;
  constructor(net: Net, name: string, pair: MadePair, wants: number) {
    this.net = net;
    this.name = name;
    this.pair = pair;
    this.wants = wants;
    this.device = `n${name}CNTRL`;
    this.host = `${name.toLowerCase()}.made-up.ts.net`;
  }

  /** A start, with what is on its disk. */
  boot(more: Partial<JoiningDeps> = {}): void {
    // What was cut off by it writes and asks nothing any more.
    const run = ++this.#run;
    const alive = (): void => {
      if (run !== this.#run) throw new Error("this process has ended");
    };
    const record = ({ type, msg }: { type: string; msg: string }): void => void this.events.push(`${type}: ${msg}`);
    this.joining = new Joining({
      file: {
        load: () => (this.disk === null ? null : (JSON.parse(this.disk) as unknown)),
        save: (state) => {
          alive();
          if (this.full) throw new Error("ENOSPC");
          this.disk = JSON.stringify(state);
          this.#wrote();
        },
      },
      pair: async () => this.pair,
      devices: { all: async () => this.net.devices(this.name) },
      ask: async (host, path, body) => {
        const said = run === this.#run ? await this.#ask(host, path, body) : null;
        return run === this.#run ? said : null;
      },
      mayLook: () => this.mayLook,
      name: () => this.name,
      bySettings: () => this.bySettings,
      takes: () => ({ [PROGRAM]: this.wants }),
      running: () => ({ [PROGRAM]: this.running }),
      turns: () => this.turns,
      record,
      steady: () => this.net.ms,
      now: () => 1_800_000_000_000 + this.net.ms,
      ...more,
    });
    this.turns = new TurnShares({
      self: () => this.joining.self(),
      list: () => this.joining.places(),
      taking: () => ({ [PROGRAM]: this.wants }),
      running: () => ({ [PROGRAM]: this.running }),
      store: this.joining.store,
      load: () => structuredClone(this.kept),
      save: (kept) => {
        alive();
        if (this.full) throw new Error("ENOSPC");
        this.kept = structuredClone(kept);
        this.#wrote();
      },
      record,
      steady: () => this.net.ms,
      random: () => 0,
    });
  }
  #wrote(): void {
    if (this.diesAfterWrites === null || --this.diesAfterWrites > 0) return;
    this.diesAfterWrites = null;
    this.boot();
    throw new Error("this process has ended");
  }
  /** The most turns it may start now. */
  get may(): number {
    return this.turns.limit(PROGRAM) ?? this.wants;
  }
  get is(): string {
    return this.joining.view()["is"] as string;
  }
  async look(): Promise<void> {
    await this.joining.tick();
    await this.turns.tick();
  }

  async #ask(host: string, path: string, body: Body | null): Promise<Body | null> {
    const to = [...this.net.all.values()].find((other) => other.host === host);
    if (!to?.on || !this.on || this.cut || to.cut) return null;
    await this.net.onItsWay();
    this.net.sent.push(`${this.name}>${to.name} ${path}`);
    const arrives = this.net.there(this.name, to.name, path, structuredClone(body));
    if (body !== null && !arrives) return null;
    const said = await to.answer(this.device, path, arrives ?? {});
    const back = this.net.backAgain(this.name, to.name, path, structuredClone(said));
    await this.net.onItsWay();
    return to.on ? back : null;
  }
  /** What src/api/joining.ts does with a request from that device. */
  async answer(device: string, path: string, body: Body): Promise<Body | null> {
    const it = this.joining;
    switch (path.replace("/api/join/", "")) {
      case "hello": return it.hello();
      case "note": return it.note(device, body);
      case "fetch": return it.fetch(device, body);
      case "back": return it.back(device, body);
      case "open": return it.open(device, body);
      case "say":
        await it.ready().catch(() => undefined);
        return it.say(device, body);
      case "knock": return it.knock(device);
      case "visit": return it.visit(device, body);
      default: return null;
    }
  }

  /** The person at `this`, new, with the other computer beside it: to where both show words. */
  async showsCodeTo(other: Computer): Promise<{ mine: string; theirs: string }> {
    await this.joining.look();
    const code = await this.joining.newCode();
    const { slot } = await other.joining.find(code);
    await other.joining.ready();
    other.joining.agree(slot);
    await this.look();
    await this.look();
    return { mine: (this.joining.view()["showing"] as { asked: { words: string } | null } | null)?.asked?.words ?? "", theirs: other.joining.coming()?.words ?? "" };
  }
  async joins(other: Computer): Promise<void> {
    const { mine, theirs } = await this.showsCodeTo(other);
    if (mine === "" || mine !== theirs) throw new Error(`the words differ: ${mine} / ${theirs}`);
    await this.joining.answerWords(true);
  }
}
