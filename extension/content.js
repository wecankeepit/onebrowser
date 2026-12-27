// onebrowser handoff: the content script, on the three seat sites only.
//
// The seat driver's page code posts {onebrowser: "attach", ref, n} to this window. The ref is one the daemon issued for
// this turn's file; it is passed to the extension's own frame (bridge.html), which fetches the bytes from the daemon, and
// the File made from them is set on the site's own file input with a bubbling change event, as the site's own upload
// does. Nothing on the page is read but its file inputs' `accept`; nothing is sent anywhere but the daemon on this Mac.
//
// The answer is an attribute on the root element: data-onebrowser holds this extension's version (so the runner can tell
// it is present); data-onebrowser-attach holds "<n>:working" (then "<n>:working:<MB>" as the transfer moves), "<n>:set" or
// "<n>:refused:<reason>" (a stream that broke or a frame that went carries "<n>:refused:<reason>:<MB>"), the reason one of
// bad_message, busy, bridge, bad_ref, no_ref, refused, fetch, stream, frame_gone, stalled, no_input, set. Card x4c: a frame the
// page removes, or a stream that breaks after bytes arrived, is followed by a new frame asking the daemon for the rest from the
// offset held here (at most 12 frames a file, each having to advance but for two forgiven); data-onebrowser-cuts holds "<frames removed>,<streams broken>".
(() => {
  const VERSION = "0.1.2";
  const ROOT = document.documentElement;
  const REF = /^[0-9a-f]{32}$/;
  const BRIDGE = chrome.runtime.getURL("bridge.html");
  const BRIDGE_ORIGIN = new URL(BRIDGE).origin;
  const BRIDGE_MS = 15_000;
  const INPUT_MS = 20_000;
  // Card x4a: no word from the frame for this long, once it has loaded, ends the transfer: the page or the browser has cut it.
  const STALL_MS = 20_000;
  // Card x4c: a file may be asked for in at most this many frames (the first and its resumptions), each having to advance, except that
  // two cuts which gained nothing are forgiven (measured: a page that clears its root every 100 ms may take the first frame out
  // before its first byte, as the frame is made at a random point of that period; the ones after are made as it ends).
  const FRAMES_MAX = 12;
  const IDLE_CUTS_FORGIVEN = 2;
  const MB = 1024 * 1024;
  ROOT.setAttribute("data-onebrowser", VERSION);

  let busy = false;
  const say = (n, state, reason, mb) => ROOT.setAttribute("data-onebrowser-attach", `${n}:${state}${reason ? `:${reason}` : ""}${mb === undefined ? "" : `:${mb}`}`);
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));

  /** Whether an input's accept list takes the file: empty takes any; ".ext", "type/*" and "type/sub" entries. */
  const accepts = (input, name, mime) => {
    const list = (input.getAttribute("accept") || "").split(",").map((t) => t.trim().toLowerCase()).filter(Boolean);
    if (!list.length) return true;
    const lower = name.toLowerCase();
    const type = (mime || "").toLowerCase();
    return list.some((t) => (t.startsWith(".") ? lower.endsWith(t) : t.endsWith("/*") ? type.startsWith(t.slice(0, -1)) : t === type));
  };

  /** The site's own input that takes the file: one with an accept list that names it before one that takes anything. */
  const inputFor = (name, mime) => {
    const all = [...document.querySelectorAll('input[type="file"]')].filter((i) => !i.disabled && accepts(i, name, mime));
    return all.find((i) => i.getAttribute("accept")) || all[0] || null;
  };

  /**
   * One frame of the extension, asked for the file from `from` on. Each part it posts (a Blob of about 8 MB, with its offset) is
   * handed to `onPart`; the answer is {ok: true, name, mime, size} when the file ends, else {ok: false, reason}: a frame removed
   * (frame_gone), a body that broke (stream), no word for STALL_MS (stalled), or another reason the frame itself gave.
   */
  const frameFor = (ref, from, onPart, onMove) =>
    new Promise((done) => {
      const frame = document.createElement("iframe");
      frame.src = BRIDGE;
      frame.setAttribute("aria-hidden", "true");
      frame.tabIndex = -1;
      frame.style.cssText = "position:fixed;width:0;height:0;border:0;opacity:0;pointer-events:none";
      const channel = new MessageChannel();
      let over = false;
      let silence = null;
      const watch = new MutationObserver(() => {
        if (!frame.isConnected) finish({ ok: false, reason: "frame_gone" });
      });
      const finish = (answer) => {
        if (over) return;
        over = true;
        clearTimeout(silence);
        watch.disconnect();
        channel.port1.close();
        frame.remove();
        done(answer);
      };
      const hear = () => {
        clearTimeout(silence);
        silence = setTimeout(() => finish({ ok: false, reason: "stalled" }), STALL_MS);
      };
      channel.port1.onmessage = (event) => {
        const data = event.data && typeof event.data === "object" ? event.data : null;
        if (!data) return finish({ ok: false, reason: "fetch" });
        if (data.part instanceof Blob && Number.isSafeInteger(data.offset)) {
          if (!onPart(data.part, data.offset)) return finish({ ok: false, reason: "stream" });
          onMove();
          hear();
          return;
        }
        if (typeof data.progress === "number") {
          onMove();
          hear();
          return;
        }
        finish(data);
      };
      let loaded = false;
      frame.addEventListener("load", () => {
        loaded = true;
        hear();
        frame.contentWindow.postMessage({ ref, from }, BRIDGE_ORIGIN, [channel.port2]);
      });
      frame.addEventListener("error", () => finish({ ok: false, reason: "bridge" }));
      // On the root element, not the body: the page may rebuild its body while the file moves.
      ROOT.append(frame);
      watch.observe(ROOT, { childList: true });
      // The wait for the frame to load is bounded; the transfer itself is bounded only by its own silence and the turn's deadline.
      setTimeout(() => {
        if (!loaded) finish({ ok: false, reason: "bridge" });
      }, BRIDGE_MS);
    });

  /**
   * The bytes of one file, in as many frames as it takes (card x4c): the parts are kept here, in order, and a frame the page
   * removes, or a body that breaks after bytes arrived, is followed by a new frame asking for the rest from the offset held.
   * At most FRAMES_MAX frames, each having to advance; else the refusal as it stood, with the megabytes held. `cuts` counts the
   * frames removed and the streams broken; `moved(bytes)` is told the bytes held as they come.
   */
  const fileOf = async (ref, cuts, moved) => {
    const parts = [];
    let held = 0;
    const onPart = (blob, offset) => {
      if (offset !== held) return false;
      parts.push(blob);
      held += blob.size;
      return true;
    };
    let idle = 0;
    for (let frames = 1; ; frames++) {
      const startedAt = held;
      const answer = await frameFor(ref, held, onPart, () => moved(held));
      if (answer.ok) {
        if (Number.isFinite(answer.size) && answer.size !== held) return { ok: false, reason: "stream", got: held };
        return { ok: true, parts, name: answer.name, mime: answer.mime };
      }
      const cut = answer.reason === "frame_gone" || answer.reason === "stream";
      if (!cut) return { ...answer, got: held };
      if (answer.reason === "frame_gone") cuts.removed++;
      else cuts.broken++;
      cuts.say();
      // A third cut that gained nothing, or the last frame allowed, is refused as it was before this card.
      if (held <= startedAt) idle++;
      if (idle > IDLE_CUTS_FORGIVEN || frames >= FRAMES_MAX) return { ok: false, reason: answer.reason, got: held };
    }
  };

  window.addEventListener("message", async (event) => {
    if (event.source !== window || event.origin !== location.origin) return;
    const data = event.data;
    if (!data || typeof data !== "object" || data.onebrowser !== "attach") return;
    const n = Number.isInteger(data.n) && data.n > 0 && data.n < 100 ? data.n : 0;
    if (!n || typeof data.ref !== "string" || !REF.test(data.ref)) return say(n || 0, "refused", "bad_message");
    if (busy) return say(n, "refused", "busy");
    busy = true;
    say(n, "working");
    try {
      const cuts = { removed: 0, broken: 0, say: () => ROOT.setAttribute("data-onebrowser-cuts", `${cuts.removed},${cuts.broken}`) };
      cuts.say();
      const got = await fileOf(data.ref, cuts, (bytes) => say(n, "working", undefined, Math.floor(bytes / MB)));
      if (!got.ok) {
        const reason = /^[a-z_]{2,12}$/.test(got.reason || "") ? got.reason : "fetch";
        return say(n, "refused", reason, Number.isFinite(got.got) && got.got > 0 ? Math.floor(got.got / MB) : undefined);
      }
      const file = new File(got.parts, got.name, { type: got.mime || "", lastModified: Date.now() });
      // The input stands with the site's menu open (gemini): looked for for a while, as the menu may still be drawing.
      let input = inputFor(file.name, file.type);
      for (let waited = 0; !input && waited < INPUT_MS; waited += 250) {
        await wait(250);
        input = inputFor(file.name, file.type);
      }
      if (!input) return say(n, "refused", "no_input");
      const transfer = new DataTransfer();
      transfer.items.add(file);
      input.files = transfer.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
      say(n, "set");
    } catch {
      say(n, "refused", "set");
    } finally {
      busy = false;
    }
  });
})();
