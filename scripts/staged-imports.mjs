/**
 * Does everything the staged files import actually exist in the commit?
 *
 * **The hook runs `check:fast` on the working tree, not on the commit.** On
 * 16 September 2026 a commit added `src/reading/prefix.ts`, which imports
 * `READING_PREFIX_FILE` from `src/paths.ts`, and left `src/paths.ts` unstaged.
 * The worktree had both, so the check was green — **about a tree that was never
 * committed** — and HEAD did not typecheck until somebody noticed.
 *
 * *The tree committed must be the tree tested*, and no amount of re-running
 * catches a failure on the staging side.
 *
 * ## Why this, rather than running the suite against the index
 *
 * The general answer is `git archive` the index into a temp tree and run the
 * whole check there. It is **also forty more seconds on every commit for three
 * sessions**, to catch a fault seen once — and a hook that costs a minute is a
 * hook somebody starts passing `--no-verify` to, which is worse than the fault.
 *
 * So this is narrow on purpose: **it checks the one thing that went wrong.** A
 * staged file whose relative import resolves to a path that is neither staged
 * nor already committed. It will not catch every way a commit can be
 * incomplete; it catches the way one actually was.
 */
import { execFileSync } from "node:child_process";
import { dirname, join, relative, resolve } from "node:path";

const git = (...args) => execFileSync("git", args, { encoding: "utf8" });

/** Paths in the index: what this commit would contain. */
const inCommit = new Set(
  git("ls-files", "--cached").split("\n").filter(Boolean),
);

/** Only what this commit changes — an old file's imports are already settled. */
const staged = git("diff", "--cached", "--name-only", "--diff-filter=ACMR")
  .split("\n")
  .filter((path) => /\.(ts|mjs|js)$/.test(path));

/**
 * Every relative module specifier in a source file, in all the spellings that
 * load one.
 *
 * The first version matched only `from` followed by a quoted relative path,
 * and on 29 September 2026 a commit walked past it: `loadEngines()` in
 * `src/engines/index.ts` registers recipes with a dynamic import of
 * `./google-images.ts`, the line was committed, the file it named was not, and
 * HEAD failed `tsc` while this check said nothing. Dynamic imports are how this codebase loads its engines, so the
 * narrow check had a blind spot exactly where engines are added.
 *
 * So: `from` and a quoted path (imports and re-exports), a bare `import` of a
 * quoted path for side effects, and a dynamic `import()` of one, in single or
 * double quotes. Only string literals; a template literal names nothing this
 * can check, and is left alone.
 *
 * Comments are not stripped. A comment quoting a relative import that does not
 * resolve is refused too, which is loud and cured by rewording; stripping them
 * with a regex would also eat `"**\/*.ts"` globs and hide real imports, which
 * would be quiet.
 */
function relativeSpecifiers(source) {
  const patterns = [
    /\bfrom\s*(["'])(\.{1,2}\/[^"'\n]+)\1/g,
    /\bimport\s*(["'])(\.{1,2}\/[^"'\n]+)\1/g,
    /\bimport\s*\(\s*(["'])(\.{1,2}\/[^"'\n]+)\1\s*\)/g,
  ];
  const found = new Set();
  for (const pattern of patterns) {
    for (const match of source.matchAll(pattern)) found.add(match[2]);
  }
  return [...found];
}

const problems = [];
for (const path of staged) {
  // The staged content, not the worktree's — that distinction is the whole point.
  let source;
  try {
    source = git("show", `:${path}`);
  } catch {
    continue;
  }

  for (const specifier of relativeSpecifiers(source)) {
    const target = relative(process.cwd(), resolve(join(dirname(path), specifier)));
    if (inCommit.has(target)) continue;
    // A directory import, or an extensionless one — resolved the same way Node
    // would, rather than declared missing on a spelling this check invented.
    const alternatives = [`${target}.ts`, `${target}.js`, join(target, "index.ts")];
    if (alternatives.some((candidate) => inCommit.has(candidate))) continue;
    problems.push(`${path} imports ${specifier}, which this commit does not contain`);
  }
}

if (problems.length > 0) {
  console.error("refusing: the commit would not build on its own\n");
  for (const problem of problems) console.error(`  ${problem}`);
  console.error(
    "\nThe working tree has it and the commit does not — which is exactly what the" +
      "\nsuite cannot see, because it runs on the worktree. Stage the rest:" +
      "\n\n  git add <the missing paths>\n",
  );
  process.exit(1);
}
