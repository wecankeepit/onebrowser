/**
 * What a signed-in page looks like, read by the daemon instead of by hand, M21.
 *
 * ## Why this exists
 *
 * `keepalive.signed_in_when` is the selector that separates "the session is
 * alive" from "no login wall appeared, which is not the same thing". Until now
 * somebody had to find that selector: open a CDP session on the profile, read
 * the rendered header, work out which link only exists when signed in, and
 * write it into the config. That was done by hand for Wired on 15 September and
 * runpod was waiting behind it.
 *
 * It does not need a person. The keep-alive already opens the profile's own
 * page in the profile's own browser — which is the one place this *can* be
 * read, because the header is script-rendered and a via read, with scripts
 * stripped, shows none of it. So while a profile is uncalibrated, the keep-alive
 * writes down what it saw and the owner reads candidates off the event log.
 *
 * ## What it can see
 *
 * Links whose path looks like an account page, images with an `alt`, and
 * buttons of one or two words or with an `aria-label` — read from the header
 * and navigation only, because that is where every site puts the control that
 * says who you are, and a whole page yields hundreds of links of which the
 * account control is one.
 *
 * It was links alone until LinkedIn, whose read came back "no account-path
 * links, no control words visible" on a page that was perfectly fine. Its
 * account control is a **"Me" button with an avatar**: no `/account` href, no
 * "My Account" text anywhere. A read that can only describe one site's shape
 * reports every other site as empty, and **an empty report looks exactly like
 * a working one**.
 *
 * ## What this is not
 *
 * **One capture proves nothing.** A link to `/account/profile` might appear only
 * when signed in, or it might be in the footer of every page on the site. The
 * only thing that separates those is a second capture in the other state, which
 * is exactly how the Wired marker was established: "My Account" 1 and "Sign In"
 * 0 signed in, against the reverse on `anon`.
 *
 * So this records a *side of a comparison* and says so. It does not propose a
 * selector, it does not write config, and nothing downstream reads it: the
 * verdict logic is untouched, an uncalibrated profile still answers `unknown`.
 * A capture that quietly became a calibration would be the keep-alive marking
 * its own homework — the failure this whole field was added to prevent.
 *
 * ## The owner is in these pages
 *
 * An account menu's visible text is very often the account holder's name or
 * email address; saved account pages have the holder's in them. The event
 * log is read by the dashboard, shipped in reports, and quoted between
 * sessions. So text is printed only when every word in it is site furniture —
 * "Verify Subscription" yes, "Alex F" no — and anything else is reduced to
 * its length. Counts and selectors, never identity.
 */

/** Something that might mean "signed in", with everything identifying removed. */
export interface MarkerCandidate {
  /** A selector for it, built from what the element carries. */
  selector: string;
  /** Its visible text if generic, else how long the withheld text was. */
  text: string;
  /** How many elements this selector matches, because 1 and 7 differ. */
  matches: number;
  /**
   * Other ways of writing the same element, tried in order when the first does
   * not match. Absent once one has been confirmed against the page.
   */
  alternatives?: string[];
}

export interface MarkerCapture {
  /** Where this was read, which is half of what makes it comparable. */
  url: string;
  candidates: MarkerCandidate[];
  /**
   * What carries a counted phrase, when no candidate was proposed for it, M22.
   *
   * Shapes only — "a span with no href" — never attribute values. It exists so
   * that "the words are on the page and nothing described the element" is a
   * sentence the read can say, instead of the silence that sent two people
   * guessing about The Atlantic twice.
   */
  carrying?: string[];
  /**
   * Elements found in the DOM that Playwright could not be made to match by any
   * form tried. Reported as a count rather than hidden: it is the difference
   * between "this page has nothing" and "this page has something I cannot
   * describe", and only the second is a reason to widen the vocabulary.
   */
  unverified?: number;
  /**
   * Links that were on the page and were rejected only for not being
   * account-shaped, M22. A count and nothing else — no path, no text, no
   * attribute — so there is nothing here to redact.
   *
   * Google's account page is the case: its navigation links are
   * `personal-info`, `security`, `data-and-privacy` — furniture paths with no
   * identifier in them, and not one of them matching `ACCOUNT_PATHS`, because
   * on that site the whole page *is* the account page. The read answered "no
   * account-path links", which is true and reads exactly like a page with
   * nothing on it, and the profile was calibrated by hand instead.
   *
   * `ACCOUNT_PATHS` is deliberately not widened to cover this — "any furniture
   * path on a claimed host" admits `/about`, `/help` and `/terms`, all present
   * when signed out, and a marker drawn from that pool would answer `ok` to a
   * signed-out browser. That trades a confident empty answer for a confident
   * wrong one, and this probe's whole invariant is that a wrong marker costs
   * `unknown` and never a false `ok`.
   *
   * So the count is reported instead. It turns "nothing here" into "something
   * here that I am not allowed to guess about", which is an instruction rather
   * than a silence.
   */
  other_links?: number;
  /** Visible occurrences of each counted phrase, the other half. */
  words: Record<string, number>;
}

