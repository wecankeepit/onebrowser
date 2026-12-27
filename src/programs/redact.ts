/**
 * Words a program prints, with every address of the mini's and every person's taken out before they are written
 * anywhere: a URL is `<url>`, an absolute path `<path>`, an e-mail address `<e-mail>`. Text is cut, never kept whole.
 */
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

export function redact(text: string): string {
  return text
    .replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, "<url>")
    .replace(EMAIL, "<e-mail>")
    .replace(/(^|[\s'"(=:,;\[])\/[^\s'")\]]*/g, "$1<path>");
}

/** Redacted, whitespace folded, and cut to `max` characters. */
export function brief(text: string, max = 200): string {
  const folded = redact(text).replace(/\s+/g, " ").trim();
  return folded.length > max ? `${folded.slice(0, max - 1)}…` : folded;
}

/** The last `lines` non-empty lines of a program's stderr, redacted and cut: all that is said of a crash. */
export function stderrTail(stderr: string, lines = 6, max = 600): string {
  const text = redact(
    stderr
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(-lines)
      .join("\n"),
  );
  return text.length > max ? text.slice(-max) : text;
}
