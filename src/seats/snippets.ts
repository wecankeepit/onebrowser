/**
 * The seat runner's snippets and the pure helpers around them (card r1, plan 75fd8b2). A snippet is a fixed
 * javascript_tool code string the runner writes and the model runs verbatim; the stream takes a result only under a
 * use whose code equals one of them, character for character (BrowseRules.snippets). Each returns one JSON object
 * with a `seat` key and nothing but booleans, counts, short labels and checksums — except `box`'s first 80 characters
 * and `reply`'s slice, which are the turn's own text. A tool result is cut at 1,000 characters (`TOOL_CUT`), so a
 * reply is read in slices by number, each short enough to come back whole, and checked whole by length and FNV-1a.
 */
import { randomBytes } from "node:crypto";
import type { SiteDriver } from "./sites.ts";

/** A fresh name for the page's code (card b1): unguessable to the page, so it cannot have set the name first. */
export function pageCodeName(): string {
  return `__s_${randomBytes(4).toString("hex")}`;
}

/** The pieces a reply, a report and a structure were read in before card SE2, characters: still where a text is cut whose pieces all come back whole. */
export const SLICE = 900;
/**
 * Cards SE2 and SE2b: the browser tool cuts a code's answer at 1,000 characters and hands back the rest as "[TRUNCATED: …]", counting the answer as the page
 * returns it, escaped once (read in the extension's own code, 1.0.121 and 1.0.122, 23 December 2026). Turns 396 to 398 (18 December) failed on it.
 */
export const TOOL_CUT = 1_000;
/** Card SE2b: the longest answer the page makes where it cuts by length, a few characters under `TOOL_CUT`. */
export const ANSWER_MAX = 994;
/** Card SE2b: the longest answer of the links read. */
export const LINKS_ANSWER_MAX = 990;
/**
 * Card SE2b (the manager's ruling, 23 December 2026): what the browser tool's safety checks hold back stays held back. We do not get round them, not as a side
 * effect either. The rules are written out in docs/operations.md (cards SE2 and SE2b), read in the extension's code, 1.0.121 and 1.0.122. Both snippets answer
 * "may this be handed on?" alone and never say where to cut; the tool's own checks stand over every answer besides.
 *
 * `HELD`: `held(a)`, the tool's rule for one answer as a whole: `=` together with `;` or `&`. (Its others take an answer that is nothing but a
 * token, a base64 or a hex string, which no JSON object is: `bare`, asked of the old pieces themselves where a text is cut at new places.)
 */
const HELD = 'const held=a=>a.includes("=")&&(a.includes(";")||a.includes("&"));';
const BARE =
  'const bare=a=>/^[\\w-]+[.][\\w-]+[.][\\w-]+$/.test(a)||/^[A-Za-z0-9+/]{20,}={0,2}$/.test(a)||/^[a-f0-9]{32,}$/i.test(a);';
/**
 * `hard(t)`: for a text that is cut at new places only (it could not be read at all before, so to be strict costs nothing that worked). True where the whole
 * text has anything the tool blanks inside an answer, by wider rules than its own: a private key, an authenticator's set-up address, thirteen digits or more in
 * a run, up to six spaces or dashes between any two (a card number, without its checks), a social security number's words with nine digits so grouped, or the value of any filled field of the page (the tool
 * knows the password, card and code fields among them). A new cut could part such a thing so that the tool no longer saw it.
 *
 * `apart(t,L)`: for a text cut where it always was, at `L`: true where one of the four forms, or a filled field's value, lies across a cut, so that no
 * piece has it whole and the tool could not see it. One inside a piece is the tool's to judge, as ever.
 */
const HARD =
  BARE +
  'const nf=t=>t.normalize("NFKC").replace(/[^\\P{C}\\n]/gu,"");' +
  // Thirteen digits in a run, and nine as a social security number has them; the words that name one, on either side of it.
  "const dR=/(?:\\p{Nd}(?:[-+\\p{Z}\\p{Pd}]|%20){0,6}){12,}\\p{Nd}/gu,nR=/\\p{Nd}{3}(?:[\\p{P}\\p{S}\\p{Z}]|%20){0,4}\\p{Nd}{2}(?:[\\p{P}\\p{S}\\p{Z}]|%20){0,4}\\p{Nd}{4}/gu,wR=/ssn|ss#|social[ _-]security|soc(?:ial|[.])? sec/gi;" +
  'const vals=r=>[...r.querySelectorAll("*")].flatMap(e=>[...(e.shadowRoot?vals(e.shadowRoot):[]),...(e.contentDocument?vals(e.contentDocument):[]),...((/^(?:INPUT|TEXTAREA)$/.test(e.tagName)?!/^(?:hidden|checkbox|radio|button|submit|reset|image|file)$/.test(e.type):e.tagName==="SELECT"&&!!e.autocomplete)&&(e.value||"").length>5?[e.value]:[])]);' +
  "const hard=t=>{const w=nf(t);return/-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY|otpauth/i.test(w)||w.search(dR)>=0||w.search(wR)>=0&&w.search(nR)>=0||vals(document).some(v=>t.includes(v))};" +
  'const apart=(t,L)=>{const N=L.map((a,k)=>nf(t.slice(a,L[k+1]))),w=N.join("");let e=0;const B=N.map(x=>e+=x.length);B.pop();' +
  "const over=(a,z)=>B.some(b=>a<b&&b<z),at=r=>[...w.matchAll(r)].map(m=>[m.index,m.index+m[0].length]),W=at(wR);" +
  "return[/-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?:[^]*?-----END (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----|-*(?:\\s*[A-Za-z-]{2,20}: [^\\n]*)*(?:\\s*[A-Za-z0-9+/=]{40,})*)/g,/otpauth(?:-migration)?(?::|%3a)\\S*/gi,dR].some(r=>at(r).some(m=>over(m[0],m[1])))" +
  "||at(nR).some(n=>W.some(m=>Math.max(n[0]-m[1],m[0]-n[1])<=220&&over(Math.min(n[0],m[0]),Math.max(n[1],m[1]))))" +
  "||vals(document).some(v=>{for(let i=t.indexOf(v);i>=0;i=t.indexOf(v,i+1))if(L.some(b=>i<b&&b<i+v.length))return true;return false})};";

const FNV = "let h=2166136261;for(const c of t){h^=c.codePointAt(0);h=Math.imul(h,16777619)>>>0}";
/** The input's canonical form on the page, as `canon` below: line endings and runs of them as one, no-break spaces as spaces, trimmed. */
// No `\u` escape here (the first live turns, 11 November 2026): a model copying the code wrote `\u00a0` as the
// no-break space it stands for (claude.ai's turn 3: 425 characters for 430, parting at the escape), so the code was no
// longer the runner's. String.fromCharCode(160) says the same with plain characters.
const CANON = 'const canon=s=>s.replace(/\\r\\n?/g,"\\n").split(String.fromCharCode(160)).join(" ").replace(/\\n+/g,"\\n").trim();' +
  // Card p1 (12 November): what each site's box changes when the input is pasted, measured by box tests that sent
  // nothing; the gate compares both sides in this one form, counted in code points.
  'const gate=s=>canon(s).normalize("NFC").split("\\n").map(l=>l.replace(/^\\s*(?:[-*+]|\\d+[.)])(?:\\s+|$)/,"")).join("\\n").split("~~").join("").replace(/\\s+/g,"");';

const quote = (selector: string) => JSON.stringify(selector);

/** Card g1 (contract §5.12): the most links an answer carries; `linksTruncated` says when there were more. */
export const LINKS_MAX = 50;
/** Card g1: the most anchors the page code hands back; more on the page also cuts the list. */
export const LINKS_READ = 100;
/**
 * Card g1 (googlong's point 2): the site's own interface and hosts, never a link of the answer's: its own pages (the
 * conversation's address among them), its sign-in and its own help. A bare host covers its subdomains; "host/path"
 * only that path. Its own sign-in and help as known, unmeasured until a searched respond a site reads them.
 */
export const OWN_HOSTS: Readonly<Record<string, readonly string[]>> = {
  "chatgpt.com": ["chatgpt.com", "auth.openai.com", "help.openai.com"],
  "gemini.google.com": ["gemini.google.com", "accounts.google.com", "myaccount.google.com", "policies.google.com", "support.google.com/gemini"],
  "claude.ai": ["claude.ai", "support.anthropic.com", "support.claude.com"],
};

/** The page's functions by name (card b1). */
export type PageFn = "found" | "product" | "check" | "checkIn" | "focus" | "box" | "done" | "replySum" | "reply" | "picked" | "menu" | "labels" | "pick" | "stop" | "tools" | "card" | "shape" | "files" | "attach" | "long" | "reportSum" | "report" | "struct";
/**
 * Which functions a bootstrap defines (card F1, plan c952d55): only those its caller may run, so the model never meets
 * one it may not call. A chatgpt.com reading's bootstrap carried `picked`, and the model called it once the picker
 * was open (two failed readings, 11 November): a refused code. The turn never runs the reading's checks.
 */
export const READING_FNS: readonly PageFn[] = ["product", "check", "checkIn", "menu", "labels", "pick", "stop", "tools"];
/** Start-and-check: the functions only a site whose long run's report can be read defines (card F1's rule). */
export const LONG_FNS: readonly PageFn[] = ["long", "reportSum", "report"];
export const TURN_FNS: readonly PageFn[] = ["found", "focus", "box", "done", "replySum", "reply", "picked", "card", "shape", "long", "reportSum", "report", "struct"];

