// onebrowser: the owner's own prompts, read from Google's activity pages and from chatgpt.com (src/seats/prompt-reads.ts), with no AI model.
//
// It answers only this extension's own worker, one order at a time, in the tab the worker opened, and what it reads goes to the daemon on this computer alone.
// It says no reply and no chat's title. Its one click opens a chat from the list by its id; it never scrolls, sends, types, deletes or changes anything.
(() => {
  const GOOGLE = location.hostname === "myactivity.google.com";
  if (!GOOGLE && location.hostname !== "chatgpt.com") return;
  const { chats, own, timeShape, CHAT } = globalThis.onebrowserHistory;
  const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
  const SAID = /^(?:Said|Prompted|Asked|Searched for|Sent|Told|Requested|Typed)\b[\s:]*/;
  /** An entry that tells of something else. */
  const OTHER = /^(?:Used|Listened|Watched|Visited|Viewed|Created|Played|Gave|Turned|Started|Stopped|Set|Interacted|Selected|Uploaded|Shared)\b/;
  const CUT = /(?:…|\.\.\.)$/;
  /** The most characters of one prompt, and of all in one answer, which is one post to the daemon. */
  const ONE = 200_000;
  const ALL = 900_000;

  const textOf = (el) => (el.innerText ?? "").replace(/\r/g, "").replace(/\u00a0/g, " ").trim();
  let left = ALL;
  const take = (text) => {
    const most = Math.max(0, Math.min(ONE, left));
    const kept = text.slice(0, most);
    left -= kept.length;
    return { text: kept, tooLong: kept.length < text.length };
  };

  const partsOf = (card) => [...card.querySelectorAll("*")].filter((el) => own(el) && !el.closest("button,script,style,noscript,[role=button]") && el.getClientRects().length > 0);

  /**
   * One activity entry; the words beside the prompt (the reply) are only counted. Where the page's own word before a prompt isn't one of those above, the
   * first words that aren't a time or on many entries (`common`: the product's name) are taken, as "unsure".
   */
  const entry = ({ card, parts }, common) => {
    const clock = parts.map((el) => (timeShape(own(el)) ? /\b(\d{1,2}:\d\d)\s*([AP]M)?/i.exec(own(el).replace(/[\u202f\u00a0]/g, " ")) : null)).find(Boolean);
    const said = parts.find((el) => SAID.test(own(el)));
    const other = parts.find((el) => OTHER.test(own(el)));
    const guess = said || other ? undefined : parts.find((el) => !common.has(own(el)) && !timeShape(own(el)));
    const first = said && other ? (said.compareDocumentPosition(other) & 4 ? said : other) : (said ?? other ?? null);
    const kind = first === null ? (guess ? "unsure" : "unknown") : first === said ? "prompt" : "other";
    const full = kind === "prompt" ? textOf(said).replace(SAID, "") : guess ? textOf(guess) : "";
    const { text, tooLong } = take(full);
    const cut = CUT.test(full);
    const start = full.replace(CUT, "").trim();
    return {
      id: (card.getAttribute("data-token") ?? "").slice(0, 200) || null,
      date: card.getAttribute("data-date"),
      time: clock ? `${clock[1]}${clock[2] ? ` ${clock[2].toUpperCase()}` : ""}` : null,
      kind,
      verb: kind === "prompt" ? SAID.exec(own(said))[0].replace(/[\s:]+$/, "") : null,
      text,
      cut: cut || tooLong,
      // Whether a control's label on this entry holds more of a cut text than the page shows.
      labelLonger: cut && start.length > 20 && [...card.querySelectorAll("[aria-label]")].some((el) => { const l = el.getAttribute("aria-label"); const at = l.indexOf(start); return at >= 0 && l.length > at + start.length + 3; }),
      parts: parts.length,
      rest: Math.max(0, textOf(card).length - full.length),
    };
  };

  const chatId = () => (CHAT.test(location.pathname) ? location.pathname.split("/").at(-1) : null);

  const orders = {
    entries() {
      if (!GOOGLE) return { refused: true };
      left = ALL;
      const cards = [...document.querySelectorAll("c-wiz[data-date]")].filter((el) => /^20\d{6}$/.test(el.getAttribute("data-date"))).map((card) => ({ card, parts: partsOf(card) }));
      const on = new Map();
      for (const { parts } of cards) for (const words of new Set(parts.map(own))) on.set(words, (on.get(words) ?? 0) + 1);
      const common = new Set([...on].filter(([, n]) => n >= 3 && n >= cards.length / 4).map(([words]) => words));
      return { zone: Intl.DateTimeFormat().resolvedOptions().timeZone, entries: cards.map((c) => entry(c, common)) };
    },

    /** The list's chats by id alone, newest first; `pinned` counts those whose place says nothing. */
    list() {
      if (GOOGLE) return { refused: true };
      const all = chats();
      return { zone: Intl.DateTimeFormat().resolvedOptions().timeZone, ids: [...new Set(all.filter((c) => !c.apart).map((c) => c.el.pathname.split("/").at(-1)))], pinned: all.filter((c) => c.apart).length };
    },

    open({ id }) {
      const pick = GOOGLE || !UUID.test(id) ? null : chats().find((c) => c.el.pathname.split("/").at(-1) === id);
      if (!pick) return { clicked: false };
      pick.el.click();
      return { clicked: true };
    },

    /** The owner's messages in the chat that is open, in its order. */
    chat() {
      if (GOOGLE) return { refused: true };
      left = ALL;
      const turns = [...document.querySelectorAll("[data-turn-key]")];
      const bubbles = [...document.querySelectorAll("[data-user-message-bubble]")];
      return {
        chat: chatId(),
        turns: turns.length,
        /** Turns with neither side drawn: the page leaves out what is far from view, and a message in one is not read. */
        empty: turns.filter((t) => !t.querySelector("[data-user-message-bubble],[data-chatgpt-assistant-response]")).length,
        messages: bubbles.map((el, n) => {
          const turn = el.closest("[data-turn-key]");
          const unit = el.closest("[data-content-search-unit-key]") ?? el;
          const ids = (el.closest("[data-chatgpt-search-message-ids]")?.getAttribute("data-chatgpt-search-message-ids") ?? "").split(/[\s,]+/).filter((id) => UUID.test(id));
          const full = textOf(el);
          const { text, tooLong } = take(full);
          return {
            id: ids[0] ?? null,
            ids: ids.length,
            position: (turn ? turns.indexOf(turn) : n) + 1,
            text,
            cut: tooLong || CUT.test(full) || [...unit.querySelectorAll("button")].some((b) => /^(?:show|see|read) (?:more|all)\b/i.test((b.getAttribute("aria-label") || b.innerText || "").trim())),
            // Pictures and files stand outside the bubble; which of them is a file isn't known, so they are only counted.
            beside: [...unit.querySelectorAll("img,[data-testid*=attachment],[data-testid*=file]")].filter((x) => !el.contains(x)).length,
          };
        }),
      };
    },
  };

  chrome.runtime.onMessage.addListener((order, sender, answer) => {
    if (sender.id !== chrome.runtime.id || sender.tab || order?.do !== "prompts" || !Object.hasOwn(orders, order.what)) return;
    try {
      answer(orders[order.what](order));
    } catch (error) {
      answer({ broke: error.name });
    }
  });
})();
