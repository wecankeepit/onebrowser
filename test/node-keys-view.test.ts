/** Card NK1: the page's sentences, for each state a pairing and a name can be in. */
import { describe, expect, it } from "vitest";
import { peerWords, pressWords, removalWords, rowWords, splitRows, type KeyRow, type PeerRow } from "../src/ui/keys-view.js";

const row = (change: Partial<KeyRow> = {}): KeyRow => ({ name: "MADEUP", kind: "value", known: true, here: true, there: "lacks", ticked: true, last: null, ...change });
const peer = (change: Partial<PeerRow> = {}): PeerRow => ({ node: "linuxbox", state: "confirmed", confirmedThere: true, names: [], ...change });
const last = (state: NonNullable<KeyRow["last"]>["state"], at = new Date().toISOString()): KeyRow["last"] => ({ at, state, why: state === "refused" ? "it has one" : null });

describe("the keys page's words", () => {
  it("shows the code until both machines have confirmed, and warns of another key", () => {
    expect(peerWords("mini", peer({ state: "unconfirmed" })).showCode).toBe(true);
    expect(peerWords("mini", peer({ confirmedThere: false }))).toMatchObject({ kind: "warn", showCode: true });
    expect(peerWords("mini", peer())).toEqual({ state: "Confirmed on both machines.", kind: "ok", showCode: false });
    expect(peerWords("mini", peer({ state: "changed" }))).toMatchObject({ kind: "bad", showCode: true });
    expect(peerWords("mini", peer({ state: "no_key" })).showCode).toBe(false);
  });

  it("says why nothing can be pressed, with the way to Tailscale only where that is what helps", () => {
    const view = (no: string | null, ready = true) => ({ ready, why: null, you: { mayPress: no === null, why: no && `because of ${no}`, no } });
    expect(pressWords(view(null))).toEqual({ why: "", tailscale: false });
    for (const no of ["window", "system"]) expect(pressWords(view(no))).toEqual({ why: `because of ${no}`, tailscale: true });
    for (const no of ["elsewhere", "silent", "account"]) expect(pressWords(view(no))).toEqual({ why: `because of ${no}`, tailscale: false });
    expect(pressWords(view("window", false))).toEqual({ why: "this machine is not ready yet", tailscale: false });
  });

  it("says what became of a name", () => {
    expect(rowWords("linuxbox", row({ last: last("received") }))).toEqual({ text: "received by linuxbox", kind: "ok" });
    expect(rowWords("linuxbox", row({ last: last("refused") })).text).toBe("not taken: it has one");
    expect(rowWords("linuxbox", row({ known: false })).text).toContain("not known here");
    expect(rowWords("linuxbox", row(), "missing_here").kind).toBe("bad");
    expect(rowWords("linuxbox", row({ name: "ARCHIVE_X" })).text).toContain("its own");
    expect(rowWords("linuxbox", row({ here: false })).text).toBe("missing here as well");
  });

  it("puts what is missing and what was just sent first, and names the keys to change when sharing stops", () => {
    const rows = [row({ name: "A" }), row({ name: "B", there: "has" }), row({ name: "C", there: "has", last: last("received") }), row({ name: "D", there: "has", last: last("received", "2026-01-01T00:00:00Z") })];
    expect(splitRows(rows).first.map((r) => r.name)).toEqual(["A", "C"]);
    expect(removalWords(peer({ names: rows }))).toContain("at their providers: C, D.");
    expect(removalWords(peer())).not.toContain("providers");
  });
});
