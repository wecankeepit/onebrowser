#!/usr/bin/env bash
set -euo pipefail

DIRTY_OK=0
FORCE=0
HUNG=0
NEW_TOKEN=0
COMPARE=0
WAIT=300
NEW_CONFIG=""
KEEP_CONFIG=""
while [ "$#" -gt 0 ]; do
  case "$1" in
    --dirty) DIRTY_OK=1 ;;
    --force) FORCE=1 ;;
    --hung) HUNG=1 ;;
    --new-token) NEW_TOKEN=1 ;;
    --compare-packages) COMPARE=1 ;;
    --config | --keep)
      if [ -z "${2:-}" ]; then
        echo "$1 needs a path; NOT restarting, nothing was changed."
        exit 5
      fi
      if [ "$1" = "--config" ]; then NEW_CONFIG="$2"; else KEEP_CONFIG="$2"; fi
      shift
      ;;
    *) WAIT="$1" ;;
  esac
  shift
done

# Card N3: the same gate and the same committed-snapshot rule on Linux, where the supervisor is a systemd user unit, not a LaunchAgent.
# ONEBROWSER_OS is for tests; anything but Darwin is taken as Linux.
OS="${ONEBROWSER_OS:-$(uname)}"

PORT="${ONEBROWSER_PORT:-7700}"
TOKEN_FILE="${HOME}/.config/onebrowser/token"
TOKEN="$(cat "$TOKEN_FILE")"
LIVE_CONFIG="${HOME}/.config/onebrowser/profiles.yaml"
# The settings the daemon is about to start with: the live file, or the one that is to take its place.
CONFIG="${NEW_CONFIG:-$LIVE_CONFIG}"
# Card OS1: the label is the config's `launchd_label:` line, else local.onebrowser (as src/paths.ts launchdLabel reads it).
# The two lines stand alone (test/launchd-label-os1.test.ts runs them by themselves): no variable of another line, --config's file only where one is given.
LABEL="$(sed -n "s/^launchd_label:[[:blank:]]*[\"']\{0,1\}\([A-Za-z0-9._-]\{1,\}\)[\"']\{0,1\}[[:blank:]]*\(#.*\)\{0,1\}$/\1/p" "${NEW_CONFIG:-${HOME}/.config/onebrowser/profiles.yaml}" 2>/dev/null | head -n 1 || true)"
LABEL="${LABEL:-local.onebrowser}"
TREE="${ONEBROWSER_TREE:-$(cd "$(dirname "$0")/.." && pwd)}"
SCRIPTS="$(cd "$(dirname "$0")" && pwd)"
AGENT_PLIST="${ONEBROWSER_AGENT_PLIST:-${HOME}/Library/LaunchAgents/${LABEL}.plist}"
UNIT_NAME="onebrowser.service"
AGENT_UNIT="${ONEBROWSER_AGENT_UNIT:-${XDG_CONFIG_HOME:-${HOME}/.config}/systemd/user/${UNIT_NAME}}"
DEADLINE=$(( $(date +%s) + WAIT ))
# Card SR2: the data directory as scripts/snapshot.sh and src/paths.ts default it, for the restart mark when the variable is not set.
if [ "$OS" = "Darwin" ]; then
  DEFAULT_DATA="${HOME}/Library/Application Support/onebrowser"
  MV_LINK=(mv -h)
