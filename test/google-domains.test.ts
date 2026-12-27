import { describe, expect, it } from "vitest";
import { isGoogleDomain } from "../src/policy/google-domains.ts";

describe("isGoogleDomain", () => {
  it("matches google.com and its country domains", () => {
    for (const d of ["google.com", "google.co.uk", "google.de", "GOOGLE.COM"]) {
      expect(isGoogleDomain(d), d).toBe(true);
    }
  });

  it("matches other Google properties", () => {
    for (const d of ["youtube.com", "youtu.be", "googleapis.com", "gstatic.com"]) {
      expect(isGoogleDomain(d), d).toBe(true);
    }
  });

  it("does not match unrelated domains that merely contain the word", () => {
    for (const d of ["notgoogle.com", "googleblog.example.com", "nytimes.com", "ft.com"]) {
      expect(isGoogleDomain(d), d).toBe(false);
    }
  });

  it("ignores leading and trailing dots", () => {
    expect(isGoogleDomain(".google.com.")).toBe(true);
  });
});
