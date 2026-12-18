# 功能說明

本檔收錄 CLI for Beginners 各項客製功能、操作方式與面板注意事項。

## ✨ 六大核心客製化亮點

| 功能亮點 | 解決痛點與實際效果 |
|---|---|
| **1. 底部三段權限開關**<br>（`cfb-status` + `permission-guard.py`） | 在視窗最底部提供針對**當前對話框 session** 獨立生效的滑鼠點擊按鈕，並與三套 AI 狀態列及 `PreToolUse` / `PermissionRequest` Hook 即時連動：<br>• **`💬 每次都問`（預設，深石板藍 `#3B4252`）**：寫檔、改檔或執行指令前每次詢問（純讀檔自動放行）。<br>• **`🚧 刪改才問`（皇家亮藍 `#2563EB`）**：一般讀寫與測試自動放行；**只有遇到刪除檔案**（`rm`、`unlink`、`trash`）、**覆蓋既有檔案**或**危險強制指令**（`git reset --hard`、`git clean`、`mv -f`）才攔截詢問。<br>• **`🚀 最高權限`（烈焰橘紅 `#EA580C`）**：當前對話全速自動放行。 |
| **2. 並排共用預覽框 ＋ 右側 Files 自動跟隨**<br>（`cfb-preview` + `cfb-files`） | • **預設並排、原地換圖**：按 `Cmd + 點擊` 終端機檔案連結（含 `file://`）或點右側 `Files` 檔案時，在右半邊並排開啟預覽；再點其他圖片／文件時**共用同一預覽框原地切換**。<br>• **自動跟隨目錄＋高亮**：預覽切換檔案時，右側 `Files` 自動切換至該媒體檔所在資料夾並高亮該檔，標題列提供 `↑`（上一層）與 `⌂`（回專案根目錄）。<br>• **四方向鍵切圖＋兩指捏合縮放＋PPT 簡報預覽**：支援 `← → ↑ ↓` 切圖、觸控板**兩指捏合（Pinch）**無段縮放，並內建 **`.pptx / .ppt` 16:9 簡報預覽器**（含單頁／連續／大綱模式、表格、內嵌圖片、講者備忘稿與 `Open in App ↗`）。 |
| **3. 左側 Agent 列右鍵「標記為未讀藍點」**<br>（`cfb-sidebar/views/agents.js`） | 對左側 `Agents` 清單中任一已讀 Agent 按**滑鼠右鍵**彈出選單，點選 **「🔵 標記為未讀（顯示藍點）」** 即可將空心圓環恢復為**未讀實心亮藍點**與亮白字體；下次左鍵點進該對話時自動恢復為已讀。 |
| **4. 三套 AI 統一彩色狀態列 ＋ 70% 轉紅警示**<br>（`cli/*`） | Claude Code、`agy`、Codex 底部統一顯示：`[模型] [目前路徑] [Context 已用 %] [權限模式] [對話標題]`。<br>• **70% 警戒轉紅**：Context 達 `70%` 自動由灰轉紅。<br>• **`agy` 官方對話標題即時同步**：自動讀取 `~/.gemini/antigravity-cli/conversation_summaries.db` 官方生成標題並透過 PTY OSC 0 即時更新 Herdr 側欄、分頁與紫色狀態列色塊。 |
| **5. Codex 待複製內容標色 ＋ 高對比深色主題**<br>（`cli/cli-beginner-dark.tmTheme` + `cli/codex-copy-highlight.md`） | 自動將 Codex 設為高對比深色主題 `cli-beginner-dark`；另附可自行貼進 Codex 規則的片段，規範 `📋 ：` 後方的待複製指令一律以亮青色膠囊與深藍底色醒目標示。 |
| **6. 左下三合一用量 ＋ Claude Credit 剩餘額度**<br>（`cfb-usage`） | 左下角一次掌握 **Claude `Pro`**（含 **`Credit Est.`** 預付額度即時剩餘美金與 1d/1w/2w/30d 每日長條圖）、**Codex `Plus`** 與 **Gemini `Pro`（agy）** 的 5h / 7d 配額進度條。 |

## 已客製化功能與操作速查（防遺失紀錄）

這套設定的原始碼全部保存在本資料夾（`~/Developer/CLI-for-Beginners/`）。Herdr App 升級時只會重寫它自己的內建 `main` layout 與內建 mod，**不會覆蓋 `cli-for-beginners` 與自訂 mod**；就算換電腦或重置設定，只要跑一次 `sh install.sh` 就能還原介面；要接回 Claude／Codex／agy，再跑一次 `sh install-agents.sh`（逐項詢問）。