else
  case "${XDG_DATA_HOME:-}" in /*) DEFAULT_DATA="${XDG_DATA_HOME}/onebrowser" ;; *) DEFAULT_DATA="${HOME}/.local/share/onebrowser" ;; esac
  MV_LINK=(mv -T)
fi
CURL_MAX="${ONEBROWSER_CURL_MAX_TIME:-60}"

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
if test_mode; then
  for agent_file in "$AGENT_PLIST" "$AGENT_UNIT"; do
    if ! inside_test_root "$agent_file"; then
      echo "safe-restart: test mode (ONEBROWSER_KICKSTART or ONEBROWSER_UNDER_TEST is set) and the agent file $agent_file is not inside the temporary folder; refusing to read it or restart anything." >&2
      exit 70
    fi
  done
  # The files this script renames or writes: only those of a test's own home.
  if [ -n "$NEW_CONFIG" ]; then
    for written in "$LIVE_CONFIG" "$NEW_CONFIG" "${KEEP_CONFIG:-$LIVE_CONFIG}"; do
      if ! inside_test_root "$written"; then
        echo "safe-restart: test mode and $written is not inside the temporary folder; refusing." >&2
        exit 70
      fi
    done
  fi
  if [ -n "${ONEBROWSER_RUN_DIR:-}${ONEBROWSER_DATA_DIR:-}" ] && ! inside_test_root "${ONEBROWSER_RUN_DIR:-${ONEBROWSER_DATA_DIR}}"; then
    echo "safe-restart: test mode and the run or data directory is not inside the temporary folder; refusing." >&2
    exit 70
  fi
fi

# Does the agent run a snapshot (run/current) or, as before 4 October 2026, the
# repository itself? Only the message about a dirty tree depends on it. Every
# argument is looked at: behind the mount guard (30 October 2026) the script is
# ProgramArguments.0 and the volume .1, so the snapshot is no longer .1.
runs_snapshot() {
  if [ "$OS" != "Darwin" ]; then
    grep -q "/run/current/" "$AGENT_UNIT" 2>/dev/null
    return
  fi
  plutil -extract ProgramArguments xml1 -o - "$AGENT_PLIST" 2>/dev/null | grep -q "/run/current/"
}

# Where the snapshots go: the agent's own data directory, when its plist moves it
# (ONEBROWSER_DATA_DIR, 30 October 2026), so a restart from a shell that lacks the
# variable still exports into the run/ the agent runs from. scripts/snapshot.sh
# takes it from there; ONEBROWSER_RUN_DIR, set, still wins.
if [ -z "${ONEBROWSER_DATA_DIR:-}" ]; then
  if [ "$OS" != "Darwin" ]; then
    # The unit says it as Environment="ONEBROWSER_DATA_DIR=<dir>" (src/systemd/unit.ts).
    agent_data="$(sed -n 's/^Environment="ONEBROWSER_DATA_DIR=\(.*\)"$/\1/p' "$AGENT_UNIT" 2>/dev/null | head -1 || true)"
  else
    agent_data="$(plutil -extract EnvironmentVariables.ONEBROWSER_DATA_DIR raw -o - "$AGENT_PLIST" 2>/dev/null || true)"
  fi
  if [ -n "$agent_data" ]; then export ONEBROWSER_DATA_DIR="$agent_data"; fi
fi
# The run/ the snapshots go to and the agent runs from, as scripts/snapshot.sh finds it (card SR2: to read run/current before it is moved).
RUN="${ONEBROWSER_RUN_DIR:-${ONEBROWSER_DATA_DIR:-$DEFAULT_DATA}/run}"

# The seat runner's host-only pasteboard helper (card r1, plan d34cfbb): built when missing or older than its source,
# before the snapshot links it. A failed or impossible build is said and is not a reason not to restart: without the
# helper the runner types, up to its limit, and refuses above.
build_helper() {
  # Card N3: the pasteboard helper is Swift, a Mac seat's; a program-only Linux node has no seat to type for.
  [ "$OS" = "Darwin" ] || return 0
  local tool="$1"
  local dir="$TREE/tools/$tool"
  [ -f "$dir/$tool.swift" ] || return 0
  if [ -x "$dir/$tool" ] && [ ! "$dir/$tool.swift" -nt "$dir/$tool" ]; then return 0; fi
  if ! command -v swiftc >/dev/null 2>&1; then
    echo "WARNING: no swiftc; tools/$tool not built"
    return 0
  fi
  ( cd "$dir" && swiftc -O -o "$tool" "$tool.swift" ) && echo "built tools/$tool/$tool" || echo "WARNING: could not build tools/$tool"
}

# Card SR2: the supervisor has to answer before anything is switched. On Linux `systemctl --user` needs the user's session bus (XDG_RUNTIME_DIR and
# DBUS_SESSION_BUS_ADDRESS in this shell); without it the restart fails after run/current was already moved. `is-active` answers for a stopped unit too.
# ONEBROWSER_SUPERVISOR_CHECK is for tests; with ONEBROWSER_KICKSTART set (a test's stand-in) there is no real supervisor to ask.
supervisor_answers() {
  if [ -n "${ONEBROWSER_SUPERVISOR_CHECK:-}" ]; then ( eval "$ONEBROWSER_SUPERVISOR_CHECK" ) >/dev/null 2>&1; return; fi
  if [ -n "${ONEBROWSER_KICKSTART:-}" ]; then return 0; fi
  if [ "$OS" != "Darwin" ]; then
    # `is-active` exits 0 for an active unit and 3 for one that is stopped or failed (still answered: a restart starts it); no bus is exit 1 with no state word.
    local state rc=0
    state="$(systemctl --user is-active "$UNIT_NAME" 2>/dev/null)" || rc=$?
    [ "$rc" -eq 0 ] || case "$state" in active|inactive|failed|activating|deactivating|reloading) return 0 ;; *) return 1 ;; esac
  else
    launchctl print "gui/$(id -u)/${LABEL}" >/dev/null 2>&1
  fi
}

# run/current back to where it pointed before the switch (card SR2); 1 where it had no earlier target.
current_back() {
  [ -n "$previous" ] && [ -d "$run_dir/$previous" ] || return 1
  ln -s "$previous" "$run_dir/.current.back.$$"
  "${MV_LINK[@]}" "$run_dir/.current.back.$$" "$run_dir/current"
}

kickstart() {
  # Card R1g: the daemon's holds are released as a restart's (held 30 s for it to come back to) when this file is there at its stop; see src/holds/restart-mark.ts.
  # Card SR2: the data directory is the shell's or the unit's or plist's, else the platform's default (what snapshot.sh and the daemon use), so a Linux unit
  # that does not name it still gets the mark. Only where that directory exists (never made here); in test mode only inside the temporary folder.
  local data="${ONEBROWSER_DATA_DIR:-$DEFAULT_DATA}"
  if [ -d "$data" ] && { ! test_mode || inside_test_root "$data"; }; then date +%s > "$data/restarting" 2>/dev/null || true; MARK="$data/restarting"; fi
  if [ -n "${ONEBROWSER_KICKSTART:-}" ]; then
    # Tests only: what to run instead of restarting the real daemon.
    ( eval "$ONEBROWSER_KICKSTART" )
  elif [ "$OS" != "Darwin" ]; then
    systemctl --user restart "$UNIT_NAME"
  else
    launchctl kickstart -k "gui/$(id -u)/${LABEL}"
  fi
}
MARK=""

# --config: a copy of `$1` in the file `$2`'s place in one step, readable by the owner alone, so a reboot leaves a whole file or none. Nothing kept is ever
# removed. The name it is written under is not one a prepared file would have (`profiles.yaml.next`). The copy keeps `$1`'s time, so a file put back is no
# newer than it was.
place_file() {
  ( umask 077 && cp "$1" "$2.placing" ) && touch -r "$1" "$2.placing" && chmod 600 "$2.placing" && mv -f "$2.placing" "$2"
}
place_config() { place_file "$1" "$LIVE_CONFIG"; }
# The live file kept, then the new one put. Not placed: the live file is untouched.
swap_config() {
  place_file "$LIVE_CONFIG" "$kept_config" && place_config "$NEW_CONFIG"
}

# The restart-safety answer, into `answer`, or a stop (card SR2). Only a connection refused (curl 7), or one not made in time (28 with no connection),
# is a daemon that is not running, which is what this script is also for. A daemon that took the connection and then says nothing may be busy, or its
# machine swapping: only --hung says it hangs. Every other answer than the daemon's own safe-or-busy one (a refused token, another status, a body that
# is not that JSON, a cut connection) stops too. --force restarts over any of them. No part of an answer is printed for a stop.
SAFETY_SHAPE_JS='
let text = "";
process.stdin.on("data", (chunk) => (text += chunk));
process.stdin.on("end", () => {
  let value;
  try {
    value = JSON.parse(text);
  } catch {
    process.exit(1);
  }
  process.exit(typeof value?.safe === "boolean" && Array.isArray(value.busy) ? 0 : 1);
});
'
ask_safety() {
  local rc=0 reply said code connected_in why
  reply="$(curl -fsS --connect-timeout 5 --max-time "$CURL_MAX" -w '\n%{http_code} %{time_connect}' -H "Authorization: Bearer ${TOKEN}" "http://127.0.0.1:${PORT}/api/restart-safety?waiting=1" 2>/dev/null)" || rc=$?
  said="${reply##*$'\n'}"
  answer="${reply%$'\n'*}"
  code="${said%% *}"
  connected_in="${said#* }"
  if [ "$rc" -eq 7 ] || { [ "$rc" -eq 28 ] && [ -z "${connected_in//[0.,]/}" ]; }; then
    answer='{"safe":true,"busy":["the daemon is not answering"]}'
    return 0
  fi
  if [ "$rc" -eq 0 ] && printf '%s' "$answer" | node -e "$SAFETY_SHAPE_JS"; then return 0; fi
  if [ "$rc" -eq 28 ] && [ "$HUNG" -eq 1 ]; then
    echo "the daemon took the connection and said nothing for ${CURL_MAX}s; restarting it as hung (--hung)"
    answer='{"safe":true,"busy":["the daemon is hung (--hung)"]}'
    return 0
  fi
  if [ "$FORCE" -eq 1 ]; then
    echo "restart-safety could not be read (curl exit ${rc}); restarting anyway (--force)"
    answer='{"safe":true,"busy":["restart-safety could not be read (--force)"]}'
    return 0
  fi
  if [ "$rc" -eq 28 ]; then
    echo "restart-safety could not be read: the daemon took the connection and said nothing for ${CURL_MAX}s (busy, or the machine is swapping); NOT restarting, nothing was changed."
    echo "If it is known to hang, run again with --hung (--force restarts over any answer)."
    exit 8
  fi
  if [ "$code" = "401" ]; then
    why="HTTP 401, the daemon refused the token: ~/.config/onebrowser/token is not what it was started with"
  elif [ "$rc" -eq 22 ]; then
    why="HTTP ${code}"
  elif [ "$rc" -eq 0 ]; then
    why="the answer is not the expected JSON"
  else
    why="curl exit ${rc}"
  fi
  echo "restart-safety could not be read (${why}); NOT restarting, nothing was changed."
  echo "Look at the daemon; if a restart is wanted anyway, run again with --force."
  exit 8
}

# The running process's build (7 characters) and uptime, from /api/health; empty when it does not answer.
health_field() {
  curl -fsS --max-time 5 "http://127.0.0.1:${PORT}/api/health" 2>/dev/null | sed -n "$1" || true
}
health_build() { health_field 's/.*"build":"\([0-9a-f]*\)".*/\1/p'; }
health_uptime() { health_field 's/.*"uptime_s":\([0-9]*\).*/\1/p'; }

