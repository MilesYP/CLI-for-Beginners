// Agent Plans: the agent's plan in Herdr's right panel.
// Roles by props(): { button: true } is the "Plan" button beside the tabs; otherwise the panel itself.
// Data is written by hook/plan.py to <app home>/data/cfb-plans/<terminal>.json.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { spaces, terminals, agents, panes, focused, layout, run, theme, shared, setShared, appHome, readTextFile, watchFolder, props, exec, window } from "herdr";
import * as fs from "fs/promises";

const PANEL = "plans";            // tab id in the panel-body stack
const STALE_MS = 30 * 60 * 1000;  // a plan whose agent has gone stays visible for half an hour
const SUBAGENT_FILE = ".subagents-";
// Same rule as hook/plan.py DISPATCH_TIMEOUT_MS: "dispatched" with no news for 10 minutes counts as finished.
const DISPATCH_TIMEOUT_MS = 10 * 60 * 1000;
const SUBAGENT_STATUS = {
  working: ["Running", "working"], blocked: ["Needs you", "blocked"],
  reported: ["Reported", "done"], done: ["Done", "done"],
  pending: ["Pending", "dim"],
  dispatched: ["Dispatched", "muted"], dispatch_failed: ["Dispatch failed", "blocked"],
  error: ["Error", "blocked"], idle: ["Idle", "dim"], closed: ["Closed", "dim"],
};
const ICON = "mods/cfb-plans/plan.svg";
const SPINNER = "mods/workspace-chrome/spinner.svg";
const REPO = "https://github.com/dendenlarin/herdr-agent-plans";
// Space avatar colors, as cfb-sidebar draws them, so the session head matches the left list.
const AVATAR_COLORS = {
  ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def",
  ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a",
};

// Opens a link in the system browser: Herdr has no command for this.
function openLink(url) {
  const os = window()?.platform;
  const [cmd, args] = os === "windows" ? ["cmd", ["/c", "start", "", url]] : [os === "linux" ? "xdg-open" : "open", [url]];
  exec(cmd, args).catch(() => {});
}

const AGENTS = [["claude", "Claude Code"], ["codex", "Codex"], ["agy", "Antigravity"]];
const hookScript = () => `${appHome().replace(/\/+$/, "")}/mods/cfb-plans/hook/plan.py`;
const dataDir = () => `${appHome().replace(/\/+$/, "")}/data/cfb-plans`;
const clip = (s, n) => (s && s.length > n ? s.slice(0, n - 1).trimEnd() + "…" : s);
const AGY_CHILD_LABEL = /^\s*[└├─\s]*\[(?:子代理|Subagent)\]\s*(.+)$/i;

function planHierarchy(p) {
  const steps = [];
  const rows = [...p.subagents];
  p.steps.forEach((step, index) => {
    const child = (p.app === "antigravity" || p.source === "update_steps") &&
      typeof step.text === "string" && step.text.match(AGY_CHILD_LABEL);
    if (!child) {
      steps.push({ step, index });
      return;
    }
    const parent = steps.at(-1)?.step;
    const task = child[1].trim();
    const status = { completed: "reported", in_progress: "working", pending: "pending" }[step.status];
    const existing = rows.findIndex((s) => s.app === "antigravity" && !s.parentId &&
      (s.task === task || s.name === task) && s.stage?.text === parent?.text);
    if (existing >= 0) {
      const row = rows[existing];
      if (row.status === "dispatched" && status && status !== "pending")
        rows[existing] = { ...row, status };
      return;
    }
    rows.push({
      id: `agy-plan-${index}`, task, fallback: task,
      status, stage: parent,
    });
  });
  const byId = new Map(rows.map((row) => [row.id, row]));
  const children = new Map();
  const byStage = new Map();
  const unassigned = [];
  for (const row of rows) {
    const seen = new Set([row.id]);
    let ancestor = byId.get(row.parentId);
    while (ancestor && !seen.has(ancestor.id)) {
      seen.add(ancestor.id);
      ancestor = byId.get(ancestor.parentId);
    }
    if (byId.has(row.parentId) && !ancestor) {
      if (!children.has(row.parentId)) children.set(row.parentId, []);
      children.get(row.parentId).push(row);
      continue;
    }
    const matches = row.stage ? steps.filter(({ step }) => row.stage.id != null
      ? step.id === row.stage.id && step.text === row.stage.text
      : step.text === row.stage.text) : [];
    if (matches.length === 1) {
      const { index } = matches[0];
      if (!byStage.has(index)) byStage.set(index, []);
      byStage.get(index).push(row);
    } else {
      unassigned.push(row);
    }
  }
  return { steps, children, byStage, unassigned };
}

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

