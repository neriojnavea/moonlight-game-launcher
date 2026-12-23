#!/usr/bin/env bash
# Sunshine prep-cmd DO (connect): unfreeze Steam + ONE game — "quick resume" style.
#
# Usage: resume-game.sh [steam_appid]
#
#   with appid : resume Steam + that game. Every OTHER parked game stays frozen.
#   no appid   : resume Steam + whichever game was parked most recently
#                (sunshine-susp-last), so reconnecting to Desktop wakes what you
#                were last playing.
#
# Steam is always resumed — it is shared, and leaving it frozen would break the
# session for every game.
RUN=/run/user/$(id -u)
LOG=$RUN/sunshine-suspend.log
APPID="$1"
ts(){ date '+%F %T'; }

rm -f "$RUN/sunshine-suspend.pending" 2>/dev/null   # legacy marker, harmless

resumed_game=""

# ---- Steam: always ---------------------------------------------------------
S=$RUN/sunshine-susp-steam.pids
if [ -f "$S" ]; then
  kill -CONT $(cat "$S") 2>/dev/null
  rm -f "$S"
fi

# ---- pick which game to revive --------------------------------------------
KEY="$APPID"
if [ -z "$KEY" ] && [ -f "$RUN/sunshine-susp-last" ]; then
  KEY=$(cat "$RUN/sunshine-susp-last" 2>/dev/null)
fi

if [ -n "$KEY" ]; then
  F=$RUN/sunshine-susp-${KEY}.pids
  if [ -f "$F" ]; then
    kill -CONT $(cat "$F") 2>/dev/null
    rm -f "$F"
    resumed_game="$KEY"
  fi
  # Remap windows suspend-game.sh unmapped (X presentation wedge fix — see the
  # matching block there). After CONT so the live game handles the map/expose
  # events itself. Best-effort: dead ids just make xdotool grumble harmlessly.
  W=$RUN/sunshine-susp-${KEY}.wins
  if [ -f "$W" ]; then
    export DISPLAY="${DISPLAY:-:0}"
    export XAUTHORITY="${XAUTHORITY:-/run/user/$(id -u)/gdm/Xauthority}"
    while read -r wid; do
      [ -n "$wid" ] && timeout 3 xdotool windowmap "$wid" 2>/dev/null
    done < "$W"
    rm -f "$W"
  fi
fi

# clear the "last" pointer only if it's the one we just revived
if [ -f "$RUN/sunshine-susp-last" ] && [ "$(cat "$RUN/sunshine-susp-last")" = "$resumed_game" ]; then
  rm -f "$RUN/sunshine-susp-last"
fi

still=$(ls "$RUN"/sunshine-susp-*.pids 2>/dev/null | grep -v 'susp-steam' | wc -l)
echo "$(ts) RESUMED steam + game=${resumed_game:-<none>} (still parked: $still)" >>"$LOG"
exit 0
