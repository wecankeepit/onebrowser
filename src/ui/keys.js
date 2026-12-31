/* Card NK1: names, codes and times only; the daemon gives this page no value to show. */
import { accountWords, LOST_ABOUT, LOST_ALONE, LOST_ELSE, lostCount, lostKeyWords, lostWords, nameOf, offerWords, peerWords, pressWords, rowWords, splitRows, removalWords, waitWords, WINDOW_WAITS } from "./keys-view.js";

const TOKEN_KEY = "onebrowser.token";
const REFRESH_MS = 10_000;
const $ = (id) => document.getElementById(id);
const ui = { node: $("this-node"), note: $("note"), pressNote: $("press-note"), peers: $("peers"), receivedCard: $("received-card"), received: $("received"), offersCard: $("offers-card"), offers: $("offers"), tokenDialog: $("token-dialog"), tokenForm: $("token-form"), tokenInput: $("token-input"), tokenCancel: $("token-cancel"), ask: $("ask"), askTitle: $("ask-h"), askText: $("ask-text"), askYes: $("ask-yes"), askNo: $("ask-no") };

/** What the owner ticked or unticked himself, by node and name; anything else follows the daemon's suggestion. */
const ticks = new Map();
const replace = new Set();
const results = new Map();
const open = new Set();
let busy = false;
let last = null;

function el(tag, props, ...children) {
  const node = document.createElement(tag);
  const { kind, ...rest } = props || {};
  Object.assign(node, rest);
  if (kind) node.dataset.kind = kind;
  node.append(...children.filter((child) => child !== null && child !== undefined));
  return node;
}
function say(text, kind) {
  ui.note.textContent = text;
  ui.note.dataset.kind = kind || "";
  ui.note.hidden = !text;
}
function getToken() {
  try { return localStorage.getItem(TOKEN_KEY) || ""; } catch { return ""; }
}
ui.tokenForm.addEventListener("submit", () => {
  const value = ui.tokenInput.value.trim();
  ui.tokenInput.value = "";
  if (!value) return;
  try { localStorage.setItem(TOKEN_KEY, value); } catch { /* not remembered */ }
  void load();
});
ui.tokenCancel.addEventListener("click", () => ui.tokenDialog.close());

async function call(method, path, body) {
  const token = getToken();
  const headers = token ? { authorization: `Bearer ${token}` } : {};
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await fetch(path, { method, headers, cache: "no-store", body: body === undefined ? undefined : JSON.stringify(body) });
  let answer = null;
  try { answer = await response.json(); } catch { /* no body */ }
  if (response.status === 401) {
    if (!ui.tokenDialog.open) ui.tokenDialog.showModal();
    throw new Error("open this page by the machine's Tailscale address, or give the key of this computer");
  }
  if (!response.ok) throw new Error((answer && answer.message) || `the daemon answered ${response.status}`);
  return answer;
}

function ask(title, text, yes) {
  ui.askTitle.textContent = title;
  ui.askText.textContent = text;
  ui.askYes.textContent = yes;
  return new Promise((resolve) => {
    const done = (answer) => { ui.ask.onclose = null; if (ui.ask.open) ui.ask.close(); resolve(answer); };
    ui.askYes.onclick = () => done(true);
    ui.askNo.onclick = () => done(false);
    ui.ask.onclose = () => done(false);
    ui.ask.showModal();
  });
}

/** The page's own question before something is removed; where the computer's window asks (`you.window`), it isn't asked twice. */
const sure = async (title, text, yes) => last?.you.window === true || ask(title, text, yes);

/** One press at a time; the page is read again after each. `asked`: the computer's window asks before this one, where it asks at all. */
async function press(work, said, asked = true) {
  if (busy) return;
  busy = true;
  draw();
  say(asked && last?.you.window ? WINDOW_WAITS : "", "");
  try {
    const words = await work();
    say(said || (typeof words === "string" ? words : ""), "");
  } catch (error) {
    say(error.message, "bad");
  } finally {
    busy = false;
    await load(true);
  }
}

const at = (peer, suffix = "") => `/api/node-keys/peers/${encodeURIComponent(peer.node)}${suffix}`;
const ticked = (peer, row) => row.known && row.here && (ticks.get(`${peer.node} ${row.name}`) ?? row.ticked);

