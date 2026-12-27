#!/bin/sh
# Card DH1: before onebrowser starts, wait for the desktop's display, so that its Chromes start with windows after a boot.
# Lingering starts the service about two seconds before the desktop tells the user manager its display; the daemon decides once, at its start.
#
#   wait-display.sh <file for the display names> [most seconds, 60]
#
# Waits only where windows are wanted: not with `chrome_headless: true` in the config, not on a machine that boots without a desktop. A display that is
# there already costs nothing. After the most seconds it goes on without one, as before this card. It always ends well: a daemon with no windows is
# better than none. The clock is the kernel's (/proc/uptime): the time of day can jump at a boot.
out=${1:?a file for the display names}
most=${2:-60}
config=${WAIT_DISPLAY_CONFIG:-$HOME/.config/onebrowser/profiles.yaml}
names='^(WAYLAND_DISPLAY|DISPLAY|XAUTHORITY)='

now() { read -r up _ < "${WAIT_DISPLAY_UPTIME:-/proc/uptime}"; echo "${up%%.*}"; }
# Written on every look, and empty where there is none: never an older start's display.
look() { timeout 5 systemctl --user show-environment 2>/dev/null | grep -E "$names" > "$out"; grep -qE '^(WAYLAND_DISPLAY|DISPLAY)=.' "$out"; }

wanted=yes
grep -qE '^chrome_headless:[[:space:]]*true([[:space:]]|$)' "$config" 2>/dev/null && wanted="no: the config says chrome_headless"
[ "$(timeout 5 systemctl get-default 2>/dev/null)" = graphical.target ] || wanted="no: this machine boots without a desktop"

from=$(now)
seen=
while :; do
  if look; then
    at=$(now)
    seen=${seen:-$at}
    # The desktop names its display a moment before it is whole: its session's target says so; without that target, three seconds.
    if timeout 5 systemctl --user --quiet is-active graphical-session.target || [ $((at - seen)) -ge 3 ]; then
      look # once more: a name that came between the last look and the target
      echo "wait-display: the display is there after $((at - from)) s"
      exit 0
    fi
  else
    seen=
  fi
  [ "$wanted" = yes ] || { echo "wait-display: not waiting ($wanted)"; exit 0; }
  if [ $(($(now) - from)) -ge "$most" ]; then
    echo "wait-display: no whole desktop after $most s; going on with what is there"
    exit 0
  fi
  sleep 0.5
done
