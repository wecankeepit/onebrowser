#!/bin/bash
# Card O1 (contract proposals/home-fetch.md 9.4): makes the Linux node's OCR: a venv with the pinned packages and the three model files, nothing system-wide.
#
#   scripts/ocr-setup-linux.sh [--home PATH] [--python PATH]
#
# --home    where it goes (default $ONEBROWSER_OCR_HOME, else ~/.local/share/onebrowser/ocr)
# --python  the interpreter to make the venv from (default python3); its major.minor must be the one scripts/ocr-linux-pins.txt names
#
# What it does, in order: reads the pins; fetches each model by URL into <home>/models and checks its size and sha256 (a mismatch refuses and removes the
# file); makes <home> as a venv; `pip install --no-deps --only-binary=:all:` of the pinned list; writes <home>/ocr-setup.json last. That file is "set up":
# without it scripts/ocr exits 3. Run again it checks the same things and does only what is missing; with the marker for these same pins it does nothing.
# The network is used here only: scripts/ocr never opens a socket. poppler (pdftoppm, pdfinfo) is a system package this does not install; it is checked for.
set -u
here="$(cd "$(dirname "$0")" && pwd)"
pins="${ONEBROWSER_OCR_PINS:-$here/ocr-linux-pins.txt}"
os="${ONEBROWSER_OCR_OS:-$(uname -s)}"
home="${ONEBROWSER_OCR_HOME:-$HOME/.local/share/onebrowser/ocr}"
python="python3"

while [ $# -gt 0 ]; do
  case "$1" in
    --home) home="${2:?--home needs a path}"; shift 2 ;;
    --python) python="${2:?--python needs a path}"; shift 2 ;;
    *) echo "usage: ocr-setup-linux.sh [--home PATH] [--python PATH]" >&2; exit 2 ;;
  esac
done
refuse() { echo "ocr-setup: refused: $*" >&2; exit 1; }
# sha256sum on Linux; shasum where that is all there is (a Mac, for the tests)
sha256() { if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }

[ "$os" = "Linux" ] || refuse "this is for Linux (this is $os); the Mac's OCR is Apple Vision and needs no setup"
[ -f "$pins" ] || refuse "the pins file is missing: $pins"
if grep -v '^[[:space:]]*#' "$pins" | grep -qw 'UNSET'; then refuse "the pins file still has UNSET values: $pins"; fi

want_python="" ; pips=() ; models=() ; params=() ; threads_param=""
while IFS= read -r line || [ -n "$line" ]; do
  line="${line%%#*}"
  # shellcheck disable=SC2086
  set -- $line
  [ $# -gt 0 ] || continue
  case "$1" in
    python) want_python="${2:-}" ;;
    pip) pips+=("${2:-}") ;;
    model) [ $# -eq 5 ] || refuse "a model line needs file, sha256, bytes and url: $line"; models+=("$2 $3 $4 $5") ;;
    param) [ $# -eq 3 ] || refuse "a param line needs a key and a value: $line"; params+=("$2 $3") ;;
    threads_param) threads_param="${2:-}" ;;
    *) refuse "an unknown pins line: $1" ;;
  esac
done < "$pins"
[ -n "$want_python" ] || refuse "the pins name no python"
[ "${#models[@]}" -gt 0 ] || refuse "the pins name no model"
for name in ${pips[@]+"${pips[@]}"}; do case "$name" in [A-Za-z0-9._-]*==[A-Za-z0-9._+-]*) ;; *) refuse "a pip pin is name==version: $name" ;; esac; done

command -v "$python" >/dev/null 2>&1 || refuse "no $python on this machine"
have_python="$("$python" -c 'import sys; print("%d.%d" % sys.version_info[:2])' 2>/dev/null)" || refuse "$python does not run"
[ "$have_python" = "$want_python" ] || refuse "the pins are for python $want_python and $python is $have_python"
"$python" -c 'import venv, ensurepip' 2>/dev/null || refuse "$python has no venv or ensurepip module (a python3-venv package on some systems)"
for tool in curl pdftoppm pdfinfo; do command -v "$tool" >/dev/null 2>&1 || refuse "$tool is not installed (poppler-utils or curl, a system package this does not install)"; done
command -v sha256sum >/dev/null 2>&1 || command -v shasum >/dev/null 2>&1 || refuse "neither sha256sum nor shasum is installed"

pins_sum="$(sha256 "$pins")"
if [ -f "$home/ocr-setup.json" ] && grep -q "\"pins_sha256\": \"$pins_sum\"" "$home/ocr-setup.json" && [ -x "$home/bin/python" ]; then
  echo "ocr-setup: already set up at $home (these pins)"
  exit 0
fi

mkdir -p "$home/models" || refuse "cannot make $home"
rm -f "$home/ocr-setup.json"

for entry in "${models[@]}"; do
  set -- $entry
  file="$1"; sum="$2"; size="$3"; url="$4"
  case "$file" in */*|"") refuse "a model file name has no path in it: $file" ;; esac
  target="$home/models/$file"
  if [ -f "$target" ] && [ "$(sha256 "$target")" = "$sum" ]; then echo "ocr-setup: $file present"; continue; fi
  echo "ocr-setup: fetching $file ($size bytes)"
  curl -fsSL --proto '=https,file' --max-time 900 -o "$target.part" "$url" || { rm -f "$target.part"; refuse "$file could not be fetched"; }
  got="$(sha256 "$target.part")"
  gotsize="$(wc -c < "$target.part" | tr -d ' ')"
  if [ "$got" != "$sum" ] || [ "$gotsize" != "$size" ]; then rm -f "$target.part"; refuse "$file does not match its pin (sha256 or size differs)"; fi
  mv -f "$target.part" "$target"
done

[ -x "$home/bin/python" ] || "$python" -m venv "$home" || refuse "the venv could not be made at $home"
if [ "${#pips[@]}" -gt 0 ]; then
  "$home/bin/python" -m pip install --quiet --no-input --no-deps --only-binary=:all: --disable-pip-version-check "${pips[@]}" || refuse "pip could not install the pinned packages"
fi

# The marker, last: the venv python writes it, so the pins' values are in it as data. `@models` is this home's model folder.
"$home/bin/python" - "$home" "$pins_sum" "$threads_param" ${params[@]+"${params[@]}"} <<'PY' || refuse "the setup marker could not be written"
import json, os, sys, time
home, pins_sum, threads_param, *pairs = sys.argv[1:]
params = {}
for pair in pairs:
    key, value = pair.split(" ", 1)
    value = os.path.join(home, "models") if value == "@models" else value
    params[key] = int(value) if value.isdigit() else value
marker = {"engine": "rapidocr-ppocrv5-mobile", "pins_sha256": pins_sum, "params": params, "threads_param": threads_param or None, "set_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}
tmp = os.path.join(home, "ocr-setup.json.part")
with open(tmp, "w", encoding="utf-8") as handle:
    json.dump(marker, handle, indent=2)
    handle.write("\n")
os.replace(tmp, os.path.join(home, "ocr-setup.json"))
PY
echo "ocr-setup: ready at $home"
