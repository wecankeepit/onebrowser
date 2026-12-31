#!/bin/bash
#
# Put onebrowser on this computer (a Mac or Linux), or update it, or take it off (card NU3).
#
#   setup.sh [install] [--archive FILE]     from the unpacked download (or a given archive): copy it in, start it at login, wait until it answers, open the page
#   setup.sh uninstall                      stop it and remove the program; your data stays unless you say otherwise
#
# A second run of `install` is an update: the new version goes beside the old one, the database is copied, the link is switched, and if the new one
# does not answer the old one is put back, with that copy (the newer database is set aside, not deleted). One run at a time. Nothing here needs git,
# Node, pnpm, a compiler or an administrator. On a Mac it starts at login as a launch agent, on Linux as a systemd user service.
# A version of the program somebody has changed is never deleted, by an update or by uninstall: it is moved to set-aside/ in the program's folder.
#
# Folders and names, each an argument so that it can be tried beside a real installation:
#   --home DIR     the home the daemon runs in (default $HOME): config ~/.config/onebrowser, and the defaults below
#   --data DIR     data            Mac: <home>/Library/Application Support/onebrowser     Linux: <home>/.local/share/onebrowser
#   --cache DIR    Chrome's caches
#   --logs DIR     the log files (on Linux the service writes to the journal instead)
#   --prefix DIR   where the program goes (default <data>/app); an empty folder, or one this setup made
#   --agents DIR   where the service's file goes (<home>/Library/LaunchAgents, or <home>/.config/systemd/user)
#   --label NAME   the service's name (app.onebrowser.daemon; on Linux onebrowser-app)
#   --name NAME    what this computer is called beside others: 1 to 24 of a-z, 0-9 and - (default mac-…, linux-…); only at the first installation
#   --port N       the port (default 7700, or what the config says)
#   --no-service   start it as an ordinary background process, not at login (for a trial)
#   --no-open      do not open the page
#   --wait N       seconds to wait for an answer (default 90)
#   --sha256 SUM   what `--archive` must match, where there is no FILE.sha256 beside it
#   --unchecked    unpack the `--archive` with nothing to check it against
#   --remove-data  with uninstall: be asked about deleting the data
#   --other-accounts-ok   install on a computer that has other accounts, without being asked
set -euo pipefail

die() { printf 'onebrowser setup: %s\n' "$1" >&2; exit 1; }
say() { printf '%s\n' "$1"; }

ACTION=install
case "${1:-}" in install | uninstall) ACTION="$1"; shift ;; esac

HOME_DIR="$HOME"; DATA=""; CACHE=""; LOGS=""; PREFIX=""; AGENTS=""; LABEL=""; PORT=""; NAME=""; ARCHIVE=""
SERVICE=1; OPEN=1; WAIT=90; REMOVE_DATA=""; SUM_GIVEN=""; UNCHECKED=0; OTHERS_OK=0; FIRST=0
while [ $# -gt 0 ]; do
  case "$1" in
    --no-service) SERVICE=0; shift; continue ;;
    --no-open) OPEN=0; shift; continue ;;
    --remove-data) REMOVE_DATA=ask; shift; continue ;;
    --unchecked) UNCHECKED=1; shift; continue ;;
    --other-accounts-ok) OTHERS_OK=1; shift; continue ;;
  esac
  [ $# -ge 2 ] || die "$1 needs a value"
  case "$1" in
    --home) HOME_DIR="$2" ;; --data) DATA="$2" ;; --cache) CACHE="$2" ;; --logs) LOGS="$2" ;; --prefix) PREFIX="$2" ;;
    --agents) AGENTS="$2" ;; --label) LABEL="$2" ;; --port) PORT="$2" ;; --name) NAME="$2" ;; --archive) ARCHIVE="$2" ;; --wait) WAIT="$2" ;; --sha256) SUM_GIVEN="$2" ;;
    *) die "unknown argument: $1" ;;
  esac
  shift 2
done

if [ -n "$NAME" ]; then
  [ "$NAME" != mini ] || die "the name mini is kept for one particular computer; choose another"
  case "$NAME" in *[!abcdefghijklmnopqrstuvwxyz0123456789-]*) die "a computer's name is 1 to 24 of a-z, 0-9 and -" ;; esac
  [ "${#NAME}" -le 24 ] || die "a computer's name is 1 to 24 of a-z, 0-9 and -"
fi

OS="$(uname -s)"
# An XDG folder named in the environment counts only for this person's own home, as the program reads it (src/paths.ts).
xdg() { local value="$1"; if [ "$HOME_DIR" = "$HOME" ] && [ "${value#/}" != "$value" ]; then printf '%s' "$value"; else printf '%s' "$HOME_DIR/$2"; fi; }
case "$OS" in
  Darwin)
    DATA="${DATA:-$HOME_DIR/Library/Application Support/onebrowser}"
    CACHE="${CACHE:-$HOME_DIR/Library/Caches/onebrowser}"
    LOGS="${LOGS:-$HOME_DIR/Library/Logs/onebrowser}"
    AGENTS="${AGENTS:-$HOME_DIR/Library/LaunchAgents}"
    LABEL="${LABEL:-app.onebrowser.daemon}" ;;
  Linux)
    DATA="${DATA:-$(xdg "${XDG_DATA_HOME:-}" .local/share)/onebrowser}"
    CACHE="${CACHE:-$(xdg "${XDG_CACHE_HOME:-}" .cache)/onebrowser}"
    LOGS="${LOGS:-$(xdg "${XDG_STATE_HOME:-}" .local/state)/onebrowser/logs}"
    AGENTS="${AGENTS:-$(xdg "${XDG_CONFIG_HOME:-}" .config)/systemd/user}"
    # Not "onebrowser": that is the name of the service of an installation from the source (scripts/install-systemd.sh).
    LABEL="${LABEL:-onebrowser-app}" ;;
  *) die "there is no setup for $OS" ;;
