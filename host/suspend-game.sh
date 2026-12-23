#!/usr/bin/env bash
# Sunshine prep-cmd UNDO (disconnect): freeze a game + Steam — "quick resume" style.
#
# Usage: suspend-game.sh [steam_appid]
#
# State layout (all under /run/user/1000, tmpfs -> cleared on reboot):
#   sunshine-susp-steam.pids     Steam's PIDs. Shared; ALWAYS resumed on any connect.
#   sunshine-susp-<key>.pids     One file PER GAME (key = steam appid, or "focused"
#                                for a non-Steam app). This is what lets game A stay
#                                parked while you play game B.
#   sunshine-susp-last           The key parked most recently; a no-arg resume revives
#                                this one (so reconnecting to Desktop wakes what you
#                                were last playing).
#
# IMPORTANT: pause is wired ONLY into per-app prep-cmds, never global_prep_cmd.
# If both fired, two handlers would race over the same state files and processes
# would be stranded frozen. See CLAUDE.md §5.2.
export DISPLAY="${DISPLAY:-:0}"
export XAUTHORITY="${XAUTHORITY:-/run/user/$(id -u)/gdm/Xauthority}"
RUN=/run/user/$(id -u)
LOG=$RUN/sunshine-suspend.log
APPID="$1"
ts(){ date '+%F %T'; }
# -l is load-bearing: without it pstree truncates at 132 cols, splitting pids at
# the line break; a fragment ("2950") once matched Xorg's InputThread tid and the
# suspend SIGSTOPped the X server (kill on a tid stops the whole thread group).
tree_of(){ pstree -lp "$1" 2>/dev/null | grep -oP '\(\K[0-9]+'; }

# appid whose process tree contains $1 (maps a focused window back to its game)
appid_of_pid(){
  local target=$1 r id
  for r in $(pgrep -f 'AppId=[0-9]+' 2>/dev/null); do
    id=$(tr '\0' ' ' < "/proc/$r/cmdline" 2>/dev/null | grep -oP 'AppId=\K[0-9]+' | head -1)
    [ -z "$id" ] && continue
    if tree_of "$r" | grep -qx "$target"; then echo "$id"; return 0; fi
  done
  return 1
}

GAME_PIDS=""; KEY=""

# ---- identify the game -----------------------------------------------------
if [ -n "$APPID" ]; then
  for r in $(pgrep -f "AppId=${APPID}" 2>/dev/null); do GAME_PIDS="$GAME_PIDS $(tree_of "$r")"; done
  [ -n "$GAME_PIDS" ] && KEY="$APPID"
fi

if [ -z "$GAME_PIDS" ]; then
  # no appid (or that game isn't running): fall back to the focused window
  WID=$(xprop -root _NET_ACTIVE_WINDOW 2>/dev/null | grep -oE '0x[0-9a-fA-F]+' | head -1)
  if [ -n "$WID" ] && [ "$WID" != "0x0" ]; then
    FPID=$(xprop -id "$WID" _NET_WM_PID 2>/dev/null | grep -oE '[0-9]+$')
    FCOMM=$(ps -o comm= -p "$FPID" 2>/dev/null)
    case "$FCOMM" in
      xfdesktop|xfwm4|xfce4-panel|xfce4-session|Thunar|xfce4-termi*|xfsettingsd|"") ;;
      *)
        # prefer the real appid so the global/per-app views agree on one file
        if RESOLVED=$(appid_of_pid "$FPID"); then
          KEY="$RESOLVED"
          for r in $(pgrep -f "AppId=${RESOLVED}" 2>/dev/null); do GAME_PIDS="$GAME_PIDS $(tree_of "$r")"; done
        else
          KEY="focused"; GAME_PIDS="$(tree_of "$FPID")"
        fi
        ;;
    esac
  fi
fi

# ---- collect Steam (always) ------------------------------------------------
STEAM_PIDS=""
for s in $(pgrep -x steam 2>/dev/null); do STEAM_PIDS="$STEAM_PIDS $(tree_of "$s")"; done

