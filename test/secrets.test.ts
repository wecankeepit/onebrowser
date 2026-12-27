import { spawn } from "node:child_process";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { pino } from "pino";
import { CHROME_SPAWN_OPTIONS } from "../src/chrome/supervisor.ts";
import {
  assertEnvFileSafe,
  EnvFileUnsafeError,
  isFileRef,
  parseEnvFile,
  parseSecretRef,
  SecretError,
  SecretResolver,
  assertCredentialFileSafe,
  REPO_ROOT,
} from "../src/secrets/index.ts";
import {
  redactableValues,
  redactingLogger,
  REDACTED,
  scrub,
} from "../src/secrets/redact.ts";

let dir: string;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "onebrowser-secrets-"));
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe("a credential file the daemon is the only reader of", () => {
  /**
   * The googlong service account key is a credential in exactly the sense .env
   * is. Same rules, same reasons: the daemon opens it, nothing logs it, and a
   * key anyone can read is not a key.
   */
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "onebrowser-cred-"));
  });
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it("accepts one only its owner can read", async () => {
    const key = join(dir, "sa.json");
    await writeFile(key, "{}", { mode: 0o600 });

    await expect(assertCredentialFileSafe(`file:${key}`)).resolves.toBe("ok");
  });

  it("refuses one anybody can read, and says how to fix it", async () => {
    const key = join(dir, "sa.json");
    await writeFile(key, "{}", { mode: 0o644 });

    await expect(assertCredentialFileSafe(`file:${key}`)).rejects.toThrow(/chmod 600/);
  });

  /**
   * A key inside the repository is one `git add .` away from being published,
   * and that is not a mistake anyone gets to make twice.
   */
  it("refuses one inside the repository", async () => {
    const inside = join(REPO_ROOT, "googlong-sa.json");
    await expect(assertCredentialFileSafe(`file:${inside}`)).rejects.toThrow(/inside the repository/);
  });

  it("says missing rather than throwing when it is not there yet", async () => {
    await expect(assertCredentialFileSafe(`file:${join(dir, "absent.json")}`)).resolves.toBe("missing");
  });

  it("refuses a reference that is not a file", async () => {
    await expect(assertCredentialFileSafe("env:SOMETHING")).rejects.toThrow(/not a file/);
  });
});

describe("parsing a reference", () => {
  it("reads a named value from the env file", () => {
    expect(parseSecretRef("env:PGCMLS_CARD")).toEqual({ kind: "env", name: "PGCMLS_CARD" });
  });

  it("reads a file reference", () => {
    expect(parseSecretRef("file:/tmp/x")).toEqual({ kind: "file", path: "/tmp/x" });
    expect(isFileRef("file:/tmp/x")).toBe(true);
    expect(isFileRef("env:X")).toBe(false);
  });

  it("refuses anything else, rather than treating it as a literal value", () => {
    for (const bad of ["hunter2", "env:", "env:9LIVES", "env:has space", ""]) {
      expect(() => parseSecretRef(bad), bad).toThrow(SecretError);
    }
  });
});

describe("parsing the env file", () => {
  it("reads NAME=value, skipping blanks and comments", () => {
    expect(
      parseEnvFile(["# a comment", "", "PGCMLS_CARD=21234567890123", "  OTHER = spaced  "].join("\n")),
    ).toEqual({ PGCMLS_CARD: "21234567890123", OTHER: "spaced" });
  });

  it("drops surrounding quotes and interprets nothing else", () => {
    // A password is not shell syntax: $HOME and a backslash stay as typed.
    expect(parseEnvFile('A="quoted"\nB=\'single\'\nC=$HOME\\x')).toEqual({
      A: "quoted",
      B: "single",
      C: "$HOME\\x",
    });
  });

  it("keeps an = inside a value", () => {
    expect(parseEnvFile("P=a=b=c")).toEqual({ P: "a=b=c" });
  });

  it("ignores lines that are not assignments", () => {
    expect(parseEnvFile("just a line\n=novalue\n9BAD=x")).toEqual({});
  });
});

