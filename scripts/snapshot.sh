#!/usr/bin/env bash
#
# Export a commit to a directory the daemon can run from, 4 October 2026.
#
# The daemon used to run the working tree, so whatever was in it at a restart
# was what ran: on 4 October a restart loaded another session's uncommitted
# edits and applied their migration to the live store. A snapshot is a commit
# and nothing else, so a dirty tree cannot be what runs.
#
#   scripts/snapshot.sh [rev]            export rev (default HEAD); print its directory
#   scripts/snapshot.sh --switch [rev]   ...and point run/current at it, atomically
#   scripts/snapshot.sh --prune          keep the newest three and current; remove the rest of the snapshots (directories with a BUILD file) and
#                                        the leftovers of killed exports (.<sha>.tmp.<pid>, over a day old); name anything else, never remove it
#
# What a commit does not carry, and how each is supplied:
#   - node_modules: a symlink to the repository's. No build step: node runs the
#     TypeScript as it is, and the UI is plain files under src/ui.
#   - tools/{focus,screens,awareness,pasteboard}: built by install.sh and git-ignored;
#     symlinked when the repository has them, said when it does not.
#   - .env: deliberately not here. The agent sets ONEBROWSER_REPO, and the
#     daemon reads <repo>/.env exactly as before (src/secrets/index.ts).
#   - .git: not here either; BUILD records the commit (src/build.ts).
set -euo pipefail

TREE="${ONEBROWSER_TREE:-$(cd "$(dirname "$0")/.." && pwd)}"
# Card N3: macOS's tools are BSD's; anything else is taken as GNU's (stat -c, mv -T) and XDG's data directory. ONEBROWSER_OS is for tests.
OS="${ONEBROWSER_OS:-$(uname)}"
if [ "$OS" = "Darwin" ]; then
  DEFAULT_DATA="${HOME}/Library/Application Support/onebrowser"
  STAT_MTIME=(stat -f '%m %N')
  MV_LINK=(mv -h)
