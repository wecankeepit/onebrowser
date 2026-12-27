/** The places' hands in the daemon: its settings, its browsers, its visits and its hand-off. */
import { existsSync } from "node:fs";
import { finishHandoffFor, startHandoffFor } from "../api/actions.ts";
import { findChrome } from "../chrome/binary.ts";
import { resolveHeadless } from "../chrome/display.ts";
import type { ConfigStore } from "../config/store.ts";
import { runKeepalive } from "../keepalive/index.ts";
import { profileDataDir } from "../paths.ts";
import { measuredPressure } from "../programs/pressure.ts";
import type { Registry } from "../registry/index.ts";
import { misreadIn } from "./saw.ts";
import { Places, type PlacesDeps } from "./service.ts";
import { NO_WALL, readWall } from "./wall.ts";

export function daemonPlaces(store: ConfigStore, registry: Registry, over: Partial<PlacesDeps> = {}): Places {
  const latest = (profile: string, type: string) => registry.store.queryEvents({ profile, type, limit: 1 })[0] ?? null;
  // The look after Done, while nothing has answered it: not the person's word since, and no card raised after it (that is a later sign-out).
  const saw = (id: string): string | null => {
    const look = latest(id, "place.look");
    if (!look || !misreadIn(look.msg)) return null;
    const given = latest(id, "place.by_word");
    if (given && given.at >= look.at) return null;
    const open = registry.store.openChallenges(id);
    return open.length > 0 && open.every((card) => card.kind === "login" && card.detected_at <= look.at) ? look.msg : null;
  };
  return new Places({
    store,
    chrome: () => {
      const configured = store.current.config.chrome_binary ?? undefined;
      try {
        findChrome(configured);
        return true;
      } catch {
        return configured ? `Chrome didn't start at ${configured}.` : false;
      }
    },
    screen: () => process.platform !== "linux" || !resolveHeadless(store.current.config.chrome_headless).headless,
    running: (id) => registry.supervisor(id)?.state === "running" && Boolean(registry.supervisor(id)?.browser),
    used: (id) => existsSync(profileDataDir(id)),
    dataDir: (id) => profileDataDir(id),
    visit: async (id) => {
      const profile = registry.profile(id);
      if (profile?.class !== "subs") return null;
      let wall = NO_WALL;
      const look = async (page: Parameters<typeof readWall>[0]): Promise<void> => {
        wall = await readWall(page, profile.signin_url ?? "");
      };
      return runKeepalive(registry, profile, { look }).then(({ result, url }) => ({ result, url, ...wall }), () => null);
    },
    openWindow: (id) =>
      startHandoffFor(registry, id).then(
        (done) => {
          const body = done.body as { error?: string; message?: string };
          return done.status === 200 || (body.error === "chrome_didnt_start" && body.message ? body.message : false);
        },
        () => false,
      ),
    windowOpen: (id) => Boolean(registry.handoff(id)),
    waiting: (id) => {
      const open = registry.store.openChallenges(id);
      if (open.length === 0) return null;
      return open.every((challenge) => challenge.kind === "login") ? "login" : "check";
    },
    // A sign-in somebody said was done, or a visit that found one.
    proven: (id) => registry.store.firstSignIn(id).worked_at !== null,
    lastVisit: (id) => registry.store.keepalive(id).last_result,
    saw,
    byWord: (id) => latest(id, "place.by_word")?.at ?? null,
    // The latest sign-in card was closed by hand, and since it was raised no look has said ok and the person has not given their word.
    handClosed: (id) => {
      const card = registry.store.latestLoginChallenge(id);
      if (card?.resolution !== "human") return false;
      const word = latest(id, "place.by_word");
      if (word && word.at >= card.detected_at) return false;
      const { last_at, last_result } = registry.store.keepalive(id);
      if (last_result !== "ok" || !last_at || last_at < card.detected_at) return true;
      // The look after Done may have said ok and still seen a password box: that is no evidence either.
      const look = latest(id, "place.look");
      return Boolean(look && misreadIn(look.msg) && look.at >= last_at);
    },
    done: (id) => finishHandoffFor(registry, id, { probe: (profile) => runKeepalive(registry, profile) }),
    settleByWord: (id) => {
      registry.record({ level: "info", profile: id, type: "place.by_word", msg: "you said you are signed in, after the look couldn't tell" });
      // Their word, so their sign-in: a card closed below by hand would not count by itself.
      registry.store.noteFirstSignIn(id, "worked");
      for (const open of registry.store.openChallenges(id)) if (open.kind === "login") registry.resolveChallengeAs(open.id, "human", "by your word");
    },
    settle: (id) => {
      for (const open of registry.store.openChallenges(id)) registry.resolveChallengeAs(open.id, "abandoned", "the place was taken away");
    },
    pressure: () => measuredPressure().then(({ level }) => level),
    record: (event) => registry.record(event),
    ...over,
  });
}