esac
PREFIX="${PREFIX:-$DATA/app}"
CONFIG="$HOME_DIR/.config/onebrowser/profiles.yaml"
TOKEN="$HOME_DIR/.config/onebrowser/token"
if [ "$OS" = Darwin ]; then AGENT="$AGENTS/$LABEL.plist"; else AGENT="$AGENTS/$LABEL.service"; fi
PIDFILE="$PREFIX/daemon.pid"
for value in "$HOME_DIR" "$DATA" "$CACHE" "$LOGS" "$PREFIX" "$AGENTS"; do
  case "$value" in /*) ;; *) die "folders must be absolute paths: $value" ;; esac
  case "$value" in *[\<\>\&]*) die "a folder name may not hold <, > or &: $value" ;; esac
done
case "$LABEL" in *[!A-Za-z0-9._-]* | "") die "the label may hold letters, digits, dot, dash and underscore only" ;; esac

domain() { printf 'gui/%s' "$(id -u)"; }
# The service file is there and starts the program in this prefix.
ours_agent() { [ -f "$AGENT" ] && grep -qF "$PREFIX/" "$AGENT"; }
# The file that starts it at login. One that isn't as this setup last wrote it has been changed by somebody, and so has one where that can't be told: a copy is
# kept beside it before anything takes its place.
sum_of() { "$PREFIX/current/runtime/bin/node" -e 'process.stdout.write(require("node:crypto").createHash("sha256").update(require("node:fs").readFileSync(process.argv[1])).digest("hex"))' "$1" 2>/dev/null || true; }
as_written() {
  local last
  last="$(cat "$PREFIX/service-written" 2>/dev/null || true)"
  [ -n "$last" ] && [ "$(sum_of "$AGENT")" = "$last" ]
}
keep_service() {
  local kept
  kept="$AGENT.before-$(date +%Y%m%d-%H%M%S)"
  [ ! -e "$kept" ] || kept="$kept-$$"
  cp -p "$AGENT" "$kept" || return 1
  say "The file that starts onebrowser at login had been changed; yours is kept as $kept"
}
# The new file, written under another name, takes its place.
put_service() {
  if [ -f "$AGENT" ] && ! cmp -s "$AGENT" "$1" && ! as_written; then keep_service || return 1; fi
  mv -f "$1" "$AGENT" || return 1
  sum_of "$AGENT" >"$PREFIX/service-written" || true
}

# The program the system says its service of our name starts: the program line alone, so that a mention elsewhere in what it says does not count.
# Nothing where it knows of no such service, or says it in words this does not know.
reported() {
  local line
  if [ "$OS" = Darwin ]; then launchctl print "$(domain)/$LABEL" 2>/dev/null | sed -n 's/^[[:space:]]*program = //p' | head -n 1 || true
  else
    line="$(systemctl --user show -p ExecStart --value "$LABEL.service" 2>/dev/null || true)"
    case "$line" in "{ path="*" ; "*) line="${line#\{ path=}"; printf '%s' "${line%% ; *}" ;; esac
  fi
}
under_prefix() { case "$1" in "$PREFIX/"*) return 0 ;; esac; return 1; }
# A name alone can be anybody's: a service is this installation's only if the program the system has for it is in this prefix, whatever this run was told
# about services. Where the system knows of none, our file says so; where it has one and its program can't be read, it is not taken for ours.
ours_service() {
  local said
  said="$(reported)"
  if [ -n "$said" ]; then under_prefix "$said"; else ! up && ours_agent; fi
}
another_service() {
  local said
  said="$(reported)"
  [ -n "$said" ] && ! under_prefix "$said"
}
cannot_tell() { [ -z "$(reported)" ] && up; }
# Running, or about to be: a service between two of its restarts ("activating") is not gone.
up() {
  if [ "$OS" = Darwin ]; then launchctl print "$(domain)/$LABEL" >/dev/null 2>&1; return; fi
  case "$(systemctl --user show -p ActiveState --value "$LABEL.service" 2>/dev/null)" in inactive | failed | "") return 1 ;; esac
}
running_service() { up && ours_service; }
if [ "$ACTION" = install ] && [ "$SERVICE" -eq 1 ]; then
  if [ "$OS" = Linux ]; then
    systemctl --user show-environment >/dev/null 2>&1 || die "there is no systemd user session here, so it cannot be started at login (--no-service starts it now only)"
    # A service file of this name that this setup did not write is somebody's own.
    if [ -f "$AGENT" ] && ! grep -q "^# written by the onebrowser setup$" "$AGENT"; then die "$AGENT exists and this setup did not write it: choose another --label"; fi
  fi
  if another_service; then die "a service named $LABEL is already here and starts another program: choose another --label"; fi
  if cannot_tell; then die "a service named $LABEL is already here and this can't tell what program it starts: choose another --label"; fi
  if [ -f "$AGENT" ] && ! ours_agent; then die "$AGENT starts another installation: uninstall that one first, or choose another --label"; fi
fi

# What this setup made carries this mark. Only a marked folder is ever emptied or deleted, and only a new one has its mode set.
MARK=".made-by-onebrowser-setup"
# The folders this run made, deepest first: a run that stops early takes away those that hold nothing but the mark.
MADE=""
own() {
  [ -e "$1" ] && return 0
  local dir="$1" new=""
  while [ ! -e "$dir" ]; do new="$new$dir"$'\n'; dir="$(dirname "$dir")"; done
  mkdir -p "$1" && chmod 700 "$1" && : >"$1/$MARK" || return 1
  MADE="$new$MADE"
}

# The process this setup started, only if it is still that: a number in a file may have been handed to another program since.
our_pid() {
  local pid
  [ -f "$PIDFILE" ] || return 1
  pid="$(cat "$PIDFILE")"
  case "$pid" in "" | *[!0-9]*) return 1 ;; esac
  case "$(ps -p "$pid" -o command= 2>/dev/null)" in "$PREFIX/"*) printf '%s' "$pid" ;; *) return 1 ;; esac
}

# Both ways it can be running are looked at, so that nothing is left running because of what this run was not told.
stop_daemon() {
  local pid i
  # On Linux our unit is stopped without asking whether it runs: one that keeps crashing is between two starts, and would come back in the middle.
  if { [ "$OS" = Linux ] && ours_service; } || running_service; then
    if [ "$OS" = Darwin ]; then launchctl bootout "$(domain)/$LABEL"; else systemctl --user stop "$LABEL.service" 2>/dev/null || true; fi
    for i in $(seq 1 60); do up || break; sleep 0.5; done
    if up; then die "the old daemon did not stop"; fi
  fi
  pid="$(our_pid)" || return 0
  kill "$pid" || die "the running daemon (process $pid) could not be stopped; nothing was changed"
  for i in $(seq 1 80); do kill -0 "$pid" 2>/dev/null || break; sleep 0.5; done
  if kill -0 "$pid" 2>/dev/null; then die "the old daemon did not stop"; fi
  rm -f "${PIDFILE:?}"
}

# One run at a time. Each run notes its process number first and looks for others second, so of two at once at least one sees the other; a note whose
# process is gone, or is no setup any more, holds nothing back.
LOCKS="$PREFIX/.run"
lock() {
  local note pid
  mkdir -p "$LOCKS" && : >"$LOCKS/$$" || die "this run could not be noted in $LOCKS"
  for note in "$LOCKS"/*; do
    pid="${note##*/}"
    [ "$pid" != "$$" ] || continue
    case "$(ps -p "$pid" -o command= 2>/dev/null)" in
      *setup.sh*) MADE=""; die "another onebrowser setup is running (process $pid): wait for it to finish, then run this again" ;;
      *) rm -f "${note:?}" ;;
    esac
  done
}

INCOMING="$PREFIX/.incoming.$$"
tidy() {
  rm -rf "${PREFIX:?}/.incoming.$$" "${PREFIX:?}/versions/.new.$$"
  printf '%s' "$CHANGED" | while IFS= read -r kept; do
    say "A version of the program that was not as downloaded is kept, whole, in $kept: what was changed in it is not in the version installed now."
  done
  rm -f "${LOCKS:?}/$$"
  rmdir "$LOCKS" 2>/dev/null || true
  printf '%s' "$MADE" | while IFS= read -r made; do
    if [ "$(ls -A "$made" 2>/dev/null)" = "$MARK" ]; then rm -f "${made:?}/$MARK"; fi
    rmdir "$made" 2>/dev/null || true
  done
}

# ---------------------------------------------------------------- what somebody changed

