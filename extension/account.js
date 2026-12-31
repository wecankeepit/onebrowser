// onebrowser: the figures on the owner's AI account pages (src/payments/page-code.ts), read with no AI model.
//
// It answers only this extension's own worker, in the tab the worker opened, and it never clicks, scrolls, types or changes a setting. An account page may
// show a key, so its text goes to the daemon on this computer only behind the key scan: the same code the daemon had Claude run (KEYSCAN in
// src/payments/pages.ts; a test holds the two together), run here in the same breath as the text is taken. A page with a key-shaped word gives a count and is
// emptied; its text is not handed on. The daemon scans again, keeps only the figures, and stores and logs none of the text.
(() => {
  const keyscan = () =>
    // prettier-ignore
    (()=>{const P=["AIza","xai-","fw_","BSA","sk-"],C=/^[A-Za-z0-9_\-+\/=.]+$/,Q=(v,m)=>{const u=m?v.replace(/[-_.]+$/,""):v,p=u.split(m?/[-_.\/]/:/[-_.]/),l=v.replace(/[^a-z]/gi,"");return(m?u.split("/").length==2:p.length>1)&&p.every(x=>/^([A-Za-z]{2,}|\d{1,8})$/.test(x)||m&&/^[A-Za-z]\d{1,3}$/.test(x))&&l.replace(/[^aeiou]/gi,"").length/l.length>=.3},E=v=>{let b=0;for(const x of new Set(v)){const q=(v.split(x).length-1)/v.length;b-=q*Math.log2(q)}return b},L=w=>{if(!C.test(w))return 0;const p=P.find(x=>w.startsWith(x));if(p){const r=w.slice(p.length);if(r.length>=8&&(r.length>=20||/\d/.test(r)||/[a-z]/.test(r)&&/[A-Z]/.test(r)||!Q(r)))return 1}if(w.length<16||/^([a-z][a-z0-9_-]*\.)+[a-z]{2,}([\/:?#]\S*)?$/.test(w)||Q(w)||Q(w,1))return 0;return[/[a-z]/,/[A-Z]/,/\d/,/[^A-Za-z0-9]/].filter(r=>r.test(w)).length>=3||/\d/.test(w)&&/[A-Za-z]/.test(w)||E(w)>=(w.length>=20&&/^[A-Za-z]+$/.test(w)?3.2:3.5)?1:0};let n=0;const t=(document.body||{}).innerText||"";if(/\[secret\]/i.test(t))n++;for(const m of t.matchAll(/[^\s"'\x60()\[\]{}<>,;|]+/g)){const w=m[0].replace(/[.:!?*]+$/,"");if(/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(w)){if(/[?#]\S{8}/.test(w))n++}else if(L(w))n++;else for(const q of w.split(/[=:]/))if(q!==w&&L(q))n++}n&&document.body.replaceChildren();return'{"keyscan":'+n+"}"})();
  const MOST = 200_000;
  let heard = 0;

  const shown = (el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden";
  const any = (selector, good = () => true) => [...document.querySelectorAll(selector)].some((el) => shown(el) && good(el));
  const labelOf = (el) => (el.getAttribute("aria-label") || el.innerText || "").trim();

  /** A check that stands in the way: one that fills the page or stands on an all but empty one. A badge or a small widget beside the page's own words is none. */
  const checked = (text, asks) =>
    [...document.querySelectorAll("iframe")].some((el) => {
      if (!shown(el) || el.closest(".grecaptcha-badge") || !/captcha|challenge|turnstile/i.test(`${el.src} ${el.title}`)) return false;
      const { width, height } = el.getBoundingClientRect();
      return (width >= 280 && height >= 280) || (!asks && text.trim().length < 400);
    });

  const orders = {
    /** Whether the page stands still, and what stands in the way; no word of it. */
    look() {
      const text = document.body?.innerText ?? "";
      let sum = 2166136261;
      for (let i = 0; i < text.length; i++) sum = Math.imul(sum ^ text.charCodeAt(i), 16777619) >>> 0;
      const ask = any('input[type="password"]') || any('a,button,[role="button"]', (el) => /^((sign|log)[ -]?in|continue with (google|email|github))\b/i.test(labelOf(el)));
      return {
        len: text.trim().length,
        sum,
        hidden: document.hidden,
        busy: any('[role="progressbar"],[aria-busy="true"]') || /\bloading\b/i.test(text),
        ask,
        chk: checked(text, ask) || /\b(?:verify you are human|verifying you are human|just a moment)\b/i.test(text.slice(0, 2_000)),
      };
    },
    text() {
      const { keyscan: keys } = JSON.parse(keyscan());
      if (keys !== 0) return { keys };
      const text = document.body?.innerText ?? "";
      return text.length > MOST ? { keys, long: true } : { keys, text };
    },
  };

  chrome.runtime.onMessage.addListener((order, sender, answer) => {
    if (sender.id !== chrome.runtime.id || sender.tab || order?.do !== "account" || !Object.hasOwn(orders, order.what)) return;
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