function keyLine(peer, row, may) {
  const words = rowWords(peer.name ?? peer.node, row, results.get(`${peer.node} ${row.name}`));
  const about = el("span", { className: "about", textContent: words.text, kind: words.kind });
  if (!row.known || !row.here) return el("li", {}, el("div", { className: "plain" }, el("span", { textContent: "–", ariaHidden: "true" }), el(row.account ? "span" : "code", { textContent: nameOf(row) }), about));
  const box = el("input", { type: "checkbox", checked: ticked(peer, row), disabled: busy || !may });
  box.addEventListener("change", () => { ticks.set(`${peer.node} ${row.name}`, box.checked); draw(); });
  return el("li", {}, el("label", {}, box, el(row.account ? "span" : "code", { textContent: nameOf(row) }), about));
}

/** `peer.node` is where a press goes; `called` what the owner calls it, which for a joined computer is another. */
function peerCard(view, peer) {
  const called = peer.name ?? peer.node;
  const joined = peer.state === "joined" || peer.state === "another";
  const shown = { ...peer, node: called };
  const may = view.you.mayPress && view.ready;
  const words = peerWords(view.node, shown);
  const card = el("section", { className: "card" }, el("h2", { textContent: called }), el("p", { className: "state", textContent: words.state, kind: words.kind }));
  if (peer.code && words.showCode) {
    card.append(
      el("ol", { className: "steps" },
        el("li", { textContent: `Open this same page on ${called}, on that machine's own address.` }),
        el("li", { textContent: joined ? `Under ${view.node}, "Compare the 16 characters" must show this:` : "Check that it shows this code:" }, el("span", { className: "code", textContent: peer.code })),
        el("li", { textContent: joined ? "Only if all 16 characters are the same, press Confirm here." : "Only if all 16 characters are the same, press Confirm on both pages." })),
    );
    if (peer.state !== "confirmed") {
      const go = el("button", { type: "button", className: "go", textContent: "The codes are the same: confirm", disabled: busy || !may });
      go.addEventListener("click", () => press(() => call("POST", at(peer, "/confirm"), { code: peer.code }), `${called} is confirmed on this machine.`));
      card.append(el("div", { className: "row" }, go));
    }
  }
  if (peer.state === "confirmed" || peer.state === "joined") {
    const { first, rest } = splitRows(peer.names);
    card.append(el("h3", { textContent: first.length ? `What ${called} asks for` : `${called} has everything it asks for` }));
    if (first.length) card.append(el("ul", { className: "keylist" }, ...first.map((row) => keyLine(peer, row, may))));
    const agree = accountWords(view.node, shown);
    if (agree) card.append(el("p", { className: "hint", textContent: agree }));
    if (rest.length) {
      const more = el("details", { open: open.has(peer.node) }, el("summary", { textContent: `The other ${rest.length} names` }), el("ul", { className: "keylist" }, ...rest.map((row) => keyLine(peer, row, may))));
      more.addEventListener("toggle", () => (more.open ? open.add(peer.node) : open.delete(peer.node)));
      card.append(more);
    }
    const names = peer.names.filter((row) => ticked(peer, row)).map((row) => row.name);
    const over = el("input", { type: "checkbox", checked: replace.has(peer.node), disabled: busy || !may });
    over.addEventListener("change", () => (over.checked ? replace.add(peer.node) : replace.delete(peer.node)));
    const go = el("button", { type: "button", className: "go", disabled: busy || !may || !peer.confirmedThere || names.length === 0, textContent: names.length === 1 ? `Send 1 key to ${called}` : `Send ${names.length} keys to ${called}` });
    go.addEventListener("click", () =>
      press(async () => {
        const answer = await call("POST", at(peer, "/send"), { code: peer.code, names, replace: replace.has(peer.node) });
        for (const row of answer.results) { results.set(`${peer.node} ${row.name}`, row.result); ticks.delete(`${peer.node} ${row.name}`); }
        replace.delete(peer.node);
        const sent = answer.results.filter((row) => row.result === "sent").length;
        return sent === answer.results.length ? `${sent} sent. ${called} takes them within a minute.` : `${sent} of ${answer.results.length} sent; the lines below say why the others were not.`;
      }));
    const off = el("button", { type: "button", className: "danger", textContent: `Stop sharing with ${called}`, disabled: busy || !may });
    off.addEventListener("click", async () => {
      if (await ask(`Stop sharing with ${called}?`, removalWords(shown), "Stop sharing")) void press(() => call("DELETE", at(peer)), `Nothing more is sent to ${called} or taken from it.`, false);
    });
    card.append(el("label", { className: "check" }, over, "Replace what is already there"), el("p", { className: "hint", textContent: waitWords(shown) }), el("div", { className: "row" }, ...(joined ? [go] : [go, off])));
    if (joined) {
      card.append(el("p", { className: "hint", textContent: "To stop sending to it, take it away under \"My computers\" on the first page." }));
      if (peer.code) {
        const compare = el("details", { open: open.has(`code ${peer.node}`) }, el("summary", { textContent: "Compare the 16 characters" }), el("p", { className: "hint", textContent: `Only needed where ${called}'s page asks for it. Its page and this one must show the same:` }), el("span", { className: "code", textContent: peer.code }));
        compare.addEventListener("toggle", () => (compare.open ? open.add(`code ${peer.node}`) : open.delete(`code ${peer.node}`)));
        card.append(compare);
      }
    }
  }
  return card;
}

