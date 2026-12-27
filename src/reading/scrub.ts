/**
 * M27: the one pass every byte leaves the daemon through.
 *
 * **The postcondition is the requirement.** "No publisher URL reaches the
 * tablet" is not a rule this code must remember to honour — it is what
 * `surviving()` checks, on the bytes, at the one place they all pass. See
 * `docs/m27-reading-path.md`.
 *
 * Deliberately **not** a list of attribute names. The defect measured in
 * PhantomStream on 16 September was four `gate(url, kind)` calls covering four
 * media kinds while a stylesheet strolled past all of them and pulled a
 * background image of its own — *CSS is a kind that contains all the other
 * kinds*. A pass that enumerates nothing cannot be walked around by a kind
 * nobody thought of, so this rewrites **every attribute value**, whatever it is
 * called, and every string of CSS.
 */

/** A publisher URL in, the daemon's own path out. Never a URL from a client. */
export type Rewrite = (url: string) => string;

/**
 * Absolute references a browser would fetch: `https://x`, `http://x`, and the
 * protocol-relative `//x` — which resolves against the *viewer's* scheme and
 * would reach the publisher just as surely.
 *
 * A **relative** URL needs no rewriting and is safe by construction: the viewer
 * resolves it against the viewer's own origin, which is the daemon. It cannot
 * reach a publisher by accident; at worst it 404s on us.
 */
