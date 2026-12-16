#!/usr/bin/env bash
set -euo pipefail

URL_DEFAULT="http://127.0.0.1:3000/stage"
PROFILE_DEFAULT="${XDG_STATE_HOME:-$HOME/.local/state}/stagemind/kiosk-profile"
BROWSER_DEFAULT=""

usage() {
  cat <<'TXT'
Usage: scripts/stage-kiosk.sh [options]

Optional Linux/Pop!_OS kiosk launcher for the audience stage. Normal browser
mode remains available; this script changes nothing globally.

Options:
  --browser PATH           Browser binary (default: STAGEMIND_KIOSK_BROWSER or
                           chromium / chromium-browser / google-chrome)
  --url URL                Loopback stage URL (default: http://127.0.0.1:3000/stage)
  --profile DIR            Dedicated profile directory
  --window-position X,Y    Place the kiosk window, in pixels
  --window-size W,H        Kiosk window size, in pixels
  --dry-run                Print the exact argv and exit without launching
  --help                   Show this help

Exit: Alt+F4 closes the kiosk browser. The script does not install services,
change browser defaults, disable security features, or run anything as root.
TXT
}

BROWSER="${STAGEMIND_KIOSK_BROWSER:-$BROWSER_DEFAULT}"
URL="${STAGEMIND_STAGE_URL:-$URL_DEFAULT}"
PROFILE="${STAGEMIND_KIOSK_PROFILE:-$PROFILE_DEFAULT}"
POSITION=""
SIZE=""
DRY_RUN=0

while [ $# -gt 0 ]; do
  case "$1" in
    --help|-h) usage; exit 0 ;;
    --browser) [ $# -ge 2 ] || { echo "refusing: --browser needs a value" >&2; exit 2; }; BROWSER="$2"; shift 2 ;;
    --url) [ $# -ge 2 ] || { echo "refusing: --url needs a value" >&2; exit 2; }; URL="$2"; shift 2 ;;
    --profile) [ $# -ge 2 ] || { echo "refusing: --profile needs a value" >&2; exit 2; }; PROFILE="$2"; shift 2 ;;
    --window-position) [ $# -ge 2 ] || { echo "refusing: --window-position needs a value" >&2; exit 2; }; POSITION="$2"; shift 2 ;;
    --window-size) [ $# -ge 2 ] || { echo "refusing: --window-size needs a value" >&2; exit 2; }; SIZE="$2"; shift 2 ;;
    --dry-run) DRY_RUN=1; shift ;;
    *) echo "refusing: unknown argument: $1" >&2; exit 2 ;;
  esac
done

node -e '
  const url = process.argv[1];
  let parsed;
  try { parsed = new URL(url); } catch { console.error("refusing: --url is not a valid URL"); process.exit(2); }
  const loopback = parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "[::1]";
  if (parsed.protocol !== "http:" || !loopback) {
    console.error("refusing: the kiosk URL must be plain HTTP on loopback");
    process.exit(2);
  }
  if (parsed.pathname !== "/stage" && parsed.pathname !== "/stage/") {
    console.error("refusing: the kiosk URL must point at /stage");
    process.exit(2);
  }
' "$URL"

if [ -n "$POSITION" ] && ! printf '%s' "$POSITION" | grep -Eq '^-?[0-9]+,-?[0-9]+$'; then
  echo "refusing: --window-position must be X,Y with integers" >&2
  exit 2
fi
if [ -n "$SIZE" ] && ! printf '%s' "$SIZE" | grep -Eq '^[0-9]+x[0-9]+$'; then
  echo "refusing: --window-size must be WxH with integers" >&2
  exit 2
fi

if [ -z "$BROWSER" ]; then
  for candidate in chromium chromium-browser google-chrome google-chrome-stable; do
    if command -v "$candidate" >/dev/null 2>&1; then BROWSER="$(command -v "$candidate")"; break; fi
  done
fi
if [ -z "$BROWSER" ]; then
  echo "refusing: no Chromium/Chrome binary found; pass --browser or set STAGEMIND_KIOSK_BROWSER" >&2
  exit 2
fi
if [ ! -x "$BROWSER" ]; then
  echo "refusing: browser is not executable: $BROWSER" >&2
  exit 2
fi

mkdir -p "$PROFILE"

ARGS=(
  --kiosk
  --app="$URL"
  --user-data-dir="$PROFILE"
  --site-per-process
  --enable-features=IsolateSandboxedIframes
  --no-first-run
  --no-default-browser-check
  --disable-session-crashed-bubble
  --disable-infobars
  --overscroll-history-navigation=0
)
[ -n "$POSITION" ] && ARGS+=(--window-position="$POSITION")
[ -n "$SIZE" ] && ARGS+=(--window-size="$SIZE")

if [ "$DRY_RUN" = "1" ]; then
  printf '%s\n' "$BROWSER" "${ARGS[@]}"
  exit 0
fi

exec "$BROWSER" "${ARGS[@]}"
