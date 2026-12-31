// onebrowser: the hands of a turn the page driver works (src/seats/page-turn.ts), on the three AI sites.
//
// It does nothing by itself. It hears only this extension's own worker (chrome.runtime messages, which a page can't send; it listens to no window
// message), carries out one order in the tab the worker opened, and answers. What a page's controls are, and what is good enough to go on, the daemon says.
// It clicks four things at most: the temporary chat's control, the one switch in the tools menu that the recipe names, Send, once, and the site's own stop control where a turn ends before its reply. Everything it does is a script's own and is marked so (isTrusted false).
(() => {
  /** Send was pressed on this page. A page loaded anew starts at false, which the daemon reads as the turn's end, not as leave to press again. */
  let pressed = false;
  /** The box's text as the daemon last read it: Send is pressed on this and nothing else. */
  let asRead = null;
  let heard = 0;

  const shown = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
  const all = (selector, within = document) => (selector ? [...within.querySelectorAll(selector)].filter(shown) : []);
  const one = (selector) => all(selector)[0] ?? null;
  const textOf = (el) => el.innerText ?? "";
  const boxText = (box) => ("value" in box ? box.value : textOf(box));
  const labelOf = (el) => (el.getAttribute("aria-label") || textOf(el)).trim();
  /** The model button's name as a person reads it, by the other driver's own rule (`vis` in snippets.ts): the text laid out, without an icon's name or what the page hides. */
  const nameOf = (button) => {
    if (!button) return "";
    const texts = [];
    const walk = document.createTreeWalker(button, NodeFilter.SHOW_TEXT);
    while (walk.nextNode()) {
      const text = walk.currentNode.textContent.trim();
      const el = walk.currentNode.parentElement;
      if (!text || el.closest('mat-icon,select,option,[aria-hidden="true"],[hidden]')) continue;
      const { width, height } = el.getBoundingClientRect();
      const { visibility, opacity } = getComputedStyle(el);
      if (width > 1 && height > 1 && visibility !== "hidden" && opacity !== "0") texts.push(text);
    }
    return texts.join(" ").replace(/\s+/g, " ") || labelOf(button);
  };
  const isOn = (el) => ["aria-pressed", "aria-checked", "aria-selected"].some((name) => el.getAttribute(name) === "true");
  /** The site's form around the box, as snippets.ts finds it. */
  const formOf = (box) => {
    const form = box.closest("form");
    if (form) return form;
    let el = box;
    for (let i = 0; i < 6 && el.parentElement; i++) el = el.parentElement;
    return el;
  };
  const lastReply = (page) => [...document.querySelectorAll(page.reply)].at(-1) ?? null;
  /** The large pictures that stand in the page but in no reply: some sites answer with a picture alone, in no reply's place. */
  const large = (img) => (img.naturalWidth || img.width) >= 96 && (img.naturalHeight || img.height) >= 96;
  const loose = (page) => {
    const reply = lastReply(page);
    const after = (img) => !reply || (!reply.contains(img) && Boolean(reply.compareDocumentPosition(img) & Node.DOCUMENT_POSITION_FOLLOWING));
    return page.barePictures ? all("img", document.querySelector("main") ?? document.body).filter((img) => large(img) && img.complete !== false && after(img)).length : 0;
  };
  /** A text's length and checksum, to tell whether it still grows. */
  const measure = (el) => {
    const text = el?.textContent ?? "";
    let sum = 2166136261;
    for (let i = 0; i < text.length; i++) sum = Math.imul(sum ^ text.charCodeAt(i), 16777619) >>> 0;
    return { len: text.length, sum };
  };
  const canPress = (page) => all(page.send).find((b) => !b.disabled && b.getAttribute("aria-disabled") !== "true") ?? null;

  const orders = {
    /** What stands on the page, as yes or no and counts; of its words only the model button's. */
    read(page) {
      const box = one(page.box);
      const form = box && formOf(box);
      const model = one(page.modelButton);
      const ours = [page.modelButton, page.send, page.stop].join(",");
      const controls = form ? all('button,[role="button"],[role="switch"]', form).filter((el) => !box.contains(el)) : [];
      const reply = lastReply(page);
      const at = location.pathname.replace(/^\/u\/\d+(?=\/)/, "");
      const limit = new RegExp(page.limit, "i");
      const others = controls.filter((el) => !el.matches(ours) && !page.known.some((known) => labelOf(el).toLowerCase().startsWith(known.toLowerCase())));
      const product = page.product ? one(page.product.button) : null;
      return {
        box: box !== null,
        boxLen: box ? boxText(box).trim().length : 0,
        model: nameOf(model),
        form: form !== null && model !== null && form.contains(model),
        other: others.length,
        // On a new, empty chat only, the labels of controls the daemon doesn't know: the site's own interface, for its recipe.
        others: at === page.home && !reply ? others.slice(0, 8).map((el) => (el.getAttribute("aria-label") || "").slice(0, 40)) : [],
        product: product === null || labelOf(product).endsWith(page.product.wanted),
        otherMode: all('button,[role="button"],[role="tab"],[role="radio"],[role="switch"]').some((el) => page.otherModes.includes(labelOf(el)) && isOn(el)),
        temp: (page.temporaryQuery ? location.search.includes(page.temporaryQuery) : [page.temporaryOn, ...(page.temporaryMore ?? [])].some((words) => textOf(document.body).includes(words))),
        home: at === page.home,
        talk: page.home === "/" || page.home === "/new" ? /^\/(?:c|chat|g)\//.test(at) : at.startsWith(`${page.home}/`),
        // The three of snippets.ts's signCode.
        ask: all('a,button,[role="button"]').some((el) => [el.getAttribute("aria-label"), textOf(el)].some((t) => /^\s*((sign|log)[ -]?in|sign[ -]?up|continue with google)\b/im.test(t || ""))),
        dlg: one('[role="dialog"],[role="alertdialog"],dialog[open]') !== null,
        chk: all("iframe").some((el) => /captcha|challenge|turnstile/i.test(`${el.src} ${el.title}`)),
        limit: all('[role="alert"],[role="status"],[role="dialog"],[role="alertdialog"],dialog[open]').some((el) => limit.test(textOf(el))),
        hidden: document.hidden,
        pressed,
        stop: one(page.stop) !== null,
        writing: reply !== null && Boolean(page.writing) && reply.matches(page.writing),
        pics: loose(page),
        replies: document.querySelectorAll(page.reply).length,
        bar: reply !== null && page.bar !== null && reply.querySelector(page.bar) !== null,
        ...measure(reply),
      };
    },

    /**
     * Which account the site is signed in to, as a mark that says nothing to anyone else: what the page shows of the account (its address, or where the recipe
     * allows a name, the name) is hashed here with the daemon's key, and the words themselves go nowhere.
     */
    async who(page, order) {
      let by = null;
      let words = "";
      for (const el of all(page.account.controls)) {
        const address = /[^\s()<>@,;:"]+@[^\s()<>@,;:"]+\.[^\s()<>@,;:"]+/.exec(`${el.getAttribute("aria-label") ?? ""} ${textOf(el)}`);
        if (address) {
          [by, words] = ["address", address[0]];
          break;
        }
        // The first line that is longer than initials: under it stands the plan.
        const name = page.account.names && !by ? textOf(el).split("\n").map((line) => line.trim()).find((line) => line.length > 2) : null;
        if (name) [by, words] = ["name", name];
      }
      if (!by) return { by };
      const bytes = (text) => new TextEncoder().encode(text);
      const key = await crypto.subtle.importKey("raw", bytes(order.key), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
      const sum = new Uint8Array(await crypto.subtle.sign("HMAC", key, bytes(`${by}:${words.normalize("NFKC").toLowerCase()}`)));
      return { by, mark: [...sum.slice(0, 6)].map((b) => b.toString(16).padStart(2, "0")).join("") };
    },

    temporary(page) {
      const want = page.temporary.toLowerCase();
      const buttons = all('button,[role="button"],[role="switch"]');
      const words = (el) => [el.getAttribute("aria-label"), el.title, el.getAttribute("mattooltip"), document.getElementById(el.getAttribute("aria-describedby") ?? "")?.textContent, textOf(el)].filter((t) => t?.trim());
      const found = buttons.filter((el) => words(el).some((t) => t.trim().toLowerCase() === want));
      if (found.length === 1) found[0].click();
      return { clicked: found.length === 1, found: found.length, buttons: buttons.length, unnamed: buttons.filter((el) => !words(el).length).length };
    },

    /** The recipe's one switch in the tools menu; of the menu's words it says none, only whether the row is there and on, and how many others are on that may not be. */
    menu(page, order) {
      const { button, path, row, mayBeOn } = page.menu;
      const press = (el) => {
        for (const [type, Kind] of [["pointerdown", PointerEvent], ["mousedown", MouseEvent], ["pointerup", PointerEvent], ["mouseup", MouseEvent]]) el.dispatchEvent(new Kind(type, { bubbles: true, cancelable: true, button: 0 }));
        el.click();
      };
      const items = all('[role="menuitem"],[role="menuitemcheckbox"],[role="switch"]');
      const named = (el, words) => labelOf(el).split("\n")[0].trim().toLowerCase() === words.toLowerCase();
      const only = (list) => (list.length === 1 ? list[0] : null);
      const box = one(page.box);
      let el = null;
      if (order.what === "open") el = box && only(all("button", formOf(box)).filter((b) => button.some((words) => labelOf(b).toLowerCase().startsWith(words.toLowerCase()))));
      else if (order.what === "enter") el = path[order.at] ? only(items.filter((i) => i.getAttribute("role") === "menuitem" && named(i, path[order.at]))) : null;
      else if (order.what !== "close") el = only(items.filter((i) => i.getAttribute("role") !== "menuitem" && named(i, row)));
      const others = items.filter((i) => i.getAttribute("role") !== "menuitem" && isOn(i) && ![row, ...mayBeOn].some((words) => named(i, words))).length;
      const on = el && ["row", "off", "on"].includes(order.what) ? isOn(el) : null;
      if (order.what === "close") (document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true, cancelable: true }));
      else if (el && (order.what === "open" || order.what === "enter" || (order.what === "off" && on) || (order.what === "on" && !on))) press(el);
      return { found: el !== null, on, items: items.length, others };
    },

    put(page, order) {
      const box = one(page.box);
      if (!box || boxText(box).trim() !== "") return { put: false };
      box.focus();
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", order.text);
      // True where the page's editor took the paste itself.
      return { put: true, taken: !box.dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true })) };
    },

    box(page) {
      const box = one(page.box);
      asRead = box ? boxText(box) : null;
      return { text: asRead ?? "", send: canPress(page) !== null };
    },

    send(page) {
      if (pressed) return { pressed: true };
      const box = one(page.box);
      const button = canPress(page);
      if (!box || !button || asRead === null || boxText(box) !== asRead) return { pressed: false };
      pressed = true;
      button.click();
      return { pressed: true };
    },

    /** The site's own stop control, for a turn that ends before its reply: only on the page Send was pressed on. */
    halt(page) {
      const button = pressed ? one(page.stop) : null;
      button?.click();
      return { halted: button !== null };
    },

    reply(page) {
      const reply = lastReply(page);
      const model = one(page.modelButton);
      return {
        ...(reply ? globalThis.onebrowserMarkdown(reply, [page.chips, page.clutter, page.documents]) : { text: "", counts: {} }),
        ...measure(reply),
        model: nameOf(model),
        images: (page.pictures ? (reply?.querySelectorAll(page.pictures).length ?? 0) : [...(reply?.querySelectorAll("img") ?? [])].filter(large).length) + loose(page),
        documents: page.documents ? document.querySelectorAll(page.documents).length : 0,
      };
    },
  };

  chrome.runtime.onMessage.addListener((order, sender, answer) => {
    if (sender.id !== chrome.runtime.id || sender.tab || !Object.hasOwn(orders, order?.do)) return;
    if (!heard) setInterval(orphaned, 60_000);
    heard = Date.now();
    try {
      const said = orders[order.do](order.page, order);
      if (!(said instanceof Promise)) return void answer(said);
      said.then(answer, (error) => answer({ broke: error.name }));
      return true;
    } catch (error) {
      answer({ broke: error.name });
    }
  });

  /** A worker Chrome ended in the middle of a turn can't close its tab; the tab asks for it. */
  const ORPHAN_MS = 120_000;
  function orphaned() {
    if (Date.now() - heard > ORPHAN_MS) void chrome.runtime.sendMessage({ orphan: true }).catch(() => undefined);
  }
})();
