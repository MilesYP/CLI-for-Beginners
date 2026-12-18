# CLI for Beginners — Herdr AI 終端機工作台

給 **Claude Code**、**Antigravity（`agy`）**、**OpenAI Codex** 新手用的 Herdr 版面：左側空間與 Agent 清單、左下三套 AI 用量、右側 Files／Changes／Plan 面板、底部三段權限開關。

- `layout/`：Herdr 版面本體（layout 與 mod），照 herdr.dev 的分享格式整理。
- `cli/`：三套 CLI 這一側的設定（狀態列、權限守門 hook、用量快取、AGY 標題）。**選裝**：只有執行 `install-agents.sh` 並逐項同意後才會接上；底部權限開關、Claude／Gemini 用量、AGY 分頁標題要靠它們才會動。
- 功能細節與操作說明：[docs/features.md](docs/features.md)。

## 長相

![CLI for Beginners 在 Herdr 顯示週末咖啡地圖與完成的 Plan](layout/preview.png)

公開預覽使用示範空間與對話；左側非示範空間的名稱已改成示範名稱。

```
┌─────────────┬────────────────────────────────┬─────────────┐
│ Herdr       │ [分頁][分頁] +  Changes Files Plan ⋮      ▣ │  ← cfb-tabs ＋ 面板開關
├─────────────┼────────────────────────────────┼─────────────┤
│ Spaces      │                                │ 右側面板    │
│  （空間）   │      終端機（卡片樣式）         │ 一次顯示一個│
├─────────────┤                                │             │
│ Agents      │                                │             │
├─────────────┤                                │             │
│ Claude 用量 │                                │             │  ← cfb-usage
│ Codex  用量 │                                │             │
│ Gemini 用量 │                                │             │
├─────────────┼────────────────────────────────┴─────────────┤
│ Settings    │ 狀態列                                        │
└─────────────┴──────────────────────────────────────────────┘
```

| 區塊 | mod | 來源 |
|---|---|---|
| 空間（上，兩層資料夾與 Agent 數字角標）、Agent（下，空間標題帶該空間顏色、對話以 `├`／`└` 縮排；點 Space 時自動捲到該空間；窄版名稱用縮寫） | `cfb-sidebar`（Spaces 與 Agents） | munza/herdr-mods（estro） |
| 分頁列與面板按鈕、右上面板開關 | `cfb-tabs`、`cfb-sidebar`（`panel-toggle` view） | munza/herdr-mods（estro） |
| 左下用量（額度用完仍保留並倒數解鎖） | `cfb-usage` | herunan/herdr-over9k |
| 右側 Files（標題顯示目前空間；自動跳到 agent 最後寫檔的資料夾，手動選資料夾時停住，按 Esc 恢復） | `cfb-files` ＋ 預覽分頁 `cfb-preview` | gsydler/herdr-cria（整合 HTML／Mermaid／音訊／影片） |
| 右側 Changes（標題顯示目前空間；「紀錄」分頁把 git 紀錄畫成分支圖，可切換全部分支／目前分支，點一筆看改了哪些檔案、再點檔案看差異；「未 commit」分頁列出還沒 commit 的修改；唯讀，沒有 Commit 按鈕） | `cfb-changes` | 由 Herdr 內建 `changes` 改寫 |
| 右側 Plan（跟著 agent 終端機的任務；頂列顯示空間、下方是對話列） | `cfb-plans` | dendenlarin/herdr-agent-plans |
| 右側 To-do（標題顯示目前空間；唯讀顯示該專案進度 MCP 的 STATUS.yaml：各狀態數量、待你決定、工作卡片〈誰負責、狀態、階段、下一步〉，點卡片看存檔點與最近驗收，底部列共用檔鎖；沒有 STATUS.yaml 的專案顯示「還沒接入」） | `cfb-todos` | 由 herunan/herdr-over9k 的 `over9k-todos` 改寫；YAML 解析用 js-yaml 4.1.0（MIT，`layout/mods/cfb-todos/vendor/`） |
| 底部狀態列與三段權限開關＋重開機恢復入口 | `cfb-status` | 由 Herdr `workspace-status` 客製擴充 |
| macOS 系統通知與防誤報過濾（AI Agent 通知改送 macOS 通知中心，顯示空間名稱、Session 主題、AI 圖示與待處理狀態，點擊跳回該 Session；一般操作回饋維持視窗內小卡） | `cfb-toast` | 自寫（由 Herdr 內建 `toast` 改寫） |
| 重開機後恢復上次 AI Session 跳出式清單（記錄互動中的 Claude／Codex／AGY session，關機時不縮水，重啟後自動彈出勾選恢復，優先復用原分頁、找不到開新分頁，確認真的啟動才移出清單） | `cfb-restore` | 自寫 |

