/**
 * The open provider catalog (payments card P2b, plan daf8f76): data, not code. For each provider the owner may pay:
 * its names (so a pasted record's words find it), its kind, the public shape of its keys, the one read-only call that says
 * whether a key is good (and where it reports a balance), and the flat-fee plans with list prices.
 *
 * Adding a provider is adding an entry here; nothing else changes. A provider that is not here is held as `other:<name>`
 * (an account or plan with the owner's own name for it), and is never checked.
 *
 * **List prices are read from each provider's own pricing page** (through the daemon's search route), and each plan keeps
 * the page and the day it was read; a plan whose page states no price is `priceUsd: null`, unknown, never a guess.
 * Prices are a convenience for filling the form; the owner's own figure is what a subscription row holds.
 */

export type ProviderKind = "inference" | "search" | "media";

/** The public part of a key's shape: what may be said to a model about a key without saying the key. */
export interface KeyShape {
  /** A fixed public prefix (`sk-ant-`), when the provider's keys have one. */
  prefix?: string;
  /** Length bounds, inclusive. */
  length?: [number, number];
  /** The characters after the prefix: letters and digits; those and `-`/`_`; or anything printable. */
  charset: "alnum" | "token" | "any";
}

/** How the key is sent: `key` is `Authorization: Key <key>` (fal). */
export type CheckAuth = "bearer" | "x-api-key" | "x-goog-api-key" | "x-manus-api-key" | "key";

export interface CheckSpec {
  /** The read-only GET. No key in it. */
  url: string;
  auth: CheckAuth;
  /** Extra fixed headers (anthropic's version). */
  headers?: Record<string, string>;
  /** Where a balance is read from the answer, when the provider reports one. */
  balance?: "openrouter" | "deepseek" | "heygen";
  /**
   * For a provider whose only authenticated endpoint is a POST (Nous's OpenAPI lists chat/completions and completions and
   * nothing that is a GET): the method and a body that asks for nothing. The statuses in `accepted` (a request the provider
   * understood well enough to find it invalid, 400 or 422) mean the key was accepted; 401 and 403 mean it was not. Whether
   * the provider really checks the key before the body is what the proof at boot settles (service.ts): a made-up key must
   * be refused.
   */
  method?: "GET" | "POST";
  body?: string;
  accepted?: number[];
}

/** Which reader turns a provider's answer into a reading (readings.ts). */
export type ReadParser = "openrouter" | "deepseek" | "moonshot" | "deepinfra" | "opencode-go" | "heygen";

/**
 * A reading (card D1): a second read-only GET, the key in a header like a check's, whose JSON answer is read into a balance
 * or a spend, and kept as numbers and a short note, never as the answer. It runs only after a check that passed (or said
 * `no_credit`), and so only for a provider whose check is proven. A provider that states nothing a key can read says why
 * (`none`): the reading records that word once and stops.
 */
export type ReadSpec =
  | { url: string; auth: CheckAuth; headers?: Record<string, string>; parse: ReadParser; /** A balance of zero or less means the key cannot be used (Moonshot), so it is the check's credit. */ gates?: true }
  | { none: { code: string; note: string } };

/** What an account page may be asked for (card D2): the only kinds of figure onebrowser keeps from one (promo credits are the fifth). */
export type PageRead = "plan" | "renewal" | "usage" | "extras" | "balance" | "due" | "spent" | "promo" | "split";

/**
 * A provider's own billing, usage, plan or subscription page, read once a day in the owner's signed-in Chrome (card D2). Never a page
 * that lists, creates or shows API keys. `url` is the one address visited. `source` is the provider's own docs or help page that names it,
 * read on anon (scripts/capture-page.mjs) on the day it names, or, for the pages a provider's own docs gave no address for, the string
 * "operator's Chrome, manager, 2026-12-08" (link paths and labels read in the owner's Chrome, no figure, no keys page); a guessed address is not here.
 */
export interface PageSpec {
  /** `<provider>:<slug>`, so a page is told by its provider and never by its address. */
  id: string;
  /** `plan`: the owner's subscription (a plan reading). `console`: a pay-per-use account's balance or spend (a reading of each account of the provider). */
  kind: "plan" | "console";
  url: string;
  reads: PageRead[];
  /**
   * Card w2-tinker: a page whose money figures the daemon reads from the page's text itself, each by the heading it stands under: the one dollar amount between
   * that heading and the next of `stops`. Where that isn't exactly one amount, the page is read as not stating it. The model's own figures are not used, so
   * another card's prices are never a balance.
   */
  labelled?: { under: Partial<Record<"balance" | "due", string>>; stops: string[] };
  source: string;
  /** How a person names the page, never shown with an address. */
  label: string;
}

export interface CatalogPlan {
  id: string;
  name: string;
  /** The list price in US dollars per `interval`; null where the provider's page states none. */
  priceUsd: number | null;
  interval: "month" | "year";
  /** Catalog sites and program surfaces this plan's allowance covers. */
  surfaces: string[];
  /** The provider's own page the price was read from, and the day (YYYY-MM-DD); null while unread. */
  source: string | null;
  asOf: string | null;
}