/**
 * Paths that tend to exist only for somebody with an account.
 *
 * Deliberately a short list of the obvious ones rather than a clever rule. A
 * wrong guess here costs a candidate the owner ignores; a clever rule that
 * nobody can predict costs them the ability to check the daemon's reasoning.
 */
const ACCOUNT_PATHS = [
  "/account",
  "/profile",
  "/my-account",
  "/myaccount",
  "/subscription",
  "/subscriptions",
  "/settings",
  "/preferences",
  // `/me` is the shape the manager named and the list did not have. The
  // Atlantic's "my account" was counted as text and proposed as no selector,
  // twice, and a missing path is one of the two reasons that happens.
  "/me",
  "/logout",
  "/signout",
  "/sign-out",
  "/log-out",
];

/**
 * The phrases worth counting.
 *
 * "Sign in" present and "Sign out" absent is the whole signal, and neither is
 * anybody's name. Bare "account", "subscribe" and "subscription" were in this
 * list until it was run over the real Wired homepage, which answered `account`
 * **168** — a word that appears in every menu, every footer and half the
 * marketing copy discriminates nothing. Phrases only, and only ones whose
 * presence means something.
 */
const COUNTED_PHRASES = [
  "sign in",
  "log in",
  "sign out",
  "log out",
  "my account",
  "create account",
];

/**
 * Words that are site furniture rather than a person.
 *
 * Text is printed only when **every** word in it is one of these. "Verify
 * Subscription" and "Saved Stories" pass and are exactly what the owner
 * needs in order to tell one candidate from another; "Alex F" and "someone@example.com" do not, and get their length instead.
 *
 * The first version of this rule demanded an exact match against the counted
 * phrases, and the real page reduced four of its six candidates to
 * "(withheld, 19 chars)" — safe, and useless. The list is still short and will
 * still withhold ordinary UI text it has not met; that is the direction to err
 * in, and the selector and count survive either way.
 */
const SAFE_WORDS = new Set([
  "a", "an", "the", "and", "or", "my", "your", "of", "to",
  "account", "accounts", "profile", "settings", "preferences",
  "sign", "log", "in", "out", "on", "off", "up",
  "subscribe", "subscription", "subscriptions", "subscriber",
  "saved", "stories", "story", "products", "newsletter", "newsletters",
  "verify", "manage", "benefits", "help", "support", "billing",
  "member", "membership", "renew", "gift", "link", "linked",
  "options", "option", "menu", "dashboard", "portal", "hub",
  "view", "read", "reading", "list", "lists", "library", "history",
  "bookmarks", "favorites", "favourites", "following", "notifications",
  // Chrome furniture that showed up in the real header reads.
  "menu", "search", "home", "close", "open", "more", "me", "you", "my",
  "network", "messaging", "notification", "feed", "explore", "for", "business",
]);

/**
 * Is this text safe to write into the event log?
 *
 * Every word must be site furniture. An account menu that says "Alex" or an email address gets its length recorded instead — which is still useful,
 * because a marker whose text changes per person is a marker the owner
 * should not calibrate on.
 */
export function safeText(text: string): string {
  const trimmed = text.replace(/\s+/g, " ").trim();
  if (trimmed === "") return "(no text)";
  if (trimmed.length > 40) return `(withheld, ${trimmed.length} chars)`;
  const words = trimmed.toLowerCase().split(/[^a-z]+/).filter(Boolean);
  if (words.length > 0 && words.every((word) => SAFE_WORDS.has(word))) return trimmed;
  return `(withheld, ${trimmed.length} chars)`;
}

