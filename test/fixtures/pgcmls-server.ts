/**
 * A local stand-in for the four pages the pgcmls-nytimes recipe walks through:
 * the library catalog login, the news page, the New York Times redeem page, and
 * the confirmation. One host plays both sites, which is why the recipe checks
 * paths and query parameters rather than hostnames.
 *
 * The field labels and button text follow the operator's screenshots, because
 * the selectors are the part of a recipe most likely to be wrong.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export const GOOD_CARD = "21234567890123";
export const GOOD_PASSWORD = "example-horse-battery";
export const GIFT_CODE = "NYT-1A2B3C4D";
export const EXPIRY_TEXT = "September 8, 2026";
export const GOOD_NYT_EMAIL = "reader@example.com";
export const GOOD_NYT_PASSWORD = "not-the-library-one";

/**
 * What the tests that mean to be refused send. Named here so the watcher below
 * can tell a deliberate wrong password from the one we are hunting.
 */
export const WRONG_PASSWORD_ON_PURPOSE = "not-the-password";
export const WRONG_NYT_PASSWORD_ON_PURPOSE = "wrong";

/** What the fixture should do this run. */
export interface FixtureMode {
  /** The news page asks for a login of its own. */
  newsSuiteWall?: boolean;
  /** nytimes.com asks for its own account before redeeming. */
  nytLoginWall?: boolean;
  /** A captcha stands in front of the redeem page. */
  redeemCaptcha?: boolean;
  /** The confirmation page does not say when the access expires. */
  noExpiry?: boolean;
  /** REDEEM does its work in the page and takes a moment about it. */
  redeemInPage?: boolean;
  /** REDEEM is a control that does nothing at all when pressed. */
  redeemDead?: boolean;
  /** The New York Times asks for its own account when REDEEM is pressed. */
  redeemWantsNytLogin?: boolean;
  /**
   * REDEEM navigates to a page that renders in the browser: the document
   * arrives as a footer-only shell and fills itself in a moment later. What the
   * fourth live run met.
   */
  redeemToShell?: boolean;
  /** That page turns out to be a New York Times login once it has rendered. */
  shellIsLogin?: boolean;
  /**
   * The redeem page says the access is already on. Signing in to the New York
   * Times can finish the redemption by itself, so a later run arrives to find
   * the work done.
   */
  alreadyActive?: boolean;
  /** ...and does not say when it runs out. */
  alreadyActiveNoExpiry?: boolean;
  /** The code is spent, in the site's least encouraging words. */
  codeAlreadyRedeemed?: boolean;
  /** The catalog's card field silently keeps only the first few characters. */
  truncatingCardField?: boolean;
  /**
   * Redeeming is handed along: the redeem page sends you to an activate page,
   * which sends you to the sign-in. Each hop is a URL change, and only the last
   * one is the answer.
   */
  redeemBouncesToLogin?: boolean;
  /** The New York Times asks for an email, then a password once you continue. */
  nytLoginTwoStep?: boolean;
  /** ...and the account signs in through Google, so no password is ever offered. */
  nytLoginGoogleOnly?: boolean;
  /** The news page has no New York Times card at all. */
  noNytLink?: boolean;
  /** The New York Times card opens in a new tab, as library pages often do. */
  nytLinkNewTab?: boolean;
  /**
   * The card points at another origin, which is the live shape: a tab opened
   * from a cross-origin target="_blank" link gets no opener, so it never
   * reaches the opening page as a popup.
   */
  nytLinkOtherOrigin?: boolean;
}

/**
 * Shout, at the moment of receipt, when a form arrives carrying something other
 * than what the test typed.
 *
 * There is a failure in this suite older than anything else in it: a correct
 * card and password arrive at the catalog and are rejected, and once, on
 * 6 September 2026, the password arrived at 22 characters where 21 was typed.
 * It has not been reproduced since — not in 450 runs of the login path alone,
 * nor in 20 runs of the whole file — so the next occurrence may be nobody's
 * test in particular, at a time nobody is watching for it.
 *
 * This prints regardless of which assertion catches it, or whether any does.
 * These values are constants in this repository rather than secrets, so they
 * can be printed in full: that is the point, because the length alone was not
 * enough to name the character.
 */
function reportIfUnexpected(
  which: string,
  got: Record<string, string>,
  expected: Record<string, string>,
  rawBody: string,
  /** Values some test sends wrongly on purpose, which are not the quarry. */
  deliberate: readonly string[] = [],
): void {
  const wrong = Object.keys(expected).filter(
    (key) => got[key] !== expected[key] && !deliberate.includes(got[key] ?? ""),
  );
  if (wrong.length === 0) return;

  const lines = [`\n!!! the ${which} form received something it was not given:`];
  for (const key of wrong) {
    const mine = got[key] ?? "";
    lines.push(
      `  ${key}: got ${JSON.stringify(mine)} (${mine.length} chars) ` +
        `expected ${JSON.stringify(expected[key])} (${expected[key]!.length})`,
      `    code points: ${[...mine].map((c) => c.codePointAt(0)).join(" ")}`,
    );
  }
  lines.push(`  raw body: ${JSON.stringify(rawBody)}`);
  // console.error so it survives whatever the test does with the result.
  console.error(lines.join("\n"));
}