export interface Snippets {
  /** With a name: the code defining the page's functions under it, run once a page load; null inline. */
  boot: string | null;
  /** The page as found: the box there, the model button's text, the temporary chat's sign, the path, the reply count. */
  found: string;
  /** Card G1: the site's product switch's current product, alone (a reading's own read as found and as left); null code where the site has none. */
  product: string | null;
  /** Which of the site's selectors find their element on the home page (the reading's check). */
  check: string;
  /** The same in one chat-kind mode, its id in the result (card x6 step b). */
  checkIn: (mode: string) => string;
  /** The box focused with the caret at its end. */
  focus: string;
  /** The box's text: its canonical length and FNV-1a, and its first 80 characters. */
  box: string;
  /**
   * Card u2 (plan 65e29de): the files attached in the box's composer, counts only: pictures shown (img elements of 24 px
   * or more where laid out), marks of progress (a progressbar, aria-busy), and the last alert's first 120 characters
   * (role alert or an assertive live region), the site's own words for a refused file, kept for the record.
   */
  files: string;
  /** Card x1: the page's message to the handoff extension, naming the turn's file n by its reference (a code of its own per file). */
  attach: (ref: string, n: number) => string;
  /**
   * Whether a reply is still being written: stop, send, streaming, the reply count; and (card g3) the reply's own
   * download controls and the site's document panels, by mediaCode's own set, so a reply that is only a file or a
   * document is content at the poll.
   */
  done: string;
  /** The last reply's length and FNV-1a. */
  replySum: string;
  /** Card SE2: the k-th slice of the last reply as `replySum` read it (k from 0 to its `n` less one), cut so that its answer comes back whole; the answer says its own offset. */
  reply: (k: number) => string;
  /**
   * Start-and-check: a long run's state as the page shows it, counts and checksums only: the plan's start controls in
   * the last reply, the report element's text length (-1 where there is none), and the first user message's gate form
   * (length, and the checksums of it whole and of its first and last `n` code points, n the run's input's). With the
   * page's path, so that the run's record can name its conversation before the start control is pressed.
   */
  long: (n: number) => string;
  /** Start-and-check: the report's length and FNV-1a, kept for the slices. */
  reportSum: string;
  /** Start-and-check: the k-th slice of the report as `reportSum` read it, cut as the reply is (card SE2b). */
  report: (k: number) => string;
  /**
   * Card g1 (contract §5.12; the copy faults of turns 147, 149 and 150): the last reply's anchors as the page gives them,
   * standalone and run only on a links request: at most LINKS_READ, each `[href, its text folded, cut to 200]`, and how
   * many there were. Plain on purpose, nothing a copy could "tidy": the filtering is the runner's (linksFrom).
   */
  linksCode: string;
  /** Card SE2b: the k-th answer of the same read, where the first says there are more (`n`); `linksCode` is the first. */
  linksPart: (k: number) => string;
  /** Start-and-check: the same read over a long run's report (its element as the site's `long` rule names it). */
  reportLinksCode: string;
  reportLinksPart: (k: number) => string;
  /**
   * With the model picker open, where the button does not show the model: the checked items' labels, the menu items'
   * labels and the effort slider's position (labels and numbers only). Null where the site needs none.
   */
  picked: string | null;
  /**
   * The open menu's entries (card F4): each item's role, its checked state (aria-checked, aria-selected, data-state, or
   * a switch or checkbox inside it), its label (its first line, or its aria-label) and the rest of its lines (card F6:
   * gemini's "Quick answers" over "3.5 Flash-Lite" read as one label emptied its catalog), each cut to 60 characters,
   * at most 60 items. Labels and states only; `steady` where two looks a short wait apart found the same count (card
   * n1), and a read is whole only then. A
   * chatgpt.com reading wrote its own code for this twice (11 and 12 November): it is the runner's own now.
   */
  menu: string;
  /** The same reader as one standalone script, needing no bootstrap (card x7: the turn's tools read). */
  menuCode: string;
  /**
   * Card w3: a mode's open model picker as our code reads it, for the reading's put-back: its shown checked items
   * (first line, cut to 40) and its shown slider's stop; the mode's id in the result. Run as found and at the end.
   * Card w3b: and the mode switch, the shown pressed buttons and checked radios (chatgpt.com's Chat/Work, gemini's
   * Chat/Task, claude.ai's Claude/Code, measured 21:40Z to 21:42Z), each by its text or aria-label, cut to 20.
   */
  pick: (mode: string) => string;
  /**
   * Card st2 (st1's measure, 24 November: chatgpt.com's Work slider is a ladder, each stop a model and an effort, its
   * own line naming the effort alone): a slider stop as our code reads it, by its mode: with the picker open the slider's
   * place and its own "N of N" line; with it closed the model button's lines, the stop's whole name.
   */
  stop: (mode: string) => string;
  /** Card k1: the standing card as our code reads it, never clicked. */
  card: string;
  /** Card k1b: the controls between the last reply's top and the composer, with whether each is in the card found. */
  shape: string;
  /** Card w3d: the tools menu's reading (the menu code's) tagged with the mode it was read in; awaited. */
  tools: (mode: string) => string;
  /**
   * Card n4: the labels a reading is asked for outside an open menu, by the driver's selectors: the model button's, the
   * effort control's and the plan's shown text, each cut to 60; null where the page shows none or the driver names none.
   */
  labels: string;
  /**
   * Card n2: the tab's host and whether the site's prompt box is there, read by our code where the driver's answer
   * names a sign-in, so `auth_required` rests on the page. A host only, never page text. Card GS1: and what may stand on
   * the page beside the box, as yes or no: `ask` a shown "Sign in", "Log in", "Sign up" or "Continue with Google" control (gemini signed out keeps its box),
   * `dlg` a dialog, `chk` a verification check's frame.
   */
  signCode: string;
  /**
   * The controls beside the prompt box (card t1): each button's aria label and first line of text, cut to 40, at most
   * 30, and its aria-pressed; where a site shows a tool on as a chip in the composer rather than a checked menu item.
   */
  chipsCode: string;
  /**
   * Card q1c (turns 259 and 263: claude.ai's options card is a question carousel, its choices numbered buttons with their
   * text on a second line, beside "Previous question", "Next question", "Minimize" and "Skip"): read-only, standalone,
   * never in the bootstrap. Confined as the card shape is (k1b, c857023): in `main` only, never a nav, an aside or a
   * navigation role. Card q1d (worker three's rv10: the block could climb to the whole thread and take the owner's
   * earlier prompt): only the numbered buttons and header after the last reply's element in document order, never inside
   * it; their nearest common ancestor dropped whole where it is main, holds the reply or a navigation, or is not within
   * the reply's own column (left and right, 1 px; card q1f: 24 px, turn 272's card standing 10 to 16 px wider than its
   * reply). Card q1f also anchors the block on the buttons after the reply labelled exactly "Previous question" or "Next
   * question" (card q1g: the nearest one, never every one, and never "Skip", which only counts), drops a block holding the site's prompt box, and says every drop reason it found (`why`) with
   * the overhang in whole px (`over`). Card q1g: a choice whose button or a sibling holds an editable field keeps its
   * number with no text, counted (`free`). Fail closed: a lost read, never a leak. Card q1e: no text is taken
   * inside or around the composer's box (contenteditable, a textbox role, a textarea or an input: the owner's draft); and
   * where no numbered button stands after the reply but the reply holds some, the count form (`inReply`), no text.
   * Gives the question's text (cut to 200), each choice's number and text (both lines, or the text beside the button,
   * cut to 120, at most 8), Skip shown, Previous/Next (1 enabled, 0 disabled, -1 absent) and a count line ("1 of 3").
   * The texts are the turn's own, held in its memory only: never an event, a record or a log.
   */
  carouselCode: string;
  /** The last reply's media (card t1): images of at least 96 by 96 pixels and download controls, counts only. */
  mediaCode: string;
  /** Card f3: download control n of the set mediaCode counts, scrolled into view and marked "ob-file-n" for find. */
  fileMark: (n: number) => string;
  /** Card g4b: the last reply's source chips, each one's visible site name (cut to 60), in order. */
  chipsList: string;
  /** Card g4b: source chip n of the last reply, its button scrolled into view and marked "ob-chip-n" for find. */
  chipMark: (n: number) => string;
  /**
   * Card wk1c (the manager's ruling (c), 24 November): a mark's label put back as it was, by our code, straight after its
   * click: the marked element and its own label are kept in a map of our page code's (`__obMarks`), never in the page.
   */
  unmark: (tag: string) => string;
  /**
   * Card g4b: the popover a chip opened, read: whether one stands, its external anchors (address and text), and whether
   * it holds anything else a chip's popover does not (a field, a frame, or not exactly one source).
   */
  popover: string;
  /**
   * Card o2 item 4 (plan a3f1a74): in the last reply's own turn block (the reply and up to four ancestors that hold no
   * other reply), outside the reply's text, the short elements (40 characters at most) that match the site's
   * memory-saved mark, counted; and the first other short one holding "memory" or "saved", as an unknown mark.
   */
  memoryCode: string;
  /**
   * Card w2a: a slice of the last reply element's structure, for a local probe never in a client's reach (the runner asks
   * only where a local file arms the turn): per element its tag, class tokens, data-*, aria-* (not labels), role, type
   * and slot values that are no URL, its child count and, for a leaf, its text's length. No text, no href or src, nothing
   * with a colon, slash, query or fragment (such a value is counted, never returned). Built with the first slice, trimmed by
   * depth and by node count, and read in slices as the reply is.
   */
  struct: (k: number) => string;
}

/**
 * The page's code (card b1, plan 94b505d): every function's source once, over a few shared helpers. With a `name`, the
 * snippets are short calls on `window[name]`, which `boot` defines once a page load, frozen and not configurable, so
 * the model copies the long code once a page instead of every reading (three copy faults on 11 November). A call on a
 * page loaded anew, where `boot` has not run, answers {seat:"missing"}: the turn runs `boot` and the call again.
 * Without a name, each snippet is the same source run inline (the jsdom tests, and any one-off reading).
 *
 * What stays trusted is unchanged: the functions run in the page with its own document, JSON and querySelector, as the
 * inline snippets did. A frozen object under a random name stops the page replacing them, not overriding the
 * built-ins they call; the page's text is untrusted either way and is never obeyed.
 */
/**
 * The open menu reader (cards F4, F6): needs none of the shared helpers, so the turn runs it standalone (card x7) and
 * keeps it out of its bootstrap, whose length is what the model miscopies (F3).
 */
// Card k3 (12 November, 17:19Z): claude.ai's menu items begin with an invisible first line (no letter or digit, and no
// whitespace to \s), which the label took, leaving "" and the item's text in `more`; so its `complete` label, its memory
// and its tools went unseen (turn 101). A label is the first line that holds a letter or digit.
// Card n1 (23 November): claude.ai's "+" menu fills after it opens (turn 192 read 8 items, turn 195 read 5), so the code
// looks again after MENU_WAIT_MS, up to MENU_LOOKS looks in all, and `steady` says two looks in a row found the same
// count of items; a reading is whole only where it is. The code returns a promise, which the browser tool returns as
// "{}" unless the code awaits it (16:17Z), so the menu's calls begin with "await" (the tool takes a top-level await).
/**
 * Card G2 (15 December 2026, worker one's look at gemini's "+" menu and model picker): each row now carries an icon's NAME as a text child
 * ("search", "movie", "canvas", "attach_file", "more_horiz", "check_small", "keyboard_arrow_right"), the rows' innerText then reading
 * "search\nSearch Google", so a label taken as the first line read the icon, never the row. Page-side, an icon line is a snake_case token
 * with an underscore, anywhere in the row, or a lone lowercase word standing first before a further line (a ligature of one word); a row
 * of nothing but such lines keeps them. The label readers (the menu code's, the picker's) filter their lines through it.
 */
