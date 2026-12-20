#!/bin/bash
# All Mixamo categories, one batch process each (memory is freed between them):
#   motion/batch-all.sh <out dir> [inbox dir]
cd "$(dirname "$0")/.."
OUT=${1:?out dir}
INBOX=${2:-"$HOME/Desktop/physical./Physical_AI_RL_IN_MINECRAFT-main./character_packs/power/mixamo_inbox/2026-11-30"}
LOG="$OUT.log"; : > "$LOG"
for c in emote talk idle idle_break dance turn locomotion; do
  /usr/bin/time -f "MAXRSS $c %M KB" node motion/batch.mjs "$OUT" "$INBOX/$c" 2>&1 | grep -v "MuJoCo version\|^$" >> "$LOG"
done