describe("refusing to start on an unsafe env file", () => {
  it("is fine when the file does not exist at all", async () => {
    expect(await assertEnvFileSafe(join(dir, "absent"))).toBe("missing");
  });

  it("is fine at mode 600", async () => {
    const file = join(dir, "ok.env");
    await writeFile(file, "A=1", { mode: 0o600 });
    await chmod(file, 0o600);
    expect(await assertEnvFileSafe(file)).toBe("ok");
  });

  it("refuses a file anyone else can read, and says how to fix it", async () => {
    const file = join(dir, "loose.env");
    await writeFile(file, "A=1");
    await chmod(file, 0o644);
    await expect(assertEnvFileSafe(file)).rejects.toBeInstanceOf(EnvFileUnsafeError);
    await expect(assertEnvFileSafe(file)).rejects.toThrow(/chmod 600/);
  });

  it("refuses a group-writable file too", async () => {
    const file = join(dir, "group.env");
    await writeFile(file, "A=1");
    await chmod(file, 0o660);
    await expect(assertEnvFileSafe(file)).rejects.toThrow(/lets other accounts read it/);
  });
});

describe("resolving", () => {
  it("reads a value out of the env file", async () => {
    const file = join(dir, ".env");
    await writeFile(file, "PGCMLS_CARD=21234567890123\nPGCMLS_PASSWORD=hunter2\n");
    const resolver = new SecretResolver({ envFile: file });

    expect(await resolver.resolve("env:PGCMLS_CARD")).toBe("21234567890123");
    expect(await resolver.resolveAll({ card: "env:PGCMLS_CARD", pw: "env:PGCMLS_PASSWORD" })).toEqual(
      { card: "21234567890123", pw: "hunter2" },
    );
  });

  it("re-reads the file, so an edited value takes effect without a restart", async () => {
    const file = join(dir, ".env");
    await writeFile(file, "A=first");
    const resolver = new SecretResolver({ envFile: file });
    expect(await resolver.resolve("env:A")).toBe("first");

    await writeFile(file, "A=second");
    expect(await resolver.resolve("env:A")).toBe("second");
  });

  it("says which name is missing and where to put it", async () => {
    const file = join(dir, ".env");
    await writeFile(file, "OTHER=1");
    await expect(new SecretResolver({ envFile: file }).resolve("env:PGCMLS_CARD")).rejects.toThrow(
      /PGCMLS_CARD is not in .*\.env/,
    );
  });

  it("says the same when the file is not there at all", async () => {
    await expect(
      new SecretResolver({ envFile: join(dir, "absent") }).resolve("env:PGCMLS_CARD"),
    ).rejects.toThrow(/PGCMLS_CARD is not in/);
  });

  it("refuses an empty value rather than logging in with nothing", async () => {
    const file = join(dir, ".env");
    await writeFile(file, "PGCMLS_CARD=");
    await expect(new SecretResolver({ envFile: file }).resolve("env:PGCMLS_CARD")).rejects.toThrow(
      /is empty/,
    );
  });

  it("never puts a value into the process environment", async () => {
    const file = join(dir, ".env");
    await writeFile(file, "ONEBROWSER_TEST_SECRET=do-not-inherit");
    await new SecretResolver({ envFile: file }).resolve("env:ONEBROWSER_TEST_SECRET");
    // Chrome is a child process and would inherit whatever is there.
    expect(process.env["ONEBROWSER_TEST_SECRET"]).toBeUndefined();
  });

  it("refuses a file reference outside a test", async () => {
    await expect(new SecretResolver().resolve("file:/tmp/x")).rejects.toThrow(/tests only/);
  });

  it("reads a file reference when tests allow it, without the trailing newline", async () => {
    const file = join(dir, "secret");
    await writeFile(file, "hunter2\n");
    expect(await new SecretResolver({ allowFile: true }).resolve(`file:${file}`)).toBe("hunter2");
  });
});