export const ICON_JS = 'const ICON_FILTER=t=>{const u=t.filter(x=>!/^[a-z][a-z0-9]*(_[a-z0-9]+)+$/.test(x));const v=u.length>1&&/^[a-z]+$/.test(u[0])?u.slice(1):u;return v.length?v:t};';
/** The same rule on the runner's side, for lines a snippet returned unfiltered (a result from an older snippet, or a line joined after the cut). */
export function withoutIconLines(lines: readonly string[]): string[] {
  const u = lines.filter((x) => !/^[a-z][a-z0-9]*(_[a-z0-9]+)+$/.test(x));
  const v = u.length > 1 && /^[a-z]+$/.test(u[0]!) ? u.slice(1) : u;
  return v.length ? v : [...lines];
}
export const MENU_WAIT_MS = 400;
// Card G3 (turn 371): gemini's "+" menu read 9 of its 11 rows and was called steady, two equal looks 400 ms apart on a list still rendering its
// last rows. A menu is steady after MENU_EQUAL_LOOKS looks in a row of the same count (three: two equal comparisons), up to MENU_LOOKS looks.
export const MENU_EQUAL_LOOKS = 3;
export const MENU_LOOKS = 6;
// Card n2 (23 November): only a visible item is read (a box on the page and not visibility: hidden): chatgpt.com keeps
// 37 hidden menus mounted, 17 items in them and 6 checked, which the read took for tools on (turns 191 and 197). Where
// the site's "+" menu is plain buttons in no menu role (chatgpt.com since then, measured 17:03Z), the site's driver
// names its items (`tools.menuItems`), read beside the roles' items, visible ones only; an item's role is then its tag.
// `items` is that selector, quoted, or null.
// Card C5 (14 December 2026, turn 362): a row's label is its first text line, except a lone initial of one or two characters (an
// avatar: claude.ai's Plaid row read "P"), where it is the next non-empty line; a short label with no further line stays itself.
const menuFn = (items: string | null): string => `async()=>{${ICON_JS}const vis=e=>e.getClientRects().length>0&&getComputedStyle(e).visibility!=="hidden";const look=()=>{const A=[...document.querySelectorAll('[role^="menuitem"],[role="option"],[role="menu"] [role="switch"],[role="dialog"] [role="switch"]')].filter(e=>e.getAttribute("role")!=="switch"||!e.parentElement.closest('[role^="menuitem"]'));${items ? `for(const b of document.querySelectorAll(${items}))if(!A.includes(b))A.push(b);` : ""}return A.filter(vis)};let L=look(),steady=false,eq=0;for(let i=1;i<${MENU_LOOKS}&&!steady;i++){await new Promise(r=>setTimeout(r,${MENU_WAIT_MS}));const M=look();eq=M.length===L.length?eq+1:0;steady=eq>=${MENU_EQUAL_LOOKS-1};L=M}L=L.slice(0,60);const st=e=>{const a=e.getAttribute("aria-checked")||e.getAttribute("aria-selected");if(a)return a;const k=e.querySelector('[role="switch"],[role="checkbox"],input[type="checkbox"]');if(k)return k.getAttribute("aria-checked")||(k.checked?"true":"false");return e.getAttribute("data-state")};const ln=e=>{const t=ICON_FILTER((e.innerText||"").split(/\\n+/).map(x=>x.replace(/\\p{Cf}/gu,"").replace(/\\s+/g," ").trim()).filter(x=>/[\\p{L}\\p{N}]/u.test(x)));if(!t.length)return [(e.getAttribute("aria-label")||"").replace(/\\p{Cf}/gu,"").trim().slice(0,60),""];const o=t.length>1&&t[0].length<=2?1:0;return [t[o].slice(0,60),t.slice(o+1).join(" ").slice(0,60)]};return JSON.stringify({seat:"menu",items:L.map(e=>{const [l,m]=ln(e);return [e.getAttribute("role")||e.tagName.toLowerCase(),st(e),l,m]}),steady})}`;

/**
 * The answer's links from what linksCode read (card g1; contract §5.12, googlong's four points), in the runner where no
 * copy can change it: http(s) only; `url` the destination (a google.<tld>/url wrapper's own `q` or `url` target where it holds
 * an http(s) one, else the address as the page gives it, query left as found); none of the site's own hosts
 * (OWN_HOSTS: a bare host with its subdomains, "host/path" that path only); no duplicates, the first kept; `label` as
 * shown; at most LINKS_MAX, `cut` when more survive or the page held more than LINKS_READ anchors.
 */
/**
 * Card g4b's follow-up (turn 190, 18 November): a link's text-fragment directive (`#:~:text=…`, Google's highlight
 * hint, not the page's address) dropped, so one page is one address; any other fragment is kept as it was.
 */
export function withoutTextFragment(href: string): string {
  const at = href.indexOf(":~:");
  const hash = href.indexOf("#");
  if (at < 0 || hash < 0 || at < hash) return href;
  const kept = href.slice(0, at);
  return kept.endsWith("#") ? kept.slice(0, -1) : kept;
}

export function linksFrom(site: string, items: readonly (readonly [string, string])[], count: number): { items: { url: string; label: string }[]; cut: boolean } {
  const own = OWN_HOSTS[site] ?? [];
  const isOwn = (url: URL): boolean =>
    own.some((entry) => {
      const slash = entry.indexOf("/");
      const host = slash < 0 ? entry : entry.slice(0, slash);
      const onHost = url.hostname === host || url.hostname.endsWith(`.${host}`);
      return onHost && (slash < 0 || url.pathname.startsWith(entry.slice(slash)));
    });
  const destination = (href: string): string => {
    const url = new URL(href);
    if (!/(^|\.)google\.[a-z.]+$/.test(url.hostname) || url.pathname !== "/url") return href;
    const target = url.searchParams.get("q") ?? url.searchParams.get("url");
    return target && /^https?:/.test(target) && URL.canParse(target) ? target : href;
  };
  const seen = new Set<string>();
  const out: { url: string; label: string }[] = [];
  let cut = count > LINKS_READ;
  for (const [href, label] of items) {
    if (!URL.canParse(href)) continue;
    const parsed = new URL(href);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") continue;
    const url = withoutTextFragment(destination(href));
    if (isOwn(new URL(url))) continue;
    if (seen.has(url)) continue;
    seen.add(url);
    if (out.length >= LINKS_MAX) {
      cut = true;
      break;
    }
    // An icon font's private-use glyphs are no text (turn 154: claude.ai's citation chips ended "Wikipedia \uE015"),
    // as stripWrapper drops them from the reply.
    out.push({ url, label: label.replace(/[\uE000-\uF8FF]/g, "").replace(/\s+/g, " ").trim().slice(0, 200) });
  }
  return { items: out, cut };
}

