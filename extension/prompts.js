// onebrowser: the owner's own prompts, read from Google's activity pages and from chatgpt.com (src/seats/prompt-reads.ts), with no AI model.
//
// It answers only this extension's own worker, one order at a time, in the tab the worker opened, and what it reads goes to the daemon on this computer alone.
// It says no chat's title, and no reply on chatgpt.com; an activity entry goes whole, and the daemon keeps the prompt of it alone. Its one click opens a chat
// from the list by its id; it never scrolls, sends, types, deletes or changes anything.
(() => {
  const GOOGLE = location.hostname === "myactivity.google.com";
  if (!GOOGLE && location.hostname !== "chatgpt.com") return;
  const { chats, own, timeShape, CHAT } = globalThis.onebrowserHistory;
  const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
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

  /**
   * One activity entry as its texts stand on it, in the page's order, and the labels of its controls, one of which holds a long prompt whole where the page
   * cuts it. Which of them is the prompt the daemon decides (`entriesOf`, src/seats/prompt-reads.ts), so that learning more of the page needs no new extension;
   * it lets the rest go. Past the first few only the length is said.
   */
  const entry = (card) => {
    const parts = [...card.querySelectorAll("*")].filter((el) => own(el) && !el.closest("button,script,style,noscript") && el.getClientRects().length > 0);
    return {
      id: (card.getAttribute("data-token") ?? "").slice(0, 200) || null,
      date: card.getAttribute("data-date"),
      parts: parts.slice(0, 40).map((el, n) => {
        const all = textOf(el);
        return { tag: el.localName, own: own(el).slice(0, 200), time: timeShape(own(el)) !== null, button: el.closest("[role=button]") !== null, chars: all.length, ...(n < 8 ? take(all) : {}) };
      }),
      labels: [...new Set([...card.querySelectorAll("[aria-label]")].map((el) => el.getAttribute("aria-label").trim()).filter(Boolean))].slice(0, 12).map((label) => take(label).text),
    };
  };

  const chatId = () => (CHAT.test(location.pathname) ? location.pathname.split("/").at(-1) : null);

  const orders = {
    entries() {
      if (!GOOGLE) return { refused: true };
      left = ALL;
      return { zone: Intl.DateTimeFormat().resolvedOptions().timeZone, cards: [...document.querySelectorAll("c-wiz[data-date]")].filter((el) => /^20\d{6}$/.test(el.getAttribute("data-date"))).map(entry) };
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