# Whether a version folder is as its download had it: every file RELEASE.json lists is there with that content, and there is no other file or link
# (a Finder's .DS_Store aside). By content, never by dates. Where that can't be looked at, the answer is no: it counts as changed.
unchanged() {
  "$1" -e '
    const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto");
    const root = process.argv[1], { files } = JSON.parse(fs.readFileSync(path.join(root, "RELEASE.json"), "utf8"));
    const left = new Set(Object.keys(files));
    if (left.size === 0) process.exit(1);
    const look = (under) => {
      for (const entry of fs.readdirSync(path.join(root, under), { withFileTypes: true })) {
        const at = under ? `${under}/${entry.name}` : entry.name;
        if (entry.isDirectory()) { look(at); continue; }
        if (at === "RELEASE.json" || (entry.name === ".DS_Store" && !left.has(at))) continue;
        if (!entry.isFile() || !left.delete(at) || crypto.createHash("sha256").update(fs.readFileSync(path.join(root, at))).digest("hex") !== files[at]) process.exit(1);
      }
    };
    look("");
    process.exit(left.size === 0 ? 0 : 1);
  ' "$2" >/dev/null 2>&1
}
# Where changed versions go, whole, and are left: nothing here ever deletes from it.
ASIDES="$PREFIX/set-aside"
CHANGED=""
ASIDE_AT=""
set_aside() {
  ASIDE_AT="$ASIDES/changed-$2-$(date +%Y%m%d-%H%M%S)"
  [ ! -e "$ASIDE_AT" ] || ASIDE_AT="$ASIDE_AT-$$"
  mkdir -p "$ASIDES" && chmod 700 "$ASIDES" && mv "$1" "$ASIDE_AT" || return 1
  CHANGED="$CHANGED$ASIDE_AT"$'\n'
}

# ---------------------------------------------------------------- uninstall

