/**
 * Card NU1: who may answer a question asked in the box on the dashboard, in order: the first that is installed, signed in and not out of its allowance. The order is this
 * table; whoever runs this copy may write another under `ask.order`. It is the same for every copy.
 *
 * claude-code comes first in the form the daemon has long searched with: the web and no other tool. hermes isn't here: its turns spend prepaid credit, which a question
 * box mustn't do by itself. After the programs come the sites of `ASK_SITES` that a person turned on, in their own Chrome (src/ask/in-chrome.ts).
 *
 * **A program stands here only if something other than words keeps it from this computer's files and commands** (card NU2): what a question's answer is read from may be written by
 * anybody, and a page can tell a program to open a file and carry it out in a search. The
 * same page can name an address in the person's own home, so a program that opens addresses from this computer does it through a gate that refuses them (card NU9, src/programs/gate.ts):
 * Claude Code. OpenCode's web fetch goes past a gate to this computer's own addresses, so it answers with its web search alone; Codex hands every address to OpenAI (all measured
 * 26 December 2026). Its adapter says by what (`heldToWeb`, src/programs/types.ts), and no turn of Ask starts without it.
 *
 * **A command line alone doesn't prove it** (26 December 2026). Codex's `apply_patch`, which no switch takes away, reads a file before it refuses to change it, so its answer tells
 * whether a guessed line is in any file the person can read. A row with `unproven` is asked only where something on this computer has proved, for the version there is, that the
 * program is kept from its files; whatever `ask.order` says.
 */
import type { Surface } from "../programs/types.ts";

export const ASKABLE = ["claude-code", "codex", "opencode"] as const;
export type Askable = (typeof ASKABLE)[number];

/**
 * The AI sites a question may go to in the person's own Chrome, once they turned one on. claude.ai isn't one yet: a turn there first sets a switch of the whole account, which only
 * Claude's own driver can put back where that fails; Claude Code answers for the same (paid) account.
 */
export const ASK_SITES = [
  { site: "chatgpt.com", name: "ChatGPT" },
  { site: "gemini.google.com", name: "Gemini" },
] as const;
export type AskSite = (typeof ASK_SITES)[number]["site"];

export interface AskRow {
  surface: Askable & Surface;
  /** The name a person knows it by. */
  name: string;
  /** The command's name, for `host.findProgram`. */
  command: string;
  /** Where to get it. */
  get: string;
  /** The maker's own line that installs it on a Mac or Linux, and what account it needs, where its documentation gives both (read 26 December 2026). */
  install?: { line: string; needs: string };
  /** What a person types once in a terminal to sign in. */
  signIn: string;
  /** Its command that says by its exit code whether somebody is signed in: 0 yes, 1 no. OpenCode has none (`auth list` ends with 0 either way). */
  signInLook?: readonly string[];
  /** The turn's tools, by catalog label (none named is the program's own set), and its permission level: the web, and nothing that writes. */
  tools: readonly string[];
  permission?: string;
  /** One fact to know before using it, shown beside its name and its switch. */
  note?: string;
  /** The switch under `ask` a person sets before it is asked: its web search puts them a question nobody can answer in a turn. */
  needsYes?: "opencode_search";
  /** It is asked only with a proof (`AskDeps.proven`), and this is said of it without one, as the end of "Codex isn't asked: …". */
  unproven?: string;
  /** A look at each version of it is that proof (`AskDeps.opencodeLook`), so it is worth installing. */
  looked?: true;
  /** What is said beside its name while its owner lets their own instructions file go along (`ask.codex_instructions`), and beside the switch. */
  ownFileNote?: string;
  /**
   * Its turns run in a box (src/programs/codex-box.ts) and the look at its version proves the box holds (`AskDeps.codexTools`): without that look it is as `unproven` says. The box
   * leaves the person's instructions file out unless they say yes.
   */
  boxed?: true;
  /**
   * No question of it has been tried with a real sign-in, so it isn't asked whatever its looks say (`AskDeps.tried`); this is said of it, as the end of "Codex isn't asked: …".
   * A look uses a made-up sign-in against a stand-in: that is no proof for the first real question, which could sign the person out. To be taken away once it has been tried.
   */
  untried?: string;
}

export const CODEX_OWN_FILE_NOTE = "Codex sends your own instructions file (AGENTS.md) along with each question.";
export const OPENCODE_NOTE = "OpenCode may search the web; your search words go to the search company TinyFish, on your own TinyFish key if OpenCode has one.";

/**
 * Programs that would be asked if they could be held, shown to a person who has them. Antigravity 1.6.2 reads any file of the person's without asking (measured 26 December 2026: a
 * `read_file` outside its folder at `plan`, no permission request), so no answer of ours holds it.
 */
export const NOT_ASKED = [{ surface: "antigravity", name: "Antigravity", command: "agy", why: "it can't be limited to the web yet, and could read files on this computer" }] as const;

export const ASK_ORDER: readonly AskRow[] = [
  {
    surface: "claude-code",
    name: "Claude Code",
    command: "claude",
    get: "https://code.claude.com/docs/en/setup",
    install: {
      line: "curl -fsSL https://claude.ai/install.sh | bash",
      needs: "It needs a paid Claude plan (Pro, Max, Ultra, Team or Enterprise) or a Console account with credit; the free plan doesn't include it.",
    },
    signIn: "claude auth login",
    signInLook: ["auth", "status"],
    // The two web tools and no other (`--tools=`), so nothing is left that could write or run; without this level the two would wait for a yes nobody can give.
    tools: ["web search", "web fetch"],
    permission: "bypassPermissions",
  },
  {
    surface: "codex",
    name: "Codex",
    command: "codex",
    get: "https://github.com/openai/codex",
    signIn: "codex login",
    signInLook: ["login", "status"],
    // Ask's turn is `webOnly`: no shell and no tool that opens a file (src/programs/codex.ts); the sandbox writes nothing. Its patch tool still reads a file it may not change, so the
    // turn runs where the system refuses it every file but its own.
    tools: ["web search"],
    permission: "read-only",
    ownFileNote: CODEX_OWN_FILE_NOTE,
    unproven: "it can't yet be kept from reading this computer's files",
    boxed: true,
    untried: "it hasn't yet been tried with a real sign-in",
  },
  {
    surface: "opencode",
    name: "OpenCode",
    command: "opencode",
    get: "https://opencode.ai/docs",
    signIn: "opencode auth login",
    tools: ["web"],
    note: OPENCODE_NOTE,
    needsYes: "opencode_search",
    // Proved for each version by the look (src/programs/opencode-tools.ts).
    unproven: "it hasn't yet been shown to be kept from this computer's files",
    looked: true,
  },
];

/** The table in the order the settings give; a program they leave out isn't asked. */
export const orderFrom = (order: readonly Askable[] | undefined): readonly AskRow[] => (order ? order.map((surface) => ASK_ORDER.find((row) => row.surface === surface)!) : ASK_ORDER);
