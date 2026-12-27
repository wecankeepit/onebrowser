/**
 * The visitor check's own rules, each shown failing on its own. The real
 * fixtures only ever tripped the address rule first, which proves nothing about
 * the other three.
 */
import { describe, expect, it } from "vitest";
import { expectNoVisitor } from "./people-fixtures.ts";

const fails = Object.assign((html: string) => expect(() => expectNoVisitor(html)).toThrow(), {
  withSite: (html: string, site: string) => expect(() => expectNoVisitor(html, site)).toThrow(),
});
const passes = Object.assign((html: string) => expect(() => expectNoVisitor(html)).not.toThrow(), {
  withSite: (html: string, site: string) => expect(() => expectNoVisitor(html, site)).not.toThrow(),
});

describe("the visitor check", () => {
  it("refuses an ad blob that still holds fields", () => {
    fails('<script>window._ezaq = Object.assign({"page_count":3}, {});</script>');
  });

  it("refuses a visitor IPv4 address in a site's own script", () => {
    fails("<script>var Global={appUrl:'https://example.test',ip:'198.18.4.7'};</script>");
  });

  it("refuses a visitor-named field that holds a value", () => {
    fails('<script>var v={"postal_code":"12345"};</script>');
    fails('<script>var v={"universal_user_id":"a1b2c3d4"};</script>');
  });

  it("refuses an address outside the documentation range", () => {
    fails("<p>2600:1700:abcd:1234::1</p>");
  });

  it("refuses an inline script that still has a body", () => {
    fails("<script>var harmless = 1;</script>");
  });

  it("refuses a client hint, a screen size or an ad id by name, wherever it sits", () => {
    fails('<a href="https://example.test/p?uapv=26.1&x=1">x</a>');
    fails('<img src="/p?u_w=2560">');
    fails('<a href="/send?to=https%3A%2F%2Fx.test%2Fs%3Fauid%3Dabc">x</a>');
  });

  it("refuses a query or a token-shaped path on a resource from another site", () => {
    const pixel = '<img src="https://sync.example.net/us?id=AU1D-0100-SENTINEL" style="display:none">';
    fails.withSite(pixel, "example.com");
    passes.withSite('<img src="https://www.example.com/img/a.jpg?w=300">', "example.com");
    passes.withSite('<iframe src="https://www.google.com/recaptcha/api2/aframe" width="0"></iframe>', "example.com");
    fails.withSite('<img src="https://d.example.net/r/dd/id/L2NzaWQvMS9jaWQv/url/https%3A%2F%2Fx">', "example.com");
    fails.withSite('<link rel="preload" href="https://config.example.net/configs/0a1b2c3d4e5f6a7b8c9d">', "example.com");
    passes.withSite('<a href="https://en.wikipedia.org/wiki/Fair_Credit_Reporting_Act">FCRA</a>', "example.com");
  });

  it("accepts what the scrub leaves behind", () => {
    passes(
      '<script src="https://cdn.example.net/a.js"></script><script></script>' +
        '<img src="/send?uid=REDACTED&amp;u_w=REDACTED"><p>192.0.2.1 and 2001:db8::1</p>',
    );
  });
});