export interface CatalogProvider {
  id: string;
  name: string;
  /** Lower-case words that name it in a pasted record. */
  aliases: string[];
  kind: ProviderKind;
  keyShapes: KeyShape[];
  check: CheckSpec | null;
  /**
   * Further checks for a provider whose keys are of more than one kind (OpenCode's Zen key and its Go key): tried in order after
   * `check` while each says `unauthorized`. The first to accept wins; the key is refused only when all do. The proof (service.ts)
   * holds the whole list to refusing a made-up key.
   */
  alsoCheck?: CheckSpec[];
  /** What the provider states about the account that a key may read: a balance, a spend, a usage meter (card D1). */
  read?: ReadSpec;
  plans: CatalogPlan[];
  /** Account pages in the owner's Chrome (card D2); none for a provider with nothing a page states that a key does not. */
  pages?: PageSpec[];
  /**
   * Card D3c: the provider's own page where a key is made or replaced, as its public docs name it (read 2026-12-09). Only ever a link the owner
   * opens himself: no reader visits it. Absent where the provider's docs name none.
   */
  keysUrl?: string;
  /**
   * Card HG1: names an owner may already have typed in the "Another provider" box for this provider, as `other:<name>`, written lower case with only letters and
   * digits (so `other:HeyGen`, `other:Hey Gen` and `other:hey-gen` all say `heygen`). An account kept under such an id is this provider's to every lookup here, and
   * nothing stored is changed: its id, its key's Keychain item and its sealed copies stay as they are, so a machine on an older build holds and shows it as before.
   */
  fromOther?: string[];
  /**
   * Card HG1: `false` where the provider's docs do not state what its keys look like. Such a provider is never offered for a key that merely fits (`providersFitting`):
   * a shape that fits anything would send other companies' keys to its check. It is checked only when it is named. Absent means the shape is known, or (fal) was already
   * guessed at before this field.
   */
  shapeKnown?: false;
  /** Card HG1: the one address the tile links to when the provider has no page that reads its balance. A link only: no reader visits it. */
  tileUrl?: string;
}

/** Card D3c: Google's Cloud Billing export page, where a billing export to BigQuery is set up (docs.cloud.google.com/billing/docs/how-to/export-data-bigquery-setup, 2026-12-09). */
export const GOOGLE_EXPORT_URL = "https://console.cloud.google.com/billing/export";

/** The day the list prices below were read from the providers' own pages (YYYY-MM-DD). */
const READ = "2026-12-08";

/** A plan whose price is unknown: no page the daemon could read states it. */
const plan = (id: string, name: string, surfaces: string[], interval: "month" | "year" = "month"): CatalogPlan => ({ id, name, priceUsd: null, interval, surfaces, source: null, asOf: null });

/** A plan with the list price its provider's own page stated, and which page. */
const priced = (id: string, name: string, surfaces: string[], priceUsd: number, source: string, interval: "month" | "year" = "month"): CatalogPlan => ({ id, name, priceUsd, interval, surfaces, source, asOf: READ });

