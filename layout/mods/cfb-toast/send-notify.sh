#!/bin/sh
# Send a macOS notification for a Herdr agent event using terminal-notifier
# (with SVG->PNG icon caching and click-to-focus) or osascript fallback.
# Usage:
#   send-notify.sh <title> <subtitle> <message> <group> <icon_svg_or_png> <focus_cmd> <terminal_id>
set -eu

TITLE="${1:-Herdr}"
SUBTITLE="${2:-}"
MESSAGE="${3:-}"
GROUP="${4:-herdr-agent}"
ICON_SRC="${5:-}"
FOCUS_CMD="${6:-agent.focus}"
TERM_ID="${7:-}"

APP_HOME="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
CACHE_DIR="$APP_HOME/data/cfb-toast-icons"

# Locate terminal-notifier (Homebrew on Apple Silicon / Intel / PATH)
TN=""
for cand in /opt/homebrew/bin/terminal-notifier /usr/local/bin/terminal-notifier "$(command -v terminal-notifier 2>/dev/null || true)"; do
  if [ -n "$cand" ] && [ -x "$cand" ]; then
    TN="$cand"
    break
  fi
done

# Locate herdr-app binary for click-to-focus
HERDR_BIN=""
for cand in "$HOME/.local/bin/herdr-app" /opt/homebrew/bin/herdr-app /usr/local/bin/herdr-app "$(command -v herdr-app 2>/dev/null || true)"; do
  if [ -n "$cand" ] && [ -x "$cand" ]; then
    HERDR_BIN="$cand"
    break
  fi
done

# Prepare cached PNG icon if ICON_SRC is provided
ICON_PNG=""
if [ -n "$ICON_SRC" ] && [ -f "$ICON_SRC" ]; then
  case "$ICON_SRC" in
    *.png|*.PNG|*.jpg|*.JPG|*.jpeg|*.JPEG)
      ICON_PNG="$ICON_SRC"
      ;;
    *.svg|*.SVG)
      mkdir -p "$CACHE_DIR"
      base=$(basename "$ICON_SRC" .svg)
      cached="$CACHE_DIR/$base.png"
      if [ ! -f "$cached" ] || [ "$ICON_SRC" -nt "$cached" ]; then
        tmp_dir=$(mktemp -d "${TMPDIR:-/tmp}/cfb-toast-icon.XXXXXX")
        # Normalize 1em SVGs onto a 128x128 dark rounded badge so icons render crisply in macOS notifications
        python3 - "$ICON_SRC" "$tmp_dir/$base.svg" <<'PY' 2>/dev/null || cp "$ICON_SRC" "$tmp_dir/$base.svg"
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
inner = m.group(1)
# Replace currentColor with white for monochrome glyph icons
inner = re.sub(r"currentColor", "#ffffff", inner, flags=re.I)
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
      [ -f "$cached" ] && ICON_PNG="$cached"
      ;;
  esac
fi

# Escape leading '[' for terminal-notifier
esc_leading_bracket() {
  case "$1" in
    \[*) printf '\\%s' "$1" ;;
    *) printf '%s' "$1" ;;
  esac
}

if [ -n "$TN" ]; then
  T_SAFE=$(esc_leading_bracket "$TITLE")
  S_SAFE=$(esc_leading_bracket "$SUBTITLE")
  M_SAFE=$(esc_leading_bracket "$MESSAGE")

  set -- -title "$T_SAFE" -message "$M_SAFE" -group "$GROUP" -activate "dev.herdr.app"
  [ -n "$S_SAFE" ] && set -- "$@" -subtitle "$S_SAFE"
  [ -n "$ICON_PNG" ] && set -- "$@" -contentImage "$ICON_PNG"

  if [ -n "$HERDR_BIN" ] && [ -n "$TERM_ID" ]; then
    # Sanitize terminal id (alphanumeric, slash, dash, underscore only)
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
  osascript - "$TITLE" "$SUBTITLE" "$MESSAGE" <<'APPLESCRIPT' >/dev/null 2>&1 &
on run argv
  set t to item 1 of argv
  set s to item 2 of argv
  set m to item 3 of argv
  if s is not "" then
    display notification m with title t subtitle s
  else
    display notification m with title t
  end if
end run
APPLESCRIPT
fi
