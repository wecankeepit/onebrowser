/**
 * How the seat runner drives each site's page (card r1, plan 75fd8b2; measured in cards x3, x4 and x5, 11 November
 * 2026): the selectors its snippets use, the temporary chat's control and its sign, the reply's wrapper to strip, and
 * the input's limits. Data, not code: each catalog reading runs the site's `check` snippet against its home page, and a
 * site whose box, send control or model button is not found is refused until a reading finds them again
 * (src/seats/read.ts). A selector marked unmeasured was not seen working by a tool result yet; the reading's check is
 * its first test.
 */
import type { SeatSite, ToolKind } from "./catalog.ts";

export interface SiteDriver {
  site: SeatSite;
  /** A new, empty chat. */
  home: string;
  /** The prompt box (a contenteditable). */
  box: string;
  /** The send control, and the stop control while a reply is generated. */
  send: string;
  stop: string;
  /** Every assistant reply's element; the last is the turn's. */
  reply: string;
  /** A JS expression on the last reply's element `e`: true while it is still being written; null where none is known. */
  streaming: string | null;
  /** The model picker's button, whose text is `by`. */
  modelButton: string;
  /**
   * Card n4: the effort control where it is a control of its own beside the model button (chatgpt.com's, measured
   * 17:56Z, 23 November: data-selected-reasoning-effort, its text the effort), and the plan's label where the page
   * shows one; the reading's labels code reads their text. Absent where not measured.
   */
  effortControl?: string;
  planLabel?: string;
  temporary: {
    /** The control's own label or tooltip, as the readings read it. */
    label: string;
    /** A JS expression, true when a temporary chat is on. Booleans only: no page text leaves the page. */
    on: string;
  };
  /** Text the reply's element carries that is not the reply, stripped in order. */
  wrappers: readonly RegExp[];
  /** The largest piece pasted at once (a margin under what stayed text, x5.2), and the most typed without the helper. */
  pasteLimit: number;
  typeLimit: number;
  /** Selectors not yet seen working by a tool result; the reading's check is their first test. */
  unmeasured: readonly ("box" | "send" | "stop" | "reply" | "modelButton")[];
  /**
   * The modes a seat turn may drive (none runs long), by the catalog's id and the switch position the page shows:
   * the reading checks the selectors again in each (card x6 step b), so a mode is drivable on its own check.
   */
  chatModes: readonly { id: string; label: string }[];
  /**
   * The modes a reading reads that no turn drives (they run long): each has its own check call too (card b1-1), so
   * the reading never edits a code to fit one (the 21:47 gemini reading ran "check in chat" with Task's id).
   */
  otherModes: readonly { id: string; label: string }[];
  /**
   * Where the model button does not show the model (chatgpt.com's Chat shows only the effort word, turn 6), the open
   * picker confirms the selection: how the turn is told to open it. Absent, the button alone confirms it.
   * Card w3: `effortSub` names the picker's entry whose further list holds the effort (gemini's "Thinking level"),
   * hovered before the picker is read; `confirmOnly`, the picker only confirms a selection and is not read for the page
   * as found (gemini, whose button names the model).
   */
  /**
   * Card pk1 (24 November): `always`, the open picker is the page as found, the put-back's target and the judge,
   * whatever the button names (chatgpt.com: after 10:03Z Work's picker read Default at Light while its button still
   * read "GPT-6 Luna High").
   */
  picker?: { open: string; effortSub?: string; confirmOnly?: boolean; always?: boolean };
  /**
   * What the site shows where the reply goes when it has failed (card x6-fix4 (b)): a reply that is short (at most
   * ERROR_REPLY_LINES lines, ERROR_REPLY_CHARS characters) and holds a line that is one of these is the site's error,
   * never an answer; each is tested line by line (card e1: 244's "Sorry, something went wrong. …" sat on a line of its
   * own and the whole-reply test missed it). A model's refusal is a reply and is not listed. Only lines seen in the
   * record or the product's own: chatgpt.com and claude.ai have none known yet.
   */
  errors: readonly RegExp[];
  /**
   * Card k3 (plan 4359fe5): what the site shows where the reply goes when its own tool has stopped to ask the owner
   * (a permission, a confirmation): never an answer, and never answered by us. claude.ai's browser tool, asked to open a
   * page by turn 104 (17:39Z, 12 November), left "Needs your input" there.
   */
  waiting: readonly RegExp[];
  /**
   * The reply's own Copy control, as a turn is told to click it once the reply is read (card r2): its copy is taken
   * in place of the rendered text when it agrees with it. Null where the copy is not taken: chatgpt.com's control
   * wrote nothing to the pasteboard, by a script's click or a real one (n1, 12 November 2026).
   */
  copy: string | null;
  /**
   * An image's own download control in a reply, as the turn is told to click it (card a1); null where the site shows
   * none in the reply (chatgpt.com, unmeasured outside it; claude.ai makes no image).
   */
  download: string | null;
  /**
   * Card f2 (plan 0b0def3): a file's own download control in a reply, not a picture's, as the turn is told to click it.
   * The media read counts these (`downloads`): a link with a `download` attribute, or a link or button whose label
   * or own text says Download, with no counted picture within four levels.
   */
  fileDownload: string;
  /**
   * Card f2: a document the site keeps in a panel beside the reply, with no copy or download of its own in view
   * (gemini's Canvas and its research report, 17 November: "Contents", "Share & Export", "Create", close). Counted as
   * `media.documents` and not brought back; null where none is measured.
   */
  documents: string | null;
  /**
   * Start-and-check (plan e57aee4, the manager's seven limits): where a long run's report is read. `start`: the label of
   * the plan's own start control in the reply (one click, as offered); `report`: the element holding the finished
   * report's text; `first`: the conversation's first user message, checked against the run's input before anything is
   * read; `path`: the shape of a run's conversation path. Null where a long run is refused: chatgpt.com's report is
   * drawn in a cross-origin frame our code cannot read (probes of 20:51Z and 20:59Z, 17 November).
   */
  long: { start: RegExp; report: string; first: string; path: RegExp; sources: string | null; unused: RegExp | null } | null;
  /**
   * Card g4b (plan b0faf97; the probes of 15:14Z to 15:18Z, 18 November): a reply's source chips whose address is not in
   * the page (gemini's: a button opening a small popover that holds that chip's source alone, one anchor, closed by
   * Escape); null where a site's sources are anchors already.
   */
  sourceChips: string | null;
  /**
   * An image's "Copy image" control in a reply, as the turn is told to click it (card a1-2): where a site has one, its
   * image is taken by the pasteboard, not the download folder, and only in the kinds of chat the mode's table `images`
   * names (plan efe474b). `hover`: the control shows on the image when hovered (gemini); else it stands in the reply's
   * row of actions (chatgpt.com, an ordinary chat only). Null where the site shows none (claude.ai makes none).
   */
  copyImage: { control: string; hover: boolean } | null;
  /**
   * The citation chips a site sets inside its reply (card r3): their labels are not the reply's words and are left out of
   * its text, each at its own place, with the space before it. Null where none is measured (claude.ai).
   */
  citations: string | null;
  /**
   * Card w2a (contract 1.3.33-draft, §5.2): the site's own interface set inside its reply element, which is not the
   * answer and is left out of its text at its own place, as a chip is: claude.ai's status block (measured 1 December,
   * turn 290: `[data-cds="TurnStatus"]`, the "Searched the web" row, its icon and its live region). Null where none is
   * marked. Named by the page's own component marks, never by words.
   */
  clutter: string | null;
  /**
   * Card w2a: a `<table>` in the reply is rebuilt as a Markdown pipe table (its cells' text without the chips and the
   * clutter, `|` escaped), not the tab-separated text innerText gives (chatgpt.com, turn 291). False where none is measured.
   */
  tables: boolean;
  /**
   * Card w1: a reply that is only a picture makes no reply element (chatgpt.com's ordinary Work page, 10:21Z, 12 November:
   * 18 polls over five minutes read no reply, the picture whole from the first); its pictures are then looked for in
   * main. False where the site's reply element holds its pictures (gemini's model-response) or it makes none.
   */
  barePictures: boolean;
  /**
   * Card G1 (17 December 2026, worker one's look at chatgpt.com): the site's top product switch ("Switch mode, current mode: <X>"; its menu
   * holds the products, "ChatGPT" and "Codex"). The page opens in the product last used, and only in `wanted` do the model button, the
   * composer and the pickers the driver reads exist, so a turn and a reading switch to it when the page is not in it and put the product back
   * as found. `button` is the switch's selector; the product shown is the aria-label's words after "current mode:". Absent on a site with
   * no such switch.
   */
  product?: { button: string; wanted: string };
  /**
   * Card d2 (plan 18f8aa5): the mode an ordinary new chat opens in, where a turn's selection may switch away from it;
   * null where the chat opens in the mode it is used in. chatgpt.com's ordinary chat opens in Work (05:27Z, 07:27Z,
   * 10:17Z, 14:55Z, 12 November); turn 91's close, asked for Work's label inside a chat switched to Chat, changed Chat's
   * effort instead of switching back.
   */
  ordinaryOpensIn: string | null;
  /**
   * Card n7: the site's new chat opens on the last model chosen anywhere, so a temporary chat's own selection does not
   * outlast what the new chat is set to; the close sets and judges the new chat only and leaves the temporary chat as
   * it is. Absent where not measured, and false where the temporary chat and the new chat keep different states
   * (chatgpt.com).
   */
  newChatFollowsLast?: boolean;
  /**
   * Card w3d: the mode switch (our `found` code's `sw`, the shown pressed buttons and checked radios) is judged at a
   * turn's close against the page as found: chatgpt.com's Chat/Work. Not claude.ai's Claude/Code radios or gemini's
   * Chat/Task, which a turn does not touch.
   */
  switchJudged?: true;
  /**
   * Card t1b (the manager's ruling of 24 November): the line by which the site's own acting tool says in the reply place
   * that it opened a tab ("Opens example.com in a new tab", claude.ai, turn 229); counted on an acting turn, no address.
   */
  newTabStep?: RegExp;
  /**
   * Card t1d (turn 232, 24 November): a mode whose reply place frames the answer, by position: leading lines up to and
   * including the line `head` matches, and a last line `tail` matches (gemini's Task: its step lines, "Gemini said",
   * then the answer, then "Complete").
   */
  frames?: Readonly<Record<string, { head: RegExp; tail: RegExp }>>;
  /**
   * Card e1 (turn 245, 24 November): the site's own step lines that open the reply place before the answer, each whole
   * ("Deciding whether to ask a clarifying question.", claude.ai, twice); taken off by position only, after the wrapper.
   */
  stepLines?: readonly RegExp[];
  /**
   * Card k2 (plan 3f48f12): the site's acting tools (a browser, connectors) can be switched off in a turn's own chat
   * without changing what the next new chat starts with. True for no site yet: claude.ai's browser connector switch is
   * the account's (k1, 16:35Z, 12 November), so turns other than an acting first answer are refused where one is on.
   */
  actingOffPerChat: boolean;
  actingOffForAccount: { name: string; row: RegExp } | null;
  /**
   * Card k6 (plan 4b6abe1): the site's own tool asking which of several connected browsers to use, by its words; an
   * acting turn answers it once with the row holding the daemon's own device id. Null where none is known.
   */
  browserQuestion: { ask: RegExp } | null;
  /**
   * Card m1 (plan 62f387b): the elements that hold the site's own pictures in a reply, where the reply holds others too;
   * null: every picture of 96 px or more is the reply's. gemini's drawn picture is an img in its `single-image` element
   * (12:22Z, 12 November); bloomwinnow's text replies (turns 75, 86, 88) counted a picture with none drawn.
   */
  pictures: string | null;
  /**
   * Card o2 item 4 (plan a3f1a74): the short mark the site shows in a reply's turn, outside its text, when it saved to
   * the owner's memory during that reply; null where it is not known (the first real mark settles each site's
   * wording, nothing of ours asks a site to remember). chatgpt.com's is from its UI as recalled, unverified.
   */
  memorySaved: RegExp | null;
  /**
   * Card f1 (17 November): the element the site draws for each file attached to the box, where neither a picture nor a
   * labelled remove control shows it (gemini's tiles); counted beside those. Null where none is needed.
   */
  attachment: string | null;
  /**
   * Card x1 (plan 35f8cc7): where the site's own file input stands only with a menu open (gemini's "+"), the driver's words
   * for the control that opens it; clicked once, nothing in the menu clicked. Null where the input stands without.
   */
  attachOpen: string | null;
  /**
   * The tools a temporary chat has on (card x7, measured 12 November 2026 by the menu reader): what the turn opens and
   * reads before the input, and how a checked item's label maps to a kind of TOOL_KINDS (unmatched: `other`, or
   * `connector` where the read is a connectors list). `complete` is a label the read must hold to be whole (the list
   * that carries the toggles was open), `completeName` its words in a refusal; null where the menu shows no state at
   * all, as chatgpt.com's "+" menu (plain buttons) does, so nothing there reads as on.
   */
  tools: {
    open: string;
    sub: string | null;
    /**
     * Card C2: a submenu inside `sub`, where the toggles are one level deeper still (claude.ai from 3 December: "Claude in Chrome" is
     * in Plugins > Connectors, measured 14 December). The read opens it too and runs the menu code a third time; absent where the
     * site has no such level, and then the read is the two-level one it always was.
     */
    sub2?: string | null;
    /**
     * Card MT1: where the page shows `sub` on some visits only (gemini, 27 December 2026: its "+" menu is one flat list on one visit and a
     * shorter list with "More tools" on the next, same account): the entry's label. The submenu is opened only where the menu code read this
     * entry; where it did, a read is whole only with that list read too (`moreOf`). Absent where `sub` is always there.
     */
    subEntry?: RegExp;
    /**
     * Card C3 (ruled 14 December 2026: Plaid stays on and turns run with it): row names, matched exactly,
     * that may stand on in a turn without refusing it, on every step. Such a row is still read and still shows as `connector` in
     * the answer's `by.tools`; it is never clicked and never put back. Any other row of the same kind refuses as before.
     */
    tolerated?: readonly string[];
    complete: RegExp | null;
    completeName?: string;
    /**
     * Card G4: the rows the site's list is known to hold, each by a pattern on its label, in order. A turn records which were on the page as a
     * bit mask of the first run (`toolsRowsSeen`, bit n for row n) and how many rows the list has (`toolsRowsKnown`), counts only, so a chat kind
     * that hides a row (the temporary chat's) shows as a missing bit, never as page text.
     */
    knownRows?: readonly RegExp[];
    /**
     * Card n2: where the menu's items are plain buttons in no menu role, a selector for them; the menu code reads the
     * visible ones beside the roles' items. A read is whole only where a run saw a visible item.
     */
    menuItems?: string;
    /**
     * Card t1c: a mode whose own tools menu differs (gemini's Task: uploads only, no "More tools" list, measured 02:03Z,
     * 24 November): its sub-list and closing row, null where it has none; the rest is the site's.
     */
    byMode?: Readonly<Record<string, { sub: string | null; complete: RegExp | null; completeName?: string }>>;
    kinds: readonly (readonly [RegExp, ToolKind])[];
    unmatched: ToolKind;
    /**
     * How a tool turned on shows (card t1): a checked menu item, or a chip beside the prompt box (chatgpt.com, whose
     * menu holds plain buttons); for chips, each tool's chip by its label, a new one against the box's controls before.
     */
    sign: "menu" | "chips";
    chips?: Readonly<Record<string, RegExp>>;
    /** The site's memory as its tools menu shows it (card o1): read apart, never a tool. */
    memory?: RegExp;
  };
  /**
   * What the catalog reading is told of this site (card c1, plan a1b2dfe): its modes and their switches, where its
   * temporary-chat control is, and what it calls memory. The first readings (11 November) missed chatgpt.com's Codex,
   * gemini's tooltip-only temporary-chat icon and its "Personal Intelligence", and named claude.ai's Chat "Claude".
   */
  reading: { modes: string; temporary: string; memory: string };
}