export function snippetsFor(site: SiteDriver, name?: string, uses?: readonly PageFn[]): Snippets {
  const cuts = !uses || uses.some((f) => f === "replySum" || f === "reportSum" || f === "struct");
  const R = quote(site.reply);
  // Card q1f: the site's own prompt box, which no carousel block may hold.
  const BX = quote(site.box);
  const helpers =
    // Card n4 (23 November): the first shown match, never a hidden one (as n2 gave the menus): chatgpt.com keeps hidden
    // copies of its controls mounted. The box's form is its nearest form ancestor, however far up (chatgpt.com's is 15
    // levels up, measured 17:56Z), else its sixth ancestor as before.
    `const shown=e=>e.getClientRects().length>0&&getComputedStyle(e).visibility!=="hidden";const q=s=>{for(const e of document.querySelectorAll(s))if(shown(e))return e;return null};const formOf=b=>{if(!b)return null;const g=b.closest("form");if(g)return g;let f=b;for(let i=0;i<6&&f.parentElement;i++)f=f.parentElement;return f};` +
    `const last=()=>{const a=document.querySelectorAll(${R});return a[a.length-1]||null};` +
    `const lab=e=>e?(e.innerText||e.getAttribute("aria-label")||"").replace(/\\s+/g," ").trim().slice(0,80):null;` +
    // The visible text only (card d1: chatgpt.com's model button carries a hidden list, "GPT-6 Astra Medium None Minimal
    // Light …"); where nothing is laid out (jsdom), the text as before.
    `const vis=e=>{if(!e)return null;const w=document.createTreeWalker(e,4);const o=[];let n;while((n=w.nextNode())){const p=n.parentElement;const r=p?p.getBoundingClientRect():null;const t=(n.textContent||"").trim();const st=p?getComputedStyle(p):null;if(t&&r&&r.width>1&&r.height>1&&!p.closest('select,option,[aria-hidden="true"],[hidden]')&&st&&st.visibility!=="hidden"&&st.opacity!=="0")o.push(t)}return o.length?o.join(" ").replace(/\\s+/g," ").slice(0,80):lab(e)};` +
    `const fnv=t=>{${FNV}return h};` +
    // The reply as `replySum` last read it (card F5): the slices read this, so a page that changes the reply's element
    // after it ends (claude.ai's 40,000-character reply, 12 November) cannot part the slices from the sum.
    `let snap=null;let stree="",sn=0,sw=0;` +
    // Cards SE2, SE2b: where each slice of a text starts. `A` makes the answer a slice goes back in. A text whose pieces of SLICE characters all come back whole is
    // cut there, as before SE2, so what was read then is read now; only a text that has a longer one (quotes, line breaks: two characters in JSON; a control
    // character or half a pair: six) is cut where the next character would pass ANSWER_MAX. Never inside a surrogate pair. No slice at all for a text of which a
    // piece would have been withheld (`HELD`), nor for one cut at new places that holds anything the tool holds back (`HARD`, and `bare` of its old pieces), nor for one cut where it always was with such a form across a cut (`apart`). Cached for the text; the sums count the slices (`n`), `give` returns the k-th.
    HELD +
    // The readings of a site read no reply: their page code goes without it.
    (cuts ? HARD : "") +
    `let cT=null,cA=null,cL=[];const cut=(t,A)=>{if(cT===t&&cA===A)return cL;const z=t.length,L=[0];const P=[];let h=false,f=true;` +
    `for(let i=0;i<z;i+=${SLICE}){const p=t.slice(i,i+${SLICE}),a=A(i,p,z);if(held(a))h=true;P.push(p);if(a.length>${TOOL_CUT})f=false;if(i)L.push((t.charCodeAt(i-1)&0xfc00)===0xd800&&(t.charCodeAt(i)&0xfc00)===0xdc00?i-1:i)}` +
    `if(!f){if(hard(t)||P.some(bare))h=true;L.length=1;const b=${ANSWER_MAX}-A(z,"",z).length;let w=0,i=0;for(const c of t){const x=JSON.stringify(c).length-2;if(w+x>b){L.push(i);w=0}w+=x;i+=c.length}}else if(apart(t,L))h=true;` +
    `cT=t;cA=A;return cL=h?[]:L};` +
    `const give=(t,A,k)=>{const L=cut(t,A),a=L[k];return a===undefined?A(-1,"",t.length):A(a,t.slice(a,k+1<L.length?L[k+1]:t.length),t.length)};` +
    `const aR=(o,p,z)=>JSON.stringify({seat:"reply",offset:o,len:z,part:p}),aP=(o,p,z)=>JSON.stringify({seat:"report",offset:o,len:z,part:p}),aS=(o,p,z)=>JSON.stringify({seat:"structure",offset:o,len:z,part:p,nodes:sn,withheld:sw});` +
    // Start-and-check: the report as `reportSum` last read it, for its slices.
    `let rsnap=null;` +
    // Card ph2 (the manager's ruling, 24 November): the block the card code found, kept in our page code's own state for
    // the shape read, never written into the site's page (k1b had marked it with an attribute).
    `let ocard=null;` +
    // The reply's text without its citation chips' labels (card r3), with the one space before each; a label not found
    // where it should be is left. Card au-a (finding 4): each cut at the chip's own place, never at the first matching
    // word: the label's occurrences in the reply's text before the chip element (a Range, spaces aside) say which
    // occurrence in the read text is the chip's ("Reuters reported … [Reuters]" keeps the prose's word). Nothing on the
    // page is changed. A cut that would overlap one already made is skipped: a defence for a page whose rendered text
    // and its element text disagree, which no fixture of ours reaches.
    `const C=${site.citations ? quote(site.citations) : "null"},K=${site.clutter ? quote(site.clutter) : "null"},TB=${site.tables ? "true" : "false"};` +
    // Card w2a: cuts are [start, length, replacement]: the chips and the site's clutter (replaced by nothing), and each
    // table rebuilt as a Markdown pipe table. A chip or clutter element inside a table is the table's: its cells are
    // read without them where the table is rebuilt.
    `const plain=e=>{let t=e.innerText||"";const Z=[C,K].filter(Boolean).join(",");const tb=TB?[...e.querySelectorAll("table")]:[];if(!Z&&!tb.length)return t;const s=x=>x.replace(/\\s+/g,""),cuts=[];const at=(c,w)=>{const r=document.createRange();r.setStart(e,0);r.setEndBefore(c);const b=s(r.toString()),v=s(w);let n=0;for(let j=b.indexOf(v);j>=0;j=b.indexOf(v,j+1))n++;let i=-1;for(let m=0;m<=n&&(i=t.indexOf(w,i+1))>=0;m++);return i};` +
    `const cell=c=>{let x="";const k=document.createTreeWalker(c,4);let n;while((n=k.nextNode())){const p=n.parentElement;if(Z&&p&&p.closest(Z))continue;x+=n.textContent}return x.replace(/\\s+/g," ").trim().replace(/\\|/g,"\\\\|")};` +
    `const md=h=>{const R=[...h.rows].map(r=>[...r.cells].map(cell));if(!R.length)return null;const m=Math.max(...R.map(r=>r.length));const f=r=>"| "+[...r,...Array(m-r.length).fill("")].join(" | ")+" |";return[f(R[0]),f(Array(m).fill("---")),...R.slice(1).map(f)].join("\\n")};` +
    `const dn=new Set();for(const h of tb){const w=(h.innerText||"").trim(),o=w?md(h):null;if(!o)continue;const i=at(h,w);if(i>=0){cuts.push([i,w.length,o]);dn.add(h)}}` +
    `if(Z)for(const c of e.querySelectorAll(Z)){const th=c.closest("table");if(th&&dn.has(th))continue;const w=(c.innerText||"").trim();if(!w)continue;const i=at(c,w);if(i>=0)cuts.push([i,w.length,""])}` +
    // An element alone on its lines goes with the line breaks around it, leaving the larger of the two runs (none at an
    // end of the text); a chip after a space takes that space, as before.
    `let z=Infinity;for(const[i,l,o]of cuts.sort((x,y)=>y[0]-x[0])){if(i+l>z)continue;let a=i,b=i+l,r=o;if(!o){if(a>0&&t[a-1]===" ")a--;else{let p=0,q=0;while(a-p>0&&t[a-p-1]==="\\n")p++;while(t[b+q]==="\\n")q++;if(a-p===0){a-=p;b+=q}else if(p>0&&(q>0||b>=t.length)){r=b>=t.length?"":"\\n".repeat(Math.max(p,q));a-=p;b+=q}}}t=t.slice(0,a)+r+t.slice(b);z=a}return t};` +
    CANON;
  const streaming = site.streaming ? `(e=>e?(${site.streaming}):null)(last())` : "null";
  const check = (mode: string) => `JSON.stringify({seat:"check",${mode}box:!!q(${quote(site.box)}),send:!!q(${quote(site.send)}),modelButton:!!q(${quote(site.modelButton)}),temporaryOn:!!(${site.temporary.on})})`;
  // The reply's pictures and its own download controls (cards t1, m1, f2, f3), one code for the count and the click.
  // The controls are looked for in the reply's own turn block: its article where there is one, else the reply and up to
  // four ancestors that hold no other reply, never main or the body, nor one holding the prompt box (card f3: the
  // manager's condition that the block never reaches another reply or anything outside the turn). Null with no reply.
  const dlSet = `const a=document.querySelectorAll(${R});const r=a[a.length-1];if(!r)return null;const big=i=>(i.naturalWidth||i.width)>=96&&(i.naturalHeight||i.height)>=96;const e=r.closest("article")||r;let im=[...e.querySelectorAll(${site.pictures ? quote(site.pictures) : '"img"'})].filter(big);if(${site.barePictures ? "" : "false&&"}!im.length&&e===r){const p=a.length>1?(a[a.length-2].closest("article")||a[a.length-2]):null;const m=document.querySelector("main")||document.body;im=[...m.querySelectorAll("img")].filter(i=>big(i)&&i.width>=96&&i.height>=96&&!e.contains(i)&&!(p&&(p.contains(i)||!(p.compareDocumentPosition(i)&4))))}let blk=e;if(e===r)for(let k=0;k<4;k++){const p=blk.parentElement;if(!p||p.tagName==="MAIN"||p.tagName==="BODY"||p.querySelectorAll(${R}).length>1||p.querySelector(${quote(site.box)}))break;blk=p}const own=c=>{if(/image|picture|photo/i.test(c.getAttribute("aria-label")||""))return true;let x=c.parentElement;for(let k=0;k<4&&x&&x!==blk;k++,x=x.parentElement)if(im.some(i=>x.contains(i)))return true;return false};const dl=[...blk.querySelectorAll('a,button,[role="button"]')].filter(c=>c.hasAttribute("download")||/download/i.test(c.getAttribute("aria-label")||"")||/^download\\b/i.test((c.innerText||c.textContent||"").trim())).filter((c,_,A)=>!A.some(x=>x!==c&&x.contains(c))).filter(c=>!own(c));return {im,dl}`;
  // Card w3b: the mode switch as our code reads it, the shown pressed buttons and checked radios by their text or
  // aria-label, cut to 20, sorted (chatgpt.com's Chat/Work); card w3d, in `found` too, so a turn judges it at its close.
  const sw = `[...document.querySelectorAll('[aria-pressed="true"],[role="radio"][aria-checked="true"]')].filter(shown).map(e=>((e.innerText||"").trim()||e.getAttribute("aria-label")||"").split(/\\n+/)[0].trim().slice(0,20)).filter(Boolean).sort()`;
  // Card G1: the site's product switch (chatgpt.com's "Switch mode, current mode: Codex"), the words after "current mode:", cut to 20; null where
  // the button is not shown. Only where the site has one, so no other site's reading changes.
  const productRead = site.product ? `(b=>{const m=b?/current mode:\\s*(.+)$/i.exec(b.getAttribute("aria-label")||""):null;return m?m[1].trim().slice(0,20):null})(q(${quote(site.product.button)}))` : "null";
  const product = site.product ? `product:${productRead},` : "";
  const fns: Record<string, string> = {
    found: `()=>JSON.stringify({seat:"found",box:!!q(${quote(site.box)}),send:!!q(${quote(site.send)}),model:vis(q(${quote(site.modelButton)})),temporary:!!(${site.temporary.on}),path:location.pathname,replies:document.querySelectorAll(${R}).length,sw:${sw},${product}btn:(b=>b?(b.innerText||"").split(/\\n+/).map(t=>t.trim()).filter(Boolean).slice(0,3).map(t=>t.slice(0,40)):null)(q(${quote(site.modelButton)})),btns:(b=>{const f=b?b.closest("form"):null;return f?[...f.querySelectorAll("button")].slice(0,8).map(x=>(x.getAttribute("aria-label")||(x.innerText||"").split(/\\n+/)[0]||"").trim().slice(0,60)):null})(q(${quote(site.box)}))})`,
    // Card G1: the product alone, for a reading's own read of it as found and as left (only where the site has a switch; the turn's `found` carries it too).
    ...(site.product ? { product: `()=>JSON.stringify({seat:"product",product:${productRead}})` } : {}),
    check: `()=>${check("")}`,
    checkIn: `m=>${check("mode:m,")}`,
    focus: `()=>{const b=q(${quote(site.box)});if(!b)return JSON.stringify({seat:"focus",ok:false});b.focus();const r=document.createRange();r.selectNodeContents(b);r.collapse(false);const s=getSelection();s.removeAllRanges();s.addRange(r);return JSON.stringify({seat:"focus",ok:document.activeElement===b||b.contains(document.activeElement)})}`,
    // The composer: the box's form, else its sixth ancestor (as chipsCode finds the controls beside the box).
    files: `()=>{const b=q(${quote(site.box)});const f=formOf(b);const big=i=>{const r=i.getBoundingClientRect();return r.width===0&&r.height===0?!i.hidden:r.width>=24&&r.height>=24};const pics=f?[...f.querySelectorAll("img")].filter(big).length:0;const loaded=f?[...f.querySelectorAll("img")].filter(i=>big(i)&&i.complete&&i.naturalWidth>=24).length:0;const busy=f?f.querySelectorAll('[role="progressbar"],[aria-busy="true"]').length:0;const rm=f?[...f.querySelectorAll("button[aria-label]")].filter(x=>/^(remove|delete)\\b/i.test(x.getAttribute("aria-label")||"")).length:0;const tiles=${site.attachment ? `f?f.querySelectorAll(${quote(site.attachment)}).length:0` : "0"};const A=[...document.querySelectorAll('[role="alert"],[aria-live="assertive"]')].map(e=>(e.innerText||"").replace(/\\s+/g," ").trim()).filter(Boolean);const R=document.documentElement;const ext=R.getAttribute("data-onebrowser");const att=R.getAttribute("data-onebrowser-attach");const cuts=R.getAttribute("data-onebrowser-cuts");return JSON.stringify({seat:"files",box:!!b,pics,loaded,busy,rm,tiles,alert:A.length?A[A.length-1].slice(0,120):null,ext:ext?ext.slice(0,16):null,att:att?att.slice(0,40):null,cuts:cuts?cuts.slice(0,16):null})}`,
    // Card x1: the handoff extension is told which file to take (a reference the daemon issued for this turn), by a message to
    // this window its content script hears; the answer stands in an attribute the files code reads.
    attach: `(r,n)=>{window.postMessage({onebrowser:"attach",ref:r,n:n},location.origin);return JSON.stringify({seat:"attach",ok:true})}`,
    // A tool's pill inside the box (chatgpt.com's Web search, t1) is not the input: its words are left out (card t1-fix).
    box: `()=>{const b=q(${quote(site.box)});let raw=b?b.innerText:"";if(b)for(const p of b.querySelectorAll("[data-inline-selection-pill]")){const w=p.innerText||"";const i=w?raw.indexOf(w):-1;if(i>=0)raw=raw.slice(0,i)+raw.slice(i+w.length)}const t=canon(raw);const g=gate(raw);const a=document.activeElement;return JSON.stringify({seat:"box",found:!!b,len:[...g].length,fnv:fnv(g),clen:t.length,cfnv:fnv(t),head:t.slice(0,80),rawDiffers:raw!==t,act:b&&a&&(a===b||b.contains(a))?1:0})}`,
    // Card w1 (12 November, 10:21Z): on chatgpt.com's ordinary Work page a reply that is only a picture makes no reply
    // element; `pics` counts the whole pictures shown at 96 px or more in main that are not inside or before the last
    // reply (all of them where there is none), so such a reply can be seen to finish.
    done: `()=>{const a=document.querySelectorAll(${R});const p=a.length?a[a.length-1]:null;const m=q("main")||document.body;const pics=${site.barePictures ? "" : "0&&"}[...m.querySelectorAll("img")].filter(i=>(i.naturalWidth||i.width)>=96&&(i.naturalHeight||i.height)>=96&&i.width>=96&&i.height>=96&&i.complete!==false&&!(p&&(p.contains(i)||!(p.compareDocumentPosition(i)&4)))).length;const F=(()=>{${dlSet}})();const files=F?F.dl.length:0;const docs=${site.documents ? `document.querySelectorAll(${quote(site.documents)}).length` : "0"};const dlg=[...document.querySelectorAll('[role="dialog"],[role="alertdialog"]')].filter(shown).length;const blk=p?(p.closest("article")||p.parentElement):null;const cardBtns=blk?[...blk.querySelectorAll('button,[role="button"]')].filter(shown).filter(b=>!/copy|read aloud|good response|bad response|share|edit|regenerate|retry|more actions|switch model|sources|show more|thumb|like|dislike/i.test(b.getAttribute("aria-label")||b.innerText||"")).length:0;return JSON.stringify({seat:"done",stop:!!q(${quote(site.stop)}),send:!!q(${quote(site.send)}),streaming:${streaming},replies:a.length,pics,files,docs,dlg,cardBtns,path:location.pathname})}`,
    replySum: `()=>{const e=last();const t=e?plain(e):"";snap=t;return JSON.stringify({seat:"reply_sum",len:t.length,fnv:fnv(t),n:cut(t,aR).length})}`,
    reply: `k=>{const e=last();return give(snap!==null?snap:e?plain(e):"",aR,k)}`,
    menu: menuFn(site.tools.menuItems ? quote(site.tools.menuItems) : null),
    stop: `m=>{const s=q('[role="slider"]');const M=[...document.querySelectorAll('[role="menu"]')].filter(shown).pop();const C=t=>t.replace(/\\s+/g," ").trim();const L=M?(M.innerText||"").split(/\\n+/).map(C).find(t=>/^\\S.{0,30}, \\d+ of \\d+\\.?$/.test(t))||null:null;const b=M?null:q(${quote(site.modelButton)});return JSON.stringify({seat:"stop",mode:m,slider:s?[Number(s.getAttribute("aria-valuenow")),Number(s.getAttribute("aria-valuemax"))]:null,line:L?L.slice(0,40):null,btn:b?(b.innerText||"").split(/\\n+/).map(C).filter(Boolean).slice(0,3).map(t=>t.slice(0,40)):null})}`,
    // Card G6 (the reading of 15 December, "our code did not read chat's picker both before and after its walk"): a checked row's first line is read
    // past the icon's name that gemini's rows carry ("check_small"), as the turn's `picked` does, and the thinking level its entry shows on its
    // second line is a checked item where the level list is not open. Without them gemini's pick held no effort value and was never "read".
    pick: `m=>{${ICON_JS}const L1=e=>ICON_FILTER((e.innerText||"").split(/\\n+/).map(x=>x.trim()).filter(Boolean));const c=[...document.querySelectorAll('[role="menuitemradio"][aria-checked="true"],[role="menuitemcheckbox"][aria-checked="true"]')].filter(shown).map(e=>(L1(e)[0]||"").slice(0,40));${site.picker?.effortSub ? `{const E=${JSON.stringify(site.picker.effortSub.replace(/^"|"$/g, ""))};const P=[...document.querySelectorAll('[role="menuitem"]')].filter(shown).slice(0,8).map(L1).find(l=>l.length>1&&l[0]===E);if(P&&!c.includes(P[1].slice(0,40)))c.push(P[1].slice(0,40))}` : ""}const s=q('[role="slider"]');const w=${sw};const n=[...document.querySelectorAll('[role="menu"]')].filter(shown).length;return JSON.stringify({seat:"pick",mode:m,checked:c,slider:s?[Number(s.getAttribute("aria-valuenow")),Number(s.getAttribute("aria-valuemax"))]:null,switch:w,menus:n})}`,
    // Card k1 (24 November): a card standing in an acting turn, read by our code, never clicked: the last shown dialog,
    // else the smallest block holding the last turn's buttons that are not its action row; its role, tag, controls
    // (count, first eight labels cut to 30), and its text's length and first 200 characters.
    card: `()=>{const ACT=/copy|read aloud|good response|bad response|share|edit|regenerate|retry|more actions|switch model|sources|show more|thumb|like|dislike/i;const lb=e=>((e.getAttribute("aria-label")||e.innerText||e.textContent||"").trim().split(/\\n+/)[0]||"").slice(0,30);const D=[...document.querySelectorAll('[role="dialog"],[role="alertdialog"]')].filter(shown);let c=D.length?D[D.length-1]:null,how=c?"dialog":"";if(!c){const m=q("main")||document.body;const A=[...m.querySelectorAll("article")].filter(shown);const p=last();const blk=A.length?A[A.length-1]:p?(p.closest("article")||p.parentElement):null;const bs=blk?[...blk.querySelectorAll('button,[role="button"]')].filter(shown).filter(b=>!ACT.test(lb(b))):[];if(bs.length){let a=bs[0].parentElement;while(a&&a!==blk&&!bs.every(b=>a.contains(b)))a=a.parentElement;c=a||blk;how="block"}}ocard=c;if(!c)return JSON.stringify({seat:"card",found:false});const ctl=[...c.querySelectorAll('button,[role="button"],a[href],input,[role="radio"],[role="checkbox"],[role="option"],[role="menuitem"]')].filter(shown);const t=(c.innerText||c.textContent||"").replace(/\\s+/g," ").trim();return JSON.stringify({seat:"card",found:true,how,role:c.getAttribute("role"),tag:c.tagName.toLowerCase(),n:ctl.length,labels:ctl.slice(0,8).map(lb),len:t.length,text:t.slice(0,200)})}`,
    // Card k1c (turn 252, 12:36Z, 24 November): the band alone took claude.ai's sidebar (the owner's project names) into the
    // event; only `main`, never nav, aside or a navigation role. Fail closed (the manager's guard): at most 12 items,
    // and any control in the band outside the reply's own column (or no `main`) drops the whole read, items and all.
    // Card k1b (24 November, claude.ai's turn 246: our card read found the "Asking a question" header, not its choices):
    // the shown buttons, radios, options and menuitemradios from the last reply's top down to the composer, each with its
    // role, its label cut to 60, and whether it sits inside the block the card code marked; and whether that block's own
    // expander is open. Read only, nothing clicked.
    shape: `()=>{const p=last();const b=q(${quote(site.box)});const top=p?p.getBoundingClientRect().top:0;const bot=b?b.getBoundingClientRect().top:innerHeight;const c=ocard&&ocard.isConnected?ocard:null;const lb=e=>((e.getAttribute("aria-label")||e.innerText||e.textContent||"").replace(/\\p{Cf}/gu,"").trim().split(/\\n+/)[0]||"").slice(0,60);const M=q("main");if(!M)return JSON.stringify({seat:"shape",n:0,items:[],expanded:null,dropped:true});const pr=p?p.getBoundingClientRect():null;const E=[...M.querySelectorAll('button,[role="button"],[role="radio"],input[type="radio"],[role="option"],[role="menuitemradio"]')].filter(shown).filter(e=>!e.closest('nav,aside,[role="navigation"]')).filter(e=>{const r=e.getBoundingClientRect();return r.top>=top-1&&r.bottom<=bot+1});const out=pr?E.filter(e=>{const r=e.getBoundingClientRect();return r.right<pr.left-1||r.left>pr.right+1}):[];if(out.length)return JSON.stringify({seat:"shape",n:E.length,items:[],expanded:null,dropped:true});const h=c?c.querySelector("[aria-expanded]"):null;return JSON.stringify({seat:"shape",n:E.length,items:E.slice(0,12).map(e=>[e.getAttribute("role")||e.tagName.toLowerCase(),lb(e),c&&c.contains(e)?1:0]),expanded:h?h.getAttribute("aria-expanded"):null})}`,
    // Card w3d: the tools menu as the menu code reads it, tagged with the mode it was read in, so a reading's tools
    // states are compared mode by mode, first against last.
    tools: name ? `async m=>{const r=JSON.parse(await window.${name}.menu());r.seat="tools";r.mode=m;return JSON.stringify(r)}` : `async m=>{const r=JSON.parse(await (${menuFn(site.tools.menuItems ? quote(site.tools.menuItems) : null)})());r.seat="tools";r.mode=m;return JSON.stringify(r)}`,
    labels: `()=>{const t=s=>{const e=s?q(s):null;const v=e?vis(e):null;return v?v.slice(0,60):null};return JSON.stringify({seat:"labels",model:t(${quote(site.modelButton)}),effort:t(${site.effortControl ? quote(site.effortControl) : "null"}),plan:t(${site.planLabel ? quote(site.planLabel) : "null"})})}`,
    long: site.long
      ? `n=>{const r=last();const S=new RegExp(${quote(site.long.start.source)},${quote(site.long.start.flags)});const start=r?[...r.querySelectorAll('button,[role="button"]')].filter(b=>S.test((b.innerText||b.getAttribute("aria-label")||"").trim())).length:0;const P=q(${quote(site.long.report)});const u=q(${quote(site.long.first)});const g=[...(u?gate(u.innerText||""):"")];const f=a=>fnv(a.join(""));return JSON.stringify({seat:"long",start,report:P?(P.innerText||"").length:-1,first:g.length,whole:f(g),head:f(g.slice(0,n)),tail:f(g.slice(Math.max(0,g.length-n))),path:location.pathname})}`
      : `n=>JSON.stringify({seat:"long",start:0,report:-1,first:0,whole:0,head:0,tail:0})`,
    reportSum: site.long ? `()=>{const e=q(${quote(site.long.report)});const t=e&&e.innerText||"";rsnap=t;return JSON.stringify({seat:"report_sum",len:t.length,fnv:fnv(t),n:cut(t,aP).length})}` : `()=>JSON.stringify({seat:"report_sum",len:0,fnv:0})`,
    struct: `k=>{if(k===0){const a=document.querySelectorAll(${R});const r=a[a.length-1];const out=[];let w=0;const ok=v=>v.length<=40&&!/[:\\/?=&#@]/.test(v);const walk=(e,d)=>{if(d>9||out.length>150)return;const x=[];for(const t of e.attributes){const n=t.name,v=t.value;if(n==="class"){const c=v.split(/\\s+/).filter(ok).slice(0,6).join(".");if(c)x.push("."+c)}else if(/^(data-|aria-(?!label)|role$|type$|slot$)/.test(n)){if(ok(v))x.push(v?n+"="+v:n);else w++}}const K=[...e.children],l=K.length;out.push(" ".repeat(d)+e.tagName.toLowerCase()+(x.length?" "+x.join(" "):"")+" c"+l+(l?"":" t"+(e.textContent||"").length));if(l>8)out.push(" ".repeat(d+1)+"~"+(l-6));for(const c of l>8?[...K.slice(0,3),...K.slice(-3)]:K)walk(c,d+1)};if(r)walk(r,0);stree=out.join("\\n").slice(0,4000);sn=out.length;sw=w}return give(stree,aS,k)}`,
    report: `k=>give(rsnap!==null?rsnap:"",aP,k)`,
    ...(site.picker
      ? { picked: `()=>{${ICON_JS}const t=e=>(ICON_FILTER((e.innerText||"").split(/\\n+/).map(x=>x.trim()).filter(Boolean)).join("\\n")||e.getAttribute("aria-label")||"").trim().slice(0,40);const c=[...document.querySelectorAll('[role="menuitemradio"][aria-checked="true"],[role="menuitemcheckbox"][aria-checked="true"]')].filter(shown).map(t);const m=[...document.querySelectorAll('[role="menuitem"]')].filter(shown).slice(0,8).map(t);${site.picker.effortSub ? `{const E=${JSON.stringify(site.picker.effortSub.replace(/^"|"$/g, ""))};const P=m.map(x=>x.split("\\n")).find(l=>l.length>1&&l[0]===E);if(P&&!c.some(x=>x.split("\\n")[0]===P[1]))c.push(P[1])}` : ""}const s=q('[role="slider"]');const M=[...document.querySelectorAll('[role="menu"]')].filter(shown).pop();const L=M?(M.innerText||"").split(/\\n+/).map(x=>x.replace(/\\s+/g," ").trim()).find(x=>/^\\S.{0,30}, \\d+ of \\d+\\.?$/.test(x))||null:null;return JSON.stringify({seat:"picked",checked:c,items:m,slider:s?{now:Number(s.getAttribute("aria-valuenow")),max:Number(s.getAttribute("aria-valuemax"))}:null,line:L?L.slice(0,40):null})}` }
      : {}),
  };
  const modeId = (mode: string) => {
    if (!/^[a-z][a-z0-9_-]*$/.test(mode)) throw new Error(`a mode id is lower-case letters and digits, not ${JSON.stringify(mode)}`);
    return mode;
  };
  const offsetOf = (offset: number) => {
    if (!Number.isInteger(offset) || offset < 0) throw new Error(`a reply offset is a whole number from 0, not ${offset}`);
    return offset;
  };
  if (name !== undefined && !/^__s_[a-z0-9]{4,16}$/.test(name)) throw new Error(`a page code's name is __s_ and 4 to 16 lower-case letters or digits, not ${JSON.stringify(name)}`);
  // Card SE2b: the links read's answer `k`. The whole list as one answer, as it was before: withheld as a whole where that one would be (`HELD`), none of it handed on;
  // handed back as it is where it is short enough; none of a longer one that holds anything the tool holds back (`HARD`, asked of the turn's own page code, none too where that is gone); else in several answers, for its length alone, each with how many there are (`n`) and the whole's checksum.
  const parts = (k: number, more: string) =>
    `const W=JSON.stringify({seat:"links",items:items,count:anchors.length${more}});${HELD}const none=JSON.stringify({seat:"links",items:[],count:0,held:true});if(held(W))return none;if(W.length<=${LINKS_ANSWER_MAX})return W;${name ? `const H=window.${name};if(!H||!H.hard||H.hard(W))return none;` : `${HARD}if(hard(W))return none;`}` +
    `const t=W;${FNV}const G=[[]];const A=g=>JSON.stringify({seat:"links",items:g,count:anchors.length${more},k:${offsetOf(k)},n:G.length,sum:h});` +
    `for(const x of items){const g=G[G.length-1];if(g.length&&A([...g,x]).length>${LINKS_ANSWER_MAX})G.push([x]);else g.push(x)}return A(G[${offsetOf(k)}]||[])})()`;
  const links = (k: number) => `(()=>{const all=document.querySelectorAll(${R});const reply=all.length?all[all.length-1]:null;const anchors=reply?Array.from(reply.querySelectorAll("a[href]")):[];const items=anchors.slice(0,${LINKS_READ}).map(a=>[a.href,(a.innerText||"").replace(/\\s+/g," ").trim().slice(0,200)]);${parts(k, `,pills:${site.citations ? `reply?reply.querySelectorAll(${quote(site.citations)}).length:0` : "0"}`)}`;
  // Card r2: the report's links from the site's sources lists, a list headed as unused left out; else the report's own.
  const reportLinks = (k: number) => `(()=>{const L=${site.long?.sources ? `document.querySelector(${quote(site.long.sources)})` : "null"};const U=${site.long?.unused ? `new RegExp(${quote(site.long.unused.source)},${quote(site.long.unused.flags)})` : "null"};const reply=${site.long ? `document.querySelector(${quote(site.long.report)})` : "null"};const anchors=L?Array.from(L.children).filter(c=>!(U&&U.test((c.innerText||c.textContent||"").slice(0,120)))).flatMap(c=>Array.from(c.querySelectorAll("a[href]"))):reply?Array.from(reply.querySelectorAll("a[href]")):[];const items=anchors.slice(0,${LINKS_READ}).map(a=>[a.href,(a.innerText||"").replace(/\\s+/g," ").trim().slice(0,200)]);${parts(k, "")}`;
  const call = (fn: string, arg = ""): string =>
    name ? `(window.${name}?${name}.${fn}(${arg}):JSON.stringify({seat:"missing"}))` : `(()=>{${helpers}return (${fns[fn]})(${arg})})()`;
  const boot = name
    ? `(()=>{if(window.${name})return JSON.stringify({seat:"boot",again:true});${helpers}const f={${Object.entries(fns).filter(([k]) => (!uses || uses.includes(k as PageFn)) && (site.long || !LONG_FNS.includes(k as PageFn))).map(([k, v]) => `${k}:${v}`).join(",")}${cuts ? ",hard:hard" : ""}};Object.defineProperty(window,"${name}",{value:Object.freeze(f)});return JSON.stringify({seat:"boot",again:false})})()`
    : null;
  return {
    boot,
    found: call("found"),
    product: site.product ? call("product") : null,
    check: call("check"),
    checkIn: (mode: string) => call("checkIn", JSON.stringify(modeId(mode))),
    focus: call("focus"),
    box: call("box"),
    files: call("files"),
    attach: (ref: string, n: number) => {
      if (!/^[0-9a-f]{32}$/.test(ref) || !Number.isInteger(n) || n < 1 || n > 99) throw new Error("an attach code names a 32-digit reference and a file number from 1 to 99");
      return call("attach", `${JSON.stringify(ref)},${n}`);
    },
    done: call("done"),
    replySum: call("replySum"),
    long: (n: number) => call("long", String(offsetOf(n))),
    reportSum: call("reportSum"),
    report: (k: number) => call("report", String(offsetOf(k))),
    picked: site.picker ? call("picked") : null,
    card: call("card"),
    shape: call("shape"),
    menu: `await ${call("menu")}`,
    labels: call("labels"),
    pick: (mode: string) => call("pick", JSON.stringify(modeId(mode))),
    stop: (mode: string) => call("stop", JSON.stringify(modeId(mode))),
    tools: (mode: string) => `await ${call("tools", JSON.stringify(modeId(mode)))}`,
    menuCode: `await (${menuFn(site.tools.menuItems ? quote(site.tools.menuItems) : null)})()`,
    signCode: `(()=>{const shown=e=>e.getClientRects().length>0&&getComputedStyle(e).visibility!=="hidden";const qs=s=>{for(const e of document.querySelectorAll(s))if(shown(e))return e;return null};const any=(s,f)=>[...document.querySelectorAll(s)].some(e=>shown(e)&&f(e));const ask=any('a,button,[role="button"]',e=>[e.getAttribute("aria-label"),e.innerText].some(t=>/^\\s*((sign|log)[ -]?in|sign[ -]?up|continue with google)\\b/im.test(t||"")));const dlg=any('[role="dialog"],[role="alertdialog"],dialog[open]',()=>true);const chk=any("iframe",e=>/captcha|challenge|turnstile/i.test(e.src+" "+e.title));return JSON.stringify({seat:"sign",host:location.host,box:!!qs(${quote(site.box)}),ask,dlg,chk})})()`,
    carouselCode: `(()=>{const v=e=>e.getClientRects().length>0;const c=t=>(t||"").replace(/\\s+/g," ").trim();const ln=e=>(e.innerText||e.textContent||"").split(/\\n+/).map(c).filter(Boolean);const lab=e=>c(e.getAttribute("aria-label"))||ln(e)[0]||"";const K='button,[role="button"]';const M=document.querySelector("main");if(!M)return JSON.stringify({seat:"carousel",found:false});const B=[...M.querySelectorAll(K)].filter(v).filter(e=>!e.closest('nav,aside,[role="navigation"]'));const P=[...document.querySelectorAll(${R})].pop();if(!P)return JSON.stringify({seat:"carousel",found:false});const af=e=>!P.contains(e)&&!!(P.compareDocumentPosition(e)&4);const N=B.filter(e=>af(e)&&/^\\d{1,2}$/.test(ln(e)[0]||""));if(!N.length){const I=[...P.querySelectorAll(K)].filter(v).filter(e=>/^\\d{1,2}$/.test(ln(e)[0]||"")).length;return JSON.stringify(I?{seat:"carousel",found:true,dropped:true,n:0,inReply:I}:{seat:"carousel",found:false})}const H=B.filter(e=>af(e)&&e.hasAttribute("aria-expanded")&&/question/i.test(lab(e))).pop();const C=B.filter(e=>af(e)&&["Previous question","Next question"].includes(lab(e)));const W=[...N,...(H?[H]:[])];let a=N[0].parentElement;while(a&&a!==M&&!(W.every(e=>a.contains(e))&&(!C.length||C.some(e=>a.contains(e)))))a=a.parentElement;if(!a||a===M)return JSON.stringify({seat:"carousel",found:true,dropped:true,n:N.length});const pr=P.getBoundingClientRect();const ar=a.getBoundingClientRect();const lo=pr.left-ar.left,ro=ar.right-pr.right;const bx=document.querySelector(${BX});const why={reply:a.contains(P)?1:0,column:lo>24||ro>24?1:0,nav:a.querySelector('nav,aside,[role="navigation"]')?1:0,box:bx&&a.contains(bx)?1:0};if(why.reply||why.column||why.nav||why.box)return JSON.stringify({seat:"carousel",found:true,dropped:true,n:N.length,why,over:Math.max(0,Math.round(Math.max(lo,ro)))});const In=B.filter(e=>a.contains(e));const ED='[contenteditable],[role="textbox"],textarea,input';const T=[...a.querySelectorAll("*")].filter(e=>!e.closest(K)&&!e.querySelector(K)&&!e.closest(ED)&&!e.querySelector(ED));const q=T.filter(e=>!T.some(o=>o!==e&&o.contains(e))).flatMap(ln);const ed=x=>x.matches(ED)||!!x.querySelector(ED);let free=0;const ch=N.filter(e=>a.contains(e)).slice(0,8).map(e=>{const L=ln(e);const S=[...e.parentElement.children].filter(x=>x!==e&&!x.matches(K));if(ed(e)||(L.length<2&&S.some(ed))){free++;return[L[0],""]}return[L[0],(L.length>1?L.slice(1):S.flatMap(ln)).join(" ").slice(0,120)]});const nav=re=>{const b=In.find(e=>re.test(lab(e)));return b?(b.disabled||b.getAttribute("aria-disabled")==="true"?0:1):-1};const cnt=q.find(t=>/^\\d+\\s*(of|\\/)\\s*\\d+$/.test(t))||null;return JSON.stringify({seat:"carousel",found:true,n:ch.length,q:(q.find(t=>!/^\\d+\\s*(of|\\/)\\s*\\d+$/.test(t))||"").slice(0,200),choices:ch,skip:In.some(e=>/^skip$/i.test(lab(e)))?1:0,prev:nav(/previous question/i),next:nav(/next question/i),count:cnt,free})})()`,
    chipsCode: `(()=>{const shown=e=>e.getClientRects().length>0&&getComputedStyle(e).visibility!=="hidden";const qs=s=>{for(const e of document.querySelectorAll(s))if(shown(e))return e;return null};const formOf=b=>{if(!b)return null;const g=b.closest("form");if(g)return g;let f=b;for(let i=0;i<6&&f.parentElement;i++)f=f.parentElement;return f}; const b=qs(${quote(site.box)});const f=formOf(b);const L=f?[...f.querySelectorAll('button,[role="button"]')].slice(0,30):[];const P=b?[...b.querySelectorAll("[data-inline-selection-pill]")].slice(0,8):[];return JSON.stringify({seat:"chips",items:P.map(e=>[(e.getAttribute("data-system-hint-type")||"pill").slice(0,20),(e.getAttribute("data-system-hint-label")||e.innerText||"").trim().slice(0,40),"pill"]).concat(L.map(e=>[(e.getAttribute("aria-label")||"").trim().slice(0,40),(e.innerText||"").trim().split(String.fromCharCode(10))[0].slice(0,40),e.getAttribute("aria-pressed")]))})})()`,
    // Card a1-2 (07:51Z): chatgpt.com's ordinary Work chat has no article; its picture is a conversation item of its own
    // beside the reply's text, not inside it. With no article and none inside the reply, the pictures shown at 96 px or
    // more in main after the previous reply are the turn's (the Outputs panel's thumbnail is shown at 16 px).
    // Card m1 (plan 62f387b): where the site names its own pictures' elements, only those are counted in the reply; and
    // the look outside the reply (3d1b333, and no reply element at all, w1) only where its pictures can stand bare
    // (chatgpt.com): on gemini it counted a picture outside a text reply (turns 75, 86, 88).
    // Card m1 (plan 1d814b7): `downloads` counts a download control only when it is not a counted picture's own (its
    // label names an image, or it sits within four levels of one): gemini's "Download full size image" was counted as a
    // file beside the picture, and bloomwinnow recorded a lost file.
    // Card f2 (plan 0b0def3): a download control is also a link or button whose own text starts "Download" (chatgpt.com's
    // file card says "Download file"), counted once where one holds another; `documents` counts the site's document
    // panels (gemini's Canvas and research report), anywhere on the page, where the site names them.
    // Card f3 (turn 167, 21:08Z, 17 November): with no article around a reply (chatgpt.com's chat), its file card stands
    // beside the reply's text in the reply's own turn block, so download controls are looked for there: the reply and
    // up to four ancestors that hold no other reply (as memoryCode's block). Pictures are counted as before.
    mediaCode: `(()=>{const D=()=>${site.documents ? `document.querySelectorAll(${quote(site.documents)}).length` : "0"};const S=()=>{${dlSet}};const x=S();if(!x){const m=document.querySelector("main")||document.body;const big=i=>(i.naturalWidth||i.width)>=96&&(i.naturalHeight||i.height)>=96;return JSON.stringify({seat:"media",images:${site.barePictures ? "" : "0&&"}[...m.querySelectorAll("img")].filter(i=>big(i)&&i.width>=96&&i.height>=96).length,downloads:0,documents:D()})}return JSON.stringify({seat:"media",images:x.im.length,downloads:x.dl.length,documents:D()})})()`,
    // Card f3 (the manager's condition): the click addresses the same set the count read: download control n of the
    // reply's turn block, a picture's own skipped, found by the same code, scrolled into view and its label given our
    // mark "ob-file-n" for find; nothing else changes.
    chipsList: `(()=>{const a=document.querySelectorAll(${R});const r=a[a.length-1];const C=${site.sourceChips ? quote(site.sourceChips) : "null"};const L=r&&C?[...r.querySelectorAll(C)].map(c=>(c.innerText||c.textContent||"").replace(/\\s+/g," ").trim().slice(0,60)):[];return JSON.stringify({seat:"chips_list",labels:L})})()`,
    chipMark: (n: number) => `(()=>{const a=document.querySelectorAll(${R});const r=a[a.length-1];const C=${site.sourceChips ? quote(site.sourceChips) : "null"};const c=r&&C?[...r.querySelectorAll(C)][${offsetOf(n) - 1}]:null;const b=c?(c.matches("button")?c:c.querySelector('button,[role="button"]')):null;if(!b)return JSON.stringify({seat:"chip",ok:false,n:${n}});b.scrollIntoView({block:"center"});const l=(b.getAttribute("aria-label")||"source").replace(/\\s+/g," ").slice(0,120);(window.__obMarks||(Object.defineProperty(window,"__obMarks",{value:new Map()}),window.__obMarks)).set("ob-chip-${n}",[b,b.getAttribute("aria-label")]);b.setAttribute("aria-label",l+" ob-chip-${n}");return JSON.stringify({seat:"chip",ok:true,n:${n}})})()`,
    popover: `(()=>{const ext=h=>{try{const u=new URL(h);return /^https?:$/.test(u.protocol)&&!/(^|\\.)(google\\.com|gstatic\\.com|googleusercontent\\.com|youtube\\.com)$/.test(u.hostname)}catch(e){return false}};const D=[...document.querySelectorAll('[role="dialog"]')].filter(d=>d.getClientRects().length>0);const d=D[D.length-1];if(!d)return JSON.stringify({seat:"popover",open:false,anchors:[],other:false});const as=[...d.querySelectorAll("a[href]")].filter(x=>ext(x.href)).slice(0,3).map(x=>[x.href,(x.innerText||"").replace(/\\s+/g," ").trim().slice(0,200)]);const other=!!d.querySelector("input,textarea,iframe,form")||as.length!==1;return JSON.stringify({seat:"popover",open:true,anchors:as,other})})()`,
    unmark: (tag: string) => {
      if (!/^ob-(?:chip|file)-\d+$/.test(tag)) throw new Error(`a mark is ob-chip-n or ob-file-n, not ${JSON.stringify(tag)}`);
      return `(()=>{const m=window.__obMarks;const v=m&&m.get(${quote(tag)});if(!v)return JSON.stringify({seat:"unmark",ok:false});const[e,o]=v;if(o===null)e.removeAttribute("aria-label");else e.setAttribute("aria-label",o);m.delete(${quote(tag)});return JSON.stringify({seat:"unmark",ok:true})})()`;
    },
    fileMark: (n: number) => `(()=>{const S=()=>{${dlSet}};const x=S();const c=x&&x.dl[${offsetOf(n) - 1}];if(!c)return JSON.stringify({seat:"mark",ok:false,n:${n}});c.scrollIntoView({block:"center"});const l=(c.getAttribute("aria-label")||(c.innerText||c.textContent||"").trim()||"Download").replace(/\\s+/g," ").slice(0,60);(window.__obMarks||(Object.defineProperty(window,"__obMarks",{value:new Map()}),window.__obMarks)).set("ob-file-${n}",[c,c.getAttribute("aria-label")]);c.setAttribute("aria-label",l+" ob-file-${n}");return JSON.stringify({seat:"mark",ok:true,n:${n}})})()`,
    reply: (k: number) => call("reply", String(offsetOf(k))),
    struct: (k: number) => call("struct", String(offsetOf(k))),
    reportLinksCode: reportLinks(0),
    reportLinksPart: reportLinks,
    linksCode: links(0),
    linksPart: links,
    memoryCode: `(()=>{const a=document.querySelectorAll(${R});const r=a[a.length-1];if(!r)return JSON.stringify({seat:"memory",n:0,unknown:null});let t=r;for(let k=0;k<4;k++){const p=t.parentElement;if(!p||p.querySelectorAll(${R}).length>1)break;t=p}const M=${site.memorySaved ? `new RegExp(${quote(site.memorySaved.source)},${quote(site.memorySaved.flags)})` : "null"};let n=0,u=null;for(const e of t.querySelectorAll("*")){if(r.contains(e)||e.children.length)continue;const x=(e.innerText||e.textContent||"").replace(/\\s+/g," ").trim();if(!x||x.length>40)continue;if(M&&M.test(x))n++;else if(!u&&/memory|saved/i.test(x))u=x}return JSON.stringify({seat:"memory",n,unknown:u})})()`,
  };
}

