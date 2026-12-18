// Session Restore Dialog for CLI for Beginners (PH-027):
// Lists AI sessions (Claude / Codex / AGY) that were active and interacted with before
// a reboot or Herdr restart, lets the user pick which ones to restore, and resumes them
// in their original empty shell tab (or a new tab in the same space when unavailable).

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import {
  props,
  closeOverlay,
  run,
  theme,
  spaces,
  agents,
  panes,
  hc,
  exec,
  home,
  appHome,
  readTextFile,
  writeTextFile,
  shared,
  setShared,
  notify,
  checking,
} from "herdr";
import * as fs from "fs/promises";

const PENDING_SHARED = "cfb-restore.pending-count";
const SHELLS = new Set(["zsh", "bash", "fish", "sh", "nu", "tmux"]);

const AI_META = {
  claude: { label: "Claude", color: "#d97757" },
  codex: { label: "Codex", color: "#10a37f" },
  agy: { label: "AGY", color: "#4285f4" },
};

const AVATAR_COLORS = {
  ansi6: "#22a99a",
  ansi3: "#e3814f",
  ansi4: "#5b8def",
  ansi5: "#8b7cf6",
  ansi2: "#3fae6a",
  ansi1: "#d9649a",
};

const dataDir = () => `${appHome().replace(/\/+$/, "")}/data/cfb-restore`;
const pendingPath = () => `${dataDir()}/pending.json`;
const livePath = () => `${dataDir()}/live-sessions.json`;

function sessionKey(item) {
  return `${item.cli || item.ai || ""}:${item.session_id || ""}`;
}

function shortFolder(cwd) {
  if (!cwd) return "";
  const h = home();
  return cwd === h ? "~" : cwd.startsWith(h + "/") ? "~" + cwd.slice(h.length) : cwd;
}

