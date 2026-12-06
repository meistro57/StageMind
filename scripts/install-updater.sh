#!/usr/bin/env bash
# Install the update manager's runtime layout.
#
# This does NOT install a service, enable a timer as root, or touch systemd's
# system manager. It prepares directories under an app root and prints the two
# commands you run yourself to schedule it (a --user timer, or cron). Anything
# that needs sudo is something you should type, not something a script does
# while you are reading the output.
#
# Usage: ./scripts/install-updater.sh [app-root]        (default: this checkout)

set -euo pipefail

ROOT="${1:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
ROOT="$(cd "$ROOT" && pwd)"

echo "Updater root: $ROOT"

# The running server must be a git checkout: updates are verified by commit and
# rolled back by commit, and neither means anything without one.
if ! git -C "$ROOT" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "refusing: $ROOT is not a git checkout, so an update could not be verified or rolled back." >&2
  echo "fix: run this from a clone of https://github.com/meistro57/StageMind.git," >&2
  echo "     e.g. git clone https://github.com/meistro57/StageMind.git \"$ROOT\"" >&2
  exit 1
fi

mkdir -p "$ROOT/queue" "$ROOT/releases"

# Private assets must survive every update. They are gitignored and live beside
# the releases, never inside one, so a release directory can be deleted whole.
for asset in .env narration; do
  if [ -e "$ROOT/$asset" ]; then
    echo "preserved: $ROOT/$asset"
  fi
done

# current -> the release that is actually serving. On first install it points at
# the tree you are standing in, so an update has something to fall back to.
#
# The first-install link must be ABSOLUTE. `ln -s "$(basename ROOT)" current`
# makes a link relative to its own directory -- for /srv/app it creates
# current -> app, resolving to /srv/app/app, which does not exist. It also exits
# 0, so a `||` fallback never fires: the guard would be testing whether ln
# failed, not whether the link resolves. (Kepler, 2026-12-05.)
if [ ! -e "$ROOT/current" ]; then
  # A link that exists but does not resolve also lands here (-e follows links),
  # so clear it first or ln fails with 'File exists' and the script continues
  # past a broken current. (Found while testing Kepler's fix, 2026-12-05.)
  if [ -L "$ROOT/current" ]; then
    rm -f "$ROOT/current"
  fi
  commit="$(git -C "$ROOT" rev-parse HEAD)"
  if [ -d "$ROOT/releases/$commit" ]; then
    ln -s "releases/$commit" "$ROOT/current"
  else
    ln -s "$ROOT" "$ROOT/current"
  fi
  # Verify the link resolves rather than assuming it does.
  if [ ! -e "$ROOT/current/" ]; then
    echo "refusing: created current -> $(readlink "$ROOT/current") but it does not resolve." >&2
    exit 1
  fi
  echo "created current -> $(readlink "$ROOT/current")"
else
  echo "current already points at $(readlink "$ROOT/current")"
fi

cat <<EOF

Directories ready. The updater is NOT scheduled: do that yourself so you can see
what runs and when.

  # every 30 seconds, as your own user (systemd)
  systemctl --user edit --force --full stagemind-updater.service <<'UNIT'
[Unit]
Description=StageMind update manager (single shot)

[Service]
Type=oneshot
WorkingDirectory=$ROOT
Environment=STAGEMIND_HEALTH_URL=http://127.0.0.1:3000/healthz
ExecStart=$(command -v node || echo /usr/bin/node) $ROOT/server/updater-cli.ts --root $ROOT
UNIT

  systemctl --user edit --force --full stagemind-updater.timer <<'UNIT'
[Unit]
Description=Consume a queued StageMind update

[Timer]
OnBootSec=1min
OnUnitActiveSec=30s
Unit=stagemind-updater.service

[Install]
WantedBy=timers.target
UNIT

  systemctl --user daemon-reload
  systemctl --user enable --now stagemind-updater.timer

To let the updater restart the service, point STAGEMIND_RESTART_CMD at a script
you wrote. It is intentionally unset here: without it, a tested candidate is left
staged and reported as not activated, rather than the updater guessing how to
restart whatever is running.

Nothing in this script used sudo, and nothing here can install code from a
source other than https://github.com/meistro57/StageMind.git.
EOF