const ABSOLUTE = /(?:https?:)?\/\/[^\s"'<>()\\]+/gi;

/** Is this one of ours already? Rewriting twice must not corrupt a path. */
function isOurs(url: string, ours: string): boolean {
  return url.startsWith(ours);
}

/**
 * Rewrite every absolute reference in one string.
 *
 * Exported because the proxy needs exactly this when it **serves** a stylesheet
 * — a CSS body carries its own `url()` and `@import`, and serving it verbatim
 * puts the publisher back in the tablet's reach one hop later. Two
 * implementations of one rule is the same defect waiting in a different shape,
 * so there is one.
 */
export function rewriteUrlsIn(text: string, rewrite: Rewrite, ours: string): string {
  return rewriteString(text, rewrite, ours);
}

/**
 * The same question as `rewriteUrlsIn`, asked rather than answered: **which
 * absolute references in this string are not ours?**
 *
 * It exists because `surviving()` walks a *payload* — attribute values and the
 * text of style nodes — and a bare string is neither, so handing it one returns
 * `[]` from a checker that never looked. That is the shape this file already
 * warns about twice, met a third time by using a checker outside the structure
 * it was built for. One rule, two directions, both on strings.
 */
export function survivingUrlsIn(text: string, ours: string): string[] {
  const found: string[] = [];
  for (const match of text.matchAll(ABSOLUTE)) {
    if (!isOurs(match[0], ours)) found.push(match[0]);
  }
  return found;
}

function rewriteString(text: string, rewrite: Rewrite, ours: string): string {
  return text.replace(ABSOLUTE, (url) => (isOurs(url, ours) ? url : rewrite(url)));
}

/**
 * Every absolute reference still in this payload that is not ours.
 *
 * The assertion half, and it reads the same structures the rewriter writes —
 * **on purpose**. A checker that walked the payload differently could pass
 * while the rewriter missed a branch, which is a test agreeing with itself
 * about the wrong call.
 */
export function surviving(value: unknown, ours: string): string[] {
  const found: string[] = [];
  walk(value, {
    onText: (text) => {
      for (const match of text.matchAll(ABSOLUTE)) {
        if (!isOurs(match[0], ours)) found.push(match[0]);
      }
      return text;
    },
  });
  return found;
}

/** What a scrubber remembers between events. */
export interface Scrubber {
  scrub<T>(event: T): T;
  /**
   * The postcondition, checked with **this scrubber's own memory**.
   *
   * The standalone `surviving()` cannot know which ids were style nodes, so it
   * checks less than the scrubber rewrites — a checker weaker than the thing it
   * checks is worse than none, because it reports clean. Use this one.
   */
  surviving(event: unknown): string[];
  /** The ids of nodes whose text is CSS, so a later text mutation is known. */
  styleNodes: ReadonlySet<number>;
}

/**
 * A scrubber for one reading session.
 *
 * Stateful, because two things span events. The id→URL map belongs to the
 * session — a client asks for an item id and never a URL — and **which nodes
 * hold CSS** is only knowable from the snapshot and from `adds`: a later
 * `texts` mutation carries an id and a string, and nothing in it says whether
 * that string is stylesheet or prose.
 */
export function createScrubber(options: { rewrite: Rewrite; ours: string }): Scrubber {
  const { rewrite, ours } = options;
  const styleNodes = new Set<number>();

  return {
    styleNodes,
    scrub<T>(event: T): T {
      const walked = walk(event, {
        styleNodes,
        onText: (text) => rewriteString(text, rewrite, ours),
      }) as T;
      return correctMetaHref(walked);
    },
    surviving(event: unknown): string[] {
      const found: string[] = [];
      walk(event, {
        styleNodes,
        onText: (text) => {
          for (const match of text.matchAll(ABSOLUTE)) {
            if (!isOurs(match[0], ours)) found.push(match[0]);
          }
          return text;
        },
      });
      return found;
    },
  };
}

interface Visitor {
  /** Called for every string the tablet's browser might fetch from. */
  onText: (text: string) => string;
  styleNodes?: Set<number>;
}

/**
 * Walk a payload, visiting the strings that are **fetched from** rather than
 * merely displayed.
 *
 * That distinction is the whole of the design here, and it is structural rather
 * than a guess:
 *
 * - **Every attribute value** is visited, because any of them may be fetched
 *   and enumerating the ones that are is the mistake this exists to avoid. The
 *   cost is accepted: a URL written in prose inside `alt` or `title` is
 *   rewritten too. That changes a caption and protects a reader, which is the
 *   right way round.
 * - **A text node's content is not**, because prose is displayed and not
 *   fetched, and rewriting an article's own words would corrupt the reading.
 * - **Except where rrweb says it is CSS.** `isStyle: true` on a text node is
 *   rrweb's own mark (`types/src/index.ts:885`), and `_cssText` is where an
 *   inlined stylesheet lands. One fact, in the payload, rather than a guess
 *   about tag names.
 */
function walk(value: unknown, visitor: Visitor, inAttributes = false): unknown {
  if (typeof value === "string") {
    /**
     * **Visited by default; the exceptions are prose and they are below.**
     *
     * This used to be `inAttributes ? visit : leave` — attribute values in,
     * everything else out — and *everything else* silently contained the
     * structural fields of the event itself. **Measured against a real rrweb
     * 2.1.4 recording on 16 September, the very first event leaked:**
     *
     *     {"type":4,"data":{"href":"http://publisher/article",...}}
     *
     * `metaEvent.data.href` is the page's own address. Not an attribute, not a
     * text node, so the walk went straight past it and `surviving()` — which
     * mirrors this walker — went past it too and reported clean. **The client
     * never names a URL was the requirement, and the first event named one.**
     *
     * Enumerated from rrweb's shipped types rather than from memory, the
     * event-level strings that can hold a URL are `metaEvent.data.href`,
     * `assetParam.url`, `SerializedCanvasArg.src` — **and
     * `styleSheetAddRule.rule`, which is CSS text arriving by mutation and was
     * missed by the same gap.** Four, today, and the list is rrweb's to grow.
     *
     * So the default is inverted rather than the instance patched. **A list of
     * fields to scrub is the enumeration this pass exists to avoid**, and it
     * would have been written against the version of rrweb we installed this
     * evening. Visiting everything and excepting prose is the same shape as
     * visiting every attribute rather than the ones we think are URLs.
     *
     * It costs nothing on ordinary strings: `onText` only rewrites what matches
     * an absolute-URL pattern, so `"div"` and `"button"` pass through untouched.
     */
    return visitor.onText(value);
  }
  if (Array.isArray(value)) {
    return value.map((item) => walk(item, visitor, inAttributes));
  }
  if (typeof value !== "object" || value === null) return value;

  const node = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};

  /**
   * `<base>` is the one element named here, and naming it does not breach the
   * non-enumeration rule — it **cannot affect the postcondition.**
   *
   * The rule exists to stop a *leak* escaping through an attribute nobody
   * listed. A base tag's `href` is rewritten either way; the only question is
   * *which of ours* it becomes, and both answers are ours. What is at stake is
   * correctness, not containment.
   *
   * And correctness is at stake, which the manager caught by testing what the
   * pass does rather than what it promises. `<base href="https://publisher/">`
   * became `<base href="/reading/item/1">` — nothing leaked, and **every
   * relative URL in the document then resolved against an asset path**:
   * `<img src="pic.png">` becomes `/reading/item/pic.png`, which is not the
   * picture and not anything.
   *
   * That silently falsified a load-bearing line in the design — *relative
   * references are safe by construction because the viewer resolves them
   * against us*. A surviving base is exactly the thing that makes it untrue.
   *
   * **Resolving relatives properly is not available to us.** It would mean
   * knowing which attribute values are URLs, and an attribute whose value is
   * `pic.png` is indistinguishable from one whose value is the word `pic.png`
   * without a list — which is the enumeration this pass exists to avoid. So
   * relatives stay relative, and the base is pointed at our root so that where
   * they land is **predictable and ours** rather than dependent on the viewer
   * page's own path.
   *
   * They still will not resolve to the asset. That is a fidelity limit, stated
   * in the design rather than assumed away: *no URL leaked* and *the page
   * works* are different properties, and this pass guarantees the first.
   */
  /**
   * **Walked first, corrected second — and the order is the whole of it.**
   *
   * The first version of this substituted a copied `attributes` object instead
   * of walking it, so every *other* attribute on a base tag passed through
   * untouched: `style="background:url(https://publisher/…)"` survived intact.
   * And because `surviving()` mirrors this walker by design, **the checker took
   * the same branch and was blind in exactly the place the rewriter was blind.**
   * Both reported clean on a payload carrying a publisher URL.
   *
   * A checker weaker than the code it checks is worse than none. **A checker
   * that shares the code's blind spot is worse still, because it agrees** — and
   * the structural mirroring that makes it trustworthy everywhere else is
   * precisely what made it useless here.
   *
   * So: walk everything, then override the one value. Overriding after the walk
   * spends an item id on the base URL that nothing will use, which is a
   * rounding error against a special case that cannot skip anything.
   */
  const isBase = node["tagName"] === "base";


  // A text node carrying CSS — from the snapshot, or from an `adds` subtree.
  const isStyleNode = node["isStyle"] === true;
  if (isStyleNode && typeof node["id"] === "number" && visitor.styleNodes) {
    visitor.styleNodes.add(node["id"] as number);
  }

  for (const [key, child] of Object.entries(node)) {
    if (key === "attributes" && typeof child === "object" && child !== null) {
      // Every value, no list.
      const walkedAttributes = walk(child, visitor, true) as Record<string, unknown>;
      // …and only then is the base's own href replaced, so that nothing on the
      // element escaped the walk on the way past.
      if (isBase && typeof walkedAttributes["href"] === "string") {
        walkedAttributes["href"] = "/";
      }
      out[key] = walkedAttributes;
      continue;
    }
    if (key === "textContent" && typeof child === "string") {
      out[key] = isStyleNode ? visitor.onText(child) : child;
      continue;
    }
    /**
     * A character-data mutation: `{ id, value }`. Whether that string is CSS is
     * not in the message — it is in whether that id was a style node when it
     * arrived, which is why this scrubber remembers.
     */
    if (key === "value" && typeof child === "string" && typeof node["id"] === "number") {
      const known = visitor.styleNodes?.has(node["id"] as number) ?? false;
      out[key] = known ? visitor.onText(child) : child;
      continue;
    }
    out[key] = walk(child, visitor, inAttributes);
  }
  return out;
}

