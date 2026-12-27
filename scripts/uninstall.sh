#!/bin/bash
#
# Remove the onebrowser LaunchAgent. Leaves the config, the database, the
# profile directories, and the logs alone: this uninstalls the supervision, not
# the owner's data.
set -euo pipefail

# Card OS1: the label is the config's `launchd_label:` line, else local.onebrowser (as src/paths.ts launchdLabel reads it).
LABEL="$(sed -n "s/^launchd_label:[[:blank:]]*[\"']\{0,1\}\([A-Za-z0-9._-]\{1,\}\)[\"']\{0,1\}[[:blank:]]*\(#.*\)\{0,1\}$/\1/p" "$HOME/.config/onebrowser/profiles.yaml" 2>/dev/null | head -n 1 || true)"
LABEL="${LABEL:-local.onebrowser}"
AGENT="$HOME/Library/LaunchAgents/$LABEL.plist"

WAS_LOADED=no
if launchctl print "gui/$(id -u)/$LABEL" >/dev/null 2>&1; then
  launchctl bootout "gui/$(id -u)/$LABEL"
  WAS_LOADED=yes
  echo "booted out $LABEL"
else
  echo "$LABEL was not loaded"
fi

if [ -f "$AGENT" ]; then
  rm "$AGENT"
  echo "removed $AGENT"
else
  echo "no agent file at $AGENT"
fi

if [ "$WAS_LOADED" = yes ]; then
  echo
  echo "The daemon is no longer supervised. Its Chrome profiles went down with it."
fi

cat <<EOF

Left in place, on purpose:
  ~/.config/onebrowser/          config and token
  ~/Library/Application Support/onebrowser/   profiles and the database
  ~/Library/Logs/onebrowser/     logs

If you added /etc/newsyslog.d/onebrowser.conf, remove it with:
  sudo rm /etc/newsyslog.d/onebrowser.conf
EOF
