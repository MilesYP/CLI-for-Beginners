#!/bin/sh
# Send a macOS notification for a Herdr agent event:
# - Uses dedicated AI wrapper apps in ~/Applications/Herdr-{Claude,Codex,Antigravity}.app
#   for left-side AI app icons, and renders the Space color badge as the right-side contentImage.
# - Falls back cleanly to Homebrew terminal-notifier (with AI PNG icon on right) or osascript.
#
# Usage:
#   send-notify.sh <space_name> <session_name> <status_msg> <ai_key> <ai_name> <group> \
#                  <ai_icon_src> <space_color> <space_mark> <focus_cmd> <terminal_id>
set -eu

SPACE_NAME="${1:-Herdr}"
SESSION_NAME="${2:-}"
STATUS_MSG="${3:-}"
AI_KEY="${4:-}"
AI_NAME="${5:-}"
GROUP="${6:-herdr-agent}"
AI_ICON_SRC="${7:-}"
SPACE_COLOR="${8:-#5b8def}"
SPACE_MARK="${9:-H}"
FOCUS_CMD="${10:-agent.focus}"
TERM_ID="${11:-}"

APP_HOME="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
CACHE_DIR="$APP_HOME/data/cfb-toast-icons"

# 1. Check for dedicated per-AI wrapper app (gives native left-side AI icon)
DEDICATED_BIN=""
case "$AI_KEY" in
  claude)
    [ -x "$HOME/Applications/Herdr-Claude.app/Contents/MacOS/terminal-notifier" ] && \
      DEDICATED_BIN="$HOME/Applications/Herdr-Claude.app/Contents/MacOS/terminal-notifier"
    ;;
  codex)
    [ -x "$HOME/Applications/Herdr-Codex.app/Contents/MacOS/terminal-notifier" ] && \
      DEDICATED_BIN="$HOME/Applications/Herdr-Codex.app/Contents/MacOS/terminal-notifier"
    ;;
  antigravity)
    [ -x "$HOME/Applications/Herdr-Antigravity.app/Contents/MacOS/terminal-notifier" ] && \
      DEDICATED_BIN="$HOME/Applications/Herdr-Antigravity.app/Contents/MacOS/terminal-notifier"
    ;;
esac

# 2. Fallback terminal-notifier binary
TN="$DEDICATED_BIN"
if [ -z "$TN" ]; then
  for cand in /opt/homebrew/bin/terminal-notifier /usr/local/bin/terminal-notifier "$(command -v terminal-notifier 2>/dev/null || true)"; do
    if [ -n "$cand" ] && [ -x "$cand" ]; then
      TN="$cand"
      break
    fi
  done
fi

# Locate herdr-app binary for click-to-focus
HERDR_BIN=""
for cand in "$HOME/.local/bin/herdr-app" /opt/homebrew/bin/herdr-app /usr/local/bin/herdr-app "$(command -v herdr-app 2>/dev/null || true)"; do
  if [ -n "$cand" ] && [ -x "$cand" ]; then
    HERDR_BIN="$cand"
    break
  fi
done

render_space_badge() {
  color="$1"
  mark="$2"
  mkdir -p "$CACHE_DIR"
  hash_id=$(python3 -c 'import hashlib,sys; print(hashlib.sha256((sys.argv[1]+"|"+sys.argv[2]).encode()).hexdigest()[:12])' "$color" "$mark" 2>/dev/null || echo "default")
  cached="$CACHE_DIR/space-$hash_id.png"
  if [ ! -f "$cached" ]; then
    tmp_dir=$(mktemp -d "${TMPDIR:-/tmp}/cfb-space-badge.XXXXXX")
    python3 - "$color" "$mark" "$tmp_dir/badge.svg" <<'PY' 2>/dev/null || true
import html, re, sys
color, mark, dst = sys.argv[1], sys.argv[2], sys.argv[3]
if not re.match(r"^#[0-9a-fA-F]{6}$", color):
    color = "#5b8def"
mark = (mark or "H")[:2]
esc = html.escape(mark)
# Adjust font size slightly for CJK / wide glyphs
is_ascii = all(ord(c) < 128 for c in mark)
fsize = 240 if is_ascii and len(mark) == 1 else 210
svg = (
    '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">'
    f'<rect width="512" height="512" rx="112" fill="{color}"/>'
    f'<text x="256" y="268" text-anchor="middle" dominant-baseline="central" '
    f'fill="#ffffff" font-family="-apple-system, BlinkMacSystemFont, PingFang TC, SF Pro Rounded, sans-serif" '
    f'font-size="{fsize}" font-weight="700">{esc}</text>'
    '</svg>'
)
open(dst, "w", encoding="utf-8").write(svg)
PY
    if [ -f "$tmp_dir/badge.svg" ] && command -v qlmanage >/dev/null 2>&1; then
      qlmanage -t -s 256 -o "$tmp_dir" "$tmp_dir/badge.svg" >/dev/null 2>&1 || true
      if [ -f "$tmp_dir/badge.svg.png" ]; then
        mv "$tmp_dir/badge.svg.png" "$cached"
      fi
    fi
    rm -rf "$tmp_dir"
  fi
  [ -f "$cached" ] && printf '%s' "$cached" || true
}