export const PROVIDERS: readonly CatalogProvider[] = [
  {
    id: "openrouter", name: "OpenRouter", aliases: ["openrouter", "open router"], kind: "inference",
    keysUrl: "https://openrouter.ai/keys",
    keyShapes: [{ prefix: "sk-or-", charset: "token" }],
    check: { url: "https://openrouter.ai/api/v1/key", auth: "bearer", balance: "openrouter" },
    // /api/v1/key (openrouter.ai/docs/api-reference/limits, read on anon 2026-12-08): usage, usage_daily, usage_weekly, usage_monthly (credits, UTC windows), limit, limit_remaining.
    read: { url: "https://openrouter.ai/api/v1/key", auth: "bearer", parse: "openrouter" },
    plans: [],
  },
  {
    id: "openai", name: "OpenAI", aliases: ["openai", "chatgpt", "gpt", "codex"], kind: "inference",
    keysUrl: "https://platform.openai.com/api-keys",
    keyShapes: [{ prefix: "sk-proj-", charset: "token" }, { prefix: "sk-", charset: "token" }],
    check: { url: "https://api.openai.com/v1/models", auth: "bearer" },
    // openai.com and chatgpt.com are blocked by the anon profile's own Chrome policy (ERR_BLOCKED_BY_CLIENT, read on 2026-12-08), and the help pages
    // (help.openai.com) came back as one shell on anon naming menus, never an address. The pages below were found by the manager in the owner's own
    // Chrome on 2026-12-08, from each site's menus (link paths and labels only; no figure, no keys page). chatgpt.com/codex/settings/usage redirects, so it is not used.
    pages: [
      { id: "openai:chatgpt-usage", kind: "plan", url: "https://chatgpt.com/settings/usage", reads: ["usage", "extras"], source: "read in a signed-in Chrome, 2026-12-08", label: "ChatGPT usage" },
      // Also shows the billing e-mail and address and a Cancel plan button: the gate (no click) and the answer checks cover them.
      { id: "openai:chatgpt-billing", kind: "plan", url: "https://chatgpt.com/settings/billing", reads: ["plan", "renewal"], source: "read in a signed-in Chrome, 2026-12-08", label: "ChatGPT billing" },
      // Confirmed after the owner's sign-in. /usage redirects to /analytics/overview; /home also shows both figures but carries code templates that may trip the scan.
      { id: "openai:platform-billing", kind: "console", url: "https://platform.openai.com/settings/organization/billing/overview", reads: ["balance"], source: "read in a signed-in Chrome, 2026-12-08", label: "OpenAI platform billing" },
      { id: "openai:platform-analytics", kind: "console", url: "https://platform.openai.com/analytics/overview", reads: ["spent"], source: "read in a signed-in Chrome, 2026-12-08", label: "OpenAI platform spend" },
    ],
    plans: [plan("chatgpt-plus", "ChatGPT Plus", ["chatgpt.com", "codex"]), plan("chatgpt-pro", "ChatGPT Pro", ["chatgpt.com", "codex"])],
  },
  {
    id: "anthropic", name: "Anthropic", aliases: ["anthropic", "claude"], kind: "inference",
    keysUrl: "https://platform.claude.com/keys/api-keys",
    keyShapes: [{ prefix: "sk-ant-", charset: "token" }],
    check: { url: "https://api.anthropic.com/v1/models", auth: "x-api-key", headers: { "anthropic-version": "2023-06-01" } },
    // https://claude.com/pricing, read 2026-12-08: Pro $20 a month ($17 a month with annual billing, $200 up front), Max $100
    // (5x Pro usage), Ultra $200 (10x Pro usage). The page no longer names "Max 5x" and "Max 20x".
    pages: [
      // No claude.ai page is read. claude.ai/settings/billing and /settings/usage (support.claude.com/en/articles/8325618 and /11647753) are the Claude app's
      // Settings, which the Claude in Chrome extension refuses under any permission: "its tab shows, or its URL leads to, the Claude app's Settings, Customize,
      // or Plugins ... left to the user: Claude in Chrome cannot use them under any permission setting" (the manager's own try in the owner's Chrome, 2026-12-09).
      // No site permission opens them, so a page entry could only ask the owner to allow what cannot be allowed. A Claude plan's weekly figure comes from the
      // daemon's own Claude Code rate-limit events; its renewal date and the free limit resets are read by no agent (card claude-pages-out).
      // support.claude.com/en/articles/8977456 (paying for API usage: platform.claude.com/settings/billing) and /9534590 (cost and usage reporting: platform.claude.com/cost).
      { id: "anthropic:console-billing", kind: "console", url: "https://platform.claude.com/settings/billing", reads: ["balance", "promo"], source: "https://support.claude.com/en/articles/8977456", label: "Anthropic Console billing" },
      { id: "anthropic:console-cost", kind: "console", url: "https://platform.claude.com/cost", reads: ["spent"], source: "https://support.claude.com/en/articles/9534590", label: "Anthropic Console cost" },
    ],
    plans: [
      priced("claude-pro", "Claude Pro", ["claude.ai", "claude-code"], 20, "https://claude.com/pricing"),
      priced("claude-pro-annual", "Claude Pro (annual)", ["claude.ai", "claude-code"], 200, "https://claude.com/pricing", "year"),
      priced("claude-max", "Claude Max", ["claude.ai", "claude-code"], 100, "https://claude.com/pricing"),
      priced("claude-ultra", "Claude Ultra", ["claude.ai", "claude-code"], 200, "https://claude.com/pricing"),
    ],
  },
  {
    id: "google", name: "Google (Gemini API)", aliases: ["google", "gemini", "google ai", "gemini api", "aistudio", "ai studio"], kind: "inference",
    keysUrl: "https://aistudio.google.com/apikey",
    keyShapes: [{ prefix: "AIza", length: [39, 39], charset: "token" }],
    check: { url: "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1", auth: "x-goog-api-key" },
    // A Gemini API key reads no balance or spend. Spend per project is Cloud Billing data: the Cloud Billing and Budgets APIs give no month-to-date figure, and a
    // billing export to BigQuery, which does, is not set up on the account (read-only look, 2026-12-08: billing linked, no dataset, Budgets API off). The owner's step, not a role onebrowser grants itself.
    read: { none: { code: "no_cost_api", note: "Google gives no spend through a key; it needs a Cloud Billing export to BigQuery, set up in the console" } },
    // https://one.google.com/about/google-ai-plans/ (the United States page), read 2026-12-08: AI Plus $4.99 a month, AI Pro
    // $19.99, AI Ultra "from $99.99".
    pages: [
      // support.google.com/googleone/answer/16476811 (Get a Google AI Pro membership) names one.google.com/settings; read on anon 2026-12-08.
      { id: "google:one-membership", kind: "plan", url: "https://one.google.com/settings", reads: ["plan", "renewal"], source: "https://support.google.com/googleone/answer/16476811", label: "Google One membership" },
      // docs.cloud.google.com/billing/docs/how-to/view-linked (read on anon 2026-12-08) names console.cloud.google.com/billing; its spend is what a Gemini key cannot read.
      { id: "google:cloud-billing", kind: "console", url: "https://console.cloud.google.com/billing", reads: ["spent"], source: "https://docs.cloud.google.com/billing/docs/how-to/view-linked", label: "Google Cloud billing" },
      // The owner's Chrome, on the owner's main Google account (never the search profile): "Usage limits" with a current window, a weekly one
      // and "Extra usage" on or off (the owner's screenshot, 2026-12-09; card gemini-usage).
      { id: "google:gemini-usage", kind: "plan", url: "https://gemini.google.com/usage", reads: ["usage", "extras"], source: "read in a signed-in Chrome, 2026-12-09", label: "Gemini usage" },
    ],
    plans: [
      priced("google-ai-plus", "Google AI Plus", ["gemini.google.com"], 4.99, "https://one.google.com/about/google-ai-plans/"),
      priced("google-ai-pro", "Google AI Pro", ["gemini.google.com", "antigravity"], 19.99, "https://one.google.com/about/google-ai-plans/"),
      priced("google-ai-ultra", "Google AI Ultra", ["gemini.google.com", "antigravity"], 99.99, "https://one.google.com/about/google-ai-plans/"),
    ],
  },
  {
    id: "nous", name: "Nous Research", aliases: ["nous", "nous research", "hermes"], kind: "inference",
    keyShapes: [{ charset: "token", length: [20, 200] }],
    // /v1/models needs no key (measured 2026-12-08: it answered a made-up key ok), and the OpenAPI spec (portal.nousresearch.com/api/openapi,
    // read on anon 2026-12-08) lists only POST /chat/completions and /completions, both under BearerAuth. An empty body asks for no tokens.
    check: { url: "https://inference-api.nousresearch.com/v1/chat/completions", auth: "bearer", method: "POST", body: "{}", headers: { "content-type": "application/json" }, accepted: [400, 422] },
    // https://portal.nousresearch.com/ (its pricing section), read 2026-12-08: the Hermes Agent subscription, Plus $20 a month,
    // Super $100, Ultra $200 (Free $0 has no plan row to hold). API keys always use credits, not the plan.
    pages: [
      // portal.nousresearch.com's own page (read on anon 2026-12-08) links /manage-subscription.
      { id: "nous:subscription", kind: "plan", url: "https://portal.nousresearch.com/manage-subscription", reads: ["plan", "renewal", "usage"], source: "https://portal.nousresearch.com/", label: "Nous subscription" },
      // The balance is on the billing page, not the usage page (the owner's Chrome, 2026-12-09): the usage page's "Low balance" sits in the
      // sidebar, outside <main>, which get_page_text reads first, so a read of it saw only the 30-day "Spend" and kept that as the balance.
      // The billing page has no <main>: "Balance breakdown" shows the Plus plan's monthly credits and when they renew and "Spent this
      // period"; the balance is read, and it can be negative. Card N1 adds "split": the rows "Top-up credits", "Subscription credits" and "Spent this period" (hermes runs on plan credit only). The address has no organisation: it redirects to the owner's own (card nous-billing). Card P3 adds "renewal": the same page states when the subscription credits renew ("Renews Dec 20, 2026"), which is where the Nous Plus tile's monthly bar resets; read only where stated.
      { id: "nous:billing", kind: "console", url: "https://portal.nousresearch.com/billing", reads: ["balance", "split", "renewal"], source: "read in a signed-in Chrome, 2026-12-09", label: "Nous billing" },
    ],
    plans: [
      priced("nous-plus", "Nous Plus", ["hermes"], 20, "https://portal.nousresearch.com/"),
      priced("nous-super", "Nous Super", ["hermes"], 100, "https://portal.nousresearch.com/"),
      priced("nous-ultra", "Nous Ultra", ["hermes"], 200, "https://portal.nousresearch.com/"),
    ],
  },
  {
    id: "opencode", name: "OpenCode", aliases: ["opencode", "open code", "zen", "opencode zen"], kind: "inference",
    keysUrl: "https://opencode.ai/console",
    keyShapes: [{ charset: "token", length: [20, 200] }],
    // Zen's own key (the console's), measured working before the docs moved: /zen/v1/models. A Go key is another key: opencode.ai/docs/go (read on anon
    // 2026-12-08) gives it https://opencode.ai/inference/go/v1/usage, "Authorization: Bearer <token>", an answer of the subscription's usage meters
    // (rolling, weekly, monthly: status, percent, resetsAt). Zen's docs now give https://opencode.ai/inference/v1/models for its list; if the old address
    // stops working the proof will say so (unproven or a refused real key), and this line changes.
    check: { url: "https://opencode.ai/zen/v1/models", auth: "bearer" },
    alsoCheck: [{ url: "https://opencode.ai/inference/go/v1/usage", auth: "bearer" }],
    // The Go key's own meters (opencode.ai/docs/go): rolling (5 hours), weekly, monthly, each a status, a percent used and a resetsAt. A Zen key is refused here (403), which is no fault of its own.
    read: { url: "https://opencode.ai/inference/go/v1/usage", auth: "bearer", parse: "opencode-go" },
    // https://opencode.ai/go, read 2026-12-08: the individual plans, Go $10 a month and Go Plus $40 (Teams are priced apart).
    pages: [
      // opencode.ai/docs/go and /docs/console/go (read on anon 2026-12-08): "track your current usage in the console", linked to opencode.ai/console.
      { id: "opencode:console", kind: "plan", url: "https://opencode.ai/console", reads: ["plan", "usage"], source: "https://opencode.ai/docs/console/go/", label: "OpenCode console" },
    ],
    plans: [
      priced("opencode-go", "OpenCode Go", ["opencode"], 10, "https://opencode.ai/go"),
      priced("opencode-go-plus", "OpenCode Go Plus", ["opencode"], 40, "https://opencode.ai/go"),
    ],
  },
  {
    id: "moonshot", name: "Moonshot (Kimi)", aliases: ["moonshot", "kimi"], kind: "inference",
    keysUrl: "https://platform.kimi.ai/console/api-keys",
    keyShapes: [{ prefix: "sk-", charset: "token" }],
    check: { url: "https://api.moonshot.ai/v1/models", auth: "bearer" },
    // platform.moonshot.ai/docs/api/balance (read on anon 2026-12-08): GET /v1/users/me/balance, data.available_balance (vouchers included) in dollars.
    read: { url: "https://api.moonshot.ai/v1/users/me/balance", auth: "bearer", parse: "moonshot", gates: true },
    plans: [],
  },
  {
    id: "fireworks", name: "Fireworks AI", aliases: ["fireworks", "fireworks ai"], kind: "inference",
    keysUrl: "https://app.fireworks.ai/settings/users/api-keys",
    keyShapes: [{ prefix: "fw_", charset: "token" }],
    check: { url: "https://api.fireworks.ai/inference/v1/models", auth: "bearer" },
    // Found in the owner's own Chrome by the manager, 2026-12-08: the console's Billing and Usage ("Analytics") pages. Its users and settings pages are never visited.
    pages: [
      { id: "fireworks:billing", kind: "console", url: "https://app.fireworks.ai/account/billing", reads: ["balance", "spent"], source: "read in a signed-in Chrome, 2026-12-08", label: "Fireworks billing" },
      { id: "fireworks:usage", kind: "console", url: "https://app.fireworks.ai/account/usage", reads: ["spent"], source: "read in a signed-in Chrome, 2026-12-08", label: "Fireworks usage" },
    ],
    plans: [],
  },
  {
    id: "deepseek", name: "DeepSeek", aliases: ["deepseek", "deep seek"], kind: "inference",
    keysUrl: "https://platform.deepseek.com/api_keys",
    keyShapes: [{ prefix: "sk-", length: [32, 64], charset: "alnum" }],
    check: { url: "https://api.deepseek.com/user/balance", auth: "bearer", balance: "deepseek" },
    read: { url: "https://api.deepseek.com/user/balance", auth: "bearer", parse: "deepseek" },
    plans: [],
  },
  {
    id: "mistral", name: "Mistral", aliases: ["mistral", "la plateforme"], kind: "inference",
    keysUrl: "https://console.mistral.ai/api-keys",
    keyShapes: [{ length: [32, 32], charset: "alnum" }],
    check: { url: "https://api.mistral.ai/v1/models", auth: "bearer" },
    pages: [
      // docs.mistral.ai/admin/billing-usage/billing (read on anon 2026-12-08): Admin Panel > Billing > Billing is admin.mistral.ai/organization/billing, and API > Usage is /organization/usage.
      { id: "mistral:billing", kind: "console", url: "https://admin.mistral.ai/organization/billing", reads: ["balance", "spent"], source: "https://docs.mistral.ai/admin/billing-usage/billing", label: "Mistral billing" },
      { id: "mistral:usage", kind: "console", url: "https://admin.mistral.ai/organization/usage", reads: ["spent"], source: "https://docs.mistral.ai/admin/billing-usage/billing", label: "Mistral usage" },
    ],
    plans: [],
  },
  {
    id: "deepinfra", name: "DeepInfra", aliases: ["deepinfra", "deep infra"], kind: "inference",
    keysUrl: "https://deepinfra.com/dash/keys",
    keyShapes: [{ length: [32, 32], charset: "alnum" }],
    check: { url: "https://api.deepinfra.com/v1/openai/models", auth: "bearer" },
    // docs.deepinfra.com/api-reference/billing/get-checklist (read on anon 2026-12-08): GET /payment/checklist; stripe_balance is negative while credit is left and
    // positive when money is owed, `recent` is usage since the last invoice. `compute_owed=true` is how CodexBar (docs/deepinfra.md) asks for the figure net of what is owed.
    read: { url: "https://api.deepinfra.com/payment/checklist?compute_owed=true", auth: "bearer", parse: "deepinfra" },
    plans: [],
  },
  {
    id: "xai", name: "xAI (Grok)", aliases: ["xai", "x.ai", "grok"], kind: "inference",
    keysUrl: "https://console.x.ai/team/default/api-keys",
    keyShapes: [{ prefix: "xai-", charset: "token" }],
    check: { url: "https://api.x.ai/v1/models", auth: "bearer" },
    plans: [],
  },
  {
    id: "zai", name: "Z.ai (GLM)", aliases: ["zai", "z.ai", "glm", "zhipu"], kind: "inference",
    keysUrl: "https://z.ai/manage-apikey/apikey-list",
    keyShapes: [{ charset: "token", length: [20, 120] }],
    // Card one-home: the chat address bloomwinnow's Z.ai seats call. An empty body asks for no tokens; that a good key answers it with a 400 is not yet seen, and
    // the proof holds it to refusing a made-up one.
    check: { url: "https://api.z.ai/api/paas/v4/chat/completions", auth: "bearer", method: "POST", body: "{}", headers: { "content-type": "application/json" }, accepted: [400, 422] },
    plans: [],
  },
  {
    id: "alibaba", name: "Alibaba (Qwen, Model Studio)", aliases: ["alibaba", "qwen", "dashscope", "model studio"], kind: "inference",
    keysUrl: "https://modelstudio.console.alibabacloud.com/ap-southeast-1/settings/api-key",
    keyShapes: [{ prefix: "sk-", length: [35, 35], charset: "alnum" }],
    // Its address differs by region. Card one-home: the Singapore one, the only one bloomwinnow's seats call, so a key of another region reads as refused, as it would be there.
    check: { url: "https://dashscope-intl.aliyuncs.com/compatible-mode/v1/models", auth: "bearer" },
    plans: [],
  },
  {
    id: "fal", name: "fal", aliases: ["fal", "fal.ai", "fai"], kind: "media",
    keysUrl: "https://fal.ai/dashboard/keys",
    keyShapes: [{ charset: "any", length: [20, 200] }],
    // Card one-home: the pricing call needs a real key and costs nothing (bloomwinnow's secrets.ts, checked there 2026-11-10: a made-up key gets 401, while /v1/models
    // answers anybody). Without a check fal could never read usable, so no client could use a shared fal key.
    check: { url: "https://api.fal.ai/v1/models/pricing?endpoint_id=fal-ai/flux/schnell", auth: "key" },
    // The FAQ (fal.ai/docs/documentation/model-apis/faq, read on anon 2026-12-08) names fal.ai/dashboard/billing for the balance;
    // on 2026-12-09 the manager saw, in the owner's Chrome, that it redirects to /dashboard/usage-billing/billing, which holds
    // payment information only. The figures: "Current balance" on .../credits, spend ("Total Cost") on the sidebar's Usage page, /dashboard/usage-billing itself; .../usage is fal's not-found page (cards fal-page, fal-usage-url).
    pages: [
      { id: "fal:billing", kind: "console", url: "https://fal.ai/dashboard/usage-billing/credits", reads: ["balance"], source: "read in a signed-in Chrome, 2026-12-09", label: "fal billing" },
      { id: "fal:usage", kind: "console", url: "https://fal.ai/dashboard/usage-billing", reads: ["spent"], source: "read in a signed-in Chrome, 2026-12-09", label: "fal usage" },
    ],
    plans: [],
  },
  {
    id: "brave", name: "Brave Search", aliases: ["brave", "brave search"], kind: "search",
    keyShapes: [{ prefix: "BSA", charset: "token" }],
    // Every Brave call spends a query of the month's allowance, so there is no check.
    check: null,
    // Found in the owner's own Chrome by the manager, 2026-12-08, on the dashboard's own menus. Never /app/keys.
    pages: [
      { id: "brave:dashboard", kind: "console", url: "https://api-dashboard.search.brave.com/app/dashboard", reads: ["spent"], source: "read in a signed-in Chrome, 2026-12-08", label: "Brave usage" },
      { id: "brave:credits", kind: "console", url: "https://api-dashboard.search.brave.com/app/credits", reads: ["balance"], source: "read in a signed-in Chrome, 2026-12-08", label: "Brave credits" },
      { id: "brave:subscription", kind: "plan", url: "https://api-dashboard.search.brave.com/app/subscriptions/active", reads: ["plan"], source: "read in a signed-in Chrome, 2026-12-08", label: "Brave plan" },
    ],
    plans: [],
  },
  {
    id: "exa", name: "Exa", aliases: ["exa", "exa.ai"], kind: "search",
    keysUrl: "https://dashboard.exa.ai/api-keys",
    keyShapes: [{ charset: "token", length: [20, 80] }],
    // Likewise: its calls are billed.
    check: null,
    // exa.ai/docs/reference/billing (read on anon 2026-12-08) names dashboard.exa.ai/billing; its sibling /api-keys lists keys and is never visited.
    pages: [{ id: "exa:billing", kind: "console", url: "https://dashboard.exa.ai/billing", reads: ["balance", "spent"], source: "https://exa.ai/docs/reference/billing", label: "Exa billing" }],
    plans: [],
  },
  {
    id: "heygen", name: "HeyGen", aliases: ["heygen", "hey gen"], kind: "media",
    fromOther: ["heygen"],
    // The shape of a HeyGen key is not in its docs (read on anon 2026-12-25): any characters, only so `madeUpKey` has a length for the proof, and never offered for a key that merely fits.
    keyShapes: [{ charset: "any", length: [20, 200] }],
    shapeKnown: false,
    // GET /v3/users/me (developers.heygen.com/docs/reference/get-current-user.md, read on anon through the daemon 2026-12-25): header `x-api-key`; 401 `unauthorized`
    // for a bad key. The answer is the check and the reading both: `data.billing_type` is `wallet`, `subscription` or `usage_based` and only that object is filled. The
    // wallet's dollars are the check's credit; credits (a wallet in credits, a subscription's pools, a usage-based account's) are never dollars, and the reader
    // (readings.ts) keeps only the billing fields: the same answer holds the user's name and e-mail, which nothing here reads. The docs do not say whether the call is
    // free of charge or counts against a limit (the 429 it lists is a rate limit). It is two GETs an hour to this one address (the check, then the reading, which is the same
    // call read twice) and, once a day, one more with a made-up key (the proof). Not /v2/user/remaining_quota, sunset 31 October 2026.
    check: { url: "https://api.heygen.com/v3/users/me", auth: "x-api-key", balance: "heygen" },
    read: { url: "https://api.heygen.com/v3/users/me", auth: "x-api-key", parse: "heygen" },
    // Links only: no page of HeyGen's is read. The tile's link is the billing page (its usage page, platform.heygen.com/usage, has no tile of its own).
    tileUrl: "https://platform.heygen.com/billing",
    plans: [],
  },
  {
    // Card w2-tinker: Thinking Machines' Tinker. Its documentation (tinker-docs.thinkingmachines.ai, read 2026-12-26) has no call that gives a balance, a
    // credit grant or an amount due, and no free call that says a key is good, so the key is held unchecked and the figures come from the account page.
    // The headings are the page's own, from the owner's screenshot of it. Nothing on the page is pressed: it has "Add to balance" and an auto-reload box.
    id: "tinker", name: "Tinker", aliases: ["tinker", "thinking machines", "thinkingmachines"], kind: "inference",
    fromOther: ["tinker", "thinkingmachines"],
    keyShapes: [{ charset: "any", length: [20, 200] }],
    shapeKnown: false,
    check: null,
    pages: [{
      id: "tinker:billing", kind: "console", url: "https://tinker.thinkingmachines.ai/billing/balance", reads: ["balance", "due"], source: "the owner's screenshot of the page, 2026-12-26", label: "Tinker balance",
      labelled: { under: { balance: "Remaining credit balance", due: "Due this month" }, stops: ["Add to balance", "Auto-reload settings", "Checkpoint Storage Bytes"] },
    }],
    plans: [],
  },
  // Card one-home (2026-12-27): the services bloomwinnow has a seat or a voice for that were not in this list, so that every key it can use can be kept, checked and shared
  // here (bloomwinnow no longer takes pasted keys). An account already kept as `other:<name>` is taken by `fromOther` and nothing stored changes. The key shapes are not in
  // these providers' docs, so none is offered for a key that merely fits.
  {
    // GET /wallet/self/api-credit (docs.fish.audio/api-reference/endpoint/wallet/get-api-credit, read 2026-12-27): 401 for a bad key. The answer
    // also states the credit left, which is not read yet: whether a free allowance is in it is not stated, and a zero would make a good key unusable.
    id: "fish", name: "Fish Audio", aliases: ["fish", "fish audio", "fishaudio"], kind: "media",
    fromOther: ["fish", "fishaudio"],
    keyShapes: [{ charset: "any", length: [20, 200] }],
    shapeKnown: false,
    check: { url: "https://api.fish.audio/wallet/self/api-credit", auth: "bearer" },
    plans: [],
  },
  // The checks of the next four are bloomwinnow's own (its secrets.ts), each a free read that needs the key.
  {
    // Its /v1/models takes no key, so it proves nothing.
    id: "perplexity", name: "Perplexity", aliases: ["perplexity"], kind: "inference",
    fromOther: ["perplexity", "perplexityai"],
    keysUrl: "https://console.perplexity.ai/project/keys",
    keyShapes: [{ charset: "any", length: [20, 200] }],
    shapeKnown: false,
    check: { url: "https://api.perplexity.ai/v1/batches?limit=1", auth: "bearer" },
    plans: [],
  },
  {
    id: "manus", name: "Manus", aliases: ["manus"], kind: "inference",
    fromOther: ["manus", "manusai"],
    keyShapes: [{ charset: "any", length: [20, 200] }],
    shapeKnown: false,
    check: { url: "https://api.manus.ai/v2/project.list", auth: "x-manus-api-key" },
    plans: [],
  },
  {
    id: "letta", name: "Letta", aliases: ["letta"], kind: "inference",
    fromOther: ["letta", "lettaapi", "lettacloud"],
    keysUrl: "https://app.letta.com/api-keys",
    keyShapes: [{ charset: "any", length: [20, 200] }],
    shapeKnown: false,
    check: { url: "https://api.letta.com/v1/agents/?limit=1", auth: "bearer" },
    plans: [],
  },
  {
    // Moonshot's China platform: its own accounts and keys, refused at `moonshot`'s address.
    id: "moonshot-cn", name: "Kimi China", aliases: ["kimi china", "moonshot china"], kind: "inference",
    fromOther: ["kimichina", "kimicn", "moonshotchina", "moonshotcn"],
    keysUrl: "https://platform.kimi.com/console/api-keys",
    keyShapes: [{ charset: "any", length: [20, 200] }],
    shapeKnown: false,
    check: { url: "https://api.moonshot.cn/v1/models", auth: "bearer" },
    plans: [],
  },
];

