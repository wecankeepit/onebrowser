import { SITE_DRIVERS } from "./sites.ts";
import { CUT_ABOVE_S } from "./cut.ts";
import { vendorOf } from "../programs/vendors.ts";

/** Card V4: the words of a turn whose site another node uses now (kind `elsewhere`, matched in turn.ts's SEAT_ERROR_KINDS). */
export const elsewhereWords = (site: string): string => `another machine uses ${site} now, so no turn runs there from this one`;

export const SEAT_SITES = ["chatgpt.com", "gemini.google.com", "claude.ai"] as const;
export type SeatSite = (typeof SEAT_SITES)[number];

/** Why a seat request is refused `unavailable` (contract 1ab40f2, `detail.kind`): one list for the catalog and e1. */
export const UNAVAILABLE_KINDS = ["chrome_closed", "not_in_catalog", "locked", "long", "too_large", "tools", "not_drivable", "not_temporary"] as const;
export type UnavailableKind = (typeof UNAVAILABLE_KINDS)[number];

/**
 * What a tool does (card c5, contracts 55189bf, a51b5ab): a catalog tool's `does`, and the kinds a reading or a turn's
 * gate may say are on (card c3, contract 901a7bf); never a tool's label.
 */
export const TOOL_KINDS = ["search", "image", "video", "audio", "canvas", "file", "research", "browser", "connector", "other"] as const;
export type ToolKind = (typeof TOOL_KINDS)[number];

/** One menu entry as a reading returns it. */
export interface ReadingEntry {
  /** The site's own wording, verbatim. */
  label: string;
  /** The line under or beside it, verbatim; null when none. */
  description: string | null;
  /** The submenus opened before it, outermost first; [] at the menu's top. */
  path: string[];
  /** "selected", "locked", "on", "off", or null. */
  state: string | null;
  /**
   * A locked entry's own words on why (card c2: "Upgrade to Pro", "Limit reached · resets 4:00 PM"), verbatim; null or
   * absent when none showed.
   */
  lockedWhy?: string | null;
}

/** One mode of the site's mode switch (Chat/Work, Chat/Task, Chat/Code), as read with the switch on it. */
export interface ReadingMode {
  /** The switch's label for it: the last of `via`. */
  mode: string;
  /**
   * The switch positions selected to reach it, outermost first (card s2: chatgpt.com's top "Switch mode" read ChatGPT |
   * Codex above Chat/Work, so Chat was ["ChatGPT", "Chat"]; since card n3 it has the one switch, Chat ["Chat"]); a
   * one-switch site's mode is [its label].
   */
  via: string[];
  /** The page's address while in it, without scheme. */
  address: string | null;
  /** The model picker's entries. */
  models: ReadingEntry[];
  /** The effort control in this mode, or null when there is none. */
  effort: {
    label: string | null;
    /**
     * "effort": its stops are effort values; "ladder": each stop is a model and an effort the site's router picks
     * (card s3: chatgpt.com Work's "Power", "GPT-6 Luna High" … "GPT-6 Astra Medium", read with "Default" selected).
     */
    kind: "effort" | "ladder";
    /** Its named values in order, each with the note the menu shows beside it; a ladder's, its stops' labels verbatim. */
    values: { label: string; note: string | null }[];
    /** A slider's stop count when its stops show no names; else null. */
    positions: number | null;
    /** The value when the reading began (card s4: whether it was put back is shown, not assumed). */
    found: string | null;
    /** The value when the reading ended. */
    current: string | null;
  } | null;
  /** The tools menu's entries beside the prompt box. */
  tools: ReadingEntry[];
  /** The model picker's selected label when the reading began, and when it ended (card s4); null when none showed. */
  modelFound: string | null;
  modelCurrent: string | null;
  /** Card c2: true when the mode's web search cannot be turned off for a call; absent or null when unread. */
  searchAlwaysOn?: boolean | null;
  /** Card c3: the kinds of tool on by default in a temporary chat in this mode, from TOOL_KINDS; absent or null when unread. */
  toolsOn?: string[] | null;
  /**
   * Card CN1: the labels of the connectors found on (kinds `connector` or `browser`, search and the daemon's switched kinds aside), set by the menu code's own
   * read after the model's answer, never by the model (READING_SCHEMA does not hold it). Only our own names or "another connector" ever reach a message (connectorNames).
   */
  toolsOnLabels?: string[] | null;
}

/** One reading of a site's menus: the browse call's answer, and its schema (READING_SCHEMA). */
export interface Reading {
  site: string;
  /** Where the call got: "home", or what stopped it ("sign-in", "verification"). */
  reached: string;
  /** Card SO1: whether the page showed a "Sign in" button (a signed-out page); absent where it was not looked at. */
  signInShown?: boolean | null;
  /** The mode the page was in when found. */
  foundMode: string | null;
  /** The plan label the page shows, verbatim. */
  plan: string | null;
  /** Cards n3, n4: the steps the given codes could not do, by step number and mode only; counted, never stored. */
  couldNot?: { step: number; mode: string | null }[];
  modes: ReadingMode[];
  /** The temporary-chat control, by its label or tooltip. */
  temporaryChat: { label: string } | null;
  /** The site's memory (or personal context) as found in a new chat. */
  memory: "on" | "off" | null;
}

const entrySchema = {
  type: "object",
  properties: {
    label: { type: "string", description: "the entry's own wording, verbatim" },
    description: { type: ["string", "null"], description: "the line under or beside it, verbatim; null when none" },
    path: { type: "array", items: { type: "string" }, description: "the submenus opened before it, outermost first; [] at the menu's top" },
    state: { type: ["string", "null"], enum: ["selected", "locked", "on", "off", null], description: "selected, locked (shown with a lock or an upgrade prompt), on, off, or null" },
    lockedWhy: { type: ["string", "null"], description: "a locked entry's own words on why it is locked (a plan, a limit, a reset time), verbatim; null when none" },
  },
  required: ["label", "description", "path", "state"],
  additionalProperties: false,
};

/** The reading call's answer schema (the manager's ruling on card s1): worker one's reading call answers it. */
export const READING_SCHEMA = {
  type: "object",
  properties: {
    site: { type: "string" },
    reached: { type: "string", description: "home, or what stopped the call: sign-in or verification" },
    signInShown: { type: ["boolean", "null"], description: "true only if the page showed a Sign in or Log in button where the account's own would be (a signed-out page); false when it showed none; null when not looked at" },
    foundMode: { type: ["string", "null"], description: "the mode switch's label as the page was found" },
    plan: { type: ["string", "null"], description: "the plan label the page shows (Plus, Pro, Ultra), verbatim" },
    couldNot: { type: "array", items: { type: "object", properties: { step: { type: "integer", description: "the prompt's step number, 1 to 5" }, mode: { type: ["string", "null"], description: "the mode's word, or null" } }, required: ["step", "mode"] }, description: "each step the given codes could not do, by its number and mode only, no words; [] when none" },
    modes: {
      type: "array",
      items: {
        type: "object",
        properties: {
          mode: { type: "string", description: "the mode switch's label for this mode" },
          via: { type: "array", items: { type: "string" }, description: "the switch positions selected to reach this mode, outermost first, its own label last" },
          address: { type: ["string", "null"], description: "the page's address in this mode, without scheme" },
          models: { type: "array", items: entrySchema, description: "the model picker's entries, and those of its submenus" },
          effort: {
            type: ["object", "null"],
            properties: {
              label: { type: ["string", "null"], description: "the effort control's label" },
              kind: { type: "string", enum: ["effort", "ladder"], description: "effort: its stops are effort values; ladder: each stop names a model and an effort (\"GPT-6 Luna High\")" },
              values: { type: "array", items: { type: "object", properties: { label: { type: "string" }, note: { type: ["string", "null"] } }, required: ["label", "note"], additionalProperties: false } },
              positions: { type: ["integer", "null"], description: "a slider's stop count when its stops show no names" },
              found: { type: ["string", "null"], description: "the value selected when the reading began" },
              current: { type: ["string", "null"], description: "the value selected when the reading ended" },
            },
            required: ["label", "kind", "values", "positions", "found", "current"],
            additionalProperties: false,
          },
          tools: { type: "array", items: entrySchema, description: "the tools menu beside the prompt box, and its submenus" },
          modelFound: { type: ["string", "null"], description: "the model picker's selected label when the reading began in this mode" },
          modelCurrent: { type: ["string", "null"], description: "the model picker's selected label when the reading left this mode" },
          searchAlwaysOn: { type: ["boolean", "null"], description: "true when this mode's web search cannot be turned off for a call; null when not read" },
          toolsOn: {
            type: ["array", "null"],
            items: { type: "string", enum: [...TOOL_KINDS] },
            description: "the kinds of tool on by default in a new temporary chat in this mode, by kind, never by label; [] when none; null when not read",
          },
        },
        required: ["mode", "via", "address", "models", "effort", "tools", "modelFound", "modelCurrent"],
        additionalProperties: false,
      },
    },
    temporaryChat: { type: ["object", "null"], properties: { label: { type: "string" } }, required: ["label"], additionalProperties: false },
    memory: { type: ["string", "null"], enum: ["on", "off", null] },
  },
  required: ["site", "reached", "foundMode", "plan", "modes", "temporaryChat", "memory"],
  additionalProperties: false,
};

export interface CatalogModel {
  label: string;
  /** The submenus opened before it ("More models"). */
  path: string[];
  /** The model the site says the label stands for; null for a label that names none (ChatGPT's "Default"). */
  names: string | null;
  /** From the OpenRouter table only; null without a row. */
  openrouter: string | null;
  /**
   * Card or1 (contract 1.3.25-draft, §5.4): `openrouter` is from the rows file's `approximate` section, a match by
   * judgment; absent where it is an exact row's, or there is none.
   */
  openrouterApprox?: true;
  /** Shown and not available on the owner's plan. */
  state: "locked" | null;
  /**
   * A locked model's own words on why, at most 80 characters, kept only when they name a plan or a cap in the words of
   * LOCKED_WORDS (card c2); absent otherwise.
   */
  lockedWhy?: string;
}

/**
 * How much one call may carry (card c2; contract 1ab40f2): characters in, characters out. From the live config
 * (`seats.limits`), never from a page; a field absent is unmeasured.
 */
export interface SeatLimits {
  inputChars?: number;
  replyChars?: number;
}

/** Why a mode's requests are refused as last observed (card c3): a kind of UNAVAILABLE_KINDS and our sentence for it. */
export interface Refusing {
  kind: UnavailableKind;
  message: string;
  /**
   * Card k4 (plan 15fac74, agreed with bloomwinnow): a tools refusal that an acting first answer passes, because every
   * kind it names is an acting one (a browser, a connector) that such a request leaves on.
   */
  unless?: "acting";
}

/** The config's limits, by site, each with its modes' own (card c2). */
export type LimitsTable = Partial<Record<SeatSite, SeatLimits & { modes?: Readonly<Record<string, SeatLimits>> }>>;

/** One site's `seats.limits` entry as the config writes it, snake_case (the manager's ruling on card c2). */
export interface LimitsConfigEntry {
  input_chars?: number;
  reply_chars?: number;
  modes?: Readonly<Record<string, { input_chars?: number; reply_chars?: number }>>;
}

