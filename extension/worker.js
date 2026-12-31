// onebrowser: the service worker, for the turns the page driver works (src/seats/page-turn.ts in the daemon).
//
// Chrome ends a worker after half a minute with nothing to do, and nothing on this computer can wake it but Chrome, so an alarm asks the daemon whether a
// turn waits: twice a minute while the driver is switched on, every five minutes while it isn't. A turn is a reference, given once; with it each answer is
// posted and the next order comes back. The worker opens one tab in the background for each turn, passes orders to its own page.js there, and closes it.
// Several turns may run at once, on different sites, each in its own tab. It keeps a random name for this Chrome, which only the daemon on this
// computer is told, so that it can tell two Chromes here apart, and the last version it loaded itself again for.
const DAEMON = "http://127.0.0.1:7700";
/** The only pages a tab is opened on for a turn, by their whole address, whatever an order says. */
const CHATS = ["https://gemini.google.com/app", "https://chatgpt.com/", "https://claude.ai/new"];
/** And the four pages of the one look at how a history page is built (look.js), by their whole address. */
const LOOKS = ["https://myactivity.google.com/product/home", "https://myactivity.google.com/product/gemini", "https://chatgpt.com/", "https://claude.ai/new"];
/** And those three of them that the daily reading of the owner's prompts opens (prompts.js), by an order of its own. */
const PROMPTS = ["https://myactivity.google.com/product/home", "https://myactivity.google.com/product/gemini", "https://chatgpt.com/"];
/** And the owner's account pages, whose figures the daemon keeps (account.js; the daemon's list is src/payments/providers.ts). */
const ACCOUNTS = [
  "https://chatgpt.com/settings/usage",
  "https://chatgpt.com/settings/billing",
  "https://platform.openai.com/settings/organization/billing/overview",
  "https://platform.openai.com/analytics/overview",
  "https://platform.claude.com/settings/billing",
  "https://platform.claude.com/cost",
  "https://one.google.com/settings",
  "https://console.cloud.google.com/billing",
  "https://gemini.google.com/usage",
  "https://portal.nousresearch.com/manage-subscription",
  "https://portal.nousresearch.com/billing",
  "https://opencode.ai/console",
  "https://app.fireworks.ai/account/billing",
  "https://app.fireworks.ai/account/usage",
  "https://admin.mistral.ai/organization/billing",
  "https://admin.mistral.ai/organization/usage",
  "https://fal.ai/dashboard/usage-billing/credits",
  "https://fal.ai/dashboard/usage-billing",
  "https://api-dashboard.search.brave.com/app/dashboard",
  "https://api-dashboard.search.brave.com/app/credits",
  "https://api-dashboard.search.brave.com/app/subscriptions/active",
  "https://dashboard.exa.ai/billing",
  "https://tinker.thinkingmachines.ai/billing/balance",
];
/** And the page that reads a text aloud (studio.js, tap.js); its tab is muted, since the page plays what it made. */
const SPEECH = "https://aistudio.google.com/generate-speech";
const PAGES = [...CHATS, ...LOOKS, ...ACCOUNTS, SPEECH];
const ALARM = "look";
/** The tabs open turns opened, each by its turn alone. */
const tabs = new Set();
let looking = false;

/** This Chrome's own random name, made once. */
const nameOf = async () => {
  const kept = (await chrome.storage.local.get("id")).id;
  if (typeof kept === "string") return kept;
  const id = [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, "0")).join("");
  await chrome.storage.local.set({ id });
  return id;
};

const post = async (body) => {
  const got = await fetch(`${DAEMON}/api/seat-page`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), credentials: "omit", cache: "no-store" });
  if (!got.ok) throw new Error(`the daemon answered ${got.status}`);
  return got.json();
};

const close = async (turn) => {
  if (turn.tab === null) return true;
  const id = turn.tab;
  turn.tab = null;
  tabs.delete(id);
  await chrome.tabs.remove(id).catch(() => undefined);
  return chrome.tabs.get(id).then(() => false, () => true);
};

