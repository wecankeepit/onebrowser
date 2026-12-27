/**
 * The reading viewer, M27 — our own wrapper around rrweb's replayer.
 *
 * **This module takes no replayer options, from anyone.** Decision 3 asked for
 * a wrapper whose options *type* cannot express `UNSAFE_replayCanvas`; this is
 * plain JavaScript with no types, so the guarantee is structural instead, which
 * is stronger: there is no parameter to pass it through. A future caller cannot
 * set it by being careless, and cannot set it by being determined either.
 *
 * Measured on the installed rrweb 2.1.4 rather than recalled from its source —
 * `dist/rrweb.js:16410`:
 *
 * ```js
 * if (this.config.UNSAFE_replayCanvas) {
 *   this.iframe.setAttribute("sandbox", "allow-same-origin allow-scripts");
 * } else {
 *   this.iframe = createSandboxedIframe({ root: this.wrapper });
 * }
 * ```
 *
 * **One flag is the whole difference between a mirror that cannot run scripts
 * and one that can.** And `createSandboxedIframe` (`:5740`) drops a caller's
 * `sandbox` attribute before setting its own, so the sandbox cannot be widened
 * from outside — the only route to `allow-scripts` is the flag this module has
 * no way to pass.
 *
 * So canvas does not mirror, deliberately. A page whose content is a canvas is
 * a page for the screencast, and that hand-off already exists.
 */

/**
 * The sandbox the mirror must be in, exactly. Not a prefix and not a minimum:
 * **an exact match**, because "contains allow-same-origin" is satisfied by
 * "allow-same-origin allow-scripts" and that is the string this exists to
 * refuse.
 */
export const REQUIRED_SANDBOX = "allow-same-origin";

/**
 * **A `meta http-equiv="refresh"` is a navigation nobody clicked.**
 *
 * The scrub already stops it naming a publisher — after the pass it points at a
 * relative path on our own origin — so it is not a containment failure, and
 * `surviving()` cannot see it either, because a relative URL is not an absolute
 * one. **It is still wrong**, and it is the viewer's to fix: `sandbox` without
 * `allow-scripts` stops scripts, and `http-equiv` is not a script. The mirror
 * would sit there and then navigate itself out from under the reader.
 *
 * Neutralised rather than removed. Deleting the node would renumber nothing —
 * rrweb addresses by id — but a later mutation referencing that id would then
 * apply to a node that is not there. **Changing one attribute keeps the shape
 * and kills the behaviour**, and leaves a name a person reading the mirror's
 * DOM can search for.
 */
export const NEUTRALISED = "x-neutralised-refresh";

/** Is this snapshot node a meta refresh? Case-insensitive: HTML attributes are. */
function isMetaRefresh(node) {
  if (!node || typeof node !== "object") return false;
  if (String(node.tagName).toLowerCase() !== "meta") return false;
  const attributes = node.attributes;
  if (!attributes || typeof attributes !== "object") return false;
  for (const [name, value] of Object.entries(attributes)) {
    if (name.toLowerCase() === "http-equiv" && String(value).toLowerCase() === "refresh") {
      return true;
    }
  }
  return false;
}

/**
 * Return a copy of `events` with every meta refresh neutralised.
 *
 * Copies rather than mutates: the caller's array may be the session's own, and
 * a viewer that edits the stream it was handed is a viewer that cannot be
 * replayed twice.
 */
export function neutraliseRefreshes(events) {
  return events.map((event) => walk(event));
}

function walk(value) {
  if (Array.isArray(value)) return value.map(walk);
  if (!value || typeof value !== "object") return value;

  const out = {};
  for (const [key, child] of Object.entries(value)) out[key] = walk(child);

  if (isMetaRefresh(out)) {
    const attributes = {};
    for (const [name, attributeValue] of Object.entries(out.attributes)) {
      // The pair that does the navigating, renamed so it does none.
      if (name.toLowerCase() === "http-equiv") attributes[NEUTRALISED] = attributeValue;
      else if (name.toLowerCase() === "content") attributes[`${NEUTRALISED}-content`] = attributeValue;
      else attributes[name] = attributeValue;
    }
    out.attributes = attributes;
  }
  return out;
}

/** Thrown when the rendered mirror is not in the sandbox it must be in. */
export class MirrorNotSandboxed extends Error {}

/**
 * Mount a mirror of `events` inside `root`, and **assert what was rendered**.
 *
 * The sandbox is read back off the element rrweb actually created, not assumed
 * from the options we did not pass. That distinction has cost this project a
 * day: *a test asserts a fact about the present, a wrapper asserts a fact about
 * every future caller* — and reading the attribute asserts a fact about **this
 * render**, which is the only one the reader is looking at.
 *
 * If it is wrong the mirror is torn down rather than shown. A page that renders
 * with scripts enabled is worse than a page that does not render: the first is
 * a publisher executing code on the owner's tablet, and the second is a
 * message.
 */
export function mountMirror(events, root) {
  if (!globalThis.rrweb?.Replayer) throw new Error("the replayer is not loaded");

  const replayer = new globalThis.rrweb.Replayer(neutraliseRefreshes(events), {
    root,
    // Not live: the stream is a recording the daemon already finished.
    liveMode: false,
    // Nobody is driving this, so there is no pointer to draw.
    mouseTail: false,
    showWarning: false,
    // There is deliberately no way to reach UNSAFE_replayCanvas from here, and
    // no options parameter on this function for one to arrive through.
  });

  const sandbox = replayer.iframe?.getAttribute("sandbox");
  if (sandbox !== REQUIRED_SANDBOX) {
    try {
      replayer.iframe?.remove();
      root.replaceChildren();
    } catch {
      /* tearing down a broken mirror must not throw over the reason */
    }
    throw new MirrorNotSandboxed(
      `the mirror rendered with sandbox="${sandbox ?? "(none)"}", not "${REQUIRED_SANDBOX}"`,
    );
  }

  return replayer;
}
