#!/usr/bin/env node
/**
 * Card FP1 (contract program-seats §31): does this program, on this machine, read a PDF, a Word file and an Excel file from its inbox?
 *
 * It makes three small files, each with a random word of its own that stands nowhere else, runs ONE turn through the real path (scripts/program-turn.mjs)
 * asking for the words, and compares. The PDF has a page of text and a page that is only a picture; the Excel file has a formula, whose text is asked for.
 * Nothing goes into the config or to the daemon: it prints the lines to put there, for this machine alone.
 *
 *   node scripts/measure-documents.mjs <claude-code|codex|opencode|hermes|antigravity> <outdir>          makes the files, runs nothing
 *   node scripts/measure-documents.mjs <surface> <outdir> --go [--model M] [--effort E] [--home PATH] [--binary PATH]    one turn, real allowance; never a second
 *
 * `--binary`: where the program stands, where this machine's config names a place of its own for it.
 *
 * Exit 0: a turn answered (or, without --go, the files are made). 1: the turn gave no usable answer. 2: usage.
 */
import { spawnSync } from "node:child_process";
import { randomInt } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";

const SURFACES = ["claude-code", "codex", "opencode", "hermes", "antigravity"];
const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** A zip of stored entries: all that a Word or Excel file is around its XML. */
function zip(entries) {
  const locals = [];
  const central = [];
  let at = 0;
  for (const [name, text] of entries) {
    const data = Buffer.from(text, "utf8");
    const label = Buffer.from(name, "utf8");
    const head = Buffer.alloc(26);
    head.writeUInt16LE(20, 0);
    head.writeUInt16LE(0x21, 8); // 1 January 1980
    head.writeUInt32LE(crc32(data), 10);
    head.writeUInt32LE(data.length, 14);
    head.writeUInt32LE(data.length, 18);
    head.writeUInt16LE(label.length, 22);
    locals.push(Buffer.from("PK\x03\x04", "latin1"), head, label, data);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(at, 10);
    central.push(Buffer.from("PK\x01\x02\x14\x00", "latin1"), head, tail, label);
    at += 4 + head.length + label.length + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.write("PK\x05\x06", 0, "latin1");
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(at, 16);
  return Buffer.concat([...locals, directory, end]);
}

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const TYPES = "application/vnd.openxmlformats-officedocument";
const LINKS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const rels = (list) => `${XML}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${list.map(([id, type, target]) => `<Relationship Id="${id}" Type="${LINKS}/${type}" Target="${target}"/>`).join("")}</Relationships>`;
const contentTypes = (parts) => `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${parts.map(([name, type]) => `<Override PartName="${name}" ContentType="${TYPES}.${type}+xml"/>`).join("")}</Types>`;

export function docx(word) {
  const p = (text) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
  return zip([
    ["[Content_Types].xml", contentTypes([["/word/document.xml", "wordprocessingml.document.main"]])],
    ["_rels/.rels", rels([["rId1", "officeDocument", "word/document.xml"]])],
    ["word/document.xml", `${XML}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${p("Minutes of a meeting that never took place.")}${p(`The word of this Word file is ${word}.`)}</w:body></w:document>`],
  ]);
}

export function xlsx(word, a, b) {
  const text = (ref, value) => `<c r="${ref}" t="inlineStr"><is><t>${value}</t></is></c>`;
  return zip([
    ["[Content_Types].xml", contentTypes([["/xl/workbook.xml", "spreadsheetml.sheet.main"], ["/xl/worksheets/sheet1.xml", "spreadsheetml.worksheet"]])],
    ["_rels/.rels", rels([["rId1", "officeDocument", "xl/workbook.xml"]])],
    ["xl/workbook.xml", `${XML}<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${LINKS}"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ["xl/_rels/workbook.xml.rels", rels([["rId1", "worksheet", "worksheets/sheet1.xml"]])],
    ["xl/worksheets/sheet1.xml", `${XML}<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1">${text("A1", "The word of this Excel file")}${text("B1", word)}</row><row r="2">${text("A2", "Amounts")}<c r="B2"><v>${a}</v></c><c r="C2"><v>${b}</v></c><c r="D2"><f>SUM(B2:C2)*3</f><v>${(a + b) * 3}</v></c></row></sheetData></worksheet>`],
  ]);
}

/** Capital letters, seven rows of five dots each, a row as five bits. */
const DOTS = {
  A: "ehhvhhh", B: "uhhuhhu", C: "ehggghe", D: "uhhhhhu", E: "vgguggv", F: "vgguggg", G: "ehgnhhe", H: "hhhvhhh", I: "e44444e", J: "72222ic", K: "hikokih", L: "ggggggv", M: "hrllhhh", N: "hhpljhh", O: "ehhhhhe", P: "uhhuggg", R: "uhhukih", S: "fgge11u", T: "v444444", U: "hhhhhhe", V: "hhhhha4", W: "hhhllla", X: "hha4ahh", Y: "hhha444", Z: "v1248gv",
};
const rowsOf = (letter) => [...DOTS[letter]].map((c) => parseInt(c, 32));

/** The word as a grey picture: dark letters on white, each dot `size` pixels wide. */
export function picture(word, size = 12) {
  const width = (word.length * 6 + 3) * size;
  const height = 11 * size;
  const pixels = Buffer.alloc(width * height, 255);
  [...word].forEach((letter, i) =>
    rowsOf(letter).forEach((bits, row) => {
      for (let col = 0; col < 5; col++) {
        if (!((bits >> (4 - col)) & 1)) continue;
        for (let y = 0; y < size; y++) pixels.fill(20, ((row + 2) * size + y) * width + (2 + i * 6 + col) * size, ((row + 2) * size + y) * width + (3 + i * 6 + col) * size);
      }
    }),
  );
  return { width, height, pixels };
}

export function pdf(word, pictured) {
  const image = picture(pictured);
  const stream = (dict, data) => Buffer.concat([Buffer.from(`<< ${dict} /Length ${data.length} >>\nstream\n`, "latin1"), data, Buffer.from("\nendstream", "latin1")]);
  const page = (contents, resources) => Buffer.from(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents ${contents} 0 R /Resources << ${resources} >> >>`);
  const objects = [
    Buffer.from("<< /Type /Catalog /Pages 2 0 R >>"),
    Buffer.from("<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>"),
    page(5, "/Font << /F1 7 0 R >>"),
    page(6, "/XObject << /Im1 8 0 R >>"),
    stream("", Buffer.from(`BT /F1 16 Tf 72 700 Td (A page of text in a made-up PDF.) Tj 0 -28 Td (The word of this page is ${word}.) Tj ET`)),
    stream("", Buffer.from(`q 468 0 0 ${Math.round((468 * image.height) / image.width)} 72 500 cm /Im1 Do Q`)),
    Buffer.from("<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"),
    stream(`/Type /XObject /Subtype /Image /Width ${image.width} /Height ${image.height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode`, deflateSync(image.pixels)),
  ];
  const parts = [Buffer.from("%PDF-1.4\n%\xe2\xe3\xcf\xd3\n", "latin1")];
  const offsets = [];
  let at = parts[0].length;
  objects.forEach((body, i) => {
    offsets.push(at);
    const object = Buffer.concat([Buffer.from(`${i + 1} 0 obj\n`), body, Buffer.from("\nendobj\n")]);
    parts.push(object);
    at += object.length;
  });
  parts.push(Buffer.from(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${at}\n%%EOF\n`));
  return Buffer.concat(parts);
}

/** A word nobody would guess: four syllables of a consonant and a vowel. */
const madeUp = () => Array.from({ length: 4 }, () => "BDFGKLMNPRSTVZ"[randomInt(14)] + "AEIOU"[randomInt(5)]).join("");

export const PROMPT = `Three files are attached. Open each of them and answer with one JSON object and nothing else, with these five keys:
"pdf_text": the word that page 1 of the PDF says is its word;
"pdf_picture": the word shown in the picture on page 2 of the PDF;
"docx": the word that the Word file says is its word;
"xlsx": the word in cell B1 of the Excel file;
"xlsx_formula": the formula in cell D2 of the Excel file, as it is written there, not its result.
Where you could not read something, put null. Do not guess.`;

const letters = (value) => (typeof value === "string" ? value.toUpperCase().replace(/[^A-Z]/g, "") : null);

/** What the answer shows was read. An Excel file counts only with its word and its formula. */
export function judge(text, words) {
  let said = null;
  try {
    said = JSON.parse(text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1));
  } catch {
    /* no JSON in the answer */
  }
  if (said === null || typeof said !== "object") return null;
  const found = {
    pdf_text: letters(said.pdf_text) === words.pdf_text,
    pdf_picture: letters(said.pdf_picture) === words.pdf_picture,
    docx: letters(said.docx) === words.docx,
    xlsx: letters(said.xlsx) === words.xlsx,
    xlsx_formula: typeof said.xlsx_formula === "string" && said.xlsx_formula.replace(/[\s=$]/g, "").toUpperCase() === "SUM(B2:C2)*3",
  };
  return { found, reads: [...(found.pdf_text ? ["pdf"] : []), ...(found.docx ? ["docx"] : []), ...(found.xlsx && found.xlsx_formula ? ["xlsx"] : [])] };
}

function main() {
  const args = process.argv.slice(2);
  const passed = [];
  for (const name of ["--model", "--effort", "--home", "--binary"]) {
    const at = args.indexOf(name);
    if (at >= 0) passed.push(...args.splice(at, 2));
  }
  const go = args.includes("--go");
  const [surface, out, ...more] = args.filter((arg) => arg !== "--go");
  const usage = (why) => {
    console.error(`${why}\nusage: measure-documents.mjs <${SURFACES.join("|")}> <outdir> [--go] [--model M] [--effort E] [--home PATH] [--binary PATH]`);
    process.exit(2);
  };
  if (!SURFACES.includes(surface) || !out || more.length > 0) usage("one program and one folder");
  const dir = resolve(out);
  if (dir === REPO || dir.startsWith(REPO + sep)) usage(`${out} is inside the repository`);
  // One turn a folder: a second start with --go must not run a second turn by accident.
  if (existsSync(join(dir, "report.pdf"))) usage(`${out} was used before; name a new folder`);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const words = { pdf_text: madeUp(), pdf_picture: madeUp(), docx: madeUp(), xlsx: madeUp() };
  const files = { "report.pdf": pdf(words.pdf_text, words.pdf_picture), "letter.docx": docx(words.docx), "table.xlsx": xlsx(words.xlsx, randomInt(11, 90), randomInt(11, 90)) };
  for (const [name, data] of Object.entries(files)) writeFileSync(join(dir, name), data, { mode: 0o600 });
  const keepWords = () => writeFileSync(join(dir, "words.json"), JSON.stringify(words), { mode: 0o600 });
  if (!go) {
    keepWords();
    console.log(`made ${Object.keys(files).join(", ")} and words.json in ${dir}; no turn run (--go runs one, in a new folder)`);
    return 0;
  }
  // Under the test's fake program only: which binary, and a fixed memory reading.
  const test = process.env.ONEBROWSER_MEASURE_TEST_BINARY ? ["--binary", process.env.ONEBROWSER_MEASURE_TEST_BINARY, "--pressure", "1"] : [];
  const ran = spawnSync(process.execPath, [join(REPO, "scripts", "program-turn.mjs"), surface, join(dir, "turn"), "--documents", "--deadline-s", "600", "--prompt", PROMPT, ...Object.keys(files).flatMap((name) => ["--file", join(dir, name)]), ...passed, ...test], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  // Written only now: a program that looks around its folder must not find the answers.
  keepWords();
  let summary = null;
  try {
    summary = JSON.parse(ran.stdout);
  } catch {
    /* said below */
  }
  if (!summary?.result?.ok) {
    console.log(`no answer: ${summary?.result?.kind ?? ""} ${summary?.result?.detail ?? ran.stderr.slice(-400)}`.trim());
    return 1;
  }
  writeFileSync(join(dir, "answer.txt"), summary.result.text, { mode: 0o600 });
  const verdict = judge(summary.result.text, words);
  if (verdict === null) {
    console.log(`the answer is no JSON; it is in ${join(dir, "answer.txt")}`);
    return 1;
  }
  console.log(`${surface}, model ${summary.result.by?.model ?? "its default"}, ${Math.round(summary.wallMs / 1000)} s`);
  for (const [what, ok] of Object.entries(verdict.found)) console.log(`  ${ok ? "read    " : "NOT READ"} ${what}`);
  if (verdict.reads.length === 0) console.log("nothing to put in the config");
  else console.log(`for this machine's config, under programs.surfaces.${surface}:\n  documents: { reads: [${verdict.reads.join(", ")}]${verdict.reads.includes("pdf") ? `, pdf_pictures: ${verdict.found.pdf_picture}` : ""}, measured_at: "${new Date().toISOString().slice(0, 19)}Z" }`);
  return 0;
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main());
