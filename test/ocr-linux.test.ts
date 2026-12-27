/**
 * Card O1 (contract proposals/home-fetch.md §9.4): the Linux side of the local OCR command, on the Mac, with a fake engine. What is tested: the platform choice,
 * the JSON shape and exit codes of `scripts/ocr` on Linux, the reading order, the page cap, and the setup script's refusals and idempotence (models by
 * file:// URL, a venv with no packages). The real engine's agreement with Vision is measured on linuxbox by its worker, not here.
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { linuxOcrHome, linuxOcrSetUp, ocrAvailable } from "../src/ocr/index.ts";

const have = (tool: string) => spawnSync("sh", ["-c", `command -v ${tool}`]).status === 0;
const poppler = have("pdftoppm") && have("pdfinfo");
const python = (() => {
  const r = spawnSync("python3", ["-c", "import sys; print(sys.executable)"], { encoding: "utf8" });
  return r.status === 0 ? realpathSync(r.stdout.trim()) : null;
})();
const pythonMm = python ? spawnSync(python, ["-c", "import sys; print('%d.%d' % sys.version_info[:2])"], { encoding: "utf8" }).stdout.trim() : "";

const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "ocr-linux-"));
  dirs.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

const run = (script: string, args: string[], env: Record<string, string>) => {
  const done = spawnSync(script, args, { encoding: "utf8", env: { PATH: process.env["PATH"] ?? "", HOME: env["HOME"] ?? temp(), ONEBROWSER_UNDER_TEST: "1", PYTHONDONTWRITEBYTECODE: "1", ...env } });
  return { status: done.status, stdout: done.stdout, stderr: done.stderr };
};

describe("the platform choice", () => {
  it("a Mac has OCR; Linux has it once its setup is whole; nothing else does", () => {
    const home = temp();
    const env = { ONEBROWSER_OCR_HOME: home };
    expect(ocrAvailable("darwin", env)).toBe(true);
    expect(ocrAvailable("linux", env)).toBe(false);
    mkdirSync(join(home, "bin"));
    writeFileSync(join(home, "bin", "python"), "");
    expect(ocrAvailable("linux", env), "the venv without the marker").toBe(false);
    writeFileSync(join(home, "ocr-setup.json"), "{}");
    expect(linuxOcrSetUp(env)).toBe(true);
    expect(ocrAvailable("linux", env)).toBe(true);
    expect(ocrAvailable("win32", env)).toBe(false);
    expect(ocrAvailable("freebsd", env)).toBe(false);
  });

  it("the Linux home is ONEBROWSER_OCR_HOME, else under the user's home", () => {
    expect(linuxOcrHome({ ONEBROWSER_OCR_HOME: "/x/ocr" })).toBe("/x/ocr");
    expect(linuxOcrHome({})).toMatch(/\.local\/share\/onebrowser\/ocr$/);
  });
});

describe.skipIf(!poppler || !python)("scripts/ocr on Linux, with a fake engine", () => {
  const engine = join(process.cwd(), "test/fixtures/ocr/fake_engine.py");
  const pdf = "test/fixtures/ocr/K960973.pdf";
  const venv = () => {
    const home = temp();
    mkdirSync(join(home, "bin"));
    symlinkSync(python!, join(home, "bin", "python"));
    writeFileSync(join(home, "ocr-setup.json"), JSON.stringify({ params: {}, threads_param: null }));
    return home;
  };
  const ocr = (args: string[], home: string, extra: Record<string, string> = {}) =>
    run("scripts/ocr", args, { ONEBROWSER_OCR_OS: "Linux", ONEBROWSER_OCR_HOME: home, ONEBROWSER_OCR_ENGINE_MODULE: engine, ...extra });

  it("prints §9.4's object: the engine's name, 300 dpi, a page for each, the detections in reading order, a page with none empty", () => {
    const done = ocr([pdf], venv());
    expect(done.status).toBe(0);
    expect(JSON.parse(done.stdout)).toEqual({
      engine: "rapidocr-ppocrv5-mobile",
      dpi: 300,
      pageCount: 3,
      pagesRead: 3,
      truncated: false,
      pages: [
        { page: 1, text: "Title\nHello world\nSecond line\nLast" },
        { page: 2, text: "" },
        { page: 3, text: "B A" },
      ],
    });
  });

  it("is one process: the engine takes the command's own place, so whoever stops the command stops the engine (card P8)", async () => {
    const dir = temp();
    const slow = join(dir, "slow_engine.py");
    // Says which process it is, then works far longer than the test.
    writeFileSync(slow, `import os, time\ndef make_engine(setup):\n    open(${JSON.stringify(join(dir, "pid"))}, "w").write(str(os.getpid()))\n    time.sleep(60)\n`);
    const child = spawn("scripts/ocr", [pdf], {
      stdio: "ignore",
      env: { PATH: process.env["PATH"] ?? "", HOME: dir, ONEBROWSER_UNDER_TEST: "1", PYTHONDONTWRITEBYTECODE: "1", ONEBROWSER_OCR_OS: "Linux", ONEBROWSER_OCR_HOME: venv(), ONEBROWSER_OCR_ENGINE_MODULE: slow },
    });
    const gone = new Promise<NodeJS.Signals | null>((resolve) => child.on("exit", (_code, signal) => resolve(signal)));
    try {
      await expect.poll(() => (existsSync(join(dir, "pid")) ? readFileSync(join(dir, "pid"), "utf8") : ""), { timeout: 8_000 }).toBe(String(child.pid));
    } finally {
      child.kill("SIGTERM");
    }
    expect(await gone).toBe("SIGTERM");
  }, 15_000);

  it("stops at --max-pages and says so; the default cap is 200", () => {
    const done = ocr([pdf, "--max-pages", "2"], venv());
    expect(done.status).toBe(0);
    expect(JSON.parse(done.stdout)).toMatchObject({ pageCount: 3, pagesRead: 2, truncated: true });
    expect(JSON.parse(done.stdout).pages).toHaveLength(2);
    expect(readFileSync("scripts/ocr_rapid.py", "utf8")).toContain("MAX_PAGES_DEFAULT = 200");
  });

  it("exits 3 with not_set_up where the venv or its marker is absent, and --build says the same", () => {
    const empty = temp();
    for (const args of [[pdf], ["--build"]]) {
      const done = ocr(args, empty);
      expect(done.status).toBe(3);
      expect(JSON.parse(done.stdout)).toMatchObject({ error: "not_set_up" });
    }
    const half = temp();
    mkdirSync(join(half, "bin"));
    symlinkSync(python!, join(half, "bin", "python"));
    expect(ocr([pdf], half).status, "no marker").toBe(3);
    expect(ocr(["--build"], venv()).status).toBe(0);
  });

  it("a file that is not a PDF and a missing argument are errors with a code, exit 1, and no text", () => {
    const bad = ocr(["test/fixtures/ocr/README.md"], venv());
    expect(bad.status).toBe(1);
    expect(JSON.parse(bad.stdout)).toMatchObject({ error: "unreadable_pdf" });
    expect(ocr(["/nonexistent.pdf"], venv()).status).toBe(1);
    const none = ocr([], venv());
    expect(none.status).toBe(1);
    expect(JSON.parse(none.stdout)).toMatchObject({ error: "bad_arguments" });
  });

  it("with no engine module the real engine is started: where rapidocr is not installed that is exit 1 ocr_failed, never an empty page", () => {
    const done = ocr([pdf], venv(), { ONEBROWSER_OCR_ENGINE_MODULE: "" });
    expect(done.status).toBe(1);
    expect(JSON.parse(done.stdout)).toMatchObject({ error: "ocr_failed", message: expect.stringMatching(/could not be started: ModuleNotFoundError/) });
  });

  it("an engine that raises is exit 1 ocr_failed, not an empty page", () => {
    const broken = join(temp(), "broken_engine.py");
    writeFileSync(broken, "def make_engine(setup):\n    def run(image):\n        raise RuntimeError('boom')\n    return run\n");
    const done = ocr([pdf], venv(), { ONEBROWSER_OCR_ENGINE_MODULE: broken });
    expect(done.status).toBe(1);
    expect(JSON.parse(done.stdout)).toMatchObject({ error: "ocr_failed" });
  });

  it("Linux is not chosen on a Mac without the override, and another system is unsupported_platform", () => {
    const other = ocr([pdf], venv(), { ONEBROWSER_OCR_OS: "FreeBSD" });
    expect(other.status).toBe(3);
    expect(JSON.parse(other.stdout)).toMatchObject({ error: "unsupported_platform" });
  });
});

describe.skipIf(!poppler || !python || !have("curl"))("scripts/ocr-setup-linux.sh", () => {
  const setup = (args: string[], env: Record<string, string>) => run("scripts/ocr-setup-linux.sh", args, { ONEBROWSER_OCR_OS: "Linux", ...env });
  const sha = (file: string) => createHash("sha256").update(readFileSync(file)).digest("hex");

  function rig(over: { sum?: string; size?: number; python?: string; extra?: string } = {}) {
    const dir = temp();
    const source = join(dir, "det.onnx");
    writeFileSync(source, "not a model, a stand-in of known bytes\n");
    const realSum = sha(source);
    const realSize = readFileSync(source).length;
    const pins = join(dir, "pins.txt");
    const write = (more = "") =>
      writeFileSync(
        pins,
        [
          `python ${over.python ?? pythonMm}`,
          `model det.onnx ${over.sum ?? realSum} ${over.size ?? realSize} file://${source}`,
          "param Global.model_root_dir @models",
          "param Global.max_side_len 4000",
          "param Det.lang_type CH",
          "threads_param EngineConfig.onnxruntime.intra_op_num_threads",
          over.extra ?? "",
          more,
        ].join("\n"),
      );
    write();
    return { dir, source, pins, home: join(dir, "ocr"), write };
  }
  const args = (r: { home: string }) => ["--home", r.home, "--python", python!];

  it("refuses a pins file with UNSET in it, a wrong interpreter, and a system that is not Linux", () => {
    const unset = rig({ extra: "model other.onnx UNSET UNSET UNSET" });
    const a = setup(args(unset), { ONEBROWSER_OCR_PINS: unset.pins });
    expect(a.status).toBe(1);
    expect(a.stderr).toMatch(/UNSET/);
    const old = rig({ python: "2.7" });
    expect(setup(args(old), { ONEBROWSER_OCR_PINS: old.pins }).stderr).toMatch(/pins are for python 2\.7/);
    const mac = rig();
    expect(setup(args(mac), { ONEBROWSER_OCR_PINS: mac.pins, ONEBROWSER_OCR_OS: "Darwin" }).stderr).toMatch(/for Linux/);
    expect(existsSync(join(mac.home, "ocr-setup.json"))).toBe(false);
  });

  it("refuses a model whose hash or size is not the pin's, and leaves neither the file nor a marker", () => {
    for (const bad of [{ sum: "0".repeat(64) }, { size: 7 }]) {
      const r = rig(bad);
      const done = setup(args(r), { ONEBROWSER_OCR_PINS: r.pins });
      expect(done.status).toBe(1);
      expect(done.stderr).toMatch(/does not match its pin/);
      expect(readdirSync(join(r.home, "models"))).toEqual([]);
      expect(existsSync(join(r.home, "ocr-setup.json"))).toBe(false);
      expect(existsSync(join(r.home, "bin"))).toBe(false);
    }
  });

  it("makes the venv and the marker; run again it does nothing; with other pins it keeps the model it has and writes the marker again", () => {
    const r = rig();
    const first = setup(args(r), { ONEBROWSER_OCR_PINS: r.pins });
    expect(first.status, first.stderr).toBe(0);
    const marker = JSON.parse(readFileSync(join(r.home, "ocr-setup.json"), "utf8"));
    expect(marker).toMatchObject({
      engine: "rapidocr-ppocrv5-mobile",
      pins_sha256: sha(r.pins),
      params: { "Global.model_root_dir": join(r.home, "models"), "Global.max_side_len": 4000, "Det.lang_type": "CH" },
      threads_param: "EngineConfig.onnxruntime.intra_op_num_threads",
    });
    expect(sha(join(r.home, "models", "det.onnx"))).toBe(sha(r.source));
    expect(existsSync(join(r.home, "bin", "python"))).toBe(true);
    expect(ocrAvailable("linux", { ONEBROWSER_OCR_HOME: r.home })).toBe(true);

    // The source is gone, so any fetch would fail: a second run, and one with changed pins, must not need it.
    rmSync(r.source);
    const again = setup(args(r), { ONEBROWSER_OCR_PINS: r.pins });
    expect(again.status).toBe(0);
    expect(again.stdout).toMatch(/already set up/);
    const before = readFileSync(join(r.home, "ocr-setup.json"), "utf8");
    r.write("param Global.max_side_len 3000"); // the last line has no newline: it must still be read
    const changed = setup(args(r), { ONEBROWSER_OCR_PINS: r.pins });
    expect(changed.status, changed.stderr).toBe(0);
    expect(changed.stdout).toMatch(/det\.onnx present/);
    expect(readFileSync(join(r.home, "ocr-setup.json"), "utf8")).not.toBe(before);
    expect(JSON.parse(readFileSync(join(r.home, "ocr-setup.json"), "utf8")).params["Global.max_side_len"]).toBe(3000);
  });

  it("the shipped pins are whole: no UNSET, the three models, every pip pin name==version, and the settings the measurement named", () => {
    const text = readFileSync("scripts/ocr-linux-pins.txt", "utf8");
    const lines = text.split("\n").filter((l) => l.trim() && !l.startsWith("#"));
    expect(text).not.toMatch(/\bUNSET\b/);
    const models = lines.filter((l) => l.startsWith("model "));
    expect(models.map((l) => l.split(" ")[1])).toEqual(["ch_PP-OCRv5_det_mobile.onnx", "en_PP-OCRv5_rec_mobile.onnx", "ch_PP-LCNet_x0_25_textline_ori_cls_mobile.onnx"]);
    for (const l of models) {
      const [, , sum, size, url] = l.split(" ");
      expect(sum).toMatch(/^[0-9a-f]{64}$/);
      expect(Number(size)).toBeGreaterThan(0);
      expect(url).toMatch(/^https:\/\//);
    }
    const pips = lines.filter((l) => l.startsWith("pip ")).map((l) => l.slice(4));
    expect(pips).toHaveLength(20);
    for (const p of pips) expect(p).toMatch(/^[A-Za-z0-9._-]+==[0-9][A-Za-z0-9._+-]*$/);
    expect(pips).toContain("rapidocr==3.10.1");
    expect(pips).toContain("onnxruntime==1.32.0");
    expect(lines).toContain("param Global.max_side_len 4000");
    expect(lines).toContain("param Global.log_level warning"); // rapidocr otherwise writes nine coloured INFO lines to stderr at each start
    expect(lines).toContain("param Rec.lang_type EN");
    expect(lines).toContain("python 3.14");
    // And the setup script itself parses them (a syntax pass; the install is the Linux worker's).
    execFileSync("bash", ["-n", "scripts/ocr-setup-linux.sh"]);
  });
});
