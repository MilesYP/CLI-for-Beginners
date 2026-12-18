// Herdr bottom status bar with per-session 3-way AI Permission Switch:
//   - "ask"  (💬 每次都問, default)
//   - "safe" (🚧 刪改才問)
//   - "full" (🚀 最高權限)
// Syncs with ~/.cache/over9k/usage/permissions.json so Claude Code, agy, and Codex
// statuslines and PreToolUse / PermissionRequest hooks reflect the change immediately.

import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import {
  spaces,
  agents,
  panes,
  terminals,
  machines,
  focused,
  theme,
  run,
  window,
  keys,
  exec,
  home,
  appHome,
  readTextFile,
  writeTextFile,
  openOverlay,
  shared,
  setShared,
  notify,
  checking,
  props,
  layout,
  nextCommand,
  hc,
} from "herdr";
import * as fs from "fs/promises";

const PERM_SHARED = "herdr.permissions";
const AGY_TITLES_SHARED = "herdr.agy-titles";
const PREVIEW_HEAD_SHARED = "cria-file-preview.head";
const RESTORE_PENDING_SHARED = "cfb-restore.pending-count";
const GUARD_REL = ".config/ai-statusline/permission-guard.py";

const restoreDir = () => `${appHome().replace(/\/+$/, "")}/data/cfb-restore`;
const restoreLivePath = () => `${restoreDir()}/live-sessions.json`;
const restoreSnapshotPath = () => `${restoreDir()}/snapshot.json`;
const restorePendingPath = () => `${restoreDir()}/pending.json`;

function normalizeCliKey(raw) {
  const s = String(raw ?? "").toLowerCase();
  if (s.includes("claude")) return "claude";
  if (s.includes("codex")) return "codex";
  if (s.includes("antigravity") || s === "agy" || s.includes("gemini")) return "agy";
  return "";
}

const UUID_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
// PH-030: a session that vanishes stays in the snapshot this long, so a shutdown
// (which kills every CLI within seconds) never shrinks the list Herdr saved.
const RESTORE_GONE_GRACE_MS = 180000;

// ps etime: [[dd-]hh:]mm:ss → seconds
function parseEtime(text) {
  const m = String(text ?? "").trim().match(/^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/);
  if (!m) return null;
  return ((Number(m[1] || 0) * 24 + Number(m[2] || 0)) * 60 + Number(m[3])) * 60 + Number(m[4]);
}

// rollout-2026-12-16T20-49-43-<uuid>.jsonl (local time) → { ms, id }
function rolloutInfo(name) {
  const m = String(name).match(/^rollout-(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})-(.+)\.jsonl$/);
  if (!m) return null;
  const id = m[7].match(UUID_RE)?.[0];
  if (!id) return null;
  return { ms: new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]).getTime(), id };
}

function restoreKey(item) {
  return `${item.cli || ""}:${item.session_id || ""}`;
}