### 1. 並排預覽與右側 Files 自動跟隨目錄（`cfb-preview` ＋ `cfb-files`）
- **預設並排、不蓋住對話框**：
  - 在對話框按住 **`Cmd` + 點擊**圖片或檔案連結（支援一般路徑與 `file://` 超連結）、或在右側 `Files` 點擊檔案時，會在對話框右半邊**並排打開預覽框**。
  - 已連接 Plan 的 Codex 每輪也會收到 Herdr 預覽交付指引，包含接回的舊對話。對回覆中的原檔路徑按 `Cmd` + 點擊即可開啟。若想在 Herdr 選單啟動時一併套用 Codex 專用設定，可另跑 `sh install.sh --codex-preview-only`。已有不同的 `programs.json` 時，安裝器會提示先合併。
- **共用同一預覽框（原地換圖，不開新分頁）**：
  - 只要當前分頁已開著預覽框，再點其他圖片或檔案時會**直接在同一個預覽框原地切換**，不會越切越多欄，也不會跳去新分頁。
- **右側 `Files` 自動切換到媒體檔目錄＋高亮**：
  - 預覽框開啟或切換圖片時，右側 `Files` 會**自動切換到該圖片所在的資料夾**，並將正在預覽的檔案**高亮標示**。
  - 當 `Files` 不在專案根目錄時，標題列會出現 **`↑`**（回上一層）與 **`⌂`**（返回專案根目錄）按鈕。
  - 圖片預覽開著時也可按 **`⌂`** 回專案根目錄。換到下一個預覽檔案後，`Files` 會再次跟隨。
- **右側 `Files` 跟著 agent 跳資料夾（`cli/permission-guard.py` ＋ `cfb-files`，2026-12-05）**：
  - agent 每次寫檔、改檔前，權限守門 hook 會記下「這個終端機最後在哪個檔案動作」（存在 `~/.cache/over9k/usage/activity.json`）。`Files` 會切到目前終端機 agent 最後動作的資料夾，並高亮那個檔案；切到別的分頁，就換成那個 agent 的位置。
  - 只算寫檔：讀檔、搜尋、跑指令不會讓 `Files` 跳動；暫存資料夾（`/tmp`、scratchpad）裡的檔案也略過。
  - 優先順序：手動選的資料夾 → 開著的預覽圖所在資料夾 → agent 最後寫檔的資料夾 → 專案根目錄。
  - **停住**：在 `Files` 點資料夾、麵包屑、`↑` 或 `⌂` 後就停在那裡，標題列出現橘色 **「已停住」**。按一次 **`Esc`**、點「已停住」，或焦點離開 `Files`（例如點回終端機）就恢復跟隨。停住時第一次按 `Esc` 只恢復跟隨，不會關掉面板。
  - **三段式 `Esc`（`cfb-tabs` ＋ `cfb-preview` ＋ `cfb-files` ＋ `keys.json`）**：同時開啟預覽窗格與右側面板時，按 `Esc` 依序先關閉預覽窗格 → 再收起右側面板 → 最後才送出原生 `Esc` 給終端機（中斷 agent）。
  - Claude 與 AGY 每個工具都經過守門 hook。Codex 另外在 `~/.codex/config.toml` 檔尾加一段 `apply_patch` 改檔後的 hook（`# >>> permission-guard activity` 標記區塊，由選裝的 `install-agents.sh` 加入，重跑不會重複），所以三套 CLI 改檔都會記到。放檔尾是因為 Codex 依位置記住已信任的 hook，插在前面會讓既有 hook 要重新信任；新加的這段第一次啟動 Codex 時要按一次信任。
  - 續接 Codex 對話時，寫檔紀錄使用 Agent Plans 的終端機判定，跟著目前的 Herdr 分頁。
- **鍵盤方向鍵切圖＋觸控板兩指縮放**：
  - **鍵盤切圖**：預覽框或右側 `Files` 有焦點時，按鍵盤 **`←` / `→` / `↑` / `↓`**（或 `[` / `]`）直接切換上下一張圖片；按 **`Backspace`** 退回上一張看過的圖；點預覽框頂部 **`All` / `Media`** 可切換「全部檔案」或「只看圖片／文件／影音」。
  - **觸控板縮放**：游標移到圖片或 PDF 上，直接用**觸控板兩指張開／捏合（Pinch）**（或 `Cmd + 滾輪`）即可縮放；放大後用兩指滑動或滑鼠拖曳平移，點 **`Fit`** 恢復適應視窗。