export interface CatalogEffort {
  label: string | null;
  /** "ladder": each value is a stop naming a model and an effort, chosen with the site's router ("Default") selected. */
  kind: "effort" | "ladder";
  /** Its named values in order; [] for a slider whose stops show no names. */
  values: string[];
  /** A slider's stop count when its stops are unnamed; else null. An unnamed stop cannot be asked for. */
  positions: number | null;
  /** Each named value's note, as the menu shows it ("Max": "4x or more usage"). */
  notes: Record<string, string>;
  /** Card or1: a ladder's stops to the OpenRouter id of the model each begins with, by exact rows; absent where none. */
  ids?: Record<string, string>;
  /**
   * The model labels it applies to, from the site's table, never the page (agreed with bloomwinnow, plan 94d0331):
   * chatgpt.com's work ladder, ["Default"], its stops chosen only with the router. Absent: every model of the mode.
   */
  models?: string[];
}

export interface CatalogTool {
  label: string;
  kind: "harness" | "tool";
  /** What it does, from the site's table by its label (card c5), never from a page: bloomwinnow's switches go by it. */
  does: ToolKind;
  /** A harness that outlasts one call (§5). */
  long?: true;
  /**
   * Card r2 (the manager, from worker two's answer to bloomwinnow): a research harness whose start-and-check is taken:
   * a request may name it with `long: true`. Published with the catalog (withLimits) where the site's report can be
   * read (gemini's Deep research today), absent everywhere else; `long` keeps its meaning, "runs long".
   */
  takesLong?: true;
  /**
   * Card k4 (plan 15fac74): an acting tool (does browser or connector) carries whether a new chat starts with it on: from
   * the coded read where the site's entries carry state, false where they carry none (chatgpt.com's "+" menu).
   */
  on?: boolean;
  /**
   * Agreed with bloomwinnow (17 November): an image tool's own `images`, where a picture made with that tool named comes
   * back; the mode's `images` is then where one made with no image tool named does (gemini's "Create image": temporary).
   */
  images?: ("temporary" | "ordinary")[];
}

/** A chat a file can go into (card u2): a temporary one, or an ordinary one left in the owner's history. */
export type FileChat = "temporary" | "ordinary";

/** Card f1 (plan a7deca3, agreed with bloomwinnow): a file's kind, from its type. */
export type FileKind = "image" | "pdf" | "text" | "audio" | "video" | "binary";
export const FILE_KINDS: readonly FileKind[] = ["image", "pdf", "text", "audio", "video", "binary"];

/**
 * Cards u2 and f1 (plans 65e29de, c4e6864): our own caps on files into a seat, bloomwinnow's, said to be ours (no site
 * states one): 20 files a request, 50 MB a file, 200 MB a request.
 */
export const FILE_CAPS = { count: 20, bytes: 50 * 1024 * 1024, total: 200 * 1024 * 1024 };

export const MEDIA_FILE_BYTES = 400 * 1024 * 1024;

/** What `takes.note` says of the numbers (card f1): which are ours. */
export const TAKES_NOTE = "bytes is our cap (50 MB a file, 200 MB and 20 files a request), and bytesByKind a kind's own (a request carrying such a file may total as much); count is the most files a turn of ours has carried; no site states a limit";

/** What a mode's upload takes, as published (card u2; contract, the onebrowser entry "the names for files in"). */
export interface SeatTakes {
  /** The kinds a turn of ours has carried in every chat listed (card f1). */
  kinds: string[];
  /** Most files in one message a turn of ours has carried. */
  count: number;
  /** The largest file, in bytes: our cap. */
  bytes: number;
  /** Where a file can be attached: only chats a file turn of ours has measured. */
  chats: FileChat[];
  /** The image types it takes where they are fewer than IMAGE_MIMES (plan 964fed4); absent, all three. */
  mimes?: string[];
  /** Card x4: a kind's own cap where it differs from `bytes`, for the kinds it names only; absent where none does. */
  bytesByKind?: Partial<Record<FileKind, number>>;
  /** Card x8: the most seconds of video one message takes, where the site has such a limit (gemini's chat: 3600); absent where none is set. */
  videoSeconds?: number;
  /**
   * Card V3 (contract 1.3.39-draft): the file kinds whose sound reaches the model here, set from a turn's measurement only; absent means
   * "not measured to hear", so a client sends a transcript.
   */
  hears?: FileKind[];
  /** Card f1: which numbers are ours (TAKES_NOTE). */
  note: string;
}

/**
 * How a file goes into a site's chat-mode box (cards u2 and f1; measured by uploads 1 to 3, plan 2d32dfb, and file
 * turns 106 to 109): `input`, the extension's file_upload given the page's file input (never clicked); `paste`, on the
 * host-only pasteboard and one cmd+v (an image by the helper's --write-image, any other file as a file reference by
 * --write-file). `chats`: per chat, the kinds a turn may try there; `measured`: per chat, the kinds a file turn of ours
 * has carried there, the only ones `takes` publishes; `count` the most files one such turn carried; `mimes` the image
 * types it takes.
 */
export interface FileRules {
  way: "input" | "paste";
  mode: string;
  chats: Readonly<Partial<Record<FileChat, readonly FileKind[]>>>;
  measured: Readonly<Partial<Record<FileChat, readonly FileKind[]>>>;
  count: number;
  mimes: readonly string[];
  /** The image types a file turn of ours has carried, where fewer than `mimes`; published as `takes.mimes`. */
  measuredMimes?: readonly string[];
  /** Card x4: kinds with a cap of their own here (a file of one may be this long, and a request carrying one may total as much). */
  bytesByKind?: Readonly<Partial<Record<FileKind, number>>>;
  /**
   * Card x6: a video longer than this many seconds is cut into parts by us before it goes in (gemini's chat reads one over about
   * 20 minutes badly); absent, never. Video only; audio and every other kind are never cut.
   */
  cutAboveS?: number;
  /**
   * Card x7: a turn on this mode that carried a video or audio file and met the site's own error where the reply goes sends the caller's last
   * user message once more in the same conversation, with no file (gemini's error follows a loaded video; asking again answered).
   */
  reaskMedia?: boolean;
  /** Card x8: the most seconds of video one message takes on this mode (gemini's own limit on the owner's plan: 1 hour); longer is refused before anything opens. Absent: none. */
  videoSeconds?: number;
  /**
   * Card V3, widened by card V4: the kinds a turn of ours measured giving the model the words spoken in the file, by any means: the
   * model hearing it (gemini's chat: video, turns 331, 339 and 340; audio, turn 385) or the seat's own tool or sandbox running
   * speech-to-text (claude.ai's ordinary chat: audio, turn 386, faster-whisper). Published as `takes.hears`. Set from measurement
   * alone: a seat that only opens the file and returns no words does not count (chatgpt.com: video saw every scene and heard none,
   * turns 382 and 383; audio opened and returned no words, turn 384), so it has none, and no program surface has one yet.
   */
  hears?: readonly FileKind[];
}

/**
 * The image types way 1 sets, as bloomwinnow sends them (plan 964fed4): png, jpeg and webp; GIF is left out. A paste
 * carries PNG only (the helper's --write-image).
 */
export const IMAGE_MIMES = ["image/png", "image/jpeg", "image/webp"] as const;

export interface CatalogMode {
  /** The site's table's id for it, whatever the site calls it: "chat", "work", "task", "code" (chatgpt.com's "codex" until card n3). */
  id: string;
  /** Its switch label as read. */
  label: string;
  /** The switch positions selected to reach it as read, outermost first; its label last. */
  via: string[];
  /** A harness that outlasts one call (§5): claude.ai's Code, gemini.google.com's Task (chatgpt.com's Codex until card n3). */
  long?: true;
  /** What its upload takes (card u2), as published only: never stored, set where the catalog is published. */
  takes?: SeatTakes;
  /**
   * Whether a call can run in a temporary chat here, from the site's table (card c6, measured), never a page: false on
   * chatgpt.com's work and every long mode, where a request is answered only in an ordinary chat. catalogFrom always
   * sets it; absent only in a catalog stored before c6, read through isTemporary.
   */
  temporary?: boolean;
  /** Its same-host address when it lives elsewhere than the mode the page was found in ("claude.ai/code"). */
  address: string | null;
  models: CatalogModel[];
  /**
   * Card or1 (contract 1.3.25-draft, §5.4): the labels it shows that have `names`, no row of either kind in the rows
   * file and are not in its `noRow`, so a model a site adds is seen the day it is read. Absent where none.
   */
  unmatched?: string[];
  effort: CatalogEffort | null;
  tools: CatalogTool[];
  /**
   * Card c2: its web search cannot be turned off for a call, by the site's table (measured, card c4) or by the reading;
   * absent when neither says so.
   */
  searchAlwaysOn?: true;
  steps?: ("respond" | "grade" | "synthesize")[];
  /**
   * Card t1d (contract 1.3.31-draft, §5.4): the council steps on which the mode requires `acting: true`, from the site's
   * table (`actingOnly`: gemini's `task`, all three), never from a page; published, never stored. Absent: acting is
   * never required.
   */
  actingSteps?: ("respond" | "grade" | "synthesize")[];
  /**
   * Card SE3a (contract proposals/temporary-picker.md §2), published only, from the site's table, never a page: `null` on a mode whose temporary chat has a model picker of its own that has not been
   * read ("offers nothing by name"). Absent: the same in both chats. A later card may publish the picker itself here.
   */
  temporaryPicker?: null;
  /**
   * Card a1 (contract 1.3.19-draft, §5.4): the mode the owner names as the owner's agentic harness at the site, from the live
   * `seats.agentic` at publish, never a page or a reading; at most one a site; absent on every other mode. It changes
   * nothing about what a turn does and does not by itself allow `acting`.
   */
  agentic?: true;
  /**
   * Card c7: the kinds the mode's model makes on asking, with no tool named, from the site's table, never the page
   * (measured 12 November 2026: chatgpt.com chat and work, gemini.google.com chat, `["image"]`); absent when none.
   */
  makes?: ToolKind[];
  /**
   * Plan efe474b: the kinds of chat from which a picture the mode makes can be brought back (by its own Copy image
   * control), from the site's table, never the page: chatgpt.com's chat and work `["ordinary"]` (the reply's row has
   * Copy image only there, 12 November 2026), gemini.google.com's chat `["temporary"]` (measured there only). Absent:
   * none measured.
   */
  images?: ("temporary" | "ordinary")[];
  /** Plan dc23441 (D2): where `images` holds only for one way of asking, in words. */
  imagesNote?: string;
  /**
   * Card c3 (contract 901a7bf): present while a `tools: []` request for this mode would be refused as last observed (a
   * reading, or a turn's gate through withRefusing); absent otherwise. Its message is ours (refusingOf), never a page's.
   */
  refusing?: Refusing;
  /**
   * Card k2 (plan 01d7d55): whether an answer here carries `response.actions`, the site's own words for what its acting
   * tool did; false on every mode in the first build, a site turning true once (k3) has read what its page shows.
   */
  actionsShown?: boolean;
  /** Its own limits, which win over the site's field by field (withLimits); absent when unmeasured. */
  limits?: SeatLimits;
}