async function readJsonFile(path) {
  try {
    const raw = await readTextFile(path);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

async function writeJsonAtomic(path, data) {
  const text = JSON.stringify(data, null, 2) + "\n";
  try {
    await fs.mkdir(restoreDir(), { recursive: true }).catch(() => {});
    const prev = await readTextFile(path);
    if (prev === text) return;
    await writeTextFile(path, text, prev);
  } catch {
    try {
      const prev2 = await readTextFile(path);
      if (prev2 !== text) await writeTextFile(path, text, prev2);
    } catch {}
  }
}

function paneFrame(node) {
  if (!node || node.hidden) return null;
  if (node.content?.tab && node.content.pane) return node.content.pane;
  let children = node.children ?? [];
  if (node.type === "stack") {
    const visible = children.filter((child) => !child.hidden);
    children = [visible.find((child) => child.id === node.active) ?? visible[0]];
  }
  for (const child of children) {
    const frame = paneFrame(child);
    if (frame) return frame;
  }
  return null;
}

function progIcon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

function shortFolder(cwd) {
  if (!cwd) return "";
  const h = home();
  return cwd === h ? "~" : cwd.startsWith(h + "/") ? "~" + cwd.slice(h.length) : cwd;
}

const OPTIONS = [
  { id: "ask",  label: "💬 每次都問", bg: "#3B4252", fg: "#FFFFFF", tip: "嚴格模式（預設）：寫入、修改檔案或執行指令前每次都會詢問你" },
  { id: "safe", label: "🚧 刪改才問", bg: "#2563EB", fg: "#FFFFFF", tip: "安全防護：一般讀寫與測試自動放行；只有刪除檔案或強制覆蓋時才詢問你" },
  { id: "full", label: "🚀 最高權限", bg: "#EA580C", fg: "#FFFFFF", tip: "最高權限：當前對話 session 自動放行所有讀寫與指令" },
];

export default class CustomStatus extends View {
  init(_props, cx) {
    const viewMode = props()?.view;
    this.isPaneHeader = viewMode === "pane-header";
    this.hovered = false;
    this.loaded = false;
    this.bootTime = null;
    this.restoreBootChecked = false;
    this.restorePrompted = false;
    this.restoreSyncing = false;
    if (!this.isPaneHeader && !checking()) {
      this.syncFromDisk(cx);
      this.syncRestoreSnapshot(cx);
      cx.timer.every(6000, (cx) => this.syncAgyTitles(cx));
      cx.timer.every(5000, (cx) => this.syncRestoreSnapshot(cx));
      cx.spawn(async () => {
        for (;;) {
          const cmd = await nextCommand();
          if (cmd === "close-preview-and-panel") {
            this.closePreviewAndPanel();
          } else if (cmd === "open-restore") {
            this.openRestoreDialog();
          }
        }
      });
    }
  }

  openRestoreDialog() {
    try {
      run("mod.open", { name: "cfb-restore" });
    } catch {
      openOverlay({
        mod: "cfb-restore",
        kind: "dialog",
        width: 620,
        height: 540,
        modal: true,
      });
    }
  }

  async resolveBootTime() {
    if (this.bootTime) return this.bootTime;
    try {
      const r = await exec("sysctl", ["-n", "kern.boottime"]);
      if (r?.code === 0 && r.stdout) {
        const m = r.stdout.match(/sec\s*=\s*(\d+)/);
        if (m) {
          this.bootTime = m[1];
          return this.bootTime;
        }
      }
    } catch {}
    return null;
  }

  // PH-030: Codex runs its hooks from a shared background daemon, so the terminal ID
  // in live-sessions.json is wrong for Codex. Resolve each Codex terminal's session from
  // its own process instead: `codex resume <id>` argv, or the rollout file created after
  // the process started in the same folder (~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl).
  async resolveCodexSessions(codexAddrs) {
    const out = new Map();
    if (!codexAddrs.length) return out;
    this.codexProcCache = this.codexProcCache ?? new Map();
    this.codexFileCwd = this.codexFileCwd ?? new Map();
    const nowMs = Date.now();
    const procs = [];
    for (const addr of codexAddrs) {
      try {
        const res = await hc(["get", addr, "--json"]);
        if (res?.code !== 0 || !res.stdout) continue;
        const fg = JSON.parse(res.stdout)?.foreground ?? {};
        const pid = Number(fg.pid) || null;
        if (!pid) continue;
        let cached = this.codexProcCache.get(addr);
        if (!cached || cached.pid !== pid) {
          const argv = Array.isArray(fg.argv) ? fg.argv : [];
          const ri = argv.indexOf("resume");
          const argvId = ri >= 0 ? (argv.slice(ri + 1).find((x) => UUID_RE.test(String(x))) ?? null) : null;
          let startMs = null;
          const ps = await exec("ps", ["-o", "etime=", "-p", String(pid)]);
          const secs = ps?.code === 0 ? parseEtime(ps.stdout) : null;
          if (secs != null) startMs = nowMs - secs * 1000;
          cached = { pid, argvId: argvId ? String(argvId).match(UUID_RE)[0] : null, startMs };
          this.codexProcCache.set(addr, cached);
        }
        procs.push({ addr, cwd: fg.cwd || "", ...cached });
      } catch {}
    }
    for (const k of [...this.codexProcCache.keys()]) {
      if (!codexAddrs.includes(k)) this.codexProcCache.delete(k);
    }

    // Rollout files newer than the oldest Codex process, matched to the newest process
    // in the same folder that had already started when the file was created.
    const starts = procs.map((p) => p.startMs).filter((x) => x != null);
    const files = [];
    if (starts.length) {
      const minStart = Math.min(...starts) - 5000;
      const root = `${home().replace(/\/+$/, "")}/.codex/sessions`;
      for (let d = new Date(minStart); d.getTime() <= nowMs + 86400000; d = new Date(d.getTime() + 86400000)) {
        const dir = `${root}/${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, "0")}/${String(d.getDate()).padStart(2, "0")}`;
        let names = [];
        try { names = await fs.readdir(dir); } catch { continue; }
        for (const name of names) {
          const info = rolloutInfo(name);
          if (!info || info.ms < minStart) continue;
          const path = `${dir}/${name}`;
          let cwd = this.codexFileCwd.get(path);
          if (cwd === undefined) {
            cwd = "";
            try {
              const head = await exec("head", ["-c", "4096", path]);
              const m = head?.stdout?.match(/"cwd":"((?:[^"\\]|\\.)*)"/);
              if (m) cwd = JSON.parse(`"${m[1]}"`);
            } catch {}
            this.codexFileCwd.set(path, cwd);
          }
          files.push({ ...info, cwd });
        }
      }
    }
    files.sort((a, b) => a.ms - b.ms);
    const latestFile = new Map();
    for (const f of files) {
      let best = null;
      for (const p of procs) {
        if (p.startMs == null || p.cwd !== f.cwd || p.startMs > f.ms + 5000) continue;
        if (!best || p.startMs > best.startMs) best = p;
      }
      if (best) latestFile.set(best.addr, f);
    }
    for (const p of procs) {
      const f = latestFile.get(p.addr);
      const id = f?.id || p.argvId;
      if (id) out.set(p.addr, { session_id: id, cwd: p.cwd });
    }
    return out;
  }

  collectActiveAiSessions(liveByTerm, codexByTerm = new Map()) {
    const allSpaces = (spaces() ?? []).filter((s) => !s.machine);
    const spaceById = new Map(allSpaces.map((s) => [s.id, s]));
    const allPanes = panes() ?? [];
    const paneByTerm = new Map(allPanes.filter((p) => p.terminal).map((p) => [p.terminal, p]));
    const allTerms = terminals() ?? [];
    const termById = new Map(allTerms.map((t) => [t.address, t]));
    const agyTitles = shared(AGY_TITLES_SHARED) ?? {};
    const recBySession = new Map();
    for (const r of Object.values(liveByTerm ?? {})) {
      if (r?.session_id) recBySession.set(`${r.cli || ""}:${r.session_id}`, r);
    }

    const out = [];
    const seen = new Set();

    for (const a of agents() ?? []) {
      const sp = spaceById.get(a.space);
      if (!sp) continue; // skip remote spaces
      const term = termById.get(a.address);
      if (term?.parent) continue; // skip sub-agents
      const agentCli = normalizeCliKey(a.program?.key || a.app || term?.agent);

      let rec;
      if (agentCli === "codex") {
        // PH-030: Codex session comes from the process, not the hook's terminal ID
        const cx = codexByTerm.get(a.address);
        if (!cx) continue;
        const hookRec = recBySession.get(`codex:${cx.session_id}`);
        rec = { cli: "codex", ai: "Codex", session_id: cx.session_id, cwd: cx.cwd, subject: hookRec?.subject ?? null };
      } else {
        rec = liveByTerm?.[a.address];
        if (!rec || !rec.session_id || rec.ended || !rec.interacted) continue;
      }

      const recCli = normalizeCliKey(rec.cli || rec.ai);
      if (agentCli && recCli && agentCli !== recCli) continue;

      const cli = recCli || agentCli;
      if (!cli) continue;
      const key = `${cli}:${rec.session_id}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const p = paneByTerm.get(a.address);
      const tab = sp.tabs?.find((tb) => tb.id === a.tab);
      const cwd = rec.cwd || p?.cwd || term?.cwd || sp.folder || "";
      let title = "";
      if (cli === "agy") {
        const agyTitle = agyTitles.by_term?.[a.address] || (cwd && agyTitles.by_cwd?.[cwd]) || "";
        if (agyTitle && agyTitle !== "Antigravity") title = agyTitle;
      }
      if (!title && tab?.named && tab.name && tab.name !== a.program?.name) {
        title = tab.name;
      }
      if (!title) {
        const liveTitle = (p?.title || a.title || "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").trim();
        if (liveTitle && liveTitle !== a.address && liveTitle !== a.program?.name) {
          title = liveTitle;
        }
      }
      if (!title) title = rec.subject || tab?.name || "";

      out.push({
        terminal: a.address,
        space_id: sp.id,
        space_name: sp.name,
        space_color: sp.color || null,
        tab_id: a.tab,
        tab_name: tab?.named ? tab.name : (title || tab?.name || ""),
        title: title || rec.subject || tab?.name || "",
        subject: rec.subject || null,
        cli,
        ai: rec.ai || (cli === "claude" ? "Claude" : cli === "codex" ? "Codex" : "AGY"),
        session_id: rec.session_id,
        cwd,
        saved_at: Date.now(),
      });
    }
    return out;
  }

  syncRestoreSnapshot(cx) {
    if (this.restoreSyncing || checking()) return;
    const localMachine = (machines() ?? []).find((m) => m.name === null);
    if (localMachine && localMachine.layout === "loading") return;

    this.restoreSyncing = true;
    cx.spawn(async (cx) => {
      try {
        const bootTime = await this.resolveBootTime();
        const [liveData, snapData, pendingData] = await Promise.all([
          readJsonFile(restoreLivePath()),
          readJsonFile(restoreSnapshotPath()),
          readJsonFile(restorePendingPath()),
        ]);

        const liveByTerm = liveData?.by_terminal ?? {};
        const nowMs = Date.now();

        // Codex sessions come from each Codex process (refreshed at most every 15 s)
        const codexAddrs = (agents() ?? [])
          .filter((a) => normalizeCliKey(a.program?.key || a.app) === "codex")
          .map((a) => a.address)
          .sort();
        const codexSig = codexAddrs.join(",");
        if (!this.codexByTerm || this.codexSig !== codexSig || nowMs - (this.codexResolvedAt ?? 0) > 15000) {
          this.codexByTerm = await this.resolveCodexSessions(codexAddrs);
          this.codexSig = codexSig;
          this.codexResolvedAt = nowMs;
        }

        const activeNow = this.collectActiveAiSessions(liveByTerm, this.codexByTerm);
        const activeKeys = new Set(activeNow.map(restoreKey));
        const userEnded = (item) => {
          const rec = item?.terminal ? liveByTerm[item.terminal] : null;
          return Boolean(rec && rec.session_id === item.session_id && rec.ended);
        };

        let pendingList = Array.isArray(pendingData?.sessions) ? pendingData.sessions : [];
        let pendingChanged = false;
        const prevSessions = Array.isArray(snapData?.sessions) ? snapData.sessions : [];
        const sameBoot = !bootTime || !snapData?.boot_time || snapData.boot_time === bootTime;

        // First check after Herdr starts: detect reboot or crashed AI terminals from previous snapshot
        if (!this.restoreBootChecked) {
          this.restoreBootChecked = true;
          const rebooted = Boolean(bootTime && snapData?.boot_time && snapData.boot_time !== bootTime);

          if (prevSessions.length > 0) {
            const paneByTerm = new Map((panes() ?? []).filter((p) => p.terminal).map((p) => [p.terminal, p]));
            const existingPendingKeys = new Set(pendingList.map(restoreKey));

            for (const item of prevSessions) {
              if (!item || !item.session_id) continue;
              const k = restoreKey(item);
              if (activeKeys.has(k) || existingPendingKeys.has(k)) continue;
              if (userEnded(item)) continue;

              const p = item.terminal ? paneByTerm.get(item.terminal) : null;
              const droppedToShell = Boolean(p && !p.program?.agent && p.program?.shell);

              if (rebooted || droppedToShell) {
                const { gone_at: _g, last_seen: _l, ...clean } = item;
                pendingList.push(clean);
                existingPendingKeys.add(k);
                pendingChanged = true;
              }
            }
          }
        }

        // Prune any pending session that is already running now
        const filteredPending = pendingList.filter((item) => item && item.session_id && !activeKeys.has(restoreKey(item)));
        if (filteredPending.length !== pendingList.length) {
          pendingList = filteredPending;
          pendingChanged = true;
        }

        if (pendingChanged) {
          await writeJsonAtomic(restorePendingPath(), {
            version: 1,
            updated_at: Date.now(),
            sessions: pendingList,
          });
        }

        if (Number(shared(RESTORE_PENDING_SHARED) ?? 0) !== pendingList.length) {
          setShared(RESTORE_PENDING_SHARED, pendingList.length);
          cx.notify();
        }

        // Auto-open dialog once on startup when pending sessions exist
        if (pendingList.length > 0 && !this.restorePrompted) {
          this.restorePrompted = true;
          this.openRestoreDialog();
        }

        // PH-030: the snapshot only grows within one boot. A session that vanished is
        // kept with gone_at for RESTORE_GONE_GRACE_MS (a shutdown never gets that far);
        // it leaves early only when the person ended it, or its terminal now runs
        // another session.
        const next = activeNow.map((x) => ({ ...x, last_seen: nowMs }));
        if (sameBoot) {
          const activeTerms = new Set(activeNow.map((x) => x.terminal));
          for (const item of prevSessions) {
            if (!item?.session_id || activeKeys.has(restoreKey(item))) continue;
            if (userEnded(item)) continue;
            if (item.terminal && activeTerms.has(item.terminal)) continue;
            const goneAt = Number(item.gone_at) || nowMs;
            if (nowMs - goneAt > RESTORE_GONE_GRACE_MS) continue;
            next.push({ ...item, gone_at: goneAt });
          }
        }

        const sig = (list) => JSON.stringify(list.map((x) => [x.terminal, x.cli, x.session_id, x.space_id, x.tab_name, x.title, x.cwd, x.gone_at ?? null]));
        if (sig(prevSessions) !== sig(next) || snapData?.boot_time !== bootTime || snapData?.version !== 2) {
          await writeJsonAtomic(restoreSnapshotPath(), {
            version: 2,
            boot_time: bootTime,
            updated_at: nowMs,
            sessions: next,
          });
        }
      } finally {
        this.restoreSyncing = false;
      }
    });
  }

  closePreviewAndPanel() {
    const f = focused();
    const activeSpace = spaces()?.find((s) => s.active);
    const currentTab = f?.tab || activeSpace?.tabs?.find((t) => t.active)?.id || null;
    const live = panes() ?? [];
    const previewPanes = live.filter((p) => p.mod === "cfb-preview" && (!currentTab || p.tab === currentTab));
    const termPane = live.find((p) => p.terminal && (!currentTab || p.tab === currentTab))?.pane;
    try { run("layout.hide", { id: "panel" }); } catch {}
    for (const pp of previewPanes) {
      try { run("pane.close", { pane: pp.pane }); } catch {}
    }
    if (termPane) {
      try { run("pane.focus", { pane: termPane }); } catch {}
    }
  }

  paneButton(t, id, iconName, command, args) {
    return div()
      .id(id)
      .p(3)
      .rounded(4)
      .text_color(t.dim)
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run(command, args);
      })
      .child(svg(`mods/pane/${iconName}.svg`).size(14));
  }

  renderPaneHeader() {
    const t = theme();
    const paneId = props()?.pane;
    const p = (panes() ?? []).find((x) => x.pane === paneId);
    if (!p) return div();
    const pane = p.pane;
    const bottom = paneFrame(layout())?.header?.position === "bottom";

    if (p.mod === "cfb-preview") {
      const headMap = shared(PREVIEW_HEAD_SHARED) ?? {};
      const propFile = p.props?.file || "";
      const propName = propFile ? propFile.split(/[\\/]/).pop() : "";
      const propDir = propFile ? propFile.replace(/[\\/][^\\/]+$/, "") : "";
      const info = headMap[pane] || (propFile ? { name: propName, dir: propDir, fullPath: propFile } : headMap.latest) || {};
      const fileName = info.name || propName || "cfb-preview";
      const fileDir = shortFolder(info.dir || propDir || "");
      const fullPath = info.fullPath || info.file || propFile || "";
      const sizeText = info.sizeText || "";
      const isAuto = Boolean(info.auto);

      return h_flex()
        .id(`pane-head-${pane}`)
        .size_full()
        .px(10)
        .gap(8)
        .items_center()
        .bg(t.background)
        .when(bottom, (el) => el.border_t(1))
        .when(!bottom, (el) => el.border_b(1))
        .border_color(t.border)
        .text_size(12)
        .on_hover((hovered, cx) => { this.hovered = hovered; cx.notify(); })
        .on_click(() => run("pane.focus", { pane }))
        .when(isAuto, (el) =>
          el.child(
            div().flex_none().px(5).py(1).rounded(4).bg(t.accent).text_color(t.background).text_size(10).font_semibold().child("AUTO")
          )
        )
        .child(
          div()
            .id(`ph-copy-name-${pane}`)
            .flex_none()
            .truncate()
            .max_w(280)
            .font_semibold()
            .text_color(t.foreground)
            .cursor_pointer()
            .hover((s) => s.text_color(t.accent))
            .tooltip("點擊複製檔案名稱")
            .on_click((_e, cx) => {
              cx.stop_propagation();
              if (fileName) {
                cx.write_to_clipboard(fileName);
                notify({ title: "已複製檔案名稱", body: fileName, level: "success", timeout: 2200 });
              }
            })
            .child(fileName)
        )
        .when(Boolean(fileDir), (el) =>
          el.child(
            div()
              .id(`ph-copy-path-${pane}`)
              .flex_shrink(1)
              .min_w(0)
              .truncate()
              .text_size(11.5)
              .text_color(t.dim)
              .cursor_pointer()
              .hover((s) => s.text_color(t.accent))
              .tooltip(`點擊複製完整路徑：${fullPath}`)
              .on_click((_e, cx) => {
                cx.stop_propagation();
                if (fullPath) {
                  cx.write_to_clipboard(fullPath);
                  notify({ title: "已複製完整檔案路徑", body: fullPath, level: "success", timeout: 2200 });
                }
              })
              .child(fileDir)
          )
        )
        .when(Boolean(sizeText), (el) =>
          el.child(div().flex_none().text_size(11.5).text_color(t.dim).child(sizeText))
        )
        .child(div().flex_1())
        .when(this.hovered, (el) =>
          el
            .child(this.paneButton(t, `ph-r-${pane}`, "split-right", "pane.split", { direction: "right", pane }))
            .child(this.paneButton(t, `ph-d-${pane}`, "split-down", "pane.split", { direction: "down", pane }))
            .child(this.paneButton(t, `ph-z-${pane}`, p.zoomed ? "unzoom" : "zoom", "pane.zoom", { pane }))
            .child(this.paneButton(t, `ph-x-${pane}`, "close", "pane.close", { pane }))
        );
    }

    const name = p.name || ((p.program?.agent || p.program?.shell) && p.program.name) || p.title || p.program?.name || "shell";
    const pic = progIcon(p.program, 14, t.dim);
    const st = p.status;
    return h_flex()
      .id(`pane-head-${pane}`)
      .size_full()
      .px(10)
      .gap(8)
      .items_center()
      .bg(t.background)
      .when(bottom, (el) => el.border_t(1))
      .when(!bottom, (el) => el.border_b(1))
      .border_color(t.border)
      .text_size(12)
      .on_hover((hovered, cx) => { this.hovered = hovered; cx.notify(); })
      .on_click(() => run("pane.focus", { pane }))
      .when(Boolean(pic), (el) => el.child(pic))
      .child(div().flex_none().truncate().max_w(260).font_medium().text_color(t.foreground).child(name))
      .child(div().flex_1().truncate().text_color(t.dim).child(shortFolder(p.cwd)))
      .when(st === "working", (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900)))
      .when(st === "blocked", (el) => el.child(div().flex_none().px(6).h(18).flex().items_center().rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).child("Needs you")))
      .when(st === "done", (el) => el.child(div().size(7).flex_none().rounded(4).bg(t.done)))
      .when(this.hovered, (el) =>
        el
          .child(this.paneButton(t, `ph-r-${pane}`, "split-right", "pane.split", { direction: "right", pane }))
          .child(this.paneButton(t, `ph-d-${pane}`, "split-down", "pane.split", { direction: "down", pane }))
          .child(this.paneButton(t, `ph-z-${pane}`, p.zoomed ? "unzoom" : "zoom", "pane.zoom", { pane }))
          .child(this.paneButton(t, `ph-x-${pane}`, "close", "pane.close", { pane }))
      );
  }

  syncAgyTitles(cx) {
    const guard = `${home()}/${GUARD_REL}`;
    cx.spawn(async (cx) => {
      const r = await exec("python3", [guard, "sync-titles"]).catch(() => null);
      if (r?.code === 0 && r.stdout.trim()) {
        try {
          const parsed = JSON.parse(r.stdout);
          if (parsed && typeof parsed === "object") {
            setShared(AGY_TITLES_SHARED, parsed);
            cx.notify();
          }
        } catch {}
      }
    });
  }

  syncFromDisk(cx) {
    this.syncAgyTitles(cx);
    const file = `${home()}/.cache/over9k/usage/permissions.json`;
    cx.spawn(async (cx) => {
      const r = await exec("cat", [file]).catch(() => null);
      if (r?.code === 0 && r.stdout.trim()) {
        try {
          const parsed = JSON.parse(r.stdout);
          if (parsed && typeof parsed === "object") {
            setShared(PERM_SHARED, parsed);
          }
        } catch {}
      }
      this.loaded = true;
      cx.notify();
    });
  }

  activeTarget() {
    const f = focused();
    const allPanes = panes() ?? [];
    const activeSpace = spaces()?.find((s) => s.active);
    const activeTab = f?.tab || activeSpace?.tabs?.find((t) => t.active)?.id || null;
    if (f?.terminal) {
      const p = allPanes.find((x) => x.terminal === f.terminal);
      return { terminal: f.terminal, cwd: p?.cwd || f?.cwd || activeSpace?.folder || null, name: p?.program?.name || p?.title || f.terminal };
    }
    if (activeTab) {
      const termPane = allPanes.find((x) => x.tab === activeTab && x.terminal);
      if (termPane) {
        return { terminal: termPane.terminal, cwd: termPane.cwd || activeSpace?.folder || null, name: termPane.program?.name || termPane.title || termPane.terminal };
      }
    }
    return { terminal: null, cwd: f?.cwd || activeSpace?.folder || null, name: activeSpace?.name || "Session" };
  }

  currentMode(target) {
    const data = shared(PERM_SHARED) ?? {};
    const sessions = data.sessions ?? {};
    if (target.terminal && VALID(sessions[target.terminal])) return sessions[target.terminal];
    if (target.cwd && VALID(sessions[`cwd:${target.cwd}`])) return sessions[`cwd:${target.cwd}`];
    return VALID(data.default) ? data.default : "ask";
  }

  selectMode(mode, target, cx) {
    const prev = shared(PERM_SHARED) ?? { default: "ask", sessions: {} };
    const sessions = { ...(prev.sessions ?? {}) };
    if (target.terminal) sessions[target.terminal] = mode;
    if (target.cwd) sessions[`cwd:${target.cwd}`] = mode;
    const next = { ...prev, default: prev.default || "ask", sessions, updated_at: Date.now() };
    setShared(PERM_SHARED, next);
    cx.notify();

    if (!checking()) {
      const guard = `${home()}/${GUARD_REL}`;
      cx.spawn(async () => {
        await exec("python3", [guard, "set", mode, target.terminal || "", target.cwd || ""]).catch(() => null);
      });
      const opt = OPTIONS.find((o) => o.id === mode);
      notify({
        title: `${target.name || "當前對話"} 權限已切換為：${opt?.label || mode}`,
        body: opt?.tip || "",
        level: "info",
        timeout: 2200,
      });
    }
  }

  hint() {
    const mac = window()?.platform === "macos";
    const mod = { cmd: mac ? "⌘" : "Ctrl+", ctrl: mac ? "⌃" : "Ctrl+", shift: mac ? "⇧" : "Shift+", alt: mac ? "⌥" : "Alt+", option: mac ? "⌥" : "Alt+" };
    const b = keys().find((k) => k.section === "global" && k.action === "app.palette");
    const parts = b && b.keys.endsWith("--") ? [...b.keys.slice(0, -2).split("-"), "-"] : b?.keys.split("-");
    const key = parts && parts.map((p) => mod[p.toLowerCase()] ?? p.toUpperCase()).join("");
    return key ? `${key}  commands` : "commands";
  }

  // Is the permission hook installed (sh install-agents.sh)? Checked at most every 30 s.
  checkGuard(cx) {
    const now = Date.now();
    if (this.guardCheckedAt && now - this.guardCheckedAt < 30000) return;
    this.guardCheckedAt = now;
    // readTextFile only reaches Herdr's own folders, so ask the shell.
    cx.spawn(async (cx) => {
      const r = await exec("sh", ["-c", 'test -f "$1"', "guard", `${home()}/${GUARD_REL}`]).catch(() => null);
      const ready = r ? r.code === 0 : this.guardReady;
      if (ready !== this.guardReady) { this.guardReady = ready; cx.notify(); }
    });
  }

  render(cx) {
    if (this.isPaneHeader || props()?.view === "pane-header") {
      return this.renderPaneHeader();
    }
    this.checkGuard(cx);
    const t = theme();
    const space = spaces().find((s) => s.active);
    const list = agents();
    const needs = list.filter((a) => a.status === "blocked").length;
    const target = this.activeTarget();
    const activeMode = this.currentMode(target);
    const pendingRestore = Number(shared(RESTORE_PENDING_SHARED) ?? 0);
    const label = (icon, text) => h_flex().gap(6).items_center().child(svg(`mods/workspace-chrome/${icon}.svg`).size(13)).child(text);

    return h_flex().id("custom-status-bar").size_full().px(14).gap(14).items_center().bg(t.chrome).border_t(1).border_color(t.border).text_size(11.8).text_color(t.muted)
      .child(label(space?.machine ? "server" : "monitor", space?.machine ?? "This computer"))
      .when(Boolean(space?.branch), (el) => el.child(label("branch", space.branch)))
      .child(h_flex().gap(6).items_center().child(div().size(6).rounded(3).bg(t.dim)).child(`${list.length} ${list.length === 1 ? "agent" : "agents"}`)
        .when(needs > 0, (el) => el.child(div().text_color(t.blocked).child(`· ${needs} ${needs === 1 ? "needs" : "need"} you`))))
      .child(div().flex_1())
      .when(pendingRestore > 0, (el) =>
        el.child(
          div()
            .id("restore-sessions-badge")
            .h(22)
            .px(8)
            .flex()
            .items_center()
            .rounded(6)
            .bg(t.accent)
            .text_color(t.accent_foreground || "#ffffff")
            .text_size(11)
            .font_semibold()
            .cursor_pointer()
            .hover((s) => s.opacity(0.9))
            .tooltip("點擊開啟上次重開機前的 AI Session 恢復清單")
            .on_click(() => this.openRestoreDialog())
            .child(`↻ 恢復對話 (${pendingRestore})`)
        )
      )
      .when(this.guardReady === false, (el) => el.child(
        div().id("perm-switch-off").px(8).py(2).rounded(6).border_1().border_color(t.border).text_size(11).text_color(t.dim)
          .tooltip("權限開關還沒接到 Claude／Codex／agy。\n在 CLI-for-Beginners 資料夾執行 sh install-agents.sh（會逐項詢問）後即可使用。")
          .child("權限開關：未接上 agent")))
      .when(this.guardReady !== false, (el) => el.child(h_flex().id("perm-switch-group").gap(4).items_center().px(5).py(2).rounded(6).bg(t.surface).border_1().border_color(t.border)
        .child(div().px(4).text_size(11).text_color(t.dim).child(`權限 (${target.name || "當前"}):`))
        .children(OPTIONS.map((opt) => {
          const on = activeMode === opt.id;
          return div().id(`perm-btn-${opt.id}`).h(20).px(8).flex().items_center().rounded(4).cursor_pointer()
            .text_size(11).font_semibold()
            .bg(on ? opt.bg : t.chrome)
            .text_color(on ? opt.fg : t.muted)
            .hover((s) => on ? s.opacity(0.92) : s.bg(t.hover).text_color(t.foreground))
            .tooltip(opt.tip)
            .on_click((_e, cx) => this.selectMode(opt.id, target, cx))
            .child(opt.label);
        }))))
      .child(div().id("palette").text_color(t.dim).cursor_pointer().hover((s) => s.text_color(t.foreground)).on_click(() => run("app.palette")).child(this.hint()));
  }
}

function VALID(m) {
  return m === "ask" || m === "safe" || m === "full";
}