function ago(ms) {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return `${Math.round(s / 3600)} h ago`;
}

function programIcon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

// Text buttons in the header icons' style: 26px, radius 6, no fill until hover, a 14px Lucide icon.
// The icon's color carries the state, not the background.
function ghost(t, id, { icon, iconColor, label, tooltip, spin, onClick }) {
  const glyph = svg(spin ? SPINNER : icon).size(14).flex_none().text_color(spin ? t.working : iconColor ?? t.dim);
  return h_flex().id(id).flex_none().h(26).px(8).gap(6).items_center().rounded(6).cursor_pointer()
    .text_size(12).text_color(t.muted).hover((s) => s.bg(t.hover).text_color(t.foreground))
    .when(Boolean(tooltip), (el) => el.tooltip(tooltip))
    .on_click(onClick)
    .child(spin ? glyph.spin(1100) : glyph)
    .child(label);
}

const appName = (app) => (app === "codex" ? "Codex" : app === "claude-code" ? "Claude" : app === "antigravity" ? "Antigravity" : "Agent");

export default class AgentPlans extends View {
  init(_props, cx) {
    if (props()?.button) {
      this.button = true;
      // The built-in tab bar remembers the open panel per space only for ids in this list.
      const panels = shared("workspace.panels") ?? ["files", "changes"];
      if (!panels.includes(PANEL)) setShared("workspace.panels", [...panels, PANEL]);
      return;
    }
    this.plans = []; this.subagents = new Map(); this.sig = ""; this.watching = false;
    this.pick = {};   // picked agent per tab
    this.confirmClear = null;   // pending confirmation for the bottom Clear button
    this.open = {};   // open stage per plan key (null: all folded)
    this.openSubagents = new Map();
    this.lastCodexSync = null;
    this.hooks = null;          // plan.py status reply: { claude: {present, connected}, codex: {...} }
    this.hookError = false;     // python3 failed to run
    this.showConnect = false;   // Connect row opened with the gear
    this.refresh(cx);
    this.checkHooks(cx);
    // Backup for watchFolder; only a few small files to read. Redraw only on changes.
    cx.timer.every(3000, (cx) => this.refresh(cx));
    // Once a minute: "N min ago" and the hook check (it calls cx.notify()).
    cx.timer.every(60000, (cx) => this.checkHooks(cx));
  }

  // ---------- data ----------

  forceRefresh(cx) {
    this.sig = "";
    this.lastCodexSync = null;
    this.loading = false;
    this.refresh(cx);
    this.checkHooks(cx);
    cx.notify();
  }

  refresh(cx) {
    if (this.loading) return;
    this.loading = true;
    cx.spawn(async (cx) => {
      try {
        const dir = dataDir();
        let names = [];
        try { names = (await fs.readdir(dir)).filter((n) => n.endsWith(".json") &&
          (!n.startsWith(".") || n.startsWith(SUBAGENT_FILE))); } catch {}
        const plans = [];
        const subagents = new Map();
        for (const name of names) {
          try {
            const p = JSON.parse(await readTextFile(`${dir}/${name}`));
            if (name.startsWith(SUBAGENT_FILE)) {
              if (p.subagents && typeof p.subagents === "object")
                subagents.set(name.slice(SUBAGENT_FILE.length, -5), p);
            } else if (Array.isArray(p.steps) && p.steps.length) {
              plans.push({ ...p, key: name.slice(0, -5) });
            }
          } catch {}
        }
        const sig = JSON.stringify([plans, [...subagents]]);
        if (sig !== this.sig) {
          this.sig = sig; this.plans = plans; this.subagents = subagents; cx.notify();
        }
        if (!this.watching) this.watch(dir, cx);
        // Older Codex turns can miss lifecycle events. Read only the shown local conversation.
        const focus = focused();
        const active = plans.find((p) => p.key === (focus?.agent ?? focus?.terminal));
        const now = Date.now();
        if (active?.app === "codex" && active.session && active.started && now - active.updated < STALE_MS &&
            (this.lastCodexSync?.key !== active.key || now - this.lastCodexSync.at >= 3000)) {
          this.lastCodexSync = { key: active.key, at: now };
          await exec("python3", [hookScript(), "--terminal", active.key, "codex-sync"]).catch(() => {});
        }
      } finally { this.loading = false; }
    });
  }