function shQuote(str) {
  return `'${String(str ?? "").replace(/'/g, `'\\''`)}'`;
}

function resumeArgv(item) {
  const cli = String(item.cli || "").toLowerCase();
  const id = String(item.session_id || "").trim();
  if (!id) return null;
  if (cli === "claude") return ["claude", "--resume", id];
  // PH-030: skip Codex's startup update prompt, which can grab the restore and exit
  if (cli === "codex") return ["codex", "-c", "check_for_update_on_startup=false", "resume", id];
  if (cli === "agy") return ["agy", "--resume", id];
  return null;
}

function resumeCommandText(item) {
  const argv = resumeArgv(item);
  if (!argv) return "";
  return argv.map(shQuote).join(" ");
}

// PH-030: send without the "<hc from=…>" tag hc adds when the sender sits in a terminal
async function sendLine(terminal, line) {
  return exec("env", ["-u", "HC_TERMINAL_ID", "-u", "HC_SCOPE", "hc", "send", terminal, line]);
}

async function sleepMs(ms) {
  try { await exec("sleep", [String(ms / 1000)]); } catch {}
}

async function liveAddresses() {
  try {
    const res = await hc(["ls", "--json"]);
    const list = JSON.parse(res?.stdout || "{}")?.terminals ?? [];
    return new Set(list.map((t) => t.address));
  } catch {
    return new Set();
  }
}

async function foregroundOf(terminal) {
  try {
    const res = await hc(["get", terminal, "--json"]);
    if (res?.code !== 0 || !res.stdout) return null;
    return JSON.parse(res.stdout)?.foreground ?? null;
  } catch {
    return null;
  }
}

async function lastLines(terminal, n = 2) {
  try {
    const res = await hc(["read", terminal]);
    const lines = String(res?.stdout || "").split("\n").map((l) => l.trim()).filter(Boolean);
    return lines.slice(-n).join(" ／ ").slice(0, 160);
  } catch {
    return "";
  }
}

async function readJsonSafe(path) {
  try {
    const raw = await readTextFile(path);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

async function writePendingFile(items) {
  const path = pendingPath();
  const text = JSON.stringify({
    version: 1,
    updated_at: Date.now(),
    sessions: items,
  }, null, 2) + "\n";
  try {
    await fs.mkdir(dataDir(), { recursive: true }).catch(() => {});
    const prev = await readTextFile(path);
    if (prev !== text) await writeTextFile(path, text, prev);
  } catch {
    try {
      const prev2 = await readTextFile(path);
      if (prev2 !== text) await writeTextFile(path, text, prev2);
    } catch {}
  }
  setShared(PENDING_SHARED, items.length);
}

export default class SessionRestoreDialog extends View {
  init(_props, cx) {
    this.items = [];
    this.selected = new Set();
    this.errors = new Map();
    this.loading = true;
    this.restoring = false;
    this.progressText = "";
    this.liveSessionIds = new Set();

    if (!checking()) {
      this.load(cx);
    } else {
      this.loading = false;
    }
  }

  load(cx) {
    this.loading = true;
    cx.spawn(async (cx) => {
      const [pendingData, liveData] = await Promise.all([
        readJsonSafe(pendingPath()),
        readJsonSafe(livePath()),
      ]);

      const activeTermIds = new Set((agents() ?? []).map((a) => a.address));
      const liveIds = new Set();
      const byTerm = liveData?.by_terminal ?? {};
      for (const [termId, rec] of Object.entries(byTerm)) {
        if (rec && !rec.ended && rec.session_id && activeTermIds.has(termId)) {
          liveIds.add(`${rec.cli || ""}:${rec.session_id}`);
        }
      }
      this.liveSessionIds = liveIds;

      const rawList = Array.isArray(pendingData?.sessions) ? pendingData.sessions : [];
      // Filter out sessions that are already running or missing session_id
      const filtered = rawList.filter((item) => {
        if (!item || !item.session_id || !resumeArgv(item)) return false;
        if (liveIds.has(sessionKey(item))) return false;
        return true;
      });

      if (filtered.length !== rawList.length) {
        await writePendingFile(filtered);
      } else {
        setShared(PENDING_SHARED, filtered.length);
      }

      this.items = filtered;
      this.selected = new Set(filtered.map(sessionKey));
      this.loading = false;
      cx.notify();
    });
  }

  canReusePane(item) {
    if (!item?.terminal) return false;
    const activeAgents = new Set((agents() ?? []).map((a) => a.address));
    if (activeAgents.has(item.terminal)) return false;
    const p = (panes() ?? []).find((x) => x.terminal === item.terminal);
    if (!p) return false;
    if (p.program?.agent) return false;
    return Boolean(p.program?.shell || !p.app);
  }

  findTargetSpace(item) {
    const list = (spaces() ?? []).filter((s) => !s.machine);
    if (item.space_id) {
      const byId = list.find((s) => s.id === item.space_id);
      if (byId) return byId;
    }
    if (item.space_name) {
      const byName = list.find((s) => s.name === item.space_name);
      if (byName) return byName;
    }
    if (item.cwd) {
      const byFolder = list.find((s) => s.folder === item.cwd);
      if (byFolder) return byFolder;
    }
    return null;
  }

  toggleItem(key, cx) {
    if (this.restoring) return;
    if (this.selected.has(key)) this.selected.delete(key);
    else this.selected.add(key);
    cx.notify();
  }

  toggleAll(cx) {
    if (this.restoring) return;
    if (this.selected.size === this.items.length) {
      this.selected.clear();
    } else {
      this.selected = new Set(this.items.map(sessionKey));
    }
    cx.notify();
  }

  clearAll(cx) {
    if (this.restoring) return;
    const overlayId = props()?.overlay;
    this.items = [];
    this.selected.clear();
    this.errors.clear();
    cx.notify();
    cx.spawn(async (cx) => {
      await writePendingFile([]);
      cx.notify();
      if (overlayId) closeOverlay(overlayId);
    });
  }

  // Start one session: type into its original idle shell, else open a tab.
  // Returns { ok, terminal?, newTab?, error? } — ok only means the command went out.
  async launchOne(item) {
    const argv = resumeArgv(item);
    if (!argv) return { ok: false, error: "不支援的 CLI 或缺少 Resume ID" };

    if (item.terminal) {
      const fg = await foregroundOf(item.terminal);
      const activeAgents = new Set((agents() ?? []).map((a) => a.address));
      const fgName = String(fg?.name ?? "").toLowerCase();
      if (fg && !activeAgents.has(item.terminal) && SHELLS.has(fgName)) {
        const cmd = resumeCommandText(item);
        const line = item.cwd && fg.cwd !== item.cwd ? `cd ${shQuote(item.cwd)} && ${cmd}` : cmd;
        const res = await sendLine(item.terminal, line);
        if (res?.code === 0) return { ok: true, terminal: item.terminal };
        return { ok: false, error: (res?.stderr || res?.stdout || "送出指令到原分頁失敗").trim() };
      }
    }

    try {
      const targetSpace = this.findTargetSpace(item);
      const r = targetSpace
        ? await Promise.resolve(run("tab.new", {
            space: targetSpace.id,
            folder: item.cwd || targetSpace.folder || undefined,
            name: item.tab_name || item.title || undefined,
            argv,
            focus: false,
          }))
        : await Promise.resolve(run("space.new", {
            name: item.space_name || undefined,
            folder: item.cwd || undefined,
            argv,
            focus: false,
          }));
      return { ok: true, terminal: typeof r?.terminal === "string" ? r.terminal : null, newTab: true };
    } catch (err) {
      return { ok: false, error: String(err?.message || err || "建立分頁失敗") };
    }
  }

  restoreSelected(cx, singleKey = null) {
    if (this.restoring) return;
    const targets = singleKey
      ? this.items.filter((x) => sessionKey(x) === singleKey)
      : this.items.filter((x) => this.selected.has(sessionKey(x)));
    if (targets.length === 0) return;

    const overlayId = props()?.overlay;
    this.restoring = true;
    this.progressText = `正在啟動 (0/${targets.length})…`;
    cx.notify();

    cx.spawn(async (cx) => {
      const succeededKeys = new Set();
      let failCount = 0;

      try {
        // 1. Send every command first
        const before = await liveAddresses();
        const launched = [];
        for (let i = 0; i < targets.length; i += 1) {
          const item = targets[i];
          const key = sessionKey(item);
          this.progressText = `正在啟動 (${i + 1}/${targets.length})…`;
          cx.notify();
          const res = await this.launchOne(item);
          if (res.ok) {
            launched.push({ item, key, ...res });
          } else {
            failCount += 1;
            this.errors.set(key, res.error || "恢復失敗");
          }
        }

        // 2. PH-030: it only counts once a terminal really runs that session ID
        const waiting = new Map(launched.map((l) => [l.key, l]));
        const claimed = new Set();
        for (let tick = 0; tick < 30 && waiting.size > 0; tick += 1) {
          this.progressText = `確認啟動中（${launched.length - waiting.size}/${launched.length}）…`;
          cx.notify();
          await sleepMs(1000);
          const now = await liveAddresses();
          const fresh = [...now].filter((a) => !before.has(a));
          for (const [key, l] of [...waiting]) {
            const candidates = l.terminal ? [l.terminal] : fresh.filter((a) => !claimed.has(a));
            for (const addr of candidates) {
              const fg = await foregroundOf(addr);
              const args = Array.isArray(fg?.argv) ? fg.argv.map(String) : [];
              if (args.includes(String(l.item.session_id))) {
                claimed.add(addr);
                succeededKeys.add(key);
                this.errors.delete(key);
                waiting.delete(key);
                break;
              }
            }
          }
        }
        for (const [key, l] of waiting) {
          failCount += 1;
          const tail = l.terminal ? await lastLines(l.terminal) : "";
          this.errors.set(key, tail ? `沒有啟動：${tail}` : "30 秒內沒看到它啟動");
        }

        this.items = this.items.filter((x) => !succeededKeys.has(sessionKey(x)));
        for (const key of succeededKeys) this.selected.delete(key);
        await writePendingFile(this.items);
      } finally {
        this.restoring = false;
        this.progressText = "";
        cx.notify();
      }

      const okCount = succeededKeys.size;
      if (failCount === 0 && okCount > 0) {
        notify({
          title: `已恢復 ${okCount} 個 AI Session`,
          body: this.items.length > 0 ? `尚有 ${this.items.length} 個未恢復，可隨時從狀態列開啟。` : "全部已恢復至原本的空間。",
          level: "success",
          timeout: 3200,
        });
        if (this.items.length === 0 && overlayId) {
          closeOverlay(overlayId);
        }
      } else if (failCount > 0) {
        notify({
          title: `恢復完成：成功 ${okCount}、失敗 ${failCount}`,
          body: "失敗的項目已保留在清單，可單獨重試或複製指令。",
          level: "warning",
          timeout: 4000,
        });
      }
    });
  }

  groupBySpace() {
    const map = new Map();
    for (const item of this.items) {
      const groupKey = item.space_name || item.space_id || "其他空間";
      if (!map.has(groupKey)) {
        map.set(groupKey, {
          name: groupKey,
          color: AVATAR_COLORS[item.space_color] || null,
          items: [],
        });
      }
      map.get(groupKey).items.push(item);
    }
    return [...map.values()];
  }

  renderRow(item, t, cx) {
    const key = sessionKey(item);
    const checked = this.selected.has(key);
    const ai = AI_META[String(item.cli || "").toLowerCase()] ?? {
      label: item.ai || "AI",
      color: t.accent,
    };
    const reuse = this.canReusePane(item);
    const err = this.errors.get(key);
    const title = item.title || item.subject || item.tab_name || "（未命名對話）";
    const shortId = String(item.session_id || "").slice(0, 8);
    const folder = shortFolder(item.cwd);
    const cmdText = resumeCommandText(item);

    return v_flex()
      .id(`restore-row-${key}`)
      .px(10)
      .py(8)
      .gap(4)
      .rounded(8)
      .bg(checked ? t.surface : t.background)
      .border_1()
      .border_color(err ? t.blocked : checked ? t.accent : t.border)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click((_e, cx) => this.toggleItem(key, cx))
      .child(
        h_flex()
          .gap(8)
          .items_center()
          .child(
            div()
              .size(16)
              .flex_none()
              .flex()
              .items_center()
              .justify_center()
              .rounded(4)
              .border_1()
              .border_color(checked ? t.accent : t.dim)
              .bg(checked ? t.accent : t.background)
              .text_color(t.accent_foreground || "#ffffff")
              .text_size(11)
              .font_bold()
              .child(checked ? "✓" : "")
          )
          .child(
            div()
              .flex_none()
              .px(6)
              .py(1)
              .rounded(4)
              .bg(ai.color)
              .text_color("#ffffff")
              .text_size(10.5)
              .font_semibold()
              .child(ai.label)
          )
          .child(
            div()
              .flex_1()
              .truncate()
              .text_size(12.5)
              .font_semibold()
              .text_color(t.foreground)
              .child(title)
          )
          .child(
            div()
              .flex_none()
              .px(6)
              .py(2)
              .rounded(4)
              .bg(reuse ? t.hover : t.chrome)
              .text_color(reuse ? t.done : t.muted)
              .text_size(10.5)
              .child(reuse ? `復用 ${item.terminal}` : "新分頁")
          )
      )
      .child(
        h_flex()
          .pl(24)
          .gap(8)
          .items_center()
          .text_size(11)
          .text_color(t.dim)
          .child(div().flex_1().truncate().child(folder || "（未記錄路徑）"))
          .child(div().flex_none().child(shortId))
      )
      .when(Boolean(err), (el) =>
        el.child(
          h_flex()
            .pl(24)
            .pt(2)
            .gap(8)
            .items_center()
            .child(div().flex_1().truncate().text_size(11).text_color(t.blocked).child(`失敗：${err}`))
            .child(
              div()
                .id(`retry-${key}`)
                .flex_none()
                .px(7)
                .py(2)
                .rounded(4)
                .bg(t.surface)
                .border_1()
                .border_color(t.border)
                .text_size(11)
                .text_color(t.foreground)
                .cursor_pointer()
                .hover((s) => s.bg(t.hover))
                .on_click((_e, cx) => {
                  cx.stop_propagation();
                  this.restoreSelected(cx, key);
                })
                .child("重試")
            )
            .child(
              div()
                .id(`copy-cmd-${key}`)
                .flex_none()
                .px(7)
                .py(2)
                .rounded(4)
                .bg(t.surface)
                .border_1()
                .border_color(t.border)
                .text_size(11)
                .text_color(t.muted)
                .cursor_pointer()
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .on_click((_e, cx) => {
                  cx.stop_propagation();
                  if (cmdText) {
                    cx.write_to_clipboard(cmdText);
                    notify({ title: "已複製恢復指令", body: cmdText, level: "info", timeout: 2200 });
                  }
                })
                .child("複製指令")
            )
        )
      );
  }

  render(cx) {
    const t = theme();
    const total = this.items.length;
    const picked = this.items.filter((x) => this.selected.has(sessionKey(x))).length;
    const allChecked = total > 0 && picked === total;
    const groups = this.groupBySpace();

    return v_flex()
      .id("cfb-restore-dialog")
      .size_full()
      .bg(t.popover || t.chrome)
      .text_color(t.foreground)
      .child(
        // Header
        h_flex()
          .px(18)
          .py(14)
          .items_start()
          .border_b(1)
          .border_color(t.border)
          .child(
            v_flex()
              .flex_1()
              .gap(3)
              .child(
                div()
                  .text_size(15)
                  .font_semibold()
                  .text_color(t.foreground)
                  .child(`恢復上次的 AI Session${total > 0 ? `（${total} 筆）` : ""}`)
              )
              .child(
                div()
                  .text_size(11.5)
                  .text_color(t.muted)
                  .child("重開機前有互動過的 AI 對話清單；勾選後優先復用原本的空白分頁，找不到則開新分頁。")
              )
          )
          .child(
            div()
              .id("restore-close-x")
              .flex_none()
              .size(24)
              .flex()
              .items_center()
              .justify_center()
              .rounded(6)
              .cursor_pointer()
              .text_color(t.muted)
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click(() => {
                if (props()?.overlay) closeOverlay(props().overlay);
              })
              .child("✕")
          )
      )
      .when(total > 0, (el) =>
        el.child(
          // Toolbar
          h_flex()
            .px(18)
            .py(8)
            .items_center()
            .border_b(1)
            .border_color(t.border)
            .bg(t.chrome)
            .child(
              h_flex()
                .id("restore-toggle-all")
                .gap(8)
                .items_center()
                .cursor_pointer()
                .on_click((_e, cx) => this.toggleAll(cx))
                .child(
                  div()
                    .size(15)
                    .flex()
                    .items_center()
                    .justify_center()
                    .rounded(4)
                    .border_1()
                    .border_color(allChecked ? t.accent : t.dim)
                    .bg(allChecked ? t.accent : t.background)
                    .text_color(t.accent_foreground || "#ffffff")
                    .text_size(10.5)
                    .font_bold()
                    .child(allChecked ? "✓" : "")
                )
                .child(div().text_size(12).text_color(t.foreground).child(`全選（已選 ${picked} / ${total}）`))
            )
            .child(div().flex_1())
            .child(
              div()
                .id("restore-clear-all")
                .px(8)
                .py(3)
                .rounded(5)
                .text_size(11.5)
                .text_color(t.muted)
                .cursor_pointer()
                .hover((s) => s.bg(t.hover).text_color(t.blocked))
                .on_click((_e, cx) => this.clearAll(cx))
                .child("清除清單")
            )
        )
      )
      .child(
        // Body
        v_flex()
          .id("restore-list-scroll")
          .flex_1()
          .overflow_y_scroll()
          .px(18)
          .py(12)
          .gap(12)
          .when(this.loading, (el) =>
            el.child(div().py(32).text_center().text_size(12.5).text_color(t.muted).child("正在讀取清單…"))
          )
          .when(!this.loading && total === 0, (el) =>
            el.child(
              v_flex()
                .py(40)
                .gap(6)
                .items_center()
                .child(div().text_size(13).font_semibold().text_color(t.foreground).child("目前沒有待恢復的 AI Session"))
                .child(div().text_size(11.5).text_color(t.muted).child("下次重開機時，系統會自動記下所有互動中的 AI 對話。"))
            )
          )
          .when(!this.loading && total > 0, (el) =>
            el.children(
              groups.map((g) =>
                v_flex()
                  .gap(6)
                  .child(
                    h_flex()
                      .gap(6)
                      .items_center()
                      .child(div().size(8).rounded(4).bg(g.color || t.accent))
                      .child(div().text_size(12).font_semibold().text_color(t.muted).child(g.name))
                  )
                  .children(g.items.map((item) => this.renderRow(item, t, cx)))
              )
            )
          )
      )
      .child(
        // Footer
        h_flex()
          .px(18)
          .py(12)
          .gap(10)
          .items_center()
          .border_t(1)
          .border_color(t.border)
          .bg(t.chrome)
          .child(
            div()
              .id("restore-later")
              .px(10)
              .py(6)
              .rounded(6)
              .text_size(12)
              .text_color(t.muted)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover).text_color(t.foreground))
              .on_click(() => {
                if (props()?.overlay) closeOverlay(props().overlay);
              })
              .child(total > 0 ? "稍後再說（可從狀態列重新開啟）" : "關閉")
          )
          .child(div().flex_1())
          .when(Boolean(this.progressText), (el) =>
            el.child(div().text_size(11.5).text_color(t.working).child(this.progressText))
          )
          .when(total > 0, (el) =>
            el.child(
              div()
                .id("restore-submit")
                .px(14)
                .py(6)
                .rounded(6)
                .bg(picked > 0 && !this.restoring ? t.accent : t.surface)
                .text_color(picked > 0 && !this.restoring ? (t.accent_foreground || "#ffffff") : t.dim)
                .text_size(12)
                .font_semibold()
                .when(picked > 0 && !this.restoring, (btn) =>
                  btn.cursor_pointer().hover((s) => s.opacity(0.92)).on_click((_e, cx) => this.restoreSelected(cx))
                )
                .child(this.restoring ? "恢復中…" : `恢復已勾選 (${picked})`)
            )
          )
      );
  }
}
