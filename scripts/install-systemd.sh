#!/bin/bash
#
# Install the onebrowser systemd USER unit on a Linux program-only node (card N3), the twin of scripts/install.sh.
#
# It refuses to run while the daemon is up, because systemd would then be supervising one copy while another holds the port and the
# data directory. It installs `role: programs` and the whole daemon (role absent), and refuses a node that is not the mini whatever is the mini's
# alone (scripts/check-node-config.mjs, src/systemd/guard.ts). The whole daemon's unit passes the user manager's display on to Chrome (card L3b).
#
#   scripts/install-systemd.sh [--repo-form]
#
# --repo-form runs the working tree (the rollback); by default the unit runs a snapshot of HEAD (scripts/snapshot.sh).
set -euo pipefail

REPO_FORM=""
[ "${1:-}" = "--repo-form" ] && REPO_FORM="--repo-form"

UNIT_NAME="onebrowser.service"
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
UNIT="$UNIT_DIR/$UNIT_NAME"
CONFIG="${ONEBROWSER_CONFIG:-$HOME/.config/onebrowser/profiles.yaml}"
PORT="${ONEBROWSER_PORT:-7700}"

die() { printf 'install-systemd: %s\n' "$1" >&2; exit 1; }
SELF=install-systemd

# Card L0b, test mode (the twin of scripts/snapshot.sh's and scripts/safe-restart.sh's, card L0a). A test names itself by ONEBROWSER_UNDER_TEST
# (test/script-env.ts sets it on every script it runs). In test mode this script works only on paths inside the temporary folder (TMPDIR, else /tmp)
# and refuses anything else: a unit directory or data directory outside it, and a `systemctl` that is not a stand-in inside it, because a test must never
# reach the owner's real user systemd manager, even to read.
test_mode() { [ -n "${ONEBROWSER_UNDER_TEST:-}" ] || [ -n "${ONEBROWSER_KICKSTART:-}" ]; }
# Whether PATH (which need not exist yet) is inside the test's temporary folder: the physical path of its nearest existing ancestor.
inside_test_root() {
  local root p real
  root="$(cd "${TMPDIR:-/tmp}" 2>/dev/null && pwd -P)" || return 1
  p="$1"
  while [ ! -e "$p" ] && [ "$p" != "/" ] && [ "$p" != "." ]; do p="$(dirname "$p")"; done
  real="$(cd "$p" 2>/dev/null && pwd -P)" || real="$(cd "$(dirname "$p")" 2>/dev/null && pwd -P)/$(basename "$p")"
  case "$real/" in "$root"/*) return 0 ;; *) return 1 ;; esac
}
refuse_in_test() { printf '%s: test mode (ONEBROWSER_UNDER_TEST is set) and %s; refusing.\n' "$SELF" "$1" >&2; exit 70; }
if test_mode; then
  inside_test_root "$UNIT_DIR" || refuse_in_test "the unit directory $UNIT_DIR is not inside the temporary folder"
  DATA_CHECK="${ONEBROWSER_DATA_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/onebrowser}"
  inside_test_root "$DATA_CHECK" || refuse_in_test "the data directory $DATA_CHECK is not inside the temporary folder"
  REAL_SYSTEMCTL="$(command -v systemctl 2>/dev/null || true)"
  if [ -n "$REAL_SYSTEMCTL" ] && ! inside_test_root "$REAL_SYSTEMCTL"; then
    refuse_in_test "systemctl on PATH is $REAL_SYSTEMCTL, not a stand-in inside the temporary folder"
  fi
fi

[ "$(uname)" = "Linux" ] || die "this is for Linux; on macOS use scripts/install.sh."
command -v systemctl >/dev/null 2>&1 || die "systemctl is not on PATH."
systemctl --user show-environment >/dev/null 2>&1 ||
  die "there is no systemd user session for $(id -un) (is this a login or a container with no user manager?)."

# --- refuse to touch anything while the daemon is running ---------------------

if systemctl --user is-active --quiet "$UNIT_NAME"; then
  die "$UNIT_NAME is already active. Run scripts/uninstall-systemd.sh first."
fi
if command -v ss >/dev/null 2>&1 && ss -ltn "sport = :$PORT" 2>/dev/null | grep -q LISTEN; then
  die "something is already listening on port $PORT. Stop the daemon first."
fi
if pgrep -f "$REPO/src/main.ts" >/dev/null 2>&1; then
  die "the daemon is running from this repository. Stop it first."
fi
if pgrep -f "onebrowser/run/.*/src/main.ts" >/dev/null 2>&1; then
  die "the daemon is running from a snapshot. Stop it first."
fi

# --- resolve what the template cannot know ------------------------------------

NODE="$(command -v node || true)"
[ -n "$NODE" ] || die "node is not on PATH. Install Node 24 or newer and try again."
NODE="$(cd "$(dirname "$NODE")" && pwd)/$(basename "$NODE")"
NODE_MAJOR="$("$NODE" --version | sed 's/^v\([0-9]*\).*/\1/')"
[ "$NODE_MAJOR" -ge 24 ] || die "node $("$NODE" --version) is too old; onebrowser needs 24 or newer."

# Card NU1: a new computer has no settings file; the first one is written here (src/config/first.ts). A computer that has had one is refused, by reason.
if [ ! -f "$CONFIG" ]; then
  "$NODE" "$REPO/scripts/first-config.mjs" "$CONFIG" || die "no config at $CONFIG, and it was not written (the reason is above; docs/linux-programs-node.md)."
fi
# Card L3b: two roles run as a service here, `role: programs` and the whole daemon (role absent). The config is read the way the daemon reads it
# (src/systemd/guard.ts), and a node that is not the mini is refused, by section, whatever is the mini's alone (the private Google account's profiles,
# the singleton sections) and a `take_requests: true`. Nothing is printed but the mode and the refusals.
CHECKED="$("$NODE" "$REPO/scripts/check-node-config.mjs" "$CONFIG" 2>&1)" ||
  die "$CONFIG cannot be installed on this node, by section:
$CHECKED
See docs/linux-programs-node.md."
case "$CHECKED" in
  mode=programs) ROLE_FLAG="" ;;
  mode=full) ROLE_FLAG="--full" ;;
  *) die "check-node-config.mjs said something unexpected: $CHECKED" ;;