  watch(dir, cx) {
    this.watching = true;
    cx.spawn(async (cx) => {
      try {
        await fs.mkdir(dir, { recursive: true });
        for (;;) { await watchFolder(dir); this.refresh(cx); }
      } catch { this.watching = false; }
    });
  }

  // Are the hooks connected? Ask the script itself; it also connects and disconnects them.
  checkHooks(cx, args = ["status"]) {
    cx.spawn(async (cx) => {
      try {
        const r = await exec("python3", [hookScript(), ...args]);
        this.hooks = JSON.parse(r.stdout);
        this.hookError = false;
        this.configError = this.hooks.error ?? null;
      } catch { this.hookError = true; }
      this.busy = null;
      cx.notify();
    });
  }

  // Stage marks, Clear: plan.py edits the plan file under its lock; the folder watch redraws.
  editPlan(cx, key, args) {
    cx.spawn(async (cx) => {
      try { await exec("python3", [hookScript(), "--terminal", key, ...args]); } catch {}
      this.refresh(cx);
    });
  }

  clearPlan(cx, key) {
    this.confirmClear = null;
    delete this.open[key];
    this.editPlan(cx, key, ["clear"]);
  }

  // "Connect: [Claude Code] [Codex]": a click connects or disconnects the agent's hooks.
  connectRow(t) {
    const present = AGENTS.filter(([id]) => this.hooks?.[id]?.present);
    const line = (text) => div().text_size(12).text_color(t.dim).whitespace_normal().line_height(1.4).child(text);
    if (this.hookError) return v_flex().px(18).py(10).child(line("Agent Plans needs python3 on PATH to connect agents."));
    const err = this.configError ? line(`Couldn't change ${this.configError}`) : null;
    if (!present.length) return null;
    const missing = present.some(([id]) => !this.hooks[id].connected || this.hooks[id].outdated);
    if (!missing && !this.showConnect) return null;
    const outdated = present.some(([id]) => this.hooks[id].outdated);
    return v_flex().flex_none().gap(6).px(18).py(10).border_t(1).border_color(t.border)
      .child(h_flex().gap(2).items_center().flex_wrap()
        .child(div().text_size(12).text_color(t.dim).mr(6).child("Connect"))
        .children(present.map(([id, label]) => {
          const on = this.hooks[id].connected;
          const old = on && this.hooks[id].outdated;   // connected by an older version: reconnect
          // connected: check in `done`; outdated: refresh in `working`; not connected: plug in `dim`.
          return ghost(t, `ap-connect-${id}`, {
            icon: `mods/cfb-plans/${old ? "refresh" : on ? "check" : "plug"}.svg`,
            iconColor: old ? t.working : on ? t.done : t.dim,
            label, spin: this.busy === id,
            tooltip: old ? `Update Agent Plans hooks in ${label}` : on ? `Disconnect ${label}` : `Add Agent Plans hooks to ${label}.\nThis edits ${label}'s settings${id === "agy" ? "" : " and adds a short note to each message asking the agent to publish its steps here, which changes how it replies"}. Click again to remove.`,
            onClick: (_e, cx) => {
              if (this.busy) return;
              this.busy = id;
              this.checkHooks(cx, [on && !old ? "disconnect" : "connect", id]);
            },
          });
        })))
      .when(outdated, (el) => el.child(line("New hooks in this version: click ↻ to update.")))
      .when(Boolean(this.hooks.codex?.connected), (el) => el.child(line("Approve once in Codex: /hooks")))
      .when(Boolean(err), (el) => el.child(err));
  }