- **`Auto` 自動預覽與 PPT 簡報預覽（`.pptx` / `.ppt`）**：
  - 點 `Files` 右上角 **`Auto`** 可展開類型篩選列（圖片／PDF/PPT／HTML／MD／影音／略過系統MD），當 agent 產出新檔案時會自動在並排預覽框更新。
  - **PPT / PPTX 簡報預覽器（`cfb-preview/viewers/pptx.js`）**：點擊 `.pptx` 或 `.ppt` 即可在並排預覽框以 **16:9 投影片卡片**預覽（自動提取標題、多層級條列重點、表格、內嵌圖片與講者備忘稿），支援 **`單頁 | 連續 | 大綱`** 三種模式、`‹ 1 / N ›` 上下頁切換、觸控板兩指捏合縮放，以及 **`Open in App ↗`** 一鍵以 Keynote / PowerPoint 開啟。
  - **視覺化 HTML 網頁閱覽器（`cfb-preview/viewers/html.js`）**：點擊 `.html` 檔案時，預設以 **Retina 2x 完整 CSS/JS 視覺排版畫面**渲染於並排預覽框內（不再只是純文字），支援 **`視覺網頁 | 文字 | Raw`** 切換、**`🖥 桌面 (1360px) | 📱 手機 (430px)`** 響應式視角切換、上下捲動、觸控板兩指捏合縮放，以及 **`Open in browser ↗`** 一鍵於瀏覽器開啟。

### 2. 左下三合一用量與 Claude Credit 剩餘額度（`cfb-usage`）
- **Claude `Pro`**：由 `~/.claude/statusline-cat.sh` 結尾呼叫 `~/.claude/herdr-usage-cache.sh` 寫入 `~/.cache/over9k/usage/claude.json`；支援讀取 `organizationType` 顯示 `Pro` 標籤，並根據 `~/.cache/over9k/usage/claude-credit.json` 基準點與 `api-cost.py` 追蹤 **`Credit Est.`** 預估剩餘額度。左下角的 Credit 列預設收起，點 Claude 用量列旁的 `$` 可展開或收合，再點 Credit 列可切換 1d / 1w / 2w / 30d 與查看每日長條圖。
- **Codex `Plus`**：直接讀取 `~/.codex/sessions/`，不需額外設定。會掃最近 20 個對話檔、取最新的一筆用量（2026-12-04），額度用完後新開的對話還沒有用量紀錄時，Codex 列也不會消失，仍顯示 100% 與剩餘解鎖時間。
- **Gemini `Pro`（agy）**：由共用狀態列 `~/.config/ai-statusline/statusline.sh` 結尾呼叫 `~/.gemini/antigravity-cli/herdr-usage-cache.sh` 寫入 `~/.cache/over9k/usage/antigravity.json`。

### 3. 三套 Agent（Claude Code、agy、Codex）設定、三段權限開關、Hook 與 Credit 額度

本 repo 的 `cli/` 與 `layout/mods/` 已完整收錄三套 CLI 的共用狀態列、底部三段權限開關、對話標題腳本、Agent Plans Hook、Codex 複製標色設定以及 Claude Credit 額度計算程式：

- **底部狀態列三段權限開關（`layout/mods/cfb-status/` ＋ `cli/permission-guard.py`）**：
  - 在 Herdr 視窗最底部狀態列右側提供針對**當前對話框 session** 獨立生效的三顆滑鼠點擊按鈕，並與每個 AI 終端機內的彩色狀態列即時連動（狀態儲存於 `~/.cache/over9k/usage/permissions.json`）：
    1. **`💬 每次都問`（預設，深石板藍底 `#3B4252`）**：寫入、修改檔案或執行終端機指令前，每次都會詢問你確認（純讀檔自動放行）。
    2. **`🚧 刪改才問`（皇家亮藍底 `#2563EB`）**：一般讀寫、改程式碼與跑測試自動放行；**只有遇到刪除檔案**（`rm`、`rmdir`、`unlink`、`trash`）、**覆蓋既有檔案**或**危險強制操作**（`mv -f`、`cp -f`、`git reset --hard`、`git clean`、`git checkout --`、`git push -f`）時才攔截並詢問你。
    3. **`🚀 最高權限`（烈焰橘紅底 `#EA580C`）**：當前對話 session 自動放行所有工具與指令。