const carryOut = async (turn, order) => {
  if (order.do === "open" || order.do === "openPrompts") {
    // With no window open a tab would need a new one, which would come to the front.
    if (turn.tab !== null || !(order.do === "open" ? PAGES : PROMPTS).includes(order.url) || !(await chrome.windows.getAll({ windowTypes: ["normal"] })).length) return { opened: false };
    turn.tab = (await chrome.tabs.create({ url: order.url, active: false })).id;
    tabs.add(turn.tab);
    if (order.url === SPEECH) await chrome.tabs.update(turn.tab, { muted: true });
    return { opened: true };
  }
  if (order.do === "close") return { closed: await close(turn) };
  if (turn.tab === null) return { gone: "closed" };
  try {
    return (await chrome.tabs.sendMessage(turn.tab, order, { frameId: 0 })) ?? { broke: "silent" };
  } catch {
    // No page.js there: the page still loads, it is another site's (whose address this extension can't see), or the tab is gone.
    return { gone: await chrome.tabs.get(turn.tab).then((t) => (t.status === "complete" ? "away" : "loading"), () => "closed") };
  }
};

const work = async (ref) => {
  const turn = { tab: null };
  let n = 0;
  let said = {};
  try {
    for (;;) {
      const order = await post({ ref, n, said });
      // The daemon let the turn go.
      if (order.do === "close" && order.n === 0) return;
      n = order.n;
      // A wait asks for nothing, but a call to Chrome keeps the worker awake.
      if (order.do === "wait") await chrome.runtime.getPlatformInfo();
      said = order.do === "wait" ? {} : await carryOut(turn, order).catch((error) => ({ broke: error.name }));
    }
  } catch {
    // The daemon went away, or the turn's reference ended.
  } finally {
    await close(turn);
  }
};

/**
 * Where onebrowser keeps this extension's folder itself and has put a newer version there, the extension loads itself again. Once for each version: a folder
 * that somebody moved would never give it. Never while a turn is open.
 */
const renew = async (version) => {
  if (typeof version !== "string" || version === chrome.runtime.getManifest().version || tabs.size > 0) return;
  if ((await chrome.storage.local.get("tried")).tried === version) return;
  await chrome.storage.local.set({ tried: version });
  if (tabs.size === 0) chrome.runtime.reload();
};

const look = async () => {
  if (looking) return;
  looking = true;
  let refs = [];
  try {
    const answer = await post({ look: true, id: await nameOf(), v: chrome.runtime.getManifest().version });
    const { every } = answer;
    if ((await chrome.alarms.get(ALARM))?.periodInMinutes !== every) await chrome.alarms.create(ALARM, { periodInMinutes: every });
    // A daemon from before 0.7.0 names one turn at a time, as "ref".
    refs = answer.refs ?? (answer.ref ? [answer.ref] : []);
    if (refs.length === 0) await renew(answer.version);
  } catch {
    // No daemon: nothing to do until the next look.
  } finally {
    looking = false;
  }
  await Promise.all(refs.map(work));
};

/** The toolbar button, pressed by the owner alone: onebrowser's own page on this computer, the open one or a new one, signed in. */
const page = async () => {
  const [open] = await chrome.tabs.query({ url: `${DAEMON}/ui/`, currentWindow: true });
  if (open) return void (await chrome.tabs.update(open.id, { active: true }));
  const url = await post({ page: true }).then(
    ({ code }) => `${DAEMON}/ui/${typeof code === "string" && /^[\w-]{1,100}$/.test(code) ? `#code=${code}` : ""}`,
    () => "away.html",
  );
  await chrome.tabs.create({ url });
};
chrome.action.onClicked.addListener(page);

chrome.alarms.onAlarm.addListener(look);
// Chrome may drop an alarm as it restarts, and the daemon may be away just then: one is set before it is asked.
const begin = async () => {
  if (!(await chrome.alarms.get(ALARM))) await chrome.alarms.create(ALARM, { periodInMinutes: 5 });
  await look();
};
chrome.runtime.onStartup.addListener(begin);
chrome.runtime.onInstalled.addListener(async ({ reason } = {}) => {
  await begin();
  if (reason !== "install") return;
  // Just added by hand: from Chrome's page of extensions back to the guide, which says so.
  const [guide] = await chrome.tabs.query({ url: `${DAEMON}/ui/chrome.html` });
  if (guide) await chrome.tabs.update(guide.id, { active: true });
});
chrome.runtime.onMessage.addListener((message, sender) => {
  if (sender.id !== chrome.runtime.id) return;
  // onebrowser's own page is open here, or has something waiting (here.js).
  if (message?.look === true && sender.url?.startsWith(`${DAEMON}/ui/`)) void look();
  // A tab of a turn whose worker Chrome ended: closed, as the turn would have.
  if (message?.orphan === true && sender.tab && !tabs.has(sender.tab.id)) void chrome.tabs.remove(sender.tab.id).catch(() => undefined);
});