  // Plans of the agents in the shown tab: live and recently closed.
  forTab(spaceId, tabId) {
    const all = terminals();
    const terms = new Map(all.map((t) => [t.address, t]));
    const ags = new Map(agents().map((a) => [a.address, a]));
    const paneByTerm = new Map(panes().filter((p) => p.terminal).map((p) => [p.terminal, p]));
    const candidates = new Map(this.plans.map((p) => [p.terminal, p]));
    const parents = new Set(all.filter((t) => t.parent).map((t) => t.parent));
    for (const address of new Set([...parents, ...this.subagents.keys()])) {
      if (!candidates.has(address) && terms.has(address))
        candidates.set(address, { key: address, terminal: address, steps: [] });
    }
    return [...candidates.values()]
      .map((p) => {
        const term = terms.get(p.terminal);
        const agent = ags.get(p.terminal);
        const pane = paneByTerm.get(p.terminal);
        const space = agent?.space ?? term?.labels?.["herdr.space"] ??
          (pane?.tab === tabId ? spaceId : null);
        const tab = agent?.tab ?? pane?.tab ?? term?.labels?.["herdr.tab"] ?? null;
        const history = this.subagents.get(p.terminal);
        const terminalApp = agent?.app ?? term?.agent;
        const sameApp = !terminalApp || terminalApp === history?.app ||
          (history?.app === "antigravity" && ["agy", "gemini", "gemini-cli"].includes(terminalApp));
        const sameSession = history?.app !== "antigravity" || p.source !== "update_steps" || p.session === history.session;
        const native = history && sameApp && sameSession
          ? Object.entries(history.subagents).map(([id, row]) => ({
            ...row,
            status: row.status === "dispatched" && Date.now() - (row.updated ?? Date.now()) > DISPATCH_TIMEOUT_MS
              ? "reported" : row.status,
            id: `cli-${id}`, fallback: id, app: history.app,
            parentId: row.parent_agent_id ? `cli-${row.parent_agent_id}` : null,
          })).sort((a, b) => (a.started ?? a.updated ?? 0) - (b.started ?? b.updated ?? 0))
          : [];
        const descendants = [];
        const visited = new Set([p.terminal]);
        for (const parent of visited) {
          for (const child of all) {
            if (child.parent !== parent || visited.has(child.address)) continue;
            visited.add(child.address);
            descendants.push({
              id: `term-${child.address}`, name: child.name || child.program?.name,
              fallback: child.address, task: child.labels?.task || child.task,
              status: child.state === "live" ? child.status : "closed",
              parentId: parent === p.terminal ? null : `term-${parent}`,
            });
          }
        }
        // Live while its agent runs there. A shell left behind (the agent exited, or the terminal
        // came back after a reboot under the same address) doesn't keep an old plan up.
        const live = Boolean(agent) || (term?.state === "live" &&
          (term.agent === p.app || (native.length && terminalApp) || descendants.length > 0));
        return { ...p, app: p.app ?? (native.length ? history.app : null), term, agent, space, tab, live,
          activity: Math.max(p.updated ?? 0, native.length ? history.updated ?? 0 : 0),
          subagents: [...native, ...descendants] };
      })
      .filter((p) => p.space === spaceId && p.tab === tabId && (p.steps.length || p.subagents.length) &&
        (p.live || Date.now() - p.activity < STALE_MS))
      .sort((a, b) => (Number(b.live) - Number(a.live)) || b.activity - a.activity);
  }

  // ---------- button ----------

  renderButton(t) {
    const root = layout(), panel = find(root, "panel"), body = find(root, "panel-body");
    const on = Boolean(panel && !panel.hidden && body?.active === PANEL);
    return h_flex().size_full().items_center().justify_end().pr(10).bg(t.chrome).border_b(1).border_color(t.border)
      .child(
        h_flex().id("agent-plans-button").h(26).px(8).gap(5).flex_none().items_center().rounded(6)
          .text_size(12).bg(on ? t.selected : t.chrome).text_color(on ? t.foreground : t.muted)
          .hover((s) => s.bg(t.hover))
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .on_click(() => {
            if (on) run("layout.hide", { id: "panel" });
            else { run("layout.select", { stack: "panel-body", child: PANEL }); run("layout.show", { id: "panel" }); }
          })
          .child(svg(ICON).size(14))
          .child("Plan"),
      );
  }

