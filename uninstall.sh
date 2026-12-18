#!/bin/sh
# 移除 CLI for Beginners 裝進 Herdr 的 mods 與 layout。資料檔（Plan 紀錄、用量快取）保留。
# 接到 Claude／Codex／agy 的設定（install-agents.sh 裝的）要另外拔除：sh install-agents.sh --remove
# Agent Plans 若已按過 Connect，請先在 Plan 面板按一次移除 hook，或執行：
#   python3 ~/.config/herdr-app/mods/cfb-plans/hook/plan.py disconnect claude
set -eu
APP="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
LAYOUT=cli-for-beginners
HERE=$(cd "$(dirname "$0")" && pwd)

# 先切回內建 main，避免正在顯示的 layout 消失
herdr-app do layout.switch '{"name":"main"}' >/dev/null 2>&1 || true

for m in cfb-sidebar cfb-tabs cfb-usage cfb-todos cfb-plans cfb-files cfb-preview cfb-status cfb-changes cfb-toast cfb-restore; do
  [ -d "$APP/mods/$m" ] && rm -rf "$APP/mods/$m" && echo "已移除 mod $m"
done
[ -f "$APP/layouts/$LAYOUT.json" ] && rm -f "$APP/layouts/$LAYOUT.json" && echo "已移除 layout $LAYOUT"

# 還接著 agent 的話提醒一下（這支腳本不會自己去改 AI 工具設定）
if python3 "$HERE/cli/permission-guard.py" hooks-status 2>/dev/null | grep -q true || grep -qs "herdr-setup" "$HOME/.claude/statusline-cat.sh" "$HOME/.config/ai-statusline/statusline.sh"; then
  echo "提醒：Claude／Codex／agy 仍接著 CLI for Beginners 的權限 hook 或用量快取。"
  echo "      要一起拔除：sh install-agents.sh --remove"
fi
echo "完成。"
