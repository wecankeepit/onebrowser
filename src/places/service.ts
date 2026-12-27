/** The places added from the page: adding one, the first look, the window somebody signs in at, and taking one away (docs/first-place.md). One change at a time. */
import { createServer } from "node:net";
import type { KeepaliveResult } from "../api/status.ts";
import type { ConfigStore } from "../config/store.ts";
import { CDP_PORT_MAX, CDP_PORT_MIN } from "../paths.ts";
import { PRESSURE_NORMAL, PRESSURE_UNKNOWN } from "../programs/pool.ts";
import { readLook, type Visit } from "./look.ts";
import { misreadIn } from "./saw.ts";
import { changeSettings, PlaceRefused, readAddress, withLook, withoutMisread, withoutPlace, withPlace } from "./settings.ts";

export interface PlacesDeps {
  store: ConfigStore;
  /** Whether Google Chrome is here to open; a sentence where the one the settings name is not. */
  chrome: () => boolean | string;
  /** Whether there is a screen a window can be opened on. */
  screen: () => boolean;
  /** Whether the window somebody signs in at is open for this one. */
  windowOpen: (id: string) => boolean;
  /** Close what was waiting on somebody for a place that is going. */
  settle: (id: string) => void;
  record: (event: { level: "info" | "warn"; type: string; msg: string; profile?: string }) => void;
  /** Whether a browser's data is on disk under this id already, and where this id's data is. */
  used: (id: string) => boolean;
  dataDir: (id: string) => string;
  /** Whether this profile's browser is up. */
  running: (id: string) => boolean;
  /** The ordinary paced visit to the profile's address, once; null when it couldn't be made. */
  visit: (id: string) => Promise<Visit | null>;
  /** Hand this profile's browser to the person, as a plain window at its address; false or the reason when no window opened. */
  openWindow: (id: string) => Promise<Opened>;
  /** What is waiting on somebody here: a sign-in, or a check the site put up. */
  waiting: (id: string) => "login" | "check" | null;
  /** Whether somebody has ever signed in here. */
  proven: (id: string) => boolean;
  lastVisit: (id: string) => KeepaliveResult | null;
  /** What the look after Done saw, in the written words, while the person can still answer it by their own word; null otherwise. */
  saw: (id: string) => string | null;
  /** When the person last answered that look, or null. */
  byWord: (id: string) => string | null;
  /** Whether its sign-in card was closed by hand, with nothing since that shows or says the sign-in is there. */
  handClosed: (id: string) => boolean;
  /** Take the window back and look: the hand-off's Done. */
  done: (id: string) => Promise<{ status: number; body: unknown }>;
  /** Write down the person's word, and close the sign-in cards on it. */
  settleByWord: (id: string) => void;
  /** The memory pressure, as the programs' pool reads it. */
  pressure: () => Promise<number>;
  portBusy?: (port: number) => Promise<boolean>;
  startMs?: number;
  /** How long the first look may take. */
  lookMs?: number;
}

/** True when the window is open; else false, or the sentence that says why. */
export type Opened = boolean | string;

export interface Added {
  id: string;
  domain: string;
  /** Whether the window to sign in at is open. */
  window: boolean;
  /** The first look at the site was not made or not written down, so nothing here can tell signed in from signed out. */
  look?: "failed";
  /** Why the window didn't open, in words. */
  why?: string;
}

export type PlaceState = "window" | "asks" | "check" | "not_yet" | "by_your_word" | "cant_tell" | "signed_in" | "no_form" | "not_checked";

export interface PlaceRow {
  id: string;
  domain: string;
  address: string;
  /** Where this place's browser keeps its data, which stays when the place is taken away. */
  data: string;
  state: PlaceState;
  /** What the look after Done saw, while the person can answer it by their word. */
  saw?: string;
  /** When the person gave their word, and whether a later sign-out can still be seen. */
  since?: string;
  judges?: boolean;
}

