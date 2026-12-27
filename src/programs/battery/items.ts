/**
 * The hermes battery "contact-sheets-1" (card H8; contract program-seats §27 and §27.1): five synthetic items, each one turn, drawn by
 * this file's code with answers known in advance. Nothing from a client or a real site goes in.
 *
 * - Three small items, each one 1280x720 sheet of 16 frames (4x4, one frame every 2 s), 17 checks in all: details (7), a cut and a mark
 *   that appears (4), captions to copy (6).
 * - Two different full-size items, each a 10-minute part at 1 frame a second laid out 1440x540 (6x5 tiles of 240x108, 30 s a sheet, so
 *   20 sheets in one ask, the most a turn takes), with timed transcript lines in the prompt; 4 checks each.
 *
 * Any change to an item, a prompt or a scoring rule is a new battery id (§27.1): bump BATTERY_ID, and every listed model is measured again.
 */
import { Canvas, type Rgb, type Tile } from "./canvas.ts";

export const BATTERY_ID = "contact-sheets-1";

export type Size = "small" | "full";

/** One thing asked of a reply, scored right or wrong (score.ts). `label` is the line's label in the reply (A1, A2, ...). */
export type Check =
  | { label: string; kind: "text"; expect: string }
  | { label: string; kind: "number"; expect: number }
  | { label: string; kind: "time"; expect: number }
  | { label: string; kind: "words"; require: string[]; forbid: string[] };

export interface Sheet {
  name: string;
  png: Buffer;
}

export interface BatteryItem {
  id: string;
  size: Size;
  /** The turn's one prompt. */
  prompt: string;
  /** The turn's pictures, in order; drawn on each call (deterministic). */
  sheets: () => Sheet[];
  checks: Check[];
}

const mmss = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

/** A small seeded generator, so a sheet is the same bytes every time. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WHITE: Rgb = [238, 238, 238];
const BLACK: Rgb = [0, 0, 0];
const YELLOW: Rgb = [250, 215, 40];
const RED: Rgb = [225, 35, 35];
const GREEN: Rgb = [40, 200, 80];
const BLUE: Rgb = [50, 100, 235];
const ORANGE: Rgb = [245, 140, 30];
const MAGENTA: Rgb = [215, 50, 200];
const CYAN: Rgb = [30, 220, 230];

/** The time label every tile carries (a black box, top left) and the dark line along its right and bottom edges. */
function frame(tile: Tile, seconds: number): void {
  const c = tile.canvas;
  const label = mmss(seconds);
  c.rect(tile, 0, 0, label.length * 12 + 8, 18, BLACK);
  c.text(tile, 4, 2, label, 2, WHITE);
  c.rect(tile, tile.w - 2, 0, 2, tile.h, [8, 8, 8]);
  c.rect(tile, 0, tile.h - 2, tile.w, 2, [8, 8, 8]);
}

/** The quiet colours of the small items' frames: none is a colour a question names. */
const QUIET: Rgb[] = [[43, 47, 58], [51, 48, 61], [44, 52, 56], [58, 52, 48], [48, 54, 66], [60, 48, 56], [46, 50, 48], [52, 52, 52]];

function smallSheet(draw: (tile: Tile, index: number, seconds: number) => void): Buffer {
  const canvas = new Canvas(1280, 720, BLACK);
  for (let i = 0; i < 16; i++) {
    const tile = canvas.tile((i % 4) * 320, Math.floor(i / 4) * 180, 320, 180);
    const seconds = i * 2;
    canvas.rect(tile, 0, 0, 320, 180, QUIET[(i * 5) % 8]!);
    draw(tile, i, seconds);
    frame(tile, seconds);
  }
  return canvas.png();
}

const questionsBlock = (qs: string[]): string => qs.map((q, i) => `A${i + 1}: ${q}`).join("\n");

function smallPrompt(questions: string[]): string {
  return [
    "The attached image is one contact sheet of a short video: 16 frames, 4 across and 4 down, read left to right and then top to bottom, one frame every 2 seconds. Each frame has its time (m:ss) in a black box at its top left. Look at the picture itself and answer the questions below.",
    "",
    `Reply with exactly ${questions.length} lines, one for each question, each starting with its label (A1:, A2:, and so on) and then the answer only. Where a question asks for text, copy it exactly as it is written.`,
    "",
    "Questions:",
    questionsBlock(questions),
  ].join("\n");
}

