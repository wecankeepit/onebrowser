/**
 * Takes one part of a visit. The shared file (wikiware/visits.js) checks its shape, blanks addresses and keys, and writes it. Before that,
 * here, every word that is not one of our own labels is dropped once more (labels.js): the page reads words only from what is marked ours,
 * and a forgotten mark, a translator or an add-on in the visitor's browser still leaves nothing of theirs.
 */
const { allows, names } = require("./labels.js");

const MOST_BYTES = 100_000; // our page's parts are a few thousand
const MOST_PARTS = 3000; // a day, over every copy of the server there ever is: kept in the database, so a restart doesn't start it again
// The same as in wikiware/visits.js, which drops a robot's visit too, but only after it would have been counted here (a test holds the two together).
const ROBOT = /bot\b|crawl|spider|slurp|headless|preview|lighthouse|monitor|facebookexternalhit|curl|python|wget/i;

/**
 * Whether what the shared file turns into text to check it (the id, a sketch's colours, names and references, a click's name) is a plain
 * string or number as sent. An object with its own `toString` or `valueOf` throws there, and a list would pass a check by its words.
 */
function plain(part) {
  if (typeof part?.id !== "string") return false;
  const text = (value) => value === undefined || value === null || typeof value === "string" || typeof value === "number";
  const list = (value) => (Array.isArray(value) ? value : []);
  return (
    list(part.steps).every((step) => !Array.isArray(step) || (text(step[5]) && text(step[6]))) &&
    list(part.sketches).every((sketch) => !sketch || (text(sketch.back) && list(sketch.rows).every((row) => !Array.isArray(row) || [6, 7, 8, 14].every((i) => text(row[i])))))
  );
}

/** The day this copy last found full: it asks the database nothing more that day. */
let full = "";

/** Counts one part into the day's sums, or says the day is full. */
async function counted(db, now) {
  const today = new Date(now).toISOString().slice(0, 10);
  if (full === today) return false;
  const store = db();
  const at = store.collection("wikiwareDays").doc(today);
  const room = await store.runTransaction(async (t) => {
    const parts = (await t.get(at)).data()?.parts ?? 0;
    if (parts >= MOST_PARTS) return false;
    t.set(at, { parts: parts + 1 }, { merge: true });
    return true;
  });
  if (!room) full = today;
  return room;
}

/** The part with nothing in it but shapes and our own words. */
function ours(part) {
  for (const sketch of part.sketches)
    for (const row of sketch.rows) {
      row[6] = names(row[6]);
      row[13] = allows(row[13]);
      row[11] = row[13].length; // not even how long a dropped word was
      row[14] = "";
    }
  for (const step of part.steps)
    if (step[1] === "click") {
      step[5] = names(step[5]);
      step.length = 6; // whatever the shared file keeps after the name isn't ours: today, where the clicked link leads
    }
  if (part.view) part.view.from = ""; // where they came from is a word we didn't write
  return part;
}

async function take(request, response, { visits, db, values, now = Date.now() }) {
  const done = (status) => response.status(status).end();
  if (request.method !== "POST") return done(405);
  // As JSON only: another site's page can't send that without asking first, and is never told yes.
  if (!/^application\/json\b/i.test(request.headers["content-type"] ?? "")) return done(415);
  if (!(request.rawBody?.length <= MOST_BYTES)) return done(413);
  if (request.headers["sec-gpc"] === "1" || request.headers["dnt"] === "1") return done(204);
  // Everything from the first look at what was sent: a throw that escapes ends the process.
  try {
    const sent = request.body?.visit;
    const part = plain(sent) ? visits.clean(sent) : null;
    const agent = String(request.headers["user-agent"] ?? "");
    // A robot's visit is dropped before it is counted: a robot would otherwise use up the day's parts.
    if (part && agent && !ROBOT.test(agent) && (await counted(db, now))) await visits.add(ours(part), { agent, db, values, now });
  } catch (error) {
    console.error("a visit was not kept:", error.code ?? error.name);
    return done(500);
  }
  return done(204);
}

module.exports = { take, ours, MOST_BYTES, MOST_PARTS, ROBOT };