export interface PlacesView {
  places: PlaceRow[];
  memory_short: boolean;
  /** Whether something in the settings reads sites through onebrowser without a sign-in, and would be refused a site added here. */
  others: boolean;
}

const BROWSER_START_MS = 30_000;
const LOOK_MS = 30_000;

/** What `work` gives, or null when it takes longer than `ms`. */
async function within<T>(work: Promise<T>, ms: number): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([work, new Promise<null>((done) => (timer = setTimeout(() => done(null), ms)))]);
  } finally {
    clearTimeout(timer);
  }
}

export const listening = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(true));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(false)));
  });

export class Places {
  readonly #deps: PlacesDeps;
  #changing = false;

  constructor(deps: PlacesDeps) {
    this.#deps = deps;
  }

  async add(given: unknown): Promise<Added> {
    const address = readAddress(given);
    this.#canOpen();
    return this.#alone(async () => {
      const probe = this.#deps.portBusy ?? listening;
      const ports = Array.from({ length: CDP_PORT_MAX - CDP_PORT_MIN + 1 }, (_, at) => CDP_PORT_MIN + at);
      const busy = new Set<number>();
      await Promise.all(ports.map(async (port) => void ((await probe(port)) && busy.add(port))));
      const { id } = await changeSettings(this.#deps.store, (before) => withPlace(before, address, (port) => busy.has(port), this.#deps.used));
      this.#deps.record({ level: "info", type: "place.added", msg: `${address.domain} was added from the page, as ${id}` });
      const added = { id, domain: address.domain, window: false };
      if (!(await this.#started(id))) return { ...added, look: "failed" };

      // The place is written, so nothing from here fails the press: without a look it is one whose lapses onebrowser can't tell.
      let failed = false;
      try {
        const visit = await within(this.#deps.visit(id), this.#deps.lookMs ?? LOOK_MS);
        failed = !visit || visit.result === "error";
        const look = readLook(address.url, visit);
        await changeSettings(this.#deps.store, (before) => ({ text: withLook(before, id, look), id, how: "rewrite" }));
      } catch {
        failed = true;
        this.#deps.record({ level: "warn", type: "place.look_failed", msg: `the first look at ${address.domain} wasn't written down` });
      }
      // A check the site put up is the site's word to stop: nothing more opens until the person presses for it.
      if (this.#deps.waiting(id) === "check") return added;
      const opened = await this.#deps.openWindow(id);
      return { ...added, ...(failed ? { look: "failed" as const } : {}), window: opened === true, ...(typeof opened === "string" ? { why: opened } : {}) };
    });
  }

  /** The window again, for one that asks or was never signed in to. */
  async signIn(id: string): Promise<Opened> {
    this.#own(id);
    this.#canOpen();
    return this.#alone(async () => {
      if (this.#deps.windowOpen(id)) return true;
      return this.#deps.openWindow(id);
    });
  }

  async view(): Promise<PlacesView> {
    const config = this.#deps.store.current.config;
    const level = await this.#deps.pressure();
    return {
      places: config.profiles.flatMap((profile) => {
        if (profile.class !== "subs" || !profile.place) return [];
        const calibrated = profile.keepalive?.calibrated !== false;
        const form = Boolean(profile.keepalive?.signed_out_when);
        const state = this.#state(profile.id, calibrated, form);
        const row: PlaceRow = { id: profile.id, domain: profile.domains[0] ?? profile.id, address: profile.signin_url ?? "", data: this.#deps.dataDir(profile.id), state };
        const saw = state === "asks" ? this.#deps.saw(profile.id) : null;
        const since = state === "by_your_word" ? this.#deps.byWord(profile.id) : null;
        return [{ ...row, ...(saw ? { saw } : {}), ...(since ? { since, judges: calibrated && (form || profile.login_urls.length > 0) } : {}) }];
      }),
      memory_short: level !== PRESSURE_NORMAL && level !== PRESSURE_UNKNOWN,
      others: Object.values(config.consumers ?? {}).some((consumer) => consumer.enabled) || Boolean(config.front_page) || Boolean(config.bmoretgif),
    };
  }

  #cantTell(id: string): boolean {
    const profile = this.#deps.store.current.config.profiles.find((one) => one.id === id);
    return profile?.class === "subs" && this.#state(id, profile.keepalive?.calibrated !== false, false) === "cant_tell";
  }

  #state(id: string, calibrated: boolean, form: boolean): PlaceState {
    if (this.#deps.windowOpen(id)) return "window";
    const waiting = this.#deps.waiting(id);
    if (waiting) return waiting === "login" ? "asks" : "check";
    if (this.#deps.handClosed(id)) return "cant_tell";
    if (!this.#deps.proven(id)) return "not_yet";
    // Where the person had to say so it is their word and never a visit's. Where nothing can judge and they have not said, nothing is claimed.
    if (this.#deps.byWord(id)) return "by_your_word";
    if (!calibrated) return "cant_tell";
    if (this.#deps.lastVisit(id) !== "ok") return "not_checked";
    // A sign-in form that is no longer there is only that; the address not being left is what was seen before too.
    return form ? "no_form" : "signed_in";
  }

  /** Done, from the places' own button. */
  async done(id: string): Promise<{ status: number; body: unknown }> {
    this.#own(id);
    return this.#alone(async () => {
      if (!this.#deps.windowOpen(id)) throw new PlaceRefused("no_window", "no window is open for this place; press Sign in first");
      return this.#deps.done(id);
    });
  }

  /** "I'm signed in", where nothing seen can tell: once for that look, and only ever the person's own press. */
  async byWord(id: string): Promise<void> {
    this.#own(id);
    await this.#alone(async () => {
      if (this.#deps.windowOpen(id)) throw new PlaceRefused("window_open", "finish in the window that is open (press Done) first");
      const words = this.#deps.saw(id);
      const misread = words === null ? null : misreadIn(words);
      if (!misread && !this.#cantTell(id)) throw new PlaceRefused("no_look", "this is offered only after you press Done and onebrowser can't tell; press Sign in, then Done");
      if (misread && (misread.form || misread.address)) await changeSettings(this.#deps.store, (before) => ({ text: withoutMisread(before, id, misread), id, how: "rewrite" }));
      this.#deps.settleByWord(id);
    });
  }

  #canOpen(): void {
    const chrome = this.#deps.chrome();
    if (chrome !== true) throw new PlaceRefused("no_chrome", typeof chrome === "string" ? chrome : "install Google Chrome on this computer first");
    if (!this.#deps.screen()) throw new PlaceRefused("no_screen", "this computer has no screen to open a window on");
  }

  async #started(id: string): Promise<boolean> {
    const until = Date.now() + (this.#deps.startMs ?? BROWSER_START_MS);
    while (!this.#deps.running(id)) {
      if (Date.now() >= until) return false;
      await new Promise((done) => setTimeout(done, 100));
    }
    return true;
  }

  async remove(id: string): Promise<void> {
    this.#own(id);
    await this.#alone(async () => {
      if (this.#deps.windowOpen(id)) throw new PlaceRefused("window_open", "finish in the window that is open (press Done) first");
      await changeSettings(this.#deps.store, (before) => ({ text: withoutPlace(before, id), id, how: "remove" }));
      this.#deps.settle(id);
      this.#deps.record({ level: "info", type: "place.removed", msg: `${id} was taken away from the page; its browser data is still on this computer` });
    });
  }

  /** The place with this id, or a refusal: nothing here touches a profile somebody wrote by hand. */
  #own(id: string): void {
    if (!this.#deps.store.current.config.profiles.some((profile) => profile.id === id && profile.class === "subs" && profile.place)) {
      throw new PlaceRefused("no_such_place", "there is no such place");
    }
  }

  async #alone<T>(run: () => Promise<T>): Promise<T> {
    if (this.#changing) throw new PlaceRefused("busy", "another change is being made; wait for it");
    this.#changing = true;
    try {
      return await run();
    } finally {
      this.#changing = false;
    }
  }
}