function details(): BatteryItem {
  const dots: [number, number][] = [[0.15, 0.35], [0.3, 0.72], [0.45, 0.45], [0.6, 0.78], [0.72, 0.4], [0.86, 0.66], [0.52, 0.2]];
  const sheets = (): Sheet[] => [
    {
      name: "sheet-1.png",
      png: smallSheet((t, i) => {
        const c = t.canvas;
        if (i === 3) for (const [x, y] of dots) c.disc(t, x * t.w, y * t.h, 9, YELLOW);
        if (i === 4) for (const [x, y] of dots.slice(0, 5)) c.disc(t, x * t.w, y * t.h, 9, MAGENTA);
        if (i === 7) c.text(t, t.w - 116, t.h - 22, "GATE B-17", 2, WHITE);
        if (i === 9) {
          c.rect(t, t.w * 0.4, t.h * 0.4, t.w * 0.38, t.h * 0.2, RED);
          c.triangle(t, [t.w * 0.2, t.h * 0.5], [t.w * 0.42, t.h * 0.26], [t.w * 0.42, t.h * 0.74], RED);
        }
        if (i === 10) c.rect(t, t.w * 0.4, t.h * 0.35, 60, 60, WHITE);
        if (i === 12) {
          const width = c.text(t, 36, 70, "PIER 58", 4, WHITE);
          c.rect(t, 36 + width + 14, 62, 46, 46, GREEN);
        }
        if (i === 15) {
          c.disc(t, t.w * 0.2, t.h * 0.4, 18, BLUE);
          c.disc(t, t.w * 0.38, t.h * 0.68, 18, BLUE);
          c.rect(t, t.w * 0.58, t.h * 0.28, 34, 34, ORANGE);
          c.rect(t, t.w * 0.72, t.h * 0.58, 34, 34, ORANGE);
          c.rect(t, t.w * 0.86, t.h * 0.3, 34, 34, ORANGE);
        }
      }),
    },
  ];
  const qs = [
    "At 0:06, how many yellow dots are in the frame? (a number)",
    "At 0:14, what is the small text in the lower right of the frame?",
    "At 0:18, does the red arrow point left or right?",
    "At 0:24, what is the large text in the frame?",
    "At 0:24, what colour is the square beside that text?",
    "At 0:30, how many blue circles are in the frame? (a number)",
    "At 0:30, how many orange squares are in the frame? (a number)",
  ];
  return {
    id: "small-details",
    size: "small",
    prompt: smallPrompt(qs),
    sheets,
    checks: [
      { label: "A1", kind: "number", expect: 7 },
      { label: "A2", kind: "text", expect: "GATE B-17" },
      { label: "A3", kind: "words", require: ["left"], forbid: ["right"] },
      { label: "A4", kind: "text", expect: "PIER 58" },
      { label: "A5", kind: "words", require: ["green"], forbid: ["red", "blue", "orange", "yellow"] },
      { label: "A6", kind: "number", expect: 2 },
      { label: "A7", kind: "number", expect: 3 },
    ],
  };
}

function cutAndMark(): BatteryItem {
  const sheets = (): Sheet[] => [
    {
      name: "sheet-1.png",
      png: smallSheet((t, i) => {
        const c = t.canvas;
        if (i < 7) {
          c.rect(t, 0, 0, t.w, t.h, [26 + 4 * i, 62 + 5 * i, 150 + 6 * i]);
          c.disc(t, t.w * (0.12 + 0.11 * i), t.h * 0.58, 16, WHITE);
        } else {
          c.rect(t, 0, 0, t.w, t.h, [44, 138, 72]);
          c.rect(t, t.w * 0.1, t.h * 0.72, t.w * 0.8, 14, [30, 100, 52]);
          c.disc(t, t.w * (0.82 - 0.07 * (i - 7)), t.h * 0.36, 16, WHITE);
        }
        if (i >= 11) c.disc(t, t.w - 26, 26, 10, RED);
      }),
    },
  ];
  const qs = [
    "At what time does the picture cut to a different scene? (the first frame of the new scene, as m:ss)",
    "At what time does a red dot first appear? (m:ss)",
    "Where in the frame is the red dot (top or bottom, left or right)?",
    "What colour is the background of the scene after the cut?",
  ];
  return {
    id: "small-cut-mark",
    size: "small",
    prompt: smallPrompt(qs),
    sheets,
    checks: [
      { label: "A1", kind: "time", expect: 14 },
      { label: "A2", kind: "time", expect: 22 },
      { label: "A3", kind: "words", require: ["top", "right"], forbid: ["bottom", "left"] },
      { label: "A4", kind: "words", require: ["green"], forbid: ["blue", "red"] },
    ],
  };
}

const CAPTIONS: { frame: number; text: string }[] = [
  { frame: 2, text: "THE FERRY LEAVES AT 6:45 FROM PIER 9" },
  { frame: 8, text: "BRING EXACT CHANGE FOR THE TOLL BOOTH" },
  { frame: 13, text: "LAST CALL, GATE 12, NOW BOARDING!" },
];

/** Breaks words into lines of at most `max` characters, at spaces. */
function wrap(words: string, max: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of words.split(" ")) {
    if (line && line.length + 1 + word.length > max) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines;
}

