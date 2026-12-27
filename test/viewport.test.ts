/**
 * The viewport handoff, M25.
 *
 * M24 made the live view scrollable and left the real problem standing: the
 * mini's Chrome laid every page out at 1280 CSS pixels and the tablet shrank
 * the picture, so an article arrived too small to read and scrolling did not
 * help. The page had never been composed for the device looking at it.
 *
 * **This is size, not disguise.** A window has a size and sites respond to it
 * legitimately. Overriding the user agent to claim to be an Android tablet is a
 * different thing and is permanently out; `mobile` and touch emulation sit
 * between the two, change what a site *detects* rather than how it lays out,
 * and are deliberately not set here.
 */
import { describe, expect, it } from "vitest";
import {
  MAX_PIXEL_RATIO,
  MAX_TOUCH_POINTS,
  VIEWPORT_BOUNDS,
  readPointer,
  readViewport,
} from "../src/api/live-view.ts";

describe("the metrics a viewer claims", () => {
  it("takes an ordinary tablet", () => {
    expect(readViewport({ width: 800, height: 1180, dpr: 2 })).toEqual({
      width: 800,
      height: 1180,
      dpr: 2,
    });
  });

  it("rounds a fractional size, because CSS pixels come out fractional", () => {
    expect(readViewport({ width: 799.6, height: 1179.2, dpr: 1 })).toMatchObject({
      width: 800,
      height: 1179,
    });
  });

  /**
   * These numbers go straight into a CDP call on the owner's own browser. A
   * zero collapses the layout and a six-figure width asks Chrome to compose and
   * JPEG-encode a wall of pixels on every repaint. Not hostile-input paranoia —
   * the socket is behind a ticket — but a rotating tablet sends this often and
   * one bad frame of numbers should cost nothing.
   */
  it("refuses anything that is not a device's", () => {
    expect(readViewport({ width: 0, height: 800 })).toBeNull();
    expect(readViewport({ width: -800, height: 800 })).toBeNull();
    expect(readViewport({ width: 100_000, height: 800 })).toBeNull();
    expect(readViewport({ width: Number.NaN, height: 800 })).toBeNull();
    expect(readViewport({ width: Number.POSITIVE_INFINITY, height: 800 })).toBeNull();
    expect(readViewport({ width: "800", height: 800 })).toBeNull();
    expect(readViewport({ height: 800 })).toBeNull();
    expect(readViewport({})).toBeNull();
  });

  it("takes the edges of the band and nothing past them", () => {
    expect(readViewport({ width: VIEWPORT_BOUNDS.min, height: VIEWPORT_BOUNDS.min })).not.toBeNull();
    expect(readViewport({ width: VIEWPORT_BOUNDS.max, height: VIEWPORT_BOUNDS.max })).not.toBeNull();
    expect(readViewport({ width: VIEWPORT_BOUNDS.min - 1, height: 800 })).toBeNull();
    expect(readViewport({ width: VIEWPORT_BOUNDS.max + 1, height: 800 })).toBeNull();
  });

  /**
   * A missing ratio is 1 rather than a refusal: plenty of screens are 1x, and
   * a viewer that does not mention it is not making a mistake.
   */
  it("treats a missing or useless ratio as 1", () => {
    expect(readViewport({ width: 800, height: 1180 })!.dpr).toBe(1);
    expect(readViewport({ width: 800, height: 1180, dpr: 0 })!.dpr).toBe(1);
    expect(readViewport({ width: 800, height: 1180, dpr: 0.5 })!.dpr).toBe(1);
    expect(readViewport({ width: 800, height: 1180, dpr: "2" })!.dpr).toBe(1);
  });

  /**
   * And capped. A 3x phone would otherwise ask for nine times the pixels of a
   * 1x one for the same page, over a tailnet, to reach a sharpness nobody can
   * resolve at reading distance.
   */
  it("caps the pixel ratio", () => {
    expect(readViewport({ width: 800, height: 1180, dpr: 3 })!.dpr).toBe(MAX_PIXEL_RATIO);
    expect(readViewport({ width: 800, height: 1180, dpr: 4 })!.dpr).toBe(MAX_PIXEL_RATIO);
    expect(MAX_PIXEL_RATIO).toBe(2);
  });
});

/**
 * What is pointing at the screen, M25, mirrored rather than configured.
 *
 * Touch emulation changes four things and all four are facts about the input
 * device — five touch points, `ontouchstart`, `(pointer: coarse)`,
 * `(hover: none)` — measured against a real Chrome on 16 September. The user
 * agent and `navigator.userAgentData.mobile` are untouched by it, which is what
 * keeps it on the right side of the line: the browser really is being driven by
 * a finger on glass, and saying so is the most accurate statement available
 * about the pointer in use.
 *
 * So there is no flag. The client reports what it is and the mini matches it,
 * which means the daemon never asserts an input device it was not told about.
 */
describe("the pointer a viewer reports", () => {
  it("mirrors a tablet", () => {
    expect(readPointer({ touchPoints: 5, coarsePointer: true })).toEqual({
      touchPoints: 5,
      coarse: true,
    });
  });

  /**
   * The case the lever is chosen for, and it is a real device: a touch laptop
   * driven by its trackpad reports five touch points and a **fine** pointer.
   * Emulating touch for it would turn on `(hover: none)` and take away hover
   * menus it can perfectly well use — the daemon asserting something untrue
   * about how it is being used. So `coarsePointer` is the lever, not the count.
   */
  it("does not emulate touch for a touch laptop driven by its trackpad", () => {
    expect(readPointer({ touchPoints: 5, coarsePointer: false })).toEqual({
      touchPoints: 5,
      coarse: false,
    });
  });

  /**
   * A client that did not say leaves Chrome's own input alone. `null` and
   * `false` are different answers — "nobody knows" against "this pointer is not
   * coarse" — and a client with no `matchMedia` sends `null`, which must not be
   * read as a statement.
   */
  it("says nothing when the viewer said nothing", () => {
    expect(readPointer({})).toBeNull();
    expect(readPointer({ touchPoints: 5 })).toBeNull();
    expect(readPointer({ touchPoints: 5, coarsePointer: null })).toBeNull();
    expect(readPointer({ coarsePointer: "true" })).toBeNull();
  });

  /** Ten fingers is the answer to "how many can a person put on the glass". */
  it("caps the touch points", () => {
    expect(readPointer({ touchPoints: 99, coarsePointer: true })!.touchPoints).toBe(
      MAX_TOUCH_POINTS,
    );
    expect(readPointer({ touchPoints: -3, coarsePointer: false })!.touchPoints).toBe(0);
  });

  /** A coarse pointer with no count is a half-answer; one finger is the least it can be. */
  it("gives a coarse pointer at least one finger", () => {
    expect(readPointer({ coarsePointer: true })!.touchPoints).toBe(1);
    expect(readPointer({ touchPoints: 0, coarsePointer: true })!.touchPoints).toBe(1);
  });
});