render_ai_icon() {
  src="$1"
  [ -n "$src" ] && [ -f "$src" ] || return 0
  case "$src" in
    *.png|*.PNG|*.jpg|*.JPG|*.jpeg|*.JPEG)
      printf '%s' "$src"
      return 0
      ;;
    *.svg|*.SVG)
      mkdir -p "$CACHE_DIR"
      base=$(basename "$src" .svg)
      cached="$CACHE_DIR/$base.png"
      if [ ! -f "$cached" ] || [ "$src" -nt "$cached" ]; then
        tmp_dir=$(mktemp -d "${TMPDIR:-/tmp}/cfb-toast-icon.XXXXXX")
        python3 - "$src" "$tmp_dir/$base.svg" <<'PY' 2>/dev/null || cp "$src" "$tmp_dir/$base.svg"
import re, sys
src, dst = sys.argv[1], sys.argv[2]
raw = open(src, "r", encoding="utf-8", errors="ignore").read()
m = re.search(r"<svg\b[^>]*>(.*)</svg>", raw, flags=re.S | re.I)
if not m:
    open(dst, "w", encoding="utf-8").write(raw)
    sys.exit(0)
tag = raw[:raw.find(">", raw.lower().find("<svg")) + 1]
vb = re.search(r'viewBox\s*=\s*["\']([^"\']+)["\']', tag, flags=re.I)
viewbox = vb.group(1) if vb else "0 0 24 24"
inner = re.sub(r"currentColor", "#ffffff", m.group(1), flags=re.I)
wrapped = (
    '<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 128 128">'
    '<rect width="128" height="128" rx="26" fill="#1c1d21"/>'
    f'<svg x="20" y="20" width="88" height="88" viewBox="{viewbox}">{inner}</svg>'
    '</svg>'
)
open(dst, "w", encoding="utf-8").write(wrapped)
PY
        if command -v qlmanage >/dev/null 2>&1; then
          qlmanage -t -s 256 -o "$tmp_dir" "$tmp_dir/$base.svg" >/dev/null 2>&1 || true
          if [ -f "$tmp_dir/$base.svg.png" ]; then
            mv "$tmp_dir/$base.svg.png" "$cached"
          fi
        fi
        rm -rf "$tmp_dir"
      fi
      [ -f "$cached" ] && printf '%s' "$cached" || true
      ;;
  esac
}

# Build right-side image & hierarchical message:
# Title (bold):   Space name (original, e.g. /ProjectHub)
# Message (thin): ┗▸ <Session name>
#                 <Status message>
RIGHT_IMG=""
FINAL_STATUS="$STATUS_MSG"
if [ -n "$DEDICATED_BIN" ]; then
  RIGHT_IMG=$(render_space_badge "$SPACE_COLOR" "$SPACE_MARK")
else
  RIGHT_IMG=$(render_ai_icon "$AI_ICON_SRC")
  [ -n "$AI_NAME" ] && FINAL_STATUS="$STATUS_MSG（$AI_NAME）"
fi

if [ -n "$SESSION_NAME" ]; then
  MESSAGE="┗▸ $SESSION_NAME
$FINAL_STATUS"
else
  MESSAGE="$FINAL_STATUS"
fi

esc_leading_bracket() {
  case "$1" in
    \[*) printf '\\%s' "$1" ;;
    *) printf '%s' "$1" ;;
  esac
}

if [ -n "$TN" ]; then
  T_SAFE=$(esc_leading_bracket "$SPACE_NAME")
  M_SAFE=$(esc_leading_bracket "$MESSAGE")

  set -- -title "$T_SAFE" -message "$M_SAFE" -group "$GROUP" -activate "dev.herdr.app"
  [ -n "$RIGHT_IMG" ] && set -- "$@" -contentImage "$RIGHT_IMG"

  if [ -n "$HERDR_BIN" ] && [ -n "$TERM_ID" ]; then
    SAFE_TERM=$(printf '%s' "$TERM_ID" | tr -cd 'A-Za-z0-9/_-')
    SAFE_CMD=$(printf '%s' "$FOCUS_CMD" | tr -cd 'A-Za-z0-9._-')
    if [ -n "$SAFE_TERM" ] && [ -n "$SAFE_CMD" ]; then
      EXEC_STR="open -b dev.herdr.app >/dev/null 2>&1 || true; '$HERDR_BIN' do '$SAFE_CMD' --terminal '$SAFE_TERM' >/dev/null 2>&1 || true"
      set -- "$@" -execute "$EXEC_STR"
    fi
  fi

  "$TN" "$@" >/dev/null 2>&1 &
  exit 0
fi

# Fallback: built-in macOS osascript
if command -v osascript >/dev/null 2>&1; then
  osascript - "$SPACE_NAME" "$MESSAGE" <<'APPLESCRIPT' >/dev/null 2>&1 &
on run argv
  set t to item 1 of argv
  set m to item 2 of argv
  display notification m with title t
end run
APPLESCRIPT
fi
