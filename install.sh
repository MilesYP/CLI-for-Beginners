#!/bin/sh
# 把 CLI for Beginners 的 mods 與 layout 裝進 Herdr（~/.config/herdr-app），並接上 Claude 與 agy 用量快取。
# 可重複執行：已安裝的同名 mod／layout 會先備份到 backups/<時間>/ 再更新，只保留最近 2 份備份。
# 不會動到 Herdr 內建的 layout 與 mod，也不會改 keys.json。
#   sh install.sh            安裝或更新
#   sh install.sh --no-statusline   不碰 ~/.claude/statusline-cat.sh 與 ~/.config/ai-statusline/statusline.sh
#   sh install.sh --permission-only   只更新權限判定腳本與 Codex 狀態列提供者
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
APP="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
STAMP=$(date +%Y%m%d-%H%M%S)
BACKUP="$HERE/backups/$STAMP"
MODS="cfb-sidebar cfb-tabs cfb-usage cfb-todos cfb-plans cfb-files cfb-preview cfb-status cfb-changes cfb-toast cfb-restore"
LAYOUT=cli-for-beginners
STATUSLINE="$HOME/.claude/statusline-cat.sh"
CACHE_SCRIPT="$HOME/.claude/herdr-usage-cache.sh"
MARK="# herdr-setup: usage cache"
AGY_STATUSLINE="$HOME/.config/ai-statusline/statusline.sh"
AGY_CACHE_SCRIPT="$HOME/.gemini/antigravity-cli/herdr-usage-cache.sh"
AGY_MARK="# herdr-setup: agy usage cache"

[ -d "$APP/mods" ] && [ -d "$APP/layouts" ] || { echo "找不到 Herdr 設定資料夾：${APP}（先開過一次 Herdr）" >&2; exit 1; }

backup() { # $1 = 要備份的路徑
  [ -e "$1" ] || return 0
  mkdir -p "$BACKUP"
  cp -R "$1" "$BACKUP/"
  echo "  已備份 $(basename "$1") → backups/$STAMP/"
}

install_statusline_file() {
  src="$1"
  dst="$2"
  target="$HOME/.config/ai-statusline/$dst"
  backup "$target"
  cp "$HERE/cli/$src" "$target.tmp"
  chmod +x "$target.tmp"
  mv "$target.tmp" "$target"
}

install_permission_scripts() {
  mkdir -p "$HOME/.config/ai-statusline"
  install_statusline_file permission_mode.py permission_mode.py
  install_statusline_file permission-guard.py permission-guard.py
  install_statusline_file codex_statusline.py codex_statusline.py
}

if [ "${1:-}" = "--permission-only" ]; then
  install_permission_scripts
  exit 0
fi

if [ "${1:-}" = "--codex-preview-only" ]; then
  [ ! -e "$APP/programs.json" ] || cmp -s "$HERE/cli/programs.json" "$APP/programs.json" || {
    echo "已有其他 programs.json，請先合併 Codex 啟動設定。" >&2
    exit 1
  }
  cp "$HERE/cli/programs.json" "$APP/programs.json"
  exit 0
fi

echo "== 安裝 mods"
for m in $MODS; do
  backup "$APP/mods/$m"
  rm -rf "$APP/mods/$m.tmp"
  cp -R "$HERE/layout/mods/$m" "$APP/mods/$m.tmp"
  rm -rf "$APP/mods/$m"
  mv "$APP/mods/$m.tmp" "$APP/mods/$m"
  echo "  $m"
done

echo "== 安裝 layout"
backup "$APP/layouts/$LAYOUT.json"
cp "$HERE/layout/layouts/$LAYOUT.json" "$APP/layouts/$LAYOUT.json"
echo "  $LAYOUT"