function captions(): BatteryItem {
  const sheets = (): Sheet[] => [
    {
      name: "sheet-1.png",
      png: smallSheet((t, i) => {
        const c = t.canvas;
        const caption = CAPTIONS.find((k) => k.frame === i);
        if (!caption) return;
        c.rect(t, 0, t.h - 48, t.w, 46, BLACK);
        wrap(caption.text, 26).forEach((line, n) => c.text(t, 6, t.h - 44 + n * 20, line, 2, WHITE));
      }),
    },
  ];
  const qs = [
    "Copy exactly the caption shown at the bottom of the frame at 0:04.",
    "Copy exactly the caption shown at the bottom of the frame at 0:16.",
    "Copy exactly the caption shown at the bottom of the frame at 0:26.",
    "How many frames in the sheet carry a caption? (a number)",
    "At what time is the first caption shown? (m:ss)",
    "At what time is the last caption shown? (m:ss)",
  ];
  return {
    id: "small-captions",
    size: "small",
    prompt: smallPrompt(qs),
    sheets,
    checks: [
      { label: "A1", kind: "text", expect: CAPTIONS[0]!.text },
      { label: "A2", kind: "text", expect: CAPTIONS[1]!.text },
      { label: "A3", kind: "text", expect: CAPTIONS[2]!.text },
      { label: "A4", kind: "number", expect: 3 },
      { label: "A5", kind: "time", expect: 4 },
      { label: "A6", kind: "time", expect: 26 },
    ],
  };
}

/** What a full-size item is made of: its scenes (background from a time on), its events and its transcript. */
interface FullSpec {
  id: string;
  seed: number;
  scenes: { from: number; color: Rgb }[];
  /** The first second the background has the colour the first question names, and that colour's name. */
  turn: { at: number; colour: string };
  code: { from: number; to: number; text: string };
  shape: { kind: "triangle" | "square"; from: number; to: number; color: Rgb; colour: string; /** The transcript line in force when it first appears. */ line: { at: number; says: string } };
  count: { at: number; n: number; color: Rgb; kind: "square" | "circle"; colour: string; noun: string };
}

const SUBJECTS = ["the ferry", "the captain", "a gull", "the crew", "the dockhand", "a tourist", "the mate", "the pilot", "a vendor", "the guide"];
const ACTIONS = ["waits beside", "slowly passes", "looks across", "walks along", "turns toward", "stops near", "calls out to", "points at", "sits under", "checks the lines on"];
const PLACES = ["the pier", "the old crane", "the fish market", "the north gate", "the lower deck", "the ticket booth", "the loading ramp", "the far buoy", "the signal mast", "the coal shed"];

function transcript(spec: FullSpec): { at: number; text: string }[] {
  const rand = mulberry32(spec.seed ^ 0x5eed);
  const lines: { at: number; text: string }[] = [];
  const key = spec.shape.line.at;
  for (let at = 3; at < 600; at += 9 + Math.floor(rand() * 9)) {
    // The key line stands alone around its time: nothing from 6 s before to 12 s after it but the key itself, so "the line in force" is it.
    if (at > key - 7 && at < key + 13) continue;
    lines.push({ at, text: `${SUBJECTS[Math.floor(rand() * SUBJECTS.length)]} ${ACTIONS[Math.floor(rand() * ACTIONS.length)]} ${PLACES[Math.floor(rand() * PLACES.length)]}` });
  }
  lines.push({ at: key, text: spec.shape.line.says });
  return lines.sort((a, b) => a.at - b.at);
}

function fullSheets(spec: FullSpec): Sheet[] {
  const sheets: Sheet[] = [];
  for (let s = 0; s < 20; s++) {
    const canvas = new Canvas(1440, 540, BLACK);
    for (let j = 0; j < 30; j++) {
      const seconds = s * 30 + j;
      const tile = canvas.tile((j % 6) * 240, Math.floor(j / 6) * 108, 240, 108);
      const scene = [...spec.scenes].reverse().find((k) => k.from <= seconds)!;
      canvas.rect(tile, 0, 0, 240, 108, scene.color);
      // A quiet walker, so no two tiles are alike and a model cannot read the time from the background.
      canvas.disc(tile, 20 + ((seconds * 13) % 190), 62 + Math.round(18 * Math.sin(seconds / 3)), 7, [150, 150, 150]);
      if (seconds >= spec.code.from && seconds <= spec.code.to) canvas.text(tile, 22, 42, spec.code.text, 3, WHITE);
      if (seconds >= spec.shape.from && seconds <= spec.shape.to) {
        if (spec.shape.kind === "triangle") canvas.triangle(tile, [196, 30], [226, 90], [166, 90], spec.shape.color);
        else canvas.rect(tile, 20, 40, 44, 44, spec.shape.color);
      }
      // The counted shapes: the question's second has `n`; its neighbours have 3 to 5 or so (never n), to catch a guess from the next tile.
      if (Math.abs(seconds - spec.count.at) <= 5) {
        const n = seconds === spec.count.at ? spec.count.n : spec.count.n === 5 ? 2 + (seconds % 3) : 3 + (seconds % 3);
        const rand = mulberry32(spec.seed + seconds);
        for (let k = 0; k < n; k++) {
          const x = 14 + (k % 4) * 30 + Math.floor(rand() * 8);
          const y = 26 + Math.floor(k / 4) * 30 + Math.floor(rand() * 6);
          if (spec.count.kind === "square") canvas.rect(tile, x, y, 15, 15, spec.count.color);
          else canvas.disc(tile, x + 7, y + 7, 7, spec.count.color);
        }
      }
      frame(tile, seconds);
    }
    sheets.push({ name: `sheet-${String(s + 1).padStart(2, "0")}.png`, png: canvas.png() });
  }
  return sheets;
}

