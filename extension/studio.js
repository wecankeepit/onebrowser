// onebrowser: one text read aloud on Google AI Studio's speech page (src/seats/speech.ts in the daemon), with no AI model working the page.
//
// It answers only this extension's own worker, in the tab the worker opened. It opens a new dialog, puts the text in, presses Run once and hands the audio to
// the daemon on this computer. It never opens the key menu, and never presses Run unless the page itself says that no API key is selected: with a key the same
// button would spend money. Its clicks are marked as a script's.
(() => {
  /** The most bytes of audio one answer carries (a post may hold 4 MB; base64 adds a third). */
  const PIECE = 2_400_000;
  const NO_KEY = "No API key selected";
  let heard = 0;
  let ran = false;
  let port = null;
  let sums = { made: 0, played: 0 };
  let taken = null;
  let waiting = null;

  const shown = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
  const all = (selector, good = () => true) => [...document.querySelectorAll(selector)].filter((el) => shown(el) && good(el));
  const labelOf = (el) => (el.getAttribute("aria-label") || el.innerText || el.textContent || "").trim();
  const button = (good) => all("button", (el) => good(labelOf(el)));
  const boxes = () => all('textarea[aria-label="Speech block text"]');
  const text = () => document.body?.innerText ?? document.body?.textContent ?? "";
  const runs = () => all("button", (el) => /^Run\b/.test((el.innerText ?? el.textContent).trim()));

  /** The longest time the page's player names, in seconds. */
  const lasts = () => {
    let most = null;
    for (const el of all("ms-music-player")) for (const [, h, m, s] of (el.innerText ?? el.textContent).matchAll(/(?:(\d+):)?(\d{1,2}):(\d{2})/g)) most = Math.max(most ?? 0, Number(h ?? 0) * 3600 + Number(m) * 60 + Number(s));
    return most;
  };
  /** The page has one place that names a key, or two once a dialog is open. Each of them has to hold a button, and every button in it has to say that none is selected. */
  const noKey = () => {
    const places = all("ms-paid-api-key-button");
    return places.length > 0 && places.every((place) => {
      const says = [...place.querySelectorAll("button")].filter(shown).map(labelOf);
      return says.length > 0 && says.every((l) => l.startsWith(NO_KEY));
    });
  };
  /** "Create new dialog" is a card with a button's role, not a button. */
  const openers = () => all('button,[role="button"]', (el) => /\bCreate new dialog\b/i.test(labelOf(el)));

  const listen = () => {
    if (port) return;
    const channel = new MessageChannel();
    port = channel.port1;
    port.onmessage = ({ data }) => {
      if (data.pcm) waiting?.(data);
      else sums = { made: Number(data.made) || 0, played: Number(data.played) || 0 };
    };
    window.postMessage("onebrowser-tap", location.origin, [channel.port2]);
  };

  const orders = {
    /** What stands on the page; of its words only the model's and the voice's names. */
    look() {
      listen();
      const words = text();
      const [box] = boxes();
      const [run] = runs();
      return {
        noKey: noKey(),
        starts: openers().length,
        boxes: boxes().length,
        chars: box ? box.value.length : null,
        run: Boolean(run) && !run.disabled && run.getAttribute("aria-disabled") !== "true",
        busy: button((l) => /^Stop\b/.test(l)).length > 0,
        ran,
        model: /\bgemini-[a-z0-9.-]*tts[a-z0-9.-]*/i.exec(words)?.[0] ?? null,
        voice: /\bSpeaker 1\s*[-–]\s*([A-Z][A-Za-z]{1,30})/.exec(words)?.[1] ?? null,
        ...sums,
        lasts: lasts(),
        limit: all('[role="alert"],[role="alertdialog"],[role="dialog"],mat-snack-bar-container,ms-callout', (el) => /\b(quota|rate limit|limit (?:reached|exceeded)|too many requests)\b/i.test(el.innerText ?? el.textContent)).length > 0,
        ask: all('input[type="password"]').length > 0 || button((l) => /^sign in\b/i.test(l)).length > 0,
        chk: [...document.querySelectorAll("iframe")].some((el) => {
          if (!shown(el) || el.closest(".grecaptcha-badge") || !/captcha|challenge/i.test(`${el.src} ${el.title}`)) return false;
          const { width, height } = el.getBoundingClientRect();
          return width >= 280 && height >= 280;
        }),
      };
    },
    start() {
      const [el, more] = openers();
      if (!el || more) return { did: false };
      el.click();
      return { did: true };
    },
    put(order) {
      const [box, more] = boxes();
      if (!box || more || typeof order.text !== "string") return { put: false };
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set.call(box, order.text);
      box.dispatchEvent(new Event("input", { bubbles: true }));
      return { put: box.value === order.text };
    },
    /** Once in a tab's life, on the very text it was given, and only while the page says that no key is selected. */
    run(order) {
      const [box, moreBoxes] = boxes();
      const [el, more] = runs();
      if (ran || !noKey() || !box || moreBoxes || box.value !== order.text || !el || more || el.disabled) return { ran: false };
      ran = true;
      el.click();
      return { ran: true };
    },
    /** The finished audio as 16-bit samples, from byte `at`. `from`: the pieces the page made, or those it played. */
    async audio(order) {
      if (!taken) {
        if (order.from !== "made" && order.from !== "played") return { broke: "from" };
        const { pcm, rate } = await new Promise((done, fail) => {
          waiting = done;
          setTimeout(() => fail(new Error("no audio")), 10_000);
          port.postMessage(order.from);
        });
        const wave = new DataView(new ArrayBuffer(pcm.length * 2));
        for (let i = 0; i < pcm.length; i++) wave.setInt16(i * 2, Math.max(-32768, Math.min(32767, Math.round(pcm[i] * 32768))), true);
        taken = { bytes: new Uint8Array(wave.buffer), rate };
      }
      const at = Number.isSafeInteger(order.at) && order.at >= 0 ? order.at : 0;
      const piece = taken.bytes.subarray(at, at + PIECE);
      let binary = "";
      for (let i = 0; i < piece.length; i += 8192) binary += String.fromCharCode(...piece.subarray(i, i + 8192));
      return { b64: btoa(binary), at, total: taken.bytes.length, rate: taken.rate };
    },
  };

  chrome.runtime.onMessage.addListener((order, sender, answer) => {
    if (sender.id !== chrome.runtime.id || sender.tab || order?.do !== "speech" || !Object.hasOwn(orders, order.what)) return;
    if (!heard) setInterval(orphaned, 60_000);
    heard = Date.now();
    void (async () => orders[order.what](order))().then(answer, (error) => answer({ broke: error.name }));
    return true;
  });

  /** As page.js: a tab whose worker Chrome ended asks to be closed. */
  function orphaned() {
    if (Date.now() - heard > 120_000) void chrome.runtime.sendMessage({ orphan: true }).catch(() => undefined);
  }
})();