/** FNV-1a over code points, 32 bits: what the `box` and `reply_sum` snippets compute on the page. */
export function fnv1a(text: string): number {
  let h = 2166136261;
  for (const c of text) {
    h ^= c.codePointAt(0)!;
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h;
}

/** The input's canonical form, as the `box` snippet makes it on the page: a contenteditable does not keep line breaks as typed. */
export function canon(text: string): string {
  return text.replace(/\r\n?/g, "\n").replace(/ /g, " ").replace(/\n+/g, "\n").trim();
}

/**
 * The gate's form of a text (card p1, plan f255a4a), the same on both sides: the canonical form in NFC, without what
 * the sites' boxes measurably change on a paste (12 November, box tests sending nothing): gemini takes "- ", "* " and
 * "1. " at an unindented line's start as list formatting (bloomwinnow's 3,225 of 3,228); claude.ai takes "~~" as
 * strikethrough; chatgpt.com puts a line break before a link's address (3,598 of 3,597); so without any whitespace.
 * Emoji, variation selectors, ×, accents composed or not and joiner sequences came back unchanged on all three.
 */
export function gateForm(text: string): string {
  return canon(text)
    .normalize("NFC")
    .split("\n")
    // Card m1 (17 November): gemini's box drops every number of an ordered list it makes, not only the first ("1."
    // and "2." measured at 20:12Z; bloomwinnow's grade lost 6 characters to "2.", "3." and "4." at 19:34Z). Card m2
    // (00:11Z, 18 November): it drops an indented bullet's marker with its indent too (bloomwinnow's turn 180 lost 3
    // to "   * "); so one list marker at a line's start, after any indent (-, *, +, 1., 1)), goes with its indent,
    // on both sides alike, never a marker's look-alike inside a line.
    .map((line) => line.replace(/^\s*(?:[-*+]|\d+[.)])(?:\s+|$)/, ""))
    .join("\n")
    .split("~~")
    .join("")
    .replace(/\s+/g, "");
}

