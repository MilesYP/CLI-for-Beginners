#!/bin/sh
# 選裝：把 CLI for Beginners 接到 Claude Code、Codex、Antigravity（agy）。
# install.sh 只裝 Herdr 介面；這支才會碰 ~/.claude、~/.codex、~/.gemini、~/.config/ai-statusline。
# 每一項都會先說明要改哪個檔案、改什麼，回答 y 才改；直接按 Enter 等於「不改」。
# 第一次改某個檔案前，原檔會永久保留在 backups/original/（不參與輪替刪除）。
#
#   sh install-agents.sh                 逐項詢問後安裝
#   sh install-agents.sh --dry-run       只列出會改哪些檔案，不動任何東西
#   sh install-agents.sh --remove        拔除接上的 hook 與腳本（含 Plan 面板 Connect 的 hook），還原原檔（會先詢問）
#   sh install-agents.sh --yes claude codex agy [--codex-theme] [--default ask|safe|full]
#                                        不詢問，直接接上指定的 agent（給熟悉的人或腳本用）
#   sh install-agents.sh --remove --yes [claude codex agy]   不詢問，直接拔除
#   sh install-agents.sh --permission-only   只更新已安裝的權限判定腳本與 Codex 狀態列提供者
# 永遠不會修改 ~/.claude/CLAUDE.md、~/.codex/AGENTS.md、~/.gemini/GEMINI.md 等規則檔與對話紀錄。
set -eu

HERE=$(cd "$(dirname "$0")" && pwd)
ORIG="$HERE/backups/original"
MANIFEST="$ORIG/manifest.tsv"
SHARED="$HOME/.config/ai-statusline"
GUARD="$SHARED/permission-guard.py"
REPO_GUARD="$HERE/cli/permission-guard.py"   # 拔除與查狀態一律用 repo 版（舊版安裝的腳本沒有 disconnect）
PLAN_HOOK="$HERE/layout/mods/cfb-plans/hook/plan.py"   # Plan 面板 Connect 用的 hook（只用來查狀態與拔除）
AGY_DIR="$HOME/.gemini/antigravity-cli"
STATUSLINE_CAT="$HOME/.claude/statusline-cat.sh"
MARK="# herdr-setup: usage cache"
AGY_MARK="# herdr-setup: agy usage cache"

MODE=install DRY=0 YES=0 THEME=0 DEFAULT_MODE="" PICKED=""
for a in "$@"; do
  case "$a" in
    --dry-run) DRY=1 ;;
    --remove) MODE=remove ;;
    --yes|-y) YES=1 ;;
    --codex-theme) THEME=1 ;;
    --permission-only) MODE=permission ;;
    --default=*) DEFAULT_MODE=${a#--default=} ;;
    ask|safe|full) DEFAULT_MODE=$a ;;
    --default) ;;
    claude|codex|agy) PICKED="$PICKED $a" ;;
    -h|--help) sed -n '2,15p' "$0"; exit 0 ;;
    *) echo "不認得的參數：${a}（用 --help 看用法）" >&2; exit 1 ;;
  esac
done

if [ "$YES" = 0 ] && [ "$DRY" = 0 ] && [ "$MODE" != permission ] && ! [ -t 0 ] && ! (: </dev/tty) 2>/dev/null; then
  echo "這支腳本需要你回答問題，請在終端機直接執行；或加 --yes 並指定 agent（例：--yes claude）。" >&2
  exit 1
fi

# ---------- 小工具 ----------
say() { printf '%s\n' "$*"; }

ask() { # $1 問題；回答 y/yes 才回傳成功，其他（含直接 Enter）一律當「不要」
  if [ "$YES" = 1 ]; then return 0; fi
  printf '%s [y/N] ' "$1"
  read -r ans </dev/tty || ans=""
  case "$ans" in y|Y|yes|YES|Yes) return 0 ;; *) return 1 ;; esac
}

picked() { # $1 agent；--yes 模式只接指定的 agent
  case " $PICKED " in *" $1 "*) return 0 ;; esac
  return 1
}

in_manifest() { [ -f "$MANIFEST" ] && grep -q "	$1\$" "$MANIFEST"; }

remember_original() { # 第一次改動前保存原檔；原本不存在就記為「新建」，移除時刪掉
  p="$1"
  [ "$DRY" = 1 ] && return 0
  in_manifest "$p" && return 0
  mkdir -p "$ORIG"
  if [ -e "$p" ]; then
    mkdir -p "$ORIG/files$(dirname "$p")"
    cp -p "$p" "$ORIG/files$p"
    printf 'backed\t%s\n' "$p" >> "$MANIFEST"
  else
    printf 'created\t%s\n' "$p" >> "$MANIFEST"
  fi
}

