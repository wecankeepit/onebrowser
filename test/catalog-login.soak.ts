/**
 * Why does a correct password sometimes arrive one character too long?
 *
 * The oldest failure in this suite: the fixture catalog rejects a card and
 * password that are right. On 6 September 2026 the diagnostic finally caught
 * one — card 14 characters as typed, password 22 where 21 was typed — and the
 * recipe's read-back guard had already checked that field and found it correct
 * before submitting. So something adds a character between the check and the
 * form.
 *
 * That matters beyond a red test: the library locks an account after five
 * failed attempts, and a submit carrying a wrong password spends one.
 *
 * This runs the real recipe against the fixture over and over and records
 * exactly what the catalog received, so the character can be named rather than
 * guessed at. It reports; it does not assert a behaviour.
 *
 * Not part of `pnpm check`. `pnpm test:soak`.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, it } from "vitest";
import { pino } from "pino";
import { ChromeSupervisor } from "../src/chrome/supervisor.ts";
import { parseConfig, type ResolvedProfile } from "../src/config/load.ts";
import { profileDataDir } from "../src/paths.ts";
import { Registry } from "../src/registry/index.ts";
import { Store } from "../src/store/index.ts";
import { runRefresh } from "../src/recipes/run.ts";
import { SecretResolver } from "../src/secrets/index.ts";
import "../src/recipes/pgcmls-nytimes.ts";
import {
  GOOD_CARD,
  GOOD_NYT_EMAIL,
  GOOD_NYT_PASSWORD,
  GOOD_PASSWORD,
  startPgcmlsFixture,
  type Fixture,
} from "./fixtures/pgcmls-server.ts";
import { baseConfig, removeTestProfileDir, yaml, TEST_HEADLESS, refuseIfQuiet, TEST_QUIET_FILE } from "./helpers.ts";

const PROFILE = "e2esoaklogin";
const CDP_PORT = 7908;
const ITERATIONS = Number(process.env["SOAK_ITERATIONS"] ?? 250);
const logger = pino({ level: "silent" });

let fixture: Fixture;
let store: Store;
let registry: Registry;
let supervisor: ChromeSupervisor;
let profile: ResolvedProfile;
let secretsDir: string;
let resolver: SecretResolver;

function configText(): string {
  const doc = baseConfig() as any;
  doc.profiles = [
    doc.profiles[0],
    {
      id: PROFILE,
      class: "subs",
      cdp_port: CDP_PORT,
      domains: ["library.localhost"],
      login_urls: [`${fixture.origin}/polaris/logon.aspx*`],
      refresh: {
        recipe: "pgcmls-nytimes",
        margin: "2h",
        params: {
          catalog_url: `${fixture.origin}/polaris/logon.aspx`,
          news_suite_url: `${fixture.origin}/news-suite`,
        },
      },
      secrets: {
        library_card: "env:PGCMLS_CARD",
        library_password: "env:PGCMLS_PASSWORD",
        nyt_email: "env:NYT_EMAIL",
        nyt_password: "env:NYT_PASSWORD",
      },
    },
  ];
  return yaml(doc);
}

beforeAll(async () => {
  refuseIfQuiet();
  fixture = await startPgcmlsFixture();
  secretsDir = await mkdtemp(join(tmpdir(), "onebrowser-soaklogin-"));
  const envFile = join(secretsDir, "good.env");
  await writeFile(
    envFile,
    `PGCMLS_CARD=${GOOD_CARD}\nPGCMLS_PASSWORD=${GOOD_PASSWORD}\n` +
      `NYT_EMAIL=${GOOD_NYT_EMAIL}\nNYT_PASSWORD=${GOOD_NYT_PASSWORD}\n`,
  );
  resolver = new SecretResolver({ envFile });

  const config = parseConfig(configText());
  supervisor = new ChromeSupervisor({
    profile: config.profiles.find((p) => p.id === PROFILE)!,
    logger,
    windowIndex: 10,
    headless: TEST_HEADLESS,
  });
  await supervisor.start();
}, 120_000);

afterAll(async () => {
  await supervisor?.stop();
  store?.close();
  await fixture?.close();
  await removeTestProfileDir(profileDataDir(PROFILE));
  if (secretsDir) await rm(secretsDir, { recursive: true, force: true });
}, 60_000);

describe("what the catalog actually receives", () => {
  it(`is what was typed, ${ITERATIONS} times over`, async () => {
    const wrong: Array<{
      iteration: number;
      field: "card" | "password";
      got: string;
      expected: string;
      gotLength: number;
      expectedLength: number;
      codes: number[];
      attempts: number;
      signedInAlready: boolean;
    }> = [];
    let attemptsMade = 0;
    let skippedLogin = 0;

    for (let i = 0; i < ITERATIONS; i += 1) {
      fixture.reset();
      // Alternate: every other run also fills a New York Times sign-in, so a
      // password typed into one form has a chance to turn up in another. In the
      // test file the flake fires in, both happen; here in isolation neither
      // did, 250 times over.
      if (i % 2 === 1) fixture.mode.nytLoginTwoStep = true;
      store?.close();
      store = new Store(":memory:");
      registry = new Registry({
        config: parseConfig(configText()),
        store,
        version: "0.1.0",
        startedAt: new Date(),
        bindAddress: "127.0.0.1",
        port: 7952,
      quietFile: TEST_QUIET_FILE,
      });
      registry.attach(supervisor);
      profile = registry.profile(PROFILE)!;

      await runRefresh(registry, profile, logger, { resolver, stepTimeoutMs: 8_000 });

      if (fixture.loginAttempts.length === 0) skippedLogin += 1;
      for (const attempt of fixture.nytLoginAttempts) {
        if (attempt.email === GOOD_NYT_EMAIL && attempt.password === GOOD_NYT_PASSWORD) continue;
        wrong.push({
          iteration: i,
          field: "password",
          got: `nyt ${JSON.stringify(attempt.email)} / ${JSON.stringify(attempt.password)}`,
          expected: `nyt ${JSON.stringify(GOOD_NYT_EMAIL)} / ${JSON.stringify(GOOD_NYT_PASSWORD)}`,
          gotLength: attempt.password.length,
          expectedLength: GOOD_NYT_PASSWORD.length,
          codes: [...attempt.password].map((c) => c.codePointAt(0)!),
          attempts: fixture.nytLoginAttempts.length,
          signedInAlready: false,
        });
      }
      for (const attempt of fixture.loginAttempts) {
        attemptsMade += 1;
        for (const [field, got, expected] of [
          ["card", attempt.card, GOOD_CARD],
          ["password", attempt.password, GOOD_PASSWORD],
        ] as const) {
          if (got === expected) continue;
          wrong.push({
            iteration: i,
            field,
            got,
            expected,
            gotLength: got.length,
            expectedLength: expected.length,
            // The character itself, as a code point, which is the whole question.
            codes: [...got].map((c) => c.codePointAt(0)!),
            attempts: fixture.loginAttempts.length,
            signedInAlready: false,
          });
        }
      }
    }

    /* eslint-disable no-console */
    console.log("\n--- catalog-login soak ---");
    console.log(`iterations              ${ITERATIONS}`);
    console.log(`login attempts made     ${attemptsMade}`);
    console.log(`runs that skipped login ${skippedLogin}`);
    console.log(`wrong values received   ${wrong.length}`);
    if (wrong.length > 0) {
      console.log(`\nexpected password ${JSON.stringify(GOOD_PASSWORD)} (${GOOD_PASSWORD.length})`);
      console.log(`expected card     ${JSON.stringify(GOOD_CARD)} (${GOOD_CARD.length})`);
      for (const bad of wrong) {
        console.log(`\n  iteration ${bad.iteration}, ${bad.field}:`);
        console.log(`    got      ${JSON.stringify(bad.got)} (${bad.gotLength}, expected ${bad.expectedLength})`);
        console.log(`    codes    ${bad.codes.join(" ")}`);
        console.log(`    attempts in that run: ${bad.attempts}`);
      }
    }
    console.log("--- end ---\n");
    /* eslint-enable no-console */
  });
});