describe("redaction", () => {
  const secrets = { card: "21234567890123", password: "correct horse battery" };
  const values = redactableValues(secrets);

  it("ignores values too short to be worth redacting", () => {
    expect(redactableValues({ a: "x", b: "abc", c: "abcd" })).toEqual(["abcd"]);
  });

  it("replaces the longest value first, so one inside another goes whole", () => {
    const overlapping = redactableValues({ a: "secret", b: "secret-extended" });
    expect(overlapping[0]).toBe("secret-extended");
  });

  it("scrubs strings, nested objects, arrays, and keys", () => {
    const scrubbed = scrub(
      {
        url: `https://catalog.example/logon?card=${secrets.card}`,
        nested: { deep: [secrets.password, "fine"] },
        [secrets.card]: "even the key",
      },
      values,
    ) as Record<string, unknown>;

    expect(JSON.stringify(scrubbed)).not.toContain(secrets.card);
    expect(JSON.stringify(scrubbed)).not.toContain(secrets.password);
    expect(scrubbed["url"]).toBe(`https://catalog.example/logon?card=${REDACTED}`);
    expect(Object.keys(scrubbed)).toContain(REDACTED);
  });

  it("scrubs the message and stack of an Error", () => {
    const error = new Error(`login failed for ${secrets.card}`);
    const scrubbed = scrub(error, values) as Error;
    expect(scrubbed.message).not.toContain(secrets.card);
    expect(scrubbed.stack ?? "").not.toContain(secrets.card);
  });
});

describe("the redacting logger, against real pino output", () => {
  const secrets = { card: "21234567890123", password: "correct horse battery" };

  function capture() {
    const lines: string[] = [];
    const base = pino({ level: "debug" }, { write: (line: string) => lines.push(line) });
    return { lines, logger: redactingLogger(base, () => secrets) };
  }

  it("never writes a secret, whichever way it is handed one", () => {
    const { lines, logger } = capture();

    logger.info({ card: secrets.card }, "signing in");
    logger.info({}, `going to https://catalog.example/logon?u=${secrets.card}`);
    logger.warn({ err: new Error(`bad password ${secrets.password}`) }, "login failed");
    logger.error({ nested: { list: [secrets.password] } }, "still failed");
    logger.debug({ [secrets.card]: "as a key" }, "odd but possible");

    const output = lines.join("\n");
    expect(output).not.toContain(secrets.card);
    expect(output).not.toContain(secrets.password);
    expect(output).toContain(REDACTED);
    // The rest of the message survives, or the log would be useless.
    expect(output).toContain("signing in");
    expect(output).toContain("catalog.example");
  });

  it("covers a secret that was resolved after the logger was made", () => {
    const live: Record<string, string> = {};
    const lines: string[] = [];
    const base = pino({ level: "debug" }, { write: (line: string) => lines.push(line) });
    const logger = redactingLogger(base, () => live);

    live["password"] = "resolved-later-value";
    logger.info({}, "using resolved-later-value now");
    expect(lines.join("")).not.toContain("resolved-later-value");
  });

  it("says nothing different when there are no secrets", () => {
    const lines: string[] = [];
    const base = pino({ level: "info" }, { write: (line: string) => lines.push(line) });
    redactingLogger(base, () => ({})).info({ a: 1 }, "plain");
    expect(lines.join("")).toContain("plain");
    expect(lines.join("")).not.toContain(REDACTED);
  });
});

describe("what a Chrome child can see", () => {
  /**
   * Chrome is spawned with the daemon's own environment, so a secret that ever
   * reached `process.env` would be readable by every browser process and by
   * anything that can make one of them print its environment. This spawns a
   * child exactly the way the supervisor does and looks.
   */
  it("cannot see a secret, because none of them are ever put in the environment", async () => {
    const file = join(dir, ".env");
    await writeFile(
      file,
      "PGCMLS_CARD=21234567890123\nPGCMLS_PASSWORD=example-horse-battery\n",
    );

    const secrets = await new SecretResolver({ envFile: file }).resolveAll({
      library_card: "env:PGCMLS_CARD",
      library_password: "env:PGCMLS_PASSWORD",
    });
    expect(secrets["library_card"]).toBe("21234567890123");

    const child = spawn(
      process.execPath,
      ["-e", "process.stdout.write(JSON.stringify(process.env))"],
      { ...CHROME_SPAWN_OPTIONS, stdio: ["ignore", "pipe", "pipe"] },
    );
    let out = "";
    child.stdout!.on("data", (chunk) => (out += chunk));
    await new Promise((resolve) => child.once("close", resolve));

    const childEnv = JSON.parse(out) as Record<string, string>;
    // Neither the names nor the values, whatever key they might have arrived under.
    expect(childEnv["PGCMLS_CARD"]).toBeUndefined();
    expect(childEnv["PGCMLS_PASSWORD"]).toBeUndefined();
    expect(out).not.toContain("21234567890123");
    expect(out).not.toContain("example-horse-battery");
  }, 20_000);
});
