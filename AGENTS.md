# CLI for Beginners 維護規則（給 AI）

使用者要改 Herdr 版面時，會指定這個資料夾。本檔是 Claude、Codex 共用的工作規則；`CLAUDE.md` 只是入口。
用繁體中文回覆，解釋術語。他不寫程式，改完要用白話說明改了什麼、怎麼看到效果。

## 0. 先知道的事

- **Herdr**：使用者的終端機／coding agent 桌面 app（他有時會打成 Herder）。它只讀 `~/.config/herdr-app/`，檔案一改，約 1 秒內自動套用，不用重開 app。
- **本資料夾是原始檔**，`~/.config/herdr-app/` 裡的是安裝後的複本。**一律改這裡，再跑 `install.sh` 同步**；不要直接改 `~/.config/herdr-app/` 裡的複本，否則下次安裝會被蓋掉。
- 本專案是**公開的獨立 git repo**（遠端 `MilesYP/CLI-for-Beginners`，分支 `main`），位置 `~/Developer/CLI-for-Beginners/`。工作進度由 ProjectHub 的各工作項目管理（見 §1）。
- **公開 repo，不得寫入個人資訊**：真實姓名、家目錄絕對路徑（用 `~` 或 `$HOME`）、工作專案名稱、工作畫面截圖、帳號與金額都不能進 repo；截圖只放 scratchpad，或用乾淨的示範畫面。
- **定位**：這是使用者自己的 Herdr layout 與 mod 版本，不再跟隨任何上游 repo；版本穩定後會以此發布為他自己的 Herdr layout。線上 `origin/main` 要一直是最新、最完整的版本。
- Herdr 官方說明：`~/.config/herdr-app/AGENTS.md`，每次 Herdr 啟動都會重寫成該版本的內容。動手前一定要先讀它的相關章節（Layouts、Keys、Commands、Mods），不要憑記憶寫 layout 欄位。

## 1. 開工前（維護者的 ProjectHub 規則）

1. 讀 `~/Developer/ProjectHub/AGENTS.md` 與 `STATUS.md`。
2. 進度一律透過進度 MCP（`progresshub`）或 `python -m progresshub.cli` 寫入，不手改 STATUS 檔。Herdr 自訂 layout（**PH-004**）已結案。新增功能、版面或 mod 異動、優化與修正，依工作範圍另開 ProjectHub 工作項目。接續同一範圍內尚未結案的工作時，沿用該項目的 ID。
3. 收到開工指令才 `claim` 對應的工作項目；已有其他負責人時保持唯讀、告訴使用者，要換手走 `takeover`。
4. 收尾：`checkpoint`（存檔點＋下一步）、`verify_add`／`item_state` 記錄驗證，交接時再 `release`；然後在 ProjectHub 根目錄跑 `/usr/bin/ruby tests/validate_status.rb`。

## 2. 改版面的流程

1. **先討論再動手**：使用者偏好先釐清需求，他明確說「開始實作」才改檔。看不到效果他會不放心，必要時先用 ASCII 示意圖說明。
2. 改 `layout/layouts/estro9k.json`（或新增其他 layout 檔）。改到 mod 的話，改 `layout/mods/<名稱>/`；三套 CLI 這一側的設定在 `cli/`。
3. 執行 `sh install.sh`：它會先備份到 `backups/<時間>/`、同步檔案，再對每個 mod 跑 `herdr-app check`。
4. 驗證，三項都要做：
   - `herdr-app status`：`errors` 要是空的。
   - `ls ~/.config/herdr-app/*.error`：不能有錯誤檔。layout 寫壞時，Herdr 會沿用上一個正常的版本，並把原因寫在 `layout.error`。
   - `herdr-app shot <路徑>.png` 截圖，實際看過畫面再回報。截圖存到 scratchpad，不進 repo（公開 repo）。發布用的 `preview.png` 必須是乾淨的示範畫面。
5. 要讓使用者立刻看到：`herdr-app do layout.switch '{"name":"cli-for-beginners"}'`。
6. 改了結構，就同步更新 `README.md` 的示意圖和表格；功能細節寫在 `docs/features.md`。
7. **確認畫面正確後就 commit 並 push**（使用者 2026-12-03 同意）：在本資料夾 commit（訊息帶 [Claude]／[Codex]／[AGY]，只 add 自己改的路徑，不用 `git add -A`），通過第 4 步驗證後 `git push origin main`。不得留下未 commit 的修改就釋出該工作項目；force push、改寫歷史、新增遠端或分支仍先問。

**救急**：畫面壞掉時，使用者按 `Ctrl+Option+Shift+Esc` 一定會回到內建 `main`。`sh uninstall.sh` 會全部移除，並切回 `main`。