/** What a level stands for on one site: a mode, a model's label, and an effort value (null: left as found). */
export interface LevelChoice {
  mode: string;
  modelLabel: string;
  effort: string | null;
  /** Card SE3a (contract proposals/temporary-picker.md), published only: `null` where this level's mode has a temporary chat with a model picker of its own that has not been read: the level is not offered in a temporary chat. Absent otherwise. */
  temporary?: null;
  /** Front door card F3 (contract §12.2): the model's vendor, read from its id by one table; null where it does not know it. Set where the catalog is published. */
  provider?: string | null;
  /** Front door card S1 (contract §14.3): `false` where the level's model cannot see images; absent otherwise. Shape only: no web model is set today. */
  images?: false;
  /** Card ML1 (contract program-seats §30), published only: the configured model's label (or effort stop, where the stop named the version), while the level runs on a newer version of its line. */
  movedFrom?: string;
  /** Card ML1, published only: the newest version of the line that was passed over, and why. */
  newer?: { model: string; why: "effort" | "refused" | "price" | "not_on_every_node" };
}

export type Level = 1 | 2 | 3 | 4 | 5;

/** Card c1: who makes a seat site's models, as bloomwinnow names a seat by provider (contract §5.4). */
export type SeatProvider = "openai" | "google" | "anthropic";

/** Card c1: a fixed map, never from a page; published on every caller's catalog by withLimits. */
export const SEAT_PROVIDERS: Readonly<Record<SeatSite, SeatProvider>> = {
  "chatgpt.com": "openai",
  "gemini.google.com": "google",
  "claude.ai": "anthropic",
};

export interface SeatCatalog {
  site: SeatSite;
  /** Card c1: the site's provider, set where the catalog is published (withLimits); absent in a stored reading. */
  provider?: SeatProvider;
  readAt: string;
  /** A word from the site's plan list, never the line it was read from. */
  plan: string | null;
  temporaryChat: { label: string } | null;
  memory: "on" | "off" | null;
  modes: CatalogMode[];
  /** The levels the site's level table defines that resolve against this reading. */
  levels: Partial<Record<Level, LevelChoice>>;
  /** The site's limits from the config (withLimits), never the reading's; absent when unmeasured. */
  limits?: SeatLimits;
  /** Front door card F3 (contract §12.2), set where the catalog is published: what a turn here returns, and how many run at once (the runner holds one). */
  kinds?: string[];
  parallel?: number;
  /** Card K1 (contract program-seats §28): "structural": one runner drives all three sites, one turn at a time; that is how the seats are built, not a site's limit. */
  parallelBasis?: "structural";
}

/** Card K1: the web seats' one lane (the runner holds one turn), published as each site's `parallel` and as the heartbeat's `limits.webTotal`. */
export const WEB_PARALLEL = 1;

/**
 * One row of the OpenRouter table (§4): the catalog's `names` on a site, and its OpenRouter id. Card or1: a row of the
 * file's `approximate` section carries `approx`, and holds in its `mode` only where it names one.
 */
export interface OpenRouterRow {
  site: SeatSite;
  names: string;
  openrouter: string;
  approx?: true;
  mode?: string;
}

/** Card or1: an entry of the rows file's `noRow`: a label the file has looked at and gives no id (by names, or by label). */
export interface NoRow {
  site: SeatSite;
  names: string | null;
  label?: string;
}

/** Card or1: the rows file as loaded: its exact and approximate rows, and its `noRow` entries. */
export interface OpenRouterFile {
  rows: OpenRouterRow[];
  noRow: NoRow[];
}

/**
 * Card or1: the row for a label's `names` in a mode: the exact row where there is one, always; else an approximate row
 * of that mode or of none named. Undefined without either.
 */
export function rowFor(rows: readonly OpenRouterRow[], site: SeatSite, mode: string, names: string): OpenRouterRow | undefined {
  return rows.find((r) => !r.approx && r.site === site && r.names === names) ?? rows.find((r) => r.approx && r.site === site && r.names === names && (r.mode === undefined || r.mode === mode));
}

/**
 * Card or1, narrowed by or2 (worker three's rv11: any row of the site was taken, chat's "GPT-6.2" naming Work's "GPT-6.2
 * Sol Light"): a ladder stop's id: the longest of the mode's own models' `names` the stop's words begin with, an effort
 * after it, and that model's exact row; undefined where the model has none, or no model of the mode begins it.
 */
export function stopId(rows: readonly OpenRouterRow[], site: SeatSite, stop: string, own: ReadonlySet<string>): string | undefined {
  const words = stop.replace(/\s+/g, " ").trim().split(" ");
  for (let k = words.length - 1; k >= 1; k--) {
    const shown = words.slice(0, k).join(" ");
    // Card G1b: the button's name for a model may lack the picker's leading "GPT-".
    const names = own.has(shown) ? shown : own.has(`GPT-${shown}`) ? `GPT-${shown}` : null;
    if (names !== null) return rows.find((r) => !r.approx && r.site === site && r.names === names)?.openrouter;
  }
  return undefined;
}

/**
 * Card or1 (contract 1.3.25-draft, §5.4): the rows file's matches made on a catalog, at a reading and again at publish
 * (the stored ones may be stale against the file): each model's `openrouter` (and `openrouterApprox`), each mode's
 * `unmatched` (labels with names, no row of either kind, not in `noRow`; absent where none), a ladder's `ids` (exact
 * rows only; absent where none). Never from a page: a label with no row has none.
 */
export function withRows(catalog: SeatCatalog, file: OpenRouterFile): SeatCatalog {
  const site = catalog.site;
  const excused = (m: CatalogModel) => file.noRow.some((n) => n.site === site && ((n.names !== null && n.names === m.names) || (n.label !== undefined && n.label === m.label)));
  return {
    ...catalog,
    modes: catalog.modes.map((mode) => {
      const { unmatched: _unmatched, ...rest } = mode;
      const models = mode.models.map((m) => {
        const { openrouterApprox: _approx, ...model } = m;
        const row = m.names !== null ? rowFor(file.rows, site, mode.id, m.names) : undefined;
        return { ...model, openrouter: row?.openrouter ?? null, ...(row?.approx ? { openrouterApprox: true as const } : {}) };
      });
      const unmatched = models.filter((m) => m.names !== null && m.openrouter === null && !excused(m)).map((m) => m.label);
      let effort = mode.effort;
      if (effort) {
        const { ids: _ids, ...e } = effort;
        const ids: Record<string, string> = {};
        const own = new Set(models.flatMap((m) => (m.names !== null ? [m.names] : [])));
        if (e.kind === "ladder") for (const v of e.values) {
          const id = stopId(file.rows, site, v, own);
          if (id) ids[v] = id;
        }
        effort = { ...e, ...(Object.keys(ids).length ? { ids } : {}) };
      }
      return { ...rest, models, effort, ...(unmatched.length ? { unmatched } : {}) };
    }),
  };
}

/** The per-site level table: level 1 to 5 to a mode, a model label and an effort. */
export type LevelTable = Partial<Record<SeatSite, Partial<Record<Level, LevelChoice>>>>;

/**
 * Card GM1: a row the reading held and the catalog did not take: its mode, its label (only where it has the shape of a
 * picker's own wording, else its length as `#n`) and the check that dropped it. Never a line of page text.
 */
export interface DroppedRow {
  kind: "model" | "tool";
  mode: string;
  label: string;
  check: string;
  /** Card GM2: with the check "unknown name", the one word the row's name line held (a single capitalised word, or its length where it is over 30 letters). */
  word?: string;
}
const ROW_WORD = /^[A-Z][A-Za-z0-9&'.-]*(?: [A-Za-z0-9&'.-]+){0,3}$/;

/** What a reading held that the catalog did not take, by kind: counted, never named. */
export interface Dropped {
  modes: number;
  models: number;
  effort: number;
  tools: number;
  plan: number;
  temporaryChat: number;
  /** Card c2: a locked entry's words not taken; absent in catalogs stored before it. */
  lockedWhy?: number;
  /** Card c3: a mode's tools-on value not of TOOL_KINDS; absent in catalogs stored before it. */
  toolsOn?: number;
}

interface SiteRules {
  /** The plan words the site shows. */
  plans: readonly string[];
  /**
   * A model picker label the catalog takes. Loose enough that a new version of a known family passes (GPT-7, Opus 6,
   * a Gemini task label); a new family (ChatGPT's "o5", a fifth Claude name) needs its name added here, and until then
   * its entries are dropped and counted (`dropped.models`).
   */
  model: RegExp;
  /** Where a model's name is read: from its label, or from its description (Gemini's labels are tasks). */
  names: "label" | "description";
  /** For `names: "description"`: the shape of a model's name ("3.8 Flash", "4 Argon"); one not matching is none. */
  namePattern?: RegExp;
  /** Card GM1: single words that fit `namePattern` without a version number and are a picker's badge or state, never a model. */
  notNames?: RegExp;
  /** Labels that name no model: a router. */
  routers: readonly string[];
  /**
   * Card G2: a picker row that names no model and is still a choice (gemini's "Auto", "Adapts to your needs"): a catalog model with
   * `names: null`, as a router is, on a site whose models are told by their descriptions (it would be dropped there as naming none).
   */
  unnamed?: readonly string[];
  /** The site's own tools, by their top-level label in the tools menu (plan 8bcfd5c); nothing else is a tool. */
  tools: Readonly<Record<string, Omit<CatalogTool, "label">>>;
  /**
   * The site's modes (card s2, plan 8a4eb99), each a fixed id reached by its switch positions, each position any of a
   * few labels the site has shown for it (card s4: claude.ai's Chat read as "Claude" at 16:42Z), which are long
   * harnesses, which search whatever their controls show (card c4, measured), and which offer a temporary chat (card
   * c6, measured; never a long mode); a mode reached any other way is dropped and counted. `actsWithConnectors` (card CO2,
   * contract §5.4): while a connector of the owner's account is on there, which no request can turn off, the mode takes every
   * council step as an acting request in an ordinary chat.
   */
  modes: readonly { id: string; via: readonly (readonly string[])[]; formerly?: readonly (readonly (readonly string[])[])[]; long?: true; actingOnly?: true; actsWithConnectors?: true; searchAlwaysOn?: true; temporary: boolean; temporaryPickerDiffers?: true; makes?: readonly ToolKind[]; effortModels?: readonly string[]; images?: readonly ("temporary" | "ordinary")[]; copies?: readonly ("temporary" | "ordinary")[]; imagesNote?: string }[];
  /** Files into its chat mode (card u2): how, and where a turn may try it. */
  files: FileRules;
  /**
   * Card k5 (plan b178424; item B held, 17 November): the acting tools' kinds the daemon switches off around a turn
   * that does not act, so they never refuse such a turn; absent, none.
   */
  switches?: readonly ToolKind[];
  /**
   * Card CN1 (contract §5.4, 1.3.41-draft): the connectors this site's table names, for a refusal that says which one is on; any other is said as
   * "another connector". Words of ours, matched exactly against a row's label; a row's label is never put in a message otherwise.
   */
  connectors?: readonly string[];
}

