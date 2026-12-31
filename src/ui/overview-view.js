/** The overview's lines in words: how each part stands, short. Pure, so a test can read it. `tone: "warn"` marks what wants a look. */
const and = (names) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);
const count = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const fine = (text) => ({ text });
const warn = (text) => ({ text, tone: "warn" });

/** What needs the person: `above` lines at the top of this page, and the names of the lines below that are marked, so that the two never disagree. */
export function needsWords(above, marked = []) {
  if (above === 0 && marked.length === 0) return fine("Nothing now");
  return warn([...(above ? [`${above} above`] : []), ...(marked.length ? [`look under ${and(marked)}`] : [])].join("; ").replace(/^l/, "L"));
}

/** GET /api/accounts and GET /api/places: a sign-out first, by site and computer. Null where neither says anything. */
export function accountsWords(accounts, places) {
  const names = new Map((accounts?.sites ?? []).map((site) => [site.id, site.name]));
  const wrong = [];
  let signedIn = 0;
  const chromes = (accounts?.computers ?? []).flatMap((one) => one.chromes.map((chrome) => ({ node: one.node, alive: one.alive, chrome })));
  // One line for each site and computer: a second Chrome of the same computer that is signed in there is enough.
  const best = new Map();
  for (const { node, alive, chrome } of chromes) {
    if (alive === false) continue;
    for (const [id, { is }] of Object.entries(chrome.sites)) {
      if (!names.has(id)) continue;
      const key = JSON.stringify([node, id]);
      if (is === "own" || is === "in" || !best.has(key)) best.set(key, { node, id, is });
    }
  }
  for (const { node, id, is } of best.values()) {
    if (is === "own" || is === "in") signedIn += 1;
    else if (is === "out") wrong.push(`${names.get(id)} is signed out on ${node}`);
    else if (is === "other") wrong.push(`${names.get(id)} has a different account on ${node}`);
  }
  const rows = places?.places ?? [];
  const asks = rows.filter((row) => row.state === "asks" || row.state === "check").map((row) => row.domain);
  if (asks.length) wrong.push(`${and(asks)} ${asks.length === 1 ? "asks" : "ask"} you to sign in`);
  if (wrong.length) return warn(wrong.length > 2 ? `${wrong[0]}, and ${wrong.length - 1} more` : wrong.join("; "));
  if (signedIn) return fine(`AI sites: signed in, on ${and([...new Set([...best.values()].filter(({ is }) => is === "own" || is === "in").map(({ node }) => node))])}`);
  if (rows.length) return fine(count(rows.length, "place"));
  return null;
}

/** GET /api/payments/overview: how many plans and keys, and what waits there. */
export function paymentsWords(body) {
  if (!Array.isArray(body?.plans) || !Array.isArray(body?.payg)) return null;
  const has = `${count(body.plans.length, "plan")}, ${count(body.payg.length, "key")}`;
  // Only what the person can do something about now; the rest is for the page itself.
  const acts = (body.needsYou ?? []).filter((one) => one.severity === "act").length;
  return acts ? warn(`${has}; ${count(acts, "thing")} to do`) : fine(has);
}

/** GET /api/node-keys: how many are here, never which; and a computer whose key isn't compared yet. */
export function secretsWords(body) {
  if (!Array.isArray(body?.names)) return null;
  const changed = (body.peers ?? []).filter((peer) => peer.state === "changed" || peer.state === "another").map((peer) => peer.name ?? peer.node);
  if (changed.length) return warn(`${and(changed)} shows another key than before; look before you send anything`);
  const open = (body.peers ?? []).filter((peer) => peer.state === "unconfirmed").map((peer) => peer.name ?? peer.node);
  if (open.length) return warn(`Compare the code with ${and(open)}`);
  const here = body.names.filter((row) => row.here === true).length;
  return fine(here ? `${here} on this computer` : "None on this computer yet");
}

/** GET /api/nodes and GET /api/joining: which are there now, and a computer that waits to be let in. One that is off needs nobody: a laptop sleeps. */
export function computersWords(nodes, joining) {
  if (joiningNow(joining)) return warn("A computer is being connected");
  const others = nodes?.nodes ?? [];
  if (!others.length || !nodes.self) return null;
  const there = [nodes.self, ...others.filter((one) => one.alive === true).map((one) => one.node)];
  const away = others.filter((one) => one.alive === false).map((one) => one.node);
  const on = `${and(there)} ${there.length === 1 ? "is" : "are"} on`;
  return fine(away.length ? `${on}; ${and(away)} ${away.length === 1 ? "is" : "are"} off or out of reach` : on);
}

/** While a computer is being connected its part stands open: the next step is on a clock. */
export const joiningNow = (body) => !!body && (body.is === "waiting" || !!body.showing || ["answered", "opened"].includes(body.coming?.phase));

/** No Chrome on this computer has ever had the extension: the guide that adds it is worth a line (docs/chrome-guide.md). */
export const lacksChrome = (accounts) => (accounts?.computers ?? []).some((one) => one.self === true && one.chromes.length === 0);
