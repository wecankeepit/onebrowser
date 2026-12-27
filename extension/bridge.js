// The extension's own page, put in a hidden frame by content.js. It fetches one file (or the rest of one) from the daemon by the
// reference the daemon issued for this turn (a POST with the extension's own Origin, which the daemon checks) and hands the
// bytes back on a channel only content.js holds. The reference travels in a message to this frame alone, never in a URL.
//
// Card x4c: the bytes leave the frame as they come. Each folded part (a Blob of about 8 MB) goes to content.js on the port with its
// offset, so the frame holds no more than one part and a page that takes the frame away loses only that one: content.js asks a new
// frame for the rest from the offset it holds ({ref, from}). A body that breaks or ends short of its content-length answers
// {ok: false, reason: "stream", got: <bytes held here so far>}.
const DAEMON = "http://127.0.0.1:7700/api/handoff";
const REF = /^[0-9a-f]{32}$/;
const FOLD_BYTES = 8 * 1024 * 1024;

window.addEventListener("message", async (event) => {
  const port = event.ports && event.ports[0];
  if (!port || event.source !== window.parent) return;
  const ref = event.data && event.data.ref;
  const from = event.data && Number.isSafeInteger(event.data.from) && event.data.from > 0 ? event.data.from : 0;
  if (typeof ref !== "string" || !REF.test(ref)) {
    port.postMessage({ ok: false, reason: "bad_ref" });
    return;
  }
  let at = from;
  let pending = [];
  let pendingBytes = 0;
  // A part is posted with its absolute offset; bytes that arrived before a break are posted too, as they are good bytes.
  const flush = () => {
    if (!pendingBytes) return;
    const part = new Blob(pending);
    const offset = at - pendingBytes;
    pending = [];
    pendingBytes = 0;
    port.postMessage({ part, offset });
  };
  try {
    const response = await fetch(DAEMON, { method: "POST", headers: { "content-type": "text/plain" }, body: from ? `${ref}\n${from}` : ref, cache: "no-store" });
    if (!response.ok) {
      port.postMessage({ ok: false, reason: response.status === 404 ? "no_ref" : "refused" });
      return;
    }
    const name = decodeURIComponent(response.headers.get("x-onebrowser-name") || "file");
    const type = response.headers.get("content-type") || "";
    const rest = Number(response.headers.get("content-length")) || 0;
    const size = Number(response.headers.get("x-onebrowser-size")) || from + rest;
    if (Number(response.headers.get("x-onebrowser-offset") || 0) !== from) {
      port.postMessage({ ok: false, reason: "refused" });
      return;
    }
    port.postMessage({ progress: from, size });
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      pending.push(value);
      pendingBytes += value.length;
      at += value.length;
      if (pendingBytes >= FOLD_BYTES) flush();
    }
    if (rest && at - from !== rest) {
      flush();
      port.postMessage({ ok: false, reason: "stream" });
      return;
    }
    flush();
    port.postMessage({ ok: true, name, mime: type, size });
  } catch {
    // Before any byte arrived it is the fetch that failed; after, the stream broke.
    try {
      flush();
    } catch {
      /* the port or the frame is already gone */
    }
    port.postMessage(at > from ? { ok: false, reason: "stream" } : { ok: false, reason: "fetch" });
  }
});