/** The gate's count of a text: code points of its gate form, as the page counts the box. */
export function gateLength(text: string): number {
  return [...gateForm(text)].length;
}

export interface SeatMessage {
  role: "system" | "user";
  content: string;
}

/**
 * The one message a web chat gets (the contract's §3): a web chat has no system slot, so system content goes first
 * under a plain "Instructions:" heading, then the user content. Messages of one role are joined by a blank line.
 */
export function compose(input: readonly SeatMessage[]): string {
  const of = (role: SeatMessage["role"]) => input.filter((m) => m.role === role).map((m) => m.content.trim()).filter(Boolean);
  const system = of("system");
  const user = of("user");
  if (user.length === 0) throw new Error("a seat turn needs user content");
  return [...(system.length ? [`Instructions:\n${system.join("\n\n")}`] : []), user.join("\n\n")].join("\n\n");
}

/**
 * The input in pieces of at most `limit` characters, each ending at whitespace where there is any in its last fifth,
 * so a word is not split; joined, the pieces are the text exactly.
 */
export function pieces(text: string, limit: number): string[] {
  if (!Number.isInteger(limit) || limit < 1) throw new Error(`a piece limit is a whole number from 1, not ${limit}`);
  const out: string[] = [];
  let at = 0;
  while (at < text.length) {
    let end = Math.min(at + limit, text.length);
    if (end < text.length) {
      const window = text.slice(at, end);
      const space = Math.max(window.lastIndexOf(" "), window.lastIndexOf("\n"));
      if (space >= Math.floor(limit * 0.8)) end = at + space + 1;
    }
    out.push(text.slice(at, end));
    at = end;
  }
  return out;
}