# Steam's tree contains EVERY running game as a descendant. Subtract *all* game
# processes (not just this one) so the steam file holds only Steam-client PIDs.
# Otherwise suspending game A would freeze game B through Steam's tree, and
# resuming Steam would wake games that are meant to stay parked.
clean(){ printf '%s\n' $1 | grep -E '^[0-9]+$' | sort -un; }
ALL_GAME_PIDS=""
for r in $(pgrep -f 'AppId=[0-9]+' 2>/dev/null); do ALL_GAME_PIDS="$ALL_GAME_PIDS $(tree_of "$r")"; done
ALL_GAME_PIDS=$(clean "$ALL_GAME_PIDS")
GAME_PIDS=$(clean "$GAME_PIDS")
STEAM_PIDS=$(clean "$STEAM_PIDS")
# NOTE: do NOT use `comm` here. comm needs LEXICALLY sorted input, but these lists
# are numerically sorted (sort -un), so comm silently fails to subtract anything —
# which leaves game PIDs in the steam file and breaks per-game quick resume.
# grep -vxF is order-independent.
if [ -n "$ALL_GAME_PIDS" ]; then
  STEAM_PIDS=$(printf '%s\n' "$STEAM_PIDS" | grep -vxF -f <(printf '%s\n' "$ALL_GAME_PIDS") || true)
fi

# never freeze ourselves, our parent, or sunshine
KEEP=$(printf '%s\n' $$ $PPID $(pgrep -x sunshine 2>/dev/null) | sort -un)
GAME_PIDS=$(printf '%s\n' "$GAME_PIDS" | grep -vxF -f <(printf '%s\n' "$KEEP") || true)
STEAM_PIDS=$(printf '%s\n' "$STEAM_PIDS" | grep -vxF -f <(printf '%s\n' "$KEEP") || true)

if [ -z "$GAME_PIDS" ] && [ -z "$STEAM_PIDS" ]; then
  echo "$(ts) nothing to suspend (appid='${APPID:-}')" >>"$LOG"; exit 0
fi

# ---- persist + freeze ------------------------------------------------------
merge_write(){ # $1=file  $2=pids
  local f=$1 p=$2
  [ -z "$p" ] && return
  if [ -f "$f" ]; then p=$(printf '%s\n%s\n' "$(cat "$f")" "$p" | grep -E '^[0-9]+$' | sort -un); fi
  printf '%s\n' "$p" > "$f"
}
[ -n "$STEAM_PIDS" ] && merge_write "$RUN/sunshine-susp-steam.pids" "$STEAM_PIDS"
if [ -n "$GAME_PIDS" ]; then
  merge_write "$RUN/sunshine-susp-${KEY}.pids" "$GAME_PIDS"
  printf '%s\n' "$KEY" > "$RUN/sunshine-susp-last"
fi

# children first so a forking child can't escape
[ -n "$GAME_PIDS" ]  && kill -STOP $(printf '%s\n' "$GAME_PIDS"  | tac) 2>/dev/null
[ -n "$STEAM_PIDS" ] && kill -STOP $(printf '%s\n' "$STEAM_PIDS" | tac) 2>/dev/null

# ---- unmap the game's windows (X presentation wedge fix, 2026-08-08) -------
# A SIGSTOPped fullscreen window can leave the NVIDIA driver's page-flip chain
# waiting on a buffer the frozen game will never present again — the ENTIRE X
# screen then stops updating (stale frame on the stream; even fresh windows
# never appear) until the window is unmapped or the game thawed. Cyberpunk hit
# this deterministically; lighter games' windows drop away on freeze so they
# never did. So: after freezing, unmap every viewable window of this game and
# record the ids in sunshine-susp-<key>.wins; resume-game.sh remaps them.
# Best-effort by design — an X hiccup must never fail a suspend. Ids are
# decimal (merge_write filters non-numeric lines).
if [ -n "$GAME_PIDS" ] && [ -n "$KEY" ] && [ "$KEY" != "focused" ]; then
  WINS=""
  for wid in $(timeout 3 xdotool search --class "steam_app_${KEY}" 2>/dev/null); do
    if timeout 3 xwininfo -id "$wid" 2>/dev/null | grep -q 'Map State: IsViewable'; then
      timeout 3 xdotool windowunmap "$wid" 2>/dev/null && WINS="$WINS $wid"
    fi
  done
  if [ -n "$WINS" ]; then
    merge_write "$RUN/sunshine-susp-${KEY}.wins" "$(printf '%s\n' $WINS)"
    echo "$(ts) unmapped windows for $KEY:$WINS" >>"$LOG"
  fi
fi

echo "$(ts) SUSPENDED key=${KEY:-<none>} game=$(printf '%s\n' "$GAME_PIDS" | grep -c '[0-9]') steam=$(printf '%s\n' "$STEAM_PIDS" | grep -c '[0-9]') pids" >>"$LOG"
exit 0
