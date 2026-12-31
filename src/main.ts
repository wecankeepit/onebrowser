/**
 * The daemon entry point.
 *
 * At M1 it loads and validates the config, resolves the bind address, makes
 * sure the API token exists, and serves the status contract and the dashboard.
 * Chrome is not launched here yet; that is M2.
 */
// Card DN1: before every other import.
import { cloudLookup } from "./net/cloud-lookup-first.ts";
import "./net/http1-first.ts";
import { ContractClone } from "./contract/clone.ts";
import { DefaultPick } from "./programs/default-pick.ts";
import { anonWorking } from "./schedule/working.ts";
import { bootPlan } from "./boot-plan.ts";
import { sweepFiles } from "./seats/files.ts";
import { maySleep } from "./chrome/sleep.ts";
import { existsSync, fstatSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { buildId, SOURCE_DIR } from "./build.ts";
import { dependencyEvent, dependencyState } from "./dependencies.ts";
import { startConsumers, type StartedConsumers } from "./consumers/googlong/index.ts";
import { ChildSupervisor } from "./home-archive/supervisor.ts";
import { makeHomeJobRoute, type HomeJobRoute } from "./home-archive/job.ts";
import { readMemory } from "./home-archive/memory.ts";
import { quietUntil as archiveQuietUntil } from "./home-archive/index.ts";
import { SpnClient } from "./ia-save/client.ts";
import { storeLedger } from "./ia-save/ledger.ts";
import { signedInDomainsOf } from "./ia-save/policy.ts";
import { makeIaSaveRoute, SaveBudget, type IaSaveRoute } from "./ia-save/route.ts";
import { IArchiveBudget, makeIaBorrowRoute, type IaBorrowRoute } from "./iarchive/index.ts";
import { readerFactory, refusalOf, identityHostOf, registryPageOpener, viewBusyFor } from "./iarchive/cdp-reader.ts";
import { storeLoanLedger } from "./iarchive/ledger.ts";
import { IaBorrowRunner } from "./iarchive/lifecycle.ts";
import { makeMetadataReader } from "./iarchive/metadata.ts";
import { ocrAvailable, ocrCommandPath } from "./ocr/index.ts";
import { makeOcrCanary } from "./ocr/canary.ts";
import { catalogSites, GOOGLONG_REQUEST_PREFIX, GOOGLONG_SEAT_CEILING } from "./consumers/googlong/seat.ts";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ConfigError } from "./config/errors.ts";
import { firstConfigText, lostConfig } from "./config/first.ts";
import { ProgramSorter, SORT_ROWS, sorterBy } from "./front-page/sorter.ts";
import { leftOut } from "./config/left-out.ts";
import { AskInChrome } from "./ask/in-chrome.ts";
import { answersCatalog, AskService } from "./ask/index.ts";
import { ASK_ORDER } from "./ask/order.ts";
import { HomeService } from "./home/service.ts";
import { Devices } from "./tailscale/devices.ts";
import { TailscaleSetup } from "./tailscale/setup.ts";
import { writeAskSite, writeOwner } from "./config/set-owner.ts";
import { ProgramSetUp, runStep } from "./ask/set-up.ts";
import { exitCode, SignInLook } from "./ask/sign-in.ts";
import { ClaudeGateCheck, readClaudeGate } from "./programs/claude-gate-look.ts";
import { boxWay } from "./programs/codex-box.ts";
import { CodexToolCheck, readCodexTools } from "./programs/codex-tools.ts";
import { OpencodeToolCheck, readOpencodeTools } from "./programs/opencode-tools.ts";
import { ConfigStore } from "./config/store.ts";
import { applyConfigDelta } from "./config/apply.ts";
import { othersHaveAccounts, sayUncountedTo } from "./api/far-end.ts";
import { putAside } from "./log-size.ts";
import { endAtStandstill, stoodStill } from "./standstill.ts";
import { createLogger, queuedStdout, rotatingLogFile } from "./logging.ts";
import { sayLastWords } from "./last-words.ts";
import { shutdownInOrder } from "./shutdown.ts";
import { configRejection } from "./config/errors.ts";
import { BindError, resolveBind } from "./net/bind.ts";
import { loadOrCreateToken } from "./api/auth.ts";
import { fetchThroughProfile } from "./reading/fetch.ts";
import { readingPage, replayerBundle } from "./reading/assets.ts";
import { viewerFor } from "./reading/front.ts";
import { navigateAndSettle } from "./reading/navigate.ts";
import { readingPrefix } from "./reading/prefix.ts";
import { startRecording } from "./reading/record.ts";
import { createReadingSessions } from "./reading/sessions.ts";
import { mostRecentlyNavigated } from "./api/live-view.ts";
import { buildApp, readingCookie, closeServer, listenOn } from "./api/server.ts";
import { ChromeSupervisor } from "./chrome/supervisor.ts";
import { idleUrl } from "./api/idle.ts";
import { FocusMonitor } from "./policy/focus-monitor.ts";
import { startAwarenessPanel } from "./api/awareness-panel.ts";
import { startSplitDns } from "./split-dns.ts";
import { sweepStaleAtStart } from "./chrome/stale.ts";
import { removeLeftoverClones, sweepAfterCrashes } from "./chrome/clones.ts";
import { StoreBackup } from "./store/backup.ts";
import { versionOfEvent } from "./programs/current.ts";
import { startUpdateRounds } from "./programs/update-runtime.ts";
import { startRealStaleLine } from "./programs/stale-runtime.ts";
import { startSignInEnd } from "./programs/sign-in-end.ts";
import { BrowseRunner, searchCallStart } from "./browse/run.ts";
import { setRateLimitSink } from "./browse/stream.ts";
import { drivable as seatDrivable, levelTable, openRouterCache, SeatReader } from "./seats/read.ts";
import { parseRows, rowsSince, rowsStanding } from "./seats/rows.ts";
import { Leases, NodeLostSweep } from "./seats/bridge/lease.ts";
import { levelFailures, limitsConfigured, SEAT_SITES, WEB_PARALLEL, type PublishRules, type SeatSite } from "./seats/catalog.ts";
import { dailyTest } from "./seats/daily.ts";
import { setGoogleSearchProfile } from "./engines/index.ts";
import { scheduleFolderProbe } from "./seats/folder-probe.ts";
import { downloadsDir, probeFolders, takeFile, trashPlaces } from "./seats/images.ts";
import { SpeechRunner } from "./seats/speech.ts";
import { SeatRunner } from "./seats/turn.ts";
import { hostPasteboard } from "./seats/pasteboard.ts";
import { Handoffs } from "./seats/handoff.ts";
import { PageTrust, visitByCode } from "./payments/page-code.ts";
import { PageLine } from "./seats/page-line.ts";
import { ChromeAccounts } from "./seats/chrome-accounts.ts";
import { ExtensionFolder } from "./extension-folder.ts";
import { AccountsWatch } from "./seats/accounts-watch.ts";
import { promptFolder, PromptReads } from "./seats/prompt-reads.ts";
import { PROGRAM_MEDIA_MAX_BYTES } from "./programs/folder.ts";
import { Bridge, hasWebSeats } from "./seats/bridge/index.ts";
import { createStartTiming, watchEventLoop } from "./start-timing.ts";
import { chromeWatcher } from "./seats/bridge/chrome.ts";
import { heartbeatGone, SeatRequests } from "./seats/bridge/requests.ts";
import { SpeechRequests } from "./seats/bridge/speech.ts";
import { VideoRequests } from "./seats/bridge/video.ts";
import { makeVideoRoute, VIDEO_CONCURRENT } from "./consumers/abcd/video.ts";
import { bmoretgifAdapter, feedsAdapter, pageAdapter, paymentsAdapter, seatsReadingAdapter } from "./holds/job-adapters.ts";
import { nodeCheck, onlyComputerWords, nodeMissingWords, peersListWords } from "./systemd/guard.ts";
import { PaymentsBeat, PaymentsJob, paymentsOwnerActs } from "./holds/payments-job.ts";
import { HERMES_BEAT_FIELD, latestUse, PeerHermes, PlanCreditFollower } from "./holds/plan-credit-follower.ts";
import { SEAT_IDENTITY, SEATS_READING_JOB, SeatsReadingGate, shownByCatalog } from "./holds/seats-reading-job.ts";
import { SignedOutWatch } from "./seats/signed-out.ts";
import { ChromeSignIns } from "./seats/chrome-lost.ts";
import { KeyCopies } from "./payments/key-copies.ts";
import { cleanState, CarriedPayments } from "./payments/carried.ts";
import { JobStates, type JobAdapter } from "./holds/job-state.ts";
import { leaveHolds } from "./holds/leave.ts";
import { jobBusyHook, jobHookups, PAYMENTS_IDENTITY } from "./holds/job-wiring.ts";
import { feedsFrom } from "./feeds/schedule.ts";
import { JOB_PREFIX, jobBlock, jobIdentity } from "./holds/jobs.ts";
import { handbackCapMs, handbackCountsFrom } from "./holds/handback-caps.ts";
import { BatteryFollower } from "./programs/battery/follow.ts";
import { usedElsewhere } from "./holds/gate.ts";
import { Failing } from "./failing/index.ts";
import { doesUnshared, isMini } from "./holds/mini.ts";
import { Holds } from "./holds/manager.ts";
import { Unchecked } from "./holds/unchecked.ts";
import { clearRestartMark, restartMarkFile, takeRestartMark } from "./holds/restart-mark.ts";
import { turnsFile } from "./computers/file.ts";
import { askComputer } from "./joining/ask.ts";
import { joinFile } from "./joining/file.ts";
import { Joining } from "./joining/joining.ts";
import type { TurnStore } from "./computers/turns.ts";
import { peerNodes } from "./holds/peers.ts";
import { dashboardField, PeerNodes } from "./holds/peer-nodes.ts";
import { quietField, QuietPeers } from "./quiet/shared.ts";
import { HoldsStore } from "./holds/store.ts";
import { SourcePairStore } from "./front-page/source-pair.ts";
import { HOME_ARCHIVE } from "./home-archive/index.ts";
import { ABCD_VIDEO, RegistryHoldState, type VideoHold } from "./holds/state.ts";
import { KeepaliveScheduler } from "./keepalive/index.ts";
import { PassWatch } from "./recipes/pass-watch.ts";
import { NavigationWatcher } from "./policy/navigation-watch.ts";
import { MaintenanceScheduler } from "./schedule/maintenance.ts";
import { Registry } from "./registry/index.ts";
import { findChrome } from "./chrome/binary.ts";
import { daemonPlaces } from "./places/daemon.ts";
import { lookAtMachine } from "./this-machine/look.ts";
import { profileFacts, programProofAt, routeProfiles } from "./this-machine/own.ts";
import { Store } from "./store/index.ts";
import { loadRecipes } from "./recipes/index.ts";
import { assertCredentialFileSafe, assertEnvFileSafe, EnvFileUnsafeError, ENV_FILE, SecretResolver, setHeldSecrets } from "./secrets/index.ts";
import { parseJsonSafely } from "./config/safe-parse.ts";
import { HeldKeys, NODE_KEYS_SERVICE } from "./node-keys/held.ts";
import { LostComputers } from "./node-keys/lost.ts";
import { accountIdOf, configNames, gogClientPath, NOTIFY_URL } from "./node-keys/names.ts";
import { NodeKeys } from "./node-keys/service.ts";
import { makeGateCheck } from "./home-archive/gate-check.ts";
import { LOOKED, makeOneLook } from "./home-archive/one-look.ts";
import { makeResume, RESUMED } from "./home-archive/resume.ts";
import { AddressNotice, createNotifier, type NotifierContext } from "./notify/index.ts";
import { homedir } from "node:os";
import { guardMarksEvent, lookForMacTools, sayMissingToolsTo } from "./spawn-guard.ts";
import { SharedGroups } from "./programs/groups.ts";
import { Placement, SurfaceLoad } from "./programs/placement.ts";
import { otherComputers, Others } from "./programs/others.ts";
import { ProgramRequests } from "./programs/requests.ts";
import { execClaudeEfforts, execVersion, ProgramService } from "./programs/service.ts";
import { buildChildEnv, CONFIG_DIR_NAMES } from "./programs/env.ts";
import { peerLists } from "./programs/peer-lists.ts";
import { scanClaudeNames } from "./programs/claude-names.ts";
import { peerSeatModes, SeatLines } from "./seats/lines.ts";
import { BATTERY_ID } from "./programs/battery/items.ts";
import { BATTERY_REQUEST_PREFIX, batteryFetchFileTo, type Measured } from "./programs/battery/run.ts";
import { BatteryScheduler } from "./programs/battery/schedule.ts";
import { readHermesRates } from "./programs/hermes.ts";
import type { ProgramRequest, Surface as ProgramSurface } from "./programs/types.ts";
import { BRIDGE_AUTH_FILE, CONFIG_DIR, CONFIG_FILE, DAEMON_ERROR_LOG, DAEMON_LOG, DATA_DIR, DATABASE_FILE, DRIFT_DIR, FRONT_PAGE_DIR, PROFILE_ROOT, STOOD_STILL_FILE, storeBackupDir, TOKEN_FILE } from "./paths.ts";
import { BmoretgifRunner } from "./bmoretgif/runner.ts";
import { enabledSources, listedSources, starredSources } from "./bmoretgif/source-settings.ts";
import { BMORETGIF_DIR, BmoretgifFiles } from "./bmoretgif/files.ts";
import { bmoretgifAsk, budgetRefusal, capturingAssemble, cardPromptDeps, elsewhereSource, readForAssembly, restingSource } from "./bmoretgif/assemble.ts";
import { recordFile, seedStandingRecord } from "./bmoretgif/record.ts";
import { placeLookup } from "./bmoretgif/places.ts";
import { PRIMARY_SETTLE } from "./bmoretgif/collate.ts";
import { keptTitles } from "./api/bmoretgif.ts";
import { PLAN_REQUEST_PREFIX, PlanModels, type PlanAsk } from "./bmoretgif/plans.ts";
import { distilNotes } from "./bmoretgif/guidance.ts";
import { archivePdfs, ISSUE_IMAGE_MAX_SIDE, newsletters, previewDocs, previewIssue, publishPreview, trashPreviews, type Cropper, type PayloadImage, type Reencode } from "./bmoretgif/google.ts";
import { chromeReencoder } from "./bmoretgif/reencode.ts";
import { makePreview, publishThroughPreview, type PreviewDeps } from "./bmoretgif/preview.ts";
import { siteNames } from "./bmoretgif/names.ts";
import { createSite } from "./bmoretgif/site.ts";
import { deployWeb } from "./bmoretgif/web.ts";
import { downscaleAll } from "./via/print.ts";
import { firestoreWriter, type PublishWriter } from "./front-page/publish.ts";
import { FrontPages } from "./front-page/pages.ts";
import { savedTitles } from "./front-page/taste.ts";
import { TasteSampler, tasteWithSample } from "./front-page/taste-sample.ts";
import { inOrder } from "./api/front-page.ts";
import { gatedMirror } from "./bmoretgif/mirror.ts";
import { FirestoreRunRequests, FirestoreSourcesRequests, RunRequests, SourcesRequests } from "./bmoretgif/requests.ts";
import { PaygAccounts } from "./payments/accounts.ts";
import { Chat, ChatLog } from "./payments/chat.ts";
import { PageReader, PLAN_CREDIT_PAGE_ID } from "./payments/pages.ts";
import { pageAllowed, pagesOn } from "./payments/pages-config.ts";
import { planCreditVerdict, planSignedOutWords, signedOutHere } from "./payments/plan-credit.ts";
import { PlanAllowances } from "./payments/allowance.ts";
import { limitReaders } from "./payments/limit-readers.ts";
import { PlanRefresh } from "./payments/plan-refresh.ts";
import { ProgramLimits, rateLimitFeed, recordProgramReport } from "./payments/program-limits.ts";
import { PaygReadings } from "./payments/readings.ts";
import { Interpreter } from "./payments/interpret.ts";
import { Payments, readAtOf } from "./payments/service.ts";
import { PaygSubscriptions } from "./payments/subscriptions.ts";
import { resolveHeadless } from "./chrome/display.ts";
import { hyprlandDir, WindowKeeper } from "./chrome/hyprland.ts";
import { desktopThere, WindowlessWatch } from "./chrome/windowless.ts";
import { notYetWords } from "./host/not-yet.ts";
import { defaultKeyStore } from "./payments/default-store.ts";
import { Sealer } from "./payments/seal.ts";
import { Spend } from "./payments/spend.ts";
import { surfaceWindows } from "./programs/windows.ts";
import { codeHeartbeat, laneBusy, noteSeatEnding, webHeartbeat, webPlacement } from "./seats/front-door.ts";

const HERE = dirname(fileURLToPath(import.meta.url));

interface Args {
  configFile: string;
}

function parseArgs(argv: string[]): Args {
  let configFile = CONFIG_FILE;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--config" || arg === "-c") {
      const value = argv[++i];
      if (!value) throw new Error("--config needs a path");
      configFile = resolve(value);
    } else if (arg.startsWith("--config=")) {
      configFile = resolve(arg.slice("--config=".length));
    } else if (arg === "--help" || arg === "-h") {
      process.stdout.write(
        [
          "onebrowser daemon",
          "",
          "  --config, -c <path>   profiles.yaml to load (default: ~/.config/onebrowser/profiles.yaml)",
          "  --help, -h            this message",
          "",
        ].join("\n"),
      );
      process.exit(0);
    } else {
      throw new Error(`unknown argument: ${arg}`);
    }
  }
  return { configFile };
}