forget() { # 從清單拿掉一筆（還原或刪除之後）
  [ -f "$MANIFEST" ] || return 0
  grep -v "	$1\$" "$MANIFEST" > "$MANIFEST.tmp" || true
  mv "$MANIFEST.tmp" "$MANIFEST"
}

place_file() { # $1 repo 內來源（cli/ 底下），$2 目的地。已是同內容就跳過；別人的檔案要先問
  src="$HERE/cli/$1"; dst="$2"
  if [ -f "$dst" ] && cmp -s "$src" "$dst"; then say "    = ${dst}（已是最新）"; return 0; fi
  if [ -f "$dst" ] && ! in_manifest "$dst"; then
    if [ "$DRY" = 1 ]; then say "    ? $dst 已存在且內容不同：會先問你要不要覆蓋"; return 0; fi
    if [ "$YES" = 1 ]; then say "    - $dst 已存在且不是本工具裝的，--yes 模式不覆蓋，略過"; return 0; fi
    if ! ask "    $dst 已存在，內容和本工具的版本不同。要覆蓋嗎？（原檔會保留在 backups/original/）"; then
      say "    - 保留你原本的 $dst"; return 0
    fi
  fi
  if [ "$DRY" = 1 ]; then say "    + $dst"; return 0; fi
  remember_original "$dst"
  mkdir -p "$(dirname "$dst")"
  cp "$src" "$dst.tmp" && chmod +x "$dst.tmp" && mv "$dst.tmp" "$dst"
  say "    + $dst"
}

strip_marked_lines() { # $1 檔案 $2 標記：刪掉標記行和它下一行
  [ -f "$1" ] && grep -q "$2" "$1" || return 0
  tmp="$1.tmp.$$"
  awk -v m="$2" '$0 == m { skip = 1; next } skip { skip = 0; next } { print }' "$1" > "$tmp" && cat "$tmp" > "$1" && rm -f "$tmp"
  say "    - 已從 $1 移除追加的那兩行"
}

restore_if_same() { # 設定檔拔除後若和原檔內容一樣（只差排版），換回原檔，連排版都還原
  p="$1"
  [ -f "$MANIFEST" ] && grep -q "^backed	$p\$" "$MANIFEST" || return 0
  if python3 -c '
import json, sys
a, b = (open(f, encoding="utf-8").read() for f in sys.argv[1:3])
try:
    same = json.loads(a) == json.loads(b)
except ValueError:  # 不是 JSON（例如 config.toml）：只差結尾空行也算一樣
    same = a.rstrip() == b.rstrip()
sys.exit(0 if same else 1)' "$ORIG/files$p" "$p" 2>/dev/null; then
    cp -p "$ORIG/files$p" "$p" && forget "$p"
  fi
}

restore_or_delete() { # 依清單還原原檔或刪除本工具新建的檔案；清單沒記錄的不動
  p="$1"
  if [ -f "$MANIFEST" ] && grep -q "^backed	$p\$" "$MANIFEST"; then
    cp -p "$ORIG/files$p" "$p" && forget "$p" && say "    ↺ 已還原 $p"
  elif [ -f "$MANIFEST" ] && grep -q "^created	$p\$" "$MANIFEST"; then
    rm -f "$p" && forget "$p" && say "    - 已刪除 $p"
  elif [ -e "$p" ]; then
    say "    · $p 沒有本工具的安裝紀錄（你自己的檔案，或舊版安裝留下的），保留不動"
  fi
}

plan_connected() { # $1 agent：Plan 面板是否已接上這個 agent
  python3 "$PLAN_HOOK" status 2>/dev/null | python3 -c 'import json,sys; sys.exit(0 if json.load(sys.stdin).get(sys.argv[1],{}).get("connected") else 1)' "$1" 2>/dev/null
}

has_claude() { [ -d "$HOME/.claude" ]; }
has_codex() { [ -d "$HOME/.codex" ]; }
has_agy() { [ -d "$AGY_DIR" ]; }