const BY_ID = new Map(PROVIDERS.map((p) => [p.id, p]));

/** Card HG1: a provider by the name an owner typed for it: `other:<name>` with the name only letters and digits once lower-cased, for a provider that lists it in `fromOther`. */
const BY_OTHER = new Map(PROVIDERS.flatMap((p) => (p.fromOther ?? []).map((name) => [name, p] as const)));

/** A catalog provider by its id, or by an `other:<name>` its entry takes (`fromOther`); null for anything else. */
function resolve(id: string): CatalogProvider | null {
  const found = BY_ID.get(id);
  if (found) return found;
  return id.startsWith("other:") ? BY_OTHER.get(id.slice(6).toLowerCase().replace(/[^a-z0-9]/g, "")) ?? null : null;
}

export function providerById(id: string): CatalogProvider | null {
  return resolve(id);
}

/** Card HG1: the catalog id an account's provider is to every lookup here (`other:HeyGen` is `heygen`), or null where the catalog has none. Sent with an account so a page need not hold the rule. */
export function catalogIdOf(id: string): string | null {
  return resolve(id)?.id ?? null;
}

/** Card HG1: whether two provider strings are one provider: the same string, or both the same catalog entry (`other:HeyGen` and `heygen`). `other:<name>` the catalog does not take is only itself. */
export function sameProvider(a: string, b: string): boolean {
  if (a === b) return true;
  const known = catalogIdOf(a);
  return known !== null && known === catalogIdOf(b);
}