async function readVersion(): Promise<string> {
  const pkg = JSON.parse(await readFile(join(HERE, "..", "package.json"), "utf8"));
  return typeof pkg.version === "string" ? pkg.version : "0.0.0";
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  /**
   * Under launchd, stdout is a file — `daemon.log` — that newsyslog rotates
   * without telling anyone, so the daemon writes that path itself and follows
   * the rotation (see `rotatingLogFile`). In a terminal, stdout stays; anywhere else (systemd's journal) its lines are queued.
   */
  const stdoutIsFile = (() => {
    try {
      return fstatSync(1).isFile();
    } catch {
      return false;
    }
  })();
  // Written to by a start that fails, and then every ten seconds: looked at as each start begins.
  if (stdoutIsFile) putAside(DAEMON_ERROR_LOG);
  const logger = stdoutIsFile ? createLogger({ destination: rotatingLogFile(DAEMON_LOG).stream }) : createLogger(process.stdout.isTTY ? {} : { destination: queuedStdout().stream });
  sayLastWords(logger);
  sayMissingToolsTo((sentence) => logger.warn(sentence));
  // Whether anybody else has an account here decides how far a login header from Tailscale is believed: counted now, then once an hour.
  sayUncountedTo((sentence) => logger.warn(sentence));
  void othersHaveAccounts();
  const startedAt = new Date();
  const version = await readVersion();
  await lookForMacTools();
  const build = buildId();
  // Which copy of the code is running: a snapshot under the data directory once
  // the agent runs from one (scripts/snapshot.sh), the repository before that.
  // With the Node it runs on: a download carries its own, which need not be the one the source was checked with.
  logger.info({ dir: SOURCE_DIR, build, node: process.version }, `running from ${SOURCE_DIR} at ${build} on Node ${process.version}`);
  endAtStandstill({ note: STOOD_STILL_FILE }, (error) => logger.warn({ err: error }, "the thread that ends a daemon standing still and filling the memory isn't there"));
  const dependencies = dependencyState(SOURCE_DIR);
  if (dependencies !== "match") {
    logger.warn(
      { dir: SOURCE_DIR, dependencies },
      dependencies === "differ"
        ? "node_modules was installed from a different pnpm-lock.yaml than this commit's; running anyway"
        : "could not compare node_modules with this commit's pnpm-lock.yaml; running anyway",
    );
  }

  const notYet = notYetWords();
  if (notYet !== null) logger.info({ platform: process.platform }, notYet);

  const configStore = new ConfigStore(args.configFile);
  // Card NU1: a computer without a settings file runs on the first one, unless it shows that it has had another (then the start fails, as before).
  await configStore.load(() => {
    const lost = args.configFile === CONFIG_FILE ? lostConfig({ bridgeFile: BRIDGE_AUTH_FILE, profileRoot: PROFILE_ROOT }) : "the file was named on the command line";
    if (lost !== null) logger.error({ file: args.configFile, why: lost }, "there is no settings file here, and this isn't a new computer: not starting on the first settings");
    return lost === null ? firstConfigText() : null;
  });
  const snapshot = configStore.current;
  if (!snapshot.written) {
    await mkdir(dirname(snapshot.file), { recursive: true, mode: 0o700 }); // Watched below for the file's arrival.
    logger.info({ file: snapshot.file }, "no settings file yet: running on the first settings (this computer only, no browser profile on)");
  }
  // Card N2: a program-only node (config `role: programs`) is src/main-programs.ts; nothing below this line runs for it, and with the role absent that file is never loaded.
  if (snapshot.config.role === "programs") {
    const { runPrograms } = await import("./main-programs.ts");
    return runPrograms({ logger, configStore, version, build, startedAt, dependencies });
  }
  // Card G2: the profile the Google recipes run on, from the defaults line, before anything reads a recipe.
  setGoogleSearchProfile(snapshot.config.google_search_profile);
  logger.info(
    { file: snapshot.file, profiles: snapshot.config.profiles.map((p) => p.id) },
    "config loaded",
  );

  // Card NT1: a notifier whose address is a reference (`env:NOTIFY_URL`, received from the Keys page) reads it at each send through the daemon's resolver.
  const notifierSecrets = new SecretResolver();
  const notifierContext = (): NotifierContext => ({
    resolve: (ref) => notifierSecrets.resolve(ref),
    warn: (message) => registry.record({ level: "warn", type: "notify.unavailable", msg: message }),
  });

  configStore.on("change", (next, delta) => {
    logger.info({ delta, file: next.file }, "config reloaded");
    setGoogleSearchProfile(next.config.google_search_profile);
    registry.updateConfig(next.config);
    registry.setNotifier(createNotifier(next.config.daemon, notifierContext()));
    void addressNotice.check();
    void applyConfigDelta(registry, delta, logger, { launch: launchProfile, stop: stopProfile });
    registry.record({
      level: "info",
      type: "config.reloaded",
      msg: `reloaded ${next.file}`,
    });

  });
  configStore.on("error", (error) => {
    logger.error({ problems: error.problems }, `config reload rejected, keeping the previous one\n${error.message}`);
    /**
     * And on the dashboard, not only in the log: on 29 September 2026 a
     * rejected live write was found by running the loader by hand, because the
     * log it went to had been rotated out from under the daemon.
     */
    registry.record({ level: "error", type: "config.rejected", msg: configRejection(error.problems) });
  });
  configStore.watchFile();

  const bind = resolveBind(snapshot.config.daemon.bind, snapshot.file);
  const { token, created } = await loadOrCreateToken(TOKEN_FILE);

  await loadRecipes();

  // Section 13: the secrets file is only safe enough to be worth using if
  // nobody else can read it and git is not tracking it. A missing file is fine;
  // a refresh that needs a value then fails saying which one.
  const envState = await assertEnvFileSafe();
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

  // Card NK1: the names the owner's other machines sent, from this machine's key store. Set before anything asks for a secret.
  const gogClient = () => gogClientPath(configStore.current.config);
  const heldKeys = new HeldKeys({
    keys: defaultKeyStore(process.platform, { service: NODE_KEYS_SERVICE, label: "onebrowser key from another machine" }),
    file: join(DATA_DIR, "node-keys.json"),
    filesDir: join(DATA_DIR, "node-files"),
    gogClient,
  });
  setHeldSecrets(heldKeys);
  const registry = new Registry({
    config: snapshot.config,
    store,
    version,
    build,
    startedAt,
    bindAddress: bind.address,
    port: snapshot.config.daemon.port,
    // An engine's unreadable page, kept once a day for a week; see drift.ts.
    driftDir: DRIFT_DIR,
  });
  // Card SG: the spawn guard's test marks must not be in a live daemon (every program it starts would be refused): said once, by name only.
  const marksEvent = guardMarksEvent();
  if (marksEvent) registry.record({ level: "error", ...marksEvent });
  cloudLookup.recordTo((event) => registry.record(event));

  /**
   * One `focus watch` child for the life of the daemon, M13. It is how the
   * guard can say *when* inside an operation the keyboard was taken, which is
   * the difference between naming the cause and naming whatever was running.
   * A machine without the helper built simply has no monitor and the guard
   * falls back to checking before and after.
   */
  /**
   * The awareness panel, M13 Part 2.
   *
   * A child of the daemon, started here and stopped on shutdown, because a
   * panel that outlives the daemon it describes is worse than no panel. It is
   * optional in every direction: no helper built, or `enabled: false`, and the
   * daemon logs once and carries on.
   */
  const awareness = startAwarenessPanel({
    settings: snapshot.config.daemon.awareness,
    port: snapshot.config.daemon.port,
    token,
    logger,
  });

  /**
   * Split DNS and the TLS front, M15. Both off until the config says otherwise:
   * they bind ports and answer for names the daemon does not own, and that
   * should start when somebody means it to.
   */
  /**
   * The API answers before any of the rest of this, M21.
   *
   * It used to listen after split DNS, the focus monitor and the stale-Chrome
   * sweep — and that sweep has a three-second grace on every restart, plus a
   * `ps` over every process on the machine. On 15 September a restart left the
   * daemon unreachable for about fifteen seconds, and the restart-safety rule
   * and every consumer's first request both assume it is answering.
   *
   * None of what follows is a precondition of saying what state things are in.
   * A profile with no supervisor yet reads `starting`, which is true, and a
   * route that needs a browser refuses the way it always did rather than the
   * caller getting a connection refused and no idea why.
   */
  // Set once the consumers start, below. The app is built first because the
  // dashboard should come up whether or not a consumer does. Card v1: one
  // listener a queue, every entry under `consumers`.
  let consumers: StartedConsumers | null = null;

  /**
   * M23's feed poller, on a timer.
   *
   * Built before the app so its `status()` can be handed to the route, and
   * started after the server is listening — a poll that runs before anything
   * can read the result is work done for nobody.
   */
  // Card J1a, J1d: a job runs only where its hold is held here and, with `holds.jobs_state`, once the last holder's state was read (set below, with the holds).
  let jobStates: JobStates | null = null;
  let batteryFollower: BatteryFollower | null = null;
  /** Card DH1: made where headed or headless is decided. */
  let windowless: WindowlessWatch | null = null;
  // Card V4: a job with a block here and no name in `holds.identities` is left to the mini, and said once, so a missing name is seen.
  const unnamedSaid = new Set<string>();
  const jobGate = (job: string, unreadAtMostMs?: number): string | null => {
    const { node, holds: named, only_computer: only } = configStore.current.config;
    const why = jobBlock(registry.holds, job, node, undefined, only);
    // With no feed configured there is nothing for a hold to keep apart, so nothing to say.
    const nothing = job === "feeds" && feedsFrom(configStore.current.config).length === 0;
    if (why !== null && !nothing && !doesUnshared({ node, only_computer: only }) && !(named.enabled && named.identities.includes(jobIdentity(job))) && !unnamedSaid.has(job)) {
      unnamedSaid.add(job);
      registry.record({ level: "info", type: "holds.job_unnamed", msg: why });
    }
    return why ?? jobStates?.pending(job, unreadAtMostMs) ?? null;
  };
  // Card JG1: each part below is given its own member of this, and names no job itself (test/job-wiring-jg1.test.ts reads this file).
  const hooks = jobHookups(jobGate);
  // Card SO1: a site that has signed the owner out (made below, where the readers are); QF1 leaves what it says to it.
  let signedOutWatch: SignedOutWatch | null = null;
  // Card SO2: Chrome that has lost its sign-ins to several accounts at once, said once as one thing (made below, where the pages are); QF1 gives its one line in place of theirs.
  let chromeSignIns: ChromeSignIns | null = null;
  const sawSignIn = (site: SeatSite, sight: "signed_out" | "good", source: "reading" | "turn"): void => {
    signedOutWatch?.sight(site, sight, source);
    if (sight === "good") chromeAccounts.answered(site);
    chromeSignIns?.sawSeat(site, sight);
  };
  // Card QF1: what hasn't worked for days. A job's things are its holder's to speak of, a web seat's and a profile's theirs.
  const failing = new Failing({
    registry,
    signedOut: (site) => signedOutWatch?.signedOut(site) === true,
    chromeLost: { covers: (kind, name) => chromeSignIns?.covers(kind, name) === true, item: () => chromeSignIns?.item() ?? null, markSaid: (now) => chromeSignIns?.markSaid(now) },
    config: () => configStore.current.config,
    programLevels: () => programs.levelStates(),
    programs: () => programs.looks(),
    // Card PS1: nothing is said of a program while this machine's own line is out.
    lineDown: (from, to) => registry.ownLine.downBetween(from, to),
    mine: (identity, now) => {
      if (identity.startsWith(JOB_PREFIX)) return hooks.failing(identity.slice(JOB_PREFIX.length)) === null;
      return (Object.values(SEAT_IDENTITY) as string[]).includes(identity) ? !usedElsewhere(registry.holds, identity, configStore.current.config.node, configStore.current.config.only_computer) : !registry.holds?.useBlocked(identity, now);
    },
  });
  registry.failing = failing;
  const feedScheduler = store.feedScheduler(() => configStore.current.config, hooks.feeds);

  /**
   * M30's front page. Built before the app so its routes can be handed it, and
   * started with the other schedulers once the server is listening. It reads
   * the block at each run, so a config reload is seen; the model's key comes
   * through the secrets module, never the process environment.
   */
  const frontPageSecrets = new SecretResolver();
  /**
   * M34: the hosted mirror. Off until `front_page.publish.enabled` and a key
   * file: the key's path is in .env (named by `key_file`), the key is read here
   * and nowhere else, and it gets googlong's key's checks — not inside the
   * repository, not readable by anyone else. Never printed.
   */
  const mirrorCredential = async (): Promise<{ projectId: string; credential: Record<string, unknown> } | { off: string }> => {
    const publish = configStore.current.config.front_page?.publish;
    if (!publish) return { off: "there is no front_page.publish block" };
    if (!publish.enabled) return { off: "front_page.publish.enabled is false" };
    const path = await frontPageSecrets.resolve(publish.key_file);
    if (!path.trim()) return { off: `${publish.key_file} names no key file` };
    if ((await assertCredentialFileSafe(`file:${path.trim()}`)) === "missing") {
      throw new Error(`the key file named by ${publish.key_file} is not there`);
    }
    // Card YM1: a damaged key file is said by its name, never by the characters V8 quotes around the error.
    return { projectId: publish.project, credential: parseJsonSafely(await readFile(path.trim(), "utf8"), publish.key_file) as Record<string, unknown> };
  };
  const mirrorWriter = async (): Promise<PublishWriter | { off: string }> => {
    const found = await mirrorCredential();
    return "off" in found ? found : firestoreWriter(found);
  };
  /**
   * The pages (plan 6ad784c): the front page and those beside it, each its own
   * runner, files and mirror, one run at a time, on one clock; see front-page/pages.ts.
   */
  const tasteSampler: TasteSampler = new TasteSampler({
    on: () => configStore.current.config.front_page?.taste_sample === true,
    node: () => nodeName,
    keys: heldKeys,
    holdsJob: (): boolean => frontPages.frontJobOpen(),
    record: (event) => registry.record(event),
  });
  const frontPages = new FrontPages({
    registry,
    secrets: frontPageSecrets,
    root: FRONT_PAGE_DIR,
    config: () => configStore.current.config,
    writer: mirrorWriter,
    record: (event) => registry.record(event),
    // The one page's taste: the PrinterFriendly folder's names, through bmoreTGIF's gog account.
    // Card TS1 (contract multi-node §14.11): with `front_page.taste_sample`, the mini makes a sealed sample of them for the other nodes, and a node that cannot read them reads its own box.
    taste: tasteWithSample(() => savedTitles({ config: () => configStore.current.config }), tasteSampler),
    // Card J1a: a page runs only where its `job-<name>` is held (where this node governs it), and a source only where its identity is usable.
    jobBlocked: hooks.pages,
    identityBlocked: (identity) => registry.holds?.useBlocked(identity) ?? false,
    // Card RS1: a listing on an identity another living node holds may be read here as a standby's visit (contract §14.1).
    standbyRead: (identity) => registry.holds?.standbyRead(identity) ?? null,
    // Card LN1 (contract §14.8): a source on an identity another node holds is asked of it; this node answers the asks for identities it holds. Off
    // unless `front_page.source_pair`, read at each use.
    pair: {
      store: new SourcePairStore(() => bridge.session()),
      holds: (identity) => registry.holds?.held(identity) ?? false,
      blocked: (identity) => (registry.holds?.useBlocked(identity) ?? false) || (registry.holds?.pauseOpen(identity) ?? null) !== null,
    },
    node: () => nodeName,
    // Card NR1: the other nodes' names, for what the page says of a source that refuses this machine.
    others: () => peerNodes(configStore.current.config.holds.peers).filter((name) => name !== nodeName),
    // Card J1c: only a node other than the mini may run without the model's key; on the mini a lost key stays a failure.
    keyOptional: () => !isMini(nodeName) || configStore.current.config.only_computer === true,
    // Card NU8: a front page with no key named sorts with the person's own programs, which are made further down.
    sorter: sorterBy(() => sorter),
  });

  /**
   * M40: bmoreTGIF's Friday runner, assembling with worker two's capture of
   * each source; the locator's memory in the store, the front page's key for
   * the hop chooser. Extraction and collation join the assembly as they land;
   * each capture's pictures are written beside it by the same files writer.
   */
  const bmoretgifFiles = new BmoretgifFiles(BMORETGIF_DIR);
  /** M40: every assembled weekend on the hosted mirror too, through M34's writer and service account. */
  const bmoretgifMirror = gatedMirror({
    dir: BMORETGIF_DIR,
    store,
    writer: mirrorWriter,
    record: (event) => registry.record(event),
    stateFile: join(BMORETGIF_DIR, "mirror-published.json"),
    slow: (unit, ms) => registry.record({ level: "info", type: "bmoretgif.slow_unit", msg: `mirror unit "${unit}" held the event loop ${ms} ms` }),
    sources: () => {
      const listed = listedSources(configStore.current.config.bmoretgif?.sources ?? [], store, bmoretgifFiles);
      return {
        sources: listed,
        order: listed.map((source) => source.id),
        enabled: listed.filter((source) => source.enabled).map((source) => source.id),
        starred: starredSources(configStore.current.config.bmoretgif?.sources ?? [], store),
      };
    },
  }, hooks.mirror);
  /**
   * Publish's preview and publish (plan 316f530): into the owner's Drive with
   * gog's token; images re-encoded, when they need it, with the bitsin
   * re-encoder in the anonymous profile's Chrome.
   */
  const bmoretgifGoogle = { config: () => configStore.current.config, store };
  const docReencode: Reencode = async (images, round) => {
    if (!(await registry.ensureAwake("anon"))) return images;
    const browser = registry.supervisor("anon")?.browser;
    const context = browser?.contexts()[0];
    return browser && context ? downscaleAll(browser, context, images, round) : images;
  };
  /** Pictures cropped for the phone page at print (plan d0d3afa), on the same Chrome; none cropped when it is not up. */
  const docCrop: Cropper = async (pictures) => {
    if (pictures.length === 0 || !(await registry.ensureAwake("anon"))) return {};
    const { reencode, close } = chromeReencoder(registry, "anon");
    const cropped: Record<string, PayloadImage> = {};
    try {
      for (const { id, image, crop } of pictures) {
        const made = await reencode(Buffer.from(image.base64, "base64"), image.contentType, ISSUE_IMAGE_MAX_SIDE, 0.82, crop);
        if (made) cropped[id] = { base64: made.base64, contentType: "image/jpeg", width: made.width, height: made.height };
      }
    } finally {
      await close();
    }
    return cropped;
  };
  const bmoretgifPreviews: PreviewDeps = {
    dir: BMORETGIF_DIR,
    google: {
      preview: (friday) => previewIssue(BMORETGIF_DIR, friday, bmoretgifGoogle, docReencode, docCrop),
      publish: (friday, preview) => publishPreview(friday, bmoretgifGoogle, preview),
      trash: (docIds) => trashPreviews(bmoretgifGoogle, docIds),
      docs: (friday) => previewDocs(bmoretgifGoogle, friday),
    },
  };
  /** The public site's data (plan 359c0b6): written after a publish, and by the backfill when the owner asks. */
  const bmoretgifSite = createSite({
    dir: BMORETGIF_DIR,
    record: (event) => registry.record(event),
    origin: () => configStore.current.config.bmoretgif?.site.origin ?? "",
    names: () => siteNames(configStore.current.config.bmoretgif),
    labels: () => new Map((configStore.current.config.bmoretgif?.sources ?? []).map((source) => [source.id, source.label])),
    archivePdfs: (wanted, take) => archivePdfs(bmoretgifGoogle, wanted, take),
  });
  // Made below, once the programs and Ask are: no make starts before then.
  let bmoretgifPlans: PlanModels | null = null;
  const bmoretgifPlan: PlanAsk = (stage, call) => (bmoretgifPlans ? bmoretgifPlans.ask(stage, call) : Promise.reject(new Error("onebrowser is still starting")));
  const bmoretgif = new BmoretgifRunner({
    registry,
    schedule: () => configStore.current.config.bmoretgif,
    assemble: capturingAssemble({
      registry,
      files: bmoretgifFiles,
      nav: store.bmoretgifNav(),
      config: () => configStore.current.config,
      secrets: frontPageSecrets,
      plan: bmoretgifPlan,
      writePictures: (friday, source, pictures) => bmoretgifFiles.writePictures(friday, source, pictures),
      logger,
    }),
    afterRun: () => void bmoretgifMirror.publish("after an assembly"),
    sources: () => (configStore.current.config.bmoretgif?.sources ?? []).map((source) => source.id),
    // The Make tab's default ticks (29 October 2026): what a make that names no sources reads.
    enabled: () => enabledSources(configStore.current.config.bmoretgif?.sources ?? [], store),
    // The owner's stars (29 October 2026), read as a make starts and carried to collation.
    starred: () => starredSources(configStore.current.config.bmoretgif?.sources ?? [], store),
    // The curator order (plan 70d0de9), read as a make starts: the saved ids first, then the rest in the config's order.
    curatorRank: () => inOrder(configStore.current.config.bmoretgif?.sources ?? [], store.bmoretgifSourceOrder()).map((source) => source.id),
    resting: () => restingSource(registry, configStore.current.config.bmoretgif),
    // Card BT1a: a source on an identity another node holds is not read from here; the make is refused instead.
    elsewhere: (ids) => elsewhereSource(registry.holds, configStore.current.config.bmoretgif, ids),
    budget: () => budgetRefusal(registry),
  });

  /**
   * **One session store, created here and shared.** The daemon's routes answer
   * for what the shell opens, or the shell has quietly become a second reading
   * path rather than a door onto this one.
   */
  const readingSessions = createReadingSessions();

  // Agentic browsing through the owner's Chrome (30 October 2026): one call at a time, read from the live config.
  // Card NU9: a search call opens pages from this computer too, on the Claude Code `browse.binary` names; each of its versions is looked at with that call's own start.
  const searchGate = new ClaudeGateCheck({
    binary: () => registry.config.browse?.binary ?? null,
    model: () => registry.config.browse?.effort[1].model,
    version: (binary) => execVersion(binary, { env: buildChildEnv(process.env).env, cwd: DATA_DIR, timeoutMs: 5_000 }),
    read: ({ binary, model }) => readClaudeGate({ binary, env: process.env, root: join(DATA_DIR, "program-work"), start: searchCallStart(model ?? "haiku") }),
    file: join(DATA_DIR, "claude-gate-search.json"),
    record: (event) => registry.record(event),
    start: searchCallStart("m"),
  });
  const browse = new BrowseRunner({
    platform: process.platform,
    config: () => registry.config.browse,
    deps: {
      claudeGate: searchGate,
      underWay: (label) => registry.underWay(label),
      record: (event) => registry.record(event),
      appendPacerHistory: (key, at) => registry.store.appendPacerHistory(key, at),
      noteBrowseDevice: (absent) => registry.noteBrowseDevice(absent),
      noteTabsLeft: (where, count) => registry.noteTabsLeft(where, count),
      log: (fields, msg) => logger.info(fields, msg),
    },
  });
  // The recipes' hand-off (bcpl-wsj's partner leg in the owner's own Chrome, 3 November 2026).
  registry.setBrowse(browse);

  // The seat catalog's reading job (card r1): daily at the seats block's local time and on demand, never during a make.
  // Card a1: the live `seats.agentic` and `seats.levels`, published on every catalog (never stored with a reading), and
  // the owner's alert where a configured level does not hold against a site's catalog as published.
  // Card or1: the rows file's matches made again at publish, as levels are. Card or2: the file read once per path,
  // modification time and size, for publish and every turn alike, its trouble said once with it.
  const seatRows = openRouterCache((event) => registry.record(event));
  // Card ML1: a level follows its line (the other machines' catalogs are read lazily: peerLine and peerHeartbeats are declared further down).
  const seatLines = new SeatLines({ peers: async (site) => peerSeatModes({ nodes: () => peerLine.list(), catalog: (node, s) => peerHeartbeats.catalog(node, s) }, site), record: (event) => registry.record(event) });
  const seatPublish = (): PublishRules => {
    const seats = configStore.current.config.seats;
    return seats ? { agentic: seats.agentic ?? {}, levels: levelTable(seats), openrouter: seatRows(seats), lines: seatLines } : {};
  };
  const checkLevels = (): void => {
    const levels = seatPublish().levels ?? {};
    for (const stored of store.seatCatalogs()) registry.noteSeatLevels(stored.site, levelFailures(stored.catalog, levels[stored.site]));
  };
  const seatStored = (stored: Parameters<Bridge["pushCatalog"]>[0]): void => {
    checkLevels();
    void bridge.pushCatalog(stored);
  };
  // Card V4: a web chat site's account is used only where its `seat-<site>` hold is usable; with none named, on the mini alone.
  const seatElsewhere = (site: SeatSite): boolean => usedElsewhere(registry.holds, SEAT_IDENTITY[site], configStore.current.config.node, configStore.current.config.only_computer);
  // Card P1c: a live peer holds the site's identity now (a turn refused as used elsewhere then says `retry: true`).
  const seatPeerHolds = (site: SeatSite): boolean => registry.holds?.peerHolds(SEAT_IDENTITY[site]) === true;
  const seatReader = new SeatReader({
    elsewhere: seatElsewhere,
    // Card w3-reading-twice: a seat waiting to be handed back gets no second session, and a restart waits for a reading and its put-back.
    leaving: (site) => registry.holds?.handingOver(SEAT_IDENTITY[site]) === true,
    hold: (label) => {
      const id = registry.activity.begin(label, "seats");
      return () => registry.activity.end(id);
    },
    store,
    // Card h2: a reading the driver ran through clears a signed-out or waiting driver.
    driverOk: () => seatRunner.driverOk(),
    // Plan 0f0eabd: a reading the driver refused sets the same state.
    driverSaid: (text) => seatRunner.driverSaid(text),
    // Card k5: a switch an earlier turn left off on the site, put back before its reading.
    beforeReading: async (site): Promise<boolean> => (await seatRunner.laneFree(site), seatRunner.restoreSwitches(site)),
    config: () => configStore.current.config.seats,
    browse: (request) => browse.run(request),
    makeRunning: () => bmoretgif.status.running,
    record: (event) => registry.record(event),
    noteReading: (site, why) => registry.noteSeatReading(site, why),
    // Card SO1: a sign-in page met, or a good reading.
    sawSignIn: (site, sight) => sawSignIn(site, sight, "reading"),
    noteRows: (scope, words) => registry.noteSeatRows(scope, words),
    onStored: seatStored,
    // Card w3c: a reading that ended early and could not be put back by our own session raises the restore row.
    noteRestore: (site, left) => registry.noteSeatRestore(site, left),
    // Card c1: after a scheduled reading, one test turn a site that stored, one site at a time, peers first.
    afterScheduled: (outcomes) => {
      void (async () => {
        for (const out of outcomes) {
          await dailyTest(
            {
              enabled: () => configStore.current.config.seats?.daily_test === true,
              levels: () => seatPublish().levels ?? {},
              catalog: (site) => store.seatCatalog(site)?.catalog ?? null,
              busy: () => seatRunner.busy || seatRunner.waiting > 0 || bmoretgif.status.running,
              // Card V5: the test turn is the readings' job's too, asked after the wait for peers.
              blocked: (site) => seatsReading.blockWhy(site),
              turn: (request) => seatRunner.turn(request),
              restored: (turnId) => store.seatTurns(20).find((t) => t.id === turnId)?.restored ?? null,
              record: (event) => registry.record(event),
              note: (site, failure) => registry.noteDailyTest(site, failure),
            },
            out.site,
            out.ok,
          ).catch((error: Error) => registry.record({ level: "warn", type: "seat.daily_test", msg: `${out.site}: the test broke: ${error.message.slice(0, 200)}` }));
        }
      })();
    },
  });
  // Card P4 (multi-node §14.4): the daily slot reads only on `job-seats-reading`'s holder, for the sites whose seat it holds.
  const seatsReading = new SeatsReadingGate({ node: configStore.current.config.node, config: () => configStore.current.config, gate: hooks.seatsReading, holds: () => registry.holds, catalogReadAt: (site) => shownByCatalog(store.seatCatalog(site)), pageDiffers: (site) => store.seatCatalog(site)?.taken?.differsAt !== undefined });
  seatsReading.wrap(seatReader);
  const seatTimer = setInterval(() => seatReader.tick(), 60_000);
  seatTimer.unref?.();
  // Card SO1: a reading or a turn that ends at a sign-in page, confirmed by a second look, is one row and one notice; the next good one closes it.
  const seatGivenAway = (site: SeatSite): boolean => {
    const holds = registry.holds;
    return store.seatSiteHolds().some((hold) => hold.site === site && hold.kind === "signed_out") && holds?.governs(SEAT_IDENTITY[site]) === true && !holds.usable(SEAT_IDENTITY[site]);
  };
  // The seat's own hold (a turn's), or the readings job's (a reading's), (a node that gave the seat away for the sign-in page is added by the SO1 watch itself).
  const seatMine = (site: SeatSite): boolean => {
    const holds = registry.holds;
    return !holds?.governs(SEAT_IDENTITY[site]) || holds.usable(SEAT_IDENTITY[site]) || hooks.failing(SEATS_READING_JOB) === null;
  };
  signedOutWatch = new SignedOutWatch({
    node: configStore.current.config.node,
    store,
    record: (event) => registry.record(event),
    note: (site, row) => registry.noteSeatSignedOut(site, row),
    // False where the reading was turned away (another reading or a make is going): that is not the day's second look.
    askReading: (site) => "started" in seatReader.start([site]),
    // This node has given the seat away because of the sign-in page: a signed_out hold of the site is in force here and the seat's hold is not usable here.
    givenAway: seatGivenAway,
    mine: seatMine,
    quiet: () => registry.quietBeforeNotice(),
    send: (notice) => registry.notify(null, notice),
    url: () => registry.dashboardUrl,
    // Card SO2: where Chrome's lost sign-ins are said as one thing, the seat's own notice is that one, or waits for it.
    groupHolds: (site, confirmedAt, now) => chromeSignIns?.groupHolds(site, confirmedAt, now) ?? null,
  });
  const signedOutTimer = setInterval(() => void signedOutWatch?.tick().catch((error: Error) => registry.record({ level: "warn", type: "seat.signed_out", msg: `the look at the sign-outs failed: ${error.message.slice(0, 200)}` })), 60_000);
  signedOutTimer.unref?.();
  // A seat turn: one at a time on the browse queue, the pasteboard through the host-only helper (card r1). A turn a
  // stopped daemon left running is failed now: its CLI went with the daemon.
  store.failRunningSeatTurns();
  // The bloomwinnow bridge (card t1): resumes a stored identity at boot; signs up only when the owner pairs.
  const chromeRunning = chromeWatcher(undefined, undefined, process.platform);
  // The config's `seats.limits` as the catalog carries them (card e1), published with every catalog.
  const seatLimits = () => limitsConfigured(configStore.current.config.seats?.limits);
  // Program seats (plan 09565ab): the labs' own programs on the owner's plans. With programs.enabled false none of this
  // exists: no program file is read, no catalog is written, no request is asked for. A change of the config takes a restart.
  // Card D2 widened: a plan's allowance as its own program reports it, kept for the Subscriptions table.
  const planAllowances = new PlanAllowances(store);
  // Card P2: the other node's own heartbeat, read for the shares of an account two nodes take (`parallel_peers`), and this node's heartbeat sent at once when its running count changes.
  // Both are set where the bridge exists; until then no peer is read and nothing is sent.
  let peerHeartbeat: (node: string) => Promise<Record<string, unknown> | null> = async () => {
    throw new Error("the bridge is not up yet");
  };
  let beatForShares: () => void = () => undefined;
  // Card HC1: set where the billing page reader exists (below): whether this node can read the page itself, and one reading of it now.
  let creditReadable: () => boolean = () => false;
  // Card NC1: this machine's name where the Nous billing page was found signed out at its last visit, newer than the last good reading; else null.
  const nousSignedOutHere = (): string | null => {
    const visit = store.paygPageState(PLAN_CREDIT_PAGE_ID);
    const good = store.latestPlanCredit("nous");
    // Only a visit this machine made itself counts: a state taken in from another node names that node, and a row with no node is nobody's own.
    return signedOutHere(visit, good, configStore.current.config.node);
  };
  let creditRefresh: (() => Promise<boolean>) | null = null;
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
  // The document the turns are divided in is on the shared page, whose service is made further down.
  let homeTurns: TurnStore | null = null;
  // The list in the settings goes first; without it, the computers that joined each other by a code (docs/joining-ceremony.md). What is left from a list goes on where it was.
  const listed = (): readonly string[] => configStore.current.config.computers;
  const devices = new Devices();
  const joining: Joining = new Joining({
    file: joinFile(join(DATA_DIR, "joined.json")),
    pair: async () => {
      if (heldKeys.unreadable || (await heldKeys.ensurePair()) !== "ready") return null;
      const [half, privateKey] = [heldKeys.half(), await heldKeys.privateHalf()];
      return half && privateKey ? { publicKey: half.publicKey, privateKey } : null;
    },
    devices,
    ask: askComputer,
    mayLook: () => true,
    name: () => configStore.current.config.node,
    bySettings: () => listed().length > 0,
    takes: () => programs.takes(),
    running: () => programs.runningNow(),
    turns: () => programs.turns,
    record: (event) => registry.record(event),
  });
  const byJoining = (): boolean => listed().length === 0 && joining.places().length > 0;
  const turnStore: TurnStore = {
    me: () => (byJoining() ? joining.store.me() : (homeTurns?.me() ?? null)),
    read: async () => (byJoining() ? joining.store.read() : homeTurns!.read()),
    write: async (version, change) => (byJoining() ? joining.store.write(version, change) : homeTurns!.write(version, change)),
    strikes: () => !byJoining(),
  };
  const programs: ProgramService = new ProgramService({
    underWay: (label) => registry.underWay(label),
    config: () => configStore.current.config.programs,
    defaultModel: (surface) => defaultPick.pick(surface),
    self: () => configStore.current.config.node,
    // Card ML1: the installed programs' own versions, by `--version`, for each catalog's `programVersion`.
    version: execVersion,
    claudeNames: scanClaudeNames,
    // Codex's switches change with its versions: what the look below read of the one installed now.
    switches: async (surface, held) => (surface === "codex" ? (held === "sealed" ? codexSorts : codexTools).switches(held !== null) : null),
    claudeEfforts: execClaudeEfforts,
    // Card PU3: the folders of checked versions and their `current` link, and the last version the events say a program had (so a change during a stop is told as a change).
    programsDir: join(DATA_DIR, "programs"),
    lastVersionSaid: (surface) => {
      const said = store.newestEvent("program.version", { since: "1970-01-01T00:00:00.000Z", like: `${surface} %` });
      return said ? versionOfEvent(said.msg) : null;
    },
    // Card ML1: the other living machines' lists of a program's models, from the catalogs they publish; null where one could not be read (nothing moves then).
    peerCatalogs: async (surface) => peerLists({ nodes: () => peerLine.list(), catalog: (node, site) => peerHeartbeats.catalog(node, site) }, surface),
    // Card PS1: a "signed out" said while this machine's own line was down is no look.
    lineDown: (from, to) => registry.ownLine.downBetween(from, to),
    peerHeartbeat: (node) => peerHeartbeat(node),
    computers: { list: () => (byJoining() ? joining.places() : listed()), self: () => (byJoining() ? joining.self() : configStore.current.config.node), store: turnStore, ...turnsFile(join(DATA_DIR, "computers.json")) },
    onSharesChange: () => beatForShares(),
    limits: (surface, windows, at) => {
      const n = recordProgramReport(store, planAllowances, surface, { windows }, at);
      if (n > 0) registry.record({ level: "info", type: "payments.program_limits", msg: `${surface}: ${windows.length} window${windows.length === 1 ? "" : "s"} read from the program, kept for ${n} plan${n === 1 ? "" : "s"}` });
    },
    store,
    // Front-door card F1: the heartbeat's allowance windows, from the plan-allowance readings already kept.
    windows: (surface, now) => surfaceWindows({ store, allowances: planAllowances }, surface, now),
    planCredit: (surface, now) => (surface === "hermes" ? planCreditVerdict(store.latestPlanCredit("nous"), now, { canRead: creditReadable(), signedOutIn: nousSignedOutHere() }) : null),
    // Card NC1: why the Nous reading is old when the page's last visit found it signed out: in the machine's name, for a turn's refusal (code and kind do not change).
    creditWhy: (surface) => {
      const machine = surface === "hermes" ? nousSignedOutHere() : null;
      return machine ? planSignedOutWords(machine) : null;
    },
    refreshCredit: (surface) => (surface === "hermes" ? (creditRefresh?.() ?? Promise.resolve(false)) : Promise.resolve(false)),
    // Card H8 (contract program-seats §27): each hermes model's newest complete battery run, for `measured` in its catalog.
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
    noteRows: (scope, words) => registry.noteSeatRows(scope, words),
    // Contract §20: a program turn's file may be up to the media cap (the request was checked against its surface's own cap first).
    fetchFile: (requestId, claim) => bridge.download(requestId, claim, PROGRAM_MEDIA_MAX_BYTES),
    // Streamed to the turn's inbox file on the data disk, never held whole in memory.
    // A battery turn's sheets are the daemon's own, under battery-work, and so are the pictures bmoreTGIF asks about; anything else comes from the bridge.
    fetchFileTo: async (requestId, claim, dest) => (requestId.startsWith(BATTERY_REQUEST_PREFIX) ? batteryFetchFileTo(join(DATA_DIR, "battery-work"), claim, dest) : requestId.startsWith(PLAN_REQUEST_PREFIX) && bmoretgifPlans ? bmoretgifPlans.fileTo(requestId, claim, dest) : bridge.downloadTo(requestId, claim, dest, PROGRAM_MEDIA_MAX_BYTES)),
  });
  // Card PU3: the programs this machine keeps current by itself, only the ones `programs.update_rounds` names (read live; empty means none), each on its own hour; state is the events table.
  startUpdateRounds({
    surfaces: () => (configStore.current.config.programs?.enabled ? configStore.current.config.programs.update_rounds : []),
    configBinary: (surface) => configStore.current.config.programs?.surfaces[surface]?.binary,
    programs,
    browseActive: () => browse.active,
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
    log: (line) => logger.warn(line),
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
  // Card D3c: the plan windows every daemon Claude Code stream states (browse, search, a page read, a seat's driver), kept at most every ten minutes.
  setRateLimitSink(rateLimitFeed({ store, allowances: planAllowances, record: (event) => registry.record(event) }));
  programs.start();
  defaultPick.refresh();
  defaultPick.start();
  // Card CK1: the contract's file kept current by a clone of the daemon's own, where `seats.contract_clone` names one; the pick reads the file again when its head changes.
  const contractClone = new ContractClone({ config: () => configStore.current.config.seats?.contract_clone ?? null, record: (event) => registry.record(event), onChange: () => defaultPick.refresh(), newestEvent: (type) => store.newestEvent(type, { since: "1970-01-01T00:00:00.000Z" }) });
  contractClone.start();
  // Card H8 (contract program-seats §27): the hermes battery, measured by the daemon itself when `programs.surfaces.hermes.battery` is true: a listed model
  // is run when it enters the list, when its rates or the battery id change, and every 30 days; one at a time, while hermes is idle, on a fresh plan-credit verdict.
  const battery = new BatteryScheduler({
    enabled: () => programs.surfaces().includes("hermes") && configStore.current.config.programs?.surfaces.hermes?.battery === true,
    // A model measured not to see images is not run: its turns would be all wrong and cost credit for nothing.
    models: () => (programs.catalog("hermes")?.models ?? []).filter((m) => m.images !== false).map((m) => m.id),
    rates: () => readHermesRates(join(DATA_DIR, "hermes-home")),
    verdict: () => planCreditVerdict(store.latestPlanCredit("nous"), Date.now()),
    wantCredit: () => programs.asked("hermes"),
    // Card BT1: one machine measures, the holder of `job-seats-reading`; the other publishes what it measured.
    blocked: hooks.battery,
    busy: () => {
      const load = programs.capacity();
      return load.running + load.waiting > 0;
    },
    turn: (request) => programs.turn(request),
    store,
    work: join(DATA_DIR, "battery-work"),
    record: (event) => registry.record(event),
  });
  battery.start();
  // Cards P1 and P2: the pay-per-use accounts (keys in the Keychain, rows in the store) and what the page and the profile
  // are made from. The hourly provider checks start with the daemon.
  const paygKeys = defaultKeyStore();
  const paygSecrets = new SecretResolver();
  // eslint-disable-next-line prefer-const
  let payments: Payments;
  // eslint-disable-next-line prefer-const
  let ownerActs: ReturnType<typeof paymentsOwnerActs>;
  // Card NK3: which of these keys came from another machine, and what a removal elsewhere leaves to delete here.
  const keyCopies: KeyCopies = new KeyCopies({
    file: join(DATA_DIR, "payment-keys.json"),
    store,
    keys: paygKeys,
    record: (event) => registry.record(event),
    onKey: (id) => void payments.check(id),
    // The holder of the job reads it at its take-over; a node without the job, once an hour, for the keys and the removals alone.
    jobState: async () => {
      if (!paymentsJob.governed() || !paymentsJob.blocked()) return null;
      const session = bridge.session();
      if (!session) throw new Error("not paired");
      const state = (await session.store.get(`users/${session.owner}/bridge/v1/jobs/payments`))?.data["state"];
      return state ? cleanState(state, Date.now()) : null;
    },
  });
  if (keyCopies.unreadable) registry.record({ level: "warn", type: "payments.key_copies_unreadable", msg: "payment-keys.json could not be read: no payment key is sent, taken or deleted" });
  const paygAccounts = new PaygAccounts({ store, copies: keyCopies, keys: paygKeys, sharedByDefault: () => configStore.current.config.payments?.keys_shared_by_default === true, record: (event) => registry.record(event), onKey: (id) => void payments.check(id), onOwnerAct: (act) => ownerActs.account(act) });
  const paygSubscriptions = new PaygSubscriptions({ store, record: (event) => registry.record(event), onRemoved: (id) => ownerActs.subscription(id) });
  const chatLog = new ChatLog({ store, record: (event) => registry.record(event), knownFile: join(DATA_DIR, "payments-chat-known.json"), own: () => doesUnshared(configStore.current.config) });
  const paygLedger = new PaygReadings(store);
  // Card P4 (multi-node §14.3): payments runs on `job-payments`' holder; a node that does not name the job is never blocked.
  const paymentsJob = new PaymentsJob({ config: () => configStore.current.config, gate: hooks.payments, holds: () => registry.holds });
  const carried = new CarriedPayments(join(DATA_DIR, "payments-carried.json"));
  ownerActs = paymentsOwnerActs({ job: paymentsJob, carried, store, everywhere: configStore.current.config.node });
  if (carried.unreadable) registry.record({ level: "warn", type: "payments.carried_unreadable", msg: "the file of caps and spend from earlier holders could not be read; it was moved aside" });
  // Card D2: each provider's account page, once a day in the owner's Chrome behind `payments.pages`, and on the owner's button. One at a
  // time in the browse queue, never during a make, never while the Claude driver is signed out or out of allowance.
  // Card P4: the other nodes' heartbeats, for when hermes was last used on any of them.
  // Card QM1: every heartbeat of another node read anywhere here says whether quiet was pressed there.
  // Card LC: and which keys it has, by name, for the day it's lost.
  const sawHeartbeat = (node: string, document: Record<string, unknown> | null, at: number): void => {
    lostComputers.saw(node, document);
    registry.quietPeers?.saw(node, document, at);
  };
  const peerHeartbeats = new HoldsStore(() => bridge.session(), sawHeartbeat);
  const lostComputers = new LostComputers({
    file: join(DATA_DIR, "lost-computers.json"),
    self: () => configStore.current.config.node,
    peers: () => nodeKeys.everyPeer(),
    heartbeat: async (peer) => (nodeKeys.peers().includes(peer) ? peerHeartbeats.heartbeat(peer) : nodeKeys.saidBy(peer)),
    names: () => configNames(configStore.current.config),
    accounts: () => keyCopies.rows(),
  });
  registry.quietPeers = new QuietPeers({
    peers: () => peerNodes(configStore.current.config.holds.peers).filter((peer) => peer !== configStore.current.config.node),
    heartbeat: (peer) => peerHeartbeats.heartbeat(peer),
    known: () => store.quietPress(),
    take: (press) => registry.takeQuiet(press),
    beat: () => void bridge.beatNow().catch(() => undefined),
    record: (event) => registry.record(event),
  });
  const peerHermes = new PeerHermes({ peers: () => peerNodes(configStore.current.config.holds.peers).filter((peer) => peer !== configStore.current.config.node), heartbeat: (peer) => peerHeartbeats.heartbeat(peer) });
  // Card OL1: the other nodes, for the line at the foot of the owner's pages.
  const peerLine = new PeerNodes({ peers: () => peerNodes(configStore.current.config.holds.peers).filter((peer) => peer !== configStore.current.config.node), heartbeat: (peer) => peerHeartbeats.heartbeat(peer) });
  // One turn of the conversation at a time (card C1); the hand-back asks it too (card PC1).
  const paymentsChat = new Chat({ log: chatLog, run: (request) => browse.run(request), snapshot: () => payments.chatSnapshot(), record: (event) => registry.record(event) });
  const paygPages = new PageReader({
    store,
    config: () => configStore.current.config.payments,
    seats: () => configStore.current.config.seats ?? null,
    browse: (request) => browse.run(request),
    // The extension's visit takes the browser's one queue, as Claude's does.
    byCode: (url) => browse.exclusive(() => visitByCode(pageLine, url)),
    trust: new PageTrust(join(DATA_DIR, "payments-pages-by-code.json")),
    makeRunning: () => bmoretgif.status.running,
    driver: () => seatRunner.driverState(),
    driverSaid: (text) => seatRunner.driverSaid(text),
    subscriptions: () => paygSubscriptions.list(),
    accounts: () => payments.accounts(),
    ledger: paygLedger,
    allowances: planAllowances,
    // Card N1: the Nous billing page is read after a hermes turn and hourly while hermes is in use, for the plan credit it runs on.
    hermesUsedAt: () => latestUse(programs.usedAt("hermes"), peerHermes.latest()),
    record: (event) => registry.record(event),
    blocked: () => paymentsJob.blocked(),
    node: () => configStore.current.config.node,
    sawPage: (id, code, at) => chromeSignIns?.sawPage(id, code, at),
  });
  chromeSignIns = new ChromeSignIns({
    node: configStore.current.config.node,
    store,
    record: (event) => registry.record(event),
    note: (row) => registry.noteChromeLost(row),
    pagesMine: () => paymentsJob.blocked() === null,
    seatMine,
    // The Payments slot is this machine's only where it reads the pages and holds the payments job.
    slotEnd: (now) => (paymentsJob.blocked() === null ? paygPages.slotEndAfter(new Date(now)) : null),
    quiet: () => registry.quietBeforeNotice(),
    send: (notice) => registry.notify(null, notice),
    url: () => registry.dashboardUrl,
  });
  const chromeSignInsTimer = setInterval(() => void chromeSignIns?.tick().catch((error: Error) => registry.record({ level: "warn", type: "chrome.signins_lost", msg: `the look at Chrome's sign-ins failed: ${error.message.slice(0, 200)}` })), 60_000);
  chromeSignInsTimer.unref?.();
  creditReadable = () => pageAllowed(configStore.current.config.payments?.pages, PLAN_CREDIT_PAGE_ID) && paymentsJob.blocked() === null;
  creditRefresh = () => paygPages.refreshCredit();
  const paygPagesTimer = setInterval(() => void paygPages.tick().then(() => paygPages.tickCredit()).catch(() => undefined), 60_000);
  paygPagesTimer.unref?.();
  // Card D2 widened: once an hour, Codex's own app-server states the plan's windows (it spends no allowance). Behind `payments.program_limits`.
  const programLimits = new ProgramLimits({
    store,
    allowances: planAllowances,
    on: () => configStore.current.config.payments?.program_limits === true,
    record: (event) => registry.record(event),
    readers: () => limitReaders(programs),
  });
  // The Refresh buttons of the plans' rows: read at the owner's press alone.
  const planRefresh = new PlanRefresh({
    plans: () => store.paygSubscriptions(),
    accounts: () => payments.accounts(),
    check: (id) => payments.check(id),
    blocked: () => paymentsJob.blocked(),
    pages: paygPages,
    programs: programLimits,
    allowances: planAllowances,
    asks: () => registry.config.browse !== undefined && registry.config.browse !== null,
    ask: (request) => browse.run(request),
    driver: () => seatRunner.driverState(),
    record: (event) => registry.record(event),
  });
  const programLimitsTimer = setInterval(() => void programLimits.tick().catch(() => undefined), 60_000);
  programLimitsTimer.unref?.();
  // Card P3: the shared Keychain keys, sealed for bloomwinnow's cloud on the bridge's heartbeat, behind `payments.seal`.
  const sealer = new Sealer({
    store,
    keys: paygKeys,
    config: () => {
      const config = configStore.current.config.payments;
      return config ? { seal: config.seal, seal_only: config.seal_only } : null;
    },
    record: (event) => registry.record(event),
    blocked: () => paymentsJob.writeBlocked(),
    shared: () => paymentsJob.governed(),
  });
  // Card P4: the spend bloomwinnow reports, read on the same heartbeat, behind `payments.spend`; a cap stops an account (usable false), nothing is deleted.
  const spend = new Spend({
    store,
    config: () => {
      const config = configStore.current.config.payments;
      return config ? { spend: config.spend } : null;
    },
    record: (event) => registry.record(event),
    job: () => paymentsJob.role(),
  });
  payments = new Payments({
    node: () => configStore.current.config.node,
    importsConfig: () => !paymentsJob.governed() || isMini(configStore.current.config.node),
    travels: () => paymentsJob.governed(),
    published: async () => {
      const session = bridge.session();
      if (!session) throw new Error("the bridge is not paired");
      return (await session.store.get(`users/${session.owner}/bridge/v1/profile/current`))?.data ?? null;
    },
    sealer,
    spend,
    store,
    accounts: paygAccounts,
    subscriptions: paygSubscriptions,
    keys: paygKeys,
    secrets: paygSecrets,
    config: () => configStore.current.config.payments,
    readings: () => Object.fromEntries(Object.entries(programs.heartbeat()).map(([surface, state]) => [surface, { ...state.allowance, ...readAtOf(state.allowance, store.programSurface(surface)?.allowanceAt ?? null) }])),
    programs: () => programs.logins(),
    ledger: paygLedger,
    chat: chatLog,
    pages: paygPages,
    refresh: planRefresh,
    allowances: planAllowances,
    fetch: (url, init) => fetch(url, init),
    record: (event) => registry.record(event),
    blocked: () => paymentsJob.blocked(),
    carried,
  });
  payments.start();
  // Card P4: only `job-payments`' holder publishes a profile, only once it has read the month's spend reports, and a node that is not the mini
  // only once it has read an earlier holder's state: without it, its profile would drop the accounts it has never been told of.
  const paymentsProfile = () =>
    configStore.current.config.payments?.publish && !paymentsJob.writeBlocked() && !spend.catchingUp() && (doesUnshared(configStore.current.config) || carried.seeded) ? payments.profile() : null;
  // Card N1 (contract proposals/multi-node.md §10): this daemon's node name, read once at start, and its leases on the requests it takes.
  const nodeName = configStore.current.config.node;
  const leases = new Leases({ node: nodeName, record: (event) => registry.record(event), groupsShared: () => configStore.current.config.holds.groups_shared, only: () => configStore.current.config.only_computer === true });
  // Card G2: a placement group's rows on the shared store, in use only while `holds.groups_shared` says so.
  const sharedGroups = new SharedGroups({ session: () => bridge.session(), node: nodeName });
  const groupsOn = () => (configStore.current.config.holds.groups_shared ? sharedGroups : null);
  let holdsHeartbeat: () => Record<string, unknown> = () => ({});
  let unchecked: Unchecked | null = null;
  // Card NK1: keys between the owner's machines, on the owner's own press.
  // Card NT2: a machine whose notifier takes its address from a held key tells the phone once that its notices reach it.
  const addressNotice = new AddressNotice({
    node: nodeName,
    daemon: () => configStore.current.config.daemon,
    notifier: () => registry.notifier,
    resolve: (ref) => notifierSecrets.resolve(ref),
    remembered: () => heldKeys.noticed(),
    remember: (hash) => heldKeys.noteNoticed(hash),
    record: (event) => registry.record(event),
  });
  const nodeKeys = new NodeKeys({
    config: () => configStore.current.config,
    held: heldKeys,
    known: () => joining.keyIsKnown,
    joined: joining.keys,
    heard: (node, name, document) => lostComputers.saw(node, document, name),
    secrets: new SecretResolver(),
    gogClient,
    session: () => bridge.session(),
    record: (event) => registry.record(event),
    arrived: () => registry.secretsArrived(),
    accounts: keyCopies,
    // Card NT2: the address of notices to the phone arriving is told to the phone, once.
    received: (name) => {
      if (name === NOTIFY_URL) void addressNotice.check(true);
    },
  });
  // Made further down, once there are turns to give it; the heartbeat says what it takes (src/programs/others.ts).
  let programRequests: ProgramRequests | null = null;
  // What this computer lends the paired service: answers alone, by the programs a question typed on its page could go to, unless `programs.cloud_may_use_tools` says more.
  const answersOnly = (): boolean => configStore.current.config.programs?.cloud_may_use_tools !== true;
  let asker: AskService | null = null;
  const lentSurfaces = (): ProgramSurface[] => (answersOnly() ? (asker?.cloudSurfaces() ?? []) : programs.surfaces());
  // Whether bloomwinnow's seat requests are taken here. The web sites signed in to in the person's own Chrome are theirs: lent only with the tools.
  const takesSeats = (): boolean => !answersOnly() && (configStore.current.config.seats?.bridge?.take_requests ?? false);
  const bridge: Bridge = new Bridge({
    // Card LC6: a Firestore call that reached nobody says our own line was down; the Archive's stop asks for it.
    callFailed: (error) => registry.ownLine.failed(error),
    node: nodeName,
    // Card R1f: the mini (or an unnamed daemon) has web seats; another node has them only if its seats block reads the sites (`scheduled_readings` not false).
    webSeats: () => hasWebSeats(nodeName, configStore.current.config.seats),
    // Card P4: each node says when hermes was last used on it, so `job-payments`' holder reads the billing page for any node's use.
    heartbeatExtra: () => {
      const used = configStore.current.config.holds.enabled && programs.surfaces().includes("hermes") ? programs.usedAt("hermes") : null;
      return { ...holdsHeartbeat(), ...dashboardField(configStore.current.config.daemon), ...nodeKeys.heartbeat(), ...programs.shareFields(), ...programRequests?.heartbeat(), ...chromeAccounts.heartbeat(), ...quietField(store.quietPress(), configStore.current.config.node), ...(used === null ? {} : { [HERMES_BEAT_FIELD]: new Date(used).toISOString() }) };
    },
    heartbeatPushed: (written) => {
      unchecked?.beaten();
      programs.heartbeatWritten(written);
    },
    seal: sealer,
    spend,
    // Card P2 step 5: the profile document, only while payments.publish is on.
    profile: paymentsProfile,
    config: () => configStore.current.config.seats?.bridge ?? null,
    disconnected: () => programRequests?.end(),
    programs: { heartbeat: () => Object.fromEntries(Object.entries(programs.heartbeat()).filter(([surface]) => lentSurfaces().some((lent) => lent === surface))), catalogs: () => (answersOnly() ? programs.catalogs().filter((doc) => lentSurfaces().includes(doc.site)).map(answersCatalog) : programs.catalogs()), accountParallel: (site) => programs.accountParallel(site), waiting: () => programs.waitingShares() },
    // Card K1 (contract program-seats §28): the limits bloomwinnow reads, each with how it is known; the program total follows the config at every beat.
    concurrency: () => ({ webTotal: { value: WEB_PARALLEL, basis: "structural" }, ...(programs.surfaces().length ? { programTotal: programs.totalLimit() } : {}), downloadTotal: { value: VIDEO_CONCURRENT, basis: "rule" } }),
    // Front door card F3: the three web sites' driver and allowance, keyed by the full site string.
    // Where only answers are lent, none is there for the service (contract program-seats §34).
    webSurfaces: (running, at) => (answersOnly() ? {} : webHeartbeat({ store, runner: seatRunner, elsewhere: seatElsewhere, windows: (site, now) => surfaceWindows({ store, allowances: planAllowances }, site, now) }, running, at)),
    limits: seatLimits,
    publish: seatPublish,
    file: BRIDGE_AUTH_FILE,
    record: (event) => registry.record(event),
    noteLost: (detail) => registry.noteBridgeLost(detail),
    catalogs: () => store.seatCatalogs(),
    // Card P1c: only the holder of a site lists it drivable.
    drivable: (stored) => !answersOnly() && seatDrivable(stored) && !(stored && seatElsewhere(stored.site)),
    // Card GR1: a restarted node says nothing of its web seats (a few seconds) until it has read its own holds, not "not drivable".
    holdsDecided: () => Object.values(SEAT_IDENTITY).every((identity) => registry.holds?.decided(identity) ?? true),
    // Busy while a seat turn or a make holds the browser (our heartbeat entry, contract 1f4df0b).
    // Card b1: busy while a turn not taken from the bridge (or a make) holds the runner; the bridge's own wait.
    busy: () => seatRunner.busyLocally || bmoretgif.status.running,
    chromeRunning,
    version,
    build,
    turnsToday: () => seatRunner.turnsToday(),
    taking: () => configStore.current.config.seats?.bridge?.take_requests ?? false,
    // Card h2: whether the driver can run, for the heartbeat.
    driver: () => seatRunner.driverState(),
    code: (running) => codeHeartbeat(seatRunner, running && takesSeats()),
    speech: (running) => speechRunner.heartbeat(running && takesSeats()),
  });
  // Card P4: the bridge's beat does spend, the sealer and the profile on the mini only; another node that holds `job-payments` does them here.
  if (!isMini(nodeName)) {
    const beat = new PaymentsBeat({ job: paymentsJob, session: () => bridge.session(), spend, sealer, profile: paymentsProfile, record: (event) => registry.record(event) });
    setInterval(() => void beat.tick().catch(() => undefined), 60_000).unref();
  }
  const peerReader = new HoldsStore(() => bridge.session(), sawHeartbeat);
  peerHeartbeat = (node) => peerReader.heartbeat(node);
  beatForShares = () => void bridge.beatNow().catch(() => undefined);
  // Card P4: hermes on a node that does not run payments takes the plan credit its holder read, and the holder counts every node's use.
  const planCreditFollower = new PlanCreditFollower({
    wanted: () => programs.surfaces().includes("hermes") && (paymentsJob.governed() ? paymentsJob.blocked() !== null : !doesUnshared(configStore.current.config)),
    session: () => bridge.session(),
    store,
    record: (event) => registry.record(event),
  });
  setInterval(() => {
    void planCreditFollower.tick().catch(() => undefined);
    if (configStore.current.config.holds.enabled && pageAllowed(configStore.current.config.payments?.pages, PLAN_CREDIT_PAGE_ID) && !paymentsJob.blocked()) void peerHermes.tick().catch(() => undefined);
  }, 60_000).unref();
  // Card R1 (contract multi-node §11): one holder per paced identity. Off unless `holds.enabled`; then the registry has no hold, no pacer a gate, and no
  // request is held back. The bridge's own Firestore client does the reads and the compare-and-set writes.
  let videoHold: VideoHold | null = null;
  let holds: Holds | null = null;
  // Card P3b: set once the `ia_borrow` runner is built, further down.
  let iaBorrowBusy = (): boolean => false;
  // Card R1j: a hand-back waits while a video download is running or queued, or a `home_job` child is running here (set where those routes are made).
  let videoBusy = (): boolean => false;
  let homeJobBusy = (): boolean => false;
  // Card R1g: a mark left by the restart that started this daemon is not for its stop.
  clearRestartMark(restartMarkFile(DATA_DIR));
  // Card NU2: whatever this computer is called, and again when a change of the settings brings it about; once each.
  let aloneSaid: string | null = null;
  const sayAlone = (): void => {
    const alone = onlyComputerWords(configStore.current.config);
    if (alone !== null && alone !== aloneSaid) registry.record({ level: "warn", type: "holds.node_check", msg: `only_computer: ${alone}` });
    aloneSaid = alone;
  };
  sayAlone();
  configStore.on("change", sayAlone);
  // Card JX1: what the installer would refuse on a node that is not the mini is said once at the start as a warning each (the daemon starts anyway).
  // Card TM2: a config without its `node:` line is judged here as a machine that is not the mini (nodeNamed), and says so on the dashboard once; the daemon starts all the same.
  if (nodeName !== "mini" || configStore.current.config.nodeNamed === false) {
    for (const problem of nodeCheck(configStore.current.config, { running: true }).refusals) registry.record({ level: "warn", type: "holds.node_check", msg: problem });
    registry.noteNodeMissing(nodeMissingWords(configStore.current.config));
  }
  // Card TM2: the same of the list form of `holds.peers` on the mini, which the installer's check does not judge (a named node's check above already says it).
  else {
    const listed = peersListWords(configStore.current.config);
    if (listed) registry.record({ level: "warn", type: "holds.node_check", msg: `holds.peers: ${listed}` });
  }
  if (configStore.current.config.holds.enabled) {
    // Card HB2: a page's run (`job-front-page`, `job-localnews`, any further page) and the payments job's page reads are not cut by a hand-back.
    // Card HB4: nor is a page handed over before its run is published and its state written.
    // Card BT1: nor is the readings job, while a battery run is going (handbackCapMs gives it the time).
    // Card PC1: nor are payments, while an answer is being made or before what the owner said or set is in the job's state.
    const jobBusy = jobBusyHook({ states: () => jobStates, pages: frontPages, paymentsReading: () => paygPages.busy, paymentsAnswering: () => paymentsChat.busy, readingSite: () => seatReader.reading, batteryRunning: () => battery.running });
    const holdsStore = new HoldsStore(() => bridge.session(), sawHeartbeat);
    const holdState = new RegistryHoldState({ registry, video: () => videoHold, busy: (identity) => (identity === "iarchive" && iaBorrowBusy()) || (identity === ABCD_VIDEO && videoBusy()) || (identity === HOME_ARCHIVE && homeJobBusy()) || (Object.values(SEAT_IDENTITY).includes(identity) && seatRunner.busy) || jobBusy(identity) });
    // Card WL2: the walls taken in before a copy was marked get their mark, once, where it is certain whose they are.
    holdState.markOldCopies();
    // Card KB1: what this node has not checked since it came back from a long absence.
    unchecked = new Unchecked({
      file: join(DATA_DIR, "last-beat.json"),
      candidates: () =>
        configStore.current.config.holds.identities.filter((id) => {
          const profile = registry.profile(id);
          return holdState.siteProfile(id) && profile?.class === "subs" && Boolean(profile.keepalive) && !profile.refresh && !registry.firstSignInWaits(id);
        }),
      visited: (id) => {
        const row = store.keepalive(id);
        return { at: row.last_at === null ? null : Date.parse(row.last_at), result: row.last_result };
      },
      blocked: (id, now) => holds?.checkBlocked(id, now) ?? (store.openChallenges(id).length > 0 ? "a wall is open here" : store.quietUntil() !== null ? "quiet mode is on" : null),
      record: (event) => registry.record(event),
    });
    registry.unchecked = unchecked;
    holds = new Holds({
      unchecked: () => unchecked!.ids(),
      node: nodeName,
      store: holdsStore,
      state: holdState,
      identities: () => configStore.current.config.holds.identities,
      handbackCapMs: (identity) => handbackCapMs(identity, seatReader.reading),
      handbackCountsFrom: (identity) => handbackCountsFrom(identity, (site) => seatReader.endedAt(site)),
      prefer: () => configStore.current.config.holds.prefer,
      peers: () => configStore.current.config.holds.peers,
      ready: () => holdsStore.ready(),
      record: (event) => registry.record(event),
      notePrefer: (peer, words) => registry.notePrefer(peer, words),
      log: (msg, fields) => logger.warn(fields, msg),
    });
    registry.setHolds(holds);
    holdsHeartbeat = () => holds!.heartbeatFields();
    holds.start();
    // Card J1d: each job's control state, written by its holder and read once by a node taking it over; off unless `holds.jobs_state`.
    jobStates = new JobStates({
      node: nodeName,
      session: () => bridge.session(),
      holds: () => holds,
      enabled: () => configStore.current.config.holds.jobs_state,
      adapters: () => {
        const list: (JobAdapter | null)[] = [feedsAdapter({ store, config: () => configStore.current.config }), bmoretgifAdapter({ store })];
        for (const entry of frontPages.entries()) {
          list.push(pageAdapter({ entry: () => frontPages.entries().find((e) => e.id === entry.id) ?? null, parts: () => frontPages.page(entry.id), store, taste: tasteSampler }));
        }
        // A node with no `payments` block has nothing to say of it, and must not write over what a holder that has one left.
        if (configStore.current.config.payments) list.push(paymentsAdapter({ store, carried, copies: keyCopies, chat: { record: (event) => registry.record(event), own: () => doesUnshared(configStore.current.config) }, envChecks: () => payments.envChecks(), allowances: () => Object.fromEntries(Object.entries(programs.heartbeat()).map(([surface, state]) => [surface, state.allowance])) }));
        if (configStore.current.config.seats) list.push(seatsReadingAdapter({
          store,
          gate: seatsReading,
          // Card CT1: each site's newest catalog goes with the job.
          carry: {
            node: () => nodeName,
            store,
            tables: () => {
              const seats = configStore.current.config.seats;
              return seats ? { ...seatRows(seats), levels: levelTable(seats) } : {};
            },
            onStored: seatStored,
            record: (event) => registry.record(event),
          },
          // Card BT1: and the hermes battery's figures.
          battery: { store, record: (event) => registry.record(event), listed: () => new Set((programs.catalog("hermes")?.models ?? []).map((m) => m.id)) },
          staleAfterMs: () => (configStore.current.config.seats?.read_every_days ?? 1) * 2 * 24 * 3_600_000 }));
        return list.filter((a): a is JobAdapter => a !== null).map((a) => failing.carriedBy(a));
      },
      record: (event) => registry.record(event),
    });
    jobStates.start();
    // Card BT1: where this node does not measure, what the one that does has measured is read, once an hour.
    batteryFollower = new BatteryFollower({ node: nodeName, wanted: () => configStore.current.config.holds.jobs_state && programs.surfaces().includes("hermes"), blocked: hooks.battery, session: () => bridge.session(), store, record: (event) => registry.record(event) });
    batteryFollower.start();
  }
  // The daemon's own folder rights, as its last probe read them (card a1, plans f41863a, 94d0331); null until it answers.
  let seatFolders: { read: string; trash: string } | null = null;
  // Card u2 (plan 65e29de): the folder of fetched files a turn that died left, removed at start, before any turn.
  sweepFiles();
  // Card x1: the references the handoff extension in the owner's Chrome fetches a turn's files by.
  const handoffs = new Handoffs();
  // The same extension's line for the turns it works itself (config `seats.page_driver`).
  const pageLine: PageLine = new PageLine(() => Boolean(configStore.current.config.seats?.page_driver.length) || configStore.current.config.seats?.speech !== undefined || configStore.current.config.payments?.pages_code === true || Boolean(configStore.current.config.ask?.in_chrome?.length) || chromeAccounts.asking);
  // A text read aloud on Google AI Studio's page (config `seats.speech`, off by default), in the same queue as every other use of the owner's Chrome.
  const speechRunner = new SpeechRunner({ line: pageLine, store, config: () => configStore.current.config.seats?.speech ?? null, exclusive: (job) => browse.exclusive(job), chromeRunning, record: (event) => registry.record(event) });
  // The owner's own prompts, three trial days, once they start it on this computer; it waits its turn at the browser as a seat's turn does.
  const promptReads = new PromptReads({
    line: pageLine,
    exclusive: (job) => browse.exclusive(job),
    folder: promptFolder(),
    ownTurns: (since) => store.seatTurns(2_000).filter((turn) => turn.startedAt >= since.toISOString()),
    record: (event) => registry.record(event),
  });
  setInterval(() => void promptReads.tick().catch((error: Error) => registry.record({ level: "warn", type: "seat.prompt_read", msg: `the reading of the owner's prompts failed: ${error.name}` })), 60_000).unref();
  // Which accounts the owner's Chromes here are signed in to (contract proposals/chrome-accounts.md).
  const chromeAccounts: ChromeAccounts = new ChromeAccounts({ file: join(DATA_DIR, "chrome-accounts.json"), node: () => configStore.current.config.node, owner: () => bridge.session()?.owner ?? null, present: () => (pageLine.unnamed ? [] : pageLine.chromes), record: (event) => registry.record(event) });
  // The extension's folder, where a person had one made: it gets this version's files, and the extension there loads itself again. None is made here.
  const extensionFolder = new ExtensionFolder({ port: () => configStore.current.config.daemon.port, connected: () => pageLine.present });
  try {
    extensionFolder.refresh();
  } catch (error) {
    registry.record({ level: "warn", type: "extension.not_refreshed", msg: `the extension's folder ${extensionFolder.folder} couldn't be brought up to date: ${(error as Error).name}` });
  }
  const accountsWatch = new AccountsWatch({
    accounts: chromeAccounts,
    line: pageLine,
    store,
    looks: (site) => hasWebSeats(nodeName, configStore.current.config.seats) && !store.seatSiteHolds().some((hold) => hold.site === site && hold.kind !== "signed_out"),
    // A question for a site comes by the pairing alone. A new installation has none, and opens nobody's AI sites unasked.
    used: () => bridge.session() !== null,
    takeLane: (site, until) => seatRunner.takeLane(site, until),
    // One look alone counts as a reading's: a second one agrees before the owner is told.
    sawSignIn: (site, sight) => sawSignIn(site, sight, "reading"),
    note: (site, row) => registry.noteSeatSignedOut(`account:${site}`, row),
    peers: async () => new Map(await Promise.all(peerNodes(configStore.current.config.holds.peers).filter((peer) => peer !== configStore.current.config.node).map(async (peer) => [peer, await peerHeartbeats.heartbeat(peer)] as const))),
    node: () => configStore.current.config.node,
    record: (event) => registry.record(event),
  });
  pageLine.watch = { looks: (chrome) => accountsWatch.looks(chrome), takes: (id, lane) => chromeAccounts.takes(id, lane) };
  setInterval(() => void accountsWatch.tick().catch(() => undefined), 60_000).unref();
  const seatRunner: SeatRunner = new SeatRunner({
    accounts: chromeAccounts,
    reading: () => seatReader.busy,
    underWay: (label) => registry.underWay(label),
    lines: seatLines,
    elsewhere: seatElsewhere,
    peerHolds: seatPeerHolds,
    // Card P1d (§14.2a, ruling 3): the hold's document written now with what is open or owed, before a long start is answered or a switch is clicked.
    carry: async (site, turnStart) => {
      if ((await registry.holds?.writeNow(SEAT_IDENTITY[site], turnStart ? { spaced: true } : {})) === false) throw new Error("the document was not written");
    },
    platform: process.platform,
    handoff: handoffs,
    pageLine,
    store,
    config: () => configStore.current.config.seats,
    // Card u2 (plan 65e29de): a request's file, one GET from bloomwinnow's outbox.
    fetchFileTo: (requestId, claim, dest, ceiling) => bridge.downloadTo(requestId, claim, dest, ceiling),
    // Card k5: the browse runner's own call, for putting back a switch a turn left off.
    browseOnce: (request) => browse.run(request),
    // Card b1: the heartbeat written as a turn of our own takes and releases the runner.
    onBusyChange: () => void bridge.beatNow(),
    // Front door card F3: a site's sign-in, usage limit or check, kept so placement passes it over.
    ended: (request, answer) => noteSeatEnding(store, (event) => registry.record(event), request, answer),
    exclusive: (job) => browse.exclusive(job),
    queued: () => browse.held,
    makeRunning: () => bmoretgif.status.running,
    pasteboard: hostPasteboard(undefined, process.platform),
    // Card w2a: the folder a local probe arms a structure read in (a file only this machine's sessions can make).
    probeDir: () => join(DATA_DIR, "probe"),
    record: (event) => registry.record(event),
    noteRestore: (site, left) => registry.noteSeatRestore(site, left),
    // A turn's own tools read changes a mode's `refusing` (card x7): pushed as a reading's catalog is.
    onStored: seatStored,
    noteTools: (site, labels, chat) => registry.noteSeatTools(site, labels, chat),
    noteTabsLeft: (site, count, why) => registry.noteTabsLeft(site, count, why),
    // A site's image, by its download control, from the owner's download folder (card a1).
    downloadsReady: () => seatFolders?.read === "ok",
    downloads: (since, opts) => takeFile({ dir: downloadsDir(configStore.current.config.seats?.downloads_dir, process.platform), platform: process.platform, trash: trashPlaces(process.platform).trash, ...(trashPlaces(process.platform).info ? { trashInfo: trashPlaces(process.platform).info! } : {}), note: (what, detail) => registry.noteSeatFolder(what, detail) }, since, opts),
    table: () => {
      const seats = configStore.current.config.seats;
      return seats ? seatRows(seats).rows : [];
    },
    // Twice running, a selection not shown: the site's own reading, when nothing stops one (plan 1f9dca0).
    askReading: (site) => void seatReader.start([site]),
    // Card SO1: a turn that ended at the sign-in page, or one that was answered.
    sawSignIn: (site, sight) => sawSignIn(site, sight, "turn"),
  });
  // Card k5 (plan b178424): a switch a turn left off when the daemon stopped, put back at start; any failure keeps its
  // mark, and the site's next turn or reading tries again.
  void seatRunner.restoreSwitches().catch(() => undefined);

  // Front door card F3: a seat request with candidates is placed (src/seats/front-door.ts over src/programs/placement.ts).
  const seatPlacement = webPlacement({
    store,
    groups: groupsOn,
    runner: seatRunner,
    makeRunning: () => bmoretgif.status.running,
    chromeRunning,
    windows: (site, now) => surfaceWindows({ store, allowances: planAllowances }, site, now),
    table: () => {
      const seats = configStore.current.config.seats;
      return seats ? seatRows(seats).rows : [];
    },
    levels: () => {
      const seats = configStore.current.config.seats;
      return seats ? levelTable(seats) : {};
    },
    turn: (request) => seatRunner.turn(request),
    record: (event) => registry.record(event),
  });

  void bridge.start();
  registry.quietPeers.start();
  nodeKeys.start();
  joining.start();
  keyCopies.start();
  // Whether this process may list the download folder and write the Trash (plan a330465): a launchd agent's rights are
  // its own, not a shell's. Said once in the log; a refusal shows again as a row on the first picture turn.
  // Off the startup path (plan f41863a): run after the daemon is up, awaited by nothing, logged when it answers or blocks.
  // Kept (plan 94d0331): while it reads blocked or refused, no turn tries the download step, and the row says why.
  // Card L3c: gated to a Mac inside (src/seats/folder-probe.ts); a Linux node records nothing and says so once.
  scheduleFolderProbe({
    platform: process.platform,
    webSeats: hasWebSeats(nodeName, configStore.current.config.seats),
    seats: configStore.current.config.seats,
    probe: (dir) => probeFolders(dir, trashPlaces(process.platform).trash, undefined, trashPlaces(process.platform).info),
    folder: (configured) => downloadsDir(configured, process.platform),
    note: (detail) => registry.noteSeatFolder("read", detail),
    answered: (answer) => {
      seatFolders = answer;
      logger.info({ seatFolders: answer }, "seat folders");
    },
    skipped: () => logger.info({ platform: process.platform }, "no seat folder probe on this platform"),
  });
  // A reload that changes a site's limits pushes that site's catalog with them (card e1), no reading needed; card a1:
  // its agentic mode or its levels too, and the levels' alert is judged again.
  const publishedOf = (site: string) => {
    const rules = seatPublish();
    return JSON.stringify({ limits: (seatLimits() as Record<string, unknown>)[site] ?? null, agentic: rules.agentic?.[site as keyof typeof rules.agentic] ?? null, levels: rules.levels?.[site as keyof typeof rules.levels] ?? null });
  };
  const publishedBefore = new Map(store.seatCatalogs().map((stored) => [stored.site, publishedOf(stored.site)]));
  configStore.on("change", () => {
    checkLevels();
    for (const stored of store.seatCatalogs()) {
      const now = publishedOf(stored.site);
      if (publishedBefore.get(stored.site) !== now) void bridge.pushCatalog(stored);
      publishedBefore.set(stored.site, now);
    }
  });
  // Card a1, at start: the levels' alert judged once, and a configured agentic mode the stored catalog does not hold
  // said once (it is not marked).
  checkLevels();
  // Card QT1, at start: the rows each site's last reading named, standing again while their 14 days last.
  for (const stored of store.seatCatalogs()) {
    const last = store.eventsOfType("seat.rows", { since: rowsSince(new Date()), like: `${stored.site}: rows %`, limit: 1 })[0];
    const doc = last ? parseRows(stored.site, last.msg) : null;
    registry.noteSeatRows(stored.site, rowsStanding(stored.site, doc));
  }
  for (const [site, id] of Object.entries(seatPublish().agentic ?? {})) {
    const stored = store.seatCatalogs().find((s) => s.site === site);
    if (stored && !stored.catalog.modes.some((m) => m.id === id)) registry.record({ level: "warn", type: "seat.agentic_unheld", msg: `${site}: seats.agentic names its ${id} mode, which its stored catalog does not hold; no mode is marked` });
  }
  // bloomwinnow's seat requests (card t1, commit 4): found by a poll while paired and the owner's Chrome runs.
  const seatRequests = new SeatRequests({
    elsewhere: seatElsewhere,
    peerHolds: seatPeerHolds,
    session: () => bridge.session(),
    taking: takesSeats,
    busy: () => laneBusy({ runner: seatRunner, makeRunning: () => bmoretgif.status.running }) || browse.held,
    chromeRunning,
    turn: (request) => (request.candidates ? seatPlacement.place(request) : seatRunner.turn(request)),
    // Card EA1: the page is put back after an answer that has gone out; nothing more is taken until the runner is free.
    puttingBack: () => seatRunner.puttingBack,
    lanes: () => pageLine.lanes,
    laneOf: (request) => seatRunner.laneOf(request),
    siteBusy: (site) => seatRunner.siteBusy(site),
    upload: (requestId, n, file) => bridge.upload(requestId, n, file),
    refresh: () => bridge.refreshToken(),
    record: (event) => registry.record(event),
    // Card b2: a long start its caller never got is let go, freeing its site's slot.
    undelivered: (run) => seatRunner.letGoUndelivered(run),
    leases,
    // Card P1d (§14.2a): a check addressed to a node that is gone is answered by the holder of the run's site, if it has the run.
    nodeGone: async (node) => heartbeatGone(await peerHeartbeats.heartbeat(node), Date.now()),
    runSite: (run) => {
      const row = store.seatRun(run);
      return row && (row.state === "running" || row.state === "timeout") ? row.site : null;
    },
  });
  seatRequests.start();
  // Front door card F2: a request with candidates is placed (src/programs/placement.ts); every turn is counted by surface at this one door.
  const programLoad = new SurfaceLoad();
  const programTurn = (request: ProgramRequest) => programLoad.track(request.surface, () => (request.answersOnly ? ask.fromCloud(request, (held) => programs.turn(held)) : programs.turn(request)));
  const placement = new Placement({
    on: (site) => (lentSurfaces() as string[]).includes(site),
    state: (site) => programs.heartbeat()[site] ?? null,
    catalog: (site) => programs.catalog(site as ProgramSurface),
    busy: (site) => programLoad.busy(site, programs.catalog(site as ProgramSurface)?.parallel ?? 2, programs.capacity().total),
    defaultModel: (site) => defaultPick.pick(site),
    turn: programTurn,
    store,
    groups: groupsOn,
    record: (event) => registry.record(event),
  });
  // The programs' own poll: the same requests documents, a program surface's only, and no Chrome needed.
  const others = new Others({
    nodes: () => otherComputers(configStore.current.config),
    heartbeat: (node) => peerHeartbeats.heartbeat(node),
  });
  programRequests = new ProgramRequests({
    underWay: (label) => registry.underWay(label),
    restartWaits: () => registry.restartWaits(),
    maySkipPermissions: () => configStore.current.config.programs?.cloud_may_skip_permissions === true,
    session: () => bridge.session(),
    taking: () => configStore.current.config.seats?.bridge?.take_requests ?? false,
    answersOnly,
    lentTools: ASK_ORDER.flatMap((row) => row.tools),
    surfaces: () => lentSurfaces(),
    maxInFlight: () => programs.capacity().total * 2,
    answers: () => programs.answersRequests().filter((surface) => lentSurfaces().includes(surface)),
    atOnce: () => programs.capacity().total,
    takesLast: () => configStore.current.config.programs?.take_last === true,
    others: () => others.list(),
    turn: (request) => (request.candidates ? placement.place(request) : programTurn(request)),
    upload: (requestId, n, file) => bridge.upload(requestId, n, file),
    refresh: () => bridge.refreshToken(),
    record: (event) => registry.record(event),
    leases,
  });
  programRequests.start();
  // Card N1 (§10.5): a request more than 60 s past its lease is answered node_lost; one with no lease is never touched.
  new NodeLostSweep({ session: () => bridge.session(), taking: () => configStore.current.config.seats?.bridge?.take_requests ?? false, record: (event) => registry.record(event) }).start();

  // Card NU6: codex's tools are compared with ours once a version, soon after the start and after an update, so nobody's question waits for it.
  const codexTools = new CodexToolCheck({
    binary: () => {
      if (!programs.surfaces().includes("codex") || !(configStore.current.config.ask?.order ?? ["codex"]).includes("codex")) return null;
      const binary = programs.binary("codex");
      return existsSync(binary) ? binary : null;
    },
    model: () => defaultPick.pick("codex"),
    version: (binary) => execVersion(binary, { env: buildChildEnv(process.env).env, cwd: DATA_DIR, timeoutMs: 5_000 }),
    read: ({ binary, model }) => readCodexTools({ binary, model, env: process.env, root: join(DATA_DIR, "program-work"), box: boxWay() }),
    file: join(DATA_DIR, "codex-tools.json"),
    record: (event) => registry.record(event),
  });
  // Card NU8: and the line a page is sorted with, which has no tool and holds the answer to its form.
  const codexSorts = new CodexToolCheck({
    turn: "sealed",
    binary: () => {
      if (!programs.surfaces().includes("codex") || !(configStore.current.config.front_page || configStore.current.config.bmoretgif)) return null;
      const binary = programs.binary("codex");
      return existsSync(binary) ? binary : null;
    },
    model: () => configStore.current.config.front_page?.sorting?.models?.codex ?? SORT_ROWS.codex.model ?? undefined,
    version: (binary) => execVersion(binary, { env: buildChildEnv(process.env).env, cwd: DATA_DIR, timeoutMs: 5_000 }),
    read: ({ binary, model }) => readCodexTools({ binary, model, turn: "sealed", env: process.env, root: join(DATA_DIR, "program-work") }),
    file: join(DATA_DIR, "codex-sorting.json"),
    record: (event) => registry.record(event),
  });
  // Card NU9: and whether what a new version of Claude Code opens still goes through the gate.
  const claudeGate = new ClaudeGateCheck({
    binary: () => {
      if (!programs.surfaces().includes("claude-code") || !(configStore.current.config.ask?.order ?? ["claude-code"]).includes("claude-code")) return null;
      const binary = programs.binary("claude-code");
      return existsSync(binary) ? binary : null;
    },
    model: () => defaultPick.pick("claude-code"),
    version: (binary) => execVersion(binary, { env: buildChildEnv(process.env).env, cwd: DATA_DIR, timeoutMs: 5_000 }),
    read: ({ binary, model }) => readClaudeGate({ binary, model, env: process.env, root: join(DATA_DIR, "program-work") }),
    file: join(DATA_DIR, "claude-gate.json"),
    record: (event) => registry.record(event),
  });
  // And OpenCode's: it is asked only once its version has shown that a question reaches no file of this computer.
  const opencodeLook = new OpencodeToolCheck({
    binary: () => {
      if (!programs.surfaces().includes("opencode") || !(configStore.current.config.ask?.order ?? ["opencode"]).includes("opencode")) return null;
      const binary = programs.binary("opencode");
      return existsSync(binary) ? binary : null;
    },
    model: () => defaultPick.pick("opencode"),
    version: (binary) => execVersion(binary, { env: buildChildEnv(process.env).env, cwd: DATA_DIR, timeoutMs: 5_000 }),
    read: ({ binary, model }) => readOpencodeTools({ binary, model, env: process.env, root: join(DATA_DIR, "program-work") }),
    file: join(DATA_DIR, "opencode-tools.json"),
    record: (event) => registry.record(event),
  });
  const versions = () => void Promise.all([codexTools.now(), codexSorts.now(), claudeGate.now(), searchGate.now(), opencodeLook.now()]).catch(() => undefined);
  versions();
  setInterval(versions, 10 * 60_000).unref();
  // Whether somebody is signed in to the programs Ask would use: looked at when its page or a question comes, by exit code alone.
  const signIn = new SignInLook({
    binary: (surface) => {
      const binary = programs.binary(surface);
      return existsSync(binary) ? binary : null;
    },
    run: (binary, args, surface) => exitCode(binary, args, { source: process.env, configDirNames: CONFIG_DIR_NAMES[surface as keyof typeof CONFIG_DIR_NAMES] ?? [], cwd: join(DATA_DIR, "program-work") }),
  });
  // The two steps before a first answer, for somebody who opens no terminal: on their press, by the lines the page would have them type.
  const setUp = new ProgramSetUp({
    binary: (surface) => {
      const binary = programs.binary(surface);
      return existsSync(binary) ? binary : null;
    },
    run: (file, args, step, timeoutMs) => runStep(file, args, timeoutMs, { source: process.env, configDirNames: CONFIG_DIR_NAMES[step.program as keyof typeof CONFIG_DIR_NAMES] ?? [], cwd: join(DATA_DIR, "program-work") }),
    after: (surface) => {
      signIn.forget(surface);
      versions();
    },
    record: (event) => registry.record(event),
  });
  // The AI sites of the owner's own Chrome that a question typed here may go to, once they turned one on.
  const inChrome = new AskInChrome({
    config: () => configStore.current.config.ask,
    line: pageLine,
    accounts: chromeAccounts,
    store,
    runner: seatRunner,
    elsewhere: seatElsewhere,
    write: (site, on) => writeAskSite(configStore, site, on),
    noteTabsLeft: (site, count, why) => registry.noteTabsLeft(site, count, why),
    record: (event) => registry.record(event),
  });
  const ask = new AskService({ config: () => configStore.current.config.ask, programs, codexTools, claudeGate, opencodeLook, signIn, setUp, inChrome });
  asker = ask;
  const sorter = new ProgramSorter({
    ask: () => configStore.current.config.ask,
    block: () => configStore.current.config.front_page ?? null,
    programs,
    codexTools: codexSorts,
    claudeGate,
    signIn,
    asking: () => ask.asking,
    waiting: () => ask.waiting,
    file: join(DATA_DIR, "front-page-sorting.json"),
  });
  bmoretgifPlans = new PlanModels({ ask: () => configStore.current.config.ask, programs, codexTools: codexSorts, claudeGate, signIn, asking: () => ask.asking });
  // Card NU5: the shared page's codes. Signs in nowhere and calls nothing until somebody has typed one on this computer.
  const home = new HomeService({ page: () => configStore.current.config.home?.page ?? null, ask, dir: CONFIG_DIR, record: (event) => registry.record(event), notify: (title, body) => void registry.notify(null, { title, body, url: registry.dashboardUrl }), leaving: () => programs.turns.giveBack() });
  homeTurns = home.turns;
  void home.start();

  const app = buildApp({
    browse,
    ask,
    home,
    tailscale: new TailscaleSetup({
      port: () => configStore.current.config.daemon.port,
      owner: () => configStore.current.config.daemon.ui_identity.tailscale_user,
      writeOwner: (login) => writeOwner(configStore, login),
      newest: (type) => store.newestEvent(type, { since: "1970-01-01T00:00:00.000Z" }),
      record: (event) => registry.record(event),
    }),
    // A place added from the page (docs/first-place.md).
    places: daemonPlaces(configStore, registry),
    bridge,
    nodeKeys,
    computers: programs.turns,
    joining: { it: joining, devices, sent: (id) => heldKeys.namesSentTo(id).map((name) => keyCopies.rows().find((row) => row.id === accountIdOf(name))?.label ?? name) },
    lostComputers,
    // Card TH1: what this machine lacks, from what the daemon already holds in memory and in the store; it asks nothing of a site, a peer, the key store or the bridge.
    thisMachine: () => {
      const config = configStore.current.config;
      const status = registry.status();
      const logins = programs.logins();
      const look = nodeKeys.look();
      return lookAtMachine({
        now: Date.now(),
        config,
        keys: { here: look.here, at: look.at, store: look.store },
        gogClient: existsSync(gogClient()),
        profiles: profileFacts(config, status.profiles, store),
        programs: programs.surfaces().map((surface) => ({
          surface,
          found: logins[surface] !== undefined,
          signedOut: store.programSurface(surface) === null || logins[surface] === undefined ? null : logins[surface]!.signedOut,
          // The time of the look (in memory, `#logins`), else the store's: its `updatedAt` is only the last change.
          lookedAt: [store.programSurface(surface)?.updatedAt ?? null, programs.loginLookedAt(surface) === null ? null : new Date(programs.loginLookedAt(surface)!).toISOString()].filter((at): at is string => at !== null).sort().at(-1) ?? null,
          since: logins[surface]?.since ?? null,
          proofAt: programProofAt(store, surface),
        })),
        routeProfiles: routeProfiles(),
        webSeats: hasWebSeats(nodeName, config.seats),
        // Only this machine's own: the catalog is written by this node's own readings and turns into this node's own store, and the sign-out by its own watch.
        seats: SEAT_SITES.map((site) => {
          const out = signedOutWatch?.look(site) ?? null;
          const kept = store.seatCatalog(site);
          return {
            site,
            signedOut: out !== null,
            since: out ? new Date(out.since).toISOString() : null,
            lastAt: out ? new Date(out.lastAt).toISOString() : null,
            readAt: kept?.readAt ?? null,
            refused: kept?.refused != null,
          };
        }),
        pages: store.paygPageStates().map((row) => ({ pageId: row.pageId, lastAt: row.lastAt, code: row.code, node: row.node })),
        accounts: keyCopies.rows().map((row) => ({ id: row.id, label: row.label, state: row.state })),
        paired: bridge.session() !== null,
        chromeFound: (() => {
          try {
            findChrome(config.chrome_binary ?? undefined);
            return true;
          } catch {
            return false;
          }
        })(),
        windows: windowless?.state() ?? null,
        extension: (() => {
          const seen = registry.extensionLook();
          // A seat reading is a turn that reached the extension: the newest of them counts as reaching it.
          const read = SEAT_SITES.map((site) => store.seatCatalog(site)?.readAt ?? null).filter((at): at is string => at !== null).sort().at(-1) ?? null;
          return { ...seen, reachedAt: [seen.reachedAt, read].filter((at): at is string => at !== null).sort().at(-1) ?? null };
        })(),
        // Every hold this node governs (profiles, `seat-*`, `job-*`): the node that has it now, where it is another's and still running.
        heldBy: Object.fromEntries(config.holds.identities.flatMap((identity) => { const doc = registry.holds?.livingHolderDocument(identity); return doc ? [[identity, doc.holder]] : []; })),
        heldBasis: "holds" as const,
        attention: status.attention.map((item) => ({ id: item.id, profile: item.profile, since: item.since })),
        failing: status.not_working.map((item) => ({ kind: item.kind, name: item.name })),
        // What each other node last said it governs (its heartbeat, read once a minute; a silent node keeps its last list).
        peers: (registry.holds?.peerGoverns() ?? []).map((peer) => ({ node: peer.node, names: peer.names, at: peer.at === null ? null : new Date(peer.at).toISOString() })),
      });
    },
    peerNodes: peerLine,
    accounts: accountsWatch,
    extension: extensionFolder,
    archiveLook: makeOneLook({
      archive: registry.homeArchive,
      worker: () => !!configStore.current.config.home_archive?.job,
      lookedSince: (since) => store.eventsOfType(LOOKED, { since, limit: 1 }).length > 0,
      record: (event) => registry.record(event),
    }),
    archiveResume: makeResume({
      archive: registry.homeArchive,
      resumedSince: (since) => store.eventsOfType(RESUMED, { since, limit: 1 }).length > 0,
      record: (event) => registry.record(event),
    }),
    gateCheck: makeGateCheck({
      worker: () => configStore.current.config.home_archive?.job?.child ?? null,
      secrets: (names) => new SecretResolver().resolveAll(Object.fromEntries(names.map((name) => [name, `env:${name}`])), new Set(names)),
    }),
    // Cards P1 and P2: pay-per-use keys in the Keychain (service onebrowser.payg), their rows in the store; the page's view.
    payments: { accounts: paygAccounts, view: payments, subscriptions: paygSubscriptions, interpreter: new Interpreter({ run: (request) => browse.run(request), record: (event) => registry.record(event) }), pages: paygPages, refresh: planRefresh, pagesDaily: () => pagesOn(configStore.current.config.payments?.pages),
      // Card PC1: who runs payments now, and its page's address where its heartbeat says one: the owner's page links to it.
      chatHolder: async () => {
        const holder = registry.holds?.holder(PAYMENTS_IDENTITY) ?? null;
        const node = holder !== null && holder !== configStore.current.config.node ? holder : null;
        return { node, url: node ? ((await peerLine.list().catch(() => [])).find((p) => p.node === node)?.url ?? null) : null };
      },
      chat: paymentsChat },
    handoffs,
    pageLine,
    promptLook: { line: pageLine, exclusive: (job) => browse.exclusive(job), folder: join(DATA_DIR, "prompt-look"), record: (event) => registry.record(event) },
    promptReads,
    seats: { reader: seatReader, store, runner: seatRunner, noteReading: (site, why) => registry.noteSeatReading(site, why), onStored: seatStored, readsHere: (site) => seatsReading.allows(site), chromeRunning, limits: seatLimits, publish: seatPublish },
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
    consumers: () => consumers,
    readingSessions,
    frontPage: frontPages.front().deps,
    pages: { list: () => frontPages.list(), page: (id) => frontPages.page(id)?.deps ?? null },
    bmoretgif: {
      registry,
      runner: bmoretgif,
      schedule: () => configStore.current.config.bmoretgif,
      jobBlocked: hooks.bmoretgif,
      dir: BMORETGIF_DIR,
      /**
       * Into the owner's Drive with gog's token; images re-encoded, when
       * they need it, with the bitsin re-encoder in the anonymous profile's Chrome.
       */
      /** Through its current preview, or one made first (plan 316f530): what is published is what was reviewed. */
      publish: async (friday) => {
        const { meta, published } = await publishThroughPreview(bmoretgifPreviews, friday);
        return { ...published, images: meta.images, imagesDropped: meta.imagesDropped, imageBytes: meta.imageBytes, issueHash: meta.issueHash, previewN: meta.n };
      },
      makePreview: (friday) => makePreview(bmoretgifPreviews, friday),
      /** Publish to the web (plan 5c7455f): the issue's own page's files, then the site built and deployed from this snapshot. */
      web: {
        publish: async (friday) => {
          const written = await bmoretgifSite.web(friday, () => store.bmoretgifPlacesWithCoordinates());
          const { version } = await deployWeb({ dir: BMORETGIF_DIR, snapshot: SOURCE_DIR, firebase: configStore.current.config.bmoretgif?.firebase_bin, site: configStore.current.config.bmoretgif?.site });
          return { ...written, version };
        },
        origin: () => configStore.current.config.bmoretgif?.site.origin ?? "",
      },
      site: bmoretgifSite,
      newsletters: (source, days) => newsletters(source, days, { config: () => configStore.current.config, store }),
      /** The editable stage: issue.json rewritten through the same files writer, and the twin a minute behind. */
      files: bmoretgifFiles,
      edited: (why = "edit") => bmoretgifMirror.publishSoon(why),
      sources: () => configStore.current.config.bmoretgif?.sources ?? [],
      mirror: (why) => void bmoretgifMirror.publish(why),
      distil: async () => distilNotes({ store, ask: bmoretgifAsk(bmoretgifPlan) }),
      /**
       * The standing seed (plan 4cb5e7e): the titles on the daemon's models, each venue link read once through anon
       * at the assembly's pace, places as a make looks them up, its titles and its rows as read kept beside the record.
       */
      seedStanding: (pdf, { write }) =>
        seedStandingRecord(pdf, { write }, {
          ask: bmoretgifAsk(bmoretgifPlan),
          read: (url) => readForAssembly(registry, "anon", url, PRIMARY_SETTLE),
          place: (name, address) => placeLookup(name, address, { store, config: () => configStore.current.config, secrets: frontPageSecrets }),
          store,
          titles: keptTitles(join(BMORETGIF_DIR, "standing", "titles.json")),
          // Every row as read, its drop with it (plan 1858926): written on each run, the dry run's too.
          record: recordFile(join(BMORETGIF_DIR, "standing", "record.json")),
        }),
      promptDeps: (friday) => cardPromptDeps({ registry, files: bmoretgifFiles, plan: bmoretgifPlan }, friday),
    },
    /**
     * M27's asset fetch, wired here because **the daemon is the only thing that
     * has the browsers.**
     *
     * Without this the item route answers 503 `no_fetcher` and every picture in
     * a mirrored article is a broken image — which is exactly what it did until
     * this line existed, and the reason it went unnoticed is that the route was
     * only ever exercised with an injected fetcher in tests. *A seam that is
     * only ever filled by a test is a seam that is empty in production.*
     *
     * The profile's own browser does the fetching: that is what makes a
     * paywalled asset resolve at all, since the mini is signed in and the
     * tablet is not.
     */
    readingFetch: async (profile, url, targetId) => {
      const cdp = registry.supervisor(profile)?.cdp;
      // No browser, or a session whose page we never recorded: nothing to fetch
      // through, and null is the route's "unavailable" rather than an error.
      if (!cdp || !targetId) return null;
      return fetchThroughProfile(cdp, url, targetId);
    },
    /**
     * M23's read path. The resize parameter is per feed and comes from config,
     * read at call time rather than captured, so a config reload is seen.
     */
    feeds: {
      ...store.feeds((feedUrl) => {
        for (const profile of configStore.current.config.profiles) {
          if (profile.class !== "subs") continue;
          for (const feed of profile.feeds) {
            if (feed.url === feedUrl) return feed.image_query_append;
          }
        }
        return undefined;
      }),
      status: () => feedScheduler.status(),
    },
  });

  const servers = await listenOn(app, bind.hosts, snapshot.config.daemon.port);
  logger.info({ port: snapshot.config.daemon.port }, "api listening; bringing the rest up");
  // Card S1: the steps after the server listens say their milliseconds, and the event loop's longest delay in the first two minutes is said once.
  const timing = createStartTiming(logger);
  const loopWatch = watchEventLoop(logger);

  /**
   * M23's feed poller starts once the server is listening: a poll that lands
   * before anything can read the result is work done for nobody, and the first
   * feed is due immediately.
   *
   * It places each feed's first poll thirty seconds after the last, so the
   * seven publishers are not asked in the same second and — the part that
   * outlives the first tick — feeds sharing an interval do not fire together
   * for ever afterwards.
   */
  timing.sync("feed scheduler start", () => feedScheduler.start());

  /**
   * M28's interception shell, assembled here because **this is the only place
   * that has all four pieces** — the session store the daemon's own routes use,
   * the reserved prefix from disk, a browser to drive, and the app to forward
   * our own routes to.
   *
   * Handed as four small capabilities rather than as the daemon: the shell
   * decides, navigates and forwards, and **cannot reach anything it was not
   * given.** That is what keeps *the interception layer may never make an
   * upstream request of its own* a property of the wiring rather than a promise.
   */
  const split = await timing.async("split dns", () => startSplitDns({
    settings: snapshot.config.daemon.split_dns,
    registry,
    bindAddress: bind.address,
    logger,
    shell: {
      sessions: readingSessions,
      prefix: readingPrefix(),
      open: async (profileId, url) => {
        const cdp = registry.supervisor(profileId)?.cdp;
        if (!cdp) throw new Error(`${profileId} has no browser to read with`);
        const targets = (await cdp.send("Target.getTargets")) as {
          targetInfos?: Array<{ targetId: string; type: string; title: string; url: string }>;
        };
        const watch = registry.watcher(profileId);
        const chosen = mostRecentlyNavigated(
          (targets.targetInfos ?? [])
            .filter((info) => info.type === "page")
            .map((info) => ({
              target_id: info.targetId,
              title: info.title,
              url: info.url,
              active: false,
            })),
          (targetId: string) => watch?.lastNavigatedAt(targetId) ?? 0,
        );
        if (!chosen) throw new Error(`${profileId} has no page to read in`);

        // The navigation M27 deferred, bounded by the client, then recorded.
        await navigateAndSettle({ cdp, targetId: chosen.target_id, url });
        const session = readingSessions.open(profileId);
        session.targetId = chosen.target_id;
        const recording = await startRecording({
          cdp,
          targetId: chosen.target_id,
          session,
          bundle: replayerBundle(),
          onDrainError: (error) =>
            logger.warn({ err: error, profile: profileId }, "a reading drain failed"),
        });
        readingSessions.attachRecording(session.id, recording);
        return session;
      },
      /**
       * Forwarded through the app's own dispatcher rather than a second HTTP
       * hop: **one set of routes, one set of guards**, and nothing here can
       * reach a route the app would not have served.
       */
      ownRoute: async (path, headers) => {
        // The daemon authenticates its own forward — see `throughShell`. The
        // tablet never has this token and never needs it.
        const answered = await app.inject({
          method: "GET",
          url: path,
          headers: { ...headers, authorization: `Bearer ${token}` },
        });
        return {
          status: answered.statusCode,
          contentType: answered.headers["content-type"]?.toString() ?? "application/octet-stream",
          body: answered.rawPayload,
        };
      },
      viewerHtml: (sessionId) => viewerFor(readingPage(), `/${readingPrefix()}`, sessionId),
      cookieFor: (sessionId) => {
        const session = readingSessions.get(sessionId);
        return session ? readingCookie(session.id, session.secret) : "";
      },
    },
  }));

  // Card L3a: the focus helper is a Swift program for the Mac's windows; elsewhere there is no keyboard to take and nothing to watch.
  if (process.platform === "darwin") {
    registry.startFocusMonitor(
      new FocusMonitor({
        onError: (error) =>
          logger.warn({ err: error }, "no focus monitor; build tools/focus to see when focus is taken"),
      }),
    );
  } else {
    logger.info({ platform: process.platform }, "no focus monitor on this platform");
  }

  // A previous daemon may have died leaving its Chrome behind, holding the CDP
  // ports and the profile directories. The match is on the onebrowser profile
  // root, so the owner's own Chrome is never a candidate.
  let leftoversUnread = false;
  const stale = await timing.async("stale chrome sweep", () =>
    sweepStaleAtStart((why) => {
      leftoversUnread = true;
      logger.warn({ why }, "could not look for Chrome processes left by a previous daemon; starting without that look");
    }));
  if (stale.length > 0) {
    logger.warn({ pids: stale }, "killed stale chrome processes from a previous daemon");
    registry.record({
      level: "warn",
      type: "chrome.stale_killed",
      msg: `killed ${stale.length} chrome process(es) left by a previous daemon`,
    });
  }

  // Chrome's code-sign clones nothing maps any more (the Cowork disk hand-off, 30 October 2026), off the start's path:
  // lsof over the folder takes a second or two, and a clone younger than ten minutes is left to whoever is starting.
  // Again after crashes, whose Chromes leave their clones behind: once, eleven minutes after the last of a run of them.
  const sweepClones = (after: string) =>
    removeLeftoverClones()
      .then((sweep) => {
        if (sweep.skipped) logger.info({ root: sweep.root, why: sweep.skipped }, "code-sign clones not swept");
        if (sweep.removed.length === 0) return;
        registry.record({
          level: "info",
          type: "chrome.clones_removed",
          msg: `removed ${sweep.removed.length} leftover Chrome code-sign clone(s) nothing maps ${after}; kept ${sweep.kept.length} in use, ${sweep.young.length} too new to judge`,
        });
      })
      .catch((error: unknown) => logger.warn({ err: error }, "code-sign clone sweep failed"));
  void sweepClones("at start");
  const crashSweep = sweepAfterCrashes(() => sweepClones("after a crash"));

  registry.setNotifier(createNotifier(snapshot.config.daemon, notifierContext()));
  // Card NT2: at start, a notice for an address that has not had one.
  void addressNotice.check();


  const videoElsewhere = (): boolean => usedElsewhere(holds, ABCD_VIDEO, nodeName, configStore.current.config.only_computer);
  const videoRoute = makeVideoRoute({ registry, logger, workDir: join(DATA_DIR, "video-work"), elsewhere: videoElsewhere });
  videoHold = videoRoute;
  videoBusy = () => videoRoute.busy();
  await timing.async("video work folder sweep", () => videoRoute.sweep()).catch((error: unknown) => logger.warn({ err: (error as Error).message }, "the video work folder could not be swept"));
  // Card H1 (contract proposals/home-fetch.md §9): googlong's `home_job`, only where `home_archive.job` is configured; registered then only for a
  // queue whose own `routes` names it. The child's settings are read from the live config at each spawn, the route itself is made once, here.
  const archiveSecrets = new SecretResolver();
  let homeJobRoute: HomeJobRoute | undefined;
  if (snapshot.config.home_archive?.job) {
    const archiveSettings = () => configStore.current.config.home_archive;
    // Cards OC1 and LO1: this machine's OCR canary, made once whether or not its OCR is set up yet (a setup finished later is told to the next child, and
    // must not go unchecked); it is asked only where there is an OCR command.
    const ocrCanary = makeOcrCanary({ command: ocrCommandPath(), record: (event) => registry.record(event) });
    const supervisor = new ChildSupervisor({
      archive: registry.homeArchive,
      settings: () => {
        const job = archiveSettings()?.job;
        if (!job) throw new Error("home_archive.job was removed from the config");
        return { script: job.child, heapMb: job.heap_mb, env: job.env, ocrCommand: ocrAvailable() ? ocrCommandPath() : null, claimTimeoutMs: job.claim_timeout_minutes * 60_000, primaryHosts: archiveSettings()?.primary_hosts ?? [], ocrPageSeconds: archiveSettings()?.ocr_page_seconds ?? null };
      },
      secrets: async (names) => {
        const found = await archiveSecrets.resolveAll(Object.fromEntries(names.map((n) => [n, `env:${n}`])), new Set(names));
        const missing = names.filter((n) => found[n] === undefined);
        if (missing.length > 0) logger.warn({ names: missing }, "home-archive: names in home_archive.job.env that the secrets file does not hold are not passed to the child");
        return found;
      },
      ...(ocrCanary ? { ocrCheck: async ({ othersRunning }) => {
          const verdict = await ocrCanary.ensure(othersRunning);
          return { ok: verdict.ok, checkedAt: ocrCanary.checkedAt };
        } } : {}),
      memory: readMemory,
      quietUntil: (now) => archiveQuietUntil(archiveSettings()?.quiet, now),
      record: (event) => registry.record(event),
      log: logger,
    });
    homeJobRoute = makeHomeJobRoute({
      supervisor,
      record: (event) => registry.record(event),
    });
    homeJobBusy = () => homeJobRoute?.busy?.() ?? false;
  }
  // Card SP1c (contract proposals/ia-save.md): googlong's `ia_save`, made once here and registered only for a queue whose own `routes` names it (none does
  // until the owner's config says so). The keys are read from the secrets at each call by name and kept nowhere; the daemon's own HTTP client sends them.
  const IA_KEYS = { IA_ACCESS_KEY: "env:IA_ACCESS_KEY", IA_SECRET_KEY: "env:IA_SECRET_KEY" } as const;
  const iaSaveRoute: IaSaveRoute = makeIaSaveRoute({
    client: new SpnClient({
      fetch: (url, init) => fetch(url, init as RequestInit) as never,
      keys: async () => {
        const found = await archiveSecrets.resolveAll(IA_KEYS, new Set(Object.keys(IA_KEYS)));
        return found["IA_ACCESS_KEY"] && found["IA_SECRET_KEY"] ? { access: found["IA_ACCESS_KEY"], secret: found["IA_SECRET_KEY"] } : null;
      },
      version,
    }),
    budget: new SaveBudget(registry),
    archive: registry.homeArchive,
    ledger: storeLedger(store),
    hasKeys: async () => Object.values(await archiveSecrets.presence(Object.keys(IA_KEYS))).every(Boolean),
    policy: () => ({ signedInDomains: signedInDomainsOf(configStore.current.config.profiles as never), ownHosts: [] }),
    record: (event) => registry.record({ ...event, profile: "home-archive" }),
  });
  // Card AB1f3 (the manager's ruling of 22 December 2026): googlong's `ia_borrow`, built here only where the `iarchive` profile is configured (a node without it
  // answers `not_enabled`). A queued request still needs googlong's `routes` to name `ia_borrow`, which no config does; the only way in before that is the
  // owner's own loopback, token run (`document.local`), as `ia_save`'s first run was. The runner's start-up sweep opens nothing and counts nothing
  // while the ledger has no open row.
  let iaBorrowRunner: IaBorrowRunner | undefined;
  let iaBorrowRoute: IaBorrowRoute | undefined;
  if (registry.profile("iarchive")) {
    const iaBudget = new IArchiveBudget(registry);
    const ia = registry.homeArchive;
    iaBorrowRunner = new IaBorrowRunner({
      reader: readerFactory({
        openPage: registryPageOpener(registry as never),
        told: (answer, kind, asked) => ia.told(answer, kind, asked),
        stoppedUntil: () => ia.pausedUntil(),
        now: Date.now,
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        record: (event) => registry.record({ ...event, profile: "iarchive" }),
      }),
      budget: iaBudget,
      ledger: storeLoanLedger(store),
      metadata: makeMetadataReader({
        fetch: (url, init) => fetch(url, init) as never,
        step: () => iaBudget.step("page"),
        told: (answer, kind, asked) => ia.told(answer, kind, asked),
      }),
      identityRefusal: refusalOf(identityHostOf(registry)),
      viewBusySeconds: () => viewBusyFor({ hasLiveView: (profile) => registry.hasLiveView(profile), liveInputWithin: (profile, ms, now) => registry.liveInputWithin(profile, ms, now) }, Date.now()),
      stoppedUntil: () => ia.pausedUntil(),
      // The reader has already told a 429 it saw on the page; telling it again only moves the stop's end by moments (a stop is never shortened).
      onRateLimited: () => void ia.told(429),
      record: (event) => registry.record({ ...event, profile: "iarchive" }),
      // Card SI1: the page showed the profile signed in: a `login` card raised before this visit is closed as the proof says, as a keep-alive that finds a profile signed in would.
      signedInSeen: (since) => {
        const closed = registry.closeLoginCardsAfterProof("iarchive", "the Archive reader's page showed the profile signed in", since);
        if (closed.length > 0) registry.record({ level: "info", profile: "iarchive", type: "ia_borrow.sign_in_seen", msg: `the reader's page shows the profile signed in; ${closed.length} login card(s) raised before it closed` });
      },
      now: Date.now,
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    });
    iaBorrowRoute = makeIaBorrowRoute({ runner: iaBorrowRunner });
    iaBorrowRunner.start();
    iaBorrowBusy = () => iaBorrowRunner?.busy ?? false;
  }
  consumers = await timing.async("consumers start", () => startConsumers({
    registry,
    config: snapshot.config,
    logger,
    version,
    videoFor: () => videoRoute,
    ...(homeJobRoute ? { homeJobFor: () => homeJobRoute } : {}),
    iaSaveFor: () => iaSaveRoute,
    iaBorrowFor: () => iaBorrowRoute,
    // Card g1 (contract §5.12): googlong's seat turns, its catalog and health.seats, on its own queue.
    seats: {
      turn: (request) => seatRunner.turn(request),
      catalog: async () => catalogSites(store.seatCatalogs(), await chromeRunning().catch(() => false), seatLimits(), seatPublish(), seatElsewhere),
      state: async () => {
        const open = await chromeRunning().catch(() => false);
        const driver = seatRunner.driverState();
        const today = seatRunner.turnsToday();
        return { ready: open && driver.ok, busy: seatRunner.busy || bmoretgif.status.running, driver, budget: today ? { used: today.count, limit: today.budget } : null };
      },
      googlongToday: () => seatRunner.turnsToday(GOOGLONG_REQUEST_PREFIX)?.count ?? 0,
      taking: () => configStore.current.config.consumers.googlong?.seats?.take ?? false,
      ceiling: () => configStore.current.config.consumers.googlong?.seats?.daily_turns ?? GOOGLONG_SEAT_CEILING,
    },
  })).catch((error: unknown) => {
    logger.error({ err: error }, "the consumers could not start");
    return null;
  });
  new VideoRequests({
    underWay: (label) => registry.underWay(label),
    session: () => bridge.session(),
    taking: () => !answersOnly() && (configStore.current.config.seats?.bridge?.take_requests ?? false),
    elsewhere: videoElsewhere,
    route: videoRoute,
    record: (event) => registry.record(event),
    leases,
  }).start();
  // bloomwinnow's `speech` requests (contract proposals/aistudio-by-code.md §4), looked for only where a text can be read aloud now.
  new SpeechRequests({
    underWay: (label) => registry.underWay(label),
    session: () => bridge.session(),
    taking: () => takesSeats() && speechRunner.shut() === null,
    speak: (body, signal) => speechRunner.speak(body, signal),
    refresh: () => bridge.refreshToken(),
    upload: (id, n, file) => bridge.upload(id, n, file),
    record: (event) => registry.record(event),
    leases,
  }).start();


  // The daemon's own egress, for the service block. One request at start and
  // once an hour; the per-profile probe through each browser is separate.
  // Card L3a: with no `daemon.home_ip_check` nothing is asked and the address stays unknown (a scratch start makes no outbound request).
  const probeHomeIp = async () => {
    const check = snapshot.config.daemon.home_ip_check;
    if (!check) return;
    try {
      const response = await fetch(check, {
        signal: AbortSignal.timeout(5000),
      });
      registry.setHomeIp(response.ok ? (await response.text()).trim() : null);
    } catch {
      registry.setHomeIp(null);
    }
  };
  void probeHomeIp();
  const homeIpTimer = setInterval(() => void probeHomeIp(), 60 * 60_000);
  homeIpTimer.unref?.();

  // Every profile is launched now, each with its own window position so they
  // do not stack. A profile that will not start is not a reason to take the
  // dashboard down; the dashboard is how the owner finds out.
  const supervisors = new Map<string, ChromeSupervisor>();
  const watchers = new Map<string, NavigationWatcher>();

  /**
   * Bring one profile up: a supervisor, and the enforcement watch re-attached
   * every time Chrome comes back after a crash or a reset.
   */
  /**
   * Give a profile a supervisor and a watch without starting its Chrome, M21.
   *
   * Split out of `launchProfile` because a sleeping profile needs everything
   * here and none of the start: `ensureAwake` looks the supervisor up by id, so
   * a profile restored asleep with no supervisor could never be woken by
   * anything — it would sit there answering "unavailable" for ever, which is
   * worse than the relaunch this feature exists to prevent.
   */
  // Cards L3a and L3b: headed or headless, decided once at start (src/chrome/display.ts) and said in the log.
  const chromeMode = resolveHeadless(snapshot.config.chrome_headless);
  logger.info({ headless: chromeMode.headless, why: chromeMode.why }, `chrome starts ${chromeMode.headless ? "headless" : "headed"}: ${chromeMode.why}`);
  // Card DH1: a daemon that started before the desktop says so once, when the desktop is there (a boot with lingering).
  windowless = new WindowlessWatch({
    mode: chromeMode,
    configured: snapshot.config.chrome_headless !== null,
    profilesOn: () => configStore.current.config.profiles.some((p) => p.enabled),
    desktop: () => process.platform === "darwin" || desktopThere(),
    record: (event) => registry.record(event),
  });
  windowless.start();
  // Card P7: on a Hyprland desktop, the daemon's own windows go to `chrome_workspace` (read at each window, so a reload is enough).
  const windowKeeper =
    process.platform === "linux" && !chromeMode.headless
      ? new WindowKeeper({
          workspace: () => registry.config.chrome_workspace,
          pids: () => new Set([...supervisors.values()].map((s) => s.pid).filter((pid) => pid !== null)),
          dir: () => hyprlandDir(process.env["XDG_RUNTIME_DIR"]),
          record: (event) => registry.record(event),
        })
      : null;
  windowKeeper?.start();
  // Before any profile opens a window: one that opens without the rule stops drawing once it is hidden.
  await windowKeeper?.prepare();
  const registerProfile = (id: string): ChromeSupervisor | null => {
    const profile = registry.profile(id);
    if (!profile || !profile.enabled) return null;

    const existing = supervisors.get(id);
    // One taken out of the settings and put back may have another port; its stopped browser is made again.
    if (existing && (existing.profile.cdp_port === profile.cdp_port || existing.state !== "stopped")) return existing;

    const windowIndex = registry.config.profiles.findIndex((p) => p.id === id);
    // Every configured profile gets a tile, whether or not it is enabled
    // right now, so enabling one later does not move the other windows.
    const windowCount = registry.config.profiles.length;
    const supervisor = new ChromeSupervisor({
      profile,
      logger,
      ...(registry.config.chrome_binary ? { chromePath: registry.config.chrome_binary } : {}),
      ...(chromeMode.headless ? { headless: true } : {}),
      leftoversUnread: () => leftoversUnread,
      windowIndex,
      windowCount,
      idlePageUrl: idleUrl(registry.config.daemon.port, id),
      onIdleTarget: (targetId) => registry.setIdleTarget(id, targetId),
    });
    supervisors.set(id, supervisor);
    registry.attach(supervisor);
    supervisor.on("event", (event) => {
      if (event.type === "profile.crashed") crashSweep.crashed();
    });

    const watcher = new NavigationWatcher({
      registry,
      profile,
      logger,
      daemonOrigin: () => registry.daemonOriginFor(id),
    });
    watchers.set(id, watcher);
    registry.attachWatcher(id, watcher);
    const watch = () => {
      const client = supervisor.cdp;
      if (!client) return;
      void watcher.start(client).catch((error: unknown) => {
        logger.error({ err: error, profile: id }, "could not watch navigations");
      });
    };
    supervisor.on("state", (state) => {
      if (state === "running") watch();
    });
    return supervisor;
  };

  const launchProfile = async (id: string): Promise<void> => {
    if (supervisors.get(id)?.state === "running") return;
    if (!registerProfile(id)) return;
    // Through the registry, so the start is inside the focus guard: launching
    // four Chromes in a row at boot used to take the keyboard for the whole
    // burst. See `startProfileChrome`.
    await registry.startProfileChrome(id);
  };

  const stopProfile = async (id: string): Promise<void> => {
    await supervisors.get(id)?.stop();
  };

  /**
   * What a previous daemon left asleep stays asleep, M21.
   *
   * Restored before the launch loop so the loop can skip them. A sleeping
   * profile still gets everything else a running one has — it is in the config,
   * it has a card, its keep-alive is scheduled — it simply is not started, and
   * the first thing that needs it starts it through `ensureAwake`.
   */
  const stillAsleep = new Set(registry.restoreSleeping());
  if (stillAsleep.size > 0) {
    logger.info(
      { profiles: [...stillAsleep] },
      "these profiles were asleep when the last daemon stopped; not launching them",
    );
  }

  /**
   * The decision is `bootPlan`'s and the doing is here, so a test can ask a
   * full boot what it would launch without a Chrome existing. See
   * `src/boot-plan.ts` for why that separation was worth making.
   */
  /**
   * A profile that would be stopped again ten minutes later is not started, M21.
   *
   * The verdict comes from the **stored** sleep check, because that is the only
   * reading available before a browser exists — and starting a Chrome to ask
   * whether to start a Chrome is the expense this avoids. A profile with no
   * stored verdict, or one whose verdict refuses, launches as it always did.
   *
   * Only for a profile with an `idle_after` window. That field is the owner
   * saying this one may be stopped when nobody wants it; a profile without one
   * has never been a candidate for being stopped, and `anon` — no window, and
   * the profile that does the most work — keeps starting at boot.
   */
  const mayRest = (profile: (typeof snapshot.config.profiles)[number]): boolean => {
    if (!profile.idle_after) return false;
    return maySleep(profile, registry.store.sleepCheck(profile.id)).may_sleep;
  };

  for (const entry of bootPlan(snapshot.config.profiles, stillAsleep, mayRest, (profile) =>
    registry.stoppedByOperator(profile.id),
  )) {
    if (entry.action === "skip") {
      logger.info({ profile: entry.profile }, "profile is disabled in profiles.yaml, not launching");
      continue;
    }
    if (entry.action === "register") {
      // Registered, watched, scheduled — everything but started.
      registerProfile(entry.profile);
      if (entry.why === "stopped") {
        registry.record({
          level: "info",
          profile: entry.profile,
          type: "profile.stop",
          msg: "still stopped by the owner; not launched, and nothing but Start brings it back",
        });
      }
      if (entry.why === "rested") {
        registry.restAtBoot(
          entry.profile,
          maySleep(
            snapshot.config.profiles.find((p) => p.id === entry.profile)!,
            registry.store.sleepCheck(entry.profile),
          ).detail,
        );
      }
      continue;
    }
    try {
      await timing.async(`launch profile ${entry.profile}`, () => launchProfile(entry.profile));
      // Up because the daemon put it there, not because anybody asked. See the
      // grace rule in schedule/maintenance.ts.
      registry.noteWake(entry.profile, "boot");
    } catch (error) {
      // A profile that will not start is not a reason to take the dashboard
      // down; the dashboard is how the owner finds out.
      logger.error({ err: error, profile: entry.profile }, "profile did not start");
    }
  }

  // Every profile the daemon means to launch has been tried. From here, a
  // profile with no supervisor is stopped rather than pending; see `markBooted`.
  registry.markBooted();

  const keepalive = new KeepaliveScheduler({ registry, logger });
  timing.sync("keepalive start", () => keepalive.start());
  // Card JS1: a pass whose renewal cannot start here is said in time; it opens nothing and starts nothing.
  const passWatch = new PassWatch({ registry, chromeRunning, driverState: () => seatRunner.driverState() });
  passWatch.start();

  // Card AR1: a page run reads on `anon` for its whole length, between two sources too: the weekly reset and the one after a breaker trip wait for it.
  registry.setWorking(anonWorking({ pages: () => frontPages.anyBusy(), make: () => bmoretgif.status.running }));

  // The store's daily copy to the other physical drive (30 October 2026), from the maintenance tick.
  const backupDir = storeBackupDir(configStore.current.config.backup_dir ?? undefined);
  const maintenance = new MaintenanceScheduler({ registry, logger, ...(backupDir === null ? {} : { backup: new StoreBackup(backupDir, DATABASE_FILE) }) });
  timing.sync("maintenance start (its first tick runs on)", () => maintenance.start());

  // M30: the front page, read at its hour and once on a late start; see front-page/runner.ts.
  const backfilled = await timing.async("front page start (index backfill)", () => frontPages.start());
  // Card LN1: the listener for other nodes' asks (it answers none unless `front_page.source_pair` is on).
  frontPages.startPair();
  // M40: bmoreTGIF, on demand (plan 40e2dc3): at start, runs the last daemon left running are closed as abandoned.
  timing.sync("bmoretgif start", () => bmoretgif.start());
  // M40 (plan 289b728): runs asked for from the twin, on the mirror's service account; off when the mirror is.
  let runRequests: RunRequests | null = null;
  // And its Make tab's saves, the order and the default ticks (29 October 2026), on the same account.
  let sourcesRequests: SourcesRequests | null = null;
  void mirrorCredential()
    .then((found) => {
      if ("off" in found) return logger.info({ why: found.off }, "the twin's run requests are not listened for");
      runRequests = new RunRequests({ store: new FirestoreRunRequests(found), runner: bmoretgif, registry, jobBlocked: hooks.bmoretgif });
      runRequests.start();
      sourcesRequests = new SourcesRequests({
        store: new FirestoreSourcesRequests(found),
        registry,
        sources: () => (configStore.current.config.bmoretgif?.sources ?? []).map((source) => source.id),
        applied: () => void bmoretgifMirror.publish("sources saved"),
        jobBlocked: hooks.bmoretgif,
      });
      sourcesRequests.start();
    })
    .catch((error: Error) => registry.record({ level: "warn", type: "bmoretgif.request_failed", msg: `the run request listener did not start: ${error.message}` }));
  for (const [page, done] of Object.entries(backfilled)) {
    if (done.error) logger.warn({ page, error: done.error }, "front page backfill stopped; the next start tries again");
    else logger.info({ page, ...done }, "front page index backfilled");
  }
  // M34: once at start, for anything not yet published; writes only what changed.
  timing.sync("front page publish calls", () => frontPages.publishAll("at start", (name, run) => timing.async(name, run)));
  void timing.async("bmoretgif mirror publish", () => bmoretgifMirror.publish("at start"));
  timing.done();

  const url = `http://${bind.address}:${snapshot.config.daemon.port}/ui/`;
  logger.info(
    { hosts: bind.hosts, port: snapshot.config.daemon.port, source: bind.source, url },
    "listening",
  );
  if (created) {
    logger.info({ file: TOKEN_FILE }, "generated a new API token");
  }
  // The token is printed only to a terminal. When stdout is redirected, which
  // is what the launchd agent in M6 does, it would otherwise sit in the log
  // file forever, which is the same reason the token is not accepted in a query
  // string on ordinary routes.
  const tokenLines = process.stdout.isTTY
    ? [`  token      ${token}`, `             (from ${TOKEN_FILE}${created ? ", just created" : ""})`]
    : [`  token      in ${TOKEN_FILE}${created ? " (just created)" : ""}`];
  // The line holds no key and no code: it runs a script that asks for a code then and opens the page with it.
  const openPageLine = [process.execPath, fileURLToPath(new URL("../scripts/open-page.mjs", import.meta.url)), ...(snapshot.file === CONFIG_FILE ? [] : ["--config", snapshot.file])]
    .map((part) => (/^[A-Za-z0-9_./-]+$/.test(part) ? part : `'${part.replaceAll("'", `'\\''`)}'`))
    .join(" ");
  process.stdout.write(
    ["", `  onebrowser ${version}`, `  dashboard  ${url}`, `  config     ${snapshot.file}`, ...tokenLines, ...(process.platform === "win32" ? [] : ["", "  To open the page signed in, run this in a second terminal:", `  ${openPageLine}`]), ""].join(
      "\n",
    ) + "\n",
  );

  const shutdown = async (signal: string) => {
    logger.info({ signal }, "shutting down");
    // The Chromes before the HTTP server, and the server bounded: a held
    // WebSocket once cost every Chrome its clean close. See shutdown.ts.
    const { httpForced } = await shutdownInOrder({
      async stopServices() {
        // Card lw-restart-turns: who waits for a turn that this stop cuts is told now, beside the other last writes and before anything ends the turn.
        const told = Promise.allSettled([leases.leave(), consumers?.leave()]);
        clearInterval(homeIpTimer);
        setUp.stop();
        loopWatch.stop();
        crashSweep.stop();
        windowKeeper?.stop();
        windowless?.stop();
        await split.stop();
        awareness.stop();
        registry.stopFocusMonitor();
        keepalive.stop();
        passWatch.stop();
        registry.quietPeers?.stop();
        joining.stop();
        nodeKeys.stop();
        keyCopies.stop();
        maintenance.stop();
        contractClone.stop();
        await home.stop();
        frontPages.stop();
        jobStates?.stop();
        bmoretgif.stop();
        iaBorrowRunner?.stop();
        runRequests?.stop();
        sourcesRequests?.stop();
        // Before the store closes, since a tick in flight would be querying it.
        feedScheduler.stop();
        for (const watcher of watchers.values()) await watcher.stop();
        registry.sessions.closeAll("daemon shutting down");
        // Card R1: a clean stop releases every hold (`holdUntil` = now), so the other node need not wait out the 90 s.
        holds?.stop();
        // Card R1g: a stop that safe-restart asked for releases for a restart (held 30 s), any other releases at once.
        // Card ST1: a job that still owes its state writes it first; all at the same time and within one limit.
        if (holds) await leaveHolds({ holds, jobStates, restart: takeRestartMark(restartMarkFile(DATA_DIR)), record: (event) => registry.record(event) });
        await told;
        consumers?.stop();
        // Card N3: a hermes audio gateway and its block in the home's config do not outlive the daemon.
        battery.stop();
        batteryFollower?.stop();
        await programs.close();
        configStore.stop();
      },
      // Browser.close, then SIGTERM, then SIGKILL — each supervisor's stop().
      stopChromes: async () => {
        await Promise.all([...supervisors.values()].map((s) => s.stop()));
      },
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

main().catch((error: unknown) => {
  if (
    error instanceof ConfigError ||
    error instanceof BindError ||
    error instanceof EnvFileUnsafeError
  ) {
    process.stderr.write(`onebrowser could not start.\n\n${error.message}\n\n`);
    process.exit(2);
  }
  const { code, syscall, address, port } = error as NodeJS.ErrnoException & { address?: string; port?: number };
  if (code === "EADDRINUSE" && syscall === "listen") {
    // Ends with 1 all the same: at a restart the old one may still be letting go of it, and the service then tries again.
    const file = parseArgs(process.argv.slice(2)).configFile;
    const other = `give this one another number: change "port" under "daemon" in ${file}, and start it again.`;
    process.stderr.write(`onebrowser could not start.\n\nSomething on this computer already answers at ${address}:${port}. If that is another onebrowser, use its page. Or ${other}\n${existsSync(file) ? "" : `That file isn't there yet. This writes it, from onebrowser's folder:\n\n  node scripts/first-config.mjs "${file}"\n`}\n`);
    process.exit(1);
  }
  process.stderr.write(`onebrowser could not start.\n\n${(error as Error).stack ?? String(error)}\n\n`);
  process.exit(1);
});