# A folder as it really is, links followed; nothing where it is not a folder.
real() { (cd "$1" 2>/dev/null && pwd -P) || true; }
# /, a home folder, or a folder that holds one.
holds_home() {
  local home
  [ "$1" != / ] || return 0
  for home in "$(real "$HOME_DIR")" "$(real "$HOME")"; do
    [ -n "$home" ] || continue
    case "$home/" in "${1%/}/"*) return 0 ;; esac
  done
  return 1
}
# The service of an installation from the source: a service file that names onebrowser and runs src/main.ts, not a download's current/app/.
source_service() {
  local file
  for file in "$AGENTS"/* "$HOME_DIR/Library/LaunchAgents"/*.plist "$HOME_DIR/.config/systemd/user"/*.service; do
    [ -f "$file" ] || continue
    if grep -q onebrowser "$file" 2>/dev/null && grep -q "/src/main\.ts" "$file" && ! grep -q "/current/app/src/main\.ts" "$file"; then printf '%s' "$file"; return 0; fi
  done
  return 0
}

# Delete the data, after the sentence is typed: only folders that carry the mark, and none at all beside an installation from the source.
remove_data() {
  local dir where service ours="" theirs="" answer=""
  # Every folder is looked at before anything is deleted.
  for dir in "$DATA" "$CACHE" "$LOGS" "$HOME_DIR/.config/onebrowser"; do
    [ -d "$dir" ] || continue
    where="$(real "$dir")"
    [ -n "$where" ] || die "$dir can't be opened, so nothing of the data was deleted"
    if holds_home "$where"; then die "refusing to delete $dir: it is /, a home folder, or holds one. Nothing of the data was deleted"; fi
    if [ -f "$where/$MARK" ]; then ours="$ours$dir"$'\n'; else theirs="$theirs$dir"$'\n'; fi
  done
  service="$(source_service)"
  if [ -n "$service" ]; then
    say "An installation from the source has its service here ($service), so this deletes no data; to delete by hand, if you mean to, the folders are:"
    printf '%s%s' "$ours" "$theirs" | while IFS= read -r dir; do printf '  %s\n' "$dir"; done
    return 1
  fi
  if [ -n "$theirs" ]; then
    say "These were not made by this setup, so they stay (delete them by hand if you mean to):"
    printf '%s' "$theirs" | while IFS= read -r dir; do printf '  %s\n' "$dir"; done
  fi
  [ -n "$ours" ] || return 1
  say "This deletes your onebrowser data, for good: sign-ins, saved pages, settings and logs, in"
  printf '%s' "$ours" | while IFS= read -r dir; do
    if [ -L "$dir" ]; then printf '  %s (a link to %s, which is deleted)\n' "$dir" "$(real "$dir")"; else printf '  %s\n' "$dir"; fi
  done
  if [ -d "$ASIDES" ] && [ -n "$(ls -A "$ASIDES")" ]; then
    case "$(real "$ASIDES")/" in "$(real "$DATA")/"*) say "Among them are versions of the program that were not as downloaded, with whatever was changed in them: $ASIDES" ;; esac
  fi
  printf 'Type  delete my data  to do it: '
  read -r answer || true
  [ "$answer" = "delete my data" ] || return 1
  while IFS= read -r dir; do
    [ -n "$dir" ] || continue
    if [ -d "$dir" ]; then
      where="$(real "$dir")"
      rm -rf "${where:?}"
      [ ! -e "$where" ] || die "$where could not be deleted"
    fi
    if [ -L "$dir" ]; then rm -f "${dir:?}"; fi
  done <<<"$ours"
  say "data deleted"
}

if [ "$ACTION" = uninstall ]; then
  if [ -f "$PREFIX/$MARK" ]; then trap tidy EXIT; lock; fi
  # A service of this name that starts another installation's program is left alone. One whose program can't be read may be this one, still running:
  # then nothing is taken away from under it.
  if cannot_tell; then die "it can't tell what program the service $LABEL starts, so it can't tell whether it is this installation's: nothing was removed"; fi
  stop_daemon
  if ours_agent; then
    if [ "$OS" = Linux ] && ours_service; then systemctl --user disable "$LABEL.service" >/dev/null 2>&1 || true; fi
    as_written || keep_service || die "a copy of the changed $AGENT could not be made, so it stays, and nothing of the program was removed"
    rm "${AGENT:?}"
    if [ "$OS" = Linux ]; then systemctl --user daemon-reload >/dev/null 2>&1 || true; fi
    say "removed the service that started it at login"
  fi
  if [ -d "$PREFIX/versions" ]; then
    if [ -f "$PREFIX/$MARK" ]; then
      if [ -f "$PREFIX/current/app/scripts/open-page.mjs" ]; then "$PREFIX/current/runtime/bin/node" "$PREFIX/current/app/scripts/open-page.mjs" entries remove "$HOME_DIR" "$PREFIX" || say "The command and the app menu entry could not be removed."; fi
      for dir in "$PREFIX/versions"/*; do
        [ -d "$dir" ] && [ ! -L "$dir" ] || continue
        if unchanged "$dir/runtime/bin/node" "$dir"; then rm -rf "${dir:?}"; else set_aside "$dir" "$(basename "$dir")" || say "$dir is not as downloaded and could not be moved, so it stays where it is"; fi
      done
      rm -rf "${PREFIX:?}/versions"/.new.* "${PREFIX:?}/current" "${PREFIX:?}/previous" "${PREFIX:?}/before" "${PREFIX:?}/daemon.pid" "${PREFIX:?}/service-written" "${PREFIX:?}"/.incoming.* "${LOCKS:?}"
      rmdir "$PREFIX/versions" 2>/dev/null || say "$PREFIX/versions holds things this setup did not put there, or could not move, so it stays"
      if [ "$(ls -A "$PREFIX")" = "$MARK" ]; then rm -f "${PREFIX:?}/$MARK"; rmdir "$PREFIX" 2>/dev/null || true; fi
      say "removed the program"
    else
      say "$PREFIX was not made by this setup, so nothing in it was removed"
    fi
  fi
  # What was kept is said before anything of the person's own can go; said here, not again when this run ends.
  CHANGED=""
  if [ -d "$ASIDES" ]; then
    for dir in "$ASIDES"/*; do
      [ -d "$dir" ] || continue
      say "Kept, because it was not as downloaded: $dir"
    done
  fi
  if [ -n "$REMOVE_DATA" ] && [ -t 0 ] && remove_data; then exit 0; fi
  say "Your data is kept: $DATA and $HOME_DIR/.config/onebrowser"
  exit 0
fi

# ---------------------------------------------------------------- install or update

# macOS marks what a browser downloads and checks a marked program before it runs. That check protects the person, so the mark is left as it is and
# nothing that carries it is started or changed. What Terminal's curl fetches carries none.
if [ "$OS" = Darwin ]; then
  if [ -n "$ARCHIVE" ]; then FROM="$ARCHIVE"; else FROM="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"; fi
  if [ -n "$(xattr -r "$FROM" 2>/dev/null | grep "com\.apple\.quarantine")" ]; then
    die "macOS marks what a browser downloads, so that it can check it before it runs, and this download carries that mark. Nothing was started: install with the line for Terminal from the page you got this from, or from the source with git clone."
  fi
fi

# An archive is checked before anything is made or unpacked: against the file beside it, or the sum named here.
if [ -n "$ARCHIVE" ]; then
  [ -f "$ARCHIVE" ] || die "no such archive: $ARCHIVE"
  WANT="$(printf '%s' "$SUM_GIVEN" | tr 'A-F' 'a-f')"
  if [ -f "$ARCHIVE.sha256" ]; then
    BESIDE="$(cut -d' ' -f1 "$ARCHIVE.sha256")"
    [ -z "$WANT" ] || [ "$WANT" = "$BESIDE" ] || die "the sum named does not match the one in $ARCHIVE.sha256"
    WANT="$BESIDE"
  fi
  if [ -n "$WANT" ]; then
    if command -v sha256sum >/dev/null 2>&1; then SUM="$(sha256sum "$ARCHIVE")"; else SUM="$(shasum -a 256 "$ARCHIVE")"; fi
    [ "${SUM%% *}" = "$WANT" ] || die "the archive does not match its checksum: download it again"
  elif [ "$UNCHECKED" -ne 1 ]; then
    die "there is nothing to check $ARCHIVE against: put its .sha256 file beside it, name the sum with --sha256, or say --unchecked"
  fi
fi

# The program goes into an empty folder or one this setup made: what is in it later is replaced and removed.
if [ -e "$PREFIX" ] && [ ! -f "$PREFIX/$MARK" ]; then
  [ -d "$PREFIX" ] && [ -z "$(ls -A "$PREFIX" | grep -v '^\.DS_Store$' || true)" ] || die "$PREFIX is not empty and this setup did not make it: choose an empty folder"
fi
# A computer is one person's: onebrowser's ports are open to every account on it (docs/apart.md). The accounts are counted, no name is kept or
# sent, and where there are others the person is asked once, before anything is made.
# A list that can't be had, or an empty one, is no count: it says so by failing.
other_accounts() {
  local me list n path
  me="$(id -u)"
  if [ "$OS" = Darwin ]; then
    # Where this Mac looks accounts up, which directory_accounts reads: unread is no count either.
    path="$(dscl /Search -read / SearchPath 2>/dev/null)" || return 1
    case "$path" in SearchPath:*) ;; *) return 1 ;; esac
    # People's accounts are numbered from 501; the system's own are below. The guest's counts where it is switched on.
    list="$(dscl . -list /Users UniqueID 2>/dev/null)" || return 1
    [ -n "$list" ] || return 1
    n="$(printf '%s\n' "$list" | awk -v me="$me" '$2 >= 501 && $2 != me { n++ } END { print n + 0 }')"
    [ "$(defaults read /Library/Preferences/com.apple.loginwindow GuestEnabled 2>/dev/null || true)" != 1 ] || n=$((n + 1))
  else
    local sources="${ONEBROWSER_SETUP_NSSWITCH:-/etc/nsswitch.conf}"
    [ ! -e "$sources" ] || [ -r "$sources" ] || return 1
    list="$(getent passwd 2>/dev/null || cat /etc/passwd 2>/dev/null)" || return 1
    [ -n "$list" ] || return 1
    n="$(printf '%s\n' "$list" | awk -F: -v me="$me" '$3 >= 1000 && $3 != 65534 && $3 != me && $7 !~ /(nologin|false)$/ { n++ } END { print n + 0 }')"
  fi
  printf '%s' "$n"
}
# A computer that takes accounts from a directory: it may list none of its users (sssd and winbind don't, as they come), so nobody
# can say there is no other. The sources that list all they hold are named; any other is taken for a directory.
# sss counts only where sssd has settings: Ubuntu's desktop carries it, and names it, with none. Where they can't be looked at, it has, but
# where sssd.conf is plainly absent and only conf.d can't be listed: then where sssd answers on its socket for names.
# Whether something listens on a socket, by Linux's own list of them: a socket file left behind answers nobody. Where there is no list, the file counts.
listens() {
  local list="${ONEBROWSER_SETUP_PROC_UNIX:-/proc/net/unix}"
  [ -S "$1" ] || return 1
  [ -r "$list" ] || return 0
  awk -v path="$1" '$4 == "00010000" && $8 == path { found = 1 } END { exit !found }' "$list" 2>/dev/null
}
sssd_set() {
  local dir="${ONEBROWSER_SETUP_SSSD:-/etc/sssd}"
  [ ! -e "$dir/sssd.conf" ] || return 0
  [ -d "$dir" ] || return 1
  [ -x "$dir" ] || return 0
  [ -d "$dir/conf.d" ] || return 1
  if ! { [ -r "$dir/conf.d" ] && [ -x "$dir/conf.d" ]; }; then
    listens "${ONEBROWSER_SETUP_SSS_SOCKET:-/var/lib/sss/pipes/nss}"
    return
  fi
  [ -n "$(ls -A "$dir/conf.d" 2>/dev/null)" ]
}
directory_accounts() {
  local sss=0
  if [ "$OS" = Darwin ]; then
    # Its own two places, or a directory besides them.
    dscl /Search -read / SearchPath 2>/dev/null | awk 'NR == 1 && $1 != "SearchPath:" { exit } { for (i = 1; i <= NF; i++) if ($i != "SearchPath:" && $i != "/Local/Default" && $i != "/BSD/local") found = 1 } END { exit !found }'
    return
  fi
  if sssd_set; then sss=1; fi
  awk -v sss="$sss" '{ sub(/#.*/, ""); gsub(/\[[^]]*\]/, " ") }
    sub(/^[[:space:]]*passwd[[:space:]]*:/, "") { for (i = 1; i <= NF; i++) if ($i !~ /^(files|compat|systemd|db|mymachines|altfiles|extrausers)$/ && ($i != "sss" || sss)) found = 1 }
    END { exit !found }' "${ONEBROWSER_SETUP_NSSWITCH:-/etc/nsswitch.conf}" 2>/dev/null
}
say "Use a computer only you have an account on."
ACCEPTED="$DATA/.other-accounts-accepted"
if OTHERS="$(other_accounts)"; then
  WHY="This computer has other accounts ($OTHERS)."
