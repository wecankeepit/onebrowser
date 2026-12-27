// The tools moved to src/media/tools.ts (card x6: the seats cut video with the same ffprobe and a stoppable child); the names stay here.
export { FFPROBE, YT_DLP, childEnv, codecWord, ytDlpEnv, probeArgs, readProbe, runTool } from "../../media/tools.ts";
export type { Probed, ToolOptions, ToolResult } from "../../media/tools.ts";

/** 4 GiB (§2 `too_large`): yt-dlp is told it too, so a larger file is never fully fetched. */
export const MAX_BYTES = 4 * 1024 ** 3;

/**
 * §3: the best avc1 video with mp4a audio at or under the height; where YouTube offers no avc1 at that height, the
 * best at or under it (merged or remuxed into mp4 by stream copy); last, the best single file at or under it.
 */
export function formatSelector(maxHeight: number): string {
  const h = `[height<=${maxHeight}]`;
  return `bv*[vcodec^=avc1]${h}+ba[acodec^=mp4a]/bv*${h}+ba/b${h}`;
}

/** Arguments every call carries. `--ignore-config` is first, so nothing a config file says is read. */
const COMMON = ["--ignore-config", "--no-playlist", "--no-colors", "--no-progress", "--socket-timeout", "30", "--retries", "3"];

/** One call that reads the video's page and prints what yt-dlp found, downloading nothing. */
export function infoArgs(url: string): string[] {
  return [...COMMON, "--dump-single-json", "--skip-download", "--no-warnings", "--", url];
}

/**
 * The download. `--merge-output-format` and `--remux-video` both name mp4 and both copy streams: there is no
 * `--recode-video` anywhere, because nothing is ever re-encoded (§6, the onebrowser manager's decision).
 */
export function downloadArgs(input: { url: string; maxHeight: number; outputTemplate: string }): string[] {
  return [
    ...COMMON,
    "-f",
    formatSelector(input.maxHeight),
    "--merge-output-format",
    "mp4",
    "--remux-video",
    "mp4",
    "--max-filesize",
    String(MAX_BYTES),
    "--no-mtime",
    "-o",
    input.outputTemplate,
    "--",
    input.url,
  ];
}


/** What yt-dlp's last words mean to this route. */
export type FailureKind =
  /** YouTube asked the client to prove it is not a bot, or to sign in for that reason: stop for the day. */
  | "challenge"
  /** Removed, private, members-only, age-restricted, not in this country: no sign-in is used to reach it. */
  | "not_found"
  /** Anything else: the network, an extractor that broke, a file that did not appear. */
  | "other";

/**
 * Sorted on yt-dlp's own words, which are the only evidence there is.
 *
 * The order is the point. "Sign in to confirm your age" is an age restriction (`not_found`), and "Sign in to confirm
 * you're not a bot" is the check (`challenge`): the first rule that matches wins, and the bot check is read before the
 * general "sign in" words. A 429 is YouTube refusing the client, so it stops the site as a check does. Anything
 * unrecognised is `other`, which is never a reason to stop YouTube and never retried inside the job.
 */
export function classifyFailure(stderr: string): FailureKind {
  const text = stderr.replace(/[’‘]/g, "'");
  if (/confirm you'?re not a bot|not a bot|captcha|unusual traffic|HTTP Error 429|Too Many Requests/i.test(text)) return "challenge";
  if (/age[- ]restricted|confirm your age|inappropriate for some users/i.test(text)) return "not_found";
  if (
    /video unavailable|private video|this video is private|has been removed|members-only|members only|join this channel|no longer available|not available in your country|blocked it in your country|copyright|terminated|does not exist|incomplete youtube id|unsupported url|premieres in|sign in if you've been granted access/i.test(
      text,
    )
  )
    return "not_found";
  // A bare demand to sign in that is none of the above is YouTube asking the client for an account: a check.
  if (/sign in/i.test(text)) return "challenge";
  return "other";
}

/** What a non-zero exit leaves in the log: the last six lines, redacted, at most this many characters. */
export const TAIL_LINES = 6;
export const TAIL_CAP = 600;
/** And the one line the answer carries as `detail.reason`. */
export const REASON_CAP = 300;

/**
 * yt-dlp's words with every address taken out: a URL (a googlevideo one carries a signature and the viewer's address)
 * becomes `<url>`, and an absolute path (the working folder, a home folder) becomes `<path>`. URLs go first, so a path
 * inside one is not found twice. Nothing this returns can hold an upload URL: the URL is never given to yt-dlp, and if it
 * were printed anyway it is a URL.
 */
export function redact(text: string): string {
  return text
    .replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, "<url>")
    .replace(/(^|[\s'"(=:,;\[])\/[^\s'")\]]*/g, "$1<path>");
}

/** The last `TAIL_LINES` non-empty lines of stderr, redacted, and the end of that cut to `TAIL_CAP` characters. */
export function stderrTail(stderr: string): string {
  const lines = stderr
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-TAIL_LINES);
  const text = redact(lines.join("\n"));
  return text.length > TAIL_CAP ? text.slice(-TAIL_CAP) : text;
}

/** The last `ERROR:` line, redacted and cut to `REASON_CAP`; null where yt-dlp printed none. */
export function lastErrorLine(stderr: string): string | null {
  const line = stderr
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith("ERROR:"))
    .pop();
  if (!line) return null;
  const text = redact(line);
  return text.length > REASON_CAP ? `${text.slice(0, REASON_CAP - 1)}…` : text;
}