/** Card CN1: how a connector the table does not name is said. */
export const OTHER_CONNECTOR = "another connector";

/**
 * Card CN1: the connectors found on, as a message may say them: the site's own names in the table's order, then "another connector" once if any label
 * is not in the table. A label read from a page never goes further than the comparison.
 */
export function connectorNames(site: SeatSite, labels: readonly string[]): string[] {
  const known = SITE_RULES[site].connectors ?? [];
  const trimmed = labels.map((l) => l.trim()).filter((l) => l.length > 0);
  const named = known.filter((k) => trimmed.includes(k));
  return trimmed.some((l) => !known.includes(l)) ? [...named, OTHER_CONNECTOR] : named;
}

/**
 * Card n3: whether a reading's switch positions reach the site table's mode: its `via`, or a path it was reached by
 * before the site changed (`formerly`), each level among the labels the table allows.
 */
export function viaMatches(rule: { via: readonly (readonly string[])[]; formerly?: readonly (readonly (readonly string[])[])[] }, via: readonly string[]): boolean {
  return [rule.via, ...(rule.formerly ?? [])].some((path) => path.length === via.length && path.every((labels, k) => labels.includes(via[k]!)));
}

export const SITE_RULES: Readonly<Record<SeatSite, SiteRules>> = {
  "chatgpt.com": {
    // Way 1; file turns 108 (temporary) and 109 (ordinary), 12 November 2026, after the driver's --add-dir (7f8f39d).
    // Turns 126 and 127 (17 November): a .txt and a .pdf in one request, both chats.
    // Card S3 (14 December), worker one's S2: 12 synthetic JPEGs went in at once and were read right, in order, in a
    // temporary chat (turn 360) and an ordinary one (361), so count 2 became 12. JPEG and PNG were measured; WebP was not, and is
    // listed by default (no measuredMimes, so `takes` publishes no `mimes`): narrowing it on no measured failure would be a
    // regression for bloomwinnow, which accepts WebP (card S3b, the manager's word).
    // Card V1 (16 December, the owner's ask; contract 1.3.37-draft): `video` joins the kinds `takes` publishes, at FILE_CAPS.bytes (50 MB, no
    // bytesByKind), never cut and with no videoSeconds (those are gemini's). The kind was always tried here; no file turn has carried one yet, so it is
    // measured by the first (the manager's, after a restart).
    files: { way: "input", mode: "chat", chats: { temporary: FILE_KINDS, ordinary: FILE_KINDS }, measured: { temporary: ["image", "pdf", "text", "video"], ordinary: ["image", "pdf", "text", "video"] }, count: 12, mimes: IMAGE_MIMES },
    plans: ["Free", "Go", "Plus", "Pro", "Business", "Team", "Enterprise", "Edu"],
    model: /^(?:Default|GPT-\d+(?:\.\d+)?(?: [A-Z][a-z]+)?)$/,
    names: "label",
    routers: ["Default"],
    modes: [
      // Card c4: with "Web search" read off, GPT-6 Instant searched on its own in both (worker one, 12 November 2026).
      // Card c7: asked for a picture with no tool named, the model makes one (turn 52, 12 November 2026).
      // Plan efe474b: a picture comes back only from an ordinary chat, by the reply's own "Copy image" (07:27Z).
      // Card n3 (17:24Z, 23 November): the "Switch mode" button (ChatGPT | Codex) went, and the Chat/Work switch was the one switch.
      // Card G1 (17 December, worker one's look): the Chat/Work switch is gone and the "Switch mode" button is back, with two products,
      // "ChatGPT" and "Codex". ChatGPT is one mode now, with Work's old picker (Default, the named models and "Older models", a "Power"
      // ladder of five stops whose stops are the router's, never a named model's: effort.models) and the temporary chat. Codex is an
      // agent harness the owner's own, never in the catalog. The mode keeps the id `chat`; `work` is gone from the table, and the old
      // Chat paths are kept as `formerly` for a reading made before. The page opens in the product last used, so a turn and a
      // reading switch to ChatGPT when it is not and put the product back as found.
      // Card SE3a (25 December 2026, turn 415, the manager's readings): this mode's temporary chat shows a model picker of its own (GPT-6.2, GPT-6, GPT-5.6 Luna on three stops, against the ordinary chat's Default and five), which no reading has made yet.
      { id: "chat", via: [["ChatGPT"]], formerly: [[["Chat"]], [["ChatGPT"], ["Chat"]]], searchAlwaysOn: true, temporary: true, temporaryPickerDiffers: true, makes: ["image"], effortModels: ["Default"], images: ["ordinary"] },
    ],
    tools: {
      // Card c7: "Create image" is a section header in the "+" menu, not a switch (measured 12 November 2026); images
      // there are the model's own, by asking (`makes`).
      "Web search": { kind: "tool", does: "search" },
      "Deep research": { kind: "harness", does: "research", long: true },
      Chrome: { kind: "harness", does: "browser", long: true },
      GitHub: { kind: "tool", does: "connector" },
      // The manager's ruling on c5: each makes a document file, which bloomwinnow's judges can perceive.
      Presentations: { kind: "tool", does: "file" },
      PDF: { kind: "tool", does: "file" },
      Documents: { kind: "tool", does: "file" },
    },
  },
  "gemini.google.com": {
    // Way 2, measured in a temporary chat (upload 3); its file input exists only after a click, which may open the
    // system picker, so a paste only, PNG only.
    // File turns 106 (temporary) and 107 (ordinary), 12 November 2026.
    // Card f1: any other kind as a pasted file reference, unmeasured until gemini's .txt and .pdf turns.
    // D1 (17 November): a JPEG and a WebP pasted as file references showed as pictures, as a .txt and a .pdf showed as
    // tiles (probes, unsent); published once a turn of ours has carried them.
    // Turns 136 to 139 (17 November): a .txt and a .pdf alone in a temporary chat, a JPEG and a .txt alone in an
    // ordinary one. The .pdf in an ordinary chat (turn 140) timed out unread; two files at once met gemini's error (135).
    // Card S3 (14 December), worker one's S2: count 1 became 10. The 11th file never shows in the box (turns 355 temporary
    // and 357 ordinary); 10 files were read right in both chats (356 temporary and 358 ordinary).
    files: { way: "paste", mode: "chat", chats: { temporary: FILE_KINDS, ordinary: FILE_KINDS }, measured: { temporary: ["image", "pdf", "text", "audio", "video"], ordinary: ["image", "text", "audio", "video"] }, count: 10, mimes: IMAGE_MIMES, measuredMimes: ["image/png", "image/jpeg"], bytesByKind: { video: MEDIA_FILE_BYTES, audio: MEDIA_FILE_BYTES }, cutAboveS: CUT_ABOVE_S, reaskMedia: true, videoSeconds: 3600, hears: ["video", "audio"] },
    // Card x4: video by turns 329 (ordinary), 330 and 331 (temporary; the 38 MB clip by the handoff extension), 7 December 2026;
    // audio stays out of `measured` until a turn carries an audio file, but takes the cap.
    plans: ["Free", "Plus", "Pro", "Ultra"],
    // Its labels are tasks ("Quick answers", "Code & analysis"); the model is in the description.
    model: /^[A-Z][a-z-]*(?: (?:&|[a-z][a-z-]*))*$/,
    names: "description",
    // Card GM1 (23 December 2026, worker one's look): the version number is optional. The picker's line under "Deeper analysis" read
    // "4 Neon" until 17 December and reads "Neon" now ("Code & complex work": "Carbon"; "Everyday help" still "4 Hydrogen"); a row with
    // no name was dropped, so levels 3 to 5 stood refused and the put-back found no model of the catalog in the checked item. A line
    // with no number must stay a model's name: the badge and state words below are not.
    namePattern: /^(?:\d+(?:\.\d+)? )?[A-Z][A-Za-z]*(?:-[A-Z][A-Za-z]*)*$/,
    notNames: /^(?:New|Beta|Preview|Experimental|Locked|Upgrade|Unlock|Soon|Recommended|Default|Selected|Unavailable|Limited|Premium|Free|Plus|Pro|Ultra|Max|Labs|Auto|Advanced|Standard|Basic|Fast|Faster|Slow|Smart|Smarter|Best)$/i,
    routers: [],
    unnamed: ["Auto"],
    modes: [
      // Card c4: no control turns its grounding off (measured 12 November 2026).
      // Card c7 then plan 3d32026: Quick answers made a picture unasked for turn 51, and with no tool named at 07:12Z made
      // none (text saying it had no access); a picture there is reliable only with Create image named, so no `makes`.
      // Plan efe474b: its image's own "Copy image" brought a picture back from a temporary chat (07:16Z).
      // D2 (17 November, turn 128): with no image tool named it draws, and in an ordinary chat the picture came back by its
      // download control (a JPEG). `images` is that case's (agreed with bloomwinnow); with "Create image" named, that
      // tool's own `images` (temporary). Its Copy image path stays the temporary chat's, where that was measured.
      { id: "chat", via: [["Chat"]], searchAlwaysOn: true, temporary: true, makes: ["image"], images: ["ordinary"], copies: ["temporary"], imagesNote: "with no image tool named: an ordinary chat (measured 17 November 2026; it draws with no tool named, so makes lists image); with \"Create image\" named, see that tool's own images (a temporary chat)" },
      // Card t1b (the t1 filler run, 00:59Z, 24 November): a Task run starts on send, shows the product's own "Stop
      // response" while it runs, answers inline in an ordinary conversation, and asked nothing; so it is a turn mode,
      // the owner's agentic harness on gemini, run only as the owner would by hand (an acting respond, ordinary).
      // Its "Turn on temporary chat" control is shown in Task (looks of 21:11Z, 23 November, and 01:37Z, 24 November),
      // so the mode offers one; a Task in a temporary chat is not yet proven, and the gate keeps it ordinary.
      { id: "task", via: [["Task"]], temporary: true, actingOnly: true },
    ],
    tools: {
      // Named, its picture came back from a temporary chat only (12 November); not from an ordinary one.
      // Card G2 (15 December 2026): the page's rows are plural now ("Create images", "Create videos"), and "Search Google" is a row of
      // its own; the singular names stay for a catalog stored before the change (the catalog lists what the page shows).
      "Search Google": { kind: "tool", does: "search" },
      "Create images": { kind: "tool", does: "image", images: ["temporary"] },
      "Create videos": { kind: "tool", does: "video" },
      "Create image": { kind: "tool", does: "image", images: ["temporary"] },
      "Create video": { kind: "tool", does: "video" },
      "Create music": { kind: "tool", does: "audio" },
      Canvas: { kind: "tool", does: "canvas" },
      "Deep research": { kind: "harness", does: "research", long: true },
      "Guided learning": { kind: "tool", does: "other" },
    },
  },
  "claude.ai": {
    // Way 1, an upload measured in an ordinary chat (upload 2); its incognito chat takes documents and code, no images.
    // No file turn yet: its chat mode stands refused for tools while the account's connector is on (plan d99a224).
    // Turn 131 (17 November): our circle in an ordinary chat, with the connector switched around it.
    // Card S4 (14 December), after the C5 restart: turn 364, an ordinary chat, read 12 synthetic JPEG stills right and in order, so
    // count 1 became 12 (turn 363, the READY turn, was ok with Plaid tolerated: C2, C3 and C5 live). JPEG and PNG are measured;
    // WebP is listed by default, so no measuredMimes (as chatgpt.com's, card S3b). Chats unchanged: images in the ordinary chat only.
    files: { way: "input", mode: "chat", chats: { ordinary: FILE_KINDS, temporary: ["pdf", "text"] }, measured: { ordinary: ["image", "audio"] }, count: 12, mimes: IMAGE_MIMES, hears: ["audio"] },
    // Card k5, item B held (turns 129 to 131, 17 November): its browser connector is switched off around a turn that
    // does not act, so it no longer refuses one.
    switches: ["browser"],
    // Card CN1: the connectors its table names, for a refusal that says which is on.
    connectors: ["Personal Finance", "Plaid", "Claude in Chrome"],
    plans: ["Free", "Pro", "Max", "Ultra", "Team", "Enterprise"],
    model: /^(?:Fable|Opus|Sonnet|Haiku) \d+(?:\.\d+)?$/,
    names: "label",
    routers: [],
    modes: [
      // Card w1 (16:33Z to 16:34Z, 18 November): no search control in its composer ("+" menu and its Connectors submenu
      // read for a label holding "search": none), yet turn 154 answered with 4 links and `by.tools: []`; its web search
      // is the account's own, so the mode searches on its own, as gemini's and chatgpt.com's do.
      // Card w3b (21:42Z, 23 November): the mode switch is a radiogroup at the top of the sidebar, its choices labelled
      // "Claude" (this mode, checked) and "Code"; "Chat", read before, is kept as a former path.
      { id: "chat", via: [["Claude"]], formerly: [[["Chat"]]], searchAlwaysOn: true, actsWithConnectors: true, temporary: true },
      { id: "code", via: [["Code"]], long: true, temporary: false },
    ],
    tools: {
      Research: { kind: "harness", does: "research", long: true },
      // Card k4 (plan 15fac74): the browser connector, the product's own name, in the Connectors submenu (16:25Z); in its "Plugins" submenu since card n1 (23 November).
      "Claude in Chrome": { kind: "tool", does: "browser" },
    },
  },
};