  // ---------- panel ----------

  mark(t, status, spinning) {
    const box = () => div().size(18).flex_none().rounded(9).flex().items_center().justify_center();
    if (status === "completed") return box().bg(t.done).text_size(11).font_bold().text_color(t.background).child("✓");
    if (status === "in_progress")
      return spinning ? box().child(svg(SPINNER).size(16).text_color(t.working).spin(1100)) : box().border(2).border_color(t.working);
    return box().border(1.5).border_color(t.dim);
  }

  pill(t, status, live) {
    const make = (color, text) =>
      h_flex().flex_none().gap(5).items_center().px(8).h(22).rounded(11).bg(color + "1f")
        .child(div().size(6).rounded(3).bg(color))
        .child(div().text_size(12).text_color(color).child(text));
    if (!live) return make(t.dim, "closed");
    if (status === "working") return make(t.working, "working");
    if (status === "blocked") return make(t.blocked, "needs you");
    if (status === "done") return make(t.done, "done");
    return make(t.dim, "idle");
  }

  // The plan's space and session, drawn as the left Agents list draws them: the
  // space's header (color bar, bold name, tinted ground), then the agent's row.
  // Display only.
  // The plan's space, for the panel's top bar: color bar, bold name, and terminal badge.
  // Returns { node, tint } so the top bar fills full-bleed with the space's tinted ground.
  spaceHead(t, p) {
    const space = (p?.space ? spaces().find((s) => s.id === p.space) : null) ?? spaces().find((s) => s.active);
    if (!space) return { node: null, tint: null };
    const key = (shared("space.colors") ?? {})[space.id] ?? "ansi6";
    const accent = key.startsWith("#") ? key : (AVATAR_COLORS[key] ?? t[key] ?? t.dim);
    const tint = /^#[0-9a-f]{6}$/i.test(accent) ? accent + "1f" : t.hover;
    const termId = p?.terminal || p?.term?.address || focused()?.terminal || null;
    const node = h_flex().flex_shrink(1).min_w(0).gap(8).items_center()
      .child(div().w(5).h(20).rounded(3).flex_none().bg(accent))
      .child(div().min_w(0).truncate().text_size(16.5).font_bold().text_color(t.foreground).child(space.name))
      .when(Boolean(termId), (el) => el.child(
        div().flex_none().px(6).py(2).rounded(5).bg(t.background).text_size(11.5).font_semibold().text_color(t.muted).tooltip(`終端代號：${termId}`).child(termId)
      ));
    return { node, tint };
  }

  sessionHead(t, p, status, where) {
    const app = p.app ?? p.agent?.app ?? p.term?.app;
    const unread = (shared("better-sidebar.unread") ?? []).includes(p.terminal);
    const shown = !p.live ? "closed" : unread && status === "idle" ? "done" : status;
    // No padding: the icon lines up with the plan title below.
    return h_flex().h(30).gap(8).items_center()
      .child(programIcon(p.agent?.program ?? p.term?.program, 17, t.foreground))
      .child(div().flex_1().min_w(0).truncate().text_size(15).font_medium().text_color(t.foreground)
        .tooltip(appName(app)).child(where || appName(app)))
      .when(Boolean(p.agent?.pinned), (el) => el.child(svg("mods/cfb-plans/pin.svg").size(14).flex_none().text_color(t.dim)))
      .child(this.statusMark(t, shown));
  }

  // The left list's status marks: spinner working, "Needs you" blocked, dot done, ring idle.
  statusMark(t, status) {
    if (status === "working") return svg(SPINNER).size(14).mx(1).flex_none().text_color(t.working).spin(900);
    if (status === "blocked")
      return div().flex_none().px(6).h(18).rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold()
        .text_color(t.blocked).flex().items_center().child("Needs you");
    if (status === "done") return div().size(9).mx(3).flex_none().rounded(5).bg(t.done);
    if (status === "closed") return div().flex_none().text_size(11).text_color(t.dim).child("closed");
    return div().size(9).mx(3).flex_none().rounded(5).border(1.5).border_color(t.idle ?? t.dim);
  }