# ---------- 只更新權限腳本 ----------
if [ "$MODE" = permission ]; then
  [ -f "$GUARD" ] || { echo "還沒裝過 agent 整合，請改跑 sh install-agents.sh" >&2; exit 1; }
  YES=1
  for f in permission_mode.py permission-guard.py codex_statusline.py; do
    dst="$SHARED/$f"
    [ "$f" = permission-guard.py ] || [ -f "$dst" ] || continue
    if cmp -s "$HERE/cli/$f" "$dst"; then continue; fi
    remember_original "$dst"
    cp "$HERE/cli/$f" "$dst.tmp" && chmod +x "$dst.tmp" && mv "$dst.tmp" "$dst"
    say "  + $dst"
  done
  exit 0
fi

# ---------- 移除 ----------
if [ "$MODE" = remove ]; then
  [ -n "$PICKED" ] || PICKED=" claude codex agy"
  say "== 拔除 CLI for Beginners 接到 agent 的設定"
  say "   只拿掉本工具加入的部分；你自己在這些設定檔裡的其他內容不動。"
  REMOVED=""
  for ag in $PICKED; do
    case "$ag" in
      claude) label="Claude Code：~/.claude/settings.json 的權限 hook、用量快取腳本、statusline-cat.sh 追加行" ;;
      codex) label="Codex：~/.codex/config.toml 的兩段 hook 區塊、深色主題（改回 catppuccin-latte）" ;;
      agy) label="Antigravity：~/.gemini/config/hooks.json 的 permission-guard、狀態列／標題／用量腳本" ;;
    esac
    if ask "  拔除 ${label}？"; then
      python3 "$REPO_GUARD" disconnect --agents "$ag" --codex-theme >/dev/null || true
      case "$ag" in
        claude)
          strip_marked_lines "$STATUSLINE_CAT" "$MARK"
          restore_if_same "$STATUSLINE_CAT"
          rm -f "$HOME/.claude/herdr-usage-cache.sh" && forget "$HOME/.claude/herdr-usage-cache.sh" ;;
        codex)
          restore_or_delete "$HOME/.codex/themes/cli-beginner-dark.tmTheme"
          rmdir "$HOME/.codex/themes" 2>/dev/null || true ;;
        agy)
          strip_marked_lines "$SHARED/statusline.sh" "$AGY_MARK"
          rm -f "$AGY_DIR/herdr-usage-cache.sh" && forget "$AGY_DIR/herdr-usage-cache.sh"
          restore_or_delete "$AGY_DIR/statusline.sh"
          restore_or_delete "$AGY_DIR/title.sh" ;;
      esac
      say "  ✓ $ag 的權限與用量設定已拔除"
      REMOVED="$REMOVED $ag"
    fi
    # Plan 面板的 Connect 是另一組 hook（Claude／Codex 每則訊息會多一段「把步驟發佈到 Plan」的指示）
    if plan_connected "$ag"; then
      if [ "$ag" = agy ]; then plabel="Antigravity 的 Plan 面板 hook（同步 agy 的步驟到 Plan）"
      else plabel="${ag} 的 Plan 面板 hook（每則訊息會附加「把步驟發佈到 Plan」的指示，會改變 AI 的回覆方式）"; fi
      if ask "  也拔除 ${plabel}？"; then
        python3 "$PLAN_HOOK" disconnect "$ag" >/dev/null 2>&1 && say "  ✓ $ag 的 Plan hook 已拔除" \
          || say "  ⚠ $ag 的 Plan hook 拔除失敗，可在 Herdr 的 Plan 面板再按一次 Connect 移除"
      fi
    fi
    case "$ag" in
      claude) restore_if_same "$HOME/.claude/settings.json" ;;
      codex) restore_if_same "$HOME/.codex/config.toml" ;;
      agy) restore_if_same "$HOME/.gemini/config/hooks.json" ;;
    esac
  done
  # 三套都沒接了，才處理共用資料夾；仍被設定檔引用的狀態列不刪，免得你的狀態列變空白
  remain=$(python3 "$REPO_GUARD" hooks-status 2>/dev/null || echo '{}')
  case "$remain" in *true*) ;; *)
    if [ -d "$SHARED" ] && [ -n "$REMOVED" ]; then
      for f in permission-guard.py permission_mode.py codex_statusline.py palette.json statusline.sh; do
        p="$SHARED/$f"
        if [ "$f" = statusline.sh ] && grep -qs "ai-statusline/statusline.sh" "$HOME/.claude/settings.json" "$AGY_DIR/settings.json" "$HOME/.codex/config.toml"; then
          say "    · $p 仍被你的狀態列設定使用，保留"; continue
        fi
        restore_or_delete "$p"
      done
      rm -rf "$SHARED/__pycache__"
      rmdir "$SHARED" 2>/dev/null || true
    fi ;;
  esac
  say "完成。原檔備份仍在 backups/original/（設定檔整份的原始版本也在那裡，可對照）。"
  exit 0