/** Card HG1: the kind an account is published with: the catalog's, for an `other:<name>` the catalog takes (HeyGen is media whatever the row says), else the row's own. Nothing stored is changed. */
export function publishedKind(provider: string, stored: ProviderKind): ProviderKind {
  return provider.startsWith("other:") ? resolve(provider)?.kind ?? stored : stored;
}

/** The name an owner gave a provider the catalog lacks: `other:<name>`. */
export const OTHER_NAME = /^other:[A-Za-z0-9][A-Za-z0-9 ._-]{0,39}$/;

/**
 * Whether `value` names a provider the daemon will hold: a catalog id, `other:<name>`, or a bare `other` (what the
 * `.env` Maps key and the first form's rows carry).
 */
export function isProviderId(value: unknown): value is string {
  return typeof value === "string" && (BY_ID.has(value) || value === "other" || OTHER_NAME.test(value));
}

export function providerName(id: string): string {
  return resolve(id)?.name ?? (id.startsWith("other:") ? id.slice(6) : id);
}

/** The company alone ("Google"), for a subscription: a catalog name with brackets names the paid API ("Google (Gemini API)"), which a plan is not. */
export function companyName(id: string): string {
  return providerName(id).replace(/\s*\([^)]*\)\s*$/, "");
}

/**
 * What an account page is about, in the owner's words: a plan page is about the plan they pay for (the company alone where they have several of it, or none),
 * a console page about the provider's API.
 */
