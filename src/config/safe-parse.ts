/**
 * Card YM1 (25 December 2026): parsers that never say what was in the file. The `yaml` library's error text carries a frame of the file (the lines around the error), an unresolved alias names
 * the alias, and its warnings carry a frame too; V8's JSON error quotes the characters around the error. The config file and the credential files hold private lines, so what is said of a
 * failure is a code and a place, and nothing else.
 */
import { parse as parseYaml, YAMLParseError } from "yaml";

/** What goes out for a YAML failure: the library's own code (a fixed word) and the line and column, or the error's name where it is not one of the library's. */
export function yamlProblem(error: unknown): string {
  if (error instanceof YAMLParseError) {
    const code = /^[A-Z_]{1,40}$/.test(String(error.code)) ? String(error.code) : "ERROR";
    const at = error.linePos?.[0];
    return at && Number.isInteger(at.line) && Number.isInteger(at.col) ? `not valid YAML (${code} at line ${at.line}, column ${at.col})` : `not valid YAML (${code})`;
  }
  // An unresolved alias is a ReferenceError whose text names the alias: only the kind of error goes out.
  const name = error instanceof Error && /^[A-Za-z]{1,40}$/.test(error.name) ? error.name : "error";
  return `not valid YAML (${name})`;
}

/** An error for a text that did not parse, in `yamlProblem`'s words. */
export class YamlParseFailure extends Error {
  constructor(error: unknown) {
    super(yamlProblem(error));
    this.name = "YamlParseFailure";
  }
}

/** `parse` with its warnings off (`logLevel: "error"`: a warning is a frame of the file handed to process.emitWarning; "silent" would swallow the errors too) and its failures in `yamlProblem`'s words. */
export function parseYamlSafely(text: string): unknown {
  try {
    return parseYaml(text, { logLevel: "error" });
  } catch (error) {
    throw new YamlParseFailure(error);
  }
}

/** `JSON.parse` of a file that holds a credential: a failure says which file it was, never the characters V8 quotes around the error. */
export function parseJsonSafely(text: string, what: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`${what} is not valid JSON`);
  }
}