/**
 * The furniture-only tail of a phrase, or null if there is none, M22.
 *
 * **A selector is text too.** The Washington Post's read printed
 * `button[aria-label="example.com - account options"]` with the *text* withheld
 * as "(withheld, 29 chars)" — and the owner's account identifier went into
 * the event store anyway, in the selector, because only the `text` field went
 * through `safeText`. The redaction was applied to the field that was easy to
 * see and not to the one that carried the value.
 *
 * So a label that is not entirely furniture is never printed whole. Its
 * furniture-only suffix becomes a `$=` match — `[aria-label$="account
 * options"]` — which is a real selector, counted against the page like every
 * other before it is proposed, and carries nothing about who is signed in. A
 * label with no furniture tail at all yields nothing and the candidate is
 * reported as a count.
 */
export function furnitureSuffix(label: string): string | null {
  const words = label.trim().split(/\s+/);
  let start = words.length;
  while (start > 0) {
    const word = words[start - 1]!.toLowerCase().replace(/[^a-z]/g, "");
    if (word === "" || !SAFE_WORDS.has(word)) break;
    start -= 1;
  }
  if (start === 0) return null; // The whole thing is furniture; the caller prints it.
  const tail = words.slice(start).join(" ");
  // One word is too weak to identify a control — "options" alone matches
  // anything — so a suffix is only worth proposing at two or more.
  return tail.split(/\s+/).length >= 2 ? tail : null;
}

/**
 * Is every segment of this path site furniture, M22?
 *
 * Paths are selectors here, and a selector is text. See `furnitureSuffix` for
 * the aria-label half of the same lesson.
 */
export function pathIsFurniture(path: string): boolean {
  const segments = path.split("/").filter(Boolean);
  if (segments.length === 0) return false;
  return segments.every((segment) => {
    const words = segment.toLowerCase().split(/[^a-z]+/).filter(Boolean);
    // A segment that is all digits, or carries any, is an identifier.
    if (/\d/.test(segment)) return false;
    return words.length > 0 && words.every((word) => SAFE_WORDS.has(word));
  });
}

/** Does this href look like a page only an account holder has? */
export function isAccountPath(href: string): boolean {
  let path: string;
  try {
    path = new URL(href, "https://example.invalid").pathname.toLowerCase();
  } catch {
    return false;
  }
  return ACCOUNT_PATHS.some((known) => path === known || path.startsWith(`${known}/`));
}

/**
 * The page's own reading, done in the page.
 *
 * ## The header is a ranking, not a filter
 *
 * The region filter excluded the one element that mattered on The Verge: an
 * `<a href="/account/profile">ACCOUNT</a>`, visible, and **not inside any
 * `header`, `nav` or `[role=navigation]`**. The read reported nothing while the
 * owner could see the control on screen, and the Atlantic's "my account" —
 * counted as text, proposed as no selector — is almost certainly the same
 * shape.
 *
 * The region was chosen for a good reason: a whole page yields hundreds of
 * links and the account control is one of them. But "where a site puts its
 * account control" is a convention, not a rule, and a filter built on a
 * convention reports every site that breaks it as empty — which looks exactly
 * like a site that has nothing. So an account-shaped link is a candidate
 * wherever it sits, and being in the header only decides where it ranks.
 *
 * Visibility is the point and it is not in the HTML: the manager's by-hand
 * capture found eleven raw "Sign In" hits in the Wired markup, every one of
 * them an i18n string in a JSON blob and none of them rendered. Only the live
 * DOM can tell those apart, which is why this runs in the browser rather than
 * over the saved snapshot.
 */