function draw() {
  const view = last;
  if (!view) return;
  ui.node.textContent = view.node;
  const { why, tailscale } = pressWords(view);
  ui.pressNote.textContent = why;
  if (tailscale) ui.pressNote.append(" ", el("a", { href: "./#phone-section", textContent: "Set up Tailscale" }));
  ui.pressNote.dataset.kind = view.ready ? "" : "bad";
  ui.pressNote.hidden = !why;
  if (view.pairLost && view.you.mayPress) {
    const make = el("button", { type: "button", textContent: "Make a new key pair", disabled: busy });
    make.addEventListener("click", () => press(() => call("POST", "/api/node-keys/pair", {}), "This machine has a new key pair. Compare the codes again on every machine."));
    ui.pressNote.append(" ", make);
  }
  const focus = document.activeElement?.closest?.("#peers") ? [...ui.peers.querySelectorAll("input,button,summary")].indexOf(document.activeElement) : -1;
  ui.peers.replaceChildren(...(view.peers.length ? view.peers.map((peer) => peerCard(view, peer)) : [el("p", { className: "empty", textContent: "No other computer belongs with this one yet. Add one under \"My computers\" on the first page." })]));
  if (focus >= 0) ui.peers.querySelectorAll("input,button,summary")[focus]?.focus();
  const offers = view.offers ?? [];
  ui.offersCard.hidden = offers.length === 0;
  ui.offers.replaceChildren(...offers.map((offer) => {
    const answer = (label, take, said) => {
      const button = el("button", { type: "button", className: take ? "go" : "", textContent: label, disabled: busy || !view.you.mayPress });
      button.addEventListener("click", async () => {
        if (!take || await sure(`Take ${offer.label} from ${offer.from}?`, `It takes the place of the key ${view.node} has now, which can't be brought back.`, "Take it")) void press(() => call("POST", `/api/node-keys/offers/${encodeURIComponent(offer.id)}`, { take }), said, take);
      });
      return button;
    };
    return el("li", {}, el("p", { textContent: offerWords(offer) }), el("div", { className: "row" }, answer("Take it", true, `${offer.label} from ${offer.from} is on this computer now.`), answer("Keep mine", false, `The key ${view.node} has stays.`)));
  }));
  const got = view.names.filter((row) => row.received);
  const accounts = view.accounts.filter((row) => row.from !== null);
  ui.receivedCard.hidden = got.length + accounts.length + view.removedElsewhere.length === 0;
  const drop = (label, about, title, text, path, said) => {
    const gone = el("button", { type: "button", className: "danger", textContent: "Remove", ariaLabel: `Remove ${label}`, disabled: busy || !view.you.mayPress });
    gone.addEventListener("click", async () => { if (await sure(title, text, "Remove")) void press(() => call("DELETE", path), said); });
    return el("li", {}, el("div", { className: "head" }, el("span", { textContent: label }), el("span", { className: "meta", textContent: about }), gone));
  };
  ui.received.replaceChildren(
    // Card NK3: payment keys that came from another machine, and ones typed here whose account the owner removed elsewhere.
    ...accounts.map((row) => drop(nameOf({ account: row }), `from ${row.from}${row.state === "older" ? "; an older key, no longer used" : ""}`, `Remove ${row.label} from ${view.node}?`, `Only the copy on ${view.node} goes. The account stays, and its key stays on ${row.from}, which can send it again.`, `/api/node-keys/held/${encodeURIComponent(row.name)}`, `${row.label}'s key is no longer on ${view.node}.`)),
    ...view.removedElsewhere.map((row) => drop(nameOf({ account: row }), `removed on ${row.by || "another machine"}; delete it here too?`, `Delete ${row.label}'s key here too?`, `You removed this account on ${row.by || "another machine"}. Its key was typed on ${view.node}, so it goes only when you say so. It is no longer used, and once deleted it cannot be read back.`, `/api/node-keys/removed/${encodeURIComponent(row.id)}`, `${row.label}'s key is deleted from ${view.node}.`)),
    ...got.map((row) => {
      const gone = el("button", { type: "button", className: "danger", textContent: "Remove", ariaLabel: `Remove ${row.name}`, disabled: busy || !view.you.mayPress });
      gone.addEventListener("click", async () => {
        if (await sure(`Remove ${row.name}?`, `${view.node} will no longer have it. It stays on ${row.received.from}, which can send it again.`, "Remove")) void press(() => call("DELETE", `/api/node-keys/held/${encodeURIComponent(row.name)}`), `${row.name} was removed from ${view.node}.`);
      });
      return el("li", {}, el("div", { className: "head" }, el("code", { textContent: row.name }), el("span", { className: "meta", textContent: `from ${row.received.from}, ${new Date(row.received.at).toLocaleString()}` })), el("div", { className: "row" }, gone));
    }),
  );
}

