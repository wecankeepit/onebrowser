// onebrowser: the service worker, for the turns the page driver works (src/seats/page-turn.ts in the daemon).
//
// Chrome ends a worker after half a minute with nothing to do, and nothing on this computer can wake it but Chrome, so an alarm asks the daemon whether a
// turn waits: twice a minute while the driver is switched on, every five minutes while it isn't. A turn is a reference, given once; with it each answer is
// posted and the next order comes back. The worker opens one tab in the background, passes orders to its own page.js there, and closes it. It keeps nothing.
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
let busy = false;
/** The tab this turn opened, and no other. */
let tab = null;

const post = async (body) => {
  const got = await fetch(`${DAEMON}/api/seat-page`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), credentials: "omit", cache: "no-store" });
  if (!got.ok) throw new Error(`the daemon answered ${got.status}`);
  return got.json();
};

const close = async () => {
  if (tab === null) return true;
  const id = tab;
  tab = null;
  await chrome.tabs.remove(id).catch(() => undefined);
  return chrome.tabs.get(id).then(() => false, () => true);
};

const carryOut = async (order) => {
  if (order.do === "open" || order.do === "openPrompts") {
    // With no window open a tab would need a new one, which would come to the front.
    if (tab !== null || !(order.do === "open" ? PAGES : PROMPTS).includes(order.url) || !(await chrome.windows.getAll({ windowTypes: ["normal"] })).length) return { opened: false };
    tab = (await chrome.tabs.create({ url: order.url, active: false })).id;
    if (order.url === SPEECH) await chrome.tabs.update(tab, { muted: true });
    return { opened: true };
  }
  if (order.do === "close") return { closed: await close() };
  if (tab === null) return { gone: "closed" };
  try {
    return (await chrome.tabs.sendMessage(tab, order, { frameId: 0 })) ?? { broke: "silent" };
  } catch {
    // No page.js there: the page still loads, it is another site's (whose address this extension can't see), or the tab is gone.
    return { gone: await chrome.tabs.get(tab).then((t) => (t.status === "complete" ? "away" : "loading"), () => "closed") };
  }
};

const work = async (ref) => {
  let n = 0;
  let said = {};
  for (;;) {
    const order = await post({ ref, n, said });
    // The daemon let the turn go.
    if (order.do === "close" && order.n === 0) return;
    n = order.n;
    // A wait asks for nothing, but a call to Chrome keeps the worker awake.
    if (order.do === "wait") await chrome.runtime.getPlatformInfo();
    said = order.do === "wait" ? {} : await carryOut(order).catch((error) => ({ broke: error.name }));
  }
};

const look = async () => {
  if (busy) return;
  busy = true;
  try {
    const { every, ref } = await post({ look: true });
    if ((await chrome.alarms.get(ALARM))?.periodInMinutes !== every) await chrome.alarms.create(ALARM, { periodInMinutes: every });
    if (ref) await work(ref);
  } catch {
    // No daemon, or the turn's reference ended: nothing to do until the next look.
  } finally {
    await close();
    busy = false;
  }
};

chrome.alarms.onAlarm.addListener(look);
// Chrome may drop an alarm as it restarts, and the daemon may be away just then: one is set before it is asked.
const begin = async () => {
  if (!(await chrome.alarms.get(ALARM))) await chrome.alarms.create(ALARM, { periodInMinutes: 5 });
  await look();
};
chrome.runtime.onStartup.addListener(begin);
chrome.runtime.onInstalled.addListener(begin);
// A tab of a turn whose worker Chrome ended: closed, as the turn would have.
chrome.runtime.onMessage.addListener((message, sender) => {
  if (sender.id === chrome.runtime.id && message?.orphan === true && sender.tab && sender.tab.id !== tab) void chrome.tabs.remove(sender.tab.id).catch(() => undefined);
});