export function pageSubject(page: PageSpec, plans: readonly { provider: string; plan: string }[]): string {
  const provider = pageProvider(page);
  if (page.kind === "console") return providerName(provider);
  const mine = plans.filter((s) => s.provider === provider);
  return mine.length === 1 ? mine[0]!.plan : companyName(provider);
}

/** Whether a provider has a check call. */
export function checkSpecOf(id: string): CheckSpec | null {
  return resolve(id)?.check ?? null;
}

/** Every account page of every provider (card D2), in catalog order. */
export function allPages(): PageSpec[] {
  return PROVIDERS.flatMap((p) => p.pages ?? []);
}

/** The provider an account page belongs to. */
export function pageProvider(page: PageSpec): string {
  return page.id.slice(0, page.id.indexOf(":"));
}

/** Card PD1: the console pages of a provider whose catalog entry says they state a figure (`balance` or `spent`), in catalog order. */
export function consolePagesReading(id: string, figure: "balance" | "spent"): PageSpec[] {
  return (resolve(id)?.pages ?? []).filter((p) => p.kind === "console" && p.reads.includes(figure));
}

/** Card PD1: the console page of a provider that reads its balance (the page a balance read from a page comes from), or null where none does. */
export function balancePageOf(id: string): PageSpec | null {
  return (resolve(id)?.pages ?? []).find((p) => p.kind === "console" && p.reads.includes("balance")) ?? null;
}