function fullItem(spec: FullSpec): BatteryItem {
  const lines = transcript(spec);
  const qs = [
    `At what time does the background first turn ${spec.turn.colour}? (m:ss)`,
    `What text is shown at ${mmss(spec.code.from)}? Copy it exactly.`,
    `At what time does the ${spec.shape.colour} ${spec.shape.kind} first appear, and which transcript line is being spoken then? Give only the timestamp of that transcript line (m:ss).`,
    `At ${mmss(spec.count.at)}, how many ${spec.count.colour} ${spec.count.noun} are in the frame? (a number)`,
  ];
  const prompt = [
    "The attached images are the contact sheets of one 10-minute part of a video, sheet-01.png to sheet-20.png in order: 1 frame a second, 30 frames a sheet laid out 6 across and 5 down, read left to right and then top to bottom, so sheet 1 covers 0:00 to 0:29, sheet 2 covers 0:30 to 0:59, and so on. Each frame has its time (m:ss) in a black box at its top left. Below are the transcript lines of the part, each with the time it begins. Look at the pictures themselves and answer the questions below.",
    "",
    "Transcript:",
    ...lines.map((l) => `[${mmss(l.at)}] ${l.text}`),
    "",
    `Reply with exactly ${qs.length} lines, one for each question, each starting with its label (A1:, A2:, and so on) and then the answer only. Where a question asks for text, copy it exactly as it is written.`,
    "",
    "Questions:",
    questionsBlock(qs),
  ].join("\n");
  return {
    id: spec.id,
    size: "full",
    prompt,
    sheets: () => fullSheets(spec),
    checks: [
      { label: "A1", kind: "time", expect: spec.turn.at },
      { label: "A2", kind: "text", expect: spec.code.text },
      { label: "A3", kind: "time", expect: spec.shape.line.at },
      { label: "A4", kind: "number", expect: spec.count.n },
    ],
  };
}

const FULL_ONE: FullSpec = {
  id: "full-1",
  seed: 1,
  scenes: [
    { from: 0, color: [50, 60, 82] },
    { from: 108, color: [92, 66, 46] },
    { from: 185, color: [84, 84, 88] },
    { from: 258, color: [34, 128, 70] },
    { from: 382, color: [96, 60, 52] },
    { from: 494, color: [46, 56, 86] },
  ],
  turn: { at: 258, colour: "green" },
  code: { from: 462, to: 467, text: "OTTER 2694" },
  shape: { kind: "triangle", from: 355, to: 364, color: YELLOW, colour: "yellow", line: { at: 352, says: "the harbour bell rings twice and the flag goes up" } },
  count: { at: 571, n: 5, color: RED, kind: "square", colour: "red", noun: "squares" },
};

const FULL_TWO: FullSpec = {
  id: "full-2",
  seed: 2,
  scenes: [
    { from: 0, color: [88, 62, 48] },
    { from: 95, color: [48, 58, 90] },
    { from: 170, color: [84, 84, 90] },
    { from: 367, color: [112, 52, 142] },
    { from: 465, color: [40, 72, 98] },
    { from: 530, color: [92, 64, 50] },
  ],
  turn: { at: 367, colour: "purple" },
  code: { from: 146, to: 151, text: "MARLIN 4079" },
  shape: { kind: "square", from: 520, to: 529, color: CYAN, colour: "cyan", line: { at: 517, says: "the lighthouse keeper waves from the upper deck" } },
  count: { at: 183, n: 6, color: BLUE, kind: "circle", colour: "blue", noun: "circles" },
};

/** The five items in the order a round runs them. */
export function batteryItems(): BatteryItem[] {
  return [details(), cutAndMark(), captions(), fullItem(FULL_ONE), fullItem(FULL_TWO)];
}

/** How many checks a round holds, and a run (two rounds). */
export const CHECKS_PER_ROUND = 25;
export const ROUNDS = 2;