fi

# ---------- 安裝 ----------
say "== CLI for Beginners：接上 agent（選裝）"
say "   這一步會修改 AI 工具的設定。每項都會先說明，你回答 y 才改；直接 Enter 就是不改。"
[ "$DRY" = 1 ] && say "   （--dry-run：只列出，不改任何檔案）"
say ""

DO_CLAUDE=0 DO_CODEX=0 DO_AGY=0
if [ "$YES" = 1 ] || [ "$DRY" = 1 ]; then
  [ "$DRY" = 1 ] && [ -z "$PICKED" ] && PICKED=" claude codex agy"
  picked claude && has_claude && DO_CLAUDE=1
  picked codex && has_codex && DO_CODEX=1
  picked agy && has_agy && DO_AGY=1
  [ -n "$PICKED" ] || { echo "--yes 需要指定 agent，例如：sh install-agents.sh --yes claude agy" >&2; exit 1; }
else
  if has_claude; then
    say "■ Claude Code"
    say "   會改：~/.claude/settings.json 加一個 PreToolUse hook（每次動作前問底部權限開關）"
    say "         若有 Read/Write/Edit(家目錄/*) 這三條舊的 ask 規則會拿掉（它們會蓋過權限開關）"
    say "         新增 ~/.claude/herdr-usage-cache.sh；若有 ~/.claude/statusline-cat.sh 會在結尾加兩行"
    say "   效果：底部權限開關能控制 Claude；左下顯示 Claude 用量"
    ask "   接上 Claude Code？" && DO_CLAUDE=1
    say ""
  fi
  if has_codex; then
    say "■ Codex"
    say "   會改：~/.codex/config.toml 結尾加兩段有標記的 hook 區塊（權限開關、Files 跟隨）"
    say "   效果：底部權限開關能控制 Codex；右側 Files 會跟到 Codex 剛改的檔案"
    ask "   接上 Codex？" && DO_CODEX=1
    if [ "$DO_CODEX" = 1 ]; then
      ask "   另外把 Codex 的淺色主題 catppuccin-latte 換成本工具的高對比深色主題？" && THEME=1
    fi
    say ""
  fi
  if has_agy; then
    say "■ Antigravity（agy）"
    say "   會改：~/.gemini/config/hooks.json 加一個名為 permission-guard 的 hook"
    say "         放入 ~/.gemini/antigravity-cli/ 的 statusline.sh、title.sh、herdr-usage-cache.sh"
    say "         （已存在且內容不同時會再問你一次）"
    say "   效果：底部權限開關能控制 agy；顯示 Gemini 用量；agy 分頁標題跟著對話主題"
    say "   不會動：~/.gemini/GEMINI.md、agy 的對話紀錄與記憶"
    ask "   接上 Antigravity？" && DO_AGY=1
    say ""
  fi
fi

if [ "$DO_CLAUDE$DO_CODEX$DO_AGY" = 000 ]; then
  say "沒有選擇任何 agent，什麼都沒改。"
  exit 0
fi

AGENTS=""
[ "$DO_CLAUDE" = 1 ] && AGENTS="$AGENTS,claude"
[ "$DO_CODEX" = 1 ] && AGENTS="$AGENTS,codex"
[ "$DO_AGY" = 1 ] && AGENTS="$AGENTS,agy"
AGENTS=${AGENTS#,}

# 權限預設值：只在還沒有設定過時才問
STATE="$HOME/.cache/over9k/usage/permissions.json"
if ! grep -qs '"default"' "$STATE"; then
  if [ -z "$DEFAULT_MODE" ] && [ "$YES" = 0 ] && [ "$DRY" = 0 ]; then
    say "■ 權限開關的預設模式（之後可在底部狀態列隨時切換，每個對話各自記住）"
    say "   1) 💬 每次都問：寫檔、改檔、執行指令前都先問你（最嚴格，AI 會常停下來）"
    say "   2) 🚧 刪改才問：一般讀寫與指令自動放行，只有刪除或強制覆蓋才問（建議）"
    say "   3) 🚀 最高權限：全部自動放行"
    printf '   選擇 [1/2/3，Enter = 2] '
    read -r n </dev/tty || n=""
    case "$n" in 1) DEFAULT_MODE=ask ;; 3) DEFAULT_MODE=full ;; *) DEFAULT_MODE=safe ;; esac
    say ""
  fi
  [ -n "$DEFAULT_MODE" ] || DEFAULT_MODE=safe
