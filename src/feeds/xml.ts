/**
 * M23: a deliberately small XML reader, for feeds and nothing else.
 *
 * **Why not a library.** Adding one means changing `package.json`, which this
 * session does not own — but the better reason is what the input is. A feed is
 * XML written by a publisher we do not control, fetched over the open internet
 * with no browser in front of it. A full parser's dangerous features are
 * exactly the ones a feed never needs: **this reader cannot resolve an external
 * entity, cannot fetch a DTD, and cannot expand a custom entity at all**, so
 * neither XXE nor an entity-expansion bomb has a mechanism here. That is a
 * guarantee from absence rather than a setting somebody has to remember to
 * turn off.
 *
 * What it understands: elements, attributes, text, CDATA, and the five
 * predefined entities plus numeric references. What it skips without reading:
 * the XML declaration, processing instructions, comments, and DOCTYPE.
 *
 * **Including an internal DTD subset**, which is the shape where skipping to
 * the first `>` would most plausibly have failed:
 * `<!DOCTYPE f [ <!ENTITY a "x"> <!ENTITY b "&a;&a;"> ]>` is consumed as a
 * run of separate `<!…>` skips with a stray `]>` landing as text, so no
 * declaration is ever read. Asked and answered, because the next reader
 * will ask it.
 *
 * Element names are kept **qualified** — `media:thumbnail`, not `thumbnail` —
 * because the conventional prefixes are what all seven feeds actually use and
 * because `content` alone is ambiguous between Atom's body, `media:content`
 * and `content:encoded`. A caller that wants to be prefix-agnostic can ask for
 * the local name; see `localName`.
 */

/**
 * How deep an element may nest before the reader stops building.
 *
 * **Measured, not guessed: the owner's seven captures are four elements
 * deep, and the Banner's is five.** 64 is twelve times the deepest real feed
 * and refuses anything that could only be deliberate.
 *
 * It is a bound on work rather than on taste. Before it existed, a publisher —
 * or anything able to answer as one — could send `<a>` repeated: 342 KB of
 * nesting took **6.6 seconds** to read, and the cost grows with the square of
 * the depth, so a body at the poller's 4 MB cap would have held the daemon for
 * minutes. That was not a suspicion; it was measured on this file, and the
 * comment it replaces called the reader linear.
 *
 * Content past the cap is skipped rather than flattened into its parent: a
 * document that nests 64 deep is not a feed, and inventing text for it would
 * hand the parser something plausible instead of something absent.
 */
export const MAX_DEPTH = 64;

export interface XmlNode {
  /** Qualified name as written: `media:thumbnail`, `item`, `content:encoded`. */
  readonly name: string;
  readonly attrs: Readonly<Record<string, string>>;
  readonly children: readonly XmlNode[];
  /** Direct text of this element, CDATA included, entities decoded. */
  readonly text: string;
}

/** The part of a qualified name after the colon: `media:content` -> `content`. */
export function localName(name: string): string {
  const colon = name.indexOf(":");
  return colon === -1 ? name : name.slice(colon + 1);
}

/**
 * The five predefined entities and numeric references, and nothing else.
 *
 * An unknown entity is left as written rather than dropped. `&foo;` in a title
 * is a publisher's mistake, and showing it is more honest than silently
 * deleting characters — and crucially there is no table to look it up in, which
 * is the property that makes an expansion bomb impossible.
 */
export function decodeEntities(s: string): string {
  return s.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body[0] === "#") {
      const hex = body[1] === "x" || body[1] === "X";
      const code = Number.parseInt(hex ? body.slice(2) : body.slice(1), hex ? 16 : 10);
      // Surrogates and out-of-range values are not characters; leave them written.
      if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return whole;
      if (code >= 0xd800 && code <= 0xdfff) return whole;
      return String.fromCodePoint(code);
    }
    switch (body) {
      case "amp":
        return "&";
      case "lt":
        return "<";
      case "gt":
        return ">";
      case "quot":
        return '"';
      case "apos":
        return "'";
      default:
        return whole;
    }
  });
}

interface Building {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
}

function finish(b: Building): XmlNode {
  return { name: b.name, attrs: b.attrs, children: b.children, text: b.text };
}

function parseAttrs(source: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const re = /([^\s=/>]+)\s*=\s*("([^"]*)"|'([^']*)')/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(source)) !== null) {
    attrs[m[1]!] = decodeEntities(m[3] ?? m[4] ?? "");
  }
  return attrs;
}

/**
 * Parse a document into its root element, or null if there is not one.
 *
 * Malformed input yields the best tree available rather than an exception: a
 * feed that is 99% well-formed and has one stray `<br>` in a description should
 * give the owner nine items and not a blank row. An unclosed tag is closed
 * by its parent's close; a close with no open is ignored.
 */