function html(title: string, body: string): string {
  return `<!doctype html><html><head><title>${title}</title></head><body>${body}</body></html>`;
}

const LOGIN_PAGE = (error?: string, truncate = false) =>
  html(
    "Log In - Library Catalog",
    `${error ? `<p class="error">${error}</p>` : ""}
     <form method="post" action="/polaris/logon.aspx">
       <label for="textboxBarcodeUsername">Library card number</label>
       <input type="text" id="textboxBarcodeUsername" name="barcode"${truncate ? ' maxlength="4"' : ""} />
       <label for="password">Password</label>
       <input type="password" id="password" name="password" />
       <input type="submit" value="Log In" />
     </form>
     <p>Five failed attempts will lock your account for five minutes.</p>`,
  );

/**
 * The New York Times sign-in as the operator's screenshots show it: an email
 * and a Continue, with the password swapped in afterwards without a navigation.
 * A Google-only account never gets one.
 */
const NYT_LOGIN_PAGE = (
  options: { withPassword?: boolean; googleOnly?: boolean; error?: string } = {},
) =>
  html(
    "Log in",
    `${options.error ? `<p class="error">${options.error}</p>` : ""}
     <form method="post" action="/nyt-login">
       <!-- The decoy the live sign-in carries, ahead of the real field. -->
       <input readonly tabindex="-1" type="password" aria-hidden="true" name="hiddenPassword" />
       <label for="email">Email Address</label>
       <input type="email" id="email" name="email" />
       <div id="pw">${
         options.withPassword
           ? '<input type="password" name="password" /><button type="submit">Log in</button>'
           : ""
       }</div>
       <button type="button" id="continue">Continue</button>
     </form>
     ${
       options.googleOnly
         ? "<p>Continue with Google</p>"
         : `<script>document.getElementById("continue").addEventListener("click", () => {
              setTimeout(() => {
                document.getElementById("pw").innerHTML =
                  '<input type="password" name="password" /><button type="submit">Log in</button>';
              }, 200);
            });</script>`
     }`,
  );

const CAPTCHA_PAGE = html(
  "Verify you are human",
  `<iframe src="https://www.google.com/recaptcha/api2/anchor?k=abc"></iframe>`,
);

/**
 * The fixture keeps one session flag, which is what makes "already signed in"
 * a state the recipe can actually meet.
 */
export interface Fixture {
  server: Server;
  origin: string;
  mode: FixtureMode;
  /** Requests seen, so a test can prove a page was or was not asked for. */
  hits: string[];
  /** The Host each request arrived on, so a cross-origin test is really one. */
  hosts: string[];
  /** Login attempts, so a test can prove the recipe only made one. */
  loginAttempts: Array<{ card: string; password: string }>;
  /** The same, for the New York Times sign-in. */
  nytLoginAttempts: Array<{ email: string; password: string }>;
  signedIn: boolean;
  /**
   * Milliseconds to wait before answering. A real site takes a moment, and a
   * recipe that reads the URL without waiting for the navigation the click
   * started only looks correct against a server that answers instantly.
   */
  latencyMs: number;
  reset(): void;
  close(): Promise<void>;
}