export type SnippetResult =
  | { seat: "found"; box: boolean; send?: boolean; btns?: string[] | null; model: string | null; temporary: boolean; path: string; replies: number; sw?: string[]; btn?: string[] | null; /** Card G1: the site's product switch's current product; null where the button is not shown; absent on a site with no such switch. */ product?: string | null }
  | { seat: "product"; product: string | null }
  | { seat: "check"; mode?: string; box: boolean; send: boolean; modelButton: boolean; temporaryOn: boolean }
  | { seat: "picked"; checked: string[]; items: string[]; slider: { now: number; max: number } | null; line?: string | null }
  | { seat: "stop"; mode: string; slider: [number, number] | null; line: string | null; btn: string[] | null }
  | { seat: "focus"; ok: boolean }
  | { seat: "labels"; model: string | null; effort: string | null; plan: string | null }
  | { seat: "pick"; mode: string; checked: string[]; slider: [number, number] | null; switch?: string[]; menus?: number }
  | { seat: "tools"; mode: string; items: [string | null, string | null, string, string][]; steady?: boolean }
  | { seat: "shape"; n: number; items: [string, string, 0 | 1][]; expanded: string | null; dropped?: boolean }
  | { seat: "unmark"; ok: boolean }
  | { seat: "carousel"; found: boolean; dropped?: boolean; n?: number; q?: string; choices?: [string, string][]; skip?: 0 | 1; prev?: -1 | 0 | 1; next?: -1 | 0 | 1; count?: string | null; inReply?: number; free?: number; why?: { reply: 0 | 1; column: 0 | 1; nav: 0 | 1; box: 0 | 1 }; over?: number }
  | { seat: "card"; found: boolean; how?: "dialog" | "block"; role?: string | null; tag?: string; n?: number; labels?: string[]; len?: number; text?: string }
  | { seat: "box"; found?: boolean; len: number; fnv: number; clen?: number; cfnv?: number; head: string; rawDiffers?: boolean; act?: 0 | 1 }
  | { seat: "done"; stop: boolean; send: boolean; streaming: boolean | null; replies: number; pics?: number; files?: number; docs?: number; dlg?: number; cardBtns?: number; path?: string }
  | { seat: "reply_sum"; len: number; fnv: number; n?: number }
  | { seat: "reply"; offset: number; len: number; part: string }
  | { seat: "mark"; ok: boolean; n: number }
  | { seat: "chips_list"; labels: string[] }
  | { seat: "chip"; ok: boolean; n: number }
  | { seat: "popover"; open: boolean; anchors: [string, string][]; other: boolean }
  | { seat: "long"; start: number; report: number; first: number; whole: number; head: number; tail: number; path?: string }
  | { seat: "report_sum"; len: number; fnv: number; n?: number }
  | { seat: "report"; offset: number; len: number; part: string }
  | { seat: "where"; path: string }
  | { seat: "menu"; items: [string | null, string | null, string, string][]; steady?: boolean }
  | { seat: "sign"; host: string; box: boolean; ask?: boolean; dlg?: boolean; chk?: boolean }
  | { seat: "chips"; items: [string, string, string | null][] }
  | { seat: "media"; images: number; downloads: number; documents?: number }
  | { seat: "links"; items: [string, string][]; count: number; pills?: number; k?: number; n?: number; sum?: number; held?: true }
  | { seat: "memory"; n: number; unknown: string | null }
  | { seat: "structure"; offset: number; len: number; part: string; nodes: number; withheld: number }
  | { seat: "ask"; question: boolean; rows: string[] }
  | { seat: "files"; box: boolean; pics: number; loaded?: number; busy: number; alert: string | null; rm?: number; tiles?: number; ext?: string | null; att?: string | null; cuts?: string | null }
  | { seat: "attach"; ok: boolean }
  | { seat: "boot"; again: boolean }
  | { seat: "missing" };

