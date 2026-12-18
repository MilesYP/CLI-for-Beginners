#!/bin/sh
# 把 CLI for Beginners 的 mods 與 layout 裝進 Herdr（~/.config/herdr-app）。
# 只動 Herdr 自己的資料夾：不碰 ~/.claude、~/.codex、~/.gemini 等 AI 工具設定。
# 要讓權限開關、用量、agy 標題這些功能接到 Claude／Codex／agy，另外執行 sh install-agents.sh（會逐項詢問）。
# 可重複執行：已安裝的同名 mod／layout 會先備份到 backups/<時間>/ 再更新，只保留最近 2 份備份。
# 不會動到 Herdr 內建的 layout 與 mod，也不會改 keys.json。
#   sh install.sh            安裝或更新介面
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
APP="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
STAMP=$(date +%Y%m%d-%H%M%S)
BACKUP="$HERE/backups/$STAMP"
MODS="cfb-sidebar cfb-tabs cfb-usage cfb-todos cfb-plans cfb-files cfb-preview cfb-status cfb-changes cfb-toast cfb-restore"
LAYOUT=cli-for-beginners

[ -d "$APP/mods" ] && [ -d "$APP/layouts" ] || { echo "找不到 Herdr 設定資料夾：${APP}（先開過一次 Herdr）" >&2; exit 1; }

backup() { # $1 = 要備份的路徑
  [ -e "$1" ] || return 0
  mkdir -p "$BACKUP"
  cp -R "$1" "$BACKUP/"
  echo "  已備份 $(basename "$1") → backups/$STAMP/"
}

case "${1:-}" in
  --permission-only) exec sh "$HERE/install-agents.sh" --permission-only ;;
  --no-statusline) echo "（install.sh 已不再碰 AI 工具設定，--no-statusline 可以省略）" ;;
esac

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
echo
echo "AI 工具設定沒有被修改。想讓底部權限開關、左下用量、agy 分頁標題接到 Claude／Codex／agy，"
echo "再執行：sh install-agents.sh（每一項都會先問你）"