/**
 * **The Meta event's `href` becomes our root, not an item id — the same ruling
 * as `<base>`, for the same reason.**
 *
 * `metaEvent.data.href` is the page's own address, and rrweb's replayer uses it
 * to set the mirror's base. The walk above already stops it leaking; **what is
 * left is which of ours it becomes, and that is correctness rather than
 * containment.** An item id as a base is exactly the bug found on `<base
 * href>`: every relative in the document then resolves against an asset path,
 * so `pic.png` becomes `/reading/item/pic.png`, which is not the picture and
 * not anything.
 *
 * So relatives resolve against **our root** — predictable and ours. We write
 * our own wrapper around the replayer, so what this field means to the viewer
 * is ours to define, and it means *the mirror's base is our root*.
 *
 * Applied after the walk and never instead of it, because a special case that
 * substitutes a value is a special case that can skip one: the first version of
 * the `<base>` correction replaced an attributes object unwalked, and every
 * other attribute on that element escaped — with `surviving()` agreeing,
 * because the checker mirrors the walker.
 */
function correctMetaHref<T>(event: T): T {
  if (typeof event !== "object" || event === null) return event;
  const e = event as Record<string, unknown>;
  // `EventType.Meta` is 4. The shape is checked rather than the number trusted:
  // a `data.href` that is not a string is not ours to replace.
  if (e["type"] !== 4) return event;
  const data = e["data"];
  if (typeof data !== "object" || data === null) return event;
  const d = data as Record<string, unknown>;
  if (typeof d["href"] !== "string") return event;
  return { ...e, data: { ...d, href: "/" } } as T;
}