- **macOS 系統通知與防誤報過濾（`layout/mods/cfb-toast/`，2026-12-06）**：
  - 在 `cli-for-beginners.json` 根節點指定 `"toast": "cfb-toast"` 接管通知：
    - **AI Agent 通知改送 macOS 右上角系統通知**（需 `brew install terminal-notifier`，未安裝時自動降級 `osascript`）：執行一次 `sh ~/.config/herdr-app/mods/cfb-toast/setup-ai-notifiers.sh` 可在 `~/Applications/` 建立 3 個輕量 AI 通知包裝 App（`Herdr-Claude.app`、`Herdr-Codex.app`、`Herdr-Antigravity.app`），讓通知**左側大圖示直接顯示對應 AI**、**右側動態顯示該 Space 的同色方塊與首字**；文字採分級排版（粗體空間原名 ＋ 細體 `┗▸ Session 主題` ＋ 需要做什麼：`⚠️ 需要確認`／`✅ 已完成`／`❌ 發生錯誤`），**點擊通知直接喚起 Herdr 並跳轉到該 Session**。
    - **防誤報過濾**：正在檢視該終端機、狀態已為 `idle`、狀態變更超過 90 秒（舊 session 重連／重繪觸發）或同一 `(status, since/turn)` 已通知過時，靜默吞掉不跳通知也不出聲（建議將 `~/.config/herdr-app/settings.json` 的 `sounds.enabled` 設為 `false`，由 `cfb-toast` 在通過過濾後才播提示音）。
    - **一般操作回饋**（例如複製路徑、刪除檔案、錯誤與機器登入提示）維持原本 Herdr 視窗內小卡。
- **重開機後恢復關機前的 AI Session（`layout/mods/cfb-restore/` ＋ `cfb-status`，2026-12-12）**：
  - 平時由 `cfb-status` 每 5 秒比對目前 Herdr 執行中的 AI 分頁，寫入 `snapshot.json` 並記錄系統開機時間（`kern.boottime`）。Claude／AGY 的 session 取自 hook 寫的 `~/.config/herdr-app/data/cfb-restore/live-sessions.json`（只收錄已實際互動過的對話）；**Codex 的 hook 由共用背景程式執行、記到的分頁不可靠，改從分頁裡的 Codex 行程反查**：`codex resume <ID>` 直接讀參數，新開的則用行程啟動時間＋資料夾對應 `~/.codex/sessions` 的 rollout 檔（2026-12-18，PH-030）。
  - **快照在同一次開機內只增不減**（PH-030）：對話消失後保留 3 分鐘（標 `gone_at`），關機時所有 CLI 幾秒內一起被關掉，不會再把清單越寫越少；只有「你自己退出」（Claude 的 `prompt_input_exit`／`clear`／`logout`／`resume`）或該分頁已改跑別的對話才提早移除。關機、關分頁時 CLI 送的結束原因是 `other`，ProgressHub hook 只記原因、不標成已結束。
  - 重開機或 Herdr 異常重啟後，自動偵測未恢復的 AI Session 並彈出置中視窗（依空間分組、可全選／單選、略過已開啟的對話）；點擊「恢復已勾選」時，優先復用原本已退回空白 shell 的分頁直接執行 resume，找不到原分頁或已被佔用時才在原空間開新分頁。**送出後最多等 30 秒，確認分頁裡真的跑起帶該 ID 的對話才算成功**；沒啟動的保留在清單並顯示分頁最後的訊息，可單獨重試或複製恢復指令。Codex 以 `-c check_for_update_on_startup=false` 啟動，避免更新提示把恢復吃掉；送出指令時不帶 `<hc>` 標籤。
  - 按「稍後再說」關閉彈窗後，底部狀態列右側會顯示 `↻ 恢復對話 (N)` 膠囊按鈕，可隨時點開或執行 `herdr-app do mod.open '{"name":"cfb-restore"}'` 重新開啟。