const READ_PAGE = `(() => {
  const visible = (el) => {
    const rect = el.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return false;
    const style = window.getComputedStyle(el);
    return style.visibility !== "hidden" && style.display !== "none";
  };

  /**
   * The header and the navigation, and nothing else.
   *
   * A whole page yields hundreds of links and the account control is one of
   * them; the header is where every site puts the thing that says who you are.
   * Falling back to the document when a page has no header keeps a site with
   * unusual markup from reading as empty, which is the failure that looks like
   * a working read.
   */
  const regions = [...document.querySelectorAll("header, nav, [role=navigation], [role=banner]")];
  const roots = regions.length > 0 ? regions : [document.body].filter(Boolean);

  /**
   * One element counted once, however many regions contain it.
   *
   * A nav inside a header is two roots over the same subtree, and Wired's page
   * has ten of them. Counting per occurrence made the account link read x5 when
   * the page renders it twice — and since candidates are ordered by count, the
   * most deeply nested element would have outranked the real marker.
   */
  const within = (selector) => {
    const seen = new Set();
    for (const root of roots) for (const el of root.querySelectorAll(selector)) seen.add(el);
    return [...seen].filter(visible);
  };

  // Every visible link in the document, noting which are in the header. The
  // ranking, and why it is a ranking rather than a filter, is above READ_PAGE.
  const inRegion = new Set(within("a[href]"));
  const inRegion2 = new Set(within("button, [role=button]"));
  const links = [...document.querySelectorAll("a[href]")]
    .filter(visible)
    .map((a) => ({
      href: a.getAttribute("href") || "",
      text: a.innerText || "",
      in_region: inRegion.has(a),
    }));

  // An avatar is the account control on a great many sites, and its alt text is
  // very often the account holder's name — which is why alt is read and then
  // handled like every other piece of text rather than trusted.
  // Images stay in the header. An avatar is a header thing; widening this to
  // the document reported fifty-four article thumbnails as candidates, all
  // sharing one selector, and crowded the real ones out of the message.
  const images = within("img[alt]").map((img) => ({
    alt: img.getAttribute("alt") || "",
    selector: img.getAttribute("alt") ? "img[alt]" : "img",
  }));

  // Buttons of one or two words, or with an aria-label: "Me", "Account",
  // "Sign out". LinkedIn's account menu is one of these and has no link at all.
  const buttonEls = [...document.querySelectorAll("button, [role=button]")].filter(visible);
  const buttons = buttonEls
    .map((b) => ({
      label: b.getAttribute("aria-label") || "",
      text: (b.innerText || "").trim(),
      // **Which element this actually is.** The set above matches two different
      // things and the selector has to name the one that matched: a
      // \`<div role="button">\` described as \`button:...\` is a selector that
      // matches nothing, handed over as though it had been measured.
      tag: b.tagName.toLowerCase(),
      role: b.getAttribute("role") || "",
      in_region: inRegion2.has(b),
    }))
    .filter((b) => b.label !== "" || (b.text !== "" && b.text.split(/\\s+/).length <= 2));

  // Outermost regions only, for the same reason: a nav inside a header would
  // otherwise have its text counted twice and every control word with it.
  const outer = roots.filter((r) => !roots.some((other) => other !== r && other.contains(r)));
  const region = outer.map((r) => r.innerText || "").join(" ");

  /**
   * What carries a phrase, when nothing else found it.
   *
   * The Atlantic counted "my account" in its visible text and proposed no
   * selector for it, twice, through two different gaps. A read that can say
   * "the words are here and I cannot describe the element" ends that loop; one
   * that only says "no account-path links" sends somebody guessing.
   *
   * Shapes only — tag, whether it has an href or a role — never the attribute
   * values, which is where the Washington Post's identifier lived.
   */
  const phrases = ["my account", "sign out", "log out", "account"];
  const carriers = [];
  for (const el of [...document.querySelectorAll("a,button,span,div,li")].filter(visible)) {
    const text = (el.innerText || "").replace(/\s+/g, " ").trim().toLowerCase();
    if (!phrases.includes(text)) continue;
    // The smallest element carrying it: skip one that has a child carrying it.
    if ([...el.querySelectorAll("*")].some((c) => (c.innerText || "").trim().toLowerCase() === text)) continue;
    carriers.push({
      phrase: text,
      tag: el.tagName.toLowerCase(),
      has_href: el.hasAttribute("href"),
      role: el.getAttribute("role") || "",
      // The path only, never the query, and only so the shaping below can say
      // whether it is safe to print. The Atlantic's control turned out to be a
      // link, and "a link" alone still left nobody able to act.
      href: el.getAttribute("href") || "",
    });
  }
  const body = document.body ? document.body.innerText || "" : "";
  return { links, images, buttons, carriers, region, body };
})()`;

interface RawRead {
  links: Array<{ href: string; text: string; in_region?: boolean }>;
  images?: Array<{ alt: string; selector: string }>;
  buttons?: Array<{
    label: string;
    text: string;
    tag?: string;
    role?: string;
    in_region?: boolean;
  }>;
  /** The header and nav text only, which is where the control words live. */
  region?: string;
  /** M22: what carries a counted phrase, in shapes only. See the read. */
  carriers?: Array<{
    phrase: string;
    tag: string;
    has_href: boolean;
    role: string;
    href?: string;
  }>;
  body: string;
}

/** Just enough of a Playwright page for this to be testable without a browser. */
export interface Readable {
  url(): string;
  evaluate(script: string): Promise<unknown>;
  /**
   * How many elements a selector matches, in Playwright's own terms.
   *
   * Optional so the pure shaping stays testable without a browser — but a
   * capture taken without it reports selectors nobody has checked, which is
   * how a selector that matches nothing reached the owner's config.
   */
  count?(selector: string): Promise<number>;
}