/** A provider's reading, or null where it has none (card D1). */
export function readSpecOf(id: string): ReadSpec | null {
  return resolve(id)?.read ?? null;
}

/** Every check a provider has, in the order they are tried. */
export function checkSpecsOf(id: string): CheckSpec[] {
  const found = resolve(id);
  return found?.check ? [found.check, ...(found.alsoCheck ?? [])] : [];
}

/** The characters a shape allows after its prefix. */
function charsetFits(charset: KeyShape["charset"], text: string): boolean {
  if (charset === "alnum") return /^[A-Za-z0-9]*$/.test(text);
  if (charset === "token") return /^[A-Za-z0-9_\-.:]*$/.test(text);
  return true;
}

/** Whether a key-shaped token could belong to a provider, by its public shape alone. Checks, not shapes, settle it. */
export function shapeFits(provider: CatalogProvider, token: string): boolean {
  return provider.keyShapes.some((shape) => {
    if (shape.prefix && !token.startsWith(shape.prefix)) return false;
    if (shape.length && (token.length < shape.length[0] || token.length > shape.length[1])) return false;
    return charsetFits(shape.charset, shape.prefix ? token.slice(shape.prefix.length) : token);
  });
}

/**
 * The catalog providers whose shapes fit a token, best first: the longest public prefix it carries (`sk-ant-` over `sk-`),
 * then a shape with a fixed length, then one with a check call; at most `limit`.
 */
