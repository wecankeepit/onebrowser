#!/bin/bash
#
# Install the onebrowser LaunchAgent so the daemon starts at login and comes
# back after a reboot.
#
# It refuses to run while the daemon is up, because launchd would then be
# supervising one copy while another holds the port and the profile
# directories. Stop it first.
set -euo pipefail

# --repo-form installs the agent that runs the working tree, as before
# 4 October 2026: the rollback. By default the agent runs a snapshot of HEAD
# (scripts/snapshot.sh), so uncommitted edits can never be what runs.
REPO_FORM=""
[ "${1:-}" = "--repo-form" ] && REPO_FORM="--repo-form"

# Card OS1: the label is the config's `launchd_label:` line, else local.onebrowser (as src/paths.ts launchdLabel reads it).
LABEL="$(sed -n "s/^launchd_label:[[:blank:]]*[\"']\{0,1\}\([A-Za-z0-9._-]\{1,\}\)[\"']\{0,1\}[[:blank:]]*\(#.*\)\{0,1\}$/\1/p" "$HOME/.config/onebrowser/profiles.yaml" 2>/dev/null | head -n 1 || true)"
LABEL="${LABEL:-local.onebrowser}"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
AGENT_DIR="$HOME/Library/LaunchAgents"
AGENT="$AGENT_DIR/$LABEL.plist"
LOG_DIR="$HOME/Library/Logs/onebrowser"
PORT="7700"

die() { printf 'install: %s\n' "$1" >&2; exit 1; }

# --- refuse to touch anything while the daemon is running ---------------------

if launchctl print "gui/$(id -u)/$LABEL" >/dev/null 2>&1; then
  die "$LABEL is already loaded. Run scripts/uninstall.sh first."
fi

if pgrep -f "$REPO/src/main.ts" >/dev/null 2>&1; then
  die "the daemon is running from this repository. Stop it first."
fi

if pgrep -f "onebrowser/run/.*/src/main.ts" >/dev/null 2>&1; then
  die "the daemon is running from a snapshot. Stop it first."
fi

# --- resolve what the template cannot know ------------------------------------

NODE="$(command -v node || true)"
[ -n "$NODE" ] || die "node is not on PATH. Install Node 24 and try again."
NODE="$(cd "$(dirname "$NODE")" && pwd)/$(basename "$NODE")"

NODE_MAJOR="$("$NODE" --version | sed 's/^v\([0-9]*\).*/\1/')"
[ "$NODE_MAJOR" -ge 24 ] || die "node $($NODE --version) is too old; onebrowser needs 24 or newer."

# lsof can wait for minutes on a slow drive, and then not even end: it is given 5 s, and never waited on after that. With no answer the port is tried.
lsof_says() {
  local asked n=0
  lsof -nP -iTCP:"$PORT" -sTCP:LISTEN </dev/null >/dev/null 2>&1 &
  asked=$!
  while [ "$n" -lt 50 ]; do
    if ! kill -0 "$asked" 2>/dev/null; then
      if wait "$asked"; then return 0; fi
      return 1
    fi
    sleep 0.1
    n=$((n + 1))
  done
  kill -9 "$asked" 2>/dev/null || true
  return 2
}
taken() {
  local said=0
  lsof_says || said=$?
  [ "$said" -ne 0 ] || return 0
  [ "$said" -eq 2 ] || return 1
  printf 'install: %s\n' "this computer didn't say in 5 s who holds port $PORT, so the port is tried." >&2
  ! "$NODE" -e 'require("node:net").createServer().once("error", () => process.exit(1)).listen(Number(process.argv[1]), "127.0.0.1", function () { this.close(); })' "$PORT"
}
if taken; then
  die "something is already listening on port $PORT. Stop the daemon first."
fi