/** An effort control's label, its named values, and a picker's submenu: a few plain words ("Thinking level", "Low", "More models"). */
const PLAIN = /^[A-Z][a-z]+(?: [a-z]+){0,2}$/;
/** An effort value: one or two words, each may be capitalised ("Low", "Extra High"; card s3). */
const EFFORT_VALUE = /^[A-Z][a-z]+(?: [A-Za-z][a-z]+)?$/;
/** A ladder stop's effort half: one or two capitalised words. */
const LADDER_EFFORT = /^[A-Z][a-z]+(?: [A-Z][a-z]+)?$/;
/** A temporary-chat control's label: a few words, no more, saying what it is (card s1b: a name would pass as words). */
const CONTROL_LABEL = /^[A-Z][A-Za-z]*(?: [A-Za-z]+){0,4}$/;
const TEMPORARY = /temporary|incognito/i;
/**
 * An effort value's note: beginning with a capital or a digit, no "@" and no capital after its first character
 * ("Recommended", "Uses 4x or more usage", "Fast and efficient", and card s5's "4× or more usage", "3.9× or more
 * usage"); a name or an address in one fails (card s1b).
 */
const NOTE = /^[A-Z0-9][^A-Z@\n]{0,79}$/;

/**
 * The words a locked model's note may hold (card c2): every word one of these, a plan word, a number or a time; a
 * capitalised word only a plan's, a product's, a day's, a month's or a sentence's first of LOCKED_LEADS. A word not
 * here (a name, a workspace, a handle) drops the note: an allowlist, so nothing naming an account or a person passes.
 */
const LOCKED_WORDS = new Set(
  (
    "a access after again all an and are at available be been before by cap capped chat chats day days for free get has have higher hit hour " +
    "hours in included includes is later limit limits message messages minute minutes model models month monthly more next no not now of on " +
    "only or out paid plan plans reached request requests require required requires reset resets soon subscribe subscription the this tier " +
    "to today tomorrow tonight unlock unlocks until upgrade upgraded usage use used week weekly weeks will with you you'll you're you've your"
  ).split(" "),
);
const LOCKED_LEADS = new Set(["Available", "Get", "Included", "Limit", "Requires", "Reset", "Resets", "Subscribe", "This", "Unlock", "Upgrade", "Usage", "You", "You'll", "You're", "You've", "Your"]);
const PLAN_WORDS = ["Free", "Go", "Plus", "Pro", "Max", "Ultra", "Team", "Business", "Enterprise", "Edu"];
const PRODUCT_WORDS = ["Google", "AI", "ChatGPT", "OpenAI", "Claude", "Anthropic", "Gemini", "AM", "PM", "UTC", "GMT", "ET", "PT"];
const CALENDAR_WORDS = [
  ..."Monday Tuesday Wednesday Thursday Friday Saturday Sunday".split(" "),
  ..."January February March April May June July August September October November December Jan Feb Mar Apr Jun Jul Aug Sep Sept Oct Nov Dec".split(" "),
];
const NUMBER = /^\d{1,4}(?:[.:,]\d{1,2})?(?:am|pm|h|m|x|×)?$/i;
const CAP_WORD = /^(?:limits?|cap|capped|upgrade|resets?)$/i;