else
  OTHERS=1
  WHY="This computer's accounts couldn't be counted, so others may have one."
fi
if directory_accounts; then
  [ "$OTHERS" -gt 0 ] || OTHERS=1
  WHY="This computer takes accounts from a directory, so others may be able to sign in to it."
fi
if [ "$OTHERS" -gt 0 ] && [ ! -f "$ACCEPTED" ] && [ "$OTHERS_OK" -ne 1 ]; then
  say "$WHY Somebody signed in to one could get at onebrowser's sign-ins and at what is typed to it."
  say "To install all the same, type yes and press return:"
  answer=""; read -r answer || true
  [ "$answer" = yes ] || die "nothing was installed. To install all the same, run this again and type yes, or add --other-accounts-ok."
fi

trap tidy EXIT
own "$DATA" && own "$PREFIX" || die "the folders could not be made"
[ "$OTHERS" -eq 0 ] || : >"$ACCEPTED"
: >"$PREFIX/$MARK"
lock
# What a run that was killed left half done.
rm -rf "${PREFIX:?}"/.incoming.* "${PREFIX:?}/versions"/.new.*
if [ ! -d "$PREFIX/versions" ]; then mkdir "$PREFIX/versions" || die "the folders could not be made"; MADE="$PREFIX/versions"$'\n'"$MADE"; fi