export async function startPgcmlsFixture(): Promise<Fixture> {
  const state = {
    mode: {} as FixtureMode,
    hits: [] as string[],
    hosts: [] as string[],
    loginAttempts: [] as Array<{ card: string; password: string }>,
    nytLoginAttempts: [] as Array<{ email: string; password: string }>,
    signedIn: false,
    nytSignedIn: false,
    latencyMs: 0,
  };

  let port = 0;
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://fixture");
    state.hits.push(url.pathname + url.search);
    state.hosts.push(request.headers.host ?? "");
    const send = (body: string, status = 200) => {
      const write = () => response.writeHead(status, { "content-type": "text/html" }).end(body);
      if (state.latencyMs > 0) setTimeout(write, state.latencyMs);
      else write();
    };

    /* --- the library catalog --- */
    if (url.pathname === "/polaris/logon.aspx") {
      if (request.method !== "POST") {
        return send(
          state.signedIn
            ? html("My Account", "<h1>My Account</h1>")
            : LOGIN_PAGE(undefined, state.mode.truncatingCardField),
        );
      }
      let body = "";
      request.on("data", (chunk) => (body += chunk));
      request.on("end", () => {
        const form = new URLSearchParams(body);
        const card = form.get("barcode") ?? "";
        const password = form.get("password") ?? "";
        state.loginAttempts.push({ card, password });
        reportIfUnexpected(
          "catalog",
          { card, password },
          { card: GOOD_CARD, password: GOOD_PASSWORD },
          body,
          [WRONG_PASSWORD_ON_PURPOSE],
        );

        if (card === GOOD_CARD && password === GOOD_PASSWORD) {
          state.signedIn = true;
          return send(html("My Account", "<h1>My Account</h1>"));
        }
        // The catalog re-renders the same form with an error, which is the
        // shape the recipe has to recognise without trying again.
        return send(LOGIN_PAGE("Your library card number or password is invalid."));
      });
      return;
    }

    /* --- the library's news page --- */
    if (url.pathname === "/news-suite") {
      if (state.mode.newsSuiteWall) {
        return send(
          html(
            "Sign in",
            `<form><input type="text" name="user"><input type="password" name="pw"></form>`,
          ),
        );
      }
      const target = state.mode.nytLinkNewTab ? ' target="_blank"' : "";
      const origin = state.mode.nytLinkOtherOrigin ? `http://nyt.localhost:${port}` : "";
      const nyt = state.mode.noNytLink
        ? ""
        : `<div class="card"><h2>New York Times</h2>
             <a href="${origin}/subscription/redeem?campaignid=lib&gift_code=${GIFT_CODE}"${target}>New York Times</a>
           </div>`;
      return send(
        html(
          "News Suite",
          `<h1>News Suite</h1>
           <div class="card"><h2>Washington Post</h2><a href="/wapo">Washington Post</a></div>
           ${nyt}
           <div class="card"><h2>Wall Street Journal</h2><a href="/wsj">Wall Street Journal</a></div>`,
        ),
      );
    }

    /* --- the New York Times sign-in --- */
    if (url.pathname === "/nyt-login") {
      if (request.method !== "POST") {
        return send(NYT_LOGIN_PAGE({ googleOnly: state.mode.nytLoginGoogleOnly }));
      }
      let body = "";
      request.on("data", (chunk) => (body += chunk));
      request.on("end", () => {
        const form = new URLSearchParams(body);
        const attempt = {
          email: form.get("email") ?? "",
          password: form.get("password") ?? "",
        };
        state.nytLoginAttempts.push(attempt);
        reportIfUnexpected(
          "new york times",
          attempt,
          { email: GOOD_NYT_EMAIL, password: GOOD_NYT_PASSWORD },
          body,
          [WRONG_NYT_PASSWORD_ON_PURPOSE],
        );
        if (form.get("password") === GOOD_NYT_PASSWORD) {
          state.nytSignedIn = true;
          return response
            .writeHead(302, { location: "/activate-access/purchase-confirmation" })
            .end();
        }
        // Rejected: the form comes back with the password field already shown.
        return send(NYT_LOGIN_PAGE({ withPassword: true, error: "The password you entered is incorrect." }));
      });
      return;
    }

    /* --- the New York Times redeem page --- */
    if (url.pathname === "/subscription/redeem") {
      if (!state.nytSignedIn && state.mode.redeemBouncesToLogin) {
        return send(
          html(
            "Redeem your access",
            `<h1>GET STARTED</h1>
             <form method="get" action="/activate-access/handing-along">
               <button type="submit">Redeem</button>
             </form>`,
          ),
        );
      }

      if (!state.nytSignedIn && (state.mode.nytLoginTwoStep || state.mode.nytLoginGoogleOnly)) {
        // The live shape: the redeem page looks ordinary, and pressing Redeem
        // is what leads to the New York Times asking who you are.
        return send(
          html(
            "Redeem your access",
            `<h1>GET STARTED</h1>
             <form method="get" action="/nyt-login">
               <button type="submit">Redeem</button>
             </form>`,
          ),
        );
      }
      if (state.mode.redeemCaptcha) return send(CAPTCHA_PAGE);
      if (state.mode.nytLoginWall) {
        return send(
          html(
            "Log in",
            `<form><input type="email" name="email"><input type="password" name="password"></form>`,
          ),
        );
      }
      const code = url.searchParams.get("gift_code") ?? "";

      // The live page is a "GET STARTED" panel whose button does its work in
      // the page rather than submitting a form, which is why these shapes exist.
      if (state.mode.codeAlreadyRedeemed) {
        return send(
          html(
            "Activate access",
            `<h1>Code already redeemed</h1>
             <p>This code has already been redeemed. For any questions, please contact
             Customer Care.</p>
             <p>Troubleshooting Guide Session details</p>`,
          ),
        );
      }

      if (state.mode.alreadyActive || state.mode.alreadyActiveNoExpiry) {
        const when = state.mode.alreadyActiveNoExpiry
          ? ""
          : ` Your access will expire on ${EXPIRY_TEXT}.`;
        return send(
          html(
            "Redeem your access",
            `<h1>You already have access</h1>
             <p>You already have access to The New York Times through your library.${when}</p>`,
          ),
        );
      }

      if (state.mode.redeemToShell) {
        return send(
          html(
            "Redeem your access",
            `<h1>GET STARTED</h1>
             <form method="get" action="/activate-access/access-code">
               <button type="submit">Redeem</button>
             </form>`,
          ),
        );
      }

      if (state.mode.redeemDead || state.mode.redeemInPage || state.mode.redeemWantsNytLogin) {
        const script = state.mode.redeemDead
          ? ""
          : state.mode.redeemWantsNytLogin
            ? `<script>document.querySelector("button").addEventListener("click", () => {
                 setTimeout(() => {
                   document.body.innerHTML =
                     '<form><input type="email" name="email"><input type="password" name="password"></form>';
                 }, 250);
               });</script>`
            : `<script>document.querySelector("button").addEventListener("click", () => {
                 setTimeout(() => { location.href = "/activate-access/purchase-confirmation"; }, 600);
               });</script>`;
        return send(
          html(
            "Redeem your access",
            `<h1>GET STARTED</h1>
             <p>Redeem your code to access all news from The Times.</p>
             <input type="text" name="gift_code" value="${code}" readonly />
             <button type="button">Redeem your code</button>
             ${script}`,
          ),
        );
      }

      return send(
        html(
          "Redeem your access",
          `<h1>Redeem</h1>
           <input type="text" name="gift_code" value="${code}" readonly />
           <form method="post" action="/activate-access/purchase-confirmation">
             <button type="submit">REDEEM</button>
           </form>`,
        ),
      );
    }

    /* --- the confirmation --- */
    /* --- a hop on the way to somewhere else --- */
    if (url.pathname === "/activate-access/handing-along") {
      // Nothing here says anything: it is a page whose only job is to send you
      // on. Asking the classifier here and stopping is the mistake run 8 made.
      return send(
        html(
          "Activating",
          `<p>One moment.</p>
           <script>setTimeout(() => { location.href = "/nyt-login"; }, 500);</script>`,
        ),
      );
    }

    /* --- the page that renders in the browser --- */
    if (url.pathname === "/activate-access/access-code") {
      const FOOTER =
        "Troubleshooting Guide Session details Site Information Navigation " +
        "(c) 2026 The New York Times Company NYTCo Contact Us Accessibility " +
        "Work with us Advertise T Brand Studio Your Ad Choices Privacy Policy " +
        "Terms of Service Terms of Sale Site Map Help Subscriptions";
      const rendered = state.mode.shellIsLogin
        ? `'<form><input type="email" name="email"><input type="password" name="password"></form>'`
        : `'<h1>Thanks</h1><p>You have successfully activated your access.` +
          ` Your access will expire on ${EXPIRY_TEXT}.</p>'`;
      return send(
        html(
          "Activate access",
          `<footer>${FOOTER}</footer>
           <div id="main"></div>
           <script>setTimeout(() => {
             document.getElementById("main").innerHTML = ${rendered};
           }, 700);</script>`,
        ),
      );
    }

    if (url.pathname === "/activate-access/purchase-confirmation") {
      const expiry = state.mode.noExpiry ? "" : ` Your access will expire on ${EXPIRY_TEXT}.`;
      return send(
        html(
          "Purchase confirmation",
          `<h1>Thanks</h1><p>You have successfully activated your access.${expiry}</p>`,
        ),
      );
    }

    return send(html("Not found", "<p>not found</p>"), 404);
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;

  const fixture: Fixture = {
    server,
    // A *.localhost name so Chrome resolves it to loopback and the resolver
    // treats it as a registrable domain of its own.
    origin: `http://library.localhost:${port}`,
    get mode() {
      return state.mode;
    },
    get hits() {
      return state.hits;
    },
    get hosts() {
      return state.hosts;
    },
    get loginAttempts() {
      return state.loginAttempts;
    },
    get nytLoginAttempts() {
      return state.nytLoginAttempts;
    },
    get signedIn() {
      return state.signedIn;
    },
    set signedIn(value: boolean) {
      state.signedIn = value;
    },
    get latencyMs() {
      return state.latencyMs;
    },
    set latencyMs(value: number) {
      state.latencyMs = value;
    },
    reset() {
      state.mode = {};
      state.hits.length = 0;
      state.hosts.length = 0;
      state.loginAttempts.length = 0;
      state.nytLoginAttempts.length = 0;
      state.signedIn = false;
      state.nytSignedIn = false;
      state.latencyMs = 0;
    },
    close() {
      return new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
  return fixture;
}