# Card SR2: the snapshot links the repository's node_modules, so a commit whose dependencies differ from the running build's would start on the
# old ones, crash at import and show only as exit 4 after 90 s. Stop before anything changes; installing is not this script's work.
# Where the installed modules are already HEAD's (the copy pnpm keeps of the lockfile it installed from is HEAD's, byte for byte, as src/dependencies.ts compares it), the
# difference from the running build is no reason to stop: that is how a change of packages gets through (scripts/go-live.mjs installs them first).
installed_is_head() { [ "$COMPARE" -eq 1 ] || git -C "$TREE" show HEAD:pnpm-lock.yaml 2>/dev/null | cmp -s - "$TREE/node_modules/.pnpm/lock.yaml"; }
# What decides which modules are installed is the lockfile and package.json outside its `scripts`, `description` and `version` (a test command, a sentence and a release's number
# are no dependencies): the lockfile is compared as it is,
# package.json as JSON without those three, both commits read by `git show` and parsed by node (which this script needs anyway). One that cannot be read as JSON stops, as a difference does.
DEPS_PACKAGE_JS='
const { execFileSync } = require("node:child_process");
const [tree, base] = process.argv.slice(1);
const read = (rev) => {
  const doc = JSON.parse(execFileSync("git", ["-C", tree, "show", rev + ":package.json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
  for (const word of ["scripts", "description", "version"]) delete doc[word];
  return doc;
};
const canon = (v) => JSON.stringify(v, (k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map((key) => [key, x[key]])) : x));
try {
  process.exit(canon(read(base)) === canon(read("HEAD")) ? 0 : 1);
} catch {
  process.exit(2);
}
'
deps_check() {
  local running sha status
  running="$(health_build)"
  if [ -z "$running" ] && [ -f "$RUN/current/BUILD" ]; then running="$(cat "$RUN/current/BUILD")"; fi
  if [ -z "$running" ]; then return 0; fi
  if ! sha="$(git -C "$TREE" rev-parse --verify --quiet "${running}^{commit}")"; then
    echo "WARNING: the running build ${running} is not in this tree; dependency files not compared"
    return 0
  fi
  if ! git -C "$TREE" diff --quiet "$sha" HEAD -- pnpm-lock.yaml; then
    if installed_is_head; then
      echo "the dependency files differ from the running build ${running}; the installed packages are HEAD's"
      return 0
    fi
    echo "STOP: dependency files differ between the running build ${running} and HEAD (pnpm-lock.yaml); NOT restarting, nothing was changed."
    echo "The snapshot runs on the repository's node_modules, which the script does not install; install them, then restart."
    exit 6
  fi
  if ! git -C "$TREE" diff --quiet "$sha" HEAD -- package.json; then
    status=0
    node -e "$DEPS_PACKAGE_JS" "$TREE" "$sha" || status=$?
    if [ "$status" -eq 2 ]; then
      echo "STOP: package.json could not be read as JSON in the running build ${running} or in HEAD; NOT restarting, nothing was changed."
      exit 6
    elif [ "$status" -ne 0 ]; then
      echo "STOP: dependency files differ between the running build ${running} and HEAD (package.json outside its scripts); NOT restarting, nothing was changed."
      echo "The snapshot runs on the repository's node_modules, which the script does not install; install them, then restart."
      exit 6
    fi
  fi
}

if [ "$COMPARE" -eq 1 ]; then
  deps_check
  exit 0
fi

# Card TM1: the config is read the way the daemon about to start reads it, by that tree's own code, before anything is waited for or stopped. A file it refuses (a
# missing `node:` line, an older backup put back) would stop the running daemon and start none. A tree without the check, or a machine without the file, is not asked.
if [ -n "$NEW_CONFIG" ] && { [ ! -f "$NEW_CONFIG" ] || [ ! -f "$LIVE_CONFIG" ]; }; then
  echo "there is no settings file to put in place, or none to replace; NOT restarting, nothing was changed."
  exit 5
fi
CHECK="$TREE/scripts/check-node-config.mjs"
if [ -f "$CONFIG" ] && [ -f "$CHECK" ]; then
  if ! checked="$(node "$CHECK" --start "$CONFIG" 2>&1)"; then
    echo "the daemon would not start with $([ -n "$NEW_CONFIG" ] && echo "$NEW_CONFIG" || echo "~/.config/onebrowser/profiles.yaml"); NOT restarting, nothing was stopped:"
    printf '%s\n' "$checked"
    exit 5
  fi
fi

# Card SR2: the supervisor answers, and the dependency files agree with the running build, before anything is waited for or changed.
if ! supervisor_answers; then
  if [ "$OS" != "Darwin" ]; then
    echo "the supervisor did not answer (systemctl --user is-active ${UNIT_NAME}: no bus? XDG_RUNTIME_DIR and DBUS_SESSION_BUS_ADDRESS must be set in this shell); NOT restarting, nothing was changed."
  else
    echo "the supervisor did not answer (launchctl print gui/$(id -u)/${LABEL}); NOT restarting, nothing was changed."
  fi
  exit 7
fi
deps_check

# Before the quiet wait, so a compile never sits between "quiet" and the kickstart.
build_helper pasteboard

while :; do
  ask_safety
  if printf '%s' "$answer" | grep -q '"safe":true'; then
    dirty="$(git -C "$TREE" status --porcelain --untracked-files=all)"
    if [ -n "$dirty" ] && [ "$DIRTY_OK" -ne 1 ]; then
      echo "quiet, but the tree has uncommitted files; NOT restarting (the daemon would run them):"
      printf '%s\n' "$dirty"
      exit 3
    fi
    if [ -n "$dirty" ] && runs_snapshot; then
      echo "quiet; restarting with uncommitted files present (--dirty); they are NOT in the snapshot, HEAD is:"
      printf '%s\n' "$dirty"
    elif [ -n "$dirty" ]; then
      echo "quiet; restarting a dirty tree (--dirty); the agent runs the repository, so these run too:"
      printf '%s\n' "$dirty"
    else
      echo "quiet; tree clean; restarting"
    fi

    # HEAD may have moved during the wait: the dependency files are compared again.
    deps_check

    # The commit, as a directory of its own, exported BEFORE the last look at the daemon (card SR2): the export takes seconds, and nothing between
    # "quiet" and the switch may take longer than a moment. Not yet switched; a reused export costs nothing.
    dest="$(ONEBROWSER_TREE="$TREE" "$SCRIPTS/snapshot.sh" HEAD)"
    want="$(cat "$dest/BUILD")"
    ask_safety
    if ! printf '%s' "$answer" | grep -q '"safe":true'; then
      printf '  busy again after the export: %s\n' "$(printf '%s' "$answer" | sed 's/.*"busy"://')"
      if [ "$(date +%s)" -ge "$DEADLINE" ]; then
        echo "still busy after the wait; NOT restarting (nothing was switched):"
        printf '%s\n' "$answer"
        exit 2
      fi
      sleep 5
      continue
    fi

    # What the restart will cut off, said before it does (5 October 2026: two
    # live views nobody was using were dropped, and the report found them only
    # afterwards, in daemon.shutdown_forced). Idle views do not block; they are
    # named. Parsed with node because the entries carry commas and parentheses.
    printf '%s' "$answer" | node -e '
      let text = "";
      process.stdin.on("data", (chunk) => (text += chunk));
      process.stdin.on("end", () => {
        try {
          for (const entry of JSON.parse(text).idle ?? []) console.log(`will drop: ${entry}`);
        } catch {}
      });' 2>/dev/null || true

    # Where current points now.
    run_dir="$(dirname "$dest")"
    previous="$(readlink "$run_dir/current" 2>/dev/null || true)"

    # --new-token: the daemon makes a token when it starts and finds none. So the file is renamed by this script, after the gate, with only the
    # switch before it and the restart after it. The old one is kept under a dated name, and put back if the restart cannot be made.
    old_token=""
    if [ "$NEW_TOKEN" -eq 1 ]; then
      old_token="${TOKEN_FILE}.old-$(date -u +%Y%m%dT%H%M%SZ)"
      if [ -e "$old_token" ]; then
        echo "${old_token##*/} is already there; NOT restarting, nothing was changed."
        exit 9
      fi
    fi

    kept_config=""
    if [ -n "$NEW_CONFIG" ]; then
      # Looked at here, after the wait: a change made to the live file while this waited is in neither the new file nor the running build.
      if [ "$LIVE_CONFIG" -nt "$NEW_CONFIG" ]; then
        echo "the live settings file was written after the one that was to take its place; NOT restarting, nothing was changed. Bring the change into that file and run again."
        exit 9
      fi
      kept_config="${KEEP_CONFIG:-${LIVE_CONFIG}.before-$(date -u +%Y%m%dT%H%M%SZ)}"
      if [ -e "$kept_config" ]; then
        echo "${kept_config##*/} is already there; NOT restarting, nothing was changed."
        exit 9
      fi
    fi

    # From here until the restart is asked for, a closed terminal or a Ctrl-C would leave things half changed: not heard for these seconds.
    trap '' INT TERM HUP

    # current pointed at the commit. Harmless while the agent still runs the repository; what it runs once it does not.
    ONEBROWSER_TREE="$TREE" "$SCRIPTS/snapshot.sh" --switch HEAD >/dev/null
    if [ -n "$old_token" ] && ! mv "$TOKEN_FILE" "$old_token"; then
      current_back || true
      echo "the token file could not be renamed; NOT restarting."
      exit 9
    fi
    # After the switch, never before it: a reboot between the two starts the new build on the old file, the other order the old build on keys it refuses.
    if [ -n "$kept_config" ] && ! swap_config; then
      if [ -n "$old_token" ]; then mv "$old_token" "$TOKEN_FILE"; fi
      current_back || true
      echo "the settings file could not be put in place; NOT restarting."
      exit 9
    fi
    kicked_at="$(date +%s)"
    if ! kickstart; then
      # Card SR2: a restart that did not happen leaves nothing switched. Everything is put back even where saying so fails (a terminal that was closed).
      set +e
      if [ -n "$MARK" ]; then rm -f "$MARK"; fi
      still="; the old daemon is still running"
      if [ -n "$old_token" ]; then
        if [ ! -e "$TOKEN_FILE" ]; then
          mv "$old_token" "$TOKEN_FILE"
          echo "the token file was put back."
        else
          echo "there is already a new token file: the daemon did start. The old one is ~/.config/onebrowser/${old_token##*/}."
          still=""
        fi
      fi
      if [ -n "$kept_config" ]; then
        if place_config "$kept_config"; then
          echo "the settings file was put back."
        else
          echo "THE SETTINGS FILE WAS NOT PUT BACK: the one before is ${kept_config}; copy it to ${LIVE_CONFIG}."
        fi
      fi
      if current_back; then
        echo "the kick failed (the supervisor refused the restart); run/current is back at ${previous}${still}."
      else
        echo "the kick failed (the supervisor refused the restart); run/current had no previous target and still names ${want:0:12}${still}."
      fi
      exit 7
    fi
    trap - INT TERM HUP
    if [ -n "$kept_config" ]; then
      echo "the new settings file is in place; the one before is kept as ${kept_config}."
    fi
    if [ -n "$old_token" ]; then
      echo "the token file was set aside as ~/.config/onebrowser/${old_token##*/}; the daemon makes a new one as it starts."
      echo "the way back: rename that file to token again and restart."
    fi

    # Confirm the new process runs that commit before anything old is removed. The same build as before the kick (a restart of one commit) is told
    # apart by when the process STARTED: now minus its uptime must not be earlier than the kick (2 s of slack for whole seconds). Not by "an uptime smaller
    # than the old one's": a restart within a minute of the last would be refused when the new process is already older than the old was.
    for _ in $(seq 1 "${ONEBROWSER_CONFIRM_TRIES:-45}"); do
      build="$(health_build)"
      uptime_after="$(health_uptime)"
      if [ -n "$build" ] && [ "${want#"$build"}" != "$want" ] && { [ -z "$uptime_after" ] || [ $(( $(date +%s) - uptime_after )) -ge $(( kicked_at - 2 )) ]; }; then
        echo "running ${build}"
        ONEBROWSER_TREE="$TREE" "$SCRIPTS/snapshot.sh" --prune
        exit 0
      fi
      sleep 2
    done
    echo "restarted, but health did not report ${want:0:12} (as a new process) within 90s; snapshots NOT pruned"
    exit 4
  fi
  if [ "$(date +%s)" -ge "$DEADLINE" ]; then
    echo "still busy after the wait; NOT restarting:"
    printf '%s\n' "$answer"
    exit 2
  fi
  printf '  busy: %s\n' "$(printf '%s' "$answer" | sed 's/.*"busy"://')"
  sleep 5
done