# Card NU1: a new computer's first settings are written here, as on Linux; one that has had a settings file is refused, by reason.
[ -f "$HOME/.config/onebrowser/profiles.yaml" ] || "$NODE" "$REPO/scripts/first-config.mjs" "$HOME/.config/onebrowser/profiles.yaml" ||
  die "no config at ~/.config/onebrowser/profiles.yaml, and it was not written (the reason is above)."

# Card TM1: the config is read the way the daemon reads it and judged by the Linux installer's own rules (src/systemd/guard.ts), before anything is written: a
# second Mac is refused whatever is the mini's alone, and a config that does not say which machine this is. Nothing is printed but the problems.
CHECKED="$("$NODE" "$REPO/scripts/check-node-config.mjs" "$HOME/.config/onebrowser/profiles.yaml" 2>&1)" ||
  die "~/.config/onebrowser/profiles.yaml cannot be installed on this machine, by section:
$CHECKED
Nothing was changed."
case "$CHECKED" in
  mode=full) ;;
  mode=programs) die "the config says role: programs, and this installer starts the whole daemon only. Nothing was changed." ;;
  *) die "check-node-config.mjs said something unexpected: $CHECKED" ;;
esac

# --- render, check, install ---------------------------------------------------

TMP="$(mktemp -t onebrowser-plist)"
trap 'rm -f "$TMP"' EXIT

"$NODE" "$REPO/scripts/render-plist.mjs" "$NODE" $REPO_FORM > "$TMP"
plutil -lint "$TMP" >/dev/null || die "the rendered plist is not valid. This is a bug in the template."

mkdir -p "$LOG_DIR"
mkdir -p "$AGENT_DIR"
cp "$TMP" "$AGENT"

# The macOS helpers, M13. Two tiny Swift binaries: `focus` answers and returns
# the frontmost application, `screens` says where the displays are. Both are
# optional at runtime — the daemon degrades to leaving windows where Chrome put
# them and to a focus guard that cannot tell who is frontmost — so a machine
# without swiftc gets a warning and an install that still works.
if command -v swiftc >/dev/null 2>&1; then
  for tool in focus screens awareness pasteboard; do
    ( cd "$REPO/tools/$tool" && swiftc -O -o "$tool" "$tool.swift" ) \
      && echo "built tools/$tool/$tool" \
      || echo "WARNING: could not build tools/$tool; window parking, the focus guard, the awareness panel or a seat's paste will be limited"
  done
else
  echo "WARNING: no swiftc on this machine."
  echo "  Without it the daemon cannot read the display layout or hand focus back,"
  echo "  so profile windows stay where Chrome puts them and there is no awareness"
  echo "  panel. Install the Xcode command"
  echo "  line tools (xcode-select --install) and re-run this script to enable them."
fi

# After the helpers, so the snapshot can link the ones that were just built.
if [ -z "$REPO_FORM" ]; then
  RUN_FROM="$("$REPO/scripts/snapshot.sh" --switch HEAD)"
  echo "the agent runs $RUN_FROM (run/current)"
fi

launchctl bootstrap "gui/$(id -u)" "$AGENT"

cat <<EOF

Installed $LABEL.

  agent    $AGENT
  node     $NODE
  repo     $REPO
  logs     $LOG_DIR/daemon.log and daemon.err.log

Check that it came up:

  launchctl print gui/$(id -u)/$LABEL | head -20
  tail -f $LOG_DIR/daemon.log
  curl -s http://127.0.0.1:$PORT/api/health

Log rotation needs a file in /etc/newsyslog.d, which needs sudo, so this script
does not write it. To set it up, run:

  sudo tee /etc/newsyslog.d/onebrowser.conf >/dev/null <<'ROTATE'
# logfilename                                    [owner:group]   mode count size time  flags
$LOG_DIR/daemon.log                              $(id -un):staff 644  7     5120 *     GJ
$LOG_DIR/daemon.err.log                          $(id -un):staff 644  7     5120 *     GJ
ROTATE

That keeps seven compressed generations and rotates at about 5 MB.

To remove it all again: scripts/uninstall.sh
EOF
