// onebrowser: one look at how a history page is built (src/seats/prompt-look.ts), on chatgpt.com, claude.ai and Google's activity pages.
//
// It answers only this extension's own worker, one order at a time, in the tab the worker opened. What it says holds no word of a prompt, a reply or a chat's
// title: names of elements and attributes, counts, and the SHAPE of values ("uuid", "9:99 AM"). The daemon checks every part of that again and drops the rest.
// It never sends, types, deletes or changes anything. Its one click opens the newest chat in the list, once; its one scroll is on Google's pages, once.
(() => {
  const GOOGLE = location.hostname === "myactivity.google.com";
  const CHAT = /^\/(?:g\/[^/]+\/)?(?:c|chat)\/[\w-]+$/;
  /** Words of the page's own code that may be said as they stand; any other word is "a". */
  const WORDS = new Set("user human assistant message messages turn conversation chat content text time date stamp timestamp bubble id item list row button link article section main heading history sidebar prompt response query activity entry card file attachment thumbnail image audio more expand collapse true false none test render count index author role created updated".split(" "));
  const MONTHS = /^(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec|january|february|march|april|june|july|august|september|october|november|december)$/;
  const DAYS = /^(?:mon|tue|wed|thu|fri|sat|sun|(?:mon|tues|wednes|thurs|fri|satur|sun)day)$/;
  const TIMES = /^(?:am|pm|ago|at|on|now|just|today|yesterday|last|second|minute|hour|day|week|month|year|seconds|minutes|hours|days|weeks|months|years|utc|gmt|et|est|edt)$/;
  const HEADINGS = /^(?:pinned|starred|favorites|projects|gpts|recents?|chats|your chats|today|yesterday|previous \d+ days)$/i;

  let clicked = false;
  let scrolled = false;
  let heard = 0;

  const shown = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
  const labelOf = (el) => (el.getAttribute("aria-label") || el.innerText || "").trim();
  const own = (el) => [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join("").replace(/\s+/g, " ").trim();

  /** A time as its form alone, or null where the text is anything but a time. */
  const timeShape = (text) => {
    const t = text.replace(/[\u202f\u00a0\s]+/g, " ").trim();
    if (!t || t.length > 40 || !/^[\p{L}\d :,.•·\/+-]+$/u.test(t)) return null;
    let sure = /\d:\d\d/.test(t) || /^\d{4}-\d\d-\d\d/.test(t);
    let ok = true;
    const shape = t.replace(/\p{L}+/gu, (w) => {
      const l = w.toLowerCase();
      if (MONTHS.test(l) || DAYS.test(l)) return (sure = true), MONTHS.test(l) ? "Month" : "Weekday";
      if (/^\d{4}-\d\d-\d\dT/.test(t) && /^[tz]$/.test(l)) return w;
      if (!TIMES.test(l)) ok = false;
      if (/^(?:am|pm|ago|now|today|yesterday)$/.test(l)) sure = true;
      return l === "am" || l === "pm" ? "AM" : l;
    });
    return ok && sure ? shape.replace(/\d/g, "9") : null;
  };

  /** An attribute's value as its form alone. */
  const shapeOf = (value) => {
    const v = value.trim();
    if (!v) return "empty";
    const time = timeShape(v);
    if (time) return time;
    if (/\s/.test(v) || v.length > 120) return "text";
    if (/^\d{10}(?:\.\d+)?$/.test(v)) return "seconds";
    if (/^\d{13}$/.test(v)) return "milliseconds";
    if (/^20\d{6}$/.test(v)) return "yyyymmdd";
    const parts = v
      .replace(/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/gi, "\u0001")
      .split(/([\u0001_:.\/-])/)
      .filter(Boolean)
      .map((p) => (p === "\u0001" ? "uuid" : /^[_:.\/-]$/.test(p) ? p : WORDS.has(p.toLowerCase()) ? p.toLowerCase() : /^\d+$/.test(p) ? "9" : p.length >= 12 && /\d/.test(p) && /^\w+$/.test(p) ? "id" : "a"));
    return parts.length > 12 ? "text" : parts.join("");
  };

  const NAMES = /^(?:data-[a-z0-9-]{1,40}|aria-label|datetime|title|role|id)$/;
  const attrsOf = (el) => [...el.attributes].filter((a) => NAMES.test(a.name)).map((a) => `${el.localName}[${a.name}]=${shapeOf(a.value)}`);
  const tally = (list, most) => {
    const n = new Map();
    for (const key of list) n.set(key, (n.get(key) ?? 0) + 1);
    return [...n].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, most);
  };
  /** The forms of the times shown under an element. */
  const timesIn = (els) => tally(els.map((el) => timeShape(own(el))).filter(Boolean), 20);

  /** The list's chats in the page's order, without the pinned and starred ones above it. */
  const chats = () => {
    let under = "";
    const found = [];
    for (const el of document.querySelectorAll("*")) {
      const text = own(el);
      if (text.length < 25 && HEADINGS.test(text) && !el.closest("a[href]")) under = text.toLowerCase();
      if (el.localName !== "a" || !shown(el) || !CHAT.test(el.pathname) || el.origin !== location.origin) continue;
      found.push({ el, apart: /^(?:pinned|starred|favorites|projects|gpts)$/.test(under) });
    }
    return found;
  };

  // For prompts.js, in this extension's own world, which the page can't see.
  globalThis.onebrowserHistory = { chats, own, timeShape, CHAT };

  /** What may be the person's own messages, by marks other pages of the kind have used. */
  const MINE = ['[data-message-author-role="user"]', '[data-turn="user"]', '[data-testid="user-message"]', '[data-markdown-text-style="user-message"]', "[data-user-message-bubble]", '[data-testid^="conversation-turn"]', "[data-message-id]"];

  const page = () => {
    const main = (!GOOGLE && document.querySelector("main")) || document.body;
    const all = [...main.querySelectorAll("*")].filter((el) => GOOGLE || !el.closest("nav,aside,[role=navigation]"));
    const buttons = [...document.querySelectorAll('button,[role="button"],a')].filter(shown);
    const scroller = GOOGLE ? document.scrollingElement : null;
    return {
      at: GOOGLE ? "activity" : CHAT.test(location.pathname) ? "chat" : "list",
      nodes: all.length,
      hidden: document.hidden,
      ask: buttons.some((el) => /^((sign|log)[ -]?in|sign[ -]?up|continue with google)\b/i.test(labelOf(el))) && !document.querySelector('[contenteditable="true"],textarea'),
      chk: [...document.querySelectorAll("iframe")].some((el) => shown(el) && /captcha|challenge|turnstile/i.test(`${el.src} ${el.title}`)),
      dlg: [...document.querySelectorAll('[role="dialog"],[role="alertdialog"],dialog[open]')].some(shown),
      tall: scroller ? Math.round(scroller.scrollHeight / Math.max(1, scroller.clientHeight)) : 0,
      all,
    };
  };

  const orders = {
    /** What stands on the page, to tell when it has finished loading. */
    look() {
      const { all: _all, ...said } = page();
      return { ...said, chats: GOOGLE ? 0 : chats().length };
    },

    /** The page's build. */
    survey() {
      const { all, ...said } = page();
      const list = GOOGLE ? [] : chats();
      const mine = GOOGLE ? [] : MINE.map((selector, n) => ({ n, els: [...document.querySelectorAll(selector)] }));
      const first = mine.find((m) => m.els.length)?.els[0] ?? null;
      const ups = [];
      for (let el = first; el && ups.length < 6 && el !== document.body; el = el.parentElement) ups.push(attrsOf(el).slice(0, 12));
      const buttons = [...document.querySelectorAll('button,[role="button"],a')].filter(shown).map(labelOf);
      const texts = GOOGLE ? all.map(own).filter(Boolean) : [];
      return {
        ...said,
        attrs: tally(all.flatMap(attrsOf), 120),
        times: timesIn(all),
        timeElements: document.querySelectorAll("time,[datetime]").length,
        chats: list.length,
        apart: list.filter((c) => c.apart).length,
        chatAttrs: tally(list.flatMap((c) => [c.el, ...c.el.querySelectorAll("*")].flatMap(attrsOf)), 30),
        chatTimes: timesIn(list.flatMap((c) => [...c.el.querySelectorAll("*")])),
        mine: mine.map((m) => [m.n, m.els.length]),
        ups,
        deletes: buttons.filter((l) => /^delete\b/i.test(l)).length,
        details: buttons.filter((l) => /^details\b/i.test(l)).length,
        mores: buttons.filter((l) => /^(?:show|see|view|load|read) more\b/i.test(l)).length,
        cut: texts.filter((t) => /(?:…|\.\.\.)$/.test(t)).length,
        longest: Math.max(0, ...texts.map((t) => t.length)),
      };
    },

    /** The newest chat opened, by the one click. */
    open() {
      const pick = GOOGLE || clicked || CHAT.test(location.pathname) ? null : chats().find((c) => !c.apart);
      if (!pick) return { clicked: false };
      clicked = true;
      pick.el.click();
      return { clicked: true };
    },

    scroll() {
      if (!GOOGLE || scrolled) return { scrolled: false };
      scrolled = true;
      window.scrollTo(0, document.scrollingElement.scrollHeight);
      return { scrolled: true };
    },
  };

  chrome.runtime.onMessage.addListener((order, sender, answer) => {
    if (sender.id !== chrome.runtime.id || sender.tab || order?.do !== "history" || !Object.hasOwn(orders, order.what)) return;
    if (!heard) setInterval(orphaned, 60_000);
    heard = Date.now();
    try {
      answer(orders[order.what]());
    } catch (error) {
      answer({ broke: error.name });
    }
  });

  /** As page.js: a tab whose worker Chrome ended asks to be closed. */
  function orphaned() {
    if (Date.now() - heard > 120_000) void chrome.runtime.sendMessage({ orphan: true }).catch(() => undefined);
  }
})();
