/**
 * Card V4: whether a node is the mini, asked in one place. A daemon with no node name is the mini (every config from before nodes was its own), and
 * work whose identity or job no hold governs is the mini's alone: no other node is told of a run or a count made without one.
 */
export const isMini = (node: string | null | undefined): boolean => !node || node === "mini";

/**
 * Card NU2: whether the work no hold governs is this machine's: the mini's, and that of a computer whose settings say `only_computer: true`, since then there is no other machine
 * it could be done twice on. Everything that asks "does the unshared work run here" asks this; `isMini` stays for what is the mini's by name (its folders, its old documents).
 */
export const doesUnshared = (at: { node: string | null | undefined; only_computer?: boolean | undefined }): boolean => at.only_computer === true || isMini(at.node);