else
  case "${XDG_DATA_HOME:-}" in /*) DEFAULT_DATA="${XDG_DATA_HOME}/onebrowser" ;; *) DEFAULT_DATA="${HOME}/.local/share/onebrowser" ;; esac
  STAT_MTIME=(stat -c '%Y %n')
  MV_LINK=(mv -T)
fi
# The data directory's run/, which ONEBROWSER_DATA_DIR moves (30 October 2026), as src/paths.ts does.
RUN="${ONEBROWSER_RUN_DIR:-${ONEBROWSER_DATA_DIR:-$DEFAULT_DATA}/run}"
# Card L0a, test mode. A test names itself by ONEBROWSER_KICKSTART (safe-restart's stand-in for the real kickstart) or by ONEBROWSER_UNDER_TEST
# (test/script-env.ts sets it on every script it runs). In test mode this script works only on paths inside the temporary folder (TMPDIR, else /tmp)
# and refuses anything else, so a test whose environment let a real data directory or agent file through can switch, prune or restart nothing real.
# Why: on 21 December 2026 one check:fast on the Linux node switched that node's LIVE run/current to a fixture snapshot.
test_mode() { [ -n "${ONEBROWSER_KICKSTART:-}" ] || [ -n "${ONEBROWSER_UNDER_TEST:-}" ]; }
# Whether PATH (which need not exist yet) is inside the test's temporary folder: the physical path of its nearest existing ancestor.
inside_test_root() {
  local root p real
  root="$(cd "${TMPDIR:-/tmp}" 2>/dev/null && pwd -P)" || return 1
  p="$1"
  while [ ! -e "$p" ] && [ "$p" != "/" ] && [ "$p" != "." ]; do p="$(dirname "$p")"; done
  real="$(cd "$p" 2>/dev/null && pwd -P)" || real="$(cd "$(dirname "$p")" 2>/dev/null && pwd -P)/$(basename "$p")"
  case "$real/" in "$root"/*) return 0 ;; *) return 1 ;; esac
}
if test_mode && ! inside_test_root "$RUN"; then
  printf 'snapshot: test mode (ONEBROWSER_KICKSTART or ONEBROWSER_UNDER_TEST is set) and the run directory %s is not inside the temporary folder; refusing to touch it.\n' "$RUN" >&2
  exit 70
fi
KEEP=3
HELPERS="focus screens awareness pasteboard"
# Card N3: the helpers are Swift binaries for a Mac's windows and seats; a Linux node has none to link and nothing to say about them.
[ "$OS" = "Darwin" ] || HELPERS=""

say() { printf 'snapshot: %s\n' "$1" >&2; }

prune() {
  [ -d "$RUN" ] || return 0
  local current="" kept=0 dir name
  if [ -L "$RUN/current" ]; then current="$(cd "$RUN/current" && pwd -P)"; fi
  # Card SR2: only a snapshot (a directory with a BUILD file) is counted or removed. Anything else in run/ is named and left alone.
  # Newest first by modification time; current is kept whatever its age.
  while IFS= read -r dir; do
    [ -n "$dir" ] || continue
    name="$(basename "$dir")"
    case "$name" in .*) continue ;; esac
    if [ ! -f "$dir/BUILD" ]; then
      say "left alone, not a snapshot (no BUILD): $name"
      continue
    fi
    if [ "$(cd "$dir" && pwd -P)" = "$current" ]; then continue; fi
    kept=$((kept + 1))
    if [ "$kept" -gt "$KEEP" ]; then
      rm -rf "$dir"
      say "pruned $name"
    fi
  done < <(find "$RUN" -mindepth 1 -maxdepth 1 -type d ! -name '.*' -exec "${STAT_MTIME[@]}" {} + | sort -rn | cut -d' ' -f2-)
  # Card SR2: what a killed export leaves, `.<12 hex>.tmp.<pid>`, once it is more than a day old (an export takes seconds). Exactly that name and nothing else;
  # any other dot-entry in run/ is named.
  while IFS= read -r dir; do
    [ -n "$dir" ] || continue
    name="$(basename "$dir")"
    if [[ "$name" =~ ^\.[0-9a-f]{12}\.tmp\.[0-9]+$ ]]; then
      if [ -n "$(find "$dir" -maxdepth 0 -mmin +1440 2>/dev/null)" ]; then
        rm -rf "$dir"
        say "pruned the leftover of a killed export: $name"
      fi
    else
      say "left alone, not a snapshot: $name"
    fi
  done < <(find "$RUN" -mindepth 1 -maxdepth 1 -type d -name '.*')
}

if [ "${1:-}" = "--prune" ]; then
  prune
  exit 0
fi

SWITCH=0
if [ "${1:-}" = "--switch" ]; then
  SWITCH=1
  shift
fi
REV="${1:-HEAD}"

SHA="$(git -C "$TREE" rev-parse --verify --quiet "${REV}^{commit}")" || { say "no such commit: $REV"; exit 1; }
SHORT="${SHA:0:12}"
DEST="$RUN/$SHORT"

mkdir -p "$RUN"
chmod 700 "$RUN"

if [ -d "$DEST" ] && [ "$(cat "$DEST/BUILD" 2>/dev/null)" = "$SHA" ]; then
  say "reusing $SHORT"
  touch "$DEST"
else
  # Built beside it and renamed, so a half-written directory is never one the
  # daemon could be pointed at.
  TMP="$RUN/.$SHORT.tmp.$$"
  rm -rf "$TMP"
  mkdir "$TMP"
  git -C "$TREE" archive "$SHA" | tar -x -C "$TMP"
  printf '%s\n' "$SHA" > "$TMP/BUILD"
  ln -s "$TREE/node_modules" "$TMP/node_modules"
  for helper in $HELPERS; do
    if [ -x "$TREE/tools/$helper/$helper" ]; then
      mkdir -p "$TMP/tools/$helper"
      ln -s "$TREE/tools/$helper/$helper" "$TMP/tools/$helper/$helper"
    else
      say "tools/$helper is not built in the repository; the snapshot runs without it"
    fi
  done
  rm -rf "$DEST"
  mv "$TMP" "$DEST"
  say "exported $SHORT"
fi

if [ "$SWITCH" -eq 1 ]; then
  # `mv -h` renames the link itself. Without -h, BSD mv follows a link to a
  # directory and would move the new link *into* the old snapshot. GNU's
  # `mv -T` (card N3) is the same thing: the destination is never a directory to move into.
  ln -s "$SHORT" "$RUN/.current.tmp.$$"
  "${MV_LINK[@]}" "$RUN/.current.tmp.$$" "$RUN/current"
  say "current is $SHORT"
fi

printf '%s\n' "$DEST"