# Room, before anything is unpacked or copied: what this run writes (the version, and before an update a copy of the database) and SPARE_KB besides, so
# that a full disk is said here and not met halfway (docs/download.md, "Room on disk"). Where the system or the archive doesn't say, nothing is stopped.
SPARE_KB=195313 # 200 MB
free_kb() {
  df -Pk "$1" 2>/dev/null | awk 'NR == 2 { for (i = 4; i <= NF; i++) if ($i ~ /%$/) { if ($(i - 1) ~ /^[0-9]+$/) print $(i - 1); exit } }' || true
}
needed_kb() {
  local from kb=0 more part
  if [ -n "$ARCHIVE" ]; then
    # What it unpacks to, from the archive's last bytes; on disk that takes about an eighth more.
    more="$(gzip -l "$ARCHIVE" 2>/dev/null | awk 'NR == 2 && $2 ~ /^[0-9]+$/ { print int($2 * 1.15 / 1024) }' || true)"
    kb="${more:-0}"
  else
    from="$(real "$(dirname "${BASH_SOURCE[0]}")")"
    # Run from an installed version, there is nothing to copy.
    case "$from" in "$(real "$PREFIX")"/versions/*) ;; *) kb="$(du -sk "$from" 2>/dev/null | awk '{ print $1 }' || true)" ;; esac
  fi
  for part in "$DATA/onebrowser.sqlite" "$DATA/onebrowser.sqlite-wal"; do
    if [ -f "$part" ]; then more="$(du -sk "$part" 2>/dev/null | awk '{ print $1 }' || true)"; kb=$((${kb:-0} + ${more:-0})); fi
  done
  echo $((${kb:-0} + SPARE_KB))
}
# In MB as the Finder counts them.
mb() { echo $(($1 * 1024 / 1000000)); }
HAVE_KB="$(free_kb "$PREFIX")"
NEED_KB="$(needed_kb)"
if [ -n "$HAVE_KB" ] && [ "$HAVE_KB" -lt "$NEED_KB" ]; then
  die "not enough free disk: this needs about $(mb "$NEED_KB") MB where the program goes ($PREFIX), and $(mb "$HAVE_KB") MB are free. Nothing was installed or changed: make room and run it again."
fi

if [ -n "$ARCHIVE" ]; then
  mkdir "$INCOMING"
  tar -xzf "$ARCHIVE" -C "$INCOMING"
  SOURCE="$INCOMING/$(ls "$INCOMING" | head -1)"
else
  SOURCE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fi
# The Terminal line removes its folder after a good setup: nothing started from here on (the daemon, a browser) may have it as its working folder.
cd /
if [ -f "$SOURCE/RELEASE.json" ] && [ -f "$SOURCE/runtime/bin/node" ] && [ ! -x "$SOURCE/runtime/bin/node" ]; then
  die "this computer doesn't let programs start from $SOURCE (its disk is probably mounted \"noexec\"). Nothing was installed. Unpack the download into your home folder and run the setup.sh in it."
fi
[ -f "$SOURCE/RELEASE.json" ] && [ -x "$SOURCE/runtime/bin/node" ] || die "this is not an unpacked onebrowser download"

# Every file is what RELEASE.json says it is, and nothing is missing; prints the id, the version and the commit.
verify() {
  "$1/runtime/bin/node" -e '
    const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto");
    const root = process.argv[1], release = JSON.parse(fs.readFileSync(path.join(root, "RELEASE.json"), "utf8"));
    if (release.os !== process.platform || release.arch !== process.arch) { console.error(`this download is for ${release.os} ${release.arch}, not this computer (${process.platform} ${process.arch})`); process.exit(1); }
    for (const [file, sum] of Object.entries(release.files)) {
      const got = crypto.createHash("sha256").update(fs.readFileSync(path.join(root, file))).digest("hex");
      if (got !== sum) { console.error(`damaged: ${file}`); process.exit(1); }
    }
    console.log(`${release.version}-${release.commit.slice(0, 12)}`);
  ' "$1"
}
ID="$(verify "$SOURCE")" || die "the download could not be verified"
BUILD="${ID##*-}"; BUILD="${BUILD:0:7}"

# The port the daemon will listen on is the config's; ask it of the config, with the program's own reader.
CONFIG_PORT=""
if [ -f "$CONFIG" ]; then
  CONFIG_PORT="$("$SOURCE/runtime/bin/node" -e '
    const { createRequire } = require("node:module");
    const YAML = createRequire(process.argv[1] + "/app/package.json")("yaml");
    const port = YAML.parse(require("node:fs").readFileSync(process.argv[2], "utf8"))?.daemon?.port;
    if (Number.isInteger(port)) console.log(port);
  ' "$SOURCE" "$CONFIG" 2>/dev/null || true)"
fi
if [ -n "$PORT" ] && [ -n "$CONFIG_PORT" ] && [ "$PORT" != "$CONFIG_PORT" ]; then die "the config says port $CONFIG_PORT, not $PORT"; fi
PORT="${PORT:-${CONFIG_PORT:-7700}}"
case "$PORT" in *[!0-9]*) die "the port must be a number" ;; esac

# Something else on the port: say so before anything is changed.
# lsof can wait on a slow or sleeping drive for minutes, and can't then be ended, so it gets 5 s and is left where it is: nothing here waits for it
# after that. 0: it shows a listener; 1: it shows none; 2: no answer.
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
  # lsof shows this person's own programs only; one of another person's on the same computer is found by taking the port.
  if [ "$OS" = Darwin ]; then
    local said=0
    lsof_says || said=$?
    [ "$said" -ne 0 ] || return 0
    [ "$said" -ne 2 ] || say "This computer didn't say in 5 s who holds port $PORT, so the port is tried."
  fi
  ! "$SOURCE/runtime/bin/node" -e 'require("node:net").createServer().once("error", () => process.exit(1)).listen(Number(process.argv[1]), "127.0.0.1", function () { this.close(); })' "$PORT"
}
if taken; then
  our_pid >/dev/null || running_service || die "another program already listens on port $PORT"
fi

# A computer with no settings file gets the first one (card NU1's text, written by the program's own script, which refuses a computer that has had another).
if [ ! -f "$CONFIG" ]; then
  own "$HOME_DIR/.config/onebrowser" || die "the settings folder could not be made"
  HOME="$HOME_DIR" ONEBROWSER_DATA_DIR="$DATA" "$SOURCE/runtime/bin/node" "$SOURCE/app/scripts/first-config.mjs" "$CONFIG" ${NAME:+"$NAME"} || die "the first settings could not be written"
  FIRST=1
  if [ "$PORT" != 7700 ]; then
    sed "s/^  port: 7700\$/  port: $PORT/" "$CONFIG" >"$CONFIG.new" && chmod 600 "$CONFIG.new" && mv "$CONFIG.new" "$CONFIG"
    grep -q "^  port: $PORT\$" "$CONFIG" || die "the port could not be set in $CONFIG"
  fi
elif [ -n "$NAME" ]; then
  say "This computer has its settings already, so its name stays as it is there (--name is for the first installation)."
fi

# A version gets its name only once it is whole: copied under another name, checked, then renamed. One already there is checked too.
DEST="$PREFIX/versions/$ID"
# The same version already there and as downloaded is kept as it is; one that is not is set aside and installed afresh. Where this run is the
# installed version's own setup, there is nothing to copy over itself.
if [ "$(real "$SOURCE")" != "$(real "$DEST")" ] && { [ "$(verify "$DEST" 2>/dev/null || true)" != "$ID" ] || ! unchanged "$SOURCE/runtime/bin/node" "$DEST"; }; then
  NEW="$PREFIX/versions/.new.$$"
  if [ -n "$ARCHIVE" ]; then mv "$SOURCE" "$NEW"; else cp -R "$SOURCE" "$NEW"; fi
  [ "$(verify "$NEW" || true)" = "$ID" ] || die "the copy is not what the download holds; nothing was changed"
  if [ -e "$DEST" ]; then set_aside "$DEST" "$ID" || die "the installed $ID is not as downloaded and could not be set aside, so nothing was changed"; fi
  mv "$NEW" "$DEST"
fi

PREVIOUS=""
if [ -L "$PREFIX/current" ]; then PREVIOUS="$(readlink "$PREFIX/current")"; fi

switch_to() {
  ln -s "versions/$1" "$PREFIX/.current.$$" &&
    "$PREFIX/versions/$1/runtime/bin/node" -e 'require("node:fs").renameSync(process.argv[1], process.argv[2])' "$PREFIX/.current.$$" "$PREFIX/current"
}

# Returns non-zero where it could not be started, so that the caller can go back to the version before (inside an `if`, `set -e` does not apply).
start_daemon() {
  local node="$PREFIX/current/runtime/bin/node" main="$PREFIX/current/app/src/main.ts" try new="$AGENT.new.$$"
  own "$DATA" && own "$CACHE" && own "$LOGS" && mkdir -p "$AGENTS" || return 1
  if [ "$SERVICE" -eq 1 ] && [ "$OS" = Linux ]; then
    # The program's own unit (systemd/onebrowser.service, rendered by src/systemd/unit.ts), so a download runs as an installation from the source does.
    { echo "# written by the onebrowser setup"; "$node" -e '
      const [unit, node, app, home, data, cache, logs, label] = process.argv.slice(1);
      import(require("node:url").pathToFileURL(unit).href)
        .then(({ renderUnit }) => process.stdout.write(renderUnit({ node, appDir: app, repo: data, home, dataDir: data, cacheDir: cache, logDir: logs, backupDir: `${data}/backup`, full: true, displayFile: `${label}-display.env` })))
        .catch((error) => { console.error(error.message); process.exit(1); });
    ' "$PREFIX/current/app/src/systemd/unit.ts" "$node" "$PREFIX/current/app" "$HOME_DIR" "$DATA" "$CACHE" "$LOGS" "$LABEL"; } >"$new" || { rm -f "$new"; echo "the service file could not be written" >&2; return 1; }
    put_service "$new" || { echo "the service file could not be written" >&2; return 1; }
    systemctl --user daemon-reload || return 1
    systemctl --user enable "$LABEL.service" >/dev/null 2>&1 || { echo "the service could not be enabled" >&2; return 1; }
    systemctl --user restart "$LABEL.service" || return 1
  elif [ "$SERVICE" -eq 1 ]; then
    cat >"$new" <<PLIST || return 1
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>$node</string><string>$main</string></array>
  <key>WorkingDirectory</key><string>$PREFIX/current/app</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>ExitTimeOut</key><integer>30</integer>
  <key>StandardOutPath</key><string>$LOGS/daemon.log</string>
  <key>StandardErrorPath</key><string>$LOGS/daemon.err.log</string>
  <key>EnvironmentVariables</key><dict>
    <key>HOME</key><string>$HOME_DIR</string>
    <key>PATH</key><string>$HOME_DIR/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    <key>ONEBROWSER_REPO</key><string>$DATA</string>
    <key>ONEBROWSER_DATA_DIR</key><string>$DATA</string>
    <key>ONEBROWSER_CACHE_DIR</key><string>$CACHE</string>
    <key>ONEBROWSER_LOG_DIR</key><string>$LOGS</string>
    <key>ONEBROWSER_BACKUP_DIR</key><string>$DATA/backup</string>
  </dict>
  <key>LimitLoadToSessionType</key><string>Aqua</string>
</dict></plist>
PLIST
    plutil -lint "$new" >/dev/null || { rm -f "$new"; echo "the launch agent file is not valid" >&2; return 1; }
    put_service "$new" || { echo "the launch agent file could not be written" >&2; return 1; }
    # Off since an `onebrowser stop`, it could not be started, also by an installation after an uninstall.
    launchctl enable "$(domain)/$LABEL" || true
    # launchd now and then refuses a start right after a stop, so it is asked a few times.
    for try in 1 2 3 4 5; do
      launchctl bootstrap "$(domain)" "$AGENT" && return 0
      sleep 1
    done
    return 1
  else
    HOME="$HOME_DIR" ONEBROWSER_REPO="$DATA" ONEBROWSER_DATA_DIR="$DATA" ONEBROWSER_CACHE_DIR="$CACHE" ONEBROWSER_LOG_DIR="$LOGS" ONEBROWSER_BACKUP_DIR="$DATA/backup" \
      nohup "$node" "$main" >>"$LOGS/daemon.log" 2>>"$LOGS/daemon.err.log" </dev/null &
    printf '%s\n' "$!" >"$PIDFILE" || return 1
  fi
}

# Answering means: the health page is there AND says it is the version just switched to, not the old one still up.
answers() {
  "$PREFIX/current/runtime/bin/node" -e '
    const [port, build, wait] = process.argv.slice(1);
    const until = Date.now() + Number(wait) * 1000;
    const look = async () => {
      try {
        const answer = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(2000) });
        if ((await answer.json()).build === build) process.exit(0);
      } catch {}
      if (Date.now() > until) process.exit(1);
      setTimeout(look, 250);
    };
    look();
  ' "$PORT" "$1" "${2:-$WAIT}"
}

if [ "$SERVICE" -eq 1 ] && [ "$OS" = Linux ]; then WHERE_LOGS="journalctl --user -u $LABEL"; else WHERE_LOGS="$LOGS"; fi

# The database is copied before another version gets to it (SQLite's own backup, checked): an older program can't be trusted with what a newer one has
# made of it. The copy carries the version that had the database, so that a run after one that broke off, or a step back, does not write over it.
DB="$DATA/onebrowser.sqlite"
copy_of() { printf '%s' "$DATA/before-update/onebrowser-from-$1.sqlite"; }
# The version that last answered, where a run was cut off after switching from it.
ANSWERED="$(readlink "$PREFIX/before" 2>/dev/null || true)"
# A run cut off during its wait may leave that mark beside a version that has served since. Where this one answers now, before anything is stopped, the
# mark is done with: one missed answer after the restart must not go back over what it has done since.
if [ "$PREVIOUS" = "versions/$ID" ] && [ -n "$ANSWERED" ] && [ "$ANSWERED" != "$PREVIOUS" ] && answers "$BUILD" 3; then
  rm -f "${PREFIX:?}/previous" && mv "$PREFIX/before" "$PREFIX/previous"
  ANSWERED=""
fi
# The same version once more after such a run, and it does not answer now: it is not known to have answered, so the way back is still the one that did, with its copy of the database. No new
# copy is taken then: what is there now is what the version that never answered has had.
RESUMED=0
if [ "$PREVIOUS" = "versions/$ID" ] && [ -n "$ANSWERED" ] && [ "$ANSWERED" != "$PREVIOUS" ] && [ -d "$PREFIX/$ANSWERED" ] && { [ -f "$(copy_of "${ANSWERED#versions/}")" ] || [ ! -f "$DB" ]; }; then
  PREVIOUS="$ANSWERED"
  RESUMED=1
fi
DB_COPY="$(copy_of "${PREVIOUS#versions/}")"
copy_database() {
  mkdir -p "$DATA/before-update" && chmod 700 "$DATA/before-update" || return 1
  "$DEST/runtime/bin/node" --no-warnings -e '
    const { DatabaseSync, backup } = require("node:sqlite");
    const fs = require("node:fs");
    const [from, to] = process.argv.slice(1);
    const partial = `${to}.partial`;
    (async () => {
      fs.rmSync(partial, { force: true });
      const db = new DatabaseSync(from);
      try { await backup(db, partial); } finally { db.close(); }
      const copy = new DatabaseSync(partial);
      try {
        copy.exec("PRAGMA journal_mode = DELETE");
        const verdict = copy.prepare("PRAGMA quick_check").get().quick_check;
        if (verdict !== "ok") throw new Error(`quick_check: ${verdict}`);
      } finally { copy.close(); }
      fs.chmodSync(partial, 0o600);
      fs.renameSync(partial, to);
    })().catch((error) => { fs.rmSync(partial, { force: true }); console.error(error.message); process.exit(1); });
  ' "$DB" "$DB_COPY"
}
# The newer database goes aside, whole; the copy takes its place.
ASIDE=""
sound() {
  "$DEST/runtime/bin/node" --no-warnings -e '
    const { DatabaseSync } = require("node:sqlite");
    const db = new DatabaseSync(process.argv[1], { readOnly: true });
    const verdict = db.prepare("PRAGMA quick_check").get().quick_check;
    db.close();
    if (verdict !== "ok") process.exit(1);
  ' "$1" 2>/dev/null
}
restore_database() {
  local part
  # The copy is whole beside the database, and checked, before anything is moved: where it can't be (a full disk), the database stays where it is.
  rm -f "${DB:?}.restoring"
  if ! { cp -p "$DB_COPY" "$DB.restoring" && sound "$DB.restoring"; }; then rm -f "${DB:?}.restoring"; return 1; fi
  ASIDE="$DATA/set-aside/$(date +%Y%m%d-%H%M%S)-$ID"
  mkdir -p "$ASIDE" && chmod 700 "$DATA/set-aside" "$ASIDE" || return 1
  for part in "" -wal -shm; do
    if [ -e "$DB$part" ]; then mv "$DB$part" "$ASIDE/" || return 1; fi
  done
  mv "$DB.restoring" "$DB"
}
build_of() { local build="${1##*-}"; printf '%s' "${build:0:7}"; }

STARTED_AT=$(date +%s)
stop_daemon
COPIED=0
if [ "$RESUMED" -eq 1 ]; then
  if [ -f "$DB_COPY" ]; then COPIED=1; fi
elif [ -f "$DB" ] && [ -n "$PREVIOUS" ] && [ "$PREVIOUS" != "versions/$ID" ]; then
  if ! copy_database; then
    start_daemon && answers "$(build_of "$PREVIOUS")" || die "the database could not be copied, and the version that was running does not start. Logs: $WHERE_LOGS"
    die "the database could not be copied ($DB), so nothing was switched; the version before is running again"
  fi
  COPIED=1
fi
# Noted before the switch: if this run is cut off, the next one still knows which version was running.
if [ -n "$PREVIOUS" ] && [ "$PREVIOUS" != "versions/$ID" ]; then rm -f "${PREFIX:?}/before" && ln -s "$PREVIOUS" "$PREFIX/before"; fi
switch_to "$ID" || die "the link to the new version could not be made; run this again"
if start_daemon && answers "$BUILD"; then
  MADE=""
  say "onebrowser $ID answers on port $PORT, $(($(date +%s) - STARTED_AT)) s after it was started"
else
  # The same version again: there is nothing to go back to, and nothing is taken away from an installation that worked before.
  [ "$PREVIOUS" != "versions/$ID" ] || die "it did not answer on port $PORT; the installed files and the service are left in place. Logs: $WHERE_LOGS"
  stop_daemon
  if [ -n "$PREVIOUS" ] && [ -d "$PREFIX/$PREVIOUS" ]; then
    OLD="${PREVIOUS#versions/}"
    NOTE=""
    if [ "$COPIED" -eq 1 ]; then
      restore_database || die "the new version did not answer, and the database could not be put back, so it stays as the new version left it. The copy from before is $DB_COPY. Nothing was started"
      # The way back to what the new version made of it: that version has to run, and the files are swapped with the daemon stopped. Nothing is deleted.
      if [ "$SERVICE" -ne 1 ]; then STOP="kill \$(cat \"$PIDFILE\")"; elif [ "$OS" = Darwin ]; then STOP="launchctl bootout $(domain)/$LABEL"; else STOP="systemctl --user stop $LABEL.service"; fi
      NOTE=$'\n'"The database is as it was before. What $ID made of it is in $ASIDE and is for $ID, not for an older version."
      NOTE="$NOTE To get it back: first run this setup again until $ID answers, then run the line below, then  bash \"$PREFIX/current/setup.sh\"  to start it."
      NOTE="$NOTE"$'\n'"  $STOP; sleep 10; to=\"$DATA/set-aside/replaced-\$(date +%s)\"; mkdir -p \"\$to\" && mv \"$DB\"* \"\$to\"/ && cp \"$ASIDE\"/onebrowser.sqlite* \"$DATA\"/"
    fi
    switch_to "$OLD" || die "the new version did not answer, and the link back could not be made.$NOTE"
    rm -f "${PREFIX:?}/before"
    start_daemon && answers "$(build_of "$OLD")" || die "the new version did not answer, and neither does the old one. Logs: $WHERE_LOGS$NOTE"
    die "the new version did not answer; $OLD is running again. Logs: $WHERE_LOGS$NOTE"
  fi
  if ours_agent; then rm -f "${AGENT:?}"; fi
  rm -f "${PREFIX:?}/current" "${PREFIX:?}/before"
  die "it did not answer on port $PORT. Logs: $WHERE_LOGS"
fi

# Of the database's copies these stay: the one just made, this version's own (what a step back had) and that of the version that last answered.
if [ "$COPIED" -eq 1 ]; then
  for copy in "$DATA/before-update"/onebrowser-from-*.sqlite; do
    [ -f "$copy" ] || continue
    case "$copy" in "$DB_COPY" | "$(copy_of "$ID")" | "$(copy_of "${ANSWERED#versions/}")") ;; *) rm -f "${copy:?}" ;; esac
  done
fi

# The version before stays, to go back to, also when this one is installed again; older ones go. One that is not as downloaded is never deleted: it is
# set aside, and where it is the version before, the way back leads to it there.
if [ -L "$PREFIX/before" ]; then rm -f "${PREFIX:?}/previous" && mv "$PREFIX/before" "$PREFIX/previous"; fi
KEEP="$(readlink "$PREFIX/previous" 2>/dev/null || true)"
if [ -n "$KEEP" ] || [ "$PREVIOUS" != "versions/$ID" ]; then
  for dir in "$PREFIX/versions"/*; do
    [ -d "$dir" ] || continue
    name="$(basename "$dir")"
    [ "$name" != "$ID" ] || continue
    if ! unchanged "$DEST/runtime/bin/node" "$dir"; then
      if ! set_aside "$dir" "$name"; then say "$dir is not as downloaded and could not be moved, so it stays where it is"; continue; fi
      if [ "versions/$name" = "$KEEP" ]; then rm -f "${PREFIX:?}/previous" && ln -s "set-aside/${ASIDE_AT##*/}" "$PREFIX/previous"; fi
    elif [ "versions/$name" != "$KEEP" ]; then
      rm -rf "${dir:?}"
    fi
  done
