/**
 * The variable every start of `claude` carries (26 December 2026): a mention in a prompt stays text. Prompts hold words from web pages and clients,
 * and they are never to say what is read on this computer. A variable of the process, put on after whatever the daemon inherited, so no request
 * changes it. It also drops what the CLI tells the model beside the prompt (plan mode's instructions, a tool server's own, the names of tools not
 * yet loaded), so what a start needs of that is said in our own fixed words at its flags.
 *
 * `test/claude-starts.test.ts` goes red where `claude` is started without it.
 */
export const MENTIONS_STAY_TEXT: Readonly<Record<string, string>> = { CLAUDE_CODE_DISABLE_ATTACHMENTS: "1" };