esac

# --- render, check, install ---------------------------------------------------

# systemd-analyze refuses a file whose name is not a unit name, so the unit is written as onebrowser.service inside a private
# directory of its own; the directory goes on exit, a failure included.
TMPDIR_UNIT="$(mktemp -d "${TMPDIR:-/tmp}/onebrowser-unit.XXXXXX")"
trap 'rm -rf "$TMPDIR_UNIT"' EXIT
TMP="$TMPDIR_UNIT/$UNIT_NAME"

"$NODE" "$REPO/scripts/render-unit.mjs" "$NODE" $REPO_FORM $ROLE_FLAG > "$TMP"
if command -v systemd-analyze >/dev/null 2>&1; then
  if ! systemd-analyze --user verify "$TMP"; then
    die "systemd-analyze verify failed on the rendered unit ($TMP); its own output is above. Nothing was installed."
  fi
else
  echo "WARNING: no systemd-analyze; the unit was not verified before install."
fi

mkdir -p "$UNIT_DIR"
cp "$TMP" "$UNIT"

# After rendering, so the snapshot exists before the unit is started.
if [ -z "$REPO_FORM" ]; then
  RUN_FROM="$(ONEBROWSER_DATA_DIR="$(sed -n 's/^Environment="ONEBROWSER_DATA_DIR=\(.*\)"$/\1/p' "$UNIT" | head -1)" "$REPO/scripts/snapshot.sh" --switch HEAD)"
  echo "the unit runs $RUN_FROM (run/current)"
fi

systemctl --user daemon-reload
systemctl --user enable --now "$UNIT_NAME"

cat <<EOT

Installed $UNIT_NAME.

  unit     $UNIT
  node     $NODE
  repo     $REPO

Check that it came up:

  systemctl --user status $UNIT_NAME
  journalctl --user -u $UNIT_NAME -n 50
  curl -s http://127.0.0.1:$PORT/api/health

Starting at boot, before anyone logs in, needs lingering for this account. It is the owner's one-time step, not this script's:

  loginctl enable-linger $(id -un)

Pairing this node with the bridge is the owner's own step too (docs/linux-programs-node.md).
To remove it: scripts/uninstall-systemd.sh
EOT