layout 由 Herdr 0.1.16 內建 `main` 改出，版面檔位於 `layout/layouts/cli-for-beginners.json`。

### Files 並排預覽

![左側 AI 對話、中間圖片預覽、右側 Files 高亮同一個檔案](docs/files-preview.png)

對回覆中的圖片路徑按 Cmd＋點擊即可開啟並排預覽。右側 Files 的標題是目前空間，會跟到該圖片所在的資料夾並高亮檔名。圖中左側非示範空間的名稱已改成示範名稱。

### 窄版 Agents 範例

![窄版 Agents 的空間分組、縮排與狀態點](docs/narrow-agents.png)

側欄縮成窄版時，Spaces 與 Agents 都用同一組縮寫，不會出現被切斷的「…」：多個字取字首（CLI-for-Beginners → CfB），單一字取前 4 個字母。Agents 的空間標題是空間色色條加淡底，對話前以 `└` 縮排。圖中名稱為示範資料。

## 版本

目前版本與更新內容見 [GitHub Releases](https://github.com/MilesYP/CLI-for-Beginners/releases)。

## 安裝、切換、移除

安裝分兩步。第一步只裝介面，不會碰任何 AI 工具的設定；第二步是選裝，用幾套 AI 就接幾套，每一項都會先問你。

```sh
cd ~/Developer/CLI-for-Beginners
sh install.sh                     # 1. 安裝或更新介面（可重複執行；舊版先備份到 backups/<時間>/）
sh install-agents.sh --dry-run    # 先看看第 2 步會改哪些檔案（不會改任何東西）
sh install-agents.sh              # 2. 選裝：逐項詢問要接哪些 AI，回答 y 才改
sh install-agents.sh --remove     # 拔除第 2 步接上的設定，還原原檔
sh uninstall.sh                   # 切回 main 並移除介面；資料檔保留
```

### 安裝會動到哪些檔案

| 步驟 | 會改的地方 | 什麼時候改 |
|---|---|---|
| `install.sh` | `~/.config/herdr-app/mods/cfb-*`、`~/.config/herdr-app/layouts/cli-for-beginners.json` | 每次執行 |
| `install-agents.sh` 共用 | `~/.config/ai-statusline/`（狀態列、權限判定腳本） | 你同意接上任何一套 AI 時；已存在且內容不同的檔案會再問一次 |
| Claude Code | `~/.claude/settings.json` 加一個 PreToolUse hook；新增 `~/.claude/herdr-usage-cache.sh`；`~/.claude/statusline-cat.sh` 結尾加兩行（有這個檔才加） | 回答 y |
| Codex | `~/.codex/config.toml` 結尾加兩段有標記的 hook 區塊；深色主題另外詢問 | 回答 y |
| Antigravity | `~/.gemini/config/hooks.json` 加 `permission-guard`；`~/.gemini/antigravity-cli/` 的 `statusline.sh`、`title.sh`、`herdr-usage-cache.sh` | 回答 y |
| Plan 面板 Connect | Claude／Codex／agy 的 hook 設定（Claude、Codex 每則訊息會附加「把步驟發佈到 Plan」的指示，回覆方式會因此改變）；改前會在原檔旁留一份 `.bak-agent-plans` | 你在 Plan 面板按 Connect；再按一次或 `install-agents.sh --remove` 移除 |
| macOS 通知 App | 在 `~/Applications/` 建立 `Herdr-Claude.app`、`Herdr-Codex.app`、`Herdr-Antigravity.app`（不改任何 AI 設定） | 你自己執行 `sh ~/.config/herdr-app/mods/cfb-toast/setup-ai-notifiers.sh` |

- **永遠不會改**：`~/.claude/CLAUDE.md`、`~/.codex/AGENTS.md`、`~/.gemini/GEMINI.md` 這類規則檔，以及各 AI 的對話紀錄與記憶。
- **原檔保留**：`install-agents.sh` 第一次改某個檔案前，會把原檔存進 `backups/original/`，不會被輪替刪掉。`--remove` 只拿掉本工具加入的部分，你之後自己改的設定不受影響。
- **權限開關的預設模式**：第一次接上時會讓你選（建議「🚧 刪改才問」）。之後可在底部狀態列隨時切換。
- 沒跑第 2 步時，底部狀態列會顯示「權限開關：未接上 agent」，其他面板照常使用。
- 2026-12-18 之前的版本會在 `install.sh` 直接接上三套 AI。裝過舊版、想恢復原狀的話，執行 `sh install-agents.sh --remove`。

切換 layout：Herdr 裡按 `Cmd+Shift+L`。卡住時按 `Ctrl+Option+Shift+Esc` 會回到預設 `main`。

## 要改版面時

開一個 Claude 或 Codex 的 session，跟它說：

> 我要改 Herdr 版面，資料夾是 ~/Developer/CLI-for-Beginners，先讀裡面的 AGENTS.md。

接著描述想改什麼就好。AI 會照 [AGENTS.md](AGENTS.md) 的流程處理：先跟你討論，改完跑 `install.sh`、檢查錯誤，再截圖確認。不需要你自己執行任何指令。

## 第三方來源版本

| repo | commit | 取用內容 | 授權 |
|---|---|---|---|
| github.com/munza/herdr-mods | `f3e7881`（2026-11-23） | `cfb-sidebar`（原 `better-sidebar`；**已客製**：Agent 列右鍵下拉選單標記未讀藍點／已讀／釘選、點 Space 時 Agents 置頂、空間標題上色）、`cfb-tabs`（原 `better-tabs`；**已修改**：分頁自動命名誤判、⋮ 顯示／隱藏清單） | `layout/mods/LICENSE-herdr-mods` |
| github.com/herunan/herdr-over9k | `193e9cc`（2026-11-21） | `cfb-usage`（原 `over9k-usage`；**已深度客製**：Claude `Pro` 標籤與 `Credit Est.` 剩餘額度追蹤）、`cfb-todos`（原 `over9k-todos`；**已改寫**：改為唯讀顯示進度 MCP 的 STATUS.yaml，原本的待辦清單、`todo` 指令與 hook 已移除） | `layout/mods/LICENSE-herdr-over9k` |
| github.com/dendenlarin/herdr-agent-plans | `b48d853`（2026-11-20） | `cfb-plans`（原 `agent-plans`；已修改：清除確認、三套 CLI 計畫同步、子代理顯示、空間／對話標頭） | `layout/mods/LICENSE-herdr-agent-plans` |
| github.com/gsydler/herdr-cria | `6cff06a`（2026-11-23） | `cfb-files`（原 `cria-files-extended`；**已深度客製**：並排／分頁切換、自動跟隨預覽檔目錄＋高亮＋`↑`/`⌂` 導覽、方向鍵切檔、`Auto` 自動預覽篩選 UI）、`cfb-preview`（原 `cria-file-preview`；**已深度客製**：同分頁並排共用預覽框原地換檔、`Cmd+點擊` 含 `file://` 連結攔截、`All`/`Media` 與四方向鍵切檔、觸控板兩指捏合 `on_pinch` 縮放） | `layout/mods/LICENSE-herdr-cria` |
| github.com/jjongkwann/herdr-files-plus | `7563016`（2026-11-23） | HTML 結構預覽＋瀏覽器外開、Markdown Mermaid 離線渲染（整合進 `cfb-preview`） | `layout/mods/LICENSE-herdr-files-plus-jjong` |
| github.com/ondrapopik/herdr-files-plus | `a21720e`（2026-11-23） | 音訊內嵌播放條（`ffplay`）與影片外開邏輯（整合進 `cfb-preview`） | `layout/mods/LICENSE-herdr-files-plus-ondra` |

所有 mod 都以這些上游為基礎改寫，已不再跟隨上游更新；請勿用上游版本覆蓋。

## 資料夾

```
CLI-for-Beginners/
  README.md                 本檔（給人看）
  AGENTS.md / CLAUDE.md     給 AI 的維護規則（CLAUDE.md 只是入口）
  install.sh / uninstall.sh 安裝與移除介面（只動 ~/.config/herdr-app；只保留最近 2 份備份）
  install-agents.sh         選裝：逐項詢問後接上 Claude／Codex／agy，--remove 拔除
  layout/
    layouts/cli-for-beginners.json  Herdr 版面
    mods/<11 個 mod>/       版面用到的 mod 與 LICENSE-*
  cli/
    ai-statusline.sh        三套 CLI 共用彩色狀態列（安裝至 ~/.config/ai-statusline/statusline.sh）
    palette.json            共用色盤與 70% Context 警示門檻
    permission-guard.py     三段權限開關的 hook（只加入有標記的設定區塊，不整檔覆蓋）
    permission_mode.py      權限模式查找
    codex_statusline.py     Codex 狀態列 provider
    claude-usage-cache.sh   Claude 用量快取（安裝為 ~/.claude/herdr-usage-cache.sh）
    agy-usage-cache.sh / agy-statusline.sh / agy-title.sh   AGY 用量、狀態列、對話標題
    cli-beginner-dark.tmTheme  Codex 高對比深色主題
    codex-copy-highlight.md 可自行貼進 Codex 規則的「複製內容標色」片段（安裝不會寫入）
    claude-credit.example.json  Claude Credit 額度基準檔範本
    programs.json           Herdr 啟動 Codex 的參數
  docs/features.md          各項客製功能與面板注意事項
  backups/                  安裝前的本機備份（不上傳）；original/ 是 install-agents.sh 改動前的原檔，永久保留
```
