/**
 * The program-only start (card N2; contract proposals/multi-node.md §9, §10): `role: programs` in config.
 *
 * `main.ts` hands over here, right after the config is loaded, when the role is set; with the role absent this file is never imported.
 * It builds only what a node that runs the labs' programs and answers bloomwinnow's program requests needs: the store, config, token, the
 * registry as the event recorder (no profile, no browser), the program service, the bridge's program side with N1's leases and sweeper, and
 * the API with its deny-by-default route list (src/api/program-only.ts). No Chrome, browse runner, seat runner, bmoreTGIF, front page,
 * consumer, video route, keep-alive, recipe, split DNS or awareness panel; no payments but the plan windows (`payments.program_limits`), and
 * so no Keychain; no hermes (config refuses it: its plan-credit verdict is read from a page this node cannot open).
 *
 * The program wiring below is `main.ts`'s own, written again: the options of each call are the same keys, and
 * test/program-only-n2.test.ts fails if the two files' key sets differ, so a dependency added in one is added in the other.
 */
// Card DN1: before every other import: it wraps the name lookup, and a module loaded earlier that opens a connection or keeps `lookup` for itself would go without it.
import { cloudLookup } from "./net/cloud-lookup-first.ts";
import "./net/http1-first.ts";
import { leftOut } from "./config/left-out.ts";
import { ContractClone } from "./contract/clone.ts";
import { ASK_ORDER } from "./ask/order.ts";
import { DefaultPick } from "./programs/default-pick.ts";
import { versionOfEvent } from "./programs/current.ts";
import { startUpdateRounds } from "./programs/update-runtime.ts";
import { startRealStaleLine } from "./programs/stale-runtime.ts";
import { startSignInEnd } from "./programs/sign-in-end.ts";
import { homedir } from "node:os";
import { guardMarksEvent } from "./spawn-guard.ts";
import { join } from "node:path";
import type { Logger } from "pino";
import { loadOrCreateToken } from "./api/auth.ts";
import { buildApp, closeServer, listenOn } from "./api/server.ts";
import { configRejection } from "./config/errors.ts";
import type { ConfigStore } from "./config/store.ts";
import { dependencyEvent, type DependencyState } from "./dependencies.ts";
import { resolveBind } from "./net/bind.ts";
import { PlanAllowances } from "./payments/allowance.ts";
import { buildChildEnv } from "./programs/env.ts";
import { boxWay } from "./programs/codex-box.ts";
import { CodexToolCheck, readCodexTools } from "./programs/codex-tools.ts";
import { readCodexLimits } from "./payments/codex-limits.ts";
import { ProgramLimits, rateLimitFeed, recordProgramReport } from "./payments/program-limits.ts";
import { setRateLimitSink } from "./browse/stream.ts";
import { storeBackupDir, BRIDGE_AUTH_FILE, DATA_DIR, DATABASE_FILE, STOOD_STILL_FILE, TOKEN_FILE } from "./paths.ts";
import { stoodStill } from "./standstill.ts";
import { existsSync } from "node:fs";
import { PROGRAM_MEDIA_MAX_BYTES } from "./programs/folder.ts";
import { Placement, SurfaceLoad } from "./programs/placement.ts";
import { otherComputers, Others } from "./programs/others.ts";
import { ProgramRequests } from "./programs/requests.ts";
import { execClaudeEfforts, execVersion, ProgramService } from "./programs/service.ts";
import { peerLists } from "./programs/peer-lists.ts";
import { scanClaudeNames } from "./programs/claude-names.ts";
import { BATTERY_ID } from "./programs/battery/items.ts";
import type { Measured } from "./programs/battery/run.ts";
import type { ProgramRequest, Surface as ProgramSurface } from "./programs/types.ts";
import { surfaceWindows } from "./programs/windows.ts";
import { Registry } from "./registry/index.ts";
import { assertEnvFileSafe, ENV_FILE } from "./secrets/index.ts";
import { Bridge } from "./seats/bridge/index.ts";
import { peerNodes } from "./holds/peers.ts";
import { quietField, QuietPeers } from "./quiet/shared.ts";
import { HoldsStore } from "./holds/store.ts";
import { PeerNodes } from "./holds/peer-nodes.ts";
import { SharedGroups } from "./programs/groups.ts";
import { Leases, NodeLostSweep } from "./seats/bridge/lease.ts";
import { shutdownInOrder } from "./shutdown.ts";
import { Store } from "./store/index.ts";

