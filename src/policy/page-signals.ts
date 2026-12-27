/**
 * The one script the navigation watch runs on a page, plan section 9.
 *
 * Detection on a consumer's navigation needs four things the URL cannot give:
 * the title, whether a password field is present, whether a CAPTCHA iframe
 * a person can see is on the page, and whether Cloudflare's challenge markup is there. This
 * asks the page for exactly those rather than fetching the HTML, because the
 * watch runs on every top-level navigation on every profile and pulling a
 * document each time would be a real cost on every page load.
 */

import { CF_MARKER, NAVIGATION, OWN_LINKS_FOR_A_PAGE, RECAPTCHA_BADGE_SRC } from "../challenge/classify.ts";

/**
 * **The classifier's rules, applied to the page's own markup.**
 *
 * The HTML path (engine fetches, keep-alives) asks `signalsFromSnapshot` about a
 * page's markup. This expression used to ask its own questions, and they
 * disagreed. It counted `window._cf_chl_opt` as a Cloudflare marker, a global
 * that nothing in the document mentions: on 29 September 2026 fastpeoplesearch's
 * and voterrecords' homepages, ordinary pages with titles, forms and hundreds of
 * links, came back `cf_challenge` on this path and rang the owner's phone
 * twice, while the HTML path found no marker at all. Neither page mentions
 * `cf-chl` anywhere, even rendered; both load Cloudflare's
 * `/cdn-cgi/challenge-platform/scripts/precursor/main.js`, which, by inference
 * and not measurement, defines the global. And it never computed M22's
 * whole-page signal at all, so the guard "a check on a page is not a check
 * instead of one" could not apply here.
 *
 * So the marker and the whole-page test are now the classifier's own regexes,
 * run over `document.documentElement.outerHTML` in the page. Only booleans come
 * back; the document itself never leaves the page. `content_replaced` needs no
 * page: the watch has both URLs and asks `contentWasReplaced` itself.
 */
const MARKUP_RULES = `
  let markup = '';
  try { markup = document.documentElement ? document.documentElement.outerHTML : ''; } catch {}
  const cf = new RegExp(${JSON.stringify(CF_MARKER.source)}, 'i').test(markup);
  const wholePage = new RegExp(${JSON.stringify(NAVIGATION.source)}, 'i').test(markup)
    && (markup.match(/<a\\b[^>]*\\bhref\\s*=/gi) || []).length >= ${OWN_LINKS_FOR_A_PAGE};
`;

/** Evaluated in the page with `returnByValue`, so it must be one expression. */
export const PAGE_SIGNALS_EXPRESSION = `(() => {${MARKUP_RULES}
  const q = (s) => { try { return !!document.querySelector(s); } catch { return false; } };
  /**
   * Can a person see this frame? A check has to be shown to be in the way, so a
   * hidden or zero-sized frame is not a wall — familytreenow's ad stack injects
   * a 0×0 display:none reCAPTCHA aframe into some loads, and the Verge's
   * invisible reCAPTCHA is the same shape. Chrome is asked about the layout,
   * which also catches a frame hidden by an ancestor; an engine without
   * checkVisibility (jsdom) has no layout either, so only what the tag and its
   * own style declare is read there. Anything that throws counts as shown,
   * which errs toward calling it a check, the way the rule always did.
   */
  const shown = (f) => {
    try {
      if (f.hasAttribute('hidden') || f.getAttribute('width') === '0' || f.getAttribute('height') === '0') return false;
      const cs = getComputedStyle(f);
      if (cs.display === 'none' || cs.visibility === 'hidden') return false;
      if (typeof f.checkVisibility === 'function') {
        if (!f.checkVisibility({ visibilityProperty: true })) return false;
        const r = f.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) return false;
      }
      return true;
    } catch { return true; }
  };
  // reCAPTCHA's invisible badge asks nothing (30 October 2026): the classifier's own pattern, read off the src as written.
  const badge = new RegExp(${JSON.stringify(RECAPTCHA_BADGE_SRC.source)}, 'i');
  const asks = (f) => !badge.test(f.getAttribute('src') || '');
  const frame = (s) => { try { return [...document.querySelectorAll(s)].some((f) => asks(f) && shown(f)); } catch { return false; } };
  const captcha = frame('iframe[src*="google.com/recaptcha"]')
    || frame('iframe[src*="hcaptcha.com"]')
    || frame('iframe[src*="challenges.cloudflare.com"]');
  let text = '';
  try {
    const body = document.body;
    // innerText is what a person would read; textContent is the fallback for
    // engines that do not implement it, and for a phrase check it is as good.
    text = (body && (body.innerText || body.textContent) || '').slice(0, 4000);
  } catch {}
  return {
    title: document.title || '',
    has_password_field: q('input[type="password" i]'),
    has_captcha_frame: captcha,
    has_cf_marker: cf,
    is_whole_page: wholePage,
    mentions_unusual_traffic: /unusual traffic/i.test(text),
  };
})()`;

export interface EvaluatedSignals {
  title: string;
  has_password_field: boolean;
  has_captcha_frame: boolean;
  has_cf_marker: boolean;
  /** M22's signal, from the same rule the HTML path uses. Absent reads as false: the old behaviour. */
  is_whole_page: boolean;
  mentions_unusual_traffic: boolean;
}

const EMPTY: EvaluatedSignals = {
  title: "",
  has_password_field: false,
  has_captcha_frame: false,
  has_cf_marker: false,
  is_whole_page: false,
  mentions_unusual_traffic: false,
};

/**
 * A page that refuses to be asked — a navigation that raced the evaluate, a
 * cross-origin surprise — reports nothing rather than a wrong something.
 */
export function readEvaluatedSignals(result: unknown): EvaluatedSignals {
  const value = (result as { result?: { value?: Partial<EvaluatedSignals> } } | undefined)?.result
    ?.value;
  if (!value || typeof value !== "object") return { ...EMPTY };
  return {
    title: typeof value.title === "string" ? value.title : "",
    has_password_field: value.has_password_field === true,
    has_captcha_frame: value.has_captcha_frame === true,
    has_cf_marker: value.has_cf_marker === true,
    is_whole_page: value.is_whole_page === true,
    mentions_unusual_traffic: value.mentions_unusual_traffic === true,
  };
}
