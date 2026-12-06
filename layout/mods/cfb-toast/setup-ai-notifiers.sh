#!/bin/sh
# Build 3 dedicated macOS notification wrapper apps in ~/Applications/
# (Herdr-Claude.app, Herdr-Codex.app, Herdr-Antigravity.app) from Homebrew's
# terminal-notifier.app, each with its own Bundle ID and AI .icns icon.
# Safe to re-run whenever terminal-notifier or Herdr icons are updated.
set -eu

APP_HOME="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
ICONS_DIR="$APP_HOME/icons"
DEST_DIR="$HOME/Applications"
LSREGISTER="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"

# Locate installed terminal-notifier.app
SRC_APP=""
for cand in \
  /opt/homebrew/opt/terminal-notifier/terminal-notifier.app \
  /usr/local/opt/terminal-notifier/terminal-notifier.app \
  "$HOME/Applications/terminal-notifier.app" \
  /Applications/terminal-notifier.app; do
  if [ -d "$cand" ]; then
    SRC_APP="$cand"
    break
  fi
done

if [ -z "$SRC_APP" ]; then
  echo "找不到 terminal-notifier.app，請先安裝：brew install terminal-notifier" >&2
  exit 1
fi

mkdir -p "$DEST_DIR"

build_icns() {
  svg_src="$1"
  out_icns="$2"
  tmp_dir=$(mktemp -d "${TMPDIR:-/tmp}/cfb-icns.XXXXXX")
  trap 'rm -rf "$tmp_dir"' EXIT

  python3 - "$svg_src" "$tmp_dir/icon.svg" <<'PY'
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
# macOS Big Sur+ squircle safe padding (~10% inset on 1024px canvas)
wrapped = (
    '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 1024 1024">'
    '<rect x="96" y="96" width="832" height="832" rx="188" fill="#1c1d21"/>'
    f'<svg x="224" y="224" width="576" height="576" viewBox="{viewbox}">{inner}</svg>'
    '</svg>'
)
open(dst, "w", encoding="utf-8").write(wrapped)
PY

  qlmanage -t -s 1024 -o "$tmp_dir" "$tmp_dir/icon.svg" >/dev/null 2>&1
  base_png="$tmp_dir/icon.svg.png"
  if [ ! -f "$base_png" ]; then
    echo "SVG 轉 PNG 失敗：$svg_src" >&2
    rm -rf "$tmp_dir"
    return 1
  fi

  iconset="$tmp_dir/AppIcon.iconset"
  mkdir -p "$iconset"
  for sz in 16 32 128 256 512; do
    sips -z "$sz" "$sz" "$base_png" --out "$iconset/icon_${sz}x${sz}.png" >/dev/null 2>&1
    sz2=$((sz * 2))
    sips -z "$sz2" "$sz2" "$base_png" --out "$iconset/icon_${sz}x${sz}@2x.png" >/dev/null 2>&1
  done

  iconutil -c icns "$iconset" -o "$out_icns"
  rm -rf "$tmp_dir"
  trap - EXIT
}

build_app() {
  key="$1"
  app_name="$2"
  display_name="$3"
  bundle_id="$4"
  svg_file="$ICONS_DIR/$5"

  if [ ! -f "$svg_file" ]; then
    echo "  略過 $app_name（找不到 $svg_file）"
    return 0
  fi

  target="$DEST_DIR/$app_name.app"
  rm -rf "$target"
  cp -R "$SRC_APP" "$target"

  plist="$target/Contents/Info.plist"
  /usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier $bundle_id" "$plist"
  /usr/libexec/PlistBuddy -c "Set :CFBundleName $display_name" "$plist"
  /usr/libexec/PlistBuddy -c "Delete :CFBundleDisplayName" "$plist" >/dev/null 2>&1 || true
  /usr/libexec/PlistBuddy -c "Add :CFBundleDisplayName string $display_name" "$plist"
  /usr/libexec/PlistBuddy -c "Set :CFBundleIconFile AppIcon" "$plist"

  rm -f "$target/Contents/Resources/Terminal.icns"
  build_icns "$svg_file" "$target/Contents/Resources/AppIcon.icns"

  codesign --force --deep --sign - "$target" >/dev/null 2>&1
  [ -x "$LSREGISTER" ] && "$LSREGISTER" -f "$target" >/dev/null 2>&1 || true
  echo "  ✓ $target ($bundle_id)"
}

echo "== 建立 AI 專屬通知 App (${DEST_DIR})"
build_app claude "Herdr-Claude" "Herdr Claude" "dev.herdr.cfb-notify.claude" "claude.svg"
build_app codex "Herdr-Codex" "Herdr Codex" "dev.herdr.cfb-notify.codex" "codex.svg"
build_app antigravity "Herdr-Antigravity" "Herdr Antigravity" "dev.herdr.cfb-notify.antigravity" "antigravity.svg"
echo "完成。"