fi

# The command `onebrowser` and an app menu entry that open the page signed in. The program writes them, and only over its own.
ENTRIES="$PREFIX/current/app/scripts/open-page.mjs"
if [ -f "$ENTRIES" ]; then "$PREFIX/current/runtime/bin/node" "$ENTRIES" entries add "$HOME_DIR" "$PREFIX" "$CONFIG" "$(if [ "$SERVICE" -eq 1 ]; then printf '%s' "$AGENT"; else printf none; fi)" || say "The command and the app menu entry that open the page could not be made."; fi

if [ "$OPEN" -eq 1 ]; then
  # The page opens signed in (card NU3b): ask the daemon for a one-time code with the key, which is read from its file and shown to nobody. The address,
  # with the code behind the #, is handed to the browser on standard input, so neither is ever on a command line or the clipboard.
  CODE="$("$PREFIX/current/runtime/bin/node" -e '
    const [file, port] = process.argv.slice(1);
    const token = require("node:fs").readFileSync(file, "utf8").trim();
    fetch(`http://127.0.0.1:${port}/api/sign-in/code`, { method: "POST", headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(5000) })
      .then(async (answer) => { if (answer.status !== 201) process.exit(1); process.stdout.write((await answer.json()).code); })
      .catch(() => process.exit(1));
  ' "$TOKEN" "$PORT" 2>/dev/null || true)"
  case "$CODE" in *[!A-Za-z0-9_-]*) CODE="" ;; esac
  ADDRESS="http://127.0.0.1:$PORT/ui/"
  # The first time, the guide that adds onebrowser to Chrome (docs/chrome-guide.md); it leads on to the page itself, and can be passed over.
  if [ "$FIRST" -eq 1 ]; then ADDRESS="${ADDRESS}chrome.html"; fi
  BY_HAND="The page asks for a key. It is the one line in this file, to paste into the page: $TOKEN"
  if [ "$OS" = Darwin ]; then
    if [ -n "$CODE" ] && printf 'open location "%s#code=%s"\n' "$ADDRESS" "$CODE" | "${ONEBROWSER_SETUP_OPENER:-/usr/bin/osascript}" >/dev/null 2>&1; then
      say "The page is open in your browser."
    else
      say "$BY_HAND"
      open "$ADDRESS" || say "Open this in your browser: $ADDRESS"
    fi
  elif [ -z "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ]; then
    say "There is no desktop to open a browser on. The page is $ADDRESS on this computer."
    say "$BY_HAND"
  else
    # xdg-open takes what it opens on its command line, which other people on this computer can read. So it is given a file only you can read, which
    # sends the browser on; the file goes after the code has run out. Not in a hidden folder: some packaged browsers cannot read those.
    PAGE="$HOME_DIR/onebrowser-sign-in.html"
    # Without a whole desktop environment xdg-open runs the browser itself and ends only when that is closed: one still running after 5 s has opened
    # it. In a session of its own where setsid is there, so that closing this window doesn't close the browser.
    opens() {
      if command -v setsid >/dev/null 2>&1; then setsid "${ONEBROWSER_SETUP_OPENER:-xdg-open}" "$1" </dev/null >/dev/null 2>&1 & else "${ONEBROWSER_SETUP_OPENER:-xdg-open}" "$1" </dev/null >/dev/null 2>&1 & fi
      local opener=$! n=0
      while [ "$n" -lt 25 ]; do
        kill -0 "$opener" 2>/dev/null || { wait "$opener"; return; }
        sleep 0.2
        n=$((n + 1))
      done
    }
    if [ -n "$CODE" ] && (umask 077; rm -f "${PAGE:?}"; printf '<!doctype html><meta charset="utf-8"><title>onebrowser</title><script>location.replace("%s#code=%s")</script>\n' "$ADDRESS" "$CODE" >"$PAGE") &&
      opens "$PAGE"; then
      (sleep 60; rm -f "${PAGE:?}") >/dev/null 2>&1 &
      say "The page is opening in your browser."
    else
      rm -f "${PAGE:?}"
      say "$BY_HAND"
      opens "$ADDRESS" || say "Open this in your browser: $ADDRESS"
    fi
  fi
  if [ "$OS" = Linux ] && [ "$SERVICE" -eq 1 ] && [ "$(loginctl show-user "$(id -un)" -p Linger --value 2>/dev/null || true)" != yes ]; then say "To have it run before you log in (once):  loginctl enable-linger $(id -un)"; fi
fi

# At the first installation only: later the name may stand in what the other computers read.
if [ "$FIRST" -eq 1 ]; then
  CALLED="$(sed -n 's/^node: *\([a-z0-9-]*\).*$/\1/p' "$CONFIG")"
  if [ -n "$CALLED" ]; then
    say "This computer is called $CALLED beside your other ones."
    say "For another name, change it in the line \"node:\" of $CONFIG and run  bash \"$PREFIX/current/setup.sh\"  before you pair this computer."
  fi
fi