fi

say "== 共用腳本 (~/.config/ai-statusline)"
for f in permission_mode.py permission-guard.py codex_statusline.py palette.json; do
  place_file "$f" "$SHARED/$f"
done
place_file ai-statusline.sh "$SHARED/statusline.sh"

if [ "$DO_CLAUDE" = 1 ]; then
  say "== Claude Code"
  if [ "$DRY" = 1 ]; then
    say "    ~ ~/.claude/settings.json（加 hook）"
  else
    remember_original "$HOME/.claude/settings.json"
  fi
  place_file claude-usage-cache.sh "$HOME/.claude/herdr-usage-cache.sh"
  if [ -f "$STATUSLINE_CAT" ] && ! grep -q "$MARK" "$STATUSLINE_CAT"; then
    if [ "$DRY" = 1 ]; then say "    ~ ${STATUSLINE_CAT}（結尾加兩行）"; else
      remember_original "$STATUSLINE_CAT"
      [ "$(tail -c 1 "$STATUSLINE_CAT" | od -An -c | tr -d ' ')" = '\n' ] || printf '\n' >> "$STATUSLINE_CAT"
      printf '%s\nprintf %s "$input" | sh "$HOME/.claude/herdr-usage-cache.sh" >/dev/null 2>&1 || true\n' "$MARK" "'%s'" >> "$STATUSLINE_CAT"
      say "    ~ ${STATUSLINE_CAT}（結尾加兩行，狀態列顯示不變）"
    fi
  fi
fi

if [ "$DO_CODEX" = 1 ]; then
  say "== Codex"
  if [ "$DRY" = 1 ]; then
    say "    ~ ~/.codex/config.toml（加兩段 hook 區塊）"
    [ "$THEME" = 1 ] && say "    + ~/.codex/themes/cli-beginner-dark.tmTheme（並把主題改成它）"
  else
    remember_original "$HOME/.codex/config.toml"
    [ "$THEME" = 1 ] && remember_original "$HOME/.codex/themes/cli-beginner-dark.tmTheme"
  fi
fi

if [ "$DO_AGY" = 1 ]; then
  say "== Antigravity（agy）"
  if [ "$DRY" = 1 ]; then say "    ~ ~/.gemini/config/hooks.json（加 permission-guard）"; else
    remember_original "$HOME/.gemini/config/hooks.json"
  fi
  place_file agy-usage-cache.sh "$AGY_DIR/herdr-usage-cache.sh"
  place_file agy-statusline.sh "$AGY_DIR/statusline.sh"
  place_file agy-title.sh "$AGY_DIR/title.sh"
  if [ -f "$SHARED/statusline.sh" ] && ! grep -q "$AGY_MARK" "$SHARED/statusline.sh"; then
    if [ "$DRY" = 1 ]; then say "    ~ $SHARED/statusline.sh（結尾加一行用量快取）"; else
      remember_original "$SHARED/statusline.sh"
      [ "$(tail -c 1 "$SHARED/statusline.sh" | od -An -c | tr -d ' ')" = '\n' ] || printf '\n' >> "$SHARED/statusline.sh"
      printf '%s\n[ "${1-}" = agy ] && printf %s "$input" | sh "$HOME/.gemini/antigravity-cli/herdr-usage-cache.sh" >/dev/null 2>&1 || true\n' "$AGY_MARK" "'%s'" >> "$SHARED/statusline.sh"
      say "    ~ $SHARED/statusline.sh（結尾加一行，只在 agy 呼叫時執行）"
    fi
  fi
fi

if [ "$DRY" = 1 ]; then
  say ""
  say "（--dry-run 結束，沒有修改任何檔案）"
  exit 0
fi

if cmp -s "$REPO_GUARD" "$GUARD"; then
  set -- connect "$HERE/cli" --agents "$AGENTS"
  [ "$THEME" = 1 ] && set -- "$@" --codex-theme
  [ -n "$DEFAULT_MODE" ] && set -- "$@" --default "$DEFAULT_MODE"
  python3 "$GUARD" "$@" >/dev/null 2>&1 || echo "  ⚠ 權限 hook 連接時有錯誤，請把上面的訊息給維護者" >&2
  say "== 已接上：$(printf '%s' "$AGENTS" | sed 's/,/、/g')"
else
  say "== 你保留了自己的 permission-guard.py（和本工具版本不同），所以沒有接上權限 hook"
fi
say ""
say "完成。原檔保留在 backups/original/。要拔除：sh install-agents.sh --remove"