export function providersFitting(token: string, limit = 3): CatalogProvider[] {
  // A provider whose key shape is not documented (`shapeKnown: false`) is left out: it is checked only when named.
  const score = (p: CatalogProvider): number => {
    const shapes = p.keyShapes.filter((s) => (!s.prefix || token.startsWith(s.prefix)) && shapeFits({ ...p, keyShapes: [s] }, token));
    const prefix = Math.max(0, ...shapes.map((s) => s.prefix?.length ?? 0));
    const fixed = shapes.some((s) => s.length && s.length[0] === s.length[1]) ? 1 : 0;
    return prefix * 10 + fixed * 2 + (p.check ? 1 : 0);
  };
  return PROVIDERS.filter((p) => p.shapeKnown !== false && shapeFits(p, token))
    .sort((a, b) => score(b) - score(a))
    .slice(0, limit);
}

/** A subscription's cost per month: a yearly plan spread over twelve months. Null when the price is unknown. */
export function perMonthUsd(priceUsd: number | null, interval: "month" | "year"): number | null {
  if (priceUsd === null) return null;
  return interval === "year" ? Math.round((priceUsd / 12) * 100) / 100 : priceUsd;
}

/** Card D3c: where the owner replaces a provider's key (its own page, from its docs), or null where the docs name none. */
export function keysUrlOf(id: string): string | null {
  return resolve(id)?.keysUrl ?? null;
}

/** Card D3c: an account page's address by its id, or null. */
export function pageUrlOf(pageId: string): string | null {
  return allPages().find((p) => p.id === pageId)?.url ?? null;
}

/**
 * Card P1b: the page a plan tile's own figure or verdict is read from, where one page states a verdict rather than a meter: the page that reads
 * `split` (Nous's billing page, whose plan credit gates hermes). A rule over the table: no provider is named. Null where no page does.
 */
export function planVerdictPageOf(id: string): PageSpec | null {
  return (BY_ID.get(id)?.pages ?? []).find((p) => p.reads.includes("split")) ?? null;
}

/**
 * Card P1 and P1b: the provider's own page that best explains a plan's tile, for the owner to open himself in a new tab, in order: the page its
 * shown verdict is read from (`planVerdictPageOf`), else the plan page that reads `usage`, else the provider's `plan` page; null where the table names none
 * (Claude: no claude.ai page is in the table, see the note on anthropic's pages).
 */
export function planTilePageOf(id: string): string | null {
  const plans = (BY_ID.get(id)?.pages ?? []).filter((p) => p.kind === "plan");
  return (planVerdictPageOf(id) ?? plans.find((p) => p.reads.includes("usage")) ?? plans[0])?.url ?? null;
}

/** Card P1 (tiles): the page that best explains a provider's key tile: the console page that reads `balance`, else the provider's key page (`keysUrl`), else none. */
export function keyTilePageOf(id: string): string | null {
  const found = resolve(id);
  return (found?.pages ?? []).find((p) => p.kind === "console" && p.reads.includes("balance"))?.url ?? found?.tileUrl ?? found?.keysUrl ?? null;
}