/**
 * A snippet's result out of its tool result's text: the JSON object before the extension's "Tab Context" part, or the
 * same object JSON-quoted. Null when it is not one: the stream takes results only under the runner's own code, and this
 * is the shape check on top.
 */
export function parseSnippet(text: string): SnippetResult | null {
  const head = text.split("\n\nTab Context:")[0]!.trim();
  for (const candidate of [head, (() => { try { return JSON.parse(head) as unknown; } catch { return null; } })()]) {
    if (typeof candidate !== "string") continue;
    try {
      const value = JSON.parse(candidate) as { seat?: unknown };
      if (value && typeof value === "object" && typeof value.seat === "string") return value as SnippetResult;
    } catch {
      // not this form
    }
  }
  return null;
}

/**
 * The reply without the site's wrapper ("Gemini said", "Claude responded: …", "just now"), and, on every site, without
 * trailing lines of only private-use characters (U+E000 to U+F8FF) and space: an icon font's glyphs, as claude.ai's
 * reply element carried three from its action buttons (turn 5, 11 November 2026).
 */
export function stripWrapper(site: SiteDriver, text: string): string {
  let out = text;
  for (const wrapper of site.wrappers) out = out.replace(wrapper, "");
  const lines = out.split("\n");
  const glyphs = (line: string) => [...line].every((c) => /\s/.test(c) || (c.charCodeAt(0) >= 0xe000 && c.charCodeAt(0) <= 0xf8ff));
  while (lines.length && glyphs(lines.at(-1)!)) lines.pop();
  return lines.join("\n").trim();
}

/**
 * A markdown copy as the page shows it, for comparing letters only (card k1): a link or picture by its text, not its
 * address (bloomwinnow's gemini respond, turn 86: a link's address in the copy kept the rendered text); list numbers and
 * markers, heading marks and link definitions left out, since the page draws a list's numbers rather than holding them.
 */
export function markdownShown(copy: string): string {
  const address = String.raw`\((?:[^()\s]|\([^()\s]*\))*(?:\s+"[^"]*")?\)`;
  return copy
    .replace(new RegExp(String.raw`!\[([^\]]*)\]` + address, "g"), "$1")
    .replace(new RegExp(String.raw`\[([^\]]*)\]` + address, "g"), "$1")
    .replace(/^[ \t]*\[[^\]\n]+\]:[ \t]*\S+.*$/gm, "")
    .replace(/^([ \t]*)(?:[-*+]|\d+[.)])[ \t]+/gm, "$1")
    .replace(/^#{1,6}[ \t]+/gm, "");
}

/** A copy's math, as gemini's copy writes it: display and inline dollars, and the bracket forms. */
const MATH = /\$\$[\s\S]+?\$\$|\$[^$\n]+?\$|\\\([\s\S]+?\\\)|\\\[[\s\S]+?\\\]/g;

/** The most the rendered reply may hold beyond a copy, in letters and digits (card r2): 40, or 2% of a long reply. */
export function copySurplus(renderedAlnum: number): number {
  return Math.max(40, Math.ceil(renderedAlnum * 0.02));
}

/**
 * Whether a copy from the reply's own Copy control agrees with the rendered reply (card r2, plan 292eaf9): not empty,
 * and its letters and digits, case folded, lie in order within the rendered reply's (the wrapper stripped), with at most
 * `copySurplus` more on the rendered side. Case folds because gemini's code block shows its language label capitalised
 * where the copy's fence has it as written (n1, 12 November 2026).
 */
/** Card m2: how many U+FFFD replacement characters a text holds. */
export function replacements(text: string): number {
  return (text.match(/\uFFFD/g) ?? []).length;
}

export function copyAgrees(copy: string, rendered: string): boolean {
  const letters = (t: string) => t.replace(/[^\p{L}\p{N}]/gu, "").toLowerCase();
  if (copy.trim() === "") return false;
  // Card m2: a copy with more replacement characters than the page shows lost something in its decoding (pbpaste read
  // in the C encoding turned each en dash into U+FFFD, turn 181); the letters alone would not see it.
  if (replacements(copy) > replacements(rendered)) return false;
  // Card k1 (plan 12391b9): what markdown adds to a copy and the page does not show as text, a link's or picture's
  // address and the list's own numbers and markers, is left out before the letters are compared. And its math (card
  // k1 (b), 12:42Z): the copy holds LaTeX ("$A = \pi r^2$") where the page shows KaTeX, the formula twice (MathML and
  // HTML) and π for \pi; the copy's math is left out, and the page may hold up to three times its letters beyond the
  // usual surplus.
  const shown = markdownShown(copy);
  const plain = shown.replace(MATH, "");
  const mathLetters = letters(shown).length - letters(plain).length;
  const small = letters(plain);
  const big = letters(rendered);
  if (!small.length) return false;
  if (big.length - small.length > copySurplus(big.length) + 3 * mathLetters) return false;
  let j = 0;
  for (let i = 0; i < big.length && j < small.length; i++) if (big[i] === small[j]) j++;
  return j === small.length;
}

/**
 * The last reply joined from its slices, or why not: every slice from 0 present, each starting where the one before it ended, all reporting the same
 * length, and the joined text's length and FNV-1a equal to `reply_sum`'s.
 */
export function joinReply(slices: readonly { offset: number; len: number; part: string }[], sum: { len: number; fnv: number }): { ok: true; text: string } | { ok: false; why: string; kind: "missing" | "changed" | "checksum" } {
  const byOffset = new Map(slices.map((s) => [s.offset, s]));
  let text = "";
  // Card SE2: each slice starts where the one before it ended (its length is what the page cut), not at a multiple of SLICE.
  for (let offset = 0; offset < sum.len; ) {
    const slice = byOffset.get(offset);
    if (!slice || slice.part.length === 0) return { ok: false, why: `no slice at ${offset}`, kind: "missing" };
    if (slice.len !== sum.len) return { ok: false, why: `the reply changed while it was read (${slice.len} against ${sum.len} characters)`, kind: "changed" };
    text += slice.part;
    offset += slice.part.length;
  }
  if (text.length !== sum.len || fnv1a(text) !== sum.fnv) return { ok: false, why: "the joined slices do not match the reply's length and checksum", kind: "checksum" };
  return { ok: true, text };
}

/**
 * Card w1c (wire report w1, turn 274): a page code's answer our parser could not read, by kind only, never its text.
 * "withheld" where the driver's browser tool handed back its own notice in place of the answer (a Claude app's safety
 * check: nothing of ours re-encodes or routes around it), "empty", else "notjson".
 */
export const WITHHELD = /^\W{0,3}(?:blocked|withheld|redacted|filtered)\b/i;
/** Card w1c: a page code's answer without the tool's own tab notes after it. */
export const answerOf = (text: string): string => text.split(/\n\nTab Context/)[0]!.trim();
export function unreadKind(text: string): "withheld" | "empty" | "notjson" {
  const t = answerOf(text);
  return t === "" ? "empty" : WITHHELD.test(t.slice(0, 120)) ? "withheld" : "notjson";
}

/** Card SE2b: the page made no slice of a text that is there: a piece of it, as it was cut before SE2, would have been withheld by the browser tool. */
export function heldBack(sum: { len: number; n?: number } | null): boolean {
  return sum !== null && sum.len > 0 && sum.n === 0;
}

/** Card SE2: the slice numbers the runner asks for: the page's own count where the sum gave one, else one a SLICE (a test's script); none of a text held back. */
export function replySlices(sum: { len: number; n?: number }): number[] {
  if (sum.len === 0 || heldBack(sum)) return [];
  const n = typeof sum.n === "number" && Number.isInteger(sum.n) && sum.n > 0 ? sum.n : Math.ceil(sum.len / SLICE);
  return Array.from({ length: n }, (_, k) => k);
}
