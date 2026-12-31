/** "Accounts in Chrome" in words (contract proposals/chrome-accounts.md). Pure, so a test can read it. */

/** Whether there is anything to show: a Chrome somewhere that has said which accounts it is signed in to. */
export const shows = (body) => Array.isArray(body?.computers) && body.computers.some((one) => one.chromes.length > 0);

const day = (iso, now) => {
  const at = new Date(iso);
  const time = at.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  return at.toDateString() === now.toDateString() ? `today, ${time}` : `${at.toLocaleDateString([], { month: "short", day: "numeric" })}, ${time}`;
};

/** The newest version of the extension among them: an older one needs a reload. */
const newest = (body) =>
  body.computers.flatMap((one) => one.chromes.map((c) => c.version)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).at(-1) ?? "";

const IS = {
  own: ["Yes", "good"],
  in: ["Yes, account not read", "good"],
  other: ["A different account", "bad"],
  out: ["Signed out", "bad"],
  unread: ["Not known", "dim"],
  never: ["Not looked at yet", "dim"],
};

/** The table: a column for each site, a row for each Chrome. `mine` marks a cell with the button that says the account is the owner's. */
export function table(body, now = new Date()) {
  const last = newest(body);
  const rows = [];
  for (const one of body.computers) {
    if (one.chromes.length === 0) {
      rows.push({ name: one.node, note: one.alive === false ? "It is off, or out of reach." : one.self ? "Chrome with onebrowser's extension hasn't said anything here yet." : "It says nothing of Chrome. That is fine for a computer that only runs AI programs.", cells: [] });
      continue;
    }
    for (const chrome of one.chromes) {
      const notes = [];
      if (one.alive === false) notes.push("This computer is off, or out of reach.");
      else if (!chrome.there) notes.push(`Chrome was last open ${day(chrome.seen, now)}.`);
      notes.push(chrome.version === last ? `Extension ${chrome.version}` : `Extension ${chrome.version}: needs a reload for ${last}`);
      rows.push({
        name: `${one.node}${one.chromes.length > 1 ? `, Chrome ${chrome.n}` : ""}${one.self ? " (this one)" : ""}`,
        note: notes.join(" "),
        cells: body.sites.map(({ id, name }) => {
          const { is, at } = chrome.sites[id] ?? { is: "never", at: null };
          const [words, tone] = IS[is] ?? IS.unread;
          return { site: id, name, words, tone, at: at ? day(at, now) : "", ...(is === "other" && one.self ? { mine: { n: chrome.n, site: id } } : {}) };
        }),
      });
    }
  }
  return { sites: body.sites.map((s) => s.name), rows };
}
