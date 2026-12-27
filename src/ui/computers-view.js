/** "My computers" in words (docs/another-computer.md). Pure, so a test can read it. */
const PROGRAMS = { "claude-code": "Claude Code", codex: "Codex", opencode: "OpenCode", hermes: "Hermes", antigravity: "Antigravity" };
const turns = (n) => (n === 0 ? "no turns" : n === 1 ? "1 turn" : `${n} turns`);

/** Whether there is anything to show: a list, or a share left from one. */
export const shows = (body) => body?.on === true;

/** One computer of the list. That it isn't there keeps nobody waiting. */
export function nameWords(name, body) {
  if (name === body.self) return `${name}: this one`;
  return !body.read || body.there.includes(name) ? name : `${name}: hasn't joined in yet. Until it has a place on your shared page and this same line in its settings, its turns are the others'.`;
}

/** What concerns every program, before them. */
export function stateWords(body) {
  if (!body.place) return ["This computer has no place on your shared page yet, so none of your AI programs runs here for onebrowser. Type a code from that page in below."];
  const said = [];
  if (body.list.length === 0) said.push("Its settings have no list any more. It goes on with the turns it had. If your other computers no longer use these accounts, press the button.");
  if (!body.fits) said.push("What your computers note on your shared page doesn't fit together: this one can't read or write it as it should. Bring them all, and the page, to the same version. Until then this computer takes no more turns than it has.");
  else if (!body.read) said.push("Your shared page hasn't answered yet. Until it does, this computer goes on with the turns it had.");
  if (body.removed > 0) said.push(`${body.removed === 1 ? "A computer" : `${body.removed} computers`} you removed may still be finishing a turn, so ${body.removed === 1 ? "its" : "their"} turns come back about two hours after you removed ${body.removed === 1 ? "it" : "them"}.`);
  return said;
}

/** One program: what runs here, and what a smaller part waits for. */
export function programWords(row) {
  const name = PROGRAMS[row.program] ?? row.program;
  if (row.why === "not_taken") return `${name}: not installed or not signed in here, so its turns are the others'.`;
  const now = `${name}: ${row.mine === 0 ? "no turns here now" : `${turns(row.mine)} at once here`}`;
  if (row.why === "unread") return `${now}.`;
  if (row.why === "by_hand") return `${now}. ${row.waitsFor ?? "Another computer"} divides this program by hand in its settings (parallel_peers): do the same here, or take it out there.`;
  const all = `${now}, of ${row.figure} in all`;
  if (row.mine >= row.part) {
    if (row.part === 0 && row.others > 0) return `${all}. There are fewer turns than computers; the ones earlier in the list have them.`;
    return `${all}${row.others > 0 ? `, shared with ${row.others === 1 ? "one other computer" : `${row.others} other computers`}` : ""}.`;
  }
  const waits = {
    telling: "It is taking its part now.",
    held: "The rest is still with another computer, which gives it back once the turns running there have ended.",
    listening: "It is new here, so it listens for about six minutes before it takes its part.",
    lost: `What the computers had noted was lost, so each says again what it has. It waits for ${row.waitsFor ?? "another computer"}; if that one is off, until it is on or you take its name out of the list.`,
  };
  return `${all}. ${waits[row.why] ?? ""}`.trim();
}