export function parseXml(source: string): XmlNode | null {
  const stack: Building[] = [];
  let root: XmlNode | null = null;
  let i = 0;
  /**
   * Open elements below the cap, counted rather than built.
   *
   * Keeping the count lets their closing tags be matched off against them, so
   * the structure above the cap is left exactly as it was rather than being
   * closed early by a tag that belonged to something deeper.
   */
  let suppressed = 0;

  const appendText = (raw: string): void => {
    // Text inside something past the cap belongs to that, not to its last
    // ancestor that happened to fit.
    if (stack.length === 0 || suppressed > 0) return;
    stack[stack.length - 1]!.text += raw;
  };

  while (i < source.length) {
    const lt = source.indexOf("<", i);
    if (lt === -1) {
      appendText(decodeEntities(source.slice(i)));
      break;
    }
    if (lt > i) appendText(decodeEntities(source.slice(i, lt)));

    // CDATA is literal: no entity decoding, which is the point of it.
    if (source.startsWith("<![CDATA[", lt)) {
      const end = source.indexOf("]]>", lt + 9);
      const stop = end === -1 ? source.length : end;
      appendText(source.slice(lt + 9, stop));
      i = end === -1 ? source.length : end + 3;
      continue;
    }
    // Comments, DOCTYPE and processing instructions are skipped unread. A
    // DOCTYPE is where entity declarations would live, so not reading it is
    // the whole defence.
    if (source.startsWith("<!--", lt)) {
      const end = source.indexOf("-->", lt + 4);
      i = end === -1 ? source.length : end + 3;
      continue;
    }
    if (source.startsWith("<!", lt) || source.startsWith("<?", lt)) {
      const end = source.indexOf(">", lt + 2);
      i = end === -1 ? source.length : end + 1;
      continue;
    }

    const gt = source.indexOf(">", lt + 1);
    if (gt === -1) {
      // A final unterminated tag: nothing usable follows it.
      break;
    }
    const inner = source.slice(lt + 1, gt);
    i = gt + 1;

    if (inner.startsWith("/")) {
      const name = inner.slice(1).trim();
      if (suppressed > 0) {
        suppressed--;
        continue;
      }
      /**
       * Close the innermost matching element, closing anything left open
       * inside it. A close naming nothing on the stack is ignored.
       *
       * **Scanned backwards rather than `stack.map(...).lastIndexOf(name)`**,
       * which allocated an array of every open element's name on every close
       * tag. Well-formed XML matches the top of the stack, so this exits at
       * once; the old form did work proportional to the depth even when the
       * answer was immediate, which is half of why deep nesting was quadratic.
       */
      let at = -1;
      for (let i = stack.length - 1; i >= 0; i--) {
        if (stack[i]!.name === name) {
          at = i;
          break;
        }
      }
      if (at === -1) continue;
      while (stack.length > at) {
        const done = finish(stack.pop()!);
        if (stack.length === 0) root ??= done;
        else stack[stack.length - 1]!.children.push(done);
      }
      continue;
    }

    const selfClosing = inner.endsWith("/");
    const body = selfClosing ? inner.slice(0, -1) : inner;
    const space = body.search(/[\s]/);
    const name = (space === -1 ? body : body.slice(0, space)).trim();
    if (name === "") continue;
    const attrs = space === -1 ? {} : parseAttrs(body.slice(space));

    if (selfClosing) {
      if (suppressed > 0 || stack.length >= MAX_DEPTH) continue;
      const node: XmlNode = { name, attrs, children: [], text: "" };
      if (stack.length === 0) root ??= node;
      else stack[stack.length - 1]!.children.push(node);
      continue;
    }
    if (suppressed > 0 || stack.length >= MAX_DEPTH) {
      suppressed++;
      continue;
    }
    stack.push({ name, attrs, children: [], text: "" });
  }

  // Anything still open at the end is closed here rather than discarded.
  while (stack.length > 0) {
    const done = finish(stack.pop()!);
    if (stack.length === 0) root ??= done;
    else stack[stack.length - 1]!.children.push(done);
  }
  return root;
}

/** Every direct child with this qualified name. */
export function childrenNamed(node: XmlNode, name: string): XmlNode[] {
  return node.children.filter((c) => c.name === name);
}

/** The first direct child with any of these qualified names, or null. */
export function firstNamed(node: XmlNode, ...names: string[]): XmlNode | null {
  for (const name of names) {
    const found = node.children.find((c) => c.name === name);
    if (found) return found;
  }
  return null;
}

/** The text of the first child so named, trimmed; empty string if absent. */
export function textOf(node: XmlNode, ...names: string[]): string {
  return firstNamed(node, ...names)?.text.trim() ?? "";
}