/**
 * Read the candidates off a live page, and **check that each one works**.
 *
 * The checking is the lesson, paid for twice. This read found LinkedIn's
 * account control, named it `button:text-is("Me"):visible`, the manager wrote
 * that into the owner's config, and the next keep-alive waited ten seconds
 * and saw nothing — on the page the read had just found it on. The element was
 * real and visible and a `<button>` whose text is "Me"; the selector still
 * matched **zero** elements in Playwright's engine, with and without
 * `:visible`.
 *
 * The read describes the DOM in its own terms. The check asks Playwright. Those
 * are two different languages, and a selector is a sentence in the second one —
 * so proposing one without asking Playwright whether it parses is proposing a
 * translation nobody checked. An empty read says "I found nothing" and sends
 * somebody looking; a read that hands over a selector matching nothing says
 * "here it is" with the authority of a measurement, and is worse.
 *
 * So every candidate is counted through the page before it is reported, and
 * alternatives are tried in order until one matches. What comes out is not what
 * the DOM suggested — it is what Playwright confirms it can find.
 *
 * Never throws: a capture is a convenience, and a keep-alive that failed
 * because its note-taking failed would be a worse daemon than one that takes no
 * notes.
 */
export async function capture(page: Readable): Promise<MarkerCapture> {
  const url = page.url();
  let read: RawRead;
  try {
    read = (await page.evaluate(READ_PAGE)) as RawRead;
  } catch {
    return { url, candidates: [], words: {} };
  }

  const shaped = summarise(url, read);
  if (!page.count) return shaped;

  const checked: MarkerCandidate[] = [];
  for (const candidate of shaped.candidates) {
    let landed: { selector: string; matches: number } | null = null;
    for (const form of [candidate.selector, ...(candidate.alternatives ?? [])]) {
      const matches = await page.count(form).catch(() => 0);
      if (matches > 0) {
        landed = { selector: form, matches };
        break;
      }
    }
    // A candidate no form of which Playwright can find is not reported at all.
    // It is not a lead; it is a lead that would waste somebody's afternoon.
    if (landed) checked.push({ ...candidate, ...landed, alternatives: undefined });
  }
  return { ...shaped, candidates: checked, unverified: shaped.candidates.length - checked.length };
}

/**
 * The path of a href, without the query.
 *
 * A selector built from a full href is a selector that breaks on the next
 * visit: Wired's account link carries `?stc=benefits`, and LinkedIn hangs
 * tracking parameters on everything. The path is the stable half.
 */
export function pathOf(href: string): string | null {
  try {
    return new URL(href, "https://example.invalid").pathname;
  } catch {
    return null;
  }
}