export interface ProgramsStart {
  logger: Logger;
  /** Loaded already by `main.ts`, with `role: programs`. */
  configStore: ConfigStore;
  version: string;
  build: string;
  startedAt: Date;
  dependencies: DependencyState;
}

export async function runPrograms(start: ProgramsStart): Promise<void> {
  const { logger, configStore, version, build, startedAt, dependencies } = start;
  const snapshot = configStore.current;
  logger.info({ file: snapshot.file, node: snapshot.config.node }, "config loaded (role: programs; no browser, no profile)");

  const bind = resolveBind(snapshot.config.daemon.bind, snapshot.file);
  const { token, created } = await loadOrCreateToken(TOKEN_FILE);
  const envState = await assertEnvFileSafe(ENV_FILE, { say: (message) => logger.warn(message) });
  logger.info({ file: ENV_FILE, state: envState }, "secrets file checked");

  const store = new Store(DATABASE_FILE);
  // A new computer's first start says nothing of them: only a store that was here before those defaults is told (migration 095 is the first after them).
  const unsaid = store.madeBefore("095-quiet-shared") ? leftOut(snapshot.config, storeBackupDir(snapshot.config.backup_dir ?? undefined)) : [];
  if (unsaid.length) logger.warn({ left_out: unsaid }, "the settings leave these lines out, so their defaults apply");
  logger.info({ file: DATABASE_FILE, schema: store.version }, "store opened");
  const dependenciesChanged = dependencyEvent(dependencies);
  if (dependenciesChanged) store.appendEvent(dependenciesChanged);
  const before = stoodStill(STOOD_STILL_FILE);
  if (before) store.appendEvent(before);

  // The event recorder and the state it keeps; with no profile it launches and watches nothing.
  const registry = new Registry({ config: snapshot.config, store, version, build, startedAt, bindAddress: bind.address, port: snapshot.config.daemon.port });
  cloudLookup.recordTo((event) => registry.record(event));
  // Card SG: the spawn guard's test marks must not be in a live daemon (every program it starts would be refused): said once, by name only.
  const marksEvent = guardMarksEvent();
  if (marksEvent) registry.record({ level: "error", ...marksEvent });

  configStore.on("change", (next, delta) => {
    logger.info({ delta, file: next.file }, "config reloaded");
    registry.updateConfig(next.config);
    registry.record({ level: "info", type: "config.reloaded", msg: `reloaded ${next.file}` });
  });
  configStore.on("error", (error) => {
    logger.error({ problems: error.problems }, `config reload rejected, keeping the previous one\n${error.message}`);
    registry.record({ level: "error", type: "config.rejected", msg: configRejection(error.problems) });
  });
  configStore.watchFile();

  const planAllowances = new PlanAllowances(store);
  // Card P2: as in src/main.ts, the other node's own heartbeat and this node's own sent at once; set where the bridge exists.
  let peerHeartbeat: (node: string) => Promise<Record<string, unknown> | null> = async () => {
    throw new Error("the bridge is not up yet");
  };
  let beatForShares: () => void = () => undefined;
  // Card DF1: opencode's default is the top of bloomwinnow's value ranking, from the file `seats.openrouter_table` names, where this machine lists it; else the config's `default_model`.
  const defaultPick = new DefaultPick({
    table: () => configStore.current.config.seats?.openrouter_table ?? null,
    listed: (surface) => (configStore.current.config.programs?.surfaces[surface as ProgramSurface]?.models ?? []).map((m) => m.id),
    configured: (surface) => configStore.current.config.programs?.surfaces[surface as ProgramSurface]?.default_model,
    busy: (surface) => programs.running(surface as ProgramSurface) > 0,
    record: (event) => registry.record(event),
    newestEvent: (type, like) => store.newestEvent(type, { since: "1970-01-01T00:00:00.000Z", ...(like ? { like } : {}) }),
  });
  configStore.on("change", () => defaultPick.refresh());
  const codexTools: CodexToolCheck = new CodexToolCheck({
    binary: () => {
      if (!programs.surfaces().includes("codex")) return null;
      const binary = programs.binary("codex");
      return existsSync(binary) ? binary : null;
    },
    model: () => defaultPick.pick("codex"),
    version: (binary) => execVersion(binary, { env: buildChildEnv(process.env).env, cwd: DATA_DIR, timeoutMs: 5_000 }),
    read: ({ binary, model }) => readCodexTools({ binary, model, env: process.env, root: join(DATA_DIR, "program-work"), box: boxWay() }),
    file: join(DATA_DIR, "codex-tools.json"),
    record: (event) => registry.record(event),
  });
  const programs: ProgramService = new ProgramService({
    underWay: (label) => registry.underWay(label),
    config: () => configStore.current.config.programs,
    defaultModel: (surface) => defaultPick.pick(surface),
    self: () => configStore.current.config.node,
    // Card ML1, as in main.ts: the programs' versions, the names a claude binary holds, and the other machines' lists (peerLine and peerReader are declared further down and read lazily).
    version: execVersion,
    claudeNames: scanClaudeNames,
    claudeEfforts: execClaudeEfforts,
    // Codex's switches change with its versions, as in main.ts. No question and no page to sort is answered in this role, so only how it takes them is read.
    switches: async (surface, held) => (surface === "codex" ? codexTools.switches(held !== null) : null),
    // Card PU3: the folders of checked versions and their `current` link, and the last version the events say a program had (so a change during a stop is told as a change).
    programsDir: join(DATA_DIR, "programs"),
    lastVersionSaid: (surface) => {
      const said = store.newestEvent("program.version", { since: "1970-01-01T00:00:00.000Z", like: `${surface} %` });
      return said ? versionOfEvent(said.msg) : null;
    },
    peerCatalogs: async (surface) => peerLists({ nodes: () => peerLine.list(), catalog: (node, site) => peerReader.catalog(node, site) }, surface),
    peerHeartbeat: (node) => peerHeartbeat(node),
    onSharesChange: () => beatForShares(),
    limits: (surface, windows, at) => {
      const n = recordProgramReport(store, planAllowances, surface, { windows }, at);
      if (n > 0) registry.record({ level: "info", type: "payments.program_limits", msg: `${surface}: ${windows.length} window${windows.length === 1 ? "" : "s"} read from the program, kept for ${n} plan${n === 1 ? "" : "s"}` });
    },
    store,
    windows: (surface, now) => surfaceWindows({ store, allowances: planAllowances }, surface, now),
    // Hermes is refused by the config in this role, so there is no verdict to give and none is read.
    planCredit: () => null,
    // Card NC1: no verdict, so no reason a reading is old.
    creditWhy: () => null,
    // Card HC1: nothing to wait for here either.
    refreshCredit: () => Promise.resolve(false),
    measured: () => new Map(store.batteryComplete("hermes", BATTERY_ID).map((r) => [r.model, { figures: r.figures as Measured, input: r.input, output: r.output, ratesReadAt: r.ratesReadAt }])),
    notMeasured: () => new Map(store.batterySkips("hermes", BATTERY_ID).map((k) => [k.model, { at: k.at, input: k.input, output: k.output, ratesReadAt: k.ratesReadAt }])),
    lastTurnAt: (surface) => {
      const row = store.programTurns(50).find((t) => t.surface === surface);
      const at = row ? Date.parse(row.finishedAt ?? row.startedAt) : Number.NaN;
      return Number.isFinite(at) ? at : null;
    },
    root: join(DATA_DIR, "program-work"),
    env: () => process.env,
    home: homedir(),
    record: (event) => registry.record(event),
    // Cards PS1 and QT1, as in main.ts: a login look made while this machine's line was down is no look; a model gone from the rosters stands on the page.
    lineDown: (from, to) => registry.ownLine.downBetween(from, to),
    noteRows: (scope, words) => registry.noteSeatRows(scope, words),
    fetchFile: (requestId, claim) => bridge.download(requestId, claim, PROGRAM_MEDIA_MAX_BYTES),
    fetchFileTo: async (requestId, claim, dest) => bridge.downloadTo(requestId, claim, dest, PROGRAM_MEDIA_MAX_BYTES),
  });
  // Card PU3: the programs this machine keeps current by itself, only the ones `programs.update_rounds` names (read live; empty means none), each on its own hour; state is the events table.
  startUpdateRounds({
    surfaces: () => (configStore.current.config.programs?.enabled ? configStore.current.config.programs.update_rounds : []),
    configBinary: (surface) => configStore.current.config.programs?.surfaces[surface]?.binary,
    programs,
    
    // Card PU4: a hermes round's own hold on restart-safety (below) does not count against the round itself.
    restartSafe: (ignoring) => {
      const safety = registry.restartSafety(undefined, undefined, { turns: false });
      return safety.safe || (ignoring !== undefined && safety.busy.length > 0 && safety.busy.every((line) => line.startsWith(`${ignoring} (`)));
    },
    hold: (label) => {
      const id = registry.activity.begin(label, "programs");
      return () => registry.activity.end(id);
    },
    // Card PU5 (small form): OpenCode has no round; where its surface is on, the app's own file is checked once when its version changes.
    watchOpenCode: () => programs.surfaces().includes("opencode"),
    programsDir: join(DATA_DIR, "programs"),
    version: execVersion,
    env: () => process.env,
    workDir: join(DATA_DIR, "program-work", "version-look"),
    record: (event) => registry.record(event),
    newestEvent: (type, like) => store.newestEvent(type, { since: "1970-01-01T00:00:00.000Z", ...(like ? { like } : {}) }),
    sendNotice: (title, body) => registry.notifier.send({ title, body, url: configStore.current.config.daemon.dashboard_url }),
    startedAt: startedAt.getTime(),
  });
  // A program's sign-in that ends soon is said beforehand (src/programs/sign-in-end.ts).
  startSignInEnd({
    node: () => configStore.current.config.node,
    used: () => programs.surfaces().includes("claude-code") || configStore.current.config.browse !== undefined,
    look: () => programs.claudeSignInLook(),
    store: {
      newestEvent: (type) => store.newestEvent(type, { since: "1970-01-01T00:00:00.000Z" }),
      noticesTold: () => store.noticesTold(),
      noteNoticeTold: (subject, at) => store.noteNoticeTold(subject, at),
    },
    record: (event) => registry.record(event),
    note: (row) => registry.noteSignInEnd(row),
    quiet: () => registry.quietBeforeNotice(),
    send: (notice) => registry.notify(null, notice),
    url: () => registry.dashboardUrl,
  });
  // Card PU7: the daily line about retired levels, Node, Chrome and the tools outside the repository, said only when it changes.
  startRealStaleLine({
    newestEvent: (type) => store.newestEvent(type, { since: "1970-01-01T00:00:00.000Z" }),
    record: (event) => registry.record(event),
    levelStates: () => programs.levelStates(),
    chromeVersion: () => registry.runningChromeVersion(),
    marks: { read: () => store.noticesTold(), note: (subject, at) => store.noteNoticeTold(subject, new Date(at)), forget: (subject) => store.forgetNoticeTold(subject) },
    cwd: join(DATA_DIR, "program-work", "version-look"),
    env: () => process.env,
  });
  setRateLimitSink(rateLimitFeed({ store, allowances: planAllowances, record: (event) => registry.record(event) }));
  programs.start();
  defaultPick.refresh();
  defaultPick.start();
  // Card CK1: as in src/main.ts.
  const contractClone = new ContractClone({ config: () => configStore.current.config.seats?.contract_clone ?? null, record: (event) => registry.record(event), onChange: () => defaultPick.refresh(), newestEvent: (type) => store.newestEvent(type, { since: "1970-01-01T00:00:00.000Z" }) });
  contractClone.start();

  // The plan windows from Codex's own app-server, behind `payments.program_limits`: the one payments piece that needs no key and no browser.
  const programLimits = new ProgramLimits({
    store,
    allowances: planAllowances,
    on: () => configStore.current.config.payments?.program_limits === true,
    record: (event) => registry.record(event),
    readers: () => [{ surface: "codex", ready: () => programs.surfaces().includes("codex") && existsSync(programs.binary("codex")), read: () => programs.lookAtSignIn("codex").then(() => readCodexLimits({ binary: programs.binary("codex"), env: process.env })) }],
  });
  const programLimitsTimer = setInterval(() => void programLimits.tick().catch(() => undefined), 60_000);
  programLimitsTimer.unref?.();

  const leases = new Leases({ node: snapshot.config.node, record: (event) => registry.record(event), groupsShared: () => configStore.current.config.holds.groups_shared });
  const sharedGroups = new SharedGroups({ session: () => bridge.session(), node: snapshot.config.node });
  // Made further down, once there are turns to give it; the heartbeat says what it takes (src/programs/others.ts).
  let programRequests: ProgramRequests | null = null;
  const bridge: Bridge = new Bridge({
    // Card LC6, as in main.ts: a Firestore call that reached nobody says our own line was down; `lineDown` above asks for it.
    callFailed: (error) => registry.ownLine.failed(error),
    node: snapshot.config.node,
    programOnly: true,
    config: () => configStore.current.config.seats?.bridge ?? null,
    programs: { heartbeat: () => programs.heartbeat(), catalogs: () => programs.catalogs(), waiting: () => programs.waitingShares() },
    // The programs' total alone: this node has no web seat and no download route to state a limit for.
    concurrency: () => (programs.surfaces().length ? { programTotal: programs.totalLimit() } : {}),
    // Card QM1: nothing waits for quiet here, but a press made or read here is passed on.
    heartbeatExtra: () => ({ ...programs.shareFields(), ...programRequests?.heartbeat(), ...quietField(store.quietPress(), configStore.current.config.node) }),
    heartbeatPushed: (written) => programs.heartbeatWritten(written),
    file: BRIDGE_AUTH_FILE,
    record: (event) => registry.record(event),
    noteLost: (detail) => registry.noteBridgeLost(detail),
    version,
    build,
    taking: () => configStore.current.config.seats?.bridge?.take_requests ?? false,
  });
  const peerReader = new HoldsStore(() => bridge.session(), (node, document, at) => registry.quietPeers?.saw(node, document, at));
  const peerLine = new PeerNodes({ peers: () => peerNodes(configStore.current.config.holds.peers).filter((peer) => peer !== configStore.current.config.node), heartbeat: (peer) => peerReader.heartbeat(peer) });
  registry.quietPeers = new QuietPeers({
    peers: () => peerNodes(configStore.current.config.holds.peers).filter((peer) => peer !== configStore.current.config.node),
    heartbeat: (peer) => peerReader.heartbeat(peer),
    known: () => store.quietPress(),
    take: (press) => registry.takeQuiet(press),
    beat: () => void bridge.beatNow().catch(() => undefined),
    record: (event) => registry.record(event),
  });
  peerHeartbeat = (node) => peerReader.heartbeat(node);
  beatForShares = () => void bridge.beatNow().catch(() => undefined);
  void bridge.start();
  registry.quietPeers.start();

  const programLoad = new SurfaceLoad();
  const programTurn = (request: ProgramRequest) => programLoad.track(request.surface, () => programs.turn(request));
  const placement = new Placement({
    on: (site) => (programs.surfaces() as string[]).includes(site),
    state: (site) => programs.heartbeat()[site] ?? null,
    catalog: (site) => programs.catalog(site as ProgramSurface),
    busy: (site) => programLoad.busy(site, programs.catalog(site as ProgramSurface)?.parallel ?? 2, programs.capacity().total),
    defaultModel: (site) => defaultPick.pick(site),
    turn: programTurn,
    store,
    groups: () => (configStore.current.config.holds.groups_shared ? sharedGroups : null),
    record: (event) => registry.record(event),
  });
  const others = new Others({
    nodes: () => otherComputers(configStore.current.config),
    heartbeat: (node) => peerReader.heartbeat(node),
  });
  programRequests = new ProgramRequests({
    underWay: (label) => registry.underWay(label),
    restartWaits: () => registry.restartWaits(),
    maySkipPermissions: () => configStore.current.config.programs?.cloud_may_skip_permissions === true,
    answersOnly: () => configStore.current.config.programs?.cloud_may_use_tools !== true,
    lentTools: ASK_ORDER.flatMap((row) => row.tools),
    session: () => bridge.session(),
    // This role has no question box, so nothing here holds a program to answers alone (`AskService.fromCloud`): it takes requests only where its tools are lent.
    taking: () => configStore.current.config.programs?.cloud_may_use_tools === true && (configStore.current.config.seats?.bridge?.take_requests ?? false),
    surfaces: () => programs.surfaces(),
    maxInFlight: () => programs.capacity().total * 2,
    answers: () => programs.answers(),
    atOnce: () => programs.capacity().total,
    takesLast: () => configStore.current.config.programs?.take_last === true,
    others: () => others.list(),
    turn: (request) => (request.candidates ? placement.place(request) : programTurn(request)),
    upload: (requestId, n, file) => bridge.upload(requestId, n, file),
    refresh: () => bridge.refreshToken(),
    record: (event) => registry.record(event),
    leases,
  });
  void codexTools.now().catch(() => undefined);
  programRequests.start();
  if (configStore.current.config.seats?.bridge?.take_requests && configStore.current.config.programs?.cloud_may_use_tools !== true)
    registry.record({ level: "warn", type: "bridge.takes_nothing", msg: "no request is taken: with role: programs a request gets the programs' own tools, and the settings don't say programs.cloud_may_use_tools: true" });
  new NodeLostSweep({ session: () => bridge.session(), taking: () => configStore.current.config.seats?.bridge?.take_requests ?? false, record: (event) => registry.record(event) }).start();

  const app = buildApp({
    role: "programs",
    bridge,
    logger,
    configStore,
    registry,
    token,
    version,
    build,
    dependencies,
    startedAt,
    bindAddress: bind.address,
    port: snapshot.config.daemon.port,
  });
  const servers = await listenOn(app, bind.hosts, snapshot.config.daemon.port);
  logger.info({ hosts: bind.hosts, port: snapshot.config.daemon.port, source: bind.source, node: snapshot.config.node }, "listening (role: programs)");
  if (created) logger.info({ file: TOKEN_FILE }, "generated a new API token");

  const shutdown = async (signal: string) => {
    logger.info({ signal }, "shutting down");
    const { httpForced } = await shutdownInOrder({
      async stopServices() {
        // Card lw-restart-turns, as in main.ts: who waits for a turn that this stop cuts is told before anything ends the turn.
        await leases.leave();
        clearInterval(programLimitsTimer);
        contractClone.stop();
        registry.quietPeers?.stop();
        await programs.close();
        configStore.stop();
      },
      stopChromes: async () => undefined,
      closeHttp: async () => {
        await Promise.all(servers.map(closeServer));
        await app.close();
      },
      heldNow: () => registry.activity.lines().map((line) => `${line.label} (${line.seconds}s)`),
      record: (event) => registry.record(event),
      closeStore: () => store.close(),
    });
    if (httpForced) logger.warn("the HTTP server did not close in time; exiting without it");
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}