/* Card LC: "A computer is lost". Read once with the page and after each tick; a link opens only when it's pressed. */
let lost = null;
const openLost = new Set();

function lostKey(computer, key) {
  const words = lostKeyWords(key);
  const box = el("input", { type: "checkbox", checked: key.replacedAt !== null, disabled: busy || lost.unreadable || !lost.you.mayPress, ariaLabel: `${words.name}: replaced` });
  box.addEventListener("change", () =>
    press(async () => {
      await call("POST", `/api/node-keys/lost/${encodeURIComponent(computer.node)}/replaced`, { name: key.name, replaced: box.checked });
      return "";
    }, "", false).then(loadLost));
  const link = words.link ? el("a", { href: key.keysUrl, target: "_blank", rel: "noopener noreferrer", textContent: words.link }) : null;
  return el("li", {},
    el("label", {}, box, el(words.plain ? "span" : "code", { textContent: words.name }), words.about ? el("span", { className: "about", textContent: words.about, kind: key.replacedAt ? "ok" : "" }) : null),
    link ? el("div", { className: "replace" }, link) : null);
}

function drawLost() {
  if (!lost) return;
  $("lost").hidden = false;
  const some = lost.computers.length > 0;
  $("lost-about").textContent = some ? LOST_ABOUT : LOST_ALONE;
  $("lost-computers").replaceChildren(
    ...lost.computers.map((computer) => {
      const more = el("details", { open: openLost.has(computer.node) },
        el("summary", { textContent: lostCount(computer) }),
        el("p", { className: "hint", textContent: lostWords(computer) }),
        computer.keys.length ? el("p", { className: "hint", textContent: "Tick each one when it is replaced. Then enter the new key on the computers you still have." }) : null,
        lost.unreadable ? el("p", { className: "state", kind: "bad", textContent: "The file with your notes could not be read, so nothing can be ticked." }) : null,
        el("ul", { className: "keylist" }, ...computer.keys.map((key) => lostKey(computer, key))),
        el("h3", { textContent: `What else ${computer.name ?? computer.node} may have` }),
        el("ul", {}, ...LOST_ELSE.map((text) => el("li", { textContent: text }))));
      more.addEventListener("toggle", () => (more.open ? openLost.add(computer.node) : openLost.delete(computer.node)));
      return more;
    }),
  );
}

async function loadLost() {
  try {
    lost = await call("GET", "/api/node-keys/lost");
  } catch (error) {
    if (!lost) return;
    say(error.message, "bad");
  }
  drawLost();
}

let loading = false;
async function load(quiet) {
  if (loading) return;
  loading = true;
  try {
    last = await call("GET", "/api/node-keys");
    draw();
    if (!lost) void loadLost();
  } catch (error) {
    if (!quiet || !last) say(error.message, "bad");
  } finally {
    loading = false;
  }
}
void load();
setInterval(() => { if (!document.hidden && !busy && !ui.ask.open && !ui.tokenDialog.open) void load(true); }, REFRESH_MS);
