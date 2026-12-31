import { describe, expect, it } from "vitest";
import { PictureRefused } from "../src/bmoretgif/image-model.ts";

describe("a picture an image model refused", () => {
  it("is declined when the reason is the model's policy, and not when it may be chance (plan 8413cf9)", () => {
    const refused = (reason: string) => new PictureRefused(`the image model answered with no picture (${reason})`, reason, "m");
    expect(refused("IMAGE_SAFETY")).toMatchObject({ declined: true, model: "m", network: false });
    expect(refused("IMAGE_RECITATION").declined).toBe(true);
    expect(refused("STOP").declined).toBe(false);
  });
});
