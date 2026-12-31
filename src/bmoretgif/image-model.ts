/**
 * What an image model answers with, for the card's image pipeline: an edit of a picture, or a drawing from words. No model is wired to it: the one
 * that was (Gemini's, by key) went with the paid calls on 31 December 2026, and no plan's program draws yet. Collation then crops only, and lays a
 * card with no picture out on black.
 */
import { ModelError, type ModelUsage } from "../front-page/model.ts";
import { isPolicyReason } from "../model/refusal.ts";

/**
 * An answer with no picture (plan 8413cf9), with the model's reason: `declined` when the reason is its policy (a
 * safety, prohibited-content or recitation finish, or a block), which the same call would meet again.
 */
export class PictureRefused extends ModelError {
  readonly reason: string;
  readonly declined: boolean;
  readonly model: string;
  constructor(message: string, reason: string, model: string) {
    super(message);
    this.reason = reason;
    this.declined = isPolicyReason(reason);
    this.model = model;
  }
}

export interface ImageAnswer {
  mimeType: string;
  base64: string;
  usage: Pick<ModelUsage, "promptTokens" | "outputTokens">;
}