## 3. 這個 layout 的硬性限制（改壞最常見的原因）

這些區塊 id 被 mod 寫死，**不能改名，也不能拆開**：

| id | 誰依賴它 | 用途 |
|---|---|---|
| `panel`、`panel-body` | cfb-tabs、cfb-plans | 右側面板的外框與堆疊（stack） |
| `plans` | cfb-plans | Plan 面板必須是 `panel-body` 的子項、id 固定 `plans` |
| `usage` | cfb-usage | 用量區塊要叫 `usage`，否則它會改成「獨立模式」，在視窗底部畫成一條橫列 |
| `tabs-row`、`tabs` | cfb-tabs | 分頁列換行時會調整 `tabs-row` 的高度 |

- 右側面板按鈕在 `tabs` 區塊的 `props.buttons` 裡，每顆的 `action.target` 要對應 `panel-body` 底下某個子區塊的 id。
- `panel` 寬度維持 368px（可在 280～900 之間），因為這些 mod 是照這個寬度畫的。
- Herdr 內建的 layout（`main`、`terminals`、`win98`）和內建 mod 是唯讀的，每次啟動都會被還原。不要改它們；要改，先 `herdr-app do layout.clone`。
- **客製化 mod 保護（嚴禁直接用上游覆蓋）**：`layout/mods/` 裡共有 9 個 mod，全部都已客製或改寫；其中 **`cfb-files`、`cfb-preview`、`cfb-usage`、`cfb-sidebar`、`cfb-tabs`、`cfb-status`、`cfb-plans` 為客製化修改版**，**`cfb-changes`（由 Herdr 內建 `changes` 改寫：git 分支圖＋未 commit、唯讀）與 `cfb-todos`（由 over9k-todos 改寫：唯讀顯示進度 MCP 的 STATUS.yaml，附 `vendor/js-yaml.mjs`）為自寫改版**（包含並排預覽共用原地換圖、`Cmd+點擊` `file://` 連結預覽、右側 `Files` 自動跟隨媒體檔目錄＋高亮＋`↑`/`⌂` 導覽、預覽框與 `Files` 四方向鍵切圖、觸控板兩指捏合 `on_pinch` 縮放、`Auto` 自動預覽篩選、Claude `Pro` 標籤與 `Credit Est.` 剩餘額度追蹤、左側 Agent 列右鍵下拉選單標記未讀藍點、底部狀態列三段權限開關，詳見 `README.md`）。修改時必須在既有程式碼基礎上增修，**絕對不可從上游 repo 重新下載整包覆蓋**。`cfb-tabs` 的客製包括分頁自動命名誤判修正、`⋮` 顯示／隱藏清單；`cfb-sidebar` 另有釘選改為空間內置頂、Show sidebar 對齊。新增或改寫 mod 時，同步更新 `README.md` 區塊表與來源表、`install.sh`／`uninstall.sh` 的 mod 清單。

## 4. 加新 mod 或更新 mod

- 公開的 layout 和 mod 可以在 herdr.dev/layouts、herdr.dev/mods 找，或用 `gh search repos --topic herdr-mod`（layout 用 `herdr-layout`）。
- 安裝前先讀完它所有的檔案，並告訴使用者：它會不會連網、會不會執行程式（`exec`、`hc`）、會不會讀寫自己資料夾以外的檔案、會不會改 `~/.claude`、`~/.codex` 這類 agent 設定。使用者同意後才裝。
- 下載到 scratchpad 的獨立資料夾，只把 `mods/<名稱>/` 複製到本資料夾的 `layout/mods/`，並在 `install.sh` 的 `MODS` 清單加上它的名稱，在 `README.md` 的來源表記下 repo、commit、授權。
- mod 的 `keys.json` 要併進使用者的 `~/.config/herdr-app/keys.json` 前，先問使用者。改過 keys.json 之後，Herdr 升級就不會再自動加入新的預設快捷鍵。

## 5. 不要做的事

- 不要直接改 `~/.config/herdr-app/` 裡由本資料夾安裝的複本。
- 不要在沒問過使用者的情況下，替他按 Agent Plans 的 Connect、執行 over9k 的 `setup.sh`、安裝 `todo` 指令或 agent 規則。這些會改 `~/.claude/settings.json`、`~/.claude/CLAUDE.md`、`~/.codex/`。
- 不要替使用者執行 `install-agents.sh`（會改 Claude／Codex／agy 的設定）。需要時請使用者自己在終端機執行，由他逐項回答；可以先跑 `--dry-run` 給他看會改哪些檔案。
- 不要改 `~/.claude/statusline-cat.sh` 除了標記 `# herdr-setup: usage cache` 那兩行以外的內容。
- 不要部署或發布到 herdr.dev；發布 layout 前先問使用者。