/** The manager's rulings in plan d34cfbb: paste pieces under each site's measured limit, typed only up to 6,000. */
const TYPE_LIMIT = 6_000;

export const SITE_DRIVERS: Readonly<Record<SeatSite, SiteDriver>> = {
  "chatgpt.com": {
    site: "chatgpt.com",
    home: "https://chatgpt.com/",
    // x6b (11 November): one ProseMirror contenteditable in Work ("Work with ChatGPT") and Chat ("Ask ChatGPT");
    // #prompt-textarea in neither.
    box: 'div[contenteditable="true"], #prompt-textarea',
    // x6b: aria "Send" once the box holds text; the send-button test id and "Send prompt" match nothing now.
    send: 'button[aria-label="Send"], button[data-testid="send-button"], button[aria-label="Send prompt"]',
    // x6b: aria "Stop" while the reply is written, gone 4 to 9 s after.
    stop: 'button[aria-label*="Stop"], button[data-testid="stop-button"]',
    // x6b: the reply's text exactly (it starts with the reply), where [data-message-author-role] matches nothing now and
    // the turn's own container carries a 15-character wrapper ahead of it.
    reply: '[data-markdown-text-style="assistant-message"]',
    streaming: null,
    // Card n6 (19:11Z to 19:16Z, 23 November): the "effort control" measured at 17:56Z is this button itself, in Chat
    // and Work alike (one element, aria-label "Select ChatGPT model"); it shows only the effort, and its menu holds the
    // models (the checked one the model) and the effort slider. So no `effortControl`: the labels code reads it once.
    modelButton: 'button[aria-label="Select ChatGPT model"]',
    temporary: { label: "Temporary chat", on: 'location.search.includes("temporary-chat=true")' },
    wrappers: [],
    // Text at 9,750, a chip at 10,000 (x5.2).
    pasteLimit: 9_000,
    typeLimit: TYPE_LIMIT,
    unmeasured: [],
    // Card G1: one mode now, reached through the top product switch ("ChatGPT"); Work and Chat are gone from the page.
    chatModes: [{ id: "chat", label: "ChatGPT" }],
    // Card n3 (17:24Z, 23 November): no "Switch mode" button and no Codex choice or link on the page; Codex left the
    // site, and the reading, told to reach it by that switch, wrote code of its own twice (17:13Z, 17:15Z).
    otherModes: [],
    copy: null,
    download: null,
    // f2: its making turn shows a file card with "Open preview" and "Download file" (17 November).
    fileDownload: 'the file card\'s "Download file" control (a link or button labelled Download, or with a download icon), not an image\'s own',
    documents: null,
    long: null,
    sourceChips: null,
    // Plan efe474b (07:27Z): in an ordinary chat the reply's row of actions has "Copy image" first, and one real click
    // put PNG data (912,408 bytes) on the pasteboard after a short wait; a temporary chat shows no control at all.
    copyImage: { control: 'the icon labelled "Copy image" in the row of actions under the last reply', hover: false },
    // r3 (12 November, 12:28Z): the inline chip is a div[data-pill] (its source label two spans down) in the reply's p.
    // Card w2a (turn 291, 1 December): the chip is `span[data-search-result-target]` (its `a[data-testid=chatgpt-citation]`
    // inside), `[data-pill]` of the older layout kept beside it; its table is a real `<table>` rebuilt as a pipe table.
    citations: '[data-pill],[data-search-result-target]',
    clutter: null,
    tables: true,
    barePictures: true,
    // Card G1: no Chat/Work switch, so a new chat opens in the one mode; the product switch is judged apart (`product`).
    ordinaryOpensIn: null,
    product: { button: 'button[aria-label^="Switch mode"]', wanted: "ChatGPT" },
    actingOffPerChat: false,
    actingOffForAccount: null,
    browserQuestion: null,
    pictures: null,
    memorySaved: /^(?:Memory updated|Updated saved memory)$/i,
    attachment: null,
    attachOpen: null,
    // x7: the "+" menu's entries are plain buttons, no checked state; search is the model's own (searchAlwaysOn).
    // Card n2 (16:50Z and 17:03Z, 23 November): the menu is a div[data-composer-overlay-floating-ui="true"], mounted
    // before the click and shown by it, with no menu role; its 11 items are button[data-list-navigation-item] with no
    // role and no state attribute (the "+" button: aria-expanded, data-state "open", no aria-controls). So it shows no
    // state: the chips stay the sign, and the read is whole where it saw them.
    tools: {
      open: 'the "+" button beside the prompt box',
      sub: null,
      complete: null,
      menuItems: '[data-composer-overlay-floating-ui="true"] button[data-list-navigation-item]',
      kinds: [[/web search/i, "search"], [/deep research/i, "research"], [/image/i, "image"], [/canvas/i, "canvas"], [/chrome|browser|agent/i, "browser"]],
      unmatched: "connector",
      // Unmeasured until (t1)'s first pass: a new control beside the box naming the tool.
      sign: "chips",
      chips: { "Web search": /search/i, "Create image": /image/i },
    },
    // x6p (11 November): the open picker's model items are menuitemradio with aria-checked; the effort is a
    // span[role=slider] (aria-valuenow 0 to 2 for Instant, Medium, High) beside a menuitem showing the effort word.
    picker: { open: 'the model picker, the button labelled "Select ChatGPT model"', always: true },
    switchJudged: true,
    waiting: [],
    errors: [],
    reading: {
      modes:
        'one mode, reached through the product switch at the top, the button whose label begins "Switch mode, current mode:" (its menu holds two products, "ChatGPT" and "Codex"). Read ChatGPT only (via ["ChatGPT"]): never open Codex or read its page. If the page opens in Codex, choose "ChatGPT" in that menu first, and when you are done choose the product back that the page opened in. In ChatGPT the model button is the one labelled "Select ChatGPT model": its menu shows "Select model" (Default, then the named models, and an "Older models" entry that opens a further list: give that list\'s entries too, with their path) and "Power", a slider of five stops that is a ladder (read each stop\'s name one stop at a time, and put the slider back on the stop it was found on)',
      temporary: 'the icon at the top right labelled "Temporary chat"',
      memory: "memory is not shown in a new chat's menus: answer null",
    },
  },
  "gemini.google.com": {
    site: "gemini.google.com",
    home: "https://gemini.google.com/app",
    // Card G3 (15 December 2026, worker one's look, turn 371's "0 of 38"): the composer is a Lexical editor now, a div role="textbox"
    // aria-label "Ask Gemini", data-test-id "prompt-input", no <rich-textarea>, no `ql-editor` (its classes are atomic CSS, never used). The old
    // selector stays last, so a page of either kind reads, and a third wording fails by name ("no element matching the box selector").
    box: 'div[data-test-id="prompt-input"][contenteditable="true"], div[role="textbox"][aria-label="Ask Gemini"][contenteditable="true"], div.ql-editor[contenteditable="true"]',
    // With the box empty no button has "Send" or "Submit" in its aria-label, data-test-id or title (the form holds three: the "+", the model
    // button, "Dictate"); the send control shows with text, so it is proven after the input (card c1), and its absence names the form's buttons.
    send: 'button[aria-label*="Send"], button[aria-label*="Submit"], button[data-test-id*="send"]',
    stop: 'button[aria-label*="Stop"]',
    // Card G4 (15 December 2026, worker one's look at turn 375's page, the reply "READY" never counted): the page has no custom message tags now.
    // The reply is `section[aria-label="Gemini"][data-test-id="model-response"]` (the old `model-response` tag stays in the union), holding the
    // reply's own div and an action bar `div[role="toolbar"][aria-label="Response actions"][data-testid="chat-response-action-bar"]` (Good
    // response, Bad response, Redo, Copy response, Show more options). Turn 375 polled 34 times with 0 replies and timed out on a finished answer.
    reply: 'section[data-test-id="model-response"], model-response',
    // The action bar stands in the reply once it is finished: a reply with no bar is still being written. UNMEASURED: whether the bar shows only at
    // the end (it was read on a finished page only). Where it showed from the start this says "not streaming" at once and the stable-text rule
    // finishes the reply as before; where a finished reply never shows it the turn ends as a timeout whose record says lastStreaming 1.
    streaming: '!e.querySelector(\'[role="toolbar"][aria-label="Response actions"]\')',
    // Card G1 (15 December 2026, worker one's read-only look, 13:09Z): the button's label is now "Selected model: Hydrogen" and its text just
    // "Hydrogen"; until 14 December it began "Open mode picker" and phase 1 read every page blank (turns 367 to 369). Both are matched, the
    // first shown in document order, so the page of either date reads and a third wording fails by name ("no model button"), never blank.
    // Card G3: the button's data-test-id "bard-mode-menu-button" (worker one's look) is a hook that does not depend on its words.
    modelButton: 'button[aria-label^="Selected model"], button[data-test-id="bard-mode-menu-button"], button[aria-label^="Open mode picker"]',
    // Card w3 (21:22Z, 23 November): the button shows the model's name only ("Hydrogen"), never the effort; the picker
    // holds the models (the chosen one checked) and a "Thinking level" entry whose further list holds Low, Medium and
    // High as menuitemradio, the chosen one checked. So an effort is confirmed in the open picker, its submenu hovered.
    picker: { open: 'the model picker, the button whose label begins "Selected model"', effortSub: '"Thinking level"', confirmOnly: true },
    // Card t1b: a Task turn moves its Chat/Task switch; a new chat opens on Chat (measured 01:01Z, 24 November).
    switchJudged: true,
    temporary: { label: "Turn on temporary chat", on: "/Just stopping by\\?/.test(document.body.innerText)" },
    // Card au-a (finding 5): the label as a whole first line of its own, never the first words of a reply ("Gemini said that…").
    wrappers: [/^Gemini said[ \t]*(?:\n\s*|$)/],
    frames: { task: { head: /^Gemini said$/, tail: /^Complete$/ } },
    // Text at 40,000 (x4); a margin under it.
    pasteLimit: 30_000,
    typeLimit: TYPE_LIMIT,
    unmeasured: [],
    chatModes: [{ id: "chat", label: "Chat" }],
    otherModes: [{ id: "task", label: "Task" }],
    // x7: Create image/video/music, Canvas and Guided learning are menuitemcheckbox, aria-checked "false"; no search.
    // Card G2 (15 December 2026, worker one's look of 15:10Z, nothing toggled): the "+" menu is now one list, no "More tools" submenu: Upload files,
    // Add from Drive, "More uploads" (a submenu of uploads: Google Photos, Avatar, Notebooks, Import code), a separator, then eight
    // menuitemcheckbox rows: Search Google, Create images, Create videos, Create music, Canvas, Deep research, Guided learning and
    // Personal Intelligence (a second line, "Labs"). No role switch anywhere. Each row has an icon's name as a text child (the menu code skips it).
    // Card MT1 (27 December 2026, the daemon's own records): there are two "+" menus, and the page changes between them from one visit to the
    // next. The flat one above (a temporary chat: 3 menuitems and 6 checkboxes, `toolsRowsSeen` 95), and one whose top holds a fourth menuitem, "More
    // tools", and 5 checkboxes, Search Google to Canvas (31), with Deep research, Guided learning and Personal Intelligence inside it (the
    // reading of 25 December, 09:22Z; the turn refused at 18:22Z on the 27th).
    tools: {
      open: 'the "+" button beside the prompt box (Upload & tools; its label reads "Open input menu to select tools and upload types")',
      // Opened only where the menu shows it (`subEntry`); in the flat menu nothing is opened and no step is added.
      sub: '"More tools"',
      subEntry: /^\s*more tools\s*$/i,
      // The read is whole only with the list's last-but-one row in it ("Guided learning"; "Personal Intelligence", the last, is the owner's
      // own and may be absent): the menu fills after it opens, and turn 371 read 9 of 11 rows (Canvas was the sixth checkbox) and passed. Said by
      // name when it is missing (toolsUnreadDetail). Card MT1: at the top or inside "More tools", wherever this visit's menu keeps it.
      complete: /^\s*Guided learning\b/,
      completeName: "Guided learning",
      // Card G4: the eight checkboxes of worker one's ordinary-chat look, then "Personal Intelligence" last (turn 374, a temporary chat, read 6 of the 8).
      knownRows: [/^search google\b/i, /^create images?\b/i, /^create videos?\b/i, /^create music\b/i, /^canvas\b/i, /^deep research\b/i, /^guided learning\b/i, /^personal intelligence\b/i],
      byMode: { task: { sub: null, complete: null } },
      // Search Google is a tool a request may name (its kind never refuses a turn: the site's own search, `acceptSiteSearch`).
      kinds: [[/^search\b/i, "search"], [/deep research/i, "research"], [/image|video|music/i, "image"], [/canvas/i, "canvas"]],
      unmatched: "other",
      sign: "menu",
      // "Personal Intelligence" (Labs) was memory until 14 December (a role=switch under "More tools"); it is a menuitemcheckbox in the one
      // list now, read as any tool row (an `other` tool on). Card G2b (ruled 15 December 2026: it stays on): tolerated by
      // its exact label, as claude.ai's Plaid is (card C3): it may stand on in every turn, is never clicked or put back, and shows as an
      // `other` tool in `by.tools`. Any other row on still refuses, by its own name.
      tolerated: ["Personal Intelligence"],
    },
    // t1 (12 November): each image in a reply carries a download control (turns 50, 51, 54).
    download: 'its download control, the button labelled "Download" (or with a download icon) that shows on or beside that image when you hover it',
    fileDownload: 'a link or button labelled "Download" (or with a download icon) in the reply that is not an image\'s own',
    // f2: the panel its Canvas and Deep research report open in, measured by the 17 November probes.
    documents: "immersive-panel",
    // Start-and-check: its Deep research shows a plan with "Start research"; the finished report stands whole in the
    // document panel, open on load (20:51Z, 17 November). Card r2 (probe of 22:36Z, turn 173's run): the panel holds
    // the report body (`structured-content-container`, 3,456 characters, no links), its sources lists
    // (`deep-research-source-lists`, 99 links) and its thinking (104 links), beside its toolbar; the report is the body
    // alone, and its links the sources lists' but the list headed "not used".
    long: { start: /^start research$/i, report: "immersive-panel structured-content-container", first: 'section[data-test-id="user-query"], user-query', path: /^\/app\/[0-9a-f]{8,40}$/, sources: "immersive-panel deep-research-source-lists", unused: /not used/i },
    sourceChips: "source-inline-chip",
    // a1-2 (12 November, 07:16Z): on hover the image shows "Copy image" and "Download full size image"; one real click on
    // Copy image put PNG data (74,950 bytes) on the pasteboard, after a short wait, with a toast and no prompt.
    copyImage: { control: 'its "Copy image" control, which shows on that image when you hover it', hover: true },
    // r3 (12 November, 12:29Z): the inline chip is the custom element source-inline-chip (span.source-title in a
    // button); the copy does not hold its label.
    citations: 'source-inline-chip',
    // Card w2a (turn 292): no element marks gemini's follow-ups, so they stay, as the contract's 1.3.33-draft says.
    // Card G4: the action bar is the reply's last child; its buttons' icon names would read as the reply's last lines.
    clutter: '[role="toolbar"][aria-label="Response actions"]',
    tables: false,
    barePictures: false,
    ordinaryOpensIn: null,
    // Card g5 (24 November): gemini's temporary turns needed the close's second try (223, 236), its ordinary ones did
    // not (226, 228); the new chat is set and judged whatever the temporary chat held, which ends with its tab.
    // levelBefore and levelAfter keep saying whether the new chat followed the last choice.
    newChatFollowsLast: true,
    actingOffPerChat: false,
    actingOffForAccount: null,
    browserQuestion: null,
    pictures: 'single-image img',
    memorySaved: null,
    attachment: "uploader-file-preview",
    attachOpen: 'the "+" button at the left of the prompt box (the one that opens the add menu)',
    // n1 (12 November): a real click gave the reply as markdown, fences kept; a script's click gave nothing.
    copy: 'the button labelled "Copy response" in the row of actions (aria-label "Response actions") under the last reply (the reply\'s own, not a code block\'s copy button)',
    // Turn 11 (11 November): "Something went wrong. Please try your request again." in the reply's place. Card g2 (plan
    // 90fd136): with Create image on, "Normally I can help with things like this, but I don't seem to have access to that
    // content. …" (139 characters) twice running (turns 67, 68), where the same request drew on the next try (turn 69).
    waiting: [],
    // Turn 135 (17 November): two files pasted in one request, the reply place read this line; taken for the answer.
    // Card e1 (turn 244, 10:49Z, 24 November): "Sorry, something went wrong. Please try your request again."
    // Card x5 (plan 2de9a46; turns 325, 327 and 336 were recorded ok): "I seem to be encountering an error. Can I try something else for you?" (69 characters).
    errors: [/^Sorry, something went wrong\b[^\n]{0,120}$/i, /^Something went wrong\b[^\n]{0,120}$/i, /^Normally I can help with things like this, but I don't seem to have access to that content\b[^\n]{0,120}$/i, /^I encountered an error doing what you asked\b[^\n]{0,120}$/i, /^I seem to be encountering an error\b[^\n]{0,120}$/i],
    reading: {
      modes: 'the Chat/Task switch beside the prompt box: read Chat (via ["Chat"]) and Task (via ["Task"]), and put it back as found',
      temporary: 'the icon at the far top right whose tooltip reads "Turn on temporary chat": hover it to read the tooltip; do not click it',
      // Card G2: "Personal Intelligence" is a row of the + menu's one list now, read there as a tool (a turn refuses by name while it is on); it is not read here as memory.
      memory: "memory is not shown apart in a new chat's menus: answer null",
    },
  },
  "claude.ai": {
    site: "claude.ai",
    home: "https://claude.ai/new",
    // Turn 125 (17 November): in an incognito chat the box's label reads "Incognito chat … Write your prompt to Claude",
    // so the label matched nothing there; its test id is the same in both chats.
    box: 'div[contenteditable="true"][data-testid="chat-input"]',
    send: 'button[aria-label="Send message"]',
    stop: 'button[aria-label*="Stop"]',
    reply: "[data-is-streaming]",
    streaming: 'e.getAttribute("data-is-streaming") === "true"',
    // x3 read "Model: Haiku 5.5 Low" from the page; the button's own selector is unmeasured.
    modelButton: 'button[aria-label^="Model"], button[data-testid="model-selector-dropdown"]',
    temporary: { label: "Use incognito", on: "/You.re incognito/.test(document.body.innerText)" },
    // "Claude responded: <the reply's first line>" ahead of the reply, and a time stamp after it (x3; "just now", V5: "2 minutes ago", "8:09 AM").
    // Card au-a (finding 6): each a whole line of its own at the reply's edge: the label line first, the time stamp last
    // ("just now" alone on the last line), never a reply's own closing words ("…it happened just now").
    // Reply tail, a V4 follow-up (turn 386, 16 December): on a long turn the stamp is a relative time ("2 minutes ago") and a clock time ("8:09 AM") on
    // lines of their own, not "just now"; the closing run of whole stamp lines is taken off, each one whole. The clock's space may be
    // U+202F or U+00A0.
    wrappers: [/^Claude responded:[^\n]*\n+/, /(?:\n[ \t]*(?:just now|\d+ (?:seconds?|minutes?|hours?|days?) ago|\d{1,2}:\d{2}[ \t\u202f\u00a0]?[AP]M))+\s*$/i],
    // Text at 3,350, a chip at 3,500 (x5.2).
    pasteLimit: 3_000,
    typeLimit: TYPE_LIMIT,
    unmeasured: [],
    chatModes: [{ id: "chat", label: 'Chat (the page may label it "Claude")' }],
    otherModes: [{ id: "code", label: "Code" }],
    // x7: Research is a menuitemcheckbox in the "+" menu; "Claude in Chrome" one in its submenu, "true". Card n1
    // (measured 16:07Z to 16:14Z, 23 November): the "+" menu has no Connectors entry now; "Claude in Chrome" is the first
    // item of its "Plugins" submenu, and the two items there that open a further submenu hold no checkbox or switch
    // (2 and 7 items, 16:13Z), so the read opens "Plugins" only, and the row itself shows that list was open.
    // Card C1/C2 (14 December; the store from 3 December): the row moved one level down, to "Plugins" > "Connectors" (beside Plaid
    // and "Tool access"), switch on; the read and the switch open both.
    tools: {
      open: 'the "+" button beside the prompt box',
      sub: '"Plugins"',
      sub2: '"Connectors"',
      complete: /^\s*Claude in Chrome\b/,
      completeName: '"Claude in Chrome"',
      kinds: [[/web search/i, "search"], [/research/i, "research"], [/claude in chrome|chrome|browser/i, "browser"]],
      unmatched: "connector",
      tolerated: ["Plaid"],
      sign: "menu",
      memory: /^Memory$/,
    },
    download: null,
    // f2: its temporary chat, asked for a CSV file (20:42Z, 17 November), made none: the rows came in a code block.
    fileDownload: 'a link or button labelled "Download" (or with a download icon) in the reply that is not an image\'s own',
    documents: null,
    long: null,
    sourceChips: null,
    copyImage: null,
    citations: null,
    clutter: '[data-cds="TurnStatus"]',
    tables: false,
    barePictures: false,
    ordinaryOpensIn: null,
    // Card n7: turn 213 (19:42Z, 23 November) found its new chat on Haiku 5.5, the model it had just chosen in its
    // incognito chat (restoreFirst 1), as turns 207 and 208 needed a second try for it: the new chat opens on the last
    // model chosen. So the close sets and judges the new chat only; the incognito chat ends with its tab as it is.
    newChatFollowsLast: true,
    actingOffPerChat: false,
    // Its "Claude in Chrome" connector (k1: the switch is the account's; plan b178424: switched around a turn).
    actingOffForAccount: { name: "Claude in Chrome", row: /^Claude in Chrome$/i },
    // Seen on screen about 20:50Z on 12 November: "Multiple Chrome browsers are connected. Which one should I use…".
    browserQuestion: { ask: /Multiple Chrome browsers are connected/i },
    newTabStep: /^Opens\b.*\bin a new tab\b/i,
    stepLines: [/^Deciding whether to ask a clarifying question\.$/],
    pictures: null,
    memorySaved: null,
    attachment: null,
    attachOpen: null,
    // n1 (12 November): as gemini's.
    copy: 'the icon labelled "Copy" in the row of actions under the last reply (the reply\'s own, not a code block\'s copy button)',
    // Turn 110 (12 November, 21:04Z): an acting turn's reply place read "Asking a question" twice, its own tool
    // asking which browser to use; taken for the answer until this line.
    waiting: [/^Needs your input\b/, /^Asking a question\b/],
    errors: [],
    reading: {
      modes:
        'the switch at the top of the sidebar, two choices (measured 21:42Z, 23 November: a radiogroup whose choices are labelled "Claude" and "Code", shown as icons): read the chat mode as `mode` "Claude" via ["Claude"] and Code via ["Code"] (which may open claude.ai/code), and put it back as found',
      temporary: 'the icon at the top right labelled "Use incognito"',
      memory: '"Memory", in the + menu, is its memory: on or off as its check shows',
    },
  },
};

/** Card MT1: what the runs of the menu code say of a submenu that stands on some visits only. */
export interface MoreRead {
  /** The entry was among the rows: this visit's menu has the submenu. */
  shown: boolean;
  /** Its list was read. */
  read: boolean;
  /** The on/off rows known to be on the menu's top, by label: a click on one needs no submenu. */
  top: string[];
}

/**
 * Card MT1: the submenu of a rule with `subEntry`, by the menu code's runs in order. Its list was read where a later run saw an on/off row the
 * first did not (a submenu of uploads holds none), or where a run already held the rule's closing row after the entry: the driver had both
 * open at once, and the rows after the entry are then not known to be the top's.
 */
export function moreOf(t: Pick<SiteDriver["tools"], "subEntry" | "complete">, runs: readonly (readonly (readonly unknown[])[])[]): MoreRead {
  const label = (item: readonly unknown[]) => String(item[2] ?? "").trim();
  const onOff = (items: readonly (readonly unknown[])[]) => items.filter((item) => item[0] === "menuitemcheckbox" || item[0] === "switch").map(label);
  const first = runs[0] ?? [];
  const entryAt = (items: readonly (readonly unknown[])[]) => (t.subEntry ? items.findIndex((item) => t.subEntry!.test(label(item))) : -1);
  const shown = runs.some((items) => entryAt(items) >= 0);
  if (!shown) return { shown: false, read: false, top: onOff(first) };
  const bothOpen = (items: readonly (readonly unknown[])[]) => entryAt(items) >= 0 && t.complete !== null && onOff(items.slice(entryAt(items) + 1)).some((l) => t.complete!.test(l));
  const added = runs.slice(1).some((items) => onOff(items).some((l) => !onOff(first).includes(l)));
  return { shown, read: added || runs.some(bothOpen), top: onOff(bothOpen(first) ? first.slice(0, entryAt(first)) : first) };
}