/** A locked model's note as the catalog keeps it, or null to drop it (card c2). */
function lockedWhyOf(text: string, plans: readonly string[]): string | null {
  const note = text.trim().replace(/\s+/g, " ");
  if (!note || note.length > 80 || /[@/\\<>]|www\.|https?/i.test(note)) return null;
  const planWords = new Set([...PLAN_WORDS, ...plans]);
  const proper = new Set([...planWords, ...PRODUCT_WORDS, ...CALENDAR_WORDS]);
  let planOrCap = false;
  for (const match of note.matchAll(/[A-Za-z0-9][A-Za-z0-9'’.:×]*/g)) {
    const word = match[0].replace(/’/g, "'").replace(/[.:]+$/, "");
    const lead = match.index === 0 || /[.!?:·—–-]\s*$/.test(note.slice(0, match.index));
    if (planWords.has(word) || CAP_WORD.test(word)) planOrCap = true;
    if (NUMBER.test(word) || proper.has(word)) continue;
    if (/[A-Z]/.test(word) ? lead && LOCKED_LEADS.has(word) : LOCKED_WORDS.has(word)) continue;
    return null;
  }
  return planOrCap ? note : null;
}

const isSite = (site: string): site is SeatSite => (SEAT_SITES as readonly string[]).includes(site);
const hostOf = (address: string) => address.replace(/^https?:\/\//i, "").split(/[/?#]/)[0]!.toLowerCase().replace(/^www\./, "");
const pathOf = (address: string) => "/" + address.replace(/^https?:\/\//i, "").split(/[?#]/)[0]!.split("/").slice(1).join("/");
const locked = (state: string | null) => (state !== null && /lock|upgrade/i.test(state) ? "locked" : null);

/**
 * The catalog from a reading, by the allowlist, with what it dropped counted by kind. `readAt` is the reading's time;
 * `openrouter` and `levels` are the tables of §4 and the per-site levels, inputs. Null for a reading of no seat site, or
 * one that did not reach the site's home.
 */
export function catalogFrom(
  reading: Reading,
  readAt: string,
  tables: { openrouter?: readonly OpenRouterRow[]; noRow?: readonly NoRow[]; levels?: LevelTable; prior?: SeatCatalog | null } = {},
): { catalog: SeatCatalog; dropped: Dropped; droppedVia: { mode: string; via: string[] }[]; droppedRows: DroppedRow[] } | null {
  const site = hostOf(reading.site);
  if (!isSite(site) || reading.reached !== "home") return null;
  const rules = SITE_RULES[site];
  const dropped: Dropped = { modes: 0, models: 0, effort: 0, tools: 0, plan: 0, temporaryChat: 0, lockedWhy: 0, toolsOn: 0 };
  const plan = reading.plan === null ? null : (reading.plan.split(/[^A-Za-z]+/).find((word) => rules.plans.includes(word)) ?? null);
  if (reading.plan !== null && plan === null) dropped.plan++;
  const found = reading.modes.find((m) => m.mode === reading.foundMode) ?? reading.modes[0];
  const foundPath = found?.address ? pathOf(found.address) : null;
  const modes: CatalogMode[] = [];
  // Card w3b (claude.ai's reading of 20:56Z dropped its chat mode, and no record said how it was read): a dropped mode's
  // word and switch path, each as a product word the site's table knows, else its length; never other page text.
  const known = new Set([...rules.modes.flatMap((a) => [a.via, ...(a.formerly ?? [])].flat(2)), "Chat", "Work", "Task", "Code", "Cowork", "Claude", "ChatGPT", "Codex"].map((w) => w.toLowerCase()));
  const word = (w: unknown) => (typeof w === "string" && known.has(w.trim().toLowerCase()) ? w.trim() : `#${typeof w === "string" ? w.length : 0}`);
  const droppedVia: { mode: string; via: string[] }[] = [];
  const droppedRows: DroppedRow[] = [];
  // Card GM2: a word alone, no number before it, is a model's name only where it is known as one: the owner's rows file has it with a number, or the stored catalog has it (with
  // a number, or bare, as a reading took it because it was known). Any other may be a badge, a state, or a really new family: the row is dropped by a check of its own, and
  // `worseThan` keeps the levels.
  const bare = (name: string) => name.replace(/^\d+(?:\.\d+)? /, "").toLowerCase();
  const inFile = [...(tables.openrouter ?? []), ...(tables.noRow ?? [])].flatMap((r) => (r.site === site && r.names !== null && /^\d/.test(r.names) ? [r.names] : []));
  const inStore = (tables.prior?.modes ?? []).flatMap((p) => p.models.flatMap((x) => (typeof x.names === "string" ? [x.names] : [])));
  const families = rules.names === "description" ? new Set([...inFile, ...inStore].map(bare)) : null;
  const unknownName = (line: string) => families !== null && !/^\d/.test(line) && !families.has(line.toLowerCase());
  const rowKey = (label: unknown) => (typeof label === "string" ? label.replace(/\s+/g, " ").trim().toLowerCase() : null);
  const rowWord = (label: unknown) => (typeof label === "string" && ROW_WORD.test(label.trim()) ? label.trim() : `#${typeof label === "string" ? label.length : 0}`);
  for (const m of reading.modes) {
    // Its switch positions exactly as the site's table holds them, its label the last; once each.
    const allowed = rules.modes.find((a) => viaMatches(a, m.via));
    if (!allowed || m.via.at(-1) !== m.mode || modes.some((o) => o.id === allowed.id)) {
      dropped.modes++;
      droppedVia.push({ mode: word(m.mode), via: (Array.isArray(m.via) ? m.via : []).map(word) });
      continue;
    }
    const models: CatalogModel[] = [];
    for (const e of m.models) {
      const unnamed = (rules.unnamed ?? []).includes(e.label);
      const names = rules.names === "label" ? (rules.routers.includes(e.label) ? null : e.label) : !unnamed && e.description && rules.namePattern!.test(e.description.trim()) && !rules.notNames?.test(e.description.trim()) ? e.description.trim() : null;
      const unknown = rules.names === "description" && names !== null && unknownName(names);
      // A model's submenu is one of the picker's own (its label a plain phrase), never an entry's. On a site whose labels
      // are tasks, an entry naming no model is none.
      // Card GL3 (the 25 December reading of gemini: a model row "Thinking level", the picker's own effort control read once more as a model): a row whose label is the mode's effort label is that control, not a model.
      const modelCheck = m.effort?.label != null && rowKey(e.label) === rowKey(m.effort.label) ? "effort label" : !rules.model.test(e.label) ? "label shape" : rules.names === "description" && names === null && !unnamed ? "name line" : unknown ? "unknown name" : !e.path.every((p) => PLAIN.test(p)) ? "submenu" : models.some((o) => o.label === e.label) ? "duplicate" : null;
      if (modelCheck) {
        dropped.models++;
        droppedRows.push({ kind: "model", mode: allowed.id, label: rowWord(e.label), check: modelCheck, ...(modelCheck === "unknown name" ? { word: names!.length > 30 ? `#${names!.length}` : names! } : {}) });
        continue;
      }
      const state = locked(e.state);
      // Its words on why only on a locked model, and only a plan's or a cap's (card c2); any other words counted.
      const why = typeof e.lockedWhy === "string" && e.lockedWhy.trim() ? (state ? lockedWhyOf(e.lockedWhy, rules.plans) : null) : undefined;
      if (why === null) dropped.lockedWhy!++;
      models.push({ label: e.label, path: [...e.path], names, openrouter: null, state, ...(why ? { lockedWhy: why } : {}) });
    }
    let effort: CatalogEffort | null = null;
    if (m.effort) {
      const ladder = m.effort.kind === "ladder";
      // A ladder's stop is a model of this mode's picker (taken by the site's pattern above, never its router) and one or
      // two effort words after it: "GPT-6 Luna" alone is no stop, though "GPT-6" and "Luna" might read as one.
      const named = new Set(models.filter((x) => x.names !== null).map((x) => x.label));
      const stop = (label: string) =>
        [1, 2].some((n) => {
          const words = label.split(" ");
          return words.length > n && LADDER_EFFORT.test(words.slice(-n).join(" ")) && named.has(words.slice(0, -n).join(" "));
        });
      const values = m.effort.values.filter((v) => (ladder ? stop(v.label) : EFFORT_VALUE.test(v.label)));
      dropped.effort += m.effort.values.length - values.length;
      const label = m.effort.label !== null && PLAIN.test(m.effort.label) ? m.effort.label : null;
      if (m.effort.label !== null && label === null) dropped.effort++;
      const notes: Record<string, string> = {};
      for (const v of values) {
        if (v.note && NOTE.test(v.note)) notes[v.label] = v.note;
        else if (v.note) dropped.effort++;
      }
      // A ladder's stop count is no unnamed slider: one none of whose stops holds is no control.
      const positions = !ladder && values.length === 0 && Number.isInteger(m.effort.positions) && m.effort.positions! > 1 && m.effort.positions! <= 10 ? m.effort.positions : null;
      effort = values.length > 0 || positions !== null ? { label, kind: ladder ? "ladder" : "effort", values: values.map((v) => v.label), positions, notes, ...(allowed.effortModels?.length ? { models: [...allowed.effortModels] } : {}) } : null;
    }
    const tools: CatalogTool[] = [];
    for (const t of m.tools) {
      // An acting tool may sit in a submenu (claude.ai's Plugins, its Connectors until card n1; card k4); the rest only at the top, or in
      // the submenu the site's page shows on some visits (card MT1: gemini's "More tools" holds Deep research and Guided learning on those).
      const listed = rules.tools[t.label];
      const inMore = t.path.length > 0 && SITE_DRIVERS[site].tools.subEntry?.test(t.path.at(-1)!) === true;
      const known = t.path.length === 0 || inMore || (listed && (listed.does === "browser" || listed.does === "connector")) ? listed : undefined;
      if (!known || tools.some((o) => o.label === t.label)) {
        dropped.tools++;
        droppedRows.push({ kind: "tool", mode: allowed.id, label: rowWord(t.label), check: !listed ? "not in the table" : !known ? "submenu" : "duplicate" });
        continue;
      }
      tools.push({ label: t.label, ...known });
    }
    // Its own address only on the site's host, and only when it is not where the page was found.
    const address = m.address && hostOf(m.address) === site && foundPath !== null && pathOf(m.address) !== foundPath ? `${site}${pathOf(m.address)}` : null;
    // The tools on in a temporary chat, as kinds of the fixed list; anything else dropped and counted (card c3).
    const toolsOn: ToolKind[] = [];
    if (Array.isArray(m.toolsOn)) {
      for (const k of m.toolsOn as unknown[]) {
        if (isToolKind(k)) toolsOn.push(k);
        else dropped.toolsOn!++;
      }
    } else if (m.toolsOn !== undefined && m.toolsOn !== null) dropped.toolsOn!++;
    // Card k4: every acting tool carries `on`; a table-listed one the reading did not list is added where the coded read
    // found its kind on (claude.ai's browser connector, which a reading model may leave out of its list).
    for (const [label, entry] of Object.entries(rules.tools)) {
      if (!allowed.long && (entry.does === "browser" || entry.does === "connector") && !entry.long && toolsOn.includes(entry.does) && !tools.some((o) => o.label === label)) tools.push({ label, ...entry });
    }
    for (const tool of tools) if (tool.does === "browser" || tool.does === "connector") tool.on = toolsOn.includes(tool.does);
    // A browser or a connector on by default refuses a tools: [] request; search alone does not (bloomwinnow's
    // acceptSiteSearch). A long mode is refused as long anyway.
    // Card k5: a kind the daemon switches off around a turn (claude.ai's browser connector) refuses nothing.
    const refuses = toolsOn.filter((k) => !(rules.switches ?? []).includes(k));
    const labelsOn = Array.isArray(m.toolsOnLabels) ? (m.toolsOnLabels as unknown[]).filter((l): l is string => typeof l === "string") : [];
    const refusing = !allowed.long && refuses.some((k) => k === "browser" || k === "connector") ? refusingOf(site, allowed.id, "tools", refuses, connectorNames(site, labelsOn)) : null;
    modes.push({
      id: allowed.id,
      label: m.mode,
      via: [...m.via],
      ...(allowed.long ? { long: true as const } : {}),
      temporary: allowed.temporary,
      address,
      models,
      effort,
      tools,
      // A measured fact of the site's table or the reading's word, either sufficing (card c4): chatgpt.com's toggle
      // reads off while it searches, so its page cannot show it.
      ...(allowed.searchAlwaysOn || m.searchAlwaysOn === true ? { searchAlwaysOn: true as const } : {}),
      ...(allowed.makes?.length ? { makes: [...allowed.makes] } : {}),
      ...(allowed.images?.length ? { images: [...allowed.images] } : {}),
      ...(allowed.imagesNote ? { imagesNote: allowed.imagesNote } : {}),
      actionsShown: false,
      ...(refusing ? { refusing } : {}),
    });
  }
  const temporaryChat = reading.temporaryChat && CONTROL_LABEL.test(reading.temporaryChat.label) && TEMPORARY.test(reading.temporaryChat.label) ? { label: reading.temporaryChat.label } : null;
  if (reading.temporaryChat && !temporaryChat) dropped.temporaryChat++;
  // Card or1: each model's id, a mode's unmatched labels and a ladder's ids, from the rows file alone.
  const catalog: SeatCatalog = withRows({ site, readAt, plan, temporaryChat, memory: reading.memory, modes, levels: {} }, { rows: [...(tables.openrouter ?? [])], noRow: [...(tables.noRow ?? [])] });
  for (const [key, choice] of Object.entries(tables.levels?.[site] ?? {})) {
    if (choice && levelHolds(catalog, choice)) catalog.levels[Number(key) as Level] = { ...choice };
  }
  return { catalog, dropped, droppedVia, droppedRows };
}

/**
 * Card CT1: a mode's effort control as another node's catalog carries it, by the rules a reading's is taken by (a ladder's stops also as our own code names them,
 * `ladderName`): null where it has none, undefined where anything of it is not what this site's table takes.
 */
export function carriedEffort(site: SeatSite, mode: Pick<CatalogMode, "id" | "models">, given: unknown): CatalogEffort | null | undefined {
  if (given === null) return null;
  if (!given || typeof given !== "object") return undefined;
  const { label, kind, values, positions, notes } = given as Record<string, unknown>;
  if (!(label === null || (typeof label === "string" && PLAIN.test(label))) || (kind !== "effort" && kind !== "ladder")) return undefined;
  if (!Array.isArray(values) || !values.every((v): v is string => typeof v === "string")) return undefined;
  if (!(positions === null || (Number.isInteger(positions) && (positions as number) > 1 && (positions as number) <= 10))) return undefined;
  if (values.length === 0 && positions === null) return undefined;
  const named = new Set(mode.models.filter((x) => x.names !== null).map((x) => x.label));
  const stop = (v: string, first: boolean) => ladderName(v, named, first) === v || [1, 2].some((n) => {
    const words = v.split(" ");
    return words.length > n && LADDER_EFFORT.test(words.slice(-n).join(" ")) && named.has(words.slice(0, -n).join(" "));
  });
  if (!values.every((v, i) => (kind === "ladder" ? stop(v, i === 0) : EFFORT_VALUE.test(v)))) return undefined;
  if (!notes || typeof notes !== "object" || Array.isArray(notes)) return undefined;
  if (!Object.entries(notes).every(([v, note]) => values.includes(v) && typeof note === "string" && NOTE.test(note))) return undefined;
  const models = SITE_RULES[site].modes.find((m) => m.id === mode.id)?.effortModels;
  return { label, kind, values: [...values], positions: positions as number | null, notes: { ...(notes as Record<string, string>) }, ...(models?.length ? { models: [...models] } : {}) };
}

const isToolKind = (k: unknown): k is ToolKind => typeof k === "string" && (TOOL_KINDS as readonly string[]).includes(k);

/** Our sentence for each kind, of a site's mode (card c3): built here from the site's table's ids, never from a page. */
const REFUSING_SENTENCES: Readonly<Record<UnavailableKind, (where: string, on: readonly ToolKind[], names?: readonly string[]) => string>> = {
  chrome_closed: (where) => `Chrome is not running on the mini, so ${where} cannot be driven now; trying again once it runs can help.`,
  not_in_catalog: (where) => `The catalog as last read does not hold ${where}; trying again will not help until a reading holds it.`,
  locked: (where) => `The model asked for in ${where} is locked on the owner's plan; trying again will not help.`,
  long: (where) => `A seat turn does not drive ${where}, a long harness; trying again will not help.`,
  too_large: (where) => `The input is over the limit of ${where}; a shorter input can help.`,
  tools: (where, on, names = []) =>
    `A request cannot turn off the tools on by default${on.length ? ` (${on.join(", ")}${names.length ? `: ${names.join(", ")}` : ""})` : ""} in ${where}; trying again will not help until the owner turns them off.`,
  not_temporary: (where) => `The site does not offer ${where} in a temporary chat; trying again will not help, so ask for it with an ordinary chat.`,
  not_drivable: (where) => `The controls of ${where} were not found at the last reading; trying again will not help until a reading finds them.`,
};

/**
 * A mode's refusing as the catalog carries it (card c3): the kind and our sentence for it; for `tools`, the kinds on,
 * in TOOL_KINDS's order, any other value left out.
 */
export function refusingOf(site: SeatSite, modeId: string, kind: UnavailableKind, toolsOn: readonly string[] = [], connectors: readonly string[] = []): Refusing {
  if (!(UNAVAILABLE_KINDS as readonly string[]).includes(kind)) throw new TypeError(`no refusal kind "${String(kind)}"`);
  const where = `${site}'s ${modeId} mode`;
  // Every sentence begins with our own words, so a site's or a mode's id never leads one.
  const named = TOOL_KINDS.filter((k) => toolsOn.includes(k));
  const acting = kind === "tools" && named.length > 0 && named.every((k) => k === "browser" || k === "connector");
  // Card CN1: connectors by name, only where a connector kind is on, and only our own names or "another connector": nothing else can enter the words.
  const known = SITE_RULES[site].connectors ?? [];
  const names = kind === "tools" && named.some((k) => k === "browser" || k === "connector") ? connectors.filter((n) => n === OTHER_CONNECTOR || known.includes(n)) : [];
  return { kind, message: REFUSING_SENTENCES[kind](where, named, names), ...(acting ? { unless: "acting" as const } : {}) };
}

/**
 * The catalog with one mode's refusing set, or taken off with null (card c3): a copy, for worker one's reading or a
 * turn's gate. A mode the catalog does not hold leaves it as it was.
 */
export function withRefusing(catalog: SeatCatalog, modeId: string, refusing: { kind: UnavailableKind; toolsOn?: readonly string[]; connectors?: readonly string[] } | null): SeatCatalog {
  return {
    ...catalog,
    modes: catalog.modes.map((m) => {
      if (m.id !== modeId) return m;
      const { refusing: _old, ...mode } = m;
      return refusing ? { ...mode, refusing: refusingOf(catalog.site, m.id, refusing.kind, refusing.toolsOn, refusing.connectors) } : mode;
    }),
  };
}

/**
 * Whether a call in this mode can run in a temporary chat (card c6): its `temporary`, or for a catalog stored before c6,
 * which lacks it, true for a short mode and false for a long one (the manager's ruling).
 */
export function isTemporary(mode: Pick<CatalogMode, "temporary" | "long">): boolean {
  return mode.temporary ?? !mode.long;
}

/** A limit as the catalog carries it: a positive whole number of characters, else none. */
function limitsOf(given: SeatLimits | undefined): SeatLimits | undefined {
  const field = (n: unknown) => (typeof n === "number" && Number.isSafeInteger(n) && n > 0 ? n : undefined);
  const inputChars = field(given?.inputChars);
  const replyChars = field(given?.replyChars);
  return inputChars === undefined && replyChars === undefined ? undefined : { ...(inputChars ? { inputChars } : {}), ...(replyChars ? { replyChars } : {}) };
}

/**
 * The catalog as published (card c2): a copy carrying the config's limits for its site, and each mode's own for the
 * modes it holds; whatever limits it carried before are replaced. Applied where the catalog is published, so a limit
 * the manager writes shows without a fresh reading. Each mode's `takes` (card u2) is set here too, from takesOf.
 */
/**
 * A mode's `takes` as published (card u2, plan 65e29de): the site's chat mode, in the chats a file turn of ours has
 * measured, with our caps; null where none has been measured, so no mode carries `takes` until one has.
 */
export function temporaryTakes(site: string, mode: string, files: readonly { kind: FileKind; mime: string }[]): boolean {
  // A site with no rules has no takes: nothing is taken.
  const takes = takesOf(site as SeatSite, mode);
  if (!takes || !takes.chats.includes("temporary")) return false;
  const mimes: readonly string[] = takes.mimes ?? IMAGE_MIMES;
  return files.every((f) => takes.kinds.includes(f.kind) && (f.kind !== "image" || mimes.includes(f.mime.toLowerCase().split(";")[0]!.trim())));
}

export function takesOf(site: SeatSite, mode: string): SeatTakes | null {
  const files = SITE_RULES[site]?.files;
  if (!files || files.mode !== mode) return null;
  const chats = (["temporary", "ordinary"] as const).filter((c) => (files.measured[c]?.length ?? 0) > 0);
  if (!chats.length) return null;
  // Card f1: the kinds carried in every chat listed, so `takes` says no more than is known.
  const kinds = FILE_KINDS.filter((k) => chats.every((c) => files.measured[c]!.includes(k)));
  const mimes = files.measuredMimes ?? files.mimes;
  // Card V3: only a kind this mode's `takes` lists can be heard.
  const hears = (files.hears ?? []).filter((kind) => kinds.includes(kind));
  const fewer = kinds.includes("image") && IMAGE_MIMES.some((m) => !mimes.includes(m));
  return { kinds, count: files.count, bytes: FILE_CAPS.bytes, chats: [...chats], ...(fewer ? { mimes: [...mimes] } : {}), ...(files.bytesByKind ? { bytesByKind: { ...files.bytesByKind } } : {}), ...(files.videoSeconds ? { videoSeconds: files.videoSeconds } : {}), ...(hears.length ? { hears } : {}), note: TAKES_NOTE };
}

/** Card x4: the most bytes one file of this kind may be on the site's mode: its own cap for the kind, else FILE_CAPS.bytes. */
export function fileCapOf(site: SeatSite, mode: string, kind: FileKind): number {
  const rules = SITE_RULES[site]?.files;
  return (rules && rules.mode === mode ? rules.bytesByKind?.[kind] : undefined) ?? FILE_CAPS.bytes;
}

/** Card x8: the most seconds of video one message takes on the site's mode; 0 where none is set. */
export function videoSecondsOf(site: SeatSite, mode: string): number {
  const rules = SITE_RULES[site]?.files;
  return rules && rules.mode === mode ? (rules.videoSeconds ?? 0) : 0;
}

/** Card x6: the seconds above which a file of this kind is cut into parts on the site's mode; 0 where none is (only gemini's chat video). */
export function cutAboveSOf(site: SeatSite, mode: string, kind: FileKind): number {
  const rules = SITE_RULES[site]?.files;
  return kind === "video" && rules && rules.mode === mode ? (rules.cutAboveS ?? 0) : 0;
}

/** Card x4: the most bytes a request's files may total: FILE_CAPS.total, or the largest cap of a kind it carries where that is more. */
export function totalCapOf(site: SeatSite, mode: string, kinds: readonly FileKind[]): number {
  return kinds.reduce((most, kind) => Math.max(most, fileCapOf(site, mode, kind)), FILE_CAPS.total);
}

/**
 * Card a1 (contract 1.3.19-draft, §5.4): the live config's tables published on a catalog, never stored with it: the
 * mode the owner names as the owner's agentic harness at the site (`seats.agentic`), and the owner's levels (`seats.levels`), each
 * level kept where it holds against the catalog.
 */
export interface PublishRules {
  agentic?: Partial<Record<SeatSite, string>>;
  levels?: LevelTable;
  /** Card ML1: the levels follow their line (src/seats/lines.ts); absent, they are as configured. */
  lines?: SeatLevelLines;
  /** Card or1: the rows file, its matches made again on the stored catalog at publish. */
  openrouter?: OpenRouterFile;
}

/** Card CO2: whether a site's mode takes a grade and a synthesize as an acting request too (claude.ai's chat). */
export function actsWithConnectors(site: string, mode: string): boolean {
  return Object.hasOwn(SITE_RULES, site) && SITE_RULES[site as SeatSite].modes.some((r) => r.id === mode && r.actsWithConnectors === true);
}

export function withLimits(stored: SeatCatalog, table: LimitsTable | null | undefined, rules?: PublishRules): SeatCatalog {
  // Card or1: the rows file's matches made again, as levels are: a stored catalog's may be stale against the file.
  const catalog = rules?.openrouter ? withRows(stored, rules.openrouter) : stored;
  const entry = table?.[catalog.site];
  const { limits: _site, ...rest } = catalog;
  const site = limitsOf(entry);
  const agentic = rules?.agentic?.[catalog.site];
  return {
    ...rest,
    // Card a1: the levels from the live table against this catalog, so config and catalog agree from a restart on,
    // never waiting for a reading; where no table is given, as the reading stored them.
    levels: withProviders(catalog, rules?.levels ? publishedLevels(catalog, rules.levels[catalog.site], rules.lines) : catalog.levels),
    modes: catalog.modes.map((m) => {
      const { limits: _mode, takes: _takes, agentic: _agentic, steps: _steps, actingSteps: _actingSteps, temporaryPicker: _picker, ...mode } = m;
      const own = limitsOf(entry?.modes?.[m.id]);
      const takes = takesOf(catalog.site, m.id);
      // Card r2: which research tool a long start takes, from the site's driver, never from a page.
      const longs = SITE_DRIVERS[catalog.site]?.long ? m.tools.map((t) => (t.does === "research" && t.long && !m.long ? { ...t, takesLong: true as const } : t)) : m.tools;
      // Card w1: a mode the site's table marks as searching on its own is published so before its next reading.
      const searches = SITE_RULES[catalog.site]?.modes.some((r) => r.id === m.id && r.searchAlwaysOn === true) ?? false;
      // Card t1d: a mode the site's table runs only as an acting turn requires acting on all three council steps.
      // Card CO2: so does a mode that acts with the owner's connectors, while one is on; `refusing` stays beside it, for a caller whose requests never act.
      const actsOn = (SITE_RULES[catalog.site]?.modes.some((r) => r.id === m.id && r.actingOnly === true) ?? false) || (m.refusing?.unless === "acting" && actsWithConnectors(catalog.site, m.id));
      // Card a1: `agentic: true` on the one mode the live table names; absent on every other.
      return { ...mode, tools: longs, ...(searches ? { searchAlwaysOn: true } : {}), ...(actsOn ? { actingSteps: ["respond" as const, "grade" as const, "synthesize" as const] } : {}), ...(agentic === m.id ? { agentic: true as const } : {}), ...(temporaryPickerDiffers(catalog.site, m.id) ? { temporaryPicker: null } : {}), ...(own ? { limits: own } : {}), ...(takes ? { takes } : {}) };
    }),
    ...(site ? { limits: site } : {}),
    // Card c1: the site's provider, for every caller the catalog is published to.
    provider: SEAT_PROVIDERS[catalog.site],
    // Front door card F3 (contract §12.2): text only, and one turn at a time on the runner's single lane.
    kinds: ["text"],
    parallel: WEB_PARALLEL,
    parallelBasis: "structural",
  };
}

/**
 * Front door card F3 (contract §12.2): each published level row gains `provider`, the model's vendor, read from the model's OpenRouter id
 * or the name the site gives it (one table, programs/vendors.ts), else the label; a model the table does not know is the site's own provider,
 * since a web seat offers only its maker's models.
 */
function withProviders(catalog: SeatCatalog, levels: SeatCatalog["levels"]): SeatCatalog["levels"] {
  const out: SeatCatalog["levels"] = {};
  for (const [key, choice] of Object.entries(levels) as [string, LevelChoice | undefined][]) {
    if (!choice) continue;
    const model = catalog.modes.find((m) => m.id === choice.mode)?.models.find((m) => m.label === choice.modelLabel);
    const provider = (model?.openrouter ? vendorOf(model.openrouter) : null) ?? (model?.names ? vendorOf(model.names) : null) ?? vendorOf(choice.modelLabel) ?? SEAT_PROVIDERS[catalog.site];
    out[Number(key) as Level] = { ...choice, provider };
  }
  return out;
}

/** The config's `seats.limits` as withLimits takes it: its snake_case fields in the catalog's camelCase. */
export function limitsConfigured(config: Partial<Record<SeatSite, LimitsConfigEntry>> | null | undefined): LimitsTable {
  const fields = (c: { input_chars?: number; reply_chars?: number }): SeatLimits => ({
    ...(c.input_chars !== undefined ? { inputChars: c.input_chars } : {}),
    ...(c.reply_chars !== undefined ? { replyChars: c.reply_chars } : {}),
  });
  const table: LimitsTable = {};
  for (const site of SEAT_SITES) {
    const entry = config?.[site];
    if (!entry) continue;
    table[site] = { ...fields(entry), ...(entry.modes ? { modes: Object.fromEntries(Object.entries(entry.modes).map(([id, m]) => [id, fields(m)])) } : {}) };
  }
  return table;
}

/** The limits a call in this mode meets: the mode's own field by field, else the site's; {} when unmeasured. */
export function limitsFor(catalog: SeatCatalog, modeId: string): SeatLimits {
  const own = catalog.modes.find((m) => m.id === modeId)?.limits;
  const inputChars = own?.inputChars ?? catalog.limits?.inputChars;
  const replyChars = own?.replyChars ?? catalog.limits?.replyChars;
  return { ...(inputChars !== undefined ? { inputChars } : {}), ...(replyChars !== undefined ? { replyChars } : {}) };
}

/**
 * The modes a reading did not leave as it found them (card s4): its picker's selected label, or its effort's value,
 * differing between the reading's start and its end. Worker one's reader refuses a reading with any.
 */
export function notPutBack(reading: Reading): string[] {
  return reading.modes
    .filter((m) => m.modelFound !== m.modelCurrent || (m.effort !== null && m.effort.found !== m.effort.current))
    .map((m) => m.mode);
}

/**
 * A level's choice holds on this reading: its mode, its model there unlocked, its effort a named value of it or none; a
 * ladder's stop only with the site's router as its model.
 */
export function levelHolds(catalog: SeatCatalog, choice: LevelChoice): boolean {
  return levelFailure(catalog, choice) === null;
}

/** Card a1: which part of a level the catalog does not hold: its mode, its model, the model locked, or its effort. */
export function levelFailure(catalog: SeatCatalog, choice: LevelChoice): "mode" | "model" | "locked" | "effort" | null {
  const mode = catalog.modes.find((m) => m.id === choice.mode);
  if (!mode) return "mode";
  const model = mode.models.find((m) => m.label === choice.modelLabel);
  if (!model) return "model";
  if (model.state === "locked") return "locked";
  if (choice.effort === null) return null;
  return (mode.effort?.values.includes(choice.effort) ?? false) && (mode.effort!.kind !== "ladder" || model.names === null) ? null : "effort";
}

/** Card a1: a site's configured levels that hold against its catalog, as published. */
export function publishedLevels(catalog: SeatCatalog, choices: Partial<Record<Level, LevelChoice>> | undefined, lines?: SeatLevelLines): Partial<Record<Level, LevelChoice>> {
  const out: Partial<Record<Level, LevelChoice>> = {};
  // Card ML1: each level as it runs: on the newest version of its line (see src/seats/lines.ts); a level that does not hold as configured is not offered, moved or not.
  const held = Object.fromEntries(Object.entries(choices ?? {}).filter(([, choice]) => choice && levelHolds(catalog, choice)));
  const followed = lines ? lines.followAll(catalog, held) : held;
  for (const [key, choice] of Object.entries(followed)) if (choice) out[Number(key) as Level] = { ...choice, ...(temporaryPickerDiffers(catalog.site, choice.mode) ? { temporary: null } : {}) };
  return out;
}

/** Card SE3a: the words every refusal of a named model, level or effort in a temporary chat whose picker differs carries (the shown sentence leaves out "trying again" for it: see turn.ts). */
export const TEMPORARY_PICKER_WORDS = "in a temporary chat, whose model picker is its own and has not been read";

/** Card SE3a: whether the site's table says this mode's temporary chat shows a model picker that differs from the ordinary chat's (and so a model, level or effort cannot be judged there). */
export function temporaryPickerDiffers(site: SeatSite, modeId: string): boolean {
  return SITE_RULES[site]?.modes.find((m) => m.id === modeId)?.temporaryPickerDiffers === true;
}

/** Card ML1: what publishing and resolving ask of src/seats/lines.ts (SeatLines), by shape, so that this file does not import it. */
export interface SeatLevelLines {
  follow(catalog: SeatCatalog, choice: LevelChoice): LevelChoice;
  followAll(catalog: SeatCatalog, choices: Partial<Record<string, LevelChoice | undefined>>): Record<string, LevelChoice>;
}

/** Card a1: the configured levels that do not hold, by number, and which part failed; [] where all hold. */
export function levelFailures(catalog: SeatCatalog, choices: Partial<Record<Level, LevelChoice>> | undefined): { level: Level; part: "mode" | "model" | "locked" | "effort" }[] {
  const out: { level: Level; part: "mode" | "model" | "locked" | "effort" }[] = [];
  for (const [key, choice] of Object.entries(choices ?? {})) {
    const part = choice ? levelFailure(catalog, choice) : null;
    if (part) out.push({ level: Number(key) as Level, part });
  }
  return out.sort((a, b) => a.level - b.level);
}

/** Card st2e, st2j: the site's effort words, each one word ("Extra" only before another). */
export const EFFORT_WORD = /^(?:low|medium|high|extra|max|instant|light|standard|extended|ultra|minimal)$/i;

/**
 * Card st2e, tightened by st2j (worker three's rv8a: any two list words were taken, "Medium Extended" for one effort): a
 * name's effort as a mode with no router shows it ("Medium", "6.2 Medium", "GPT-6.2" + "Medium"): its last effort word,
 * with "Extra" before it where the page shows one, a word after it dropped; null where it has none.
 */
export function effortTail(name: string): string | null {
  const words = name.replace(/\s+/g, " ").trim().split(" ");
  for (let i = words.length - 1; i >= 0; i--) {
    if (!EFFORT_WORD.test(words[i]!) || /^extra$/i.test(words[i]!)) continue;
    return i > 0 && /^extra$/i.test(words[i - 1]!) ? `${words[i - 1]} ${words[i]}` : words[i]!;
  }
  return null;
}

/**
 * Card st2j (worker three's rv8a): a ladder stop's name as a router-only mode's button shows it: the longest prefix that
 * is a model of the mode (`models`), then exactly one effort word, or "Extra" and one; anything after it dropped. Null
 * where no prefix is a model or no effort word follows it. The reading's stop names and a turn's closed-button check both
 * take it.
 *
 * Card G1b (the first G1 reading, 17 December 2026, refused: chatgpt.com's button shows "6.2 Sol Medium" for the picker's
 * "GPT-6.2 Sol", and "Instant" for the router's first stop): a prefix matches a model of the picker with or without its
 * leading "GPT-" (the name returned keeps the button's own words), and, only where `firstStop` (the ladder's first stop), a
 * single effort word with no model before it is the router's stop. Any other single word is no stop.
 */
export function ladderName(text: string, models: ReadonlySet<string>, firstStop = false): string | null {
  const words = text.replace(/\s+/g, " ").trim().split(" ");
  const held = (model: string) => models.has(model) || models.has(`GPT-${model}`);
  for (let k = words.length - 1; k >= 1; k--) {
    const model = words.slice(0, k).join(" ");
    if (!held(model)) continue;
    const [first, second] = words.slice(k);
    if (first && /^extra$/i.test(first) && second && EFFORT_WORD.test(second) && !/^extra$/i.test(second)) return `${model} ${first} ${second}`;
    if (first && EFFORT_WORD.test(first) && !/^extra$/i.test(first)) return `${model} ${first}`;
    return null;
  }
  return firstStop && words.length === 1 && EFFORT_WORD.test(words[0]!) && !/^extra$/i.test(words[0]!) ? words[0]! : null;
}

/**
 * Card st2i (the 16:47Z reading: Work's shut model button gave a third line, "None", after the model and the effort, read
 * on 24 November and unexplained): a stop's name as a button shows it, its words up to and including the last effort word
 * (`effortTail`'s words); a trailing word after it is never part of the name. With no effort word, the text as it is.
 * The reading's stop names and a turn's closed-button check both take it.
 */
export function stopName(text: string): string {
  const words = text.replace(/\s+/g, " ").trim().split(" ");
  const isWord = (w: string) => /^(?:low|medium|high|extra|max|instant|light|standard|extended|ultra|minimal)$/i.test(w);
  for (let i = words.length - 1; i >= 0; i--) if (isWord(words[i]!)) return words.slice(0, i + 1).join(" ");
  return words.join(" ");
}

/**
 * Card st2k (worker one's measure, 17:49Z: Work's shut button gives innerText lines model | effort | "None", then the whole
 * effort list hidden; `vis`, which takes only text it can see, gave "GPT-6.2 Astra" alone, so turn 265's check failed): a
 * shut model button's stop, from its first three innerText lines, as the reading's stop code keeps them. The one function
 * for the reading's stop names and a turn's shut-button check, so the two cannot disagree.
 */
export function buttonStop(lines: readonly string[], models: ReadonlySet<string>, firstStop = false): string | null {
  // Card st2l (worker three's rv9): the effort is the second line's alone; the hidden effort list's own signature (its
  // first word "Minimal" on line 2, another effort word on line 3) is a list read, never a stop.
  const [model, effort, after] = lines;
  // Card G1b: a button that shows its model and effort on one line ("6.2 Sol Medium", or "Instant" alone) is that line's stop.
  if (model && lines.length === 1) return ladderName(model, models, firstStop);
  if (!model || !effort) return null;
  if (/^minimal$/i.test(effort.trim()) && after && after.trim().split(" ").every((w) => EFFORT_WORD.test(w))) return null;
  return ladderName(`${model} ${effort}`, models, firstStop);
}

/**
 * Card st2j, st2k (the k1c lesson: an unknown label of the owner's is never kept): a button's lines as they may be written
 * down: effort words, a model of the mode, or "None"; any other line as its length.
 */
export function boundLines(lines: readonly string[], known: ReadonlySet<string>): string[] {
  return lines.map((line) => (line === "None" || known.has(line) || line.split(" ").every((w) => EFFORT_WORD.test(w)) ? line : `(${line.length} chars)`));
}