if [ "${1:-}" != "--no-statusline" ]; then
  echo "== 三套 CLI 共用狀態列與權限守門員 (~/.config/ai-statusline)"
  install_permission_scripts
  install_statusline_file ai-statusline.sh statusline.sh
  install_statusline_file palette.json palette.json
  backup "$HOME/.claude/settings.json"
  backup "$HOME/.codex/config.toml"
  python3 "$HOME/.config/ai-statusline/permission-guard.py" connect "$HERE/cli" >/dev/null 2>&1 || true
  echo "  ~/.config/ai-statusline/ (statusline.sh, palette.json, codex_statusline.py, permission-guard.py)"
  echo "  已連接三套 CLI 權限開關 Hook（預設：🔒 每次都問）與 Codex 深色複製標色設定"

  echo "== Claude 用量快取"
  mkdir -p "$HOME/.claude"
  cp "$HERE/cli/claude-usage-cache.sh" "$CACHE_SCRIPT"
  echo "  $CACHE_SCRIPT"
  if [ ! -f "$STATUSLINE" ]; then
    echo "  找不到 $STATUSLINE，略過（共用狀態列 statusline.sh 已內建呼叫 herdr-usage-cache.sh）"
  elif grep -q "$MARK" "$STATUSLINE"; then
    echo "  狀態列已接上，不重複追加"
  else
    backup "$STATUSLINE"
    # 原檔結尾沒有換行時先補一個，確保追加的是獨立兩行（移除時刪這兩行即還原）
    [ "$(tail -c 1 "$STATUSLINE" | od -An -c | tr -d ' ')" = '\n' ] || printf '\n' >> "$STATUSLINE"
    printf '%s\nprintf %s "$input" | sh "$HOME/.claude/herdr-usage-cache.sh" >/dev/null 2>&1 || true\n' "$MARK" "'%s'" >> "$STATUSLINE"
    echo "  已在 statusline-cat.sh 結尾追加一行（狀態列顯示不變）"
  fi

  echo "== Antigravity（agy）狀態列、標題與用量快取"
  if [ ! -d "$HOME/.gemini/antigravity-cli" ]; then
    echo "  找不到 ~/.gemini/antigravity-cli，略過（Gemini 用量不會顯示）"
  else
    cp "$HERE/cli/agy-usage-cache.sh" "$AGY_CACHE_SCRIPT.tmp"
    cp "$HERE/cli/agy-statusline.sh" "$HOME/.gemini/antigravity-cli/statusline.sh.tmp"
    cp "$HERE/cli/agy-title.sh" "$HOME/.gemini/antigravity-cli/title.sh.tmp"
    chmod +x "$HOME/.gemini/antigravity-cli/statusline.sh.tmp" "$HOME/.gemini/antigravity-cli/title.sh.tmp" "$AGY_CACHE_SCRIPT.tmp" 2>/dev/null || true
    mv "$AGY_CACHE_SCRIPT.tmp" "$AGY_CACHE_SCRIPT"
    mv "$HOME/.gemini/antigravity-cli/statusline.sh.tmp" "$HOME/.gemini/antigravity-cli/statusline.sh"
    mv "$HOME/.gemini/antigravity-cli/title.sh.tmp" "$HOME/.gemini/antigravity-cli/title.sh"
    echo "  $AGY_CACHE_SCRIPT (+ statusline.sh, title.sh)"
    if [ ! -f "$AGY_STATUSLINE" ]; then
      echo "  找不到 $AGY_STATUSLINE（三套 CLI 共用狀態列），略過（Gemini 用量不會顯示）"
    elif grep -q "$AGY_MARK" "$AGY_STATUSLINE"; then
      echo "  狀態列已接上，不重複追加"
    else
      backup "$AGY_STATUSLINE"
      [ "$(tail -c 1 "$AGY_STATUSLINE" | od -An -c | tr -d ' ')" = '\n' ] || printf '\n' >> "$AGY_STATUSLINE"
      # 只在 agy 呼叫（參數 agy）時寫快取；放在結尾，狀態列文字已先輸出，顯示不變
      printf '%s\n[ "${1-}" = agy ] && printf %s "$input" | sh "$HOME/.gemini/antigravity-cli/herdr-usage-cache.sh" >/dev/null 2>&1 || true\n' "$AGY_MARK" "'%s'" >> "$AGY_STATUSLINE"
      echo "  已在共用狀態列結尾追加一行（只在 agy 呼叫時執行，狀態列顯示不變）"
    fi
  fi
fi

# 只保留最近 2 份備份（歷史打包檔等其他檔案不動）
ls -d "$HERE"/backups/[0-9]*-[0-9]* 2>/dev/null | sort -r | tail -n +3 | while read -r old; do rm -rf "$old"; done

echo "== 檢查"
fail=0
for m in $MODS; do
  if herdr-app check "$APP/mods/$m" >/dev/null 2>&1; then echo "  ✓ $m"; else echo "  ✗ $m"; herdr-app check "$APP/mods/$m" || true; fail=1; fi
done
[ "$fail" = 0 ] || { echo "有 mod 檢查失敗，見上方訊息" >&2; exit 1; }
echo
echo "完成。在 Herdr 按 Cmd+Shift+L 切換 layout，或執行："
echo "  herdr-app do layout.switch '{\"name\":\"$LAYOUT\"}'"
