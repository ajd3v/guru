#!/usr/bin/env bash
#
# Notice when the site or its model provider goes down, and say so once.
#
# Two failures in a row count as an outage, so a deploy or one slow reply stays quiet. One
# message when it starts and one when it ends. Find still works while the provider is down.
#
# INSTALL (on the deploy box, one-time, after GURU_ALERT is set in ~/.guru-backup.env):
#   install -m755 watch.sh /home/deploy/watch-guru.sh
#   install -m644 provider-check.mjs /home/deploy/
#   (crontab -l 2>/dev/null; echo '*/5 * * * * /home/deploy/watch-guru.sh >> /home/deploy/backups/guru-watch.log 2>&1') | crontab -
set -uo pipefail
BACKUP_ENV="${GURU_BACKUP_ENV:-$HOME/.guru-backup.env}"
[ -f "$BACKUP_ENV" ] && . "$BACKUP_ENV"
URL="${GURU_HEALTH_URL:-https://guru.alanj.dev/}"
STATE="${GURU_WATCH_STATE:-$HOME/.guru-watch-state}"
HERE=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)

problem=""
if ! curl --fail --silent --location --max-time 20 "$URL" -o /dev/null; then
  problem="$URL is not answering"
else
  APP="${GURU_CONTAINER:-$(docker ps --filter name=guru- --format '{{.Names}}' | head -1)}"
  # The key stays in the container. Only the reason comes back.
  reason=$(docker exec -i "$APP" node --input-type=module < "$HERE/provider-check.mjs" 2>/dev/null) ||
    problem="Ask is not working, ${reason:-the provider check could not run}"
fi

failures=$(cat "$STATE" 2>/dev/null || echo 0)
[[ "$failures" =~ ^[0-9]+$ ]] || failures=0
now=0
if [ -n "$problem" ]; then
  echo "$(date -u) $problem"
  now=$((failures + 1))
  # An alert that did not go out is tried again on the next run.
  if [ "$now" -eq 2 ]; then "${GURU_ALERT:-false}" "guru is down. $problem." || now=1; fi
elif [ "$failures" -ge 2 ]; then
  echo "$(date -u) back"
  "${GURU_ALERT:-false}" "guru is back. The site and its model provider answer again." || now=$failures
fi
echo "$now" > "$STATE"