- **左側 Agent 列右鍵選單「恢復成未讀樣式（藍點）」（`layout/mods/cfb-sidebar/views/agents.js`）**：
  - 在左側 `Agents` 清單中對任一 Agent 按**滑鼠右鍵**會彈出下拉選單，可點選 **`標記為未讀（顯示藍點）`** 將已讀的空心灰圓環恢復為未讀實心藍點與亮白標題（並提供 **`標記為已讀（清除藍點）`** 與 **`釘選到最上方 / 取消釘選`**）；下次左鍵點擊該 Agent 查看對話時會自動恢復為已讀。
- **左側 Agent 釘選改為空間內置頂（`layout/mods/cfb-sidebar/views/agents.js`，2026-12-03）**：
  - 依空間分組時，釘選的對話留在原本的空間、排在該空間第一個，名稱旁顯示小圖釘；不再另開「Pinned」區塊。只有「Priority」排序（沒有空間分組）才集中到 Pinned。
- **點 Space 時 Agents 自動置頂＋空間標題醒目（`layout/mods/cfb-sidebar/views/agents.js`、`spaces.js`、`ui.js`，2026-12-04）**：
  - 在上方 Spaces 點一個空間，右邊照 Herdr 原本的方式切換；下方 Agents 清單同時捲動，讓該空間的分組停在最上面。只有點 Spaces 才會捲，在 Agents 裡點對話不會跳。
  - 清單比區塊高時，尾端多一段空白，讓最後幾個空間也能捲到頂端。
  - 依空間分組時，每個 Agent 前面有 `├`／`└` 縮排線（寬版與窄版一致）；窄版的空間標題改為空間色色條＋淡底＋縮寫。
  - 窄版名稱一律用縮寫、不出現「…」：多個字取字首（CLI-for-Beginners → CfB、ProjectHub → PH），單一字取前 4 個字母（Quantitative → Quan），中文取前 2 字；Spaces 與 Agents 兩區用同一個縮寫，滑鼠停在 Space 上仍會跑馬燈顯示全名。頭像字母跳過開頭的 `/`、`~`。
  - 依空間分組時，空間標題改為粗體、大一號、亮色字，左側色條、底色與數量徽章用該空間頭像的顏色（改頭像顏色會一起變）。
- **右側 Plan 標頭沿用左側 Agents 樣式（`layout/mods/cfb-plans/main.js`，2026-12-04）**：
  - 面板頂列不再顯示「Plan」字樣，改放所屬空間標題（空間色色條＋淡底＋粗體名稱，不顯示數字），右側齒輪、GitHub、關閉按鈕保留；計畫上方是對話列（程式圖示、分頁名稱、釘選圖釘、狀態：工作中轉圈、有新訊息藍點、閒置空心圓）。空間名稱與分頁名稱比計畫標題大，色條、程式圖示和計畫標題左緣對齊。純顯示，點了不會切換。找不到空間時頂列仍顯示「Plan」。
- **右側 Changes 改為分支圖（`layout/mods/cfb-changes/main.js`，2026-12-05）**：改寫自 Herdr 內建 `changes`，介面全部繁體中文。
  - 標題是目前空間（色條＋淡底＋粗體名稱），和 Files、Plan 一致；右邊 ⟳ 重新整理。資料夾跟著焦點所在終端機，不是 git 的資料夾顯示「這個資料夾沒有 git」。
  - 「紀錄」分頁（預設）：git 紀錄由上往下畫成分支圖，圓點是 commit、直線是分支、彎線是分出或合併；每筆標時間、哪個 AI 做的（依 commit 訊息開頭的 [Claude]／[Codex]／[AGY]）、分支名稱與「↑ 未 push」。右上可切換「全部分支／目前分支」，選擇會記住。先載 50 筆，底部可再載入，最多 500 筆。
  - 點一筆展開這次改了哪些檔案（新／改／刪），點檔案在下半部顯示差異（綠＝加上、紅＝刪掉），✕ 收起。
  - 「未 commit」分頁：原本 Changes 的內容，數字是修改的檔案數。拿掉 Commit 輸入框與按鈕，commit 交給 AI。