  chips(t, list, selected, tabId) {
    return h_flex().id("ap-chips").flex_none().gap(2).px(14).pb(10).flex_wrap().children(
      list.map((p) => {
        const on = p.key === selected.key;
        return h_flex().id(`ap-chip-${p.key}`).h(26).px(8).gap(6).items_center().rounded(6).cursor_pointer()
          .text_size(12).text_color(on ? t.foreground : t.muted).when(on, (el) => el.bg(t.selected))
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { this.pick[tabId] = p.key; cx.notify(); })
          .child(programIcon(p.agent?.program ?? p.term?.program, 13, t.foreground))
          .child(div().max_w(120).truncate().child(p.agent?.tab_name || p.term?.where || p.key));
      }),
    );
  }

  // The stage's mark, clicked: done <-> not done (plan.py toggle).
  markButton(t, p, s, i, spinning) {
    const done = s.status === "completed";
    return div().id(`ap-mark-${p.key}-${i}`).rounded(9).cursor_pointer()
      .hover((st) => st.bg(t.hover))
      .tooltip(done ? "Mark not done" : "Mark done")
      .on_click((_e, cx) => { cx.stop_propagation(); this.editPlan(cx, p.key, ["toggle", String(i + 1)]); })
      .child(this.mark(t, s.status, spinning));
  }

  stage(t, p, s, i, number, isOpen, spinning) {
    const items = Array.isArray(s.items) ? s.items : [];
    const current = s.status === "in_progress";
    const done = s.status === "completed";
    // For the current step Claude gives an "-ing" form (activeForm).
    const text = current && s.active ? s.active : s.text;
    const head = h_flex().gap(8).items_start()
      .child(div().w(20).flex_none().pt(1).text_size(12).text_color(t.dim).child(String(number)))
      .child(div().flex_1().min_w(0).whitespace_normal().line_height(1.35).text_size(14)
        .text_color(done ? t.dim : current ? t.foreground : t.muted)
        .when(current, (el) => el.font_medium())
        .child(text || "—"))
      .when(items.length > 0, (el) => el.child(
        div().flex_none().pt(1).text_size(12).text_color(t.dim).child(isOpen ? "▾" : `${items.length} ▸`)))
      .child(div().flex_none().pt(1).child(this.markButton(t, p, s, i, spinning)));
    const card = v_flex().id(`ap-stage-${p.key}-${i}`).flex_none().gap(7).px(12).py(8).rounded(8)
      .bg(current ? t.raised : t.surface)
      .when(items.length > 0, (el) => el.cursor_pointer().hover((st) => st.bg(t.hover))
        .on_click((_e, cx) => { this.open[p.key] = isOpen ? null : i; cx.notify(); }))
      .child(head);
    if (isOpen && items.length)
      card.child(v_flex().gap(5).pl(28).children(items.map((it, j) =>
        h_flex().id(`ap-item-${p.key}-${i}-${j}`).gap(8).items_start()
          .child(div().flex_none().text_size(13).text_color(t.dim).child("•"))
          .child(div().flex_1().min_w(0).whitespace_normal().line_height(1.4).text_size(13)
            .text_color(done ? t.dim : t.muted).child(it)))));
    return card;
  }

  plan(t, p) {
    const hierarchy = planHierarchy(p);
    const steps = hierarchy.steps.map(({ step }) => step);
    const done = steps.filter((s) => s.status === "completed").length;
    const curIdx = hierarchy.steps.find(({ step }) => step.status === "in_progress")?.index;
    const status = p.agent?.status ?? (typeof p.term?.status === "string" ? p.term.status : null);
    const spinning = p.live && status === "working";
    const where = p.agent?.tab_name || p.term?.where || "";
    // One stage is open: the clicked one, else the current one.
    const openIdx = p.key in this.open ? this.open[p.key] : curIdx;
    const msg = spinning ? p.term?.report?.msg : null;
    const all = done === steps.length;

    return v_flex().gap(12)
      .child(
        v_flex().gap(8).px(4)
          .child(this.sessionHead(t, p, status, where))
          .when(Boolean(p.title), (el) => el.child(div().text_size(14).font_semibold().whitespace_normal()
            .line_height(1.3).text_color(t.foreground).child(clip(p.title, 140))))
          .when(steps.length > 0, (el) => el.child(h_flex().gap(10).items_center()
            .child(div().flex_none().text_size(12.5).text_color(t.muted).child(`${done} of ${steps.length}`))
            .child(div().flex_1().h(4).rounded(2).bg(t.border).child(
              div().h(4).rounded(2).bg(all ? t.done : t.working)
                .w(`${Math.max(2, Math.round((done / steps.length) * 100))}%`))))),
      )
      .child(v_flex().gap(5).children(hierarchy.steps.map(({ step, index }, ordinal) =>
        v_flex().gap(3)
          .child(this.stage(t, p, step, index, ordinal + 1, openIdx === index, spinning))
          .children((hierarchy.byStage.get(index) ?? []).map((row) =>
            this.subagentRow(t, p, row, hierarchy.children, 0))))))
      .children(hierarchy.unassigned.map((row) => this.subagentRow(t, p, row, hierarchy.children, 0)))
      .child(all && steps.length > 0 ? this.complete(t, p) : h_flex().gap(8).px(4).text_size(12).text_color(t.dim)
        .child(div().flex_1().min_w(0).truncate().child(msg ? clip(msg, 90) : ""))
        .when(Boolean(p.updated), (el) => el.child(div().flex_none().child(`updated ${ago(p.updated)}`)))
        .child(this.clearButton(t, p.key)));
  }

  subagentRow(t, p, subagent, children, depth) {
    const id = `ap-subagent-${p.key}-${subagent.id}`;
    const branch = children.get(subagent.id) ?? [];
    const steps = Array.isArray(subagent.steps) ? subagent.steps : [];
    const [status, color] = SUBAGENT_STATUS[subagent.status] ?? ["Unknown", "dim"];
    const expandable = branch.length > 0 || steps.length > 0;
    const open = expandable && (this.openSubagents.get(id) ?? (branch.length > 0));
    const title = (typeof subagent.task === "string" && subagent.task) ||
      (subagent.name && subagent.name !== "default" ? subagent.name :
      `Agent ${subagent.fallback.slice(0, 8)}`);
    return v_flex().ml(depth === 0 ? 26 : depth < 6 ? 14 : 0).min_w(0).border_l(1).border_color(t.border)
      .child(h_flex().id(id).px(9).py(5).gap(7).items_center().rounded(6)
        .when(expandable, (el) => el.cursor_pointer().hover((style) => style.bg(t.hover))
          .on_click((_e, cx) => { this.openSubagents.set(id, !open); cx.notify(); }))
        .child(div().flex_none().text_size(12).text_color(t.dim)
          .child(expandable ? (open ? "▾" : "▸") : "└"))
        .child(div().flex_1().min_w(0).truncate().text_size(13).tooltip(title).child(title))
        .child(div().flex_none().text_size(11).text_color(t[color]).child(status)))
      .when(open, (row) => row
        .when(steps.length > 0, (el) => el.child(v_flex().gap(4).pl(25).pr(9).pb(6)
          .children(steps.map((step) => h_flex().gap(6).items_start()
            .child(div().flex_none().text_size(12)
              .text_color(step.status === "completed" ? t.done : step.status === "in_progress" ? t.working : t.dim)
              .child(step.status === "completed" ? "✓" : step.status === "in_progress" ? "●" : "○"))
            .child(div().flex_1().min_w(0).text_size(12).text_color(t.muted).whitespace_normal().child(step.text))))))
        .children(branch.map((child) => this.subagentRow(t, p, child, children, depth + 1))));
  }

  clearButton(t, key) {
    const asking = this.confirmClear?.key === key && Date.now() < this.confirmClear.expiresAt;
    return ghost(t, `ap-clear-${key}`, {
      icon: "mods/cfb-plans/trash.svg",
      iconColor: asking ? t.blocked : undefined,
      label: asking ? "Clear?" : "Clear",
      tooltip: asking ? "Click again to delete this plan" : "Clear plan",
      onClick: (_e, cx) => {
        if (this.confirmClear?.key === key && Date.now() < this.confirmClear.expiresAt) {
          return this.clearPlan(cx, key);
        }
        const confirmation = { key, expiresAt: Date.now() + 3000 };
        this.confirmClear = confirmation;
        cx.timer.after(3000, (cx) => {
          if (this.confirmClear === confirmation) {
            this.confirmClear = null;
            cx.notify();
          }
        });
        cx.notify();
      },
    });
  }

  // Every stage done: a banner with Clear in place of the activity line.
  complete(t, p) {
    return h_flex().gap(8).pl(12).pr(5).h(36).items_center().rounded(10).bg(t.done + "1f").text_size(12.5)
      .child(svg("mods/cfb-plans/check.svg").size(14).flex_none().text_color(t.done))
      .child(div().flex_none().text_color(t.done).font_medium().child("Plan complete"))
      .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.dim).child(ago(p.updated ?? 0)))
      .child(this.clearButton(t, p.key));
  }

  empty(t) {
    const line = (text, color = t.dim) => div().text_size(13).text_color(color).whitespace_normal().line_height(1.45).child(text);
    return v_flex().gap(10).px(6).py(4)
      .child(line("No plan in this tab yet.", t.muted))
      .child(line("Approve a plan in Claude Code plan mode or Codex Plan Mode, and its stages show up here."));
  }

  render(cx) {
    const t = theme();
    if (this.button) return this.renderButton(t);
    const space = spaces().find((s) => s.active);
    const tab = space?.tabs.find((x) => x.active);
    const list = tab ? this.forTab(space.id, tab.id) : [];
    // Default: the focused agent, else the picked one, else the newest.
    const f = focused();
    const focusedKey = list.find((p) => p.terminal && (p.terminal === f?.agent || p.terminal === f?.terminal))?.key;
    const pickedKey = tab && list.some((p) => p.key === this.pick[tab.id]) ? this.pick[tab.id] : null;
    const selected = list.find((p) => p.key === (pickedKey ?? focusedKey)) ?? list[0];
    const row = this.connectRow(t);
    const header = this.spaceHead(t, selected);

    return v_flex().id("ap-root").size_full().min_h(0).rounded(10).overflow_hidden().bg(t.background).border_1().border_color(t.border).text_color(t.foreground)
      // The top bar carries the plan's space full-bleed across the header; the tools stay right.
      .child(h_flex().w_full().h(48).flex_none().pl(12).pr(10).gap(6).items_center().border_b(1).border_color(t.border)
        .when(Boolean(header.tint), (el) => el.bg(header.tint))
        .child(header.node ?? div().flex_none().text_size(14).font_semibold().child("Plan"))
        .child(div().flex_1().min_w(0))
        .child(div().id("ap-agents").size(26).flex_none().rounded(6).flex().items_center().justify_center()
          .text_color(this.showConnect ? t.foreground : t.dim).cursor_pointer().tooltip("Connected agents")
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => { this.showConnect = !this.showConnect; cx.notify(); })
          .child(svg("mods/cfb-plans/settings.svg").size(15)))
        .child(div().id("ap-refresh").size(26).flex_none().rounded(6).flex().items_center().justify_center()
          .text_color(t.dim).cursor_pointer().tooltip("重新讀取 Plan")
          .hover((s) => s.bg(t.hover).text_color(t.foreground))
          .on_click((_e, cx) => this.forceRefresh(cx))
          .child(svg("mods/cfb-plans/refresh.svg").size(15))))
      .when(list.length > 1, (el) => el.child(div().pt(8).child(this.chips(t, list, selected, tab.id))))
      .child(v_flex().id("ap-scroll").flex_1().min_h(0).px(12).pt(8).pb(12).overflow_y_scrollbar()
        .child(selected ? this.plan(t, selected) : this.empty(t)))
      .when(Boolean(row), (el) => el.child(row));
  }
}
