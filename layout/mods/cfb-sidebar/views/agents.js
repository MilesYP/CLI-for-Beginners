// Adapted from Herdr's shipped agents mod, with grouping by main space and by
// name prefix. Agents in grouped or priority views; parents take their most urgent sub-agent's place.

import { div, image, svg } from "gpui-kit";
import { v_flex, h_flex, Popup, ScrollHandle } from "gpui-base";
import {
  agents,
  terminals,
  panes,
  focused,
  spaces,
  run,
  theme,
  shared,
  setShared,
  setAgentOrder,
  window,
  layout,
  settings,
} from "herdr";
import { findNode } from "./find-node.js";
import { loadSettings } from "../settings.js";
import { DEFAULT_SETTINGS } from "../defaults.js";
import { TEXT, Icon, IconButton, GroupHeader, Menu, MenuLabel, MenuOption, Rail, compactIconSize, shortName } from "./ui.js";

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const narrow = () => (findNode(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

// To the rail (on macOS wide enough for the traffic lights), or back to the width it had.
function toggleSidebar() {
  const width = findNode(layout(), "sidebar")?.size?.px;
  if (!narrow()) setShared("sidebar.width", width);
  // Mods edited before the rail went by width still read the flag.
  setShared("sidebar.collapsed", !narrow());
  run("layout.resize", {
    id: "sidebar",
    px: narrow() ? (shared("sidebar.width") ?? 268) : window()?.platform === "macos" ? 76 : 44,
  });
}

// Drops what an agent puts before its title: a status glyph or spinner and the
// separator after it ("✦  Working", "⠋ - Thinking"), and Codex's blinking
// "[ ! ] " / "[ . ] " mark. Stops at an opening bracket or quote, so a title
// that starts with one ("[web] login") keeps it.
const clean = (s) =>
  (s ?? "")
    .replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "")
    .replace(/^\[ [!.] \] /, "")
    .trim();

function lead(tab, all) {
  const mine = all.filter((p) => p.tab === tab.id && p.terminal);
  return mine.find((p) => p.program?.agent) ?? mine.find((p) => p.focused) ?? mine[0];
}

function title(tab, l) {
  const prog = l?.program?.name;
  const live = clean(l?.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((l?.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling =
    live &&
    live !== (l?.terminal ?? l?.address) &&
    live !== prog &&
    !path &&
    !live.includes("@") &&
    live.toLowerCase() !== l?.program?.key;
  // A tab nobody named takes the agent's own title, as Herdr's tab bar does.
  return (tab.name === prog || !tab.named) && telling ? live : tab.name;
}
const RANK = { blocked: 4, done: 3, working: 2, idle: 1 };
// A sub-agent without a pane isn't in agents(): its raw word, error counting as
// blocked. It's never done: it reports to its parent, and the parent's done is the news.
const kidStatus = (k, listed) => {
  const s = listed.get(k.address) ?? k.status;
  return s === "error" ? "blocked" : s === "done" ? "idle" : s;
};
const SORTS = [
  { id: "priority", label: "Priority", icon: "clock" },
  { id: "grouped", label: "Grouped by space", icon: "layers" },
  { id: "parent", label: "Grouped by main space", icon: "git-branch" },
  { id: "prefix", label: "Grouped by prefix", icon: "tag" },
];
const sortOf = () => SORTS.find((s) => s.id === shared("agents.sort")) ?? SORTS[0];
// Set by the spaces view when a space is clicked: { id, at }. This view scrolls that
// space's group to the top of its list, once per click.
const REVEAL = "better-sidebar.reveal-space";
const SECTION = { 4: "Needs you", 3: "Done", 2: "Working", 1: "Idle" };
const SECTION_STATUS = { 4: "blocked", 3: "done", 2: "working" };
const AVATAR_COLORS = {
  ansi6: "#22a99a",
  ansi3: "#e3814f",
  ansi4: "#5b8def",
  ansi5: "#8b7cf6",
  ansi2: "#3fae6a",
  ansi1: "#d9649a",
};

// PR-12, INS-4 and PLAT-work, also after a folder such as feature/INS-4: capitals
// need nothing more, while lower case needs a number so herdr-mods is no prefix.
const PREFIX = /(?:^|\/)(?:([A-Z][A-Z0-9]*)-\S|([A-Za-z][A-Za-z0-9]*)-\d)/;
export function namePrefix(...names) {
  for (const name of names) {
    const match = PREFIX.exec(name ?? "");
    if (match) return (match[1] ?? match[2]).toUpperCase();
  }
  return null;
}

// How `sort` gathers agents: a group's key and heading. Null keeps priority's sections.
function grouping(sort, tabName) {
  if (sort === "grouped") return (a) => ({ id: `sp-${a.space}`, label: a.space_name || "" });
  if (sort === "parent") {
    const parents = shared("better-sidebar.space-parents") ?? {};
    return (a) => {
      const parent = parents[a.space];
      return parent
        ? { id: `repo-${parent.key}`, label: parent.label }
        : { id: `sp-${a.space}`, label: a.space_name || "" };
    };
  }
  if (sort === "prefix")
    return (a) => {
      const prefix = namePrefix(a.space_name, tabName(a));
      return prefix
        ? { id: `prefix-${prefix}`, label: `${prefix}-` }
        : { id: "prefix-none", label: "No prefix" };
    };
  return null;
}

function duration(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

// The agent's icon from the app's program table: a one-color glyph or a picture.
function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint
    ? svg(p.icon).size(size).flex_none().text_color(color)
    : image(p.icon).w(size).h(size).flex_none();
}

function agentRowSurface(t, focused, radius = 8) {
  const row = h_flex().rounded(radius);
  if (!focused) return row.hover((s) => s.bg(t.hover));

  const tintable = /^#[0-9a-f]{6}$/i.test(t.accent);
  const background = tintable ? t.accent + "48" : t.selected;
  const outline = tintable ? t.accent + "d9" : t.accent;
  // The focus outline stays out of the row's layout, including on the narrow rail.
  return row.relative().bg(background).child(
    div().absolute().top(0).right(0).bottom(0).left(0)
      .rounded(radius).border_1().border_color(outline),
  );
}

// What a row calls an agent: its tab's title, or failing that its own.
function agentLabel(paneByTab = new Map(), tabCounts = new Map()) {
  const allSpaces = spaces();
  const spaceById = new Map(allSpaces.map((s) => [s.id, s]));
  const tabs = allSpaces.flatMap((s) => s.tabs);
  const agyTitles = shared("herdr.agy-titles") ?? {};
  const byTerm = agyTitles.by_term ?? {};
  const byCwd = agyTitles.by_cwd ?? {};

  return (a) => {
    const tab = tabs.find((candidate) => candidate.id === a.tab);
    const pane = tab ? paneByTab.get(tab.id) : null;
    const raw = !tab
      ? (a.title || a.program?.name || "")
      : (() => {
          const many = tabCounts.get(tab.id) > 1;
          return title(many ? { ...tab, named: false } : tab, many ? a : pane);
        })();

    const progName = a.program?.name || pane?.program?.name || "";
    if (!raw || raw === "Antigravity" || raw === progName) {
      const sp = spaceById.get(a.space);
      const cwd = pane?.cwd || a.cwd || sp?.folder || "";
      const fallback = byTerm[a.address] || (cwd && byCwd[cwd]) || "";
      if (fallback && fallback !== "Antigravity") return fallback;
    }
    return raw;
  };
}

// Same group next to each other, so the list reads, and next-agent keys move, in order.
function gatherGroups(list, groupOf, sortId) {
  const gathered = new Map();
  for (const a of list) {
    const { id } = groupOf(a);
    gathered.set(id, [...(gathered.get(id) ?? []), a]);
  }
  // A pinned agent leads its own group instead of leaving it.
  for (const [id, members] of gathered)
    gathered.set(id, [...members.filter((a) => a.pinned), ...members.filter((a) => !a.pinned)]);
  const ids = [...gathered.keys()];
  if (sortId === "prefix")
    ids.sort((x, y) => (x === "prefix-none") - (y === "prefix-none") || x.localeCompare(y));
  return ids.flatMap((id) => gathered.get(id));
}

export class Agents {
  init(_props, cx) {
    this.sortOpen = false;
    this.sortFocus = cx.focus_handle();
    this.folded = new Set();
    // Each agent's last state and when it changed (ms), kept across restarts.
    try {
      this.changed = JSON.parse(localStorage.getItem("changed") ?? "{}");
    } catch {
      this.changed = {};
    }
    if (!this.changed || typeof this.changed !== "object" || Array.isArray(this.changed)) this.changed = {};
    // Pins kept by this mod before Herdr kept them with the terminal: they are
    // handed over once, then the core holds them.
    try {
      this.pendingPins = JSON.parse(localStorage.getItem("pins") ?? "[]");
    } catch {
      this.pendingPins = [];
    }
    if (!Array.isArray(this.pendingPins)) this.pendingPins = [];
    this.migratingPins = new Set();
    this.nameBy = DEFAULT_SETTINGS.agent_name;
    this.menu = null;
    this.pressed = null;
    try {
      const savedUnread = JSON.parse(localStorage.getItem("agents.unread") ?? "[]");
      this.unread = new Set(Array.isArray(savedUnread) ? savedUnread : []);
    } catch {
      this.unread = new Set();
    }
    this.forceRead = new Set();
    // Scrolling the list from code: init's cx is an AsyncContext, safe to keep.
    this.cx = cx;
    this.scroll = ScrollHandle.new();
    this.revealSeen = shared(REVEAL)?.at ?? 0;
    this.listHeight = 0;
    this.tail = 0;
    // Each row's last height (script px) by key, to find where a group starts.
    this.rowHeights = new Map();
    this.marker = null;
    cx.timer.every(30000, (cx) => cx.notify());
    // The spaces view reports problems with the settings; this one only needs the name.
    cx.spawn(async (cx) => {
      const { settings } = await loadSettings("cfb-sidebar", DEFAULT_SETTINGS);
      this.nameBy = settings.agent_name;
      cx.notify();
    });
  }

  // Stamps agents whose state changed. Done and idle count as one: looking at a
  // finished agent turns done into idle, and looking isn't the agent doing anything.
  track(list, now) {
    let dirty = false;
    for (const a of list) {
      const s = a.status === "done" ? "idle" : a.status;
      if (this.changed[a.address]?.s === s) continue;
      this.changed[a.address] = { s, at: now };
      dirty = true;
    }
    if (!dirty) return;
    // Gone and old: the list alone is empty right after a start.
    const listed = new Set(list.map((a) => a.address));
    for (const [k, c] of Object.entries(this.changed))
      if (!listed.has(k) && now - c.at > 30 * 86400000) delete this.changed[k];
    localStorage.setItem("changed", JSON.stringify(this.changed));
  }

  // Hands the pins this mod kept over to the core, which keeps them with the
  // terminal: every Herdr client shows them, and they end with the agent.
  migratePins(all) {
    const listed = new Map(all.filter((t) => t.state === "live").map((t) => [t.address, t]));
    const pending = this.pendingPins.filter((address) => {
      const terminal = listed.get(address);
      if (!terminal) return true;
      if (terminal.labels?.["herdr.pinned"]) return false;
      if (!this.migratingPins.has(address)) {
        this.migratingPins.add(address);
        run("terminal.pin", { terminal: address, pinned: true });
      }
      return true;
    });
    if (pending.length === this.pendingPins.length) return;
    this.pendingPins = pending;
    if (pending.length) localStorage.setItem("pins", JSON.stringify(pending));
    else localStorage.removeItem("pins");
  }

  since(a) {
    return this.changed[a.address]?.at ?? 0;
  }

  rank(a) {
    return RANK[a.status] ?? 0;
  }

  // Sort menu for the lists view's tab bar.
  sortMenu() {
    return this.renderSortMenu(sortOf());
  }

  sortOptions() {
    const on = sortOf().id;
    return SORTS.map((s) =>
      MenuOption({
        id: `sort-${s.id}`,
        icon: s.icon,
        label: s.label,
        selected: s.id === on,
        onClick: (cx) => {
          setShared("agents.sort", s.id);
          this.sortOpen = false;
          cx.notify();
        },
      }),
    );
  }

  renderSortMenu(sort) {
    return Menu({
      id: "ag-sort-menu",
      open: this.sortOpen,
      focus: this.sortFocus,
      onOpenChange: (open, cx) => {
        this.sortOpen = open;
        cx.notify();
      },
      trigger: IconButton({
        id: "ag-sort",
        icon: sort.icon,
        label: `Sort agents: ${sort.label}`,
        iconSize: 14,
        muted: true,
      }),
      children: [MenuLabel("Sort agents"), ...this.sortOptions()],
    });
  }

  peek(addr) {
    run("terminal.peek", { terminal: addr });
  }

  // Live sub-agents of `addr`, depth first, each with the tree lines in front of it.
  tree(all, addr, lead = []) {
    const kids = all.filter((k) => k.parent === addr && k.state === "live");
    return kids.flatMap((k, i) => {
      const last = i === kids.length - 1;
      return [
        { t: k, lines: [...lead, last ? "└" : "├"] },
        ...this.tree(all, k.address, [...lead, last ? "" : "│"]),
      ];
    });
  }

  subRow(t, s, view) {
    const k = s.t;
    const st = kidStatus(k, this.listed);
    const pic = icon(k.program, 14, t.foreground);
    const on = k.address === view.shown;
    const name = view.subTabNames.get(k.address) || k.name || k.template || k.program?.name || k.address;
    return agentRowSurface(t, on)
      .id(`sub-${k.address}`)
      .pl(39)
      .pr(8)
      .h(26)
      .flex_none()
      .gap(0)
      .items_center()
      .text_size(12.5)
      .on_click(() =>
        this.listed.has(k.address)
          ? run("pane.focus", { terminal: k.address })
          : this.peek(k.address),
      )
      .children(
        s.lines.map((l) =>
          div()
            .self_start()
            .mt(-4)
            .w(9)
            .h(17)
            .mr(4)
            .flex_none()
            .when(Boolean(l), (el) => el.border_l(1.5).border_color(t.input))
            .when(l === "└" || l === "├", (el) => el.border_b(1.5).rounded_bl(6)),
        ),
      )
      .when(Boolean(pic), (el) => el.child(div().mr(8).child(pic)))
      .child(
        div()
          .flex_1()
          .truncate()
          .text_color(on ? t.foreground : t.muted)
          .child(name),
      )
      .child(this.status(t, { status: st }, view.byPriority));
  }

  // compact: a ! for blocked where a header already says "Needs you".
  status(t, a, compact = false) {
    const color = t[a.status] ?? t.dim;
    if (a.status === "working")
      return Icon("spinner").size(12).mx(1).flex_none().text_color(t.working).spin(900);
    if (a.status === "blocked" && compact)
      return div()
        .size(14)
        .flex_none()
        .rounded(4)
        .bg(t.blocked + "26")
        .text_size(TEXT.avatar)
        .font_bold()
        .text_color(t.blocked)
        .flex()
        .items_center()
        .justify_center()
        .child("!");
    if (a.status === "blocked")
      return div()
        .flex_none()
        .px(6)
        .h(18)
        .rounded(5)
        .bg(t.blocked + "26")
        .text_size(TEXT.avatar)
        .font_semibold()
        .text_color(t.blocked)
        .flex()
        .items_center()
        .child("Needs you");
    // Idle: a ring; done: a dot.
    if (a.status === "idle")
      return div()
        .size(7)
        .mx(3)
        .flex_none()
        .rounded(4)
        .border(1.5)
        .border_color(t.idle ?? t.dim);
    return div()
      .size(7)
      .mx(3)
      .flex_none()
      .rounded(4)
      .bg(a.status === "done" ? color : t.dim + "00");
  }

  // opts, from the lists view: `view` already read, `heading: false` under its tabs.
  render(opts = {}) {
    const t = theme();
    const view = opts.view ?? this.readView();
    setAgentOrder(view.list.map((a) => a.address));
    const rows = [];
    const starts = new Map();
    view.groups.forEach((group, index) => {
      starts.set(group, rows.length);
      rows.push(...(view.collapsed ? this.railGroupRows(group, index, view, t) : this.groupRows(group, index, view, t)));
    });
    const spaced = !view.collapsed && !view.byPriority;
    // Row heights, measured as laid out; a group header after the first has a 4px margin on top.
    const zoom = Number(settings()?.zoom) || 1;
    const heads = new Map([...starts].map(([g, i], n) => [i, n > 0 ? 4 : 0]));
    if (spaced)
      rows.forEach((r, i) => {
        rows[i] = r.on_size_change((size) => this.rowHeights.set(i, size.height / zoom + (heads.get(i) ?? 0)));
      });
    if (spaced) {
      // A blank tail one view tall, less a header, so even the last space can
      // scroll to the top. Only when the list is taller than the view.
      const view_h = this.scroll.viewport_size().height;
      const content_h = this.scroll.content_size().height - this.tail;
      this.tail = content_h > view_h + 1 ? Math.max(0, view_h - 30) : 0;
      rows.push(div().id("ag-tail").flex_none().h(this.tail));
    } else this.tail = 0;
    this.reveal(view, starts, spaced);
    // An invisible mark as tall as the view, from the target header down: the
    // handle scrolls it into view exactly, so the header lands on top in one move.
    if (this.marker) {
      rows.push(div().id("ag-reveal-mark").absolute().left(0).top(this.marker.y).w(1).h(this.marker.h));
      if (this.marker.fresh) {
        this.marker.fresh = false;
        this.scroll.scroll_to_item(rows.length - 1);
      }
    }

    return v_flex()
      .id("ag-panel-root")
      .relative()
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .on_mouse_down("right", (e, cx) => this.openContextMenu(e, cx))
      // Under the lists view's tabs, the tab bar's space divides it instead.
      .when(opts.heading !== false, (el) => el.border_t(1).border_color(t.border))
      .text_size(TEXT.body)
      .when(!view.collapsed && opts.heading !== false, (el) => el.child(this.heading(view.sort, t)))
      .when(view.list.length === 0 && !view.collapsed, (el) => el.child(this.emptyMessage(t)))
      .child(
        v_flex()
          .id("ag-list")
          .relative()
          .flex_1()
          .min_h(0)
          .px(view.collapsed ? 4 : 8)
          .py(view.collapsed ? 4 : 0)
          .gap(view.collapsed ? 2 : 0)
          .overflow_y_scrollbar()
          .mode("always")
          .track_scroll(this.scroll)
          // A taller or shorter view changes the blank tail's height.
          .on_size_change((size, cx) => {
            if (Math.abs(size.height - this.listHeight) < 1) return;
            this.listHeight = size.height;
            cx.notify();
          })
          .children(rows),
      )
      .when(Boolean(this.menu), (el) =>
        el.child(
          Popup.new("ag-ctx-menu-anchor", div().size(0))
            .absolute()
            .left(this.menu.x)
            .top(this.menu.y)
            .anchor("top_left")
            .content(this.contextMenuView(t)),
        ),
      );
  }

  // A space clicked in the spaces view: its group goes to the top. The handle only
  // scrolls as little as it must, so it is pointed at a mark exactly one view tall
  // that starts at the header: from above or below, revealing it puts the header on top.
  reveal(view, starts, spaced) {
    const req = shared(REVEAL);
    if (!req || req.at === this.revealSeen) return;
    this.revealSeen = req.at;
    if (!spaced) return;
    const group = view.groups.find((g) => g.members.some((a) => a.space === req.id));
    if (!group) return;
    const index = starts.get(group);
    // Where the header's box starts: every row above it, then its own top margin.
    let y = group === view.groups[0] ? 0 : 4;
    for (let i = 0; i < index; i++) y += this.rowHeights.get(i) ?? 0;
    this.marker = { y, h: Math.max(1, this.scroll.viewport_size().height), fresh: true };
    // Drop the mark once the scroll has run.
    this.cx.timer.after(400, (cx) => {
      this.marker = null;
      cx.notify();
    });
  }

  // A space's color, as its avatar in the spaces view has it.
  spaceAccent(spaceId, t) {
    if (!spaceId) return null;
    const key = (shared("space.colors") ?? {})[spaceId] ?? "ansi6";
    return key.startsWith("#") ? key : (AVATAR_COLORS[key] ?? t[key] ?? null);
  }

  saveUnread() {
    try {
      localStorage.setItem("agents.unread", JSON.stringify([...this.unread]));
    } catch {}
    setShared("better-sidebar.unread", [...this.unread]);
  }

  setUnread(address, flag, cx) {
    if (flag) {
      this.unread.add(address);
      this.forceRead.delete(address);
    } else {
      this.unread.delete(address);
      this.forceRead.add(address);
    }
    this.saveUnread();
    this.menu = null;
    if (cx) cx.notify();
  }

  clearUnreadOnVisit(a, cx) {
    let changed = false;
    if (this.unread.delete(a.address)) {
      this.saveUnread();
      changed = true;
    }
    if (this.forceRead.delete(a.address)) changed = true;
    if (this.menu) {
      this.menu = null;
      changed = true;
    }
    if (changed && cx) cx.notify();
  }

  openContextMenu(e, cx) {
    if (!this.pressed) return;
    const a = this.pressed;
    this.pressed = null;
    const x = Math.max(8, Math.min((e.local_position?.x ?? 16), 140));
    const y = Math.max(8, (e.local_position?.y ?? 24));
    this.menu = { agent: a, x, y };
    cx.notify();
  }

  closeContextMenu(cx) {
    if (!this.menu) return;
    this.menu = null;
    cx.notify();
  }

  contextMenuView(t) {
    const a = this.menu?.agent;
    if (!a) return div();
    const isUnread = a.status === "done" || this.unread.has(a.address);
    const pinned = Boolean(a.pinned);
    const item = (id, dotColor, label, onClick) =>
      h_flex()
        .id(id)
        .h(30)
        .px(10)
        .gap(8)
        .rounded(7)
        .items_center()
        .cursor_pointer()
        .text_color(t.foreground)
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          onClick(cx);
        })
        .child(
          dotColor === "ring"
            ? div().size(7).rounded(4).border(1.5).border_color(t.idle ?? t.dim)
            : dotColor === "pin"
              ? Icon(pinned ? "pin-off" : "pin", 13).text_color(t.muted)
              : div().size(7).rounded(4).bg(dotColor),
        )
        .child(div().flex_1().truncate().child(label));

    return v_flex()
      .id("ag-ctx-menu")
      .w(196)
      .p(5)
      .gap(2)
      .rounded(10)
      .bg(t.popover)
      .border_1()
      .border_color(t.border)
      .shadow_lg()
      .text_size(12.5)
      .on_mouse_down_out((_e, cx) => this.closeContextMenu(cx))
      .child(
        !isUnread
          ? item("ag-ctx-unread", t.done, "標記為未讀（顯示藍點）", (cx) => this.setUnread(a.address, true, cx))
          : item("ag-ctx-read", "ring", "標記為已讀（清除藍點）", (cx) => this.setUnread(a.address, false, cx)),
      )
      .child(div().mx(6).my(2).h(1).bg(t.border))
      .child(
        item("ag-ctx-pin", "pin", pinned ? "取消釘選" : "釘選到最上方", (cx) => {
          run("terminal.pin", { terminal: a.address, pinned: !pinned });
          this.closeContextMenu(cx);
        }),
      );
  }

  // ── What to show ──────────────────────────────────────────────────────────

  // Everything one render needs: the agents in order, in their groups.
  readView() {
    const sort = sortOf();
    const all = terminals();
    const now = Date.now();
    const rawAgents = agents();
    let unreadDirty = false;
    const unordered = rawAgents.map((a) => {
      if (a.status === "working" || a.status === "blocked") {
        if (this.unread.delete(a.address)) unreadDirty = true;
        this.forceRead.delete(a.address);
        return a;
      }
      if (this.unread.has(a.address) && a.status === "idle") {
        return { ...a, status: "done", manualUnread: true };
      }
      if (this.forceRead.has(a.address) && a.status === "done") {
        return { ...a, status: "idle" };
      }
      return a;
    });
    if (unreadDirty) this.saveUnread();
    this.listed = new Map(unordered.map((a) => [a.address, a.status]));
    this.track(unordered, now);
    this.migratePins(all);
    // A kept sub-agent (one with a pane) is in agents() too: where a tree shows
    // it, it gets no row of its own, unless it's pinned.
    const nested = new Set(unordered.flatMap((a) => this.tree(all, a.address).map((s) => s.t.address)));
    const shown = unordered.filter((a) => a.pinned || !nested.has(a.address));

    const byPriority = sort.id === "priority";
    const urgency = this.urgencies(shown, all);
    const ordered = byPriority ? this.byUrgency(shown, urgency) : shown;
    const pinned = ordered.filter((a) => a.pinned);
    const unpinned = ordered.filter((a) => !a.pinned);

    const allPanes = panes();
    const paneByTab = new Map();
    const subTabNames = new Map();
    const autoNames = shared("better-tabs.names") ?? {};
    for (const tab of spaces().flatMap((s) => s.tabs)) {
      const p = lead(tab, allPanes);
      if (!p) continue;
      paneByTab.set(tab.id, p);
      const record = autoNames[tab.id];
      // A tab follows its first agent pane. Use the visible name only when cfb-tabs
      // set it from that pane's title, excluding its program-name fallback.
      if (
        p.program?.agent &&
        tab.named &&
        tab.name &&
        tab.name !== p.program.name &&
        (tab.name === record?.auto || tab.name === record?.pending)
      ) {
        subTabNames.set(p.terminal, tab.name);
      }
    }
    const tabCounts = new Map();
    for (const a of shown) tabCounts.set(a.tab, (tabCounts.get(a.tab) ?? 0) + 1);
    const label = agentLabel(paneByTab, tabCounts);
    const groupOf = grouping(sort.id, label);
    // Grouped lists keep a pinned agent in its own space, at the top; only the
    // priority list, which has no spaces, gathers pins in a group of their own.
    const ownPins = groupOf ? [] : pinned;
    const rest = groupOf ? gatherGroups(ordered, groupOf, sort.id) : unpinned;
    const list = [...ownPins, ...rest];
    return {
      sort,
      count: shown.length,
      all,
      model: shown,
      now,
      byPriority,
      collapsed: narrow(),
      shown: focused()?.agent,
      list,
      label,
      subTabNames,
      groups: this.makeGroups(ownPins, rest, groupOf, byPriority, urgency),
    };
  }

  // An agent's urgency is its own or its most urgent sub-agent's.
  urgencies(list, all) {
    const kids = (a) =>
      this.tree(all, a.address).map((s) => RANK[kidStatus(s.t, this.listed)] ?? 0);
    return new Map(list.map((a) => [a.address, Math.max(this.rank(a), ...kids(a))]));
  }

  byUrgency(list, urgency) {
    const rankOf = (a) => urgency.get(a.address);
    return [...list].sort(
      (x, y) => rankOf(y) - rankOf(x) || this.since(y) - this.since(x) || y.seq - x.seq,
    );
  }

  // Groups in list order: spaces (grouped) or priority sections. Agents of a
  // space are next to each other in agents(), so neighbours make a group.
  makeGroups(pinned, rest, groupOf, byPriority, urgency) {
    const groups = pinned.length
      ? [{ id: "pinned", label: "Pinned", status: null, members: pinned }]
      : [];
    for (const a of rest) {
      const rank = urgency.get(a.address) || RANK.idle;
      const group = groupOf ? groupOf(a) : { id: `sec-${rank}`, label: SECTION[rank] };
      if (groups.at(-1)?.id === group.id) groups.at(-1).members.push(a);
      else
        groups.push({ ...group, status: byPriority ? SECTION_STATUS[rank] : null, members: [a] });
    }
    return groups;
  }

  toggleFold(id, cx) {
    if (!this.folded.delete(id)) this.folded.add(id);
    cx.notify();
  }

  // ── Drawing ───────────────────────────────────────────────────────────────

  heading(sort, t) {
    return h_flex()
      .px(16)
      .h(41)
      .pt(14)
      .pb(5)
      .flex_none()
      .items_center()
      .justify_between()
      .child(div().text_size(TEXT.label).font_medium().text_color(t.dim).child("Agents"))
      .child(this.renderSortMenu(sort));
  }

  emptyMessage(t) {
    return div()
      .px(12)
      .text_size(TEXT.small)
      .text_color(t.dim)
      .child(
        "No agent status yet. Agents show up here when they report their status. Older versions and agents inside tmux may not.",
      );
  }

  // Under the compact rail, the way back to the full sidebar.
  expandRow(t) {
    return h_flex()
      .h(28)
      .items_center()
      .justify_center()
      .child(
        div()
          .id("collapse")
          .text_size(TEXT.body)
          .text_color(t.dim)
          .hover((s) => s.text_color(t.foreground))
          .on_click(toggleSidebar)
          .child("»"),
      );
  }

  groupRows(group, index, view, t) {
    if (this.folded.has(group.id)) return [this.groupHeader(group, index, view, t)];
    // Under a space's header, each agent hangs from a tree line, as in the narrow rail:
    // "├" to each, "└" to the last, "│" carried past an agent's sub-agents.
    const tree = !view.byPriority;
    const nest = (kind, row) => h_flex().child(Rail(kind)).child(row.flex_1().min_w(0));
    const members = group.members.flatMap((a, i) => {
      const [row, ...subs] = this.agentWithSubs(a, view, t);
      if (!tree) return [row, ...subs];
      const last = i === group.members.length - 1;
      return [nest(last ? "└" : "├", row), ...subs.map((sub) => nest(last ? "" : "│", sub))];
    });
    return [this.groupHeader(group, index, view, t), ...members];
  }

  // Folded, a group's header also says its most urgent state.
  groupHeader(group, index, view, t) {
    const folded = this.folded.has(group.id);
    const top = group.members.reduce(
      (most, a) => ((RANK[a.status] ?? 0) > (RANK[most] ?? 0) ? a.status : most),
      null,
    );
    const showTop = folded && !view.byPriority && top && top !== "idle";
    return GroupHeader({
      id: group.id,
      label: group.label,
      count: group.members.length,
      labelColor: t[group.status],
      // Space groups wear their space's color, bigger and bolder.
      accent: view.byPriority || group.id.startsWith("prefix-") ? null : this.spaceAccent(group.members[0]?.space, t),
      folded,
      divided: index > 0,
      action: showTop ? this.status(t, { status: top }, true) : null,
      onClick: (cx) => this.toggleFold(group.id, cx),
    });
  }

  agentWithSubs(a, view, t) {
    const subs = this.tree(view.all, a.address);
    const row = this.agentRow(a, subs, view, t);
    if (this.folded.has(a.address)) return [row];
    return [row, ...subs.map((s) => this.subRow(t, s, view))];
  }

  railGroupRows(group, index, view, t) {
    const inSpace = group.id.startsWith("sp-");
    // The 44px rail needs smaller icons to fit the branch and the full status mark.
    const tight = (findNode(layout(), "sidebar")?.size?.px ?? 76) < 74;
    const members = this.folded.has(group.id)
      ? []
      : group.members.map((a) => this.railRow(a, view, t, inSpace, tight));
    return [this.railGroupHeader(group, index, t, tight), ...members];
  }

  // Narrow rail: the space as a color bar on its tinted ground, with its short
  // name (the same one the Spaces rail shows), and the fold arrow on the right.
  railGroupHeader(group, index, t, tight) {
    const folded = this.folded.has(group.id);
    const spaceId = group.members[0]?.space;
    const fill = this.spaceAccent(spaceId, t) ?? t.dim;
    const tint = /^#[0-9a-f]{6}$/i.test(fill) ? fill + "1f" : t.hover;
    const name = group.label || "?";
    return h_flex()
      .id(`rail-grp-${group.id}`)
      .h(28)
      .pl(tight ? 2 : 4)
      .pr(tight ? 1 : 4)
      .mt(index > 0 ? 4 : 0)
      .flex_none()
      .rounded(6)
      .bg(tint)
      .items_center()
      .gap(tight ? 3 : 6)
      .cursor_pointer()
      .hover((s) => s.text_color(t.foreground))
      .tooltip(`${name} (${group.members.length})`)
      .on_click((_e, cx) => this.toggleFold(group.id, cx))
      .child(div().w(tight ? 3 : 4).h(16).rounded(2).flex_none().bg(fill))
      .child(div().whitespace_nowrap().text_size(tight ? 10 : 12).font_bold().text_color(t.foreground).child(shortName(name, tight ? 2 : 4)))
      .child(div().flex_1())
      .child(Icon(folded ? "chevron-right" : "chevron-down", tight ? 8 : 10).text_color(fill));
  }

  railRow(a, view, t, inSpace, tight) {
    const iconSize = compactIconSize(tight);
    const pic = icon(a.program, iconSize, t.foreground);
    const name = this.rowName(a, view.label(a));
    const tip = a.space_name ? `${name} · ${a.space_name}` : name;
    return agentRowSurface(t, a.focused, 7)
      .id(`ag-${a.address}`)
      .h(30)
      .px(tight ? 0 : 5)
      .flex_none()
      .items_center()
      .justify_between()
      .gap(tight ? 1 : 4)
      .cursor_pointer()
      .tooltip(tip)
      .on_mouse_down("right", () => {
        this.pressed = a;
      })
      .on_click((_e, cx) => {
        this.clearUnreadOnVisit(a, cx);
        run("pane.focus", { pane: a.pane });
      })
      .child(
        h_flex()
          .flex_none()
          .items_center()
          .gap(tight ? 1 : 5)
          .when(inSpace, (el) => el.child(
            div()
              .w(tight ? 6 : 12)
              .flex_none()
              .text_size(tight ? 8 : 11)
              .text_color(t.dim)
              .child("└"),
          ))
          .child(
            pic ??
              h_flex()
                .size(iconSize)
                .flex_none()
                .rounded(4)
                .bg(t.raised)
                .items_center()
                .justify_center()
                .text_size(tight ? 9.5 : 12)
                .font_bold()
                .text_color(t.muted)
                .child([...(a.program?.name || name || "?")][0]?.toUpperCase() ?? "?"),
          ),
      )
      .child(
        h_flex()
          .w(14)
          .flex_none()
          .items_center()
          .justify_center()
          .child(this.status(t, a, true)),
      );
  }

  agentRow(a, subs, view, t) {
    const pic = icon(a.program, 16, t.foreground);
    const hovered = this.hovered === a.address;
    const when = this.since(a);
    // An agent on another machine (`vps/t7`) says which.
    const machine = a.address.includes("/") ? a.address.split("/")[0] : null;
    return agentRowSurface(t, a.focused)
      .id(`ag-${a.address}`)
      .px(8)
      .h(30)
      .flex_none()
      .items_center()
      .gap(9)
      .cursor_pointer()
      .on_hover((on, cx) => {
        if (on) this.hovered = a.address;
        else if (hovered) this.hovered = null;
        cx.notify();
      })
      .on_mouse_down("right", () => {
        this.pressed = a;
      })
      .on_click((_e, cx) => {
        this.clearUnreadOnVisit(a, cx);
        run("pane.focus", { pane: a.pane });
      })
      .when(Boolean(pic), (el) => el.child(this.agentIcon(a, pic, subs)))
      .child(this.agentName(a, view, t))
      // Pinned agents stay in their space: a small pin tells them apart there.
      .when(!hovered && a.pinned && !view.byPriority, (el) =>
        el.child(Icon("pin", 11).flex_none().text_color(t.dim)),
      )
      .when(Boolean(machine), (el) =>
        el.child(div().text_size(TEXT.badge).text_color(t.dim).child(machine)),
      )
      .when(subs.length > 0, (el) => el.child(this.foldButton(a, subs, t)))
      .when(hovered, (el) => el.child(this.pinButton(a, t)))
      .when(!hovered && Boolean(when), (el) =>
        el.child(
          div()
            .flex_none()
            .text_size(TEXT.caption)
            .text_color(t.dim)
            .child(duration(view.now - when)),
        ),
      )
      .child(this.status(t, a, view.byPriority && !a.pinned));
  }

  // A tab with no agent, under its space in the lists view: its program and its name.
  tabRow(w, tab, lit, t) {
    const all = panes();
    const l = lead(tab, all);
    // The tab's title, as Herdr's tab bar shows it.
    const name = tab.name;
    const prog = l?.program?.name;
    // A mod's pane runs no program, but any of them may publish its own icon in
    // shared("pane-heads"), as a file tab does, else the mod may publish one, as Better Tabs reads them.
    const mods = all.filter((p) => p.tab === tab.id && p.mod);
    const heads = shared("pane-heads") ?? {};
    const head = heads[mods.find((p) => heads[p.pane]?.icon)?.pane];
    const pub = head
      ? { icon: head.icon, tint: !head.color }
      : { icon: shared("mod-icons")?.[mods[0]?.mod], tint: true };
    const pic = icon(l?.program, 16, t.dim) ?? icon(pub, 16, t.dim);
    return h_flex()
      .id(`tab-${tab.id}`)
      .px(8)
      .h(30)
      .flex_none()
      .rounded(8)
      .items_center()
      .gap(9)
      .when(lit, (el) => el.bg(t.selected))
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_click(() => {
        run("space.select", { id: w.id });
        run("tab.select", { id: tab.id });
      })
      .child(pic ?? div().w(16).flex_none())
      .child(
        h_flex()
          .flex_1()
          .min_w(0)
          .gap(5)
          .items_center()
          .child(div().min_w(0).truncate().text_color(lit ? t.foreground : t.muted).child(name))
          .when(Boolean(prog) && prog !== name, (el) => el.child(this.programName(prog, t))),
      );
  }

  // The program, quietly after a row's name under its space.
  programName(prog, t) {
    return div().flex_1().min_w(0).truncate().text_size(TEXT.caption).text_color(t.dim).child(prog);
  }

  // With sub-agents, clicking the icon folds them.
  agentIcon(a, pic, subs) {
    return div()
      .id(`agent-fold-${a.address}`)
      .when(subs.length > 0, (el) =>
        el.on_click((_e, cx) => {
          cx.stop_propagation();
          this.toggleFold(a.address, cx);
        }),
      )
      .child(pic);
  }

  // What a row is called: its tab's title, as Herdr's tab bar shows it, or with
  // `agent_name: "title"` the terminal's live title, what the agent says it's doing.
  // Either falls back to the other. The icon says which agent it is.
  rowName(a, label) {
    const tab = (a.tab_name && a.tab_name !== "Antigravity") ? a.tab_name : (label || a.tab_name);
    const live = clean(a.title);
    return this.nameBy === "title" ? ((live && live !== "Antigravity") ? live : tab) : tab;
  }

  // The row's name, then quietly its space; nested under its space's row, its program.
  agentName(a, view, t) {
    const label = view.label(a);
    const namesSpace = !view.nested;
    const name = this.rowName(a, label);
    const prog = a.program?.name;
    const idle = a.status === "idle" && !a.focused;
    return h_flex()
      .flex_1()
      .min_w(0)
      .gap(5)
      .items_center()
      .child(
        div()
          .min_w(0)
          .max_w(namesSpace ? 140 : 200)
          .truncate()
          .text_color(idle ? t.muted : t.foreground)
          .child(name),
      )
      // The space, quietly after the name.
      .when(namesSpace && Boolean(a.space_name), (el) =>
        el.child(div().flex_1().min_w(0).truncate().text_size(TEXT.caption).text_color(t.dim).child(a.space_name)),
      )
      // Under its space, the program instead.
      .when(view.nested && Boolean(prog) && prog !== name, (el) => el.child(this.programName(prog, t)));
  }

  // The fold chevron; folded, the count too, colored by the most urgent one.
  foldButton(a, subs, t) {
    const statuses = subs.map((s) => kidStatus(s.t, this.listed));
    const top = statuses.reduce((m, s) => ((RANK[s] ?? 0) > (RANK[m] ?? 0) ? s : m), null);
    const open = !this.folded.has(a.address);
    return div()
      .id(`fold-${a.address}`)
      .h(18)
      .px(3)
      .gap(3)
      .flex()
      .items_center()
      .rounded(4)
      .text_size(TEXT.caption)
      .text_color(open ? t.dim : (t[top] ?? t.dim))
      .cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .on_click((_e, cx) => {
        cx.stop_propagation();
        this.toggleFold(a.address, cx);
      })
      .child(Icon(`chevron-${open ? "down" : "right"}`, 11))
      .when(!open, (el) => el.child(String(subs.length)));
  }

  pinButton(a, t) {
    const pinned = a.pinned;
    return div()
      .id(`pin-${a.address}`)
      .flex_none()
      .p(2)
      .rounded(4)
      .text_color(t.dim)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(pinned ? "Unpin" : "Pin to the top")
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run("terminal.pin", { terminal: a.address, pinned: !pinned });
        // The row moves away from under the pointer, and no hover-out comes.
        this.hovered = null;
        cx.notify();
      })
      .child(Icon(pinned ? "pin-off" : "pin", 13));
  }
}