/** The pure half, so the shaping is tested without a browser. */
export function summarise(url: string, read: RawRead): MarkerCapture {
  const byHref = new Map<string, { text: string; matches: number; in_region: boolean }>();
  let furnitureLinks = 0;
  for (const link of read.links ?? []) {
    if (!isAccountPath(link.href)) {
      /**
       * Counted, not proposed, and counted **without** the furniture test.
       *
       * The first version gated this on `pathIsFurniture`, which rejected
       * Google's own links — "personal", "info", "privacy" are not in a word
       * list built for account-link vocabulary — so the sentence never fired on
       * the one page it was written for. Reverse-engineering that list from the
       * answer is exactly the creep the manager refused; the honest fix is that
       * **a count leaks nothing**, so it needs no redaction gate at all.
       *
       * Only a number ever leaves this branch. Nothing about the link's path,
       * text or attributes is kept.
       */
      if (pathOf(link.href) !== null) furnitureLinks += 1;
      continue;
    }
    // The href as written, which is what a selector has to match. Two copies of
    // one link — Wired's account menu renders exactly two — is one candidate
    // with a count of two, not two candidates.
    // Keyed by path, not href: `/account/profile` and
    // `/account/profile?stc=benefits` are one control rendered twice, and a
    // selector written from the second breaks on the next visit.
    const path = pathOf(link.href);
    if (path === null) continue;
    /**
     * A path can carry identity too, M22.
     *
     * `/account/profile` is furniture; `/u/alex-sample` and
     * `/users/48213/settings` are not, and a selector built from either would
     * put the owner into the event store the way the Post's aria-label did.
     * The same test as everywhere else: every segment must be site furniture or
     * a number-free word, and a path that fails it is skipped rather than
     * printed — the account link on such a site is found by its text instead,
     * or not at all, which is the honest outcome.
     */
    if (!pathIsFurniture(path)) continue;
    const existing = byHref.get(path);
    if (existing) {
      existing.matches += 1;
      // One copy in the header is enough to rank the whole candidate there.
      existing.in_region = existing.in_region || link.in_region === true;
    } else {
      byHref.set(path, {
        text: safeText(link.text),
        matches: 1,
        in_region: link.in_region === true,
      });
    }
  }

  /**
   * And the shapes that are not links, M21.
   *
   * LinkedIn's candidate read came back empty — "no account-path links, no
   * control words visible" — and the page was not the problem. Its signed-in
   * header has no `/account` link and no "My Account" text anywhere: the
   * account control is a **"Me" button with an avatar**, which the old
   * vocabulary could not describe at all. A read that can only see one site's
   * shape reports every other site as empty, and an empty report looks exactly
   * like a working one.
   */
  const extras: MarkerCandidate[] = [];

  const byAlt = new Map<string, number>();
  for (const image of read.images ?? []) {
    const alt = (image.alt ?? "").trim();
    if (alt === "") continue;
    byAlt.set(alt, (byAlt.get(alt) ?? 0) + 1);
  }
  for (const [alt, matches] of byAlt) {
    // An avatar's alt is usually the account holder's name, so it goes through
    // the same gate as every other piece of text and usually prints as a
    // length. That is still the signal: an image whose alt is a person is an
    // image that only exists when somebody is signed in.
    extras.push({ selector: `img[alt]:visible`, text: safeText(alt), matches });
  }

  const byButton = new Map<
    string,
    { text: string; matches: number; alternatives: string[]; in_region: boolean }
  >();
  for (const button of read.buttons ?? []) {
    const label = (button.label || button.text || "").trim();
    if (label === "") continue;
    /**
     * `text-is`, not `has-text`, M21.
     *
     * Playwright's `has-text` is a case-insensitive **substring** match, so
     * `button:has-text("Me")` also matches "Messaging" and "Home" — and
     * LinkedIn's header has both. A read that exists so nobody writes a
     * selector from memory must not hand back a selector that quietly matches
     * the wrong control; that is the same mistake arriving by a politer route.
     *
     * `:visible` on the aria-label form because an attribute match is exact
     * already and visibility is the part that still matters.
     */
    /**
     * The element that matched, not the one we hoped for.
     *
     * `within("button, [role=button]")` matches two different things and this
     * emitted `button:` for both. LinkedIn's account control is the second
     * kind, so the read found it, described it as a `<button>`, and handed over
     * a selector that matched nothing — the manager wrote it into the config
     * and the very next keep-alive answered "did not appear" on the page the
     * read had just found it on.
     *
     * That is worse than the empty read it replaced. An empty read says "I
     * found nothing"; this said "here it is" and was wrong, with the authority
     * of a measurement behind it.
     */
    const base =
      button.tag && button.tag !== "button"
        ? `${button.tag}[role="${button.role || "button"}"]`
        : "button";

    /**
     * Several ways of saying the same element, tried in order, M21.
     *
     * `:text-is` matches **the smallest element containing the text**, so a
     * button whose label sits in a nested span — which LinkedIn's does, and
     * which is ordinary markup — is not matched by `button:text-is("Me")` at
     * all. That selector counted zero on a page where the element was right
     * there, and the count is the only reason anybody knows.
     *
     * So the role form comes first, because "a button whose accessible name is
     * Me" is what is actually meant and it is indifferent to where the text
     * sits; then the descendant form; and `:text-is` last, for the flat markup
     * where it is the tightest of the three. Which one is reported is decided
     * by the page, not here.
     */
    const raw = button.label || button.text;
    const escaped = raw.replace(/"/g, '\\"');
    /**
     * Only a label that is entirely furniture goes into a selector whole; see
     * `furnitureSuffix`. Anything else is matched by its furniture tail, or not
     * proposed at all.
     */
    const printable = safeText(raw) === raw.replace(/\s+/g, " ").trim();
    const tail = printable ? null : furnitureSuffix(raw);
    const labelForms = printable
      ? [`${base}[aria-label="${escaped}"]:visible`, `role=button[name="${escaped}"]`]
      : tail
        ? [`${base}[aria-label$="${tail.replace(/"/g, '\\"')}"]:visible`]
        : [];

    /**
     * Nothing at all, rather than `[aria-label]` alone.
     *
     * A bare attribute selector matches every labelled button on the page — a
     * lead that would waste somebody's afternoon and then be believed, because
     * it came from a measurement. A candidate with no safe way to name it is
     * dropped and counted, which is the same rule as a candidate no form of
     * which Playwright can find.
     */
    if (button.label && labelForms.length === 0) continue;
    /**
     * And the same for a button named only by its text (3 November 2026). bcpl's read of a signed-in WSJ article
     * withheld the account button's text as "(withheld, 15 chars)" and printed it whole in `role=button[name="…"]`
     * beside it: the account holder's name went into the event store through the selector, as M22's aria-label did.
     * Text that is not entirely control words names no selector, and the candidate is dropped.
     */
    if (!button.label && !printable) continue;

    const selector = button.label
      ? labelForms[0]!
      : `role=button[name="${escaped}"]`;
    const alternatives = button.label
      ? labelForms.slice(1)
      : [
          `${base}:has(:text-is("${escaped}")):visible`,
          `${base}:text-is("${escaped}"):visible`,
          `${base}:has-text("${escaped}")`,
        ];
    const existing = byButton.get(selector);
    if (existing) {
      existing.matches += 1;
      existing.in_region = existing.in_region || button.in_region === true;
    }
    else
      byButton.set(selector, {
        text: safeText(label),
        matches: 1,
        alternatives,
        in_region: button.in_region === true,
      });
  }
  for (const [selector, found] of [...byButton.entries()].sort(
    // Header first, as for links: a convention is a good tie-breaker.
    ([, a], [, b]) => Number(b.in_region) - Number(a.in_region) || b.matches - a.matches,
  )) {
    extras.push({
      selector,
      text: found.text,
      matches: found.matches,
      alternatives: found.alternatives,
    });
  }

  // The header and nav text where there is one, because that is where a
  // control word means something: "sign in" in an article's body is prose.
  const body = (read.region ?? read.body ?? "").toLowerCase();
  const words: Record<string, number> = {};
  for (const word of COUNTED_PHRASES) {
    const count = body.split(word).length - 1;
    if (count > 0) words[word] = count;
  }

  /**
   * Phrases that are on the page and have no candidate, described by shape.
   * Computed after the candidates so it can say only what is left unexplained.
   */
  const named = new Set<string>();
  for (const carrier of read.carriers ?? []) {
    /**
     * A link whose path carries an identifier still has a name, M22.
     *
     * The Atlantic's "my account" is a link to a per-account path, so the path
     * can never be a selector — it would leak, and it would be different for
     * every reader. Its **accessible name** is stable and is furniture by
     * construction, because it came from the counted-phrase list.
     *
     * This is the gap three rounds of narrowing led to: links were only ever
     * proposed by path, so a site that puts an identifier in the path had no
     * candidate at all while its control sat in plain sight with a perfectly
     * good name on it.
     */
    if (carrier.tag === "a" && carrier.has_href) {
      const path = carrier.href ? pathOf(carrier.href) : null;
      if (path === null || !pathIsFurniture(path)) {
        const name = carrier.phrase.replace(/"/g, '\\"');
        extras.push({
          selector: `role=link[name="${name}" i]`,
          text: carrier.phrase,
          matches: 1,
          alternatives: [`a:text-is("${name}"):visible`, `a:has-text("${name}")`],
        });
        continue;
      }
    }

    /**
     * For a link, the path as well — when the path is safe to print.
     *
     * "A link" narrowed The Atlantic from nothing to something and still left
     * nobody able to act: the path is what says whether the account-path list
     * is missing a shape or the path carries an identifier. A path that fails
     * the furniture test is described rather than printed, which is the same
     * rule the selectors follow.
     */
    const path = carrier.href ? pathOf(carrier.href) : null;
    const where =
      path === null
        ? ""
        : pathIsFurniture(path)
          ? ` to ${path}`
          : " to a path that carries a name or a number";
    const shape =
      carrier.tag === "a" && carrier.has_href
        ? `a link${where}`
        : carrier.tag === "a"
          ? "an anchor with no href"
          : carrier.role === "button" || carrier.tag === "button"
            ? "a button"
            : `a <${carrier.tag}>`;
    named.add(`"${carrier.phrase}" is ${shape}`);
  }

  return {
    url,
    ...(named.size > 0 ? { carrying: [...named].sort() } : {}),
    candidates: [
      /**
       * Header links first, then the rest, each group by how often it renders.
       *
       * Ordered **here** and not again afterwards. A second sort over the
       * combined list by `matches` alone undid this one: a footer link
       * rendering three times outranked the header's account link rendering
       * twice, which is precisely the ranking this replaced a filter with.
       * The buttons keep their own order below, since they have no region.
       */
      ...[...byHref.entries()]
        .sort(
          ([pathA, a], [pathB, b]) =>
            Number(b.in_region) - Number(a.in_region) ||
            b.matches - a.matches ||
            // Deterministic, so two runs over one page report the same order
            // and a diff of two captures is about the page rather than the map.
            pathA.localeCompare(pathB),
        )
        .map(([path, found]) => ({
          selector: `a[href="${path}"]:visible`,
          text: found.text,
          matches: found.matches,
          /**
           * A link's href need not start with a slash, M22.
           *
           * Google's account page writes `href="personal-info"` — the
           * attribute is literally relative, with no leading slash — so
           * `a[href="/personal-info"]` counts **zero** while the link sits
           * plainly in the DOM. `pathOf` resolves it to a path, which is right
           * for deciding whether it is furniture and wrong for building a
           * selector, and the verification step then drops the candidate for
           * matching nothing. The read came back with one useless suggestion
           * and the manager calibrated that profile by hand from the live page.
           *
           * Both other forms are derived from `path`, which has already been
           * through `pathIsFurniture` — never from the href as written, which
           * can carry a query with an account in it.
           *
           * The suffix form is last because it is the loosest: `$="account"`
           * would match `/my-account` too. It is still better than nothing,
           * and `capture` counts whichever form lands, so a loose match shows
           * up as a large count rather than as a confident wrong answer.
           */
          alternatives: [
            `a[href="${path.replace(/^\//, "")}"]:visible`,
            `a[href$="${path.replace(/^\//, "")}"]:visible`,
          ],
        })),
      ...extras,
    ],
    ...(furnitureLinks > 0 ? { other_links: furnitureLinks } : {}),
    words,
  };
}

/** How many candidates go in one event, so a nav-heavy site cannot flood it. */
export const MAX_REPORTED = 6;

/**
 * The page a capture read, as the candidate line names it: its origin and path, never its query or fragment (plan
 * 9deba59). The line is an event, kept for months, and a page's query can carry what its visit was for: 16 of
 * pgcmls's lines held NYT's purchase-confirmation token after a library redemption.
 */
export function pageOf(url: string): string {
  try {
    const parsed = new URL(url);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return url.split(/[?#]/)[0]!;
  }
}

/**
 * The event's message.
 *
 * Written to be read by a person deciding what to put in `signed_in_when`, and
 * written to keep saying that one of these is not an answer.
 */
export function describe(capture: MarkerCapture, profile: string): string {
  const shown = capture.candidates.slice(0, MAX_REPORTED);
  const more = capture.candidates.length - shown.length;
  const found =
    shown.length === 0
      ? "no account-path links"
      : shown
          .map((c) => `${c.selector} ×${c.matches} ${c.text}`)
          .join("; ") + (more > 0 ? `; and ${more} more` : "");
  const words = Object.entries(capture.words)
    .map(([word, count]) => `"${word}" ${count}`)
    .join(", ");
  const carrying =
    capture.carrying && capture.carrying.length > 0
      ? ` — on the page but not described: ${capture.carrying.join("; ")}`
      : "";
  const unverified =
    capture.unverified && capture.unverified > 0
      ? ` (${capture.unverified} more the DOM showed and no selector could match)`
      : "";
  /**
   * The sentence that turns an empty answer into an instruction.
   *
   * Only when nothing was proposed, because that is the case that reads as "the
   * page has nothing on it". Alongside candidates it would be noise.
   */
  const furniture =
    shown.length === 0 && capture.other_links
      ? `, though the page carried ${capture.other_links} other link(s) — none of them account-shaped, ` +
        "so nothing here is evidence of being signed in by shape alone and this profile needs a hand " +
        "reading against a signed-out capture"
      : "";
  return (
    `${profile} is uncalibrated; read ${pageOf(capture.url)} and found ${found}${unverified}${carrying}${furniture}` +
    (words ? ` — visible text: ${words}` : " — no control words visible") +
    ". One capture is one side of a comparison: take another in the other state " +
    "before choosing signed_in_when."
  );
}
