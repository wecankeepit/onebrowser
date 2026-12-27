#!/bin/bash
#
# Remove the onebrowser systemd user unit (card N3), the twin of scripts/uninstall.sh. Leaves the config, the data directory, the
# store and the journal alone: this uninstalls the supervision, not the node's data.
set -euo pipefail

UNIT_NAME="onebrowser.service"
UNIT="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/$UNIT_NAME"
UNIT_DIR="$(dirname "$UNIT")"
SELF=uninstall-systemd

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

[ "$(uname)" = "Linux" ] || { echo "this is for Linux; on macOS use scripts/uninstall.sh." >&2; exit 1; }

if systemctl --user is-enabled --quiet "$UNIT_NAME" 2>/dev/null || systemctl --user is-active --quiet "$UNIT_NAME" 2>/dev/null; then
  systemctl --user disable --now "$UNIT_NAME"
  echo "stopped and disabled $UNIT_NAME"
else
  echo "$UNIT_NAME was not enabled or active"
fi

if [ -f "$UNIT" ]; then
  rm "$UNIT"
  echo "removed $UNIT"
else
  echo "no unit file at $UNIT"
fi
systemctl --user daemon-reload

cat <<EOT

Left in place, on purpose:
  ~/.config/onebrowser/   config, token and the bridge identity
  the data directory      the store and the snapshots (ONEBROWSER_DATA_DIR in the unit, else ~/.local/share/onebrowser)
  the journal             journalctl --user -u $UNIT_NAME
EOT