- **右側 Files 標題改為空間標題（`layout/mods/cfb-files/main.js`，2026-12-04）**：原本的「Files」字樣改成目前空間的色條＋淡底＋粗體名稱，和 Plan 面板一致；`↑`、`⌂`、篩選按鈕照舊。沒有作用中的空間時仍顯示「Files」。
- **窄版 Agents 空間縮排**：空間標題左側顯示展開／收合箭頭，右側顯示 Agent 數量。展開時，該空間底下的每個 Agent 圖示以淡色 `└` 縮排，狀態點仍在右側。
- **Spaces 資料夾與 Agent 角標**：點 Spaces 標題列的資料夾＋新增資料夾，右鍵可改名、上移／下移、新增一層子資料夾或刪除空資料夾。上移／下移可以跨過同一層的 Space 或資料夾，順序會保留。可拖動本機空間到資料夾，也可拖到清單底部移出。Git worktree 隨它的主空間一起分組。每個 Space 的圖示角標顯示 Agent 數量，沒有 Agent 時省略。macOS 窄版的 Space 和 Agent 圖示同為 20 px。
- **分頁名稱跟著 AI 對話主題（`layout/mods/cfb-tabs/actions/names.js`，2026-12-03）**：
  - 分頁名稱若剛好是 AI 程式名（Claude Code、Codex、Antigravity 等，新增選單開分頁時的預設名），一律當成自動命名，會繼續跟著對話主題更新；AI 還沒啟動完成前不判定「手動命名」。你自己改過的名字仍保留不動。
  - 一到三個字的對話主題也會顯示；Codex 等待批准時加在終端標題前的 `Action Required` 不會列入分頁名稱。
- **右上工具列（`layout/layouts/estro9k.json` ＋ `layout/mods/cfb-tabs/views/menu.js`，2026-12-03）**：
  - 順序為 To-do → Changes → Files → Plan，四個都預設顯示（2026-12-06 起 To-do 也預設顯示）。
  - `⋮` 列出全部功能，每項前有勾選框，點一下就顯示或隱藏，選單不會關閉，可連續調整；設定依 layout 記住（`shared` 的 `better-tabs.toolbar`）。
- **Codex 複製內容自動標色與深色主題（`cli/codex-copy-highlight.md` ＋ `cli/cli-beginner-dark.tmTheme`）**：
  - 執行 `sh install-agents.sh` 接上 Codex 時，會另外詢問要不要安裝 `~/.codex/themes/cli-beginner-dark.tmTheme` 並把 `~/.codex/config.toml` 的 `theme` 從 `"catppuccin-latte"` 改成 `"cli-beginner-dark"`（為多行複製區塊加上深藍底色與亮青色文字）；回答 y 才會改，`--remove` 時改回。安裝**不會**寫入 `~/.codex/AGENTS.md`；要讓 Codex 照 `📋 ：` 標色規則回覆，請自行把 `cli/codex-copy-highlight.md` 的內容貼進自己的 Codex 規則。
- **共用彩色狀態列（`cli/`）**：
  - 統一顯示：`[模型] [目前路徑] [Context 已用百分比（達 70% 自動轉紅）] [對話標題]`，配色定義於 `cli/palette.json`。
  - **Claude Code（`~/.claude/settings.json`）**：
    ```json
    {
      "statusLine": {
        "type": "command",
        "command": "sh \"$HOME/.config/ai-statusline/statusline.sh\" claude"
      }
    }
    ```
  - **Antigravity CLI `agy`（`~/.gemini/antigravity-cli/settings.json`）**：
    - 固定輸入框於畫面底部：在 `agy` 內輸入 `/config` 將 **`Rendering Mode`** 設為 **`full screen (altscreen)`**。
    - 狀態列與分頁標題（讓 Herdr 側欄顯示 `agy` 對話主題）：
      ```json
      {
        "statusLine": {
          "enabled": true,
          "type": "command",
          "command": "~/.gemini/antigravity-cli/statusline.sh"
        },
        "title": {
          "command": "~/.gemini/antigravity-cli/title.sh"
        }
      }
      ```
  - **Codex CLI（`~/.codex/config.toml`）**：
    - 使用 `cli/codex_statusline.py` 作為 MCP statusline provider（在 Codex 內執行 `/statusline` → 選擇 **AI 狀態列**）。
- **Agent Plans 任務同步 Hook（`layout/mods/cfb-plans/hook/plan.py`）**：
  - 已內建在 `layout/mods/cfb-plans/hook/plan.py` 中。在 Herdr 右側 **Plan** 面板點右上角 `⚙` → 按下 Claude Code 或 Codex 的 **Connect**，面板就會自動幫你把 `plan.py` 掛進 `~/.claude/settings.json` 的 `hooks`（或 `~/.codex/config.toml`），即時同步 Agent 的 TodoWrite / Plan 進度。
  - **注意**：接上 Claude Code 或 Codex 後，每則訊息都會附加一段英文指示，請 AI 把工作步驟發佈到 Plan 面板，AI 的回覆節奏會因此改變。不想要時再按一次 Connect 即可移除。
- **Claude Credit 剩餘額度設定（`layout/mods/cfb-usage/api-cost.py`）**：
  - 計算邏輯已內建於 `layout/mods/cfb-usage/api-cost.py` 與 `main.js`。
  - 欲初始化或校準你的 Claude 預付額度基準點，將 `cli/claude-credit.example.json` 複製為 `~/.cache/over9k/usage/claude-credit.json` 並填入當下餘額與時間：
    ```json
    {
      "balance": 46.53,
      "as_of": "2026-11-24T00:19:00+08:00"
    }
    ```
    Herdr 左下角的 `Credit Est.` 就會從該時間點起自動扣除本機對話新增的 Token 估算花費，顯示即時預估剩餘金額。

## 各面板注意事項

- **Plan**：在面板 ⚙ 裡按對應 CLI 的 Connect，即可連接 Claude Code、Codex 或 Antigravity CLI。連接器會備份對應的設定，再按一次可移除。資料在 `~/.config/herdr-app/data/cfb-plans/`，一週未更新自動刪。
  - **子代理** 縮排在對應的 Plan 步驟下。能辨識派工關係時，下一層子代理會再縮排一層。點列可展開其分支及 CLI 回報的完整步驟清單。主進度條只計算主步驟；缺少對應任務的子代理顯示在主步驟末尾。Antigravity CLI 也能顯示原 Plan 中以 `[子代理]` 標記的列，其內建 `/agents` 可查看更多狀態。
  - Claude 的前景子代理（例如查網頁的 web-fetch）不一定會發出開始／結束事件：收到子代理回傳的結果就直接記為 `Reported`；仍停在 `Dispatched` 且 10 分鐘沒有任何消息的，也視為已結束，不會一直殘留在面板或中控辦公室。
  - 已連線的 CLI 在 Plan 設定顯示 ↻ 時，可按一次更新事件設定。Codex 若要求信任新事件，從 `/hooks` 核准。重新開啟 CLI 對話再測試派工。
  - 進行中和已完成的計畫都可清除。點 `Clear` 會顯示 `Clear?`，3 秒內再點一次才會清除目前終端的計畫與已記錄的 CLI 子代理事件，逾時會恢復成 `Clear`。清除後可在同一個對話繼續工作，新的計畫會再次出現在面板。
  - 已連接的 AI 每輪自行判斷是否需要拆步驟。拆步驟時即把工作計畫同步到 Plan，涵蓋調查、規劃、除錯、實作與驗證，並隨進度更新。單純問答可直接回答。若原生任務工具不可用，AI 可用 mod 自帶的 `plan.py set` 和 `plan.py next` 更新面板。
  - 接回 Codex 舊對話時，Plan 會向 Herdr 查詢現行終端。舊終端已關閉時，會依工作目錄與對話資訊重新定位分頁。
  - Antigravity CLI 透過原生 `update_steps` 更新 Plan。
- **權限模式**由終端專屬設定優先決定。沒有終端專屬設定時，權限 hook 與 Codex 狀態列會從目前目錄向上查找最近的設定，避免切入子目錄後跳回預設值。
- **To-do（2026-12-06 改寫）**：唯讀顯示目前空間專案的 `STATUS.yaml`（進度 MCP／ProgressHub 寫的現況），從空間資料夾往上找最多 4 層，每 4 秒重讀、視窗看不到時暫停。上方各狀態數量可點選只看一種，「需接續／全部」切換是否列出完成的工作（選擇會記住）；有待決時以橘框置頂；工作卡片預設折疊，只顯示名稱與狀態列，點開才看下一步、最近存檔點、在等什麼與最近 3 筆驗收。面板不寫任何檔案，要改進度請對 AI 說「更新進度」。原本 over9k 的待辦清單、`todo` 指令、hook 與 `~/.local/share/over9k/todos/` 已不再使用（舊清單檔不會被刪）。
  - 面板上「Let agents keep these lists → Set up」需要 over9k 的 Options mod（沒安裝），按了只會失敗、不會改任何檔案。若日後要讓 agent 自動記待辦，需另外評估：它會寫 `~/.claude/CLAUDE.md`、`~/.codex/AGENTS.md` 與 hook。

